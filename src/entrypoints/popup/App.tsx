import { useEffect, useState } from "react";
import type { ExtensionMessage, MessageResponse } from "@/core/messages/protocol";
import type {
  LlmReasoningEffort,
  ModelBinding,
  ProviderConfig,
  ProviderConfigCollection,
  ProviderDefinition,
  ProviderApiType
} from "@/core/schema/types";
import { Plus, Trash2, Save, RefreshCw } from "lucide-react";

const DEFAULT_TIMEOUT_SECONDS = 300;
const MIN_TIMEOUT_SECONDS = 5;
const MAX_TIMEOUT_SECONDS = 1200;
const MODEL_ROLES = ["modelA", "modelB", "judge"] as const;
type ModelRole = (typeof MODEL_ROLES)[number];

const ROLE_LABELS: Record<ModelRole, string> = {
  modelA: "模型 A",
  modelB: "模型 B",
  judge: "仲裁/整合模型"
};

const REASONING_OPTIONS: Array<{ value: LlmReasoningEffort; label: string }> = [
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" }
];

const API_TYPE_OPTIONS: Array<{ value: ProviderApiType; label: string }> = [
  { value: "openai", label: "OpenAI Compatible" },
  { value: "openai-response", label: "OpenAI Response" },
  { value: "anthropic", label: "Anthropic" },
  { value: "gemini", label: "Google Gemini" },
  { value: "azure", label: "Azure OpenAI" }
];

const DEFAULT_PROVIDER: ProviderDefinition = {
  id: "openai-compat",
  apiType: "openai",
  baseUrl: "https://api.openai.com/v1",
  apiKey: "",
  models: ["gpt-4.1-mini", "gpt-4.1", "gpt-4o-mini", "gpt-4o"],
  timeoutMs: DEFAULT_TIMEOUT_SECONDS * 1000
};

const EMPTY_CONFIG: ProviderConfig = {
  id: "default-openai-compat",
  providers: [{ ...DEFAULT_PROVIDER, models: [...DEFAULT_PROVIDER.models] }],
  modelBindings: {
    modelA: {
      providerId: DEFAULT_PROVIDER.id,
      model: "gpt-4.1-mini",
      reasoningEffort: "medium"
    },
    modelB: {
      providerId: DEFAULT_PROVIDER.id,
      model: "gpt-4.1",
      reasoningEffort: "medium"
    },
    judge: {
      providerId: DEFAULT_PROVIDER.id,
      model: "gpt-4.1",
      reasoningEffort: "medium"
    }
  }
};

function normalizeTimeoutSeconds(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TIMEOUT_SECONDS;
  return Math.max(MIN_TIMEOUT_SECONDS, Math.min(MAX_TIMEOUT_SECONDS, Math.round(value)));
}

function isModelListData(value: unknown): value is { models: string[] } {
  return (
    !!value &&
    typeof value === "object" &&
    "models" in value &&
    Array.isArray((value as { models?: unknown }).models) &&
    (value as { models: unknown[] }).models.every((item) => typeof item === "string")
  );
}

function mergeModelList(current: string[], incoming: string[]): string[] {
  const merged = new Set<string>();
  for (const source of [current, incoming]) {
    for (const item of source) {
      const value = item.trim();
      if (value) merged.add(value);
    }
  }
  return Array.from(merged);
}

function isReasoningEffort(value: unknown): value is LlmReasoningEffort {
  return value === "low" || value === "medium" || value === "high";
}

function isModelBinding(value: unknown): value is ModelBinding {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ModelBinding>;
  return typeof candidate.providerId === "string" && typeof candidate.model === "string" && isReasoningEffort(candidate.reasoningEffort);
}

function isProviderDefinition(value: unknown): value is ProviderDefinition {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ProviderDefinition>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.baseUrl === "string" &&
    typeof candidate.apiKey === "string" &&
    Array.isArray(candidate.models) &&
    candidate.models.every((model) => typeof model === "string") &&
    typeof candidate.timeoutMs === "number"
  );
}

function isProviderConfigCollection(value: unknown): value is ProviderConfigCollection {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ProviderConfigCollection>;
  return (
    typeof candidate.activeConfigId === "string" &&
    Array.isArray(candidate.configs) &&
    candidate.configs.every(
      (item) =>
        typeof item?.id === "string" &&
        Array.isArray(item?.providers) &&
        item.providers.every((provider) => isProviderDefinition(provider)) &&
        !!item?.modelBindings &&
        isModelBinding(item.modelBindings.modelA) &&
        isModelBinding(item.modelBindings.modelB) &&
        isModelBinding(item.modelBindings.judge)
    )
  );
}

function makeUniqueDraftId(existingIds: string[]): string {
  const existing = new Set(existingIds);
  const seed = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
  const base = `配置-${seed}`;
  if (!existing.has(base)) return base;
  let index = 2;
  while (existing.has(`${base}-${index}`)) index += 1;
  return `${base}-${index}`;
}

function makeUniqueProviderId(existingIds: string[]): string {
  const existing = new Set(existingIds.map((item) => item.trim()).filter(Boolean));
  const base = "provider";
  if (!existing.has(base)) return base;
  let index = 2;
  while (existing.has(`${base}-${index}`)) index += 1;
  return `${base}-${index}`;
}

function pickRoleFallbackModel(role: ModelRole, provider: ProviderDefinition): string {
  if (provider.models.length === 0) return "";
  if (role === "modelA" && provider.models.includes("gpt-4.1-mini")) return "gpt-4.1-mini";
  if ((role === "modelB" || role === "judge") && provider.models.includes("gpt-4.1")) return "gpt-4.1";
  return provider.models[0];
}

function normalizeDraft(config: ProviderConfig): ProviderConfig {
  const usedIds = new Set<string>();

  const providers = config.providers
    .map((provider, index) => {
      const rawId = provider.id.trim() || `provider-${index + 1}`;
      let nextId = rawId;
      let suffix = 2;
      while (usedIds.has(nextId)) {
        nextId = `${rawId}-${suffix}`;
        suffix += 1;
      }
      usedIds.add(nextId);

      return {
        id: nextId,
        apiType: provider.apiType ?? "openai",
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        models: mergeModelList(provider.models ?? [], []),
        timeoutMs: normalizeTimeoutSeconds(Math.round(provider.timeoutMs / 1000)) * 1000
      } satisfies ProviderDefinition;
    })
    .filter((provider) => provider.id.trim().length > 0);

  if (providers.length === 0) {
    providers.push({ ...DEFAULT_PROVIDER, models: [...DEFAULT_PROVIDER.models] });
  }

  const providerMap = new Map(providers.map((provider) => [provider.id, provider]));
  const firstProvider = providers[0];

  const normalizeBinding = (role: ModelRole): ModelBinding => {
    const input = config.modelBindings?.[role];
    const providerId = input?.providerId?.trim() ?? "";
    const provider = providerMap.get(providerId) ?? firstProvider;

    let model = input?.model?.trim() ?? "";
    if (!model) {
      model = pickRoleFallbackModel(role, provider);
    }

    if (model && provider.models.length > 0 && !provider.models.includes(model)) {
      model = provider.models[0];
    }

    if (model && !provider.models.includes(model)) {
      provider.models = mergeModelList(provider.models, [model]);
    }

    return {
      providerId: provider.id,
      model,
      reasoningEffort: isReasoningEffort(input?.reasoningEffort) ? input.reasoningEffort : "medium"
    };
  };

  return {
    id: config.id,
    providers,
    modelBindings: {
      modelA: normalizeBinding("modelA"),
      modelB: normalizeBinding("modelB"),
      judge: normalizeBinding("judge")
    }
  };
}

export function App() {
  const [collection, setCollection] = useState<ProviderConfigCollection>({ activeConfigId: "", configs: [] });
  const [selectedId, setSelectedId] = useState("");
  const [draft, setDraft] = useState<ProviderConfig>(normalizeDraft(EMPTY_CONFIG));
  const [draftMode, setDraftMode] = useState<"existing" | "new">("existing");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string>("");
  const [modelDraft, setModelDraft] = useState<Record<string, string>>({});
  const [modelLoading, setModelLoading] = useState<Record<string, boolean>>({});
  const [settingsPage, setSettingsPage] = useState<"providers" | "bindings">("providers");
  const [activeProviderId, setActiveProviderId] = useState("");

  const applyDraft = (updater: (current: ProviderConfig) => ProviderConfig) => {
    setDraft((current) => normalizeDraft(updater(current)));
  };

  const applyCollection = (payload: ProviderConfigCollection) => {
    setCollection(payload);
    const active = payload.configs.find((item) => item.id === payload.activeConfigId) ?? payload.configs[0] ?? EMPTY_CONFIG;
    const normalized = normalizeDraft(active);
    setSelectedId(normalized.id);
    setDraft(normalized);
    setDraftMode("existing");
    setModelDraft({});
    setActiveProviderId(normalized.providers[0]?.id ?? "");
  };

  useEffect(() => {
    if (draft.providers.length === 0) {
      if (activeProviderId) setActiveProviderId("");
      return;
    }
    if (!draft.providers.some((provider) => provider.id === activeProviderId)) {
      setActiveProviderId(draft.providers[0].id);
    }
  }, [draft.providers, activeProviderId]);

  const load = async () => {
    setMessage("");
    try {
      const response = (await chrome.runtime.sendMessage({ type: "uiux/list-provider-configs" } as ExtensionMessage)) as MessageResponse;
      if (!response.ok) throw new Error(response.error);
      if (!isProviderConfigCollection(response.data)) throw new Error("配置数据格式错误");
      applyCollection(response.data);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "加载失败");
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const selectConfig = async (id: string) => {
    const next = collection.configs.find((item) => item.id === id);
    if (!next) return;

    setSelectedId(id);
    const normalized = normalizeDraft(next);
    setDraft(normalized);
    setDraftMode("existing");
    setMessage("");
    setModelDraft({});
    setActiveProviderId(normalized.providers[0]?.id ?? "");

    try {
      const response = (await chrome.runtime.sendMessage({
        type: "uiux/set-active-provider-config",
        payload: { id }
      } as ExtensionMessage)) as MessageResponse;

      if (!response.ok) throw new Error(response.error);
      if (isProviderConfigCollection(response.data)) applyCollection(response.data);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "切换失败");
    }
  };

  const newDraft = () => {
    setDraftMode("new");
    setSelectedId("");
    const normalized = normalizeDraft({
      ...EMPTY_CONFIG,
      id: makeUniqueDraftId(collection.configs.map((item) => item.id))
    });
    setDraft(normalized);
    setModelDraft({});
    setActiveProviderId(normalized.providers[0]?.id ?? "");
    setMessage("已创建新配置草稿");
  };

  const onSave = async () => {
    setSaving(true);
    setMessage("");

    try {
      const id = draft.id.trim();
      if (!id) throw new Error("配置 ID 不能为空");

      const hasEmpty = draft.providers.some(p => !p.id.trim());
      if (hasEmpty) throw new Error("存在空的提供商 ID，请先填写完整！");

      const response = (await chrome.runtime.sendMessage({
        type: "uiux/upsert-provider-config",
        payload: {
          config: normalizeDraft({ ...draft, id }),
          setActive: true
        }
      } as ExtensionMessage)) as MessageResponse;

      if (!response.ok) throw new Error(response.error);
      if (!isProviderConfigCollection(response.data)) throw new Error("配置数据格式错误");

      applyCollection(response.data);
      setMessage(draftMode === "new" ? "配置已新增并激活" : "配置已更新并激活");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const onDelete = async () => {
    if (draftMode === "new") {
      const active = collection.configs.find((item) => item.id === collection.activeConfigId);
      if (active) {
        const normalized = normalizeDraft(active);
        setDraftMode("existing");
        setSelectedId(active.id);
        setDraft(normalized);
        setActiveProviderId(normalized.providers[0]?.id ?? "");
      }
      setMessage("");
      setModelDraft({});
      return;
    }

    const id = selectedId || draft.id;
    if (!id) return;

    const confirmed = window.confirm(`确定删除配置「${id}」吗？`);
    if (!confirmed) return;

    try {
      const response = (await chrome.runtime.sendMessage({
        type: "uiux/delete-provider-config",
        payload: { id }
      } as ExtensionMessage)) as MessageResponse;

      if (!response.ok) throw new Error(response.error);
      if (!isProviderConfigCollection(response.data)) throw new Error("配置数据格式错误");

      applyCollection(response.data);
      setMessage("配置已删除");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "删除失败");
    }
  };

  const patchProvider = (
    providerId: string,
    updater: (provider: ProviderDefinition) => ProviderDefinition,
    options: { previousProviderId?: string } = {}
  ) => {
    setDraft((prev) => {
      let updatedProviderId = providerId;
      const providers = prev.providers.map((provider) => {
        if (provider.id !== providerId) return provider;
        const updated = updater(provider);
        updatedProviderId = updated.id;
        return updated;
      });
      const previousId = options.previousProviderId;
      if (!previousId) {
        return { ...prev, providers };
      }

      const modelBindings = { ...prev.modelBindings };

      for (const role of MODEL_ROLES) {
        if (modelBindings[role].providerId === previousId) {
          modelBindings[role] = {
            ...modelBindings[role],
            providerId: updatedProviderId
          };
        }
      }

      return {
        ...prev,
        providers,
        modelBindings
      };
    });
  };

  const addProvider = () => {
    const id = makeUniqueProviderId(draft.providers.map((provider) => provider.id));
    applyDraft((prev) => ({
      ...prev,
      providers: [
        ...prev.providers,
        {
          id,
          apiType: prev.providers[0]?.apiType ?? DEFAULT_PROVIDER.apiType,
          baseUrl: prev.providers[0]?.baseUrl ?? DEFAULT_PROVIDER.baseUrl,
          apiKey: "",
          models: [],
          timeoutMs: DEFAULT_TIMEOUT_SECONDS * 1000
        }
      ]
    }));
    setActiveProviderId(id);
  };

  const removeProvider = (providerId: string) => {
    applyDraft((prev) => {
      if (prev.providers.length <= 1) return prev;

      const providers = prev.providers.filter((provider) => provider.id !== providerId);
      const fallbackProvider = providers[0];
      const modelBindings = { ...prev.modelBindings };

      for (const role of MODEL_ROLES) {
        if (modelBindings[role].providerId !== providerId) continue;
        modelBindings[role] = {
          providerId: fallbackProvider.id,
          model: fallbackProvider.models[0] ?? "",
          reasoningEffort: "medium"
        };
      }

      return {
        ...prev,
        providers,
        modelBindings
      };
    });
  };

  const setBindingProvider = (role: ModelRole, providerId: string) => {
    applyDraft((prev) => ({
      ...prev,
      modelBindings: {
        ...prev.modelBindings,
        [role]: {
          providerId,
          model: prev.modelBindings[role].model
        }
      }
    }));
  };

  const setBindingModel = (role: ModelRole, model: string) => {
    applyDraft((prev) => ({
      ...prev,
      modelBindings: {
        ...prev.modelBindings,
        [role]: {
          ...prev.modelBindings[role],
          model
        }
      }
    }));
  };

  const setBindingReasoningEffort = (role: ModelRole, reasoningEffort: LlmReasoningEffort) => {
    applyDraft((prev) => ({
      ...prev,
      modelBindings: {
        ...prev.modelBindings,
        [role]: {
          ...prev.modelBindings[role],
          reasoningEffort
        }
      }
    }));
  };

  const addCustomModel = (providerId: string) => {
    const model = (modelDraft[providerId] ?? "").trim();
    if (!model) return;

    patchProvider(providerId, (provider) => ({
      ...provider,
      models: mergeModelList(provider.models, [model])
    }));
    setModelDraft((prev) => ({ ...prev, [providerId]: "" }));
  };

  const removeCustomModel = (providerId: string, model: string) => {
    applyDraft((prev) => {
      const providers = prev.providers.map((provider) => {
        if (provider.id !== providerId) return provider;
        return {
          ...provider,
          models: provider.models.filter((item) => item !== model)
        };
      });

      const nextProvider = providers.find((provider) => provider.id === providerId);
      const fallbackModel = nextProvider?.models[0] ?? "";
      const modelBindings = { ...prev.modelBindings };

      for (const role of MODEL_ROLES) {
        if (modelBindings[role].providerId === providerId && modelBindings[role].model === model) {
          modelBindings[role] = {
            ...modelBindings[role],
            model: fallbackModel
          };
        }
      }

      return {
        ...prev,
        providers,
        modelBindings
      };
    });
  };

  const fetchProviderModels = async (providerId: string) => {
    const provider = draft.providers.find((item) => item.id === providerId);
    if (!provider) return;

    if (!provider.baseUrl.trim()) {
      setMessage("请先填写服务地址");
      return;
    }
    if (!provider.apiKey.trim()) {
      setMessage("请先填写 API 密钥");
      return;
    }

    setModelLoading((prev) => ({ ...prev, [providerId]: true }));
    setMessage("");
    try {
      const response = (await chrome.runtime.sendMessage({
        type: "uiux/fetch-provider-models",
        payload: {
          baseUrl: provider.baseUrl,
          apiKey: provider.apiKey
        }
      } as ExtensionMessage)) as MessageResponse;
      if (!response.ok) throw new Error(response.error);
      const data = response.data;
      if (!isModelListData(data)) throw new Error("模型列表数据格式错误");

      patchProvider(providerId, (current) => ({
        ...current,
        models: mergeModelList(current.models, data.models)
      }));
      setMessage(`提供商 ${providerId} 已拉取 ${data.models.length} 个模型`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "拉取模型列表失败");
    } finally {
      setModelLoading((prev) => ({ ...prev, [providerId]: false }));
    }
  };

  const selectedProvider = draft.providers.find((provider) => provider.id === activeProviderId) ?? draft.providers[0];

  const renderProviderEditor = (provider: ProviderDefinition) => {
    const models = provider.models;

    return (
      <section>
        <h2>提供商：{provider.id}</h2>
        <label>
          <span>提供商 ID</span>
          <input
            value={provider.id}
            onChange={(event) => {
              const nextId = event.target.value;
              const duplicated = draft.providers.some(
                (item) => item.id !== provider.id && item.id.trim() === nextId.trim() && nextId.trim()
              );
              if (duplicated) {
                setMessage(`提供商 ID 已存在：${nextId.trim()}`);
                return;
              }
              if (message) setMessage("");
              patchProvider(
                provider.id,
                (prev) => ({
                  ...prev,
                  id: nextId
                }),
                { previousProviderId: provider.id }
              );
              setActiveProviderId(nextId);
            }}
            placeholder="provider-x"
          />
        </label>
        <label>
          <span>服务地址类型 (API Interface)</span>
          <select
            value={provider.apiType}
            onChange={(event) =>
              patchProvider(provider.id, (prev) => ({
                ...prev,
                apiType: event.target.value as ProviderApiType
              }))
            }
          >
            {API_TYPE_OPTIONS.map((opt) => (
              <option key={`api-type-${provider.id}-${opt.value}`} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>自定义服务地址</span>
          <input
            value={provider.baseUrl}
            onChange={(event) =>
              patchProvider(provider.id, (prev) => ({
                ...prev,
                baseUrl: event.target.value
              }))
            }
            placeholder="https://..."
          />
        </label>
        <label>
          <span>API 密钥</span>
          <input
            type="password"
            value={provider.apiKey}
            onChange={(event) =>
              patchProvider(provider.id, (prev) => ({
                ...prev,
                apiKey: event.target.value
              }))
            }
            placeholder="sk-..."
          />
        </label>
        <label>
          <span>超时（秒，默认 300，最长 1200）</span>
          <input
            type="number"
            min={MIN_TIMEOUT_SECONDS}
            max={MAX_TIMEOUT_SECONDS}
            value={Math.round(provider.timeoutMs / 1000)}
            onChange={(event) =>
              patchProvider(provider.id, (prev) => ({
                ...prev,
                timeoutMs: normalizeTimeoutSeconds(Number(event.target.value)) * 1000
              }))
            }
          />
        </label>

        <div className="row-actions">
          <button
            type="button"
            className="secondary-btn icon-btn"
            disabled={Boolean(modelLoading[provider.id])}
            onClick={() => {
              void fetchProviderModels(provider.id);
            }}
          >
            <RefreshCw size={13} className={modelLoading[provider.id] ? "spin" : ""} />
            {modelLoading[provider.id] ? "拉取中..." : "获取模型"}
          </button>
          <button
            type="button"
            className="danger-btn icon-btn"
            disabled={draft.providers.length <= 1}
            onClick={() => removeProvider(provider.id)}
          >
            <Trash2 size={13} />
            删除
          </button>
        </div>

        <label>
          <span>新增自定义模型</span>
          <div className="row-actions">
            <input
              value={modelDraft[provider.id] ?? ""}
              onChange={(event) => setModelDraft((prev) => ({ ...prev, [provider.id]: event.target.value }))}
              placeholder="例如：gpt-4.1-mini"
            />
            <button type="button" className="secondary-btn icon-btn" onClick={() => addCustomModel(provider.id)}>
              <Plus size={13} />添加
            </button>
          </div>
        </label>

        {models.length > 0 ? (
          <div className="model-list">
            {models.map((model) => (
              <button
                key={`remove-${provider.id}-${model}`}
                type="button"
                className="secondary-btn"
                aria-label={`移除模型 ${model}`}
                onClick={() => removeCustomModel(provider.id, model)}
              >
                {model} <Trash2 size={12} style={{ marginLeft: '4px' }} />
              </button>
            ))}
          </div>
        ) : (
          <p className="status">尚未配置可选模型</p>
        )}
      </section>
    );
  };

  const renderBindingEditor = (role: ModelRole) => {
    const binding = draft.modelBindings[role];
    const provider = draft.providers.find((item) => item.id === binding.providerId) ?? draft.providers[0];
    const modelOptions = provider
      ? mergeModelList(provider.models, binding.model ? [binding.model] : [])
      : [];

    return (
      <section key={`binding-${role}`}>
        <h2>{ROLE_LABELS[role]}</h2>
        <label>
          <span>绑定提供商</span>
          <select
            value={binding.providerId}
            onChange={(event) => setBindingProvider(role, event.target.value)}
            disabled={draft.providers.length === 0}
          >
            {draft.providers.map((item) => (
              <option key={`provider-option-${role}-${item.id}`} value={item.id}>
                {item.id}
              </option>
            ))}
          </select>
        </label>

        <label>
          <span>绑定模型</span>
          <select
            value={binding.model}
            onChange={(event) => setBindingModel(role, event.target.value)}
            disabled={!provider || modelOptions.length === 0}
          >
            {modelOptions.length === 0 ? <option value="">当前提供商暂无模型</option> : null}
            {modelOptions.map((model) => (
              <option key={`binding-model-${role}-${model}`} value={model}>
                {model}
              </option>
            ))}
          </select>
        </label>

        <label>
          <span>思考级别</span>
          <select
            value={binding.reasoningEffort}
            onChange={(event) => setBindingReasoningEffort(role, event.target.value as LlmReasoningEffort)}
          >
            {REASONING_OPTIONS.map((option) => (
              <option key={`reasoning-${role}-${option.value}`} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </section>
    );
  };

  return (
    <main className="popup">
      <h1>模型配置</h1>

      <label>
        <span>配置列表</span>
        <select
          value={selectedId}
          onChange={(event) => {
            void selectConfig(event.target.value);
          }}
          disabled={collection.configs.length === 0}
        >
          {collection.configs.map((item) => (
            <option key={item.id} value={item.id}>
              {item.id}
              {item.id === collection.activeConfigId ? "（当前激活）" : ""}
            </option>
          ))}
        </select>
      </label>

      <div className="row-actions">
        <button type="button" className="secondary-btn icon-btn" onClick={newDraft}>
          <Plus size={13} />
          新增
        </button>
        <button type="button" className="danger-btn icon-btn" onClick={onDelete}>
          <Trash2 size={13} />
          {draftMode === "new" ? "取消" : "删除"}
        </button>
      </div>

      <label>
        <span>配置 ID</span>
        <input
          value={draft.id}
          onChange={(event) => setDraft((prev) => ({ ...prev, id: event.target.value }))}
          disabled={draftMode === "existing"}
        />
      </label>

      <div className="subtabs">
        <button
          type="button"
          className={settingsPage === "providers" ? "subtab active" : "subtab"}
          onClick={() => setSettingsPage("providers")}
        >
          提供商配置
        </button>
        <button
          type="button"
          className={settingsPage === "bindings" ? "subtab active" : "subtab"}
          onClick={() => setSettingsPage("bindings")}
        >
          三模型绑定
        </button>
      </div>

      {settingsPage === "providers" ? (
        <section className="provider-page">
          <div className="provider-tabs">
            {draft.providers.map((provider) => (
              <button
                key={`provider-tab-${provider.id}`}
                type="button"
                className={provider.id === activeProviderId ? "provider-tab active" : "provider-tab"}
                onClick={() => setActiveProviderId(provider.id)}
              >
                {provider.id}
              </button>
            ))}
            <button type="button" className="provider-add" onClick={addProvider}>
              + 新增提供商
            </button>
          </div>
          {selectedProvider ? renderProviderEditor(selectedProvider) : <p className="status">暂无提供商</p>}
        </section>
      ) : (
        <section>
          {MODEL_ROLES.map((role) => renderBindingEditor(role))}
        </section>
      )}

      <button type="button" className="icon-btn" onClick={onSave} disabled={saving}>
        <Save size={14} />
        {saving ? "保存中..." : draftMode === "new" ? "新增并激活" : "保存并激活"}
      </button>

      <p className="status">{message}</p>
    </main>
  );
}
