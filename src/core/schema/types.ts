export type LlmReasoningEffort = "low" | "medium" | "high";

export type ProviderApiType = "openai" | "openai-response" | "anthropic" | "gemini" | "azure";

export type LlmProviderEndpointConfig = {
  apiType: ProviderApiType;
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  reasoningEffort: LlmReasoningEffort;
};

export type ProviderDefinition = {
  id: string;
  apiType: ProviderApiType;
  baseUrl: string;
  apiKey: string;
  models: string[];
  timeoutMs: number;
};

export type ModelBinding = {
  providerId: string;
  model: string;
  reasoningEffort: LlmReasoningEffort;
};

export type ProviderConfig = {
  id: string;
  providers: ProviderDefinition[];
  modelBindings: {
    modelA: ModelBinding;
    modelB: ModelBinding;
    judge: ModelBinding;
  };
};

export type ProviderConfigCollection = {
  activeConfigId: string;
  configs: ProviderConfig[];
};

export type BindingConfig = {
  id: string;
  modelBindings: {
    modelA: ModelBinding;
    modelB: ModelBinding;
    judge: ModelBinding;
  };
};

export type BindingConfigCollection = {
  activeConfigId: string;
  configs: BindingConfig[];
};

export type ProvidersStore = {
  providers: ProviderDefinition[];
};

export type AnalysisRequest = {
  url: string;
  locale: "zh-CN" | "en-US";
  includeMotion: boolean;
  fullPageScreenshot: boolean;
};

export type PromptMessage = {
  role: "system" | "user";
  content: string;
};

export type DomNodeSnapshot = {
  selector: string;
  tag: string;
  role: string | null;
  text: string;
  styles: Record<string, string>;
  rect: { x: number; y: number; width: number; height: number };
};

export type AnimationSnapshot = {
  targetSelector: string;
  name: string;
  durationMs: number;
  delayMs: number;
  iterations: number | "infinite";
  easing: string;
};

export type AccessibilityHint = {
  selector: string;
  issue: "contrast" | "focus" | "semantic";
  detail: string;
  severity: "low" | "medium" | "high";
};

export type ExtractedPageContext = {
  url: string;
  title: string;
  viewport: { width: number; height: number };
  capturedAt: string;
  domNodes: DomNodeSnapshot[];
  animations: AnimationSnapshot[];
  accessibilityHints: AccessibilityHint[];
};

export type EvidenceItem = {
  id: string;
  type: "dom" | "style" | "screenshot" | "animation" | "a11y";
  nodeRef?: string;
  snippet?: string;
  screenshotRef?: string;
  confidence: number;
};

export type ConflictItem = {
  path: string;
  modelAValue?: unknown;
  modelBValue?: unknown;
  winner: "modelA" | "modelB" | "unresolved";
  reason: string;
  delta: number;
};

export type UiUxSpecV1 = {
  pageMeta: {
    url: string;
    title: string;
    viewport: { width: number; height: number };
    capturedAt: string;
  };
  designTokens: {
    colors: string[];
    spacing: string[];
    radius: string[];
    shadows: string[];
  };
  layout: {
    grid: string;
    sections: Array<{ name: string; description: string; selector?: string }>;
  };
  components: Array<{
    name: string;
    selector: string;
    purpose: string;
    states: string[];
    tokensUsed: string[];
  }>;
  interactions: Array<{
    trigger: string;
    target: string;
    behavior: string;
    durationMs?: number;
    easing?: string;
  }>;
  accessibility: {
    score: number;
    contrastIssues: string[];
    focusIssues: string[];
    semanticIssues: string[];
  };
  heuristics: {
    visualHierarchy: number;
    consistency: number;
    clarity: number;
    feedback: number;
    score: number;
  };
  evidence: EvidenceItem[];
  confidence: {
    global: number;
    bySection: Record<string, number>;
  };
  conflicts: ConflictItem[];
};

export type ModelAnalysisOutput = {
  spec: UiUxSpecV1;
  notes: string[];
  debug?: {
    requestModel: string;
    normalizedMode: "strict" | "coerced" | "fallback" | "transport_error" | "markdown_only";
    rawModelOutput: unknown | null;
    requestTimeoutMs?: number;
    requestBaseUrl?: string;
    screenshotAttached?: boolean;
    screenshotFallbackReason?: string;
    normalizationError?: string;
    contractViolations?: Array<{
      path: string;
      message: string;
    }>;
  };
};

export type PeerObjection = {
  path: string;
  reason: string;
  severity: "low" | "medium" | "high";
};

export type PeerReviewOutput = {
  objections: PeerObjection[];
  acceptedPaths: string[];
};

export type AnalysisFlowStepStatus = "success" | "failed" | "skipped";

export type AnalysisFlowStep = {
  id: string;
  title: string;
  status: AnalysisFlowStepStatus;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  detail?: string;
};

export type AnalysisFlowLiveStatus = "running" | AnalysisFlowStepStatus;

export type AnalysisFlowLiveStep = {
  id: string;
  title: string;
  status: AnalysisFlowLiveStatus;
  startedAt: string;
  endedAt?: string;
  durationMs: number;
  detail?: string;
};

export type AnalysisProgressEvent = {
  runId: string;
  flow: AnalysisFlowLiveStep[];
};

export type FinalAnalysisOutput = {
  finalSpec: UiUxSpecV1;
  markdownReport: string;
  analysisFlow: AnalysisFlowStep[];
  modelOutputs: {
    modelA: ModelAnalysisOutput;
    modelB: ModelAnalysisOutput;
  };
  peerReviews: {
    fromA: PeerReviewOutput;
    fromB: PeerReviewOutput;
  };
};

export type AnalysisTaskStatus = "queued" | "running" | "success" | "failed";

export type AnalysisQueueTask = {
  id: string;
  tabId: number;
  request: AnalysisRequest;
  status: AnalysisTaskStatus;
  createdAtMs: number;
  startedAtMs?: number;
  endedAtMs?: number;
  result?: FinalAnalysisOutput;
  error?: string;
};

export type AnalysisQueueState = {
  tasks: AnalysisQueueTask[];
  activeRunId: string;
  running: boolean;
  activeFlow: AnalysisFlowLiveStep[];
  updatedAt: string;
};

export type BatchAnalysisJob = {
  jobId: string;
  tabs: Array<{ tabId: number; url: string; title: string }>;
  concurrency: number;
  status: "queued" | "running" | "paused" | "done" | "failed";
  progress: { total: number; done: number; failed: number };
};

export type LlmInputPayload = {
  request: AnalysisRequest;
  context: ExtractedPageContext;
  screenshotDataUrl?: string;
};
