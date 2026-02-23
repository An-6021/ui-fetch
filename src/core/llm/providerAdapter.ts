import type {
  AnalysisRequest,
  LlmProviderEndpointConfig,
  LlmInputPayload,
  ModelAnalysisOutput,
  PeerReviewOutput,
  UiUxSpecV1
} from "@/core/schema/types";
import { OpenAICompatAdapter } from "@/core/llm/openaiCompatAdapter";
import { OpenAIResponseAdapter } from "@/core/llm/openaiResponseAdapter";

export type PeerReviewInput = {
  ownSpec: UiUxSpecV1;
  peerSpec: UiUxSpecV1;
  input: LlmInputPayload;
};

export type SynthesisInput = {
  request: AnalysisRequest;
  finalSpec: UiUxSpecV1;
  modelAReport: string;
  modelBReport: string;
  reviewFromA: PeerReviewOutput;
  reviewFromB: PeerReviewOutput;
};

export type ReportScopeReviewInput = {
  locale: AnalysisRequest["locale"];
  candidateReport: string;
};

export type ReportRevisionInput = {
  locale: AnalysisRequest["locale"];
  candidateReport: string;
  scopeIssues: string[];
  finalSpec: UiUxSpecV1;
  round: number;
  maxRounds: number;
  targetSections: string[];
  lockedSections: string[];
};

export interface LlmProviderAdapter {
  runAnalysis(input: LlmInputPayload, model: string): Promise<ModelAnalysisOutput>;
  runPeerReview(input: PeerReviewInput, model: string): Promise<PeerReviewOutput>;
  runSynthesis(input: SynthesisInput, model: string): Promise<string>;
  runReportScopeReview(input: ReportScopeReviewInput, model: string): Promise<PeerReviewOutput>;
  runReportRevision(input: ReportRevisionInput, model: string): Promise<string>;
}

export function createProviderAdapter(config: LlmProviderEndpointConfig): LlmProviderAdapter {
  if (config.apiType === "openai-response") {
    return new OpenAIResponseAdapter(config);
  }
  // TODO: Add branches for anthropic, gemini, azure when implemented
  return new OpenAICompatAdapter(config);
}
