import type {
  AnalysisQueueState,
  AnalysisProgressEvent,
  AnalysisRequest,
  BindingConfig,
  BindingConfigCollection,
  FinalAnalysisOutput,
  ProviderConfig,
  ExtractedPageContext,
  ProviderConfigCollection,
  ProviderDefinition,
  ProvidersStore
} from "@/core/schema/types";

export type CapturePlan = {
  totalWidth: number;
  totalHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  devicePixelRatio: number;
  initialScrollY: number;
  maxScrollY: number;
};

export type ExtensionMessage =
  | { type: "uiux/save-settings"; payload: ProviderConfig }
  | { type: "uiux/get-settings" }
  | { type: "uiux/list-provider-configs" }
  | { type: "uiux/upsert-provider-config"; payload: { config: ProviderConfig; setActive?: boolean } }
  | { type: "uiux/delete-provider-config"; payload: { id: string } }
  | { type: "uiux/set-active-provider-config"; payload: { id: string } }
  | { type: "uiux/fetch-provider-models"; payload: { baseUrl: string; apiKey: string } }
  | { type: "uiux/start-analysis"; payload: { request: AnalysisRequest; runId?: string } }
  | { type: "uiux/enqueue-analysis-task"; payload: { request: AnalysisRequest; tabId: number } }
  | { type: "uiux/list-analysis-tasks" }
  | { type: "uiux/retry-analysis-task"; payload: { taskId: string } }
  | { type: "uiux/clear-finished-analysis-tasks" }
  | { type: "uiux/analysis-progress"; payload: AnalysisProgressEvent }
  | { type: "uiux/analysis-queue-updated"; payload: AnalysisQueueState }
  | { type: "uiux/extract-page"; payload: { includeMotion: boolean } }
  | { type: "uiux/get-capture-plan" }
  | { type: "uiux/set-scroll"; payload: { y: number } }
  | { type: "uiux/ping" }
  | { type: "uiux/list-providers" }
  | { type: "uiux/save-providers"; payload: { providers: ProviderDefinition[] } }
  | { type: "uiux/list-binding-configs" }
  | { type: "uiux/upsert-binding-config"; payload: { config: BindingConfig; setActive?: boolean } }
  | { type: "uiux/delete-binding-config"; payload: { id: string } }
  | { type: "uiux/set-active-binding-config"; payload: { id: string } };

export type MessageResponse =
  | {
      ok: true;
      data?:
        | ProviderConfig
        | ProviderConfigCollection
        | AnalysisQueueState
        | FinalAnalysisOutput
        | ExtractedPageContext
        | CapturePlan
        | { pong: true }
        | { scrollY: number }
        | { models: string[] }
        | ProvidersStore
        | BindingConfigCollection;
    }
  | { ok: false; error: string };
