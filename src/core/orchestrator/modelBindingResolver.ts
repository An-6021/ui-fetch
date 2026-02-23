import type {
  LlmProviderEndpointConfig,
  ModelBinding,
  ProviderConfig,
  ProviderDefinition
} from "@/core/schema/types";

export const MODEL_ROLE_KEYS = ["modelA", "modelB", "judge"] as const;

export type ModelRole = (typeof MODEL_ROLE_KEYS)[number];

export type ResolvedModelBinding = {
  role: ModelRole;
  binding: ModelBinding;
  provider: ProviderDefinition;
  endpoint: LlmProviderEndpointConfig;
};

const ROLE_LABELS: Record<ModelRole, string> = {
  modelA: "模型 A",
  modelB: "模型 B",
  judge: "仲裁模型"
};

export function resolveModelBinding(config: ProviderConfig, role: ModelRole): ResolvedModelBinding {
  const binding = config.modelBindings[role];
  if (!binding) {
    throw new Error(`配置缺少 ${ROLE_LABELS[role]} 绑定`);
  }

  const providerId = binding.providerId.trim();
  if (!providerId) {
    throw new Error(`${ROLE_LABELS[role]} 未绑定提供商`);
  }

  const provider = config.providers.find((item) => item.id === providerId);
  if (!provider) {
    throw new Error(`${ROLE_LABELS[role]} 绑定的提供商不存在：${providerId}`);
  }

  const baseUrl = provider.baseUrl.trim();
  if (!baseUrl) {
    throw new Error(`${ROLE_LABELS[role]} 绑定的提供商缺少 Base URL：${providerId}`);
  }

  const model = binding.model.trim();
  if (!model) {
    throw new Error(`${ROLE_LABELS[role]} 未选择模型`);
  }

  return {
    role,
    binding: {
      providerId,
      model,
      reasoningEffort: binding.reasoningEffort
    },
    provider,
    endpoint: {
      apiType: provider.apiType,
      baseUrl,
      apiKey: provider.apiKey,
      model,
      timeoutMs: provider.timeoutMs,
      reasoningEffort: binding.reasoningEffort
    }
  };
}

export function resolveAllModelBindings(config: ProviderConfig): Record<ModelRole, ResolvedModelBinding> {
  return {
    modelA: resolveModelBinding(config, "modelA"),
    modelB: resolveModelBinding(config, "modelB"),
    judge: resolveModelBinding(config, "judge")
  };
}

export function listRolesWithMissingApiKey(config: ProviderConfig): ModelRole[] {
  const missing: ModelRole[] = [];

  for (const role of MODEL_ROLE_KEYS) {
    try {
      const resolved = resolveModelBinding(config, role);
      if (!resolved.provider.apiKey.trim()) {
        missing.push(role);
      }
    } catch {
      missing.push(role);
    }
  }

  return missing;
}
