import type {
  BindingConfig,
  BindingConfigCollection,
  LlmReasoningEffort,
  ModelBinding,
  ProviderConfig,
  ProviderConfigCollection,
  ProviderDefinition,
  ProvidersStore,
  ProviderApiType
} from "@/core/schema/types";

const SETTINGS_KEY_V4 = "uiux_provider_configs_v4";
const LEGACY_SETTINGS_KEY_V3 = "uiux_provider_configs_v3";
const LEGACY_SETTINGS_KEY_V2 = "uiux_provider_configs_v2";
const LEGACY_SETTINGS_KEY_V1 = "uiux_provider_config_v1";
const IV_LENGTH = 12;
const DEFAULT_TIMEOUT_MS = 300_000;
const MIN_TIMEOUT_MS = 5_000;
const MAX_TIMEOUT_MS = 1_200_000;

const ALLOWED_REASONING_EFFORTS: LlmReasoningEffort[] = ["low", "medium", "high"];

type StoredProviderDefinition = {
  id: string;
  apiType?: ProviderApiType;
  baseUrl: string;
  encryptedApiKey: string;
  models?: string[];
  timeoutMs: number;
};

type StoredModelBinding = {
  providerId: string;
  model: string;
  reasoningEffort?: LlmReasoningEffort;
};

type StoredProviderConfig = {
  id: string;
  providers: StoredProviderDefinition[];
  modelBindings: {
    modelA: StoredModelBinding;
    modelB: StoredModelBinding;
    judge: StoredModelBinding;
  };
};

type StoredProviderConfigCollection = {
  activeConfigId: string;
  configs: StoredProviderConfig[];
};

type LegacyStoredRoleEndpointConfig = {
  baseUrl: string;
  model: string;
  timeoutMs: number;
  encryptedApiKey: string;
  models?: string[];
  reasoningEffort?: LlmReasoningEffort;
};

type LegacyStoredRoleProviderConfig = {
  id: string;
  providerA: LegacyStoredRoleEndpointConfig;
  providerB: LegacyStoredRoleEndpointConfig;
  providerJudge?: LegacyStoredRoleEndpointConfig;
};

type LegacyStoredRoleCollection = {
  activeConfigId: string;
  configs: LegacyStoredRoleProviderConfig[];
};

type LegacyStoredProviderConfig = {
  id: string;
  baseUrl: string;
  modelA: string;
  modelB: string;
  timeoutMs: number;
  encryptedApiKey: string;
};

type LegacyStoredProviderConfigCollection = {
  activeConfigId: string;
  configs: LegacyStoredProviderConfig[];
};

type LegacyRoleEndpointRuntime = {
  baseUrl: string;
  apiKey: string;
  model: string;
  models: string[];
  timeoutMs: number;
  reasoningEffort: LlmReasoningEffort;
};

const defaultProviderConfig: ProviderConfig = {
  id: "default-openai-compat",
  providers: [
    {
      id: "openai-compat",
      apiType: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "",
      models: ["gpt-4.1-mini", "gpt-4.1", "gpt-4o-mini", "gpt-4o"],
      timeoutMs: DEFAULT_TIMEOUT_MS
    }
  ],
  modelBindings: {
    modelA: {
      providerId: "openai-compat",
      model: "gpt-4.1-mini",
      reasoningEffort: "medium"
    },
    modelB: {
      providerId: "openai-compat",
      model: "gpt-4.1",
      reasoningEffort: "medium"
    },
    judge: {
      providerId: "openai-compat",
      model: "gpt-4.1",
      reasoningEffort: "medium"
    }
  }
};

function cloneProvider(provider: ProviderDefinition): ProviderDefinition {
  return {
    ...provider,
    models: [...provider.models]
  };
}

function cloneDefaultProviderConfig(): ProviderConfig {
  return {
    id: defaultProviderConfig.id,
    providers: defaultProviderConfig.providers.map((provider) => cloneProvider(provider)),
    modelBindings: {
      modelA: { ...defaultProviderConfig.modelBindings.modelA },
      modelB: { ...defaultProviderConfig.modelBindings.modelB },
      judge: { ...defaultProviderConfig.modelBindings.judge }
    }
  };
}

function buildDefaultCollection(): ProviderConfigCollection {
  const config = cloneDefaultProviderConfig();
  return {
    activeConfigId: config.id,
    configs: [config]
  };
}

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function fromBase64(base64: string): Uint8Array {
  const decoded = atob(base64);
  return Uint8Array.from(decoded, (char) => char.charCodeAt(0));
}

function normalizeReasoningEffort(
  value: unknown,
  fallback: LlmReasoningEffort = "medium"
): LlmReasoningEffort {
  if (typeof value === "string" && ALLOWED_REASONING_EFFORTS.includes(value as LlmReasoningEffort)) {
    return value as LlmReasoningEffort;
  }
  return fallback;
}

function clampTimeoutMs(value: unknown, fallback = DEFAULT_TIMEOUT_MS): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.round(value as number);
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, rounded));
}

function dedupeModels(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const models: string[] = [];

  for (const item of input) {
    if (typeof item !== "string") continue;
    const value = item.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    models.push(value);
  }

  return models;
}

function mergeModels(current: string[], incoming: string[]): string[] {
  return dedupeModels([...current, ...incoming]);
}

function buildRoleFallbackBindings(provider: ProviderDefinition): ProviderConfig["modelBindings"] {
  const pick = (preferred: string[]): string => {
    for (const model of preferred) {
      if (provider.models.includes(model)) return model;
    }
    return provider.models[0] ?? "";
  };

  return {
    modelA: {
      providerId: provider.id,
      model: pick(["gpt-4.1-mini", provider.models[0] ?? ""]),
      reasoningEffort: "medium"
    },
    modelB: {
      providerId: provider.id,
      model: pick(["gpt-4.1", provider.models[1] ?? provider.models[0] ?? ""]),
      reasoningEffort: "medium"
    },
    judge: {
      providerId: provider.id,
      model: pick(["gpt-4.1", provider.models[1] ?? provider.models[0] ?? ""]),
      reasoningEffort: "medium"
    }
  };
}

function normalizeProviderDefinition(provider: ProviderDefinition): ProviderDefinition | null {
  const id = provider.id.trim();
  if (!id) return null;

  return {
    id,
    apiType: provider.apiType ?? "openai",
    baseUrl: provider.baseUrl.trim(),
    apiKey: provider.apiKey,
    models: dedupeModels(provider.models),
    timeoutMs: clampTimeoutMs(provider.timeoutMs)
  };
}

function normalizeModelBinding(
  binding: Partial<ModelBinding> | undefined,
  providerMap: Map<string, ProviderDefinition>,
  fallback: ModelBinding,
  firstProvider: ProviderDefinition
): ModelBinding {
  const requestedProviderId = typeof binding?.providerId === "string" ? binding.providerId.trim() : "";
  const provider =
    providerMap.get(requestedProviderId) ??
    providerMap.get(fallback.providerId) ??
    firstProvider;

  let model = typeof binding?.model === "string" ? binding.model.trim() : "";
  if (!model) {
    model = fallback.model.trim();
  }
  if (!model) {
    model = provider.models[0] ?? "";
  }

  if (model && !provider.models.includes(model)) {
    provider.models = mergeModels(provider.models, [model]);
  }

  return {
    providerId: provider.id,
    model,
    reasoningEffort: normalizeReasoningEffort(binding?.reasoningEffort, fallback.reasoningEffort)
  };
}

function normalizeProviderConfig(config: ProviderConfig): ProviderConfig {
  const id = config.id.trim();
  if (!id) {
    throw new Error("配置 ID 不能为空");
  }

  const providerMap = new Map<string, ProviderDefinition>();
  for (const provider of config.providers) {
    const normalized = normalizeProviderDefinition(provider);
    if (!normalized) continue;
    providerMap.set(normalized.id, normalized);
  }

  if (providerMap.size === 0) {
    const fallback = cloneProvider(defaultProviderConfig.providers[0]);
    providerMap.set(fallback.id, fallback);
  }

  const providers = Array.from(providerMap.values());
  const firstProvider = providers[0];
  const fallbackBindings = buildRoleFallbackBindings(firstProvider);
  const rawBindings = config.modelBindings;

  const modelBindings = {
    modelA: normalizeModelBinding(rawBindings?.modelA, providerMap, fallbackBindings.modelA, firstProvider),
    modelB: normalizeModelBinding(rawBindings?.modelB, providerMap, fallbackBindings.modelB, firstProvider),
    judge: normalizeModelBinding(rawBindings?.judge, providerMap, fallbackBindings.judge, firstProvider)
  };

  return {
    id,
    providers,
    modelBindings
  };
}

function ensureCollection(collection: ProviderConfigCollection): ProviderConfigCollection {
  const unique = new Map<string, ProviderConfig>();

  for (const config of collection.configs) {
    try {
      const normalized = normalizeProviderConfig(config);
      unique.set(normalized.id, normalized);
    } catch {
      // Skip malformed entries.
    }
  }

  const configs = Array.from(unique.values());
  if (configs.length === 0) {
    return buildDefaultCollection();
  }

  const activeExists = configs.some((item) => item.id === collection.activeConfigId);
  return {
    activeConfigId: activeExists ? collection.activeConfigId : configs[0].id,
    configs
  };
}

async function getCryptoKey(): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  const password = encoder.encode(`uiux-extension:${chrome.runtime.id}`);
  const salt = encoder.encode("uiux-provider-config-salt");

  const baseKey = await crypto.subtle.importKey("raw", password, "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt,
      iterations: 150_000,
      hash: "SHA-256"
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

async function encryptApiKey(apiKey: string): Promise<string> {
  const key = await getCryptoKey();
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const payload = new TextEncoder().encode(apiKey);
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, payload);
  const encryptedBytes = new Uint8Array(encrypted);
  const combined = new Uint8Array(iv.length + encryptedBytes.length);
  combined.set(iv, 0);
  combined.set(encryptedBytes, iv.length);
  return toBase64(combined);
}

async function decryptApiKey(input: string): Promise<string> {
  if (!input) return "";
  const combined = fromBase64(input);
  const iv = combined.slice(0, IV_LENGTH);
  const data = combined.slice(IV_LENGTH);
  const key = await getCryptoKey();
  const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data);
  return new TextDecoder().decode(decrypted);
}

function isStoredModelBinding(value: unknown): value is StoredModelBinding {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<StoredModelBinding>;
  return typeof candidate.providerId === "string" && typeof candidate.model === "string" &&
    (candidate.reasoningEffort === undefined || ALLOWED_REASONING_EFFORTS.includes(candidate.reasoningEffort as LlmReasoningEffort));
}

function isStoredProviderDefinition(value: unknown): value is StoredProviderDefinition {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<StoredProviderDefinition>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.baseUrl === "string" &&
    typeof candidate.encryptedApiKey === "string" &&
    typeof candidate.timeoutMs === "number" &&
    (candidate.models === undefined ||
      (Array.isArray(candidate.models) && candidate.models.every((item) => typeof item === "string")))
  );
}

function isStoredProviderConfig(value: unknown): value is StoredProviderConfig {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<StoredProviderConfig>;
  return (
    typeof candidate.id === "string" &&
    Array.isArray(candidate.providers) &&
    candidate.providers.every((item) => isStoredProviderDefinition(item)) &&
    !!candidate.modelBindings &&
    typeof candidate.modelBindings === "object" &&
    isStoredModelBinding((candidate.modelBindings as Record<string, unknown>).modelA) &&
    isStoredModelBinding((candidate.modelBindings as Record<string, unknown>).modelB) &&
    isStoredModelBinding((candidate.modelBindings as Record<string, unknown>).judge)
  );
}

function isStoredCollection(value: unknown): value is StoredProviderConfigCollection {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<StoredProviderConfigCollection>;

  return (
    typeof candidate.activeConfigId === "string" &&
    Array.isArray(candidate.configs) &&
    candidate.configs.every((item) => isStoredProviderConfig(item))
  );
}

function isLegacyStoredRoleEndpointConfig(value: unknown): value is LegacyStoredRoleEndpointConfig {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<LegacyStoredRoleEndpointConfig>;

  const hasModels =
    candidate.models === undefined ||
    (Array.isArray(candidate.models) && candidate.models.every((item) => typeof item === "string"));
  const hasReasoning =
    candidate.reasoningEffort === undefined ||
    ALLOWED_REASONING_EFFORTS.includes(candidate.reasoningEffort as LlmReasoningEffort);

  return (
    typeof candidate.baseUrl === "string" &&
    typeof candidate.model === "string" &&
    typeof candidate.timeoutMs === "number" &&
    typeof candidate.encryptedApiKey === "string" &&
    hasModels &&
    hasReasoning
  );
}

function isLegacyStoredRoleProviderConfig(value: unknown): value is LegacyStoredRoleProviderConfig {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<LegacyStoredRoleProviderConfig>;

  return (
    typeof candidate.id === "string" &&
    isLegacyStoredRoleEndpointConfig(candidate.providerA) &&
    isLegacyStoredRoleEndpointConfig(candidate.providerB) &&
    (candidate.providerJudge === undefined || isLegacyStoredRoleEndpointConfig(candidate.providerJudge))
  );
}

function isLegacyStoredRoleCollection(value: unknown): value is LegacyStoredRoleCollection {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<LegacyStoredRoleCollection>;

  return (
    typeof candidate.activeConfigId === "string" &&
    Array.isArray(candidate.configs) &&
    candidate.configs.every((item) => isLegacyStoredRoleProviderConfig(item))
  );
}

function isLegacyStoredProviderConfig(value: unknown): value is LegacyStoredProviderConfig {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<LegacyStoredProviderConfig>;

  return (
    typeof candidate.id === "string" &&
    typeof candidate.baseUrl === "string" &&
    typeof candidate.modelA === "string" &&
    typeof candidate.modelB === "string" &&
    typeof candidate.timeoutMs === "number" &&
    typeof candidate.encryptedApiKey === "string"
  );
}

function isLegacyStoredCollection(value: unknown): value is LegacyStoredProviderConfigCollection {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<LegacyStoredProviderConfigCollection>;

  return (
    typeof candidate.activeConfigId === "string" &&
    Array.isArray(candidate.configs) &&
    candidate.configs.every((item) => isLegacyStoredProviderConfig(item))
  );
}

async function toStoredProvider(provider: ProviderDefinition): Promise<StoredProviderDefinition> {
  return {
    id: provider.id,
    baseUrl: provider.baseUrl,
    models: provider.models,
    timeoutMs: provider.timeoutMs,
    encryptedApiKey: await encryptApiKey(provider.apiKey)
  };
}

async function fromStoredProvider(stored: StoredProviderDefinition): Promise<ProviderDefinition> {
  let apiKey = "";
  try {
    apiKey = await decryptApiKey(stored.encryptedApiKey);
  } catch {
    apiKey = "";
  }

  return {
    id: stored.id,
    apiType: stored.apiType ?? "openai",
    baseUrl: stored.baseUrl,
    apiKey,
    models: dedupeModels(stored.models),
    timeoutMs: stored.timeoutMs
  };
}

async function toStoredConfig(config: ProviderConfig): Promise<StoredProviderConfig> {
  const normalized = normalizeProviderConfig(config);
  return {
    id: normalized.id,
    providers: await Promise.all(normalized.providers.map((provider) => toStoredProvider(provider))),
    modelBindings: {
      modelA: { ...normalized.modelBindings.modelA },
      modelB: { ...normalized.modelBindings.modelB },
      judge: { ...normalized.modelBindings.judge }
    }
  };
}

async function fromStoredConfig(stored: StoredProviderConfig): Promise<ProviderConfig> {
  return normalizeProviderConfig({
    id: stored.id,
    providers: await Promise.all(stored.providers.map((provider) => fromStoredProvider(provider))),
    modelBindings: {
      modelA: {
        providerId: stored.modelBindings.modelA.providerId,
        model: stored.modelBindings.modelA.model,
        reasoningEffort: normalizeReasoningEffort(stored.modelBindings.modelA.reasoningEffort, "medium")
      },
      modelB: {
        providerId: stored.modelBindings.modelB.providerId,
        model: stored.modelBindings.modelB.model,
        reasoningEffort: normalizeReasoningEffort(stored.modelBindings.modelB.reasoningEffort, "medium")
      },
      judge: {
        providerId: stored.modelBindings.judge.providerId,
        model: stored.modelBindings.judge.model,
        reasoningEffort: normalizeReasoningEffort(stored.modelBindings.judge.reasoningEffort, "medium")
      }
    }
  });
}

async function fromLegacyStoredConfig(stored: LegacyStoredProviderConfig): Promise<ProviderConfig> {
  let apiKey = "";
  try {
    apiKey = await decryptApiKey(stored.encryptedApiKey);
  } catch {
    apiKey = "";
  }

  const providerId = "provider-main";
  const models = mergeModels([], [stored.modelA, stored.modelB]);

  return normalizeProviderConfig({
    id: stored.id,
    providers: [
      {
        id: providerId,
        apiType: "openai",
        baseUrl: stored.baseUrl,
        apiKey,
        models,
        timeoutMs: stored.timeoutMs
      }
    ],
    modelBindings: {
      modelA: {
        providerId,
        model: stored.modelA.trim(),
        reasoningEffort: "medium"
      },
      modelB: {
        providerId,
        model: stored.modelB.trim(),
        reasoningEffort: "medium"
      },
      judge: {
        providerId,
        model: stored.modelB.trim(),
        reasoningEffort: "medium"
      }
    }
  });
}

async function fromLegacyRoleEndpoint(
  stored: LegacyStoredRoleEndpointConfig
): Promise<LegacyRoleEndpointRuntime> {
  let apiKey = "";
  try {
    apiKey = await decryptApiKey(stored.encryptedApiKey);
  } catch {
    apiKey = "";
  }

  const model = stored.model.trim();
  return {
    baseUrl: stored.baseUrl.trim(),
    apiKey,
    model,
    models: mergeModels(dedupeModels(stored.models), model ? [model] : []),
    timeoutMs: clampTimeoutMs(stored.timeoutMs),
    reasoningEffort: normalizeReasoningEffort(stored.reasoningEffort, "medium")
  };
}

function buildEndpointFingerprint(endpoint: LegacyRoleEndpointRuntime): string {
  return [
    endpoint.baseUrl,
    endpoint.apiKey,
    String(endpoint.timeoutMs),
    endpoint.reasoningEffort
  ].join("::");
}

function makeUniqueProviderId(seed: string, used: Set<string>): string {
  const base = seed
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "") || "provider";

  if (!used.has(base)) {
    used.add(base);
    return base;
  }

  let index = 2;
  while (used.has(`${base}-${index}`)) {
    index += 1;
  }
  const next = `${base}-${index}`;
  used.add(next);
  return next;
}

async function fromLegacyRoleStoredConfig(stored: LegacyStoredRoleProviderConfig): Promise<ProviderConfig> {
  const endpointA = await fromLegacyRoleEndpoint(stored.providerA);
  const endpointB = await fromLegacyRoleEndpoint(stored.providerB);
  const endpointJudge = stored.providerJudge
    ? await fromLegacyRoleEndpoint(stored.providerJudge)
    : endpointB;

  const roleEntries: Array<{
    role: "modelA" | "modelB" | "judge";
    seed: string;
    endpoint: LegacyRoleEndpointRuntime;
  }> = [
      { role: "modelA", seed: "model-a", endpoint: endpointA },
      { role: "modelB", seed: "model-b", endpoint: endpointB },
      { role: "judge", seed: "judge", endpoint: endpointJudge }
    ];

  const providers: ProviderDefinition[] = [];
  const providerByFingerprint = new Map<string, ProviderDefinition>();
  const usedProviderIds = new Set<string>();
  const bindings: ProviderConfig["modelBindings"] = {
    modelA: { providerId: "", model: "", reasoningEffort: "medium" },
    modelB: { providerId: "", model: "", reasoningEffort: "medium" },
    judge: { providerId: "", model: "", reasoningEffort: "medium" }
  };

  for (const entry of roleEntries) {
    const fingerprint = buildEndpointFingerprint(entry.endpoint);
    let provider = providerByFingerprint.get(fingerprint);

    if (!provider) {
      provider = {
        id: makeUniqueProviderId(entry.seed, usedProviderIds),
        apiType: "openai",
        baseUrl: entry.endpoint.baseUrl,
        apiKey: entry.endpoint.apiKey,
        models: [...entry.endpoint.models],
        timeoutMs: entry.endpoint.timeoutMs
      };
      providers.push(provider);
      providerByFingerprint.set(fingerprint, provider);
    }

    provider.models = mergeModels(provider.models, [entry.endpoint.model]);
    bindings[entry.role] = {
      providerId: provider.id,
      model: entry.endpoint.model,
      reasoningEffort: entry.endpoint.reasoningEffort
    };
  }

  return normalizeProviderConfig({
    id: stored.id,
    providers,
    modelBindings: bindings
  });
}

async function writeCollection(collection: ProviderConfigCollection): Promise<ProviderConfigCollection> {
  const normalized = ensureCollection(collection);
  const storedConfigs = await Promise.all(normalized.configs.map((config) => toStoredConfig(config)));

  const payload: StoredProviderConfigCollection = {
    activeConfigId: normalized.activeConfigId,
    configs: storedConfigs
  };

  await chrome.storage.local.set({ [SETTINGS_KEY_V4]: payload });
  return normalized;
}

async function migrateLegacyIfNeeded(): Promise<ProviderConfigCollection | undefined> {
  const raw = (await chrome.storage.local.get([
    SETTINGS_KEY_V4,
    LEGACY_SETTINGS_KEY_V3,
    LEGACY_SETTINGS_KEY_V2,
    LEGACY_SETTINGS_KEY_V1
  ])) as Record<string, unknown>;

  const v4 = raw[SETTINGS_KEY_V4];
  if (isStoredCollection(v4)) {
    const configs = await Promise.all(v4.configs.map((item) => fromStoredConfig(item)));
    return ensureCollection({ activeConfigId: v4.activeConfigId, configs });
  }

  const v3 = raw[LEGACY_SETTINGS_KEY_V3];
  if (isStoredCollection(v3)) {
    const configs = await Promise.all(v3.configs.map((item) => fromStoredConfig(item)));
    const migrated = ensureCollection({ activeConfigId: v3.activeConfigId, configs });
    await writeCollection(migrated);
    await chrome.storage.local.remove(LEGACY_SETTINGS_KEY_V3);
    return migrated;
  }

  if (isLegacyStoredRoleCollection(v3)) {
    const configs = await Promise.all(v3.configs.map((item) => fromLegacyRoleStoredConfig(item)));
    const migrated = ensureCollection({ activeConfigId: v3.activeConfigId, configs });
    await writeCollection(migrated);
    await chrome.storage.local.remove(LEGACY_SETTINGS_KEY_V3);
    return migrated;
  }

  if (isLegacyStoredCollection(v3)) {
    const configs = await Promise.all(v3.configs.map((item) => fromLegacyStoredConfig(item)));
    const migrated = ensureCollection({ activeConfigId: v3.activeConfigId, configs });
    await writeCollection(migrated);
    await chrome.storage.local.remove(LEGACY_SETTINGS_KEY_V3);
    return migrated;
  }

  const v2 = raw[LEGACY_SETTINGS_KEY_V2];
  if (isLegacyStoredRoleCollection(v2)) {
    const configs = await Promise.all(v2.configs.map((item) => fromLegacyRoleStoredConfig(item)));
    const migrated = ensureCollection({ activeConfigId: v2.activeConfigId, configs });
    await writeCollection(migrated);
    await chrome.storage.local.remove(LEGACY_SETTINGS_KEY_V2);
    return migrated;
  }

  if (isLegacyStoredCollection(v2)) {
    const configs = await Promise.all(v2.configs.map((item) => fromLegacyStoredConfig(item)));
    const migrated = ensureCollection({ activeConfigId: v2.activeConfigId, configs });
    await writeCollection(migrated);
    await chrome.storage.local.remove(LEGACY_SETTINGS_KEY_V2);
    return migrated;
  }

  const v1 = raw[LEGACY_SETTINGS_KEY_V1];
  if (isLegacyStoredProviderConfig(v1)) {
    const config = await fromLegacyStoredConfig(v1);
    const migrated = ensureCollection({ activeConfigId: config.id, configs: [config] });
    await writeCollection(migrated);
    await chrome.storage.local.remove(LEGACY_SETTINGS_KEY_V1);
    return migrated;
  }

  return undefined;
}

export async function loadProviderConfigCollection(): Promise<ProviderConfigCollection> {
  const migrated = await migrateLegacyIfNeeded();
  if (migrated) return migrated;

  const defaults = buildDefaultCollection();
  await writeCollection(defaults);
  return defaults;
}

export async function upsertProviderConfig(
  config: ProviderConfig,
  options: { setActive?: boolean } = {}
): Promise<ProviderConfigCollection> {
  const collection = await loadProviderConfigCollection();
  const normalized = normalizeProviderConfig(config);

  const index = collection.configs.findIndex((item) => item.id === normalized.id);
  const configs = [...collection.configs];

  if (index >= 0) {
    configs[index] = normalized;
  } else {
    configs.push(normalized);
  }

  const setActive = options.setActive ?? true;
  return writeCollection({
    activeConfigId: setActive ? normalized.id : collection.activeConfigId,
    configs
  });
}

export async function setActiveProviderConfig(configId: string): Promise<ProviderConfigCollection> {
  const id = configId.trim();
  if (!id) {
    throw new Error("配置 ID 不能为空");
  }

  const collection = await loadProviderConfigCollection();
  if (!collection.configs.some((item) => item.id === id)) {
    throw new Error(`未找到配置：${id}`);
  }

  return writeCollection({
    activeConfigId: id,
    configs: collection.configs
  });
}

export async function deleteProviderConfig(configId: string): Promise<ProviderConfigCollection> {
  const id = configId.trim();
  if (!id) {
    throw new Error("配置 ID 不能为空");
  }

  const collection = await loadProviderConfigCollection();
  const configs = collection.configs.filter((item) => item.id !== id);

  if (configs.length === 0) {
    const defaults = buildDefaultCollection();
    await writeCollection(defaults);
    return defaults;
  }

  const activeConfigId = collection.activeConfigId === id ? configs[0].id : collection.activeConfigId;
  return writeCollection({ activeConfigId, configs });
}

export async function saveProviderConfig(config: ProviderConfig): Promise<void> {
  await upsertProviderConfig(config, { setActive: true });
}

export async function loadProviderConfig(): Promise<ProviderConfig> {
  return getActiveProviderConfig();
}

// ── Split storage keys (v1) ─────────────────────────────────────────────────
const PROVIDERS_KEY = "uiux_providers_v1";
const BINDING_CONFIGS_KEY = "uiux_binding_configs_v1";

// ── Stored types for split format ────────────────────────────────────────────
type StoredBindingConfig = {
  id: string;
  modelBindings: {
    modelA: StoredModelBinding;
    modelB: StoredModelBinding;
    judge: StoredModelBinding;
  };
};

type StoredBindingConfigCollection = {
  activeConfigId: string;
  configs: StoredBindingConfig[];
};

type StoredProvidersStore = {
  providers: StoredProviderDefinition[];
};

// ── Guards ───────────────────────────────────────────────────────────────────
function isStoredBindingConfig(value: unknown): value is StoredBindingConfig {
  if (!value || typeof value !== "object") return false;
  const c = value as Partial<StoredBindingConfig>;
  return (
    typeof c.id === "string" &&
    !!c.modelBindings &&
    typeof c.modelBindings === "object" &&
    isStoredModelBinding((c.modelBindings as Record<string, unknown>).modelA) &&
    isStoredModelBinding((c.modelBindings as Record<string, unknown>).modelB) &&
    isStoredModelBinding((c.modelBindings as Record<string, unknown>).judge)
  );
}

function isStoredBindingCollection(value: unknown): value is StoredBindingConfigCollection {
  if (!value || typeof value !== "object") return false;
  const c = value as Partial<StoredBindingConfigCollection>;
  return (
    typeof c.activeConfigId === "string" &&
    Array.isArray(c.configs) &&
    c.configs.every((item) => isStoredBindingConfig(item))
  );
}

function isStoredProvidersStore(value: unknown): value is StoredProvidersStore {
  if (!value || typeof value !== "object") return false;
  const c = value as Partial<StoredProvidersStore>;
  return Array.isArray(c.providers) && c.providers.every((item) => isStoredProviderDefinition(item));
}

// ── Default split data ────────────────────────────────────────────────────────
function buildDefaultProvidersStore(): ProvidersStore {
  return {
    providers: [cloneProvider(defaultProviderConfig.providers[0])]
  };
}

function buildDefaultBindingCollection(): BindingConfigCollection {
  return {
    activeConfigId: defaultProviderConfig.id,
    configs: [
      {
        id: defaultProviderConfig.id,
        modelBindings: {
          modelA: { ...defaultProviderConfig.modelBindings.modelA },
          modelB: { ...defaultProviderConfig.modelBindings.modelB },
          judge: { ...defaultProviderConfig.modelBindings.judge }
        }
      }
    ]
  };
}

// ── Migration from v4 → split format ─────────────────────────────────────────
async function migrateV4ToSplit(): Promise<void> {
  const raw = (await chrome.storage.local.get([
    SETTINGS_KEY_V4,
    LEGACY_SETTINGS_KEY_V3,
    LEGACY_SETTINGS_KEY_V2,
    LEGACY_SETTINGS_KEY_V1,
    PROVIDERS_KEY,
    BINDING_CONFIGS_KEY
  ])) as Record<string, unknown>;

  // Already migrated
  if (raw[PROVIDERS_KEY] !== undefined || raw[BINDING_CONFIGS_KEY] !== undefined) return;

  // Try to read from existing v4 (or legacy)
  let legacyCollection: ProviderConfigCollection | undefined;

  const v4 = raw[SETTINGS_KEY_V4];
  if (isStoredCollection(v4)) {
    const configs = await Promise.all(v4.configs.map((item) => fromStoredConfig(item)));
    legacyCollection = ensureCollection({ activeConfigId: v4.activeConfigId, configs });
  }

  if (!legacyCollection) {
    const v3 = raw[LEGACY_SETTINGS_KEY_V3];
    if (isStoredCollection(v3)) {
      const configs = await Promise.all(v3.configs.map((item) => fromStoredConfig(item)));
      legacyCollection = ensureCollection({ activeConfigId: v3.activeConfigId, configs });
    }
  }

  if (!legacyCollection) {
    // No legacy data — write defaults
    await writeProvidersStore(buildDefaultProvidersStore());
    await writeBindingCollection(buildDefaultBindingCollection());
    return;
  }

  // Extract providers from the first config (shared)
  const firstConfig = legacyCollection.configs[0];
  const providersStore: ProvidersStore = {
    providers: firstConfig ? firstConfig.providers.map((p) => cloneProvider(p)) : [cloneProvider(defaultProviderConfig.providers[0])]
  };

  // Convert each ProviderConfig into a BindingConfig
  const bindingConfigs: BindingConfig[] = legacyCollection.configs.map((config) => ({
    id: config.id,
    modelBindings: {
      modelA: { ...config.modelBindings.modelA },
      modelB: { ...config.modelBindings.modelB },
      judge: { ...config.modelBindings.judge }
    }
  }));

  const bindingCollection: BindingConfigCollection = {
    activeConfigId: legacyCollection.activeConfigId,
    configs: bindingConfigs
  };

  await writeProvidersStore(providersStore);
  await writeBindingCollection(bindingCollection);
}

// ── Write helpers ─────────────────────────────────────────────────────────────
async function writeProvidersStore(store: ProvidersStore): Promise<ProvidersStore> {
  const providers = store.providers
    .map((p) => normalizeProviderDefinition(p))
    .filter((p): p is ProviderDefinition => p !== null);

  const normalizedStore: ProvidersStore = { providers: providers.length > 0 ? providers : [cloneProvider(defaultProviderConfig.providers[0])] };
  const storedProviders = await Promise.all(normalizedStore.providers.map((p) => toStoredProvider(p)));
  const payload: StoredProvidersStore = { providers: storedProviders };
  await chrome.storage.local.set({ [PROVIDERS_KEY]: payload });
  return normalizedStore;
}

function ensureBindingCollection(collection: BindingConfigCollection): BindingConfigCollection {
  if (collection.configs.length === 0) return buildDefaultBindingCollection();
  const activeExists = collection.configs.some((c) => c.id === collection.activeConfigId);
  return {
    activeConfigId: activeExists ? collection.activeConfigId : collection.configs[0].id,
    configs: collection.configs
  };
}

async function writeBindingCollection(collection: BindingConfigCollection): Promise<BindingConfigCollection> {
  const normalized = ensureBindingCollection(collection);
  const payload: StoredBindingConfigCollection = {
    activeConfigId: normalized.activeConfigId,
    configs: normalized.configs.map((c) => ({
      id: c.id,
      modelBindings: {
        modelA: { providerId: c.modelBindings.modelA.providerId, model: c.modelBindings.modelA.model, reasoningEffort: normalizeReasoningEffort(c.modelBindings.modelA.reasoningEffort, "medium") },
        modelB: { providerId: c.modelBindings.modelB.providerId, model: c.modelBindings.modelB.model, reasoningEffort: normalizeReasoningEffort(c.modelBindings.modelB.reasoningEffort, "medium") },
        judge: { providerId: c.modelBindings.judge.providerId, model: c.modelBindings.judge.model, reasoningEffort: normalizeReasoningEffort(c.modelBindings.judge.reasoningEffort, "medium") }
      }
    }))
  };
  await chrome.storage.local.set({ [BINDING_CONFIGS_KEY]: payload });
  return normalized;
}

// ── Public API: Providers ─────────────────────────────────────────────────────
export async function loadProvidersStore(): Promise<ProvidersStore> {
  await migrateV4ToSplit();
  const raw = (await chrome.storage.local.get(PROVIDERS_KEY))[PROVIDERS_KEY];
  if (isStoredProvidersStore(raw)) {
    const providers = await Promise.all(raw.providers.map((p) => fromStoredProvider(p)));
    return { providers };
  }
  const defaults = buildDefaultProvidersStore();
  await writeProvidersStore(defaults);
  return defaults;
}

export async function saveProvidersStore(store: ProvidersStore): Promise<ProvidersStore> {
  await migrateV4ToSplit();
  return writeProvidersStore(store);
}

// ── Public API: Binding configs ───────────────────────────────────────────────
export async function loadBindingConfigCollection(): Promise<BindingConfigCollection> {
  await migrateV4ToSplit();
  const raw = (await chrome.storage.local.get(BINDING_CONFIGS_KEY))[BINDING_CONFIGS_KEY];
  if (isStoredBindingCollection(raw)) {
    return ensureBindingCollection({
      activeConfigId: raw.activeConfigId,
      configs: raw.configs.map((c) => ({
        id: c.id,
        modelBindings: {
          modelA: { providerId: c.modelBindings.modelA.providerId, model: c.modelBindings.modelA.model, reasoningEffort: normalizeReasoningEffort(c.modelBindings.modelA.reasoningEffort, "medium") },
          modelB: { providerId: c.modelBindings.modelB.providerId, model: c.modelBindings.modelB.model, reasoningEffort: normalizeReasoningEffort(c.modelBindings.modelB.reasoningEffort, "medium") },
          judge: { providerId: c.modelBindings.judge.providerId, model: c.modelBindings.judge.model, reasoningEffort: normalizeReasoningEffort(c.modelBindings.judge.reasoningEffort, "medium") }
        }
      }))
    });
  }
  const defaults = buildDefaultBindingCollection();
  await writeBindingCollection(defaults);
  return defaults;
}

export async function upsertBindingConfig(
  config: BindingConfig,
  options: { setActive?: boolean } = {}
): Promise<BindingConfigCollection> {
  const collection = await loadBindingConfigCollection();
  const index = collection.configs.findIndex((c) => c.id === config.id);
  const configs = [...collection.configs];
  if (index >= 0) {
    configs[index] = config;
  } else {
    configs.push(config);
  }
  return writeBindingCollection({
    activeConfigId: (options.setActive ?? true) ? config.id : collection.activeConfigId,
    configs
  });
}

export async function deleteBindingConfig(id: string): Promise<BindingConfigCollection> {
  const collection = await loadBindingConfigCollection();
  const configs = collection.configs.filter((c) => c.id !== id);
  if (configs.length === 0) {
    const defaults = buildDefaultBindingCollection();
    await writeBindingCollection(defaults);
    return defaults;
  }
  const activeConfigId = collection.activeConfigId === id ? configs[0].id : collection.activeConfigId;
  return writeBindingCollection({ activeConfigId, configs });
}

export async function setActiveBindingConfig(id: string): Promise<BindingConfigCollection> {
  const collection = await loadBindingConfigCollection();
  if (!collection.configs.some((c) => c.id === id)) {
    throw new Error(`未找到绑定配置：${id}`);
  }
  return writeBindingCollection({ ...collection, activeConfigId: id });
}

// ── Updated getActiveProviderConfig: combines split stores ────────────────────
export async function getActiveProviderConfig(): Promise<ProviderConfig> {
  const [providersStore, bindingCollection] = await Promise.all([
    loadProvidersStore(),
    loadBindingConfigCollection()
  ]);
  const activeBinding =
    bindingCollection.configs.find((c) => c.id === bindingCollection.activeConfigId) ??
    bindingCollection.configs[0];

  return normalizeProviderConfig({
    id: activeBinding.id,
    providers: providersStore.providers,
    modelBindings: activeBinding.modelBindings
  });
}
