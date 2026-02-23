import { createProviderAdapter } from "@/core/llm/providerAdapter";
import { buildMinimalSpecFromContext } from "@/core/llm/openaiCompatAdapter";
import { arbitrateFinalSpec } from "@/core/orchestrator/arbitration";
import { compactContext } from "@/core/orchestrator/inputContext";
import { resolveAllModelBindings } from "@/core/orchestrator/modelBindingResolver";
import { getReportContract } from "@/core/report/contract";
import { uiUxSpecSchema } from "@/core/schema/uiuxSpec.schema";
import type {
  AnalysisFlowStep,
  AnalysisFlowLiveStep,
  AnalysisRequest,
  ExtractedPageContext,
  FinalAnalysisOutput,
  LlmInputPayload,
  ModelAnalysisOutput,
  PeerReviewOutput,
  ProviderConfig,
  UiUxSpecV1
} from "@/core/schema/types";

const RETRYABLE_STATUS = [408, 409, 425, 429, 500, 502, 503, 504];
const MAX_SYNTHESIS_REVISION_ROUNDS = 8;
const SCOPE_PATH_PREFIX = "__scope__::";

type MutableFlowStep = {
  id: string;
  title: string;
  status: "running" | "success" | "failed" | "skipped";
  startedAtMs: number;
  endedAtMs?: number;
  detail?: string;
};

type ScopeIssue = {
  section?: string;
  reason: string;
  severity: "low" | "medium" | "high";
};

async function wait(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "AbortError") return true;

  const match = error.message.match(/HTTP\s+(\d{3})/i);
  if (!match) return /timeout|429|rate limit/i.test(error.message);
  return RETRYABLE_STATUS.includes(Number(match[1]));
}

async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (!isRetryableError(error) || i === attempts - 1) throw error;
      const backoff = 600 * 2 ** i;
      await wait(backoff);
    }
  }
  throw lastError;
}

function fallbackModelOutput(
  input: LlmInputPayload,
  model: string,
  message: string,
  timeoutMs?: number,
  baseUrl?: string
): ModelAnalysisOutput {
  return {
    spec: buildMinimalSpecFromContext(input),
    notes: [message],
    debug: {
      requestModel: model,
      normalizedMode: "transport_error",
      rawModelOutput: null,
      requestTimeoutMs: timeoutMs,
      requestBaseUrl: baseUrl,
      normalizationError: message
    }
  };
}

function fallbackPeerReview(): PeerReviewOutput {
  return {
    objections: [],
    acceptedPaths: []
  };
}

function startFlowStep(
  flow: MutableFlowStep[],
  id: string,
  title: string,
  detail?: string
): MutableFlowStep {
  const step: MutableFlowStep = {
    id,
    title,
    status: "running",
    startedAtMs: Date.now(),
    detail
  };
  flow.push(step);
  return step;
}

function finishFlowStep(
  step: MutableFlowStep,
  status: "success" | "failed" | "skipped",
  detail?: string
): void {
  step.status = status;
  step.endedAtMs = Date.now();
  if (detail !== undefined) {
    step.detail = detail;
  }
}

function toFlowOutput(flow: MutableFlowStep[]): AnalysisFlowStep[] {
  return flow.map((step) => {
    const endedAtMs = step.endedAtMs ?? Date.now();
    return {
      id: step.id,
      title: step.title,
      status: step.status === "running" ? "skipped" : step.status,
      startedAt: new Date(step.startedAtMs).toISOString(),
      endedAt: new Date(endedAtMs).toISOString(),
      durationMs: Math.max(1, endedAtMs - step.startedAtMs),
      detail: step.detail
    };
  });
}

function toLiveFlowOutput(flow: MutableFlowStep[]): AnalysisFlowLiveStep[] {
  return flow.map((step) => {
    const endedAtMs = step.endedAtMs;
    const ref = endedAtMs ?? Date.now();
    return {
      id: step.id,
      title: step.title,
      status: step.status,
      startedAt: new Date(step.startedAtMs).toISOString(),
      endedAt: endedAtMs ? new Date(endedAtMs).toISOString() : undefined,
      durationMs: Math.max(1, ref - step.startedAtMs),
      detail: step.detail
    };
  });
}

function isScopeDriftPath(path: string): boolean {
  const normalized = path.trim().toLowerCase();
  return normalized === "__scope__" || normalized.startsWith(SCOPE_PATH_PREFIX);
}

function countScopeDriftObjections(review: PeerReviewOutput): number {
  return review.objections.filter((item) => isScopeDriftPath(item.path)).length;
}

function buildSectionIndex(requiredSections: readonly string[]): Map<string, string> {
  return new Map(requiredSections.map((section) => [section.toLowerCase(), section]));
}

function normalizeSectionToken(raw: string, sectionIndex: Map<string, string>): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === "global") return undefined;
  const canonical = sectionIndex.get(trimmed.toLowerCase());
  if (canonical) return canonical;

  const unwrapped = trimmed
    .replace(/^[\[\(【「『<]+/, "")
    .replace(/[\]\)】」』>]+$/, "")
    .trim();
  return sectionIndex.get(unwrapped.toLowerCase());
}

function extractScopeIssues(review: PeerReviewOutput, sectionIndex: Map<string, string>): ScopeIssue[] {
  const issues: ScopeIssue[] = [];
  for (const objection of review.objections) {
    if (!isScopeDriftPath(objection.path)) continue;
    const reason = objection.reason.trim();
    if (!reason) continue;

    const lowerPath = objection.path.trim().toLowerCase();
    const sectionToken = lowerPath.startsWith(SCOPE_PATH_PREFIX)
      ? objection.path.trim().slice(SCOPE_PATH_PREFIX.length)
      : "";
    const section = normalizeSectionToken(sectionToken, sectionIndex);

    issues.push({
      section,
      reason,
      severity: objection.severity
    });
  }
  return issues;
}

function dedupeScopeIssues(items: ScopeIssue[], limit = 40): ScopeIssue[] {
  const deduped = new Map<string, ScopeIssue>();
  for (const item of items) {
    const section = item.section ?? "__global__";
    const signature = `${item.severity}::${section}::${item.reason}`;
    if (!deduped.has(signature)) {
      deduped.set(signature, item);
    }
    if (deduped.size >= limit) break;
  }
  return Array.from(deduped.values());
}

function formatScopeIssue(issue: ScopeIssue): string {
  return `[${issue.severity}] ${issue.section ?? "GLOBAL"}: ${issue.reason}`;
}

function resolveTargetSections(requiredSections: readonly string[], issues: ScopeIssue[]): string[] {
  const targeted = new Set(issues.map((item) => item.section).filter((item): item is string => Boolean(item)));
  if (targeted.size === 0) {
    return [...requiredSections];
  }
  return requiredSections.filter((section) => targeted.has(section));
}

function parseReportSections(
  markdown: string,
  requiredSectionSet: ReadonlySet<string>
): Map<string, string> {
  const result = new Map<string, string>();
  const lines = markdown.split(/\r?\n/);
  let currentSection: string | null = null;

  for (const line of lines) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      const title = heading[1].trim();
      currentSection = requiredSectionSet.has(title) ? title : null;
      if (currentSection && !result.has(currentSection)) {
        result.set(currentSection, "");
      }
      continue;
    }

    if (!currentSection) continue;
    const prev = result.get(currentSection) ?? "";
    result.set(currentSection, prev ? `${prev}\n${line}` : line);
  }

  return result;
}

function buildReportFromSections(sections: Map<string, string>, requiredSections: readonly string[]): string {
  return requiredSections
    .map((title) => {
      const body = (sections.get(title) ?? "").trim();
      return body ? `## ${title}\n${body}` : `## ${title}`;
    })
    .join("\n\n")
    .trim();
}

function mergeIncrementalRevision(
  previousReport: string,
  revisedReport: string,
  targetSections: string[],
  requiredSections: readonly string[],
  requiredSectionSet: ReadonlySet<string>
): string {
  const previousSections = parseReportSections(previousReport, requiredSectionSet);
  const revisedSections = parseReportSections(revisedReport, requiredSectionSet);
  const targetSet = new Set<string>(targetSections);
  const merged = new Map<string, string>();

  for (const section of requiredSections) {
    const prev = (previousSections.get(section) ?? "").trim();
    const next = (revisedSections.get(section) ?? "").trim();

    if (targetSet.has(section)) {
      merged.set(section, next || prev);
    } else {
      merged.set(section, prev || next);
    }
  }

  return buildReportFromSections(merged, requiredSections);
}

function countChangedTargetSections(
  previousReport: string,
  nextReport: string,
  targetSections: string[],
  requiredSectionSet: ReadonlySet<string>
): number {
  if (!targetSections.length) return 0;
  const prev = parseReportSections(previousReport, requiredSectionSet);
  const next = parseReportSections(nextReport, requiredSectionSet);
  let changed = 0;

  for (const section of targetSections) {
    const prevBody = (prev.get(section) ?? "").trim();
    const nextBody = (next.get(section) ?? "").trim();
    if (prevBody !== nextBody) changed += 1;
  }

  return changed;
}

export async function runSinglePageAnalysis(params: {
  request: AnalysisRequest;
  context: ExtractedPageContext;
  screenshotDataUrl?: string;
  screenshotCaptureDetail?: string;
  inputStats?: {
    rawDomNodes: number;
    rawAnimations: number;
    rawA11yHints: number;
    contextExtractDurationMs: number;
    screenshotDurationMs: number;
  };
  config: ProviderConfig;
  onProgress?: (flow: AnalysisFlowLiveStep[]) => void;
}): Promise<FinalAnalysisOutput> {
  const flow: MutableFlowStep[] = [];
  const emitProgress = () => {
    params.onProgress?.(toLiveFlowOutput(flow));
  };
  const requiredSections = getReportContract(params.request.locale).requiredSections;
  const requiredSectionSet = new Set<string>(requiredSections);
  const sectionIndex = buildSectionIndex(requiredSections);

  const inputStep = startFlowStep(flow, "prepare-input", "输入预处理");
  emitProgress();
  const compactedContext = compactContext(params.context);
  let resolvedBindings: ReturnType<typeof resolveAllModelBindings>;
  try {
    resolvedBindings = resolveAllModelBindings(params.config);
  } catch (error) {
    finishFlowStep(
      inputStep,
      "failed",
      `模型绑定无效：${error instanceof Error ? error.message : "未知错误"}`
    );
    emitProgress();
    throw error;
  }

  const adapterA = createProviderAdapter(resolvedBindings.modelA.endpoint);
  const adapterB = createProviderAdapter(resolvedBindings.modelB.endpoint);
  const adapterJudge = createProviderAdapter(resolvedBindings.judge.endpoint);
  const modelAName = resolvedBindings.modelA.binding.model;
  const modelBName = resolvedBindings.modelB.binding.model;
  const judgeModelName = resolvedBindings.judge.binding.model;
  const input: LlmInputPayload = {
    request: params.request,
    context: compactedContext,
    screenshotDataUrl: params.screenshotDataUrl
  };
  const rawDomNodes = params.inputStats?.rawDomNodes ?? params.context.domNodes.length;
  const rawAnimations = params.inputStats?.rawAnimations ?? params.context.animations.length;
  const rawA11yHints = params.inputStats?.rawA11yHints ?? params.context.accessibilityHints.length;
  const contextExtractDurationMs = params.inputStats?.contextExtractDurationMs;
  const screenshotDurationMs = params.inputStats?.screenshotDurationMs;
  const screenshotDetail = input.screenshotDataUrl
    ? `已附带${params.screenshotCaptureDetail ? `（${params.screenshotCaptureDetail}）` : ""}`
    : `未附带${params.screenshotCaptureDetail ? `（${params.screenshotCaptureDetail}）` : ""}`;
  const timingDetail =
    contextExtractDurationMs !== undefined && screenshotDurationMs !== undefined
      ? `，页面采集 ${contextExtractDurationMs}ms，截图 ${screenshotDurationMs}ms`
      : "";
  finishFlowStep(
    inputStep,
    "success",
    `DOM 节点 ${input.context.domNodes.length}/${rawDomNodes}（发送/采集），动效 ${input.context.animations.length}/${rawAnimations}，可访问性提示 ${input.context.accessibilityHints.length}/${rawA11yHints}${timingDetail}，截图 ${screenshotDetail}`
  );
  emitProgress();

  const modelAStep = startFlowStep(flow, "model-a-analysis", "模型 A 分析");
  const modelBStep = startFlowStep(flow, "model-b-analysis", "模型 B 分析");
  emitProgress();

  const [resultA, resultB] = await Promise.allSettled([
    withRetry(() => adapterA.runAnalysis(input, modelAName)),
    withRetry(() => adapterB.runAnalysis(input, modelBName))
  ]);

  const modelAOutput =
    resultA.status === "fulfilled"
      ? resultA.value
      : fallbackModelOutput(
          input,
          modelAName,
          `模型 A 分析失败：${resultA.reason instanceof Error ? resultA.reason.message : "未知错误"}`,
          resolvedBindings.modelA.endpoint.timeoutMs,
          resolvedBindings.modelA.endpoint.baseUrl
        );
  finishFlowStep(
    modelAStep,
    resultA.status === "fulfilled" ? "success" : "failed",
    resultA.status === "fulfilled"
      ? `输出说明 ${modelAOutput.notes.length} 条`
      : modelAOutput.notes[0]
  );
  emitProgress();

  const modelBOutput =
    resultB.status === "fulfilled"
      ? resultB.value
      : fallbackModelOutput(
          input,
          modelBName,
          `模型 B 分析失败：${resultB.reason instanceof Error ? resultB.reason.message : "未知错误"}`,
          resolvedBindings.modelB.endpoint.timeoutMs,
          resolvedBindings.modelB.endpoint.baseUrl
        );
  finishFlowStep(
    modelBStep,
    resultB.status === "fulfilled" ? "success" : "failed",
    resultB.status === "fulfilled"
      ? `输出说明 ${modelBOutput.notes.length} 条`
      : modelBOutput.notes[0]
  );
  emitProgress();

  if (!input.screenshotDataUrl && params.screenshotCaptureDetail) {
    if (!modelAOutput.debug) {
      modelAOutput.debug = {
        requestModel: modelAName,
        normalizedMode: "markdown_only",
        rawModelOutput: null
      };
    }
    if (!modelAOutput.debug.screenshotFallbackReason) {
      modelAOutput.debug.screenshotFallbackReason = `截图采集阶段：${params.screenshotCaptureDetail}`;
    }
    modelAOutput.debug.screenshotAttached = false;

    if (!modelBOutput.debug) {
      modelBOutput.debug = {
        requestModel: modelBName,
        normalizedMode: "markdown_only",
        rawModelOutput: null
      };
    }
    if (!modelBOutput.debug.screenshotFallbackReason) {
      modelBOutput.debug.screenshotFallbackReason = `截图采集阶段：${params.screenshotCaptureDetail}`;
    }
    modelBOutput.debug.screenshotAttached = false;
  }

  const peerFromAStep = startFlowStep(flow, "peer-review-a", "模型 A 互审模型 B");
  const peerFromBStep = startFlowStep(flow, "peer-review-b", "模型 B 互审模型 A");
  emitProgress();

  const [reviewAResult, reviewBResult] = await Promise.allSettled([
    withRetry(() =>
      adapterA.runPeerReview(
        {
          ownSpec: modelAOutput.spec,
          peerSpec: modelBOutput.spec,
          input
        },
        modelAName
      )
    ),
    withRetry(() =>
      adapterB.runPeerReview(
        {
          ownSpec: modelBOutput.spec,
          peerSpec: modelAOutput.spec,
          input
        },
        modelBName
      )
    )
  ]);

  const reviewFromA = reviewAResult.status === "fulfilled" ? reviewAResult.value : fallbackPeerReview();
  const reviewFromB = reviewBResult.status === "fulfilled" ? reviewBResult.value : fallbackPeerReview();
  finishFlowStep(
    peerFromAStep,
    reviewAResult.status === "fulfilled" ? "success" : "failed",
    reviewAResult.status === "fulfilled"
      ? `异议 ${reviewFromA.objections.length} 条（跑偏 ${countScopeDriftObjections(reviewFromA)}），接受路径 ${reviewFromA.acceptedPaths.length} 条`
      : "模型 A 互审失败，已回退为空结果"
  );
  emitProgress();
  finishFlowStep(
    peerFromBStep,
    reviewBResult.status === "fulfilled" ? "success" : "failed",
    reviewBResult.status === "fulfilled"
      ? `异议 ${reviewFromB.objections.length} 条（跑偏 ${countScopeDriftObjections(reviewFromB)}），接受路径 ${reviewFromB.acceptedPaths.length} 条`
      : "模型 B 互审失败，已回退为空结果"
  );
  emitProgress();

  const arbitrationStep = startFlowStep(flow, "merge-validation", "结果整合与校验");
  emitProgress();
  let validated: UiUxSpecV1;
  try {
    const { finalSpec } = arbitrateFinalSpec({
      modelA: modelAOutput,
      modelB: modelBOutput,
      reviewFromA,
      reviewFromB
    });
    validated = uiUxSpecSchema.parse(finalSpec);
    finishFlowStep(arbitrationStep, "success", "规范结构校验通过");
    emitProgress();
  } catch (error) {
    finishFlowStep(
      arbitrationStep,
      "failed",
      error instanceof Error ? error.message : "结果整合失败"
    );
    emitProgress();
    throw error;
  }

  const output: FinalAnalysisOutput = {
    finalSpec: validated,
    markdownReport: "",
    analysisFlow: [],
    modelOutputs: {
      modelA: modelAOutput,
      modelB: modelBOutput
    },
    peerReviews: {
      fromA: reviewFromA,
      fromB: reviewFromB
    }
  };

  const synthesisStep = startFlowStep(flow, "final-synthesis", "最终整合（多轮修订）");
  emitProgress();
  try {
    let candidateReport = await withRetry(() =>
      adapterJudge.runSynthesis(
        {
          request: params.request,
          finalSpec: validated,
          modelAReport: modelAOutput.notes.join("\n\n"),
          modelBReport: modelBOutput.notes.join("\n\n"),
          reviewFromA,
          reviewFromB
        },
        judgeModelName
      )
    );

    for (let round = 1; round <= MAX_SYNTHESIS_REVISION_ROUNDS; round += 1) {
      const normalized = candidateReport.trim();
      if (!normalized) {
        throw new Error(`第 ${round} 轮输出为空`);
      }

      const scopeReviewResult = await withRetry(() =>
        adapterJudge.runReportScopeReview(
          {
            locale: params.request.locale,
            candidateReport: normalized
          },
          judgeModelName
        )
      ).catch((error) => {
        throw new Error(
          `报告跑偏审查失败（仲裁模型）：${error instanceof Error ? error.message : "未知错误"}`
        );
      });

      const scopeIssues = dedupeScopeIssues(
        extractScopeIssues(scopeReviewResult, sectionIndex)
      );

      if (scopeIssues.length === 0) {
        output.markdownReport = normalized;
        finishFlowStep(
          synthesisStep,
          "success",
          `完成 ${round} 轮修订（仲裁模型），跑偏 0 条，最终长度 ${normalized.length} 字符`
        );
        emitProgress();
        break;
      }

      if (round === MAX_SYNTHESIS_REVISION_ROUNDS) {
        throw new Error(`已修订 ${round} 轮，仍存在 ${scopeIssues.length} 条跑偏`);
      }

      const targetSections = resolveTargetSections(requiredSections, scopeIssues);
      const lockedSections = requiredSections.filter((section) => !targetSections.includes(section));
      const scopeIssueMessages = scopeIssues.map((item) => formatScopeIssue(item));

      synthesisStep.detail = `第 ${round} 轮（仲裁模型）：跑偏 ${scopeIssues.length} 条，目标章节 ${targetSections.length} 个`;
      emitProgress();

      const revisedDraft = await withRetry(() =>
        adapterJudge.runReportRevision(
          {
            locale: params.request.locale,
            candidateReport: normalized,
            scopeIssues: scopeIssueMessages,
            finalSpec: validated,
            round,
            maxRounds: MAX_SYNTHESIS_REVISION_ROUNDS,
            targetSections,
            lockedSections
          },
          judgeModelName
        )
      );

      candidateReport = mergeIncrementalRevision(
        normalized,
        revisedDraft,
        targetSections,
        requiredSections,
        requiredSectionSet
      );
      const changedSections = countChangedTargetSections(
        normalized,
        candidateReport,
        targetSections,
        requiredSectionSet
      );
      synthesisStep.detail = `第 ${round} 轮（仲裁模型）：跑偏 ${scopeIssues.length} 条，目标章节 ${targetSections.length} 个，生效改动 ${changedSections} 个`;
      emitProgress();
    }

    if (!output.markdownReport.trim()) {
      throw new Error("最终整合未产出可用报告");
    }
  } catch (error) {
    finishFlowStep(
      synthesisStep,
      "failed",
      `最终整合失败：${error instanceof Error ? error.message : "未知错误"}`
    );
    emitProgress();
    throw error;
  }

  const reportStep = startFlowStep(flow, "build-report", "报告生成");
  emitProgress();
  finishFlowStep(reportStep, "success", `报告长度 ${output.markdownReport.length} 字符`);
  emitProgress();
  output.analysisFlow = toFlowOutput(flow);

  return output;
}
