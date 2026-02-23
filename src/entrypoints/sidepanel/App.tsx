import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronRight,
  Plus,
  RefreshCw,
  Save,
  Settings2,
  Trash2,
  X
} from "lucide-react";
import { features } from "@/core/config/features";
import type { ExtensionMessage, MessageResponse } from "@/core/messages/protocol";
import type {
  AnalysisFlowLiveStep,
  AnalysisQueueState,
  AnalysisQueueTask,
  AnalysisRequest,
  BindingConfig,
  BindingConfigCollection,
  FinalAnalysisOutput,
  LlmReasoningEffort,
  ModelBinding,
  ProviderDefinition,
  ProvidersStore,
  ProviderApiType
} from "@/core/schema/types";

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

const DEFAULT_PROVIDER: ProviderDefinition = {
  id: "openai-compat",
  apiType: "openai",
  baseUrl: "https://api.openai.com/v1",
  apiKey: "",
  models: ["gpt-4.1-mini", "gpt-4.1", "gpt-4o-mini", "gpt-4o"],
  timeoutMs: DEFAULT_TIMEOUT_SECONDS * 1000
};

const DEFAULT_BINDING: BindingConfig = {
  id: "default-openai-compat",
  modelBindings: {
    modelA: { providerId: DEFAULT_PROVIDER.id, model: "gpt-4.1-mini", reasoningEffort: "medium" },
    modelB: { providerId: DEFAULT_PROVIDER.id, model: "gpt-4.1", reasoningEffort: "medium" },
    judge: { providerId: DEFAULT_PROVIDER.id, model: "gpt-4.1", reasoningEffort: "medium" }
  }
};

const EMPTY_BINDING_COLLECTION: BindingConfigCollection = {
  activeConfigId: "",
  configs: []
};

const EMPTY_QUEUE_STATE: AnalysisQueueState = {
  tasks: [],
  activeRunId: "",
  running: false,
  activeFlow: [],
  updatedAt: new Date(0).toISOString()
};

const REASONING_OPTIONS: Array<{ value: LlmReasoningEffort; label: string }> = [
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" }
];

const API_TYPE_OPTIONS: Array<{ value: ProviderApiType; label: string }> = [
  { value: "openai", label: "OpenAI 兼容 (OpenAI Compatible)" },
  { value: "openai-response", label: "OpenAI 整包/Response (OpenAI Response)" },
  { value: "anthropic", label: "Anthropic" },
  { value: "gemini", label: "Google Gemini" },
  { value: "azure", label: "Azure OpenAI" }
];

type CustomSelectOption = {
  value: string;
  label: string;
  disabled?: boolean;
};

function downloadText(filename: string, text: string): void {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function normalizeTimeoutSeconds(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TIMEOUT_SECONDS;
  return Math.max(MIN_TIMEOUT_SECONDS, Math.min(MAX_TIMEOUT_SECONDS, Math.round(value)));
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

function isModelListData(value: unknown): value is { models: string[] } {
  return (
    !!value &&
    typeof value === "object" &&
    "models" in value &&
    Array.isArray((value as { models?: unknown }).models) &&
    (value as { models: unknown[] }).models.every((item) => typeof item === "string")
  );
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

function isBindingConfigCollection(value: unknown): value is BindingConfigCollection {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<BindingConfigCollection>;
  return (
    typeof candidate.activeConfigId === "string" &&
    Array.isArray(candidate.configs) &&
    candidate.configs.every(
      (item) =>
        typeof item?.id === "string" &&
        !!item?.modelBindings &&
        isModelBinding(item.modelBindings.modelA) &&
        isModelBinding(item.modelBindings.modelB) &&
        isModelBinding(item.modelBindings.judge)
    )
  );
}

function isProvidersStore(value: unknown): value is ProvidersStore {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ProvidersStore>;
  return Array.isArray(candidate.providers) && candidate.providers.every((p) => isProviderDefinition(p));
}

function isAnalysisQueueState(value: unknown): value is AnalysisQueueState {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<AnalysisQueueState>;
  return (
    typeof candidate.activeRunId === "string" &&
    typeof candidate.running === "boolean" &&
    Array.isArray(candidate.activeFlow) &&
    typeof candidate.updatedAt === "string" &&
    Array.isArray(candidate.tasks)
  );
}

function makeUniqueDraftId(existingIds: string[]): string {
  const normalized = new Set(existingIds);
  const seed = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
  const base = `配置-${seed}`;

  if (!normalized.has(base)) return base;

  let suffix = 2;
  while (normalized.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  return `${base}-${suffix}`;
}

function makeUniqueProviderId(existingIds: string[]): string {
  const normalized = new Set(existingIds.map((item) => item.trim()).filter(Boolean));
  const base = "provider";
  if (!normalized.has(base)) return base;

  let suffix = 2;
  while (normalized.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  return `${base}-${suffix}`;
}

function pickRoleFallbackModel(role: ModelRole, provider: ProviderDefinition): string {
  if (provider.models.length === 0) return "";
  if (role === "modelA" && provider.models.includes("gpt-4.1-mini")) return "gpt-4.1-mini";
  if ((role === "modelB" || role === "judge") && provider.models.includes("gpt-4.1")) return "gpt-4.1";
  return provider.models[0];
}

function normalizeProvidersDraft(providers: ProviderDefinition[]): ProviderDefinition[] {
  const usedIds = new Set<string>();
  const result = providers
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
    .filter((p) => p.id.trim().length > 0);
  if (result.length === 0) {
    return [{ ...DEFAULT_PROVIDER, models: [...DEFAULT_PROVIDER.models] }];
  }
  return result;
}

function normalizeBindingDraft(binding: BindingConfig, providers: ProviderDefinition[]): BindingConfig {
  const providerMap = new Map(providers.map((p) => [p.id, p]));
  const firstProvider = providers[0] ?? { ...DEFAULT_PROVIDER, models: [...DEFAULT_PROVIDER.models] };

  const normalizeBinding = (role: ModelRole): ModelBinding => {
    const input = binding.modelBindings?.[role];
    const providerId = input?.providerId?.trim() ?? "";
    const provider = providerMap.get(providerId) ?? firstProvider;
    let model = input?.model?.trim() ?? "";
    if (!model) model = pickRoleFallbackModel(role, provider);
    if (model && provider.models.length > 0 && !provider.models.includes(model)) {
      model = provider.models[0];
    }
    return { providerId: provider.id, model, reasoningEffort: isReasoningEffort(input?.reasoningEffort) ? input.reasoningEffort : "medium" };
  };

  return {
    id: binding.id,
    modelBindings: {
      modelA: normalizeBinding("modelA"),
      modelB: normalizeBinding("modelB"),
      judge: normalizeBinding("judge")
    }
  };
}

function formatFlowStatus(status: "running" | "success" | "failed" | "skipped"): string {
  switch (status) {
    case "running":
      return "进行中";
    case "success":
      return "成功";
    case "failed":
      return "失败";
    default:
      return "跳过";
  }
}

function formatDuration(durationMs: number): string {
  if (durationMs < 1000) return `${durationMs}ms`;
  return `${(durationMs / 1000).toFixed(2)}s`;
}

function formatTaskStatus(status: AnalysisQueueTask["status"]): string {
  switch (status) {
    case "queued":
      return "排队中";
    case "running":
      return "进行中";
    case "success":
      return "完成";
    default:
      return "失败";
  }
}

function CustomSelect(props: {
  value: string;
  options: CustomSelectOption[];
  placeholder?: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}): JSX.Element {
  const { value, options, placeholder = "请选择", disabled = false, onChange } = props;
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const selected = options.find((item) => item.value === value);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (!rootRef.current) return;
      if (event.target instanceof Node && rootRef.current.contains(event.target)) return;
      setOpen(false);
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleEscape);
    };
  }, []);

  return (
    <div className={`custom-select ${disabled ? "is-disabled" : ""}`} ref={rootRef}>
      <button
        type="button"
        className="custom-select-trigger"
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="custom-select-value">{selected?.label ?? placeholder}</span>
        <span className={`custom-select-icon ${open ? "is-open" : ""}`} aria-hidden="true">
          ▾
        </span>
      </button>

      {open && !disabled ? (
        <ul className="custom-select-menu" role="listbox">
          {options.map((item) => {
            const isSelected = item.value === value;
            return (
              <li key={item.value}>
                <button
                  type="button"
                  className={`custom-select-option ${isSelected ? "is-selected" : ""}`}
                  role="option"
                  aria-selected={isSelected}
                  disabled={item.disabled}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (item.disabled) return;
                    onChange(item.value);
                    setOpen(false);
                  }}
                >
                  {item.label}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

export function App() {
  const [viewMode, setViewMode] = useState<"analysis" | "settings">("analysis");

  const [nowTs, setNowTs] = useState(() => Date.now());
  const [error, setError] = useState<string>("");
  const [result, setResult] = useState<FinalAnalysisOutput | null>(null);
  const [liveFlow, setLiveFlow] = useState<AnalysisFlowLiveStep[]>([]);
  const [request, setRequest] = useState<AnalysisRequest>({
    url: "",
    locale: "zh-CN",
    includeMotion: true,
    fullPageScreenshot: true
  });

  // ── 全局提供商 ──────────────────────────────────────────────────────────
  const [providersDraft, setProvidersDraft] = useState<ProviderDefinition[]>([
    { ...DEFAULT_PROVIDER, models: [...DEFAULT_PROVIDER.models] }
  ]);
  const [savingProviders, setSavingProviders] = useState(false);
  const [providersStatus, setProvidersStatus] = useState("");

  // ── 绑定配置集合 ────────────────────────────────────────────────────────
  const [bindingCollection, setBindingCollection] = useState<BindingConfigCollection>(EMPTY_BINDING_COLLECTION);
  const [selectedBindingId, setSelectedBindingId] = useState<string>("");
  const [bindingDraft, setBindingDraft] = useState<BindingConfig>(
    normalizeBindingDraft(DEFAULT_BINDING, [{ ...DEFAULT_PROVIDER, models: [...DEFAULT_PROVIDER.models] }])
  );
  const [bindingDraftMode, setBindingDraftMode] = useState<"existing" | "new">("existing");
  const [savingBindings, setSavingBindings] = useState(false);
  const [bindingsStatus, setBindingsStatus] = useState("");

  // ── 共享 ────────────────────────────────────────────────────────────────
  const [modelDraft, setModelDraft] = useState<Record<string, string>>({});
  const [modelLoading, setModelLoading] = useState<Record<string, boolean>>({});
  const [modelPicker, setModelPicker] = useState<{
    providerId: string;
    available: string[];
    selected: Set<string>;
  } | null>(null);
  const [settingsPage, setSettingsPage] = useState<"main" | "providers">("main");
  const [activeProviderId, setActiveProviderId] = useState("");
  const [queueState, setQueueState] = useState<AnalysisQueueState>(EMPTY_QUEUE_STATE);

  const activeRunId = queueState.activeRunId;
  const running = queueState.running;
  const tasks = queueState.tasks;

  const flowToRender = running
    ? liveFlow
    : result?.analysisFlow.length
      ? result.analysisFlow
      : liveFlow;
  const hasFlow = flowToRender.length > 0;
  const activeTask = tasks.find((task) => task.status === "running");
  const queuedTaskCount = tasks.filter((task) => task.status === "queued").length;
  const finishedTaskCount = tasks.filter((task) => task.status === "success" || task.status === "failed").length;

  const applyProvidersDraft = (providers: ProviderDefinition[]): ProviderDefinition[] => {
    const normalized = normalizeProvidersDraft(providers);
    setProvidersDraft(normalized);
    return normalized;
  };

  const applyBindingCollection = (collection: BindingConfigCollection, providers: ProviderDefinition[]) => {
    setBindingCollection(collection);
    const active =
      collection.configs.find((c) => c.id === collection.activeConfigId) ??
      collection.configs[0] ??
      DEFAULT_BINDING;
    const normalizedActive = normalizeBindingDraft(active, providers);
    setSelectedBindingId(normalizedActive.id);
    setBindingDraft(normalizedActive);
    setBindingDraftMode("existing");
    setModelDraft({});
  };

  useEffect(() => {
    if (providersDraft.length === 0) {
      if (activeProviderId) setActiveProviderId("");
      return;
    }
    if (!providersDraft.some((p) => p.id === activeProviderId)) {
      setActiveProviderId(providersDraft[0].id);
    }
  }, [providersDraft, activeProviderId]);

  const loadProvidersAndBindings = async () => {
    setProvidersStatus("");
    setBindingsStatus("");
    try {
      const [pRes, bRes] = await Promise.all([
        chrome.runtime.sendMessage({ type: "uiux/list-providers" } as ExtensionMessage) as Promise<MessageResponse>,
        chrome.runtime.sendMessage({ type: "uiux/list-binding-configs" } as ExtensionMessage) as Promise<MessageResponse>
      ]);

      if (!pRes.ok) throw new Error(pRes.error);
      if (!isProvidersStore(pRes.data)) throw new Error("提供商数据格式错误");

      if (!bRes.ok) throw new Error(bRes.error);
      if (!isBindingConfigCollection(bRes.data)) throw new Error("绑定配置数据格式错误");

      const normalizedProviders = applyProvidersDraft(pRes.data.providers);
      applyBindingCollection(bRes.data, normalizedProviders);
    } catch (err) {
      setProvidersStatus(err instanceof Error ? err.message : "加载配置失败");
    }
  };

  useEffect(() => {
    void loadProvidersAndBindings();
  }, []);

  const applyQueueState = (next: AnalysisQueueState) => {
    setQueueState(next);
    if (!next.running) {
      setLiveFlow([]);
      return;
    }
    if (next.activeFlow.length > 0) {
      setLiveFlow(next.activeFlow);
    }
  };

  const loadQueueState = async () => {
    try {
      const response = (await chrome.runtime.sendMessage({
        type: "uiux/list-analysis-tasks"
      } as ExtensionMessage)) as MessageResponse;
      if (!response.ok) throw new Error(response.error);
      if (!isAnalysisQueueState(response.data)) throw new Error("队列数据格式错误");
      applyQueueState(response.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载队列失败");
    }
  };

  useEffect(() => {
    void loadQueueState();
  }, []);

  useEffect(() => {
    const listener = (message: ExtensionMessage) => {
      if (message.type === "uiux/analysis-progress") {
        if (!activeRunId || message.payload.runId !== activeRunId) return;
        setLiveFlow(message.payload.flow);
        return;
      }
      if (message.type === "uiux/analysis-queue-updated") {
        applyQueueState(message.payload);
      }
    };

    chrome.runtime.onMessage.addListener(listener);
    return () => {
      chrome.runtime.onMessage.removeListener(listener);
    };
  }, [activeRunId]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void loadQueueState();
    }, 2500);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      setNowTs(Date.now());
    }, 200);
    return () => window.clearInterval(timer);
  }, [running]);

  const getStepDurationMs = (step: {
    status: "running" | "success" | "failed" | "skipped";
    startedAt: string;
    durationMs: number;
  }): number => {
    if (step.status !== "running") return step.durationMs;
    const startedAtMs = Date.parse(step.startedAt);
    if (!Number.isFinite(startedAtMs)) return step.durationMs;
    return Math.max(step.durationMs, nowTs - startedAtMs);
  };

  const getTaskDurationMs = (task: AnalysisQueueTask): number => {
    const start = task.startedAtMs ?? task.createdAtMs;
    if (task.endedAtMs) return Math.max(1, task.endedAtMs - start);
    if (task.status === "running") return Math.max(1, nowTs - start);
    return Math.max(1, Date.now() - task.createdAtMs);
  };

  const enqueueAnalysisTask = async () => {
    setError("");
    try {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (!tab || tab.id === undefined) throw new Error("未找到当前活动标签页");

      const payload: AnalysisRequest = {
        ...request,
        url: tab.url ?? request.url
      };

      const response = (await chrome.runtime.sendMessage({
        type: "uiux/enqueue-analysis-task",
        payload: {
          request: payload,
          tabId: tab.id
        }
      } as ExtensionMessage)) as MessageResponse;
      if (!response.ok) throw new Error(response.error);
      if (!isAnalysisQueueState(response.data)) throw new Error("队列数据格式错误");
      applyQueueState(response.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "入队失败");
    }
  };

  const retryTask = async (task: AnalysisQueueTask) => {
    setError("");
    try {
      const response = (await chrome.runtime.sendMessage({
        type: "uiux/retry-analysis-task",
        payload: { taskId: task.id }
      } as ExtensionMessage)) as MessageResponse;
      if (!response.ok) throw new Error(response.error);
      if (!isAnalysisQueueState(response.data)) throw new Error("队列数据格式错误");
      applyQueueState(response.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "重试入队失败");
    }
  };

  const openTaskResult = (task: AnalysisQueueTask) => {
    if (task.result) {
      setResult(task.result);
      setError("");
    }
  };

  const clearFinishedTasks = async () => {
    setError("");
    try {
      const response = (await chrome.runtime.sendMessage({
        type: "uiux/clear-finished-analysis-tasks"
      } as ExtensionMessage)) as MessageResponse;
      if (!response.ok) throw new Error(response.error);
      if (!isAnalysisQueueState(response.data)) throw new Error("队列数据格式错误");
      applyQueueState(response.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "清理任务失败");
    }
  };

  const toggleView = () => {
    setError("");
    if (viewMode === "analysis") {
      setViewMode("settings");
      setSettingsPage("main");
      void loadProvidersAndBindings();
    } else {
      setViewMode("analysis");
    }
  };

  // ── Provider operations ─────────────────────────────────────────────────
  const patchProvider = (
    providerId: string,
    updater: (provider: ProviderDefinition) => ProviderDefinition,
    options: { previousProviderId?: string } = {}
  ) => {
    let updatedProviderId = providerId;
    setProvidersDraft((prev) => {
      const providers = prev.map((provider) => {
        if (provider.id !== providerId) return provider;
        const updated = updater(provider);
        updatedProviderId = updated.id;
        return updated;
      });
      return providers;
    });
    if (options.previousProviderId) {
      setBindingDraft((prev) => {
        const modelBindings = { ...prev.modelBindings };
        for (const role of MODEL_ROLES) {
          if (modelBindings[role].providerId === options.previousProviderId) {
            modelBindings[role] = { ...modelBindings[role], providerId: updatedProviderId };
          }
        }
        return { ...prev, modelBindings };
      });
    }
  };

  const addProvider = () => {
    const nextProviderId = makeUniqueProviderId(providersDraft.map((p) => p.id));
    const nextProvider: ProviderDefinition = {
      id: nextProviderId,
      apiType: providersDraft[0]?.apiType ?? "openai",
      baseUrl: providersDraft[0]?.baseUrl ?? DEFAULT_PROVIDER.baseUrl,
      apiKey: "",
      models: [],
      timeoutMs: DEFAULT_TIMEOUT_SECONDS * 1000
    };
    setProvidersDraft((prev) => normalizeProvidersDraft([...prev, nextProvider]));
    setActiveProviderId(nextProviderId);
  };

  const removeProvider = (providerId: string) => {
    if (providersDraft.length <= 1) return;
    const providers = providersDraft.filter((p) => p.id !== providerId);
    const fallbackProvider = providers[0];
    setProvidersDraft(normalizeProvidersDraft(providers));
    setBindingDraft((prev) => {
      const modelBindings = { ...prev.modelBindings };
      for (const role of MODEL_ROLES) {
        if (modelBindings[role].providerId === providerId) {
          modelBindings[role] = {
            providerId: fallbackProvider.id,
            model: fallbackProvider.models[0] ?? "",
            reasoningEffort: "medium"
          };
        }
      }
      return { ...prev, modelBindings };
    });
  };

  // ── Binding operations ──────────────────────────────────────────────────
  const setBindingProvider = (role: ModelRole, providerId: string) => {
    setBindingDraft((prev) => ({
      ...prev,
      modelBindings: {
        ...prev.modelBindings,
        [role]: { providerId, model: prev.modelBindings[role].model }
      }
    }));
  };

  const setBindingModel = (role: ModelRole, model: string) => {
    setBindingDraft((prev) => ({
      ...prev,
      modelBindings: {
        ...prev.modelBindings,
        [role]: { ...prev.modelBindings[role], model }
      }
    }));
  };

  const setBindingReasoningEffort = (role: ModelRole, reasoningEffort: LlmReasoningEffort) => {
    setBindingDraft((prev) => ({
      ...prev,
      modelBindings: {
        ...prev.modelBindings,
        [role]: { ...prev.modelBindings[role], reasoningEffort }
      }
    }));
  };

  // ── Model list operations ───────────────────────────────────────────────
  const addModelToProvider = (providerId: string) => {
    const raw = (modelDraft[providerId] ?? "").trim();
    if (!raw) return;
    patchProvider(providerId, (provider) => ({
      ...provider,
      models: mergeModelList(provider.models, [raw])
    }));
    setModelDraft((prev) => ({ ...prev, [providerId]: "" }));
  };

  const removeModelFromProvider = (providerId: string, model: string) => {
    const updatedProviders = providersDraft.map((provider) => {
      if (provider.id !== providerId) return provider;
      return { ...provider, models: provider.models.filter((m) => m !== model) };
    });
    setProvidersDraft(normalizeProvidersDraft(updatedProviders));
    const targetProvider = updatedProviders.find((p) => p.id === providerId);
    const fallbackModel = targetProvider?.models[0] ?? "";
    setBindingDraft((prev) => {
      const modelBindings = { ...prev.modelBindings };
      for (const role of MODEL_ROLES) {
        if (modelBindings[role].providerId === providerId && modelBindings[role].model === model) {
          modelBindings[role] = { ...modelBindings[role], model: fallbackModel, reasoningEffort: "medium" };
        }
      }
      return { ...prev, modelBindings };
    });
  };

  const fetchModelsForProvider = async (providerId: string) => {
    setProvidersStatus("");
    const provider = providersDraft.find((item) => item.id === providerId);
    if (!provider) return;

    if (!provider.baseUrl.trim()) {
      setProvidersStatus("请先填写服务地址");
      return;
    }
    if (!provider.apiKey.trim()) {
      setProvidersStatus("请先填写 API 密钥");
      return;
    }

    setModelLoading((prev) => ({ ...prev, [providerId]: true }));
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

      setModelPicker({
        providerId,
        available: data.models,
        selected: new Set(data.models)
      });
    } catch (err) {
      setProvidersStatus(err instanceof Error ? err.message : "拉取模型列表失败");
    } finally {
      setModelLoading((prev) => ({ ...prev, [providerId]: false }));
    }
  };

  const confirmModelPicker = () => {
    if (!modelPicker) return;
    const { providerId, available, selected } = modelPicker;
    patchProvider(providerId, (current) => {
      const customModels = current.models.filter((m) => !available.includes(m));
      return {
        ...current,
        models: mergeModelList(customModels, Array.from(selected))
      };
    });
    setModelPicker(null);
  };

  // ── Binding config CRUD ─────────────────────────────────────────────────
  const selectBinding = async (id: string) => {
    const config = bindingCollection.configs.find((item) => item.id === id);
    if (!config) return;

    setSelectedBindingId(id);
    const normalized = normalizeBindingDraft(config, providersDraft);
    setBindingDraft(normalized);
    setBindingDraftMode("existing");
    setBindingsStatus("");
    setModelDraft({});

    try {
      const response = (await chrome.runtime.sendMessage({
        type: "uiux/set-active-binding-config",
        payload: { id }
      } as ExtensionMessage)) as MessageResponse;
      if (!response.ok) throw new Error(response.error);
      if (isBindingConfigCollection(response.data)) {
        applyBindingCollection(response.data, providersDraft);
      }
    } catch (err) {
      setBindingsStatus(err instanceof Error ? err.message : "切换激活配置失败");
    }
  };

  const newBindingDraft = () => {
    const id = makeUniqueDraftId(bindingCollection.configs.map((item) => item.id));
    setBindingDraftMode("new");
    setSelectedBindingId("");
    const normalized = normalizeBindingDraft({ ...DEFAULT_BINDING, id }, providersDraft);
    setBindingDraft(normalized);
    setModelDraft({});
    setBindingsStatus("已创建新绑定配置草稿，填写后保存即可新增。");
  };

  const cancelBindingDraft = () => {
    const active =
      bindingCollection.configs.find((c) => c.id === bindingCollection.activeConfigId) ??
      bindingCollection.configs[0];
    if (active) {
      const normalized = normalizeBindingDraft(active, providersDraft);
      setBindingDraftMode("existing");
      setSelectedBindingId(active.id);
      setBindingDraft(normalized);
      setBindingsStatus("");
      setModelDraft({});
    }
  };

  const saveProviders = async () => {
    setSavingProviders(true);
    setProvidersStatus("");
    try {
      const hasEmpty = providersDraft.some(p => !p.id.trim());
      if (hasEmpty) throw new Error("存在空的提供商 ID，请先填写完整！");

      const normalized = normalizeProvidersDraft(providersDraft);
      const response = (await chrome.runtime.sendMessage({
        type: "uiux/save-providers",
        payload: { providers: normalized }
      } as ExtensionMessage)) as MessageResponse;
      if (!response.ok) throw new Error(response.error);
      if (!isProvidersStore(response.data)) throw new Error("提供商数据格式错误");

      applyProvidersDraft(response.data.providers);
      setProvidersStatus("提供商已保存");
    } catch (err) {
      setProvidersStatus(err instanceof Error ? err.message : "保存提供商失败");
    } finally {
      setSavingProviders(false);
    }
  };

  const saveBindings = async () => {
    setSavingBindings(true);
    setBindingsStatus("");
    try {
      const trimmedId = bindingDraft.id.trim();
      if (!trimmedId) {
        throw new Error("绑定配置 ID 不能为空");
      }
      const payload: BindingConfig = normalizeBindingDraft({ ...bindingDraft, id: trimmedId }, providersDraft);
      const response = (await chrome.runtime.sendMessage({
        type: "uiux/upsert-binding-config",
        payload: { config: payload, setActive: true }
      } as ExtensionMessage)) as MessageResponse;

      if (!response.ok) throw new Error(response.error);
      if (!isBindingConfigCollection(response.data)) throw new Error("绑定配置数据格式错误");
      applyBindingCollection(response.data, providersDraft);
      setBindingsStatus(bindingDraftMode === "new" ? "绑定配置已新增并激活" : "绑定配置已更新并激活");
    } catch (err) {
      setBindingsStatus(err instanceof Error ? err.message : "保存绑定配置失败");
    } finally {
      setSavingBindings(false);
    }
  };

  const deleteCurrentBinding = async () => {
    setBindingsStatus("");
    if (bindingDraftMode === "new") {
      cancelBindingDraft();
      return;
    }

    const targetId = selectedBindingId || bindingDraft.id;
    if (!targetId) return;

    const confirmed = window.confirm(`确定删除绑定配置「${targetId}」吗？`);
    if (!confirmed) return;

    try {
      const response = (await chrome.runtime.sendMessage({
        type: "uiux/delete-binding-config",
        payload: { id: targetId }
      } as ExtensionMessage)) as MessageResponse;

      if (!response.ok) throw new Error(response.error);
      if (!isBindingConfigCollection(response.data)) throw new Error("绑定配置数据格式错误");
      applyBindingCollection(response.data, providersDraft);
      setBindingsStatus(`绑定配置 ${targetId} 已删除`);
    } catch (err) {
      setBindingsStatus(err instanceof Error ? err.message : "删除绑定配置失败");
    }
  };

  // ── Render helpers ──────────────────────────────────────────────────────
  const renderProviderSettings = (provider: ProviderDefinition) => {
    const bindingRoles = MODEL_ROLES.filter((role) => bindingDraft.modelBindings[role].providerId === provider.id);

    return (
      <section className="provider-card">
        <h3>提供商：{provider.id}</h3>

        <label>
          <span>提供商 ID</span>
          <input
            value={provider.id}
            onChange={(event) => {
              const nextId = event.target.value;
              const duplicated = providersDraft.some(
                (item) => item.id !== provider.id && item.id.trim() === nextId.trim() && nextId.trim().length > 0
              );
              if (duplicated) {
                setProvidersStatus(`提供商 ID 已存在：${nextId.trim()}`);
                return;
              }
              if (providersStatus) setProvidersStatus("");
              patchProvider(
                provider.id,
                (prev) => ({ ...prev, id: nextId }),
                { previousProviderId: provider.id }
              );
              setActiveProviderId(nextId);
            }}
            placeholder="provider-x"
          />
        </label>

        <label>
          <span>服务地址类型 (API Interface)</span>
          <CustomSelect
            value={provider.apiType}
            onChange={(nextValue) =>
              patchProvider(provider.id, (prev) => ({
                ...prev,
                apiType: nextValue as ProviderApiType
              }))
            }
            options={API_TYPE_OPTIONS}
          />
        </label>
        <label>
          <span>自定义服务地址</span>
          <input
            value={provider.baseUrl}
            onChange={(event) =>
              patchProvider(provider.id, (prev) => ({ ...prev, baseUrl: event.target.value }))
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
              patchProvider(provider.id, (prev) => ({ ...prev, apiKey: event.target.value }))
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

        <div className="settings-actions">
          <button
            type="button"
            className="secondary-btn icon-btn"
            disabled={Boolean(modelLoading[provider.id])}
            onClick={() => {
              void fetchModelsForProvider(provider.id);
            }}
          >
            <RefreshCw size={13} className={modelLoading[provider.id] ? "spin" : ""} />
            {modelLoading[provider.id] ? "获取中..." : "获取模型"}
          </button>

          <button
            type="button"
            className="danger-btn icon-btn"
            disabled={providersDraft.length <= 1}
            onClick={() => removeProvider(provider.id)}
          >
            <Trash2 size={13} />
            删除
          </button>
        </div>

        <label>
          <span>新增自定义模型</span>
          <div className="model-inline-editor">
            <input
              value={modelDraft[provider.id] ?? ""}
              onChange={(event) =>
                setModelDraft((prev) => ({ ...prev, [provider.id]: event.target.value }))
              }
              placeholder="例如：gpt-4.1-mini"
            />
            <button
              type="button"
              className="secondary-btn icon-btn"
              onClick={() => addModelToProvider(provider.id)}
            >
              <Plus size={13} />
              添加
            </button>
          </div>
        </label>

        {provider.models.length > 0 ? (
          <div className="model-tag-list">
            {provider.models.map((model) => (
              <div key={`${provider.id}-${model}`} className="model-tag">
                <span className="model-tag-select">{model}</span>
                <button
                  type="button"
                  className="model-tag-remove"
                  onClick={() => removeModelFromProvider(provider.id, model)}
                  aria-label={`移除模型 ${model}`}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="status">尚未配置可选模型</p>
        )}

        {bindingRoles.length > 0 ? (
          <p className="status">当前绑定角色：{bindingRoles.map((role) => ROLE_LABELS[role]).join(" / ")}</p>
        ) : null}
      </section>
    );
  };

  const renderBindingSettings = (role: ModelRole) => {
    const binding = bindingDraft.modelBindings[role];
    const provider = providersDraft.find((item) => item.id === binding.providerId) ?? providersDraft[0];
    const modelOptions = provider
      ? mergeModelList(provider.models, binding.model ? [binding.model] : []).map((model) => ({
        value: model,
        label: model
      }))
      : [];

    return (
      <section key={`binding-${role}`} className="provider-card">
        <h3>{ROLE_LABELS[role]}</h3>

        <label>
          <span>绑定提供商</span>
          <CustomSelect
            value={binding.providerId}
            onChange={(nextValue) => setBindingProvider(role, nextValue)}
            options={providersDraft.map((item) => ({
              value: item.id,
              label: item.id
            }))}
            placeholder="先添加提供商"
            disabled={providersDraft.length === 0}
          />
        </label>

        <label>
          <span>绑定模型</span>
          <CustomSelect
            value={binding.model}
            onChange={(nextValue) => setBindingModel(role, nextValue)}
            options={modelOptions}
            placeholder="当前提供商暂无模型"
            disabled={!provider || modelOptions.length === 0}
          />
        </label>

        <label>
          <span>思考级别</span>
          <CustomSelect
            value={binding.reasoningEffort}
            onChange={(nextValue) => setBindingReasoningEffort(role, nextValue as LlmReasoningEffort)}
            options={REASONING_OPTIONS.map((item) => ({ value: item.value, label: item.label }))}
          />
        </label>
      </section>
    );
  };

  const isBindingExisting = bindingDraftMode === "existing";
  const selectedProvider =
    providersDraft.find((provider) => provider.id === activeProviderId) ?? providersDraft[0];

  return (
    <main className="sidepanel">
      <header className="panel-header">
        <div>
          <h1>UI/UX 规范提取</h1>
          <p>单页 MVP，双模型协作分析。</p>
        </div>
        <button type="button" className="secondary-btn" onClick={toggleView}>
          {viewMode === "analysis" ? (
            <>
              <Settings2 size={14} />
              模型配置
            </>
          ) : (
            <>
              <ArrowLeft size={14} />
              返回分析
            </>
          )}
        </button>
      </header>

      {viewMode === "settings" ? (
        <section className="settings-panel">
          {settingsPage === "providers" ? (
            <>
              <div className="settings-subpage-header">
                <button
                  type="button"
                  className="secondary-btn icon-btn"
                  onClick={() => setSettingsPage("main")}
                >
                  <ArrowLeft size={14} />
                  返回
                </button>
                <h2>提供商和模型管理</h2>
              </div>

              <section className="provider-workspace">
                <aside className="provider-nav">
                  <div className="provider-nav-head">
                    <h3>提供商列表</h3>
                    <span className="status">共 {providersDraft.length} 个</span>
                  </div>
                  <div className="provider-tab-list">
                    {providersDraft.map((provider) => {
                      const isActive = provider.id === selectedProvider?.id;
                      const boundRoles = MODEL_ROLES.filter(
                        (role) => bindingDraft.modelBindings[role].providerId === provider.id
                      );
                      return (
                        <button
                          key={`provider-tab-${provider.id}`}
                          type="button"
                          className={isActive ? "provider-tab is-active" : "provider-tab"}
                          onClick={() => setActiveProviderId(provider.id)}
                        >
                          <span>{provider.id}</span>
                          <small>{boundRoles.length > 0 ? boundRoles.map((role) => ROLE_LABELS[role]).join(" / ") : "未绑定"}</small>
                        </button>
                      );
                    })}
                  </div>
                  <button type="button" className="secondary-btn icon-btn" onClick={addProvider}>
                    <Plus size={13} />
                    新增提供商
                  </button>
                </aside>

                <div className="provider-detail">
                  {selectedProvider ? renderProviderSettings(selectedProvider) : <p className="status">暂无提供商</p>}
                </div>
              </section>

              <button type="button" className="icon-btn" disabled={savingProviders} onClick={saveProviders}>
                <Save size={14} />
                {savingProviders ? "保存中..." : "保存提供商"}
              </button>

              <p className="status">{providersStatus}</p>
            </>
          ) : (
            <>
              <h2>模型配置</h2>

              <div className="settings-toolbar">
                <label>
                  <span>绑定配置列表</span>
                  <CustomSelect
                    value={selectedBindingId}
                    onChange={(nextValue) => {
                      void selectBinding(nextValue);
                    }}
                    disabled={bindingCollection.configs.length === 0}
                    placeholder="暂无配置"
                    options={bindingCollection.configs.map((item) => ({
                      value: item.id,
                      label: `${item.id}${item.id === bindingCollection.activeConfigId ? "（当前激活）" : ""}`
                    }))}
                  />
                </label>

                <div className="settings-actions">
                  <button type="button" className="secondary-btn icon-btn" onClick={newBindingDraft}>
                    <Plus size={13} />
                    新增
                  </button>
                  <button type="button" className="danger-btn icon-btn" onClick={deleteCurrentBinding}>
                    <Trash2 size={13} />
                    {bindingDraftMode === "new" ? "取消草稿" : "删除"}
                  </button>
                </div>
              </div>

              <label>
                <span>配置 ID</span>
                <input
                  value={bindingDraft.id}
                  onChange={(event) => setBindingDraft((prev) => ({ ...prev, id: event.target.value }))}
                  disabled={isBindingExisting}
                />
              </label>

              {MODEL_ROLES.map((role) => renderBindingSettings(role))}

              <button
                type="button"
                className="provider-nav-link"
                onClick={() => setSettingsPage("providers")}
              >
                <span>管理提供商和模型</span>
                <ChevronRight size={14} />
              </button>

              <button type="button" className="icon-btn" disabled={savingBindings} onClick={saveBindings}>
                <Save size={14} />
                {savingBindings ? "保存中..." : bindingDraftMode === "new" ? "新增并激活" : "保存并激活"}
              </button>

              <p className="status">{bindingsStatus}</p>
            </>
          )}
        </section>
      ) : (
        <>
          <section className="controls">
            <label>
              <span>输出语言</span>
              <CustomSelect
                value={request.locale}
                onChange={(nextValue) =>
                  setRequest((prev) => ({ ...prev, locale: nextValue as "zh-CN" | "en-US" }))
                }
                options={[
                  { value: "zh-CN", label: "中文" },
                  { value: "en-US", label: "英文" }
                ]}
              />
            </label>

            <label className="checkbox">
              <input
                type="checkbox"
                checked={request.includeMotion}
                onChange={(event) => setRequest((prev) => ({ ...prev, includeMotion: event.target.checked }))}
              />
              包含动效元数据
            </label>

            <label className="checkbox">
              <input
                type="checkbox"
                checked={request.fullPageScreenshot}
                onChange={(event) =>
                  setRequest((prev) => ({ ...prev, fullPageScreenshot: event.target.checked }))
                }
              />
              请求全页截图（极长页面会自动降级）
            </label>

            <button type="button" onClick={enqueueAnalysisTask}>
              {running ? `加入队列（待处理 ${queuedTaskCount}）` : "分析当前页面（加入队列）"}
            </button>
          </section>

          {error ? <p className="error">{error}</p> : null}

          {tasks.length > 0 ? (
            <section className="result queue-panel">
              <div className="flow-header">
                <h2>任务队列</h2>
                <span className={`flow-state ${running ? "is-running" : "is-finished"}`}>
                  {running ? `执行中（排队 ${queuedTaskCount}）` : "空闲"}
                </span>
              </div>

              {finishedTaskCount > 0 ? (
                <div className="queue-actions">
                  <button type="button" className="secondary-btn" onClick={clearFinishedTasks}>
                    清理已完成/失败任务
                  </button>
                </div>
              ) : null}

              <ol className="flow-list">
                {tasks.map((task, index) => {
                  const statusClass = task.status === "queued" ? "skipped" : task.status;
                  return (
                    <li key={task.id} className={`flow-item status-${statusClass}`}>
                      <div className="flow-item-head">
                        <strong>任务 {index + 1}</strong>
                        <span className={`flow-badge status-${statusClass}`}>{formatTaskStatus(task.status)}</span>
                      </div>
                      <p>
                        用时 {formatDuration(getTaskDurationMs(task))}
                        {task.status === "running" && activeTask?.id === task.id ? "，正在执行" : ""}
                        {task.error ? `，${task.error}` : ""}
                      </p>

                      <div className="queue-item-actions">
                        {task.result ? (
                          <button
                            type="button"
                            className="secondary-btn"
                            onClick={() => openTaskResult(task)}
                          >
                            查看结果
                          </button>
                        ) : null}
                        {task.status === "failed" ? (
                          <button
                            type="button"
                            className="secondary-btn"
                            onClick={() => retryTask(task)}
                          >
                            重新入队
                          </button>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </section>
          ) : null}

          {running || hasFlow ? (
            <section className="result flow-panel">
              <div className="flow-header">
                <h2>{running ? "实时分析流程" : "分析流程"}</h2>
                <span className={`flow-state ${running ? "is-running" : "is-finished"}`}>
                  {running
                    ? `执行中（任务 ${activeTask ? tasks.findIndex((item) => item.id === activeTask.id) + 1 : "-"})`
                    : "已完成"}
                </span>
              </div>

              {hasFlow ? (
                <ol className="flow-list">
                  {flowToRender.map((step) => (
                    <li key={step.id} className={`flow-item status-${step.status}`}>
                      <div className="flow-item-head">
                        <strong>{step.title}</strong>
                        <span className={`flow-badge status-${step.status}`}>{formatFlowStatus(step.status)}</span>
                      </div>
                      <p>
                        用时 {formatDuration(getStepDurationMs(step))}
                        {step.detail ? `，${step.detail}` : ""}
                      </p>
                    </li>
                  ))}
                </ol>
              ) : (
                <p>流程即将开始...</p>
              )}
            </section>
          ) : null}

          <section className="batch-placeholder" aria-hidden={!features.enableBatchAnalysis}>
            <h2>批量分析（Post-MVP）</h2>
            {features.enableBatchAnalysis ? (
              <>
                <div className="slot">Tab 选择区（占位）</div>
                <div className="slot">任务进度区（占位）</div>
                <div className="slot">失败重试区（占位）</div>
              </>
            ) : (
              <p>后续将支持手动勾选 tab + 限并发队列（2-3）。</p>
            )}
          </section>

          {result ? (
            <section className="result">
              <h2>规范结果</h2>

              <div className="actions">
                <button
                  type="button"
                  onClick={() => downloadText("uiux-spec-report.md", result.markdownReport)}
                >
                  导出 UI 规范报告
                </button>
              </div>

              <details>
                <summary>报告预览（Markdown）</summary>
                <pre>{result.markdownReport}</pre>
              </details>
            </section>
          ) : null}
        </>
      )}
      {modelPicker && (
        <div
          className="modal-overlay"
          onMouseDown={() => setModelPicker(null)}
        >
          <div
            className="modal-card"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <h2>选择模型</h2>
              <button
                type="button"
                className="icon-btn-ghost"
                onClick={() => setModelPicker(null)}
                aria-label="关闭"
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--ink-1)',
                  cursor: 'pointer',
                  padding: '4px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
              >
                <X size={18} />
              </button>
            </div>

            <div className="modal-body">
              <div style={{ display: 'flex', gap: '8px', marginBottom: '8px' }}>
                <button
                  type="button"
                  className="secondary-btn small-btn"
                  onClick={() =>
                    setModelPicker((prev) =>
                      prev ? { ...prev, selected: new Set(prev.available) } : prev
                    )
                  }
                >
                  全选
                </button>
                <button
                  type="button"
                  className="secondary-btn small-btn"
                  onClick={() =>
                    setModelPicker((prev) =>
                      prev ? { ...prev, selected: new Set() } : prev
                    )
                  }
                >
                  取消全选
                </button>
              </div>
              <div className="modal-list">
                {modelPicker.available.map((model) => (
                  <label key={model} className="modal-list-item" style={{ flexDirection: 'row' }}>
                    <input
                      type="checkbox"
                      checked={modelPicker.selected.has(model)}
                      onChange={(e) => {
                        setModelPicker((prev) => {
                          if (!prev) return prev;
                          const next = new Set(prev.selected);
                          if (e.target.checked) {
                            next.add(model);
                          } else {
                            next.delete(model);
                          }
                          return { ...prev, selected: next };
                        });
                      }}
                    />
                    <span>{model}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="secondary-btn icon-btn"
                onClick={() => setModelPicker(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={confirmModelPicker}
              >
                确认添加 ({modelPicker.selected.size})
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
