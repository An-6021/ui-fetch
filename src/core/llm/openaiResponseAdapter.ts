import {
  buildAnalysisMessages,
  buildPeerReviewMessages,
  buildReportRevisionMessages,
  buildReportScopeReviewMessages,
  buildSynthesisMessages
} from "@/core/llm/prompts";
import { coerceJsonFromModelContent } from "@/core/llm/json";
import { peerReviewSchema, uiUxSpecSchema } from "@/core/schema/uiuxSpec.schema";
import { z } from "zod";
import type {
  LlmInputPayload,
  LlmProviderEndpointConfig,
  ModelAnalysisOutput,
  PeerReviewOutput,
  UiUxSpecV1
} from "@/core/schema/types";
import type {
  LlmProviderAdapter,
  PeerReviewInput,
  ReportRevisionInput,
  ReportScopeReviewInput,
  SynthesisInput
} from "@/core/llm/providerAdapter";

type ChatMessage = { role: "system" | "user"; content: string };
type ChatTextPart = { type: "text"; text: string };
type ChatImagePart = { type: "image_url"; image_url: { url: string; detail?: "low" | "high" | "auto" } };
type ChatMessagePayload = {
  role: "system" | "user";
  content: string | Array<ChatTextPart | ChatImagePart>;
};

type ChatCompletionResponse = {
  choices?: Array<{
    message?: {
      content?: unknown;
    };
  }>;
  error?: {
    message?: string;
  };
};

type JsonRecord = Record<string, unknown>;

const ALLOWED_EVIDENCE_TYPES = new Set(["dom", "style", "screenshot", "animation", "a11y"]);
const ALLOWED_WINNERS = new Set(["modelA", "modelB", "unresolved"]);
const ALLOWED_SEVERITIES = new Set(["low", "medium", "high"]);
const SCOPE_PATH_PREFIX = "__scope__::";
const EXPECTED_SPEC_KEYS = new Set([
  "pageMeta",
  "designTokens",
  "layout",
  "components",
  "interactions",
  "accessibility",
  "heuristics",
  "evidence",
  "confidence",
  "conflicts"
]);

type ContractViolation = {
  path: string;
  message: string;
};

const strictAnalysisEnvelopeSchema = z
  .object({
    spec: uiUxSpecSchema,
    notes: z.array(z.string())
  })
  .strict();

function shouldFallbackWithoutScreenshot(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /image|vision|multimodal|content part|unsupported|invalid image|too large|payload too large|413/i.test(
    error.message
  );
}

function isReasoningEffortUnsupported(status: number, message: string): boolean {
  if (status !== 400) return false;
  return /reasoning[_-]?effort|unsupported|unknown|unrecognized|additional properties|invalid/i.test(message);
}

function attachScreenshotToMessages(messages: ChatMessage[], screenshotDataUrl?: string): {
  payload: ChatMessagePayload[];
  attached: boolean;
} {
  if (!screenshotDataUrl) {
    return {
      payload: messages.map((item) => ({ role: item.role, content: item.content })),
      attached: false
    };
  }

  const payload = messages.map((item, index) => {
    const isLast = index === messages.length - 1;
    if (!isLast || item.role !== "user") {
      return { role: item.role, content: item.content } satisfies ChatMessagePayload;
    }
    return {
      role: item.role,
      content: [
        { type: "text", text: item.content },
        {
          type: "image_url",
          image_url: {
            url: screenshotDataUrl,
            detail: "low"
          }
        }
      ]
    } satisfies ChatMessagePayload;
  });

  return { payload, attached: true };
}

function toChatPayload(messages: ChatMessage[]): ChatMessagePayload[] {
  return messages.map((item) => ({ role: item.role, content: item.content }));
}

function asRecord(value: unknown): JsonRecord | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as JsonRecord;
}

function toArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  const record = asRecord(value);
  if (record) return Object.values(record);
  if (value === undefined || value === null) return [];
  return [value];
}

function toString(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return fallback;
}

function clamp01(value: number): number {
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function toNumber(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function toScore(value: unknown, fallback = 0): number {
  return clamp01(toNumber(value, fallback));
}

function toStringArray(value: unknown): string[] {
  if (typeof value === "string") {
    const parts = value.split(/[\n,;|]/).map((item) => item.trim()).filter(Boolean);
    return parts.length > 0 ? parts : [value];
  }

  return toArray(value)
    .map((item) => toString(item).trim())
    .filter(Boolean);
}

function toLayoutSections(value: unknown): Array<{ name: string; description: string; selector?: string }> {
  return toArray(value)
    .map((item, index) => {
      const rec = asRecord(item);
      if (!rec) {
        const text = toString(item).trim();
        if (!text) return undefined;
        return { name: `section-${index + 1}`, description: text };
      }

      const name = toString(rec.name ?? rec.title ?? `section-${index + 1}`).trim() || `section-${index + 1}`;
      const description = toString(rec.description ?? rec.purpose ?? rec.summary, "").trim();
      const selector = toString(rec.selector ?? rec.path, "").trim();
      return {
        name,
        description,
        selector: selector || undefined
      };
    })
    .filter((item): item is { name: string; description: string; selector?: string } => Boolean(item));
}

function toComponents(value: unknown): Array<{
  name: string;
  selector: string;
  purpose: string;
  states: string[];
  tokensUsed: string[];
}> {
  return toArray(value)
    .map((item, index) => {
      const rec = asRecord(item);
      if (!rec) {
        const name = toString(item).trim();
        if (!name) return undefined;
        return { name, selector: "", purpose: "", states: [], tokensUsed: [] };
      }

      return {
        name: toString(rec.name ?? rec.title ?? `component-${index + 1}`).trim() || `component-${index + 1}`,
        selector: toString(rec.selector ?? rec.path, "").trim(),
        purpose: toString(rec.purpose ?? rec.description, "").trim(),
        states: toStringArray(rec.states),
        tokensUsed: toStringArray(rec.tokensUsed ?? rec.tokens ?? rec.usedTokens)
      };
    })
    .filter((item): item is { name: string; selector: string; purpose: string; states: string[]; tokensUsed: string[] } =>
      Boolean(item)
    );
}

function toInteractions(value: unknown): Array<{
  trigger: string;
  target: string;
  behavior: string;
  durationMs?: number;
  easing?: string;
}> {
  const interactions: Array<{
    trigger: string;
    target: string;
    behavior: string;
    durationMs?: number;
    easing?: string;
  }> = [];

  for (const item of toArray(value)) {
    const rec = asRecord(item);
    if (!rec) continue;

    const duration = rec.durationMs ?? rec.duration;
    const easing = toString(rec.easing ?? rec.curve, "").trim();

    const interaction: {
      trigger: string;
      target: string;
      behavior: string;
      durationMs?: number;
      easing?: string;
    } = {
      trigger: toString(rec.trigger ?? rec.event, "").trim(),
      target: toString(rec.target ?? rec.selector, "").trim(),
      behavior: toString(rec.behavior ?? rec.effect, "").trim()
    };

    if (duration !== undefined) {
      interaction.durationMs = Math.max(0, toNumber(duration, 0));
    }
    if (easing) {
      interaction.easing = easing;
    }

    interactions.push(interaction);
  }

  return interactions;
}

function toEvidence(value: unknown): Array<{
  id: string;
  type: "dom" | "style" | "screenshot" | "animation" | "a11y";
  nodeRef?: string;
  snippet?: string;
  screenshotRef?: string;
  confidence: number;
}> {
  const evidenceList: Array<{
    id: string;
    type: "dom" | "style" | "screenshot" | "animation" | "a11y";
    nodeRef?: string;
    snippet?: string;
    screenshotRef?: string;
    confidence: number;
  }> = [];

  const items = toArray(value);
  for (let index = 0; index < items.length; index += 1) {
    const rec = asRecord(items[index]);
    if (!rec) continue;

    const rawType = toString(rec.type, "dom");
    const type = ALLOWED_EVIDENCE_TYPES.has(rawType)
      ? (rawType as "dom" | "style" | "screenshot" | "animation" | "a11y")
      : "dom";
    const nodeRef = toString(rec.nodeRef ?? rec.selector, "").trim();
    const snippet = toString(rec.snippet ?? rec.detail, "").trim();
    const screenshotRef = toString(rec.screenshotRef ?? rec.imageRef, "").trim();

    evidenceList.push({
      id: toString(rec.id, `evidence-${index + 1}`),
      type,
      nodeRef: nodeRef || undefined,
      snippet: snippet || undefined,
      screenshotRef: screenshotRef || undefined,
      confidence: toScore(rec.confidence, 0.5)
    });
  }

  return evidenceList;
}

function toConfidence(value: unknown): { global: number; bySection: Record<string, number> } {
  if (typeof value === "number" || typeof value === "string") {
    return {
      global: toScore(value, 0.5),
      bySection: {}
    };
  }

  const rec = asRecord(value);
  if (!rec) {
    return {
      global: 0.5,
      bySection: {}
    };
  }

  const bySectionRaw = asRecord(rec.bySection);
  const bySection: Record<string, number> = {};
  if (bySectionRaw) {
    for (const [key, val] of Object.entries(bySectionRaw)) {
      bySection[key] = toScore(val, 0.5);
    }
  }

  return {
    global: toScore(rec.global, 0.5),
    bySection
  };
}

function toConflicts(value: unknown): Array<{
  path: string;
  modelAValue?: unknown;
  modelBValue?: unknown;
  winner: "modelA" | "modelB" | "unresolved";
  reason: string;
  delta: number;
}> {
  const conflicts: Array<{
    path: string;
    modelAValue?: unknown;
    modelBValue?: unknown;
    winner: "modelA" | "modelB" | "unresolved";
    reason: string;
    delta: number;
  }> = [];

  for (const item of toArray(value)) {
    const rec = asRecord(item);
    if (!rec) continue;

    const winnerRaw = toString(rec.winner, "unresolved");
    const winner = ALLOWED_WINNERS.has(winnerRaw)
      ? (winnerRaw as "modelA" | "modelB" | "unresolved")
      : "unresolved";

    conflicts.push({
      path: toString(rec.path, "").trim(),
      modelAValue: rec.modelAValue,
      modelBValue: rec.modelBValue,
      winner,
      reason: toString(rec.reason, "").trim(),
      delta: toScore(rec.delta, 0)
    });
  }

  return conflicts;
}

function formatZodPath(path: (string | number)[]): string {
  return path.length === 0 ? "(root)" : path.join(".");
}

function normalizeScopePath(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) return trimmed;

  const lowered = trimmed.toLowerCase();
  if (lowered === "__scope__" || lowered === "scope" || lowered === "scopedrift") {
    return "__scope__";
  }
  if (lowered.startsWith(`${SCOPE_PATH_PREFIX}`)) {
    const section = trimmed.slice(SCOPE_PATH_PREFIX.length).trim();
    return section ? `${SCOPE_PATH_PREFIX}${section}` : "__scope__";
  }
  if (lowered.startsWith("scope:") || lowered.startsWith("scopedrift:")) {
    const section = trimmed.slice(trimmed.indexOf(":") + 1).trim();
    return section ? `${SCOPE_PATH_PREFIX}${section}` : "__scope__";
  }

  return trimmed;
}

function collectContractViolations(raw: unknown): ContractViolation[] {
  const violations: ContractViolation[] = [];
  const strictParsed = strictAnalysisEnvelopeSchema.safeParse(raw);
  if (!strictParsed.success) {
    for (const issue of strictParsed.error.issues) {
      violations.push({
        path: formatZodPath(issue.path),
        message: issue.message
      });
    }
  }

  const root = asRecord(raw);
  const spec = asRecord(root?.spec);
  if (spec) {
    for (const key of Object.keys(spec)) {
      if (!EXPECTED_SPEC_KEYS.has(key)) {
        violations.push({
          path: `spec.${key}`,
          message: "Unexpected section key"
        });
      }
    }
  }

  const deduped = new Map<string, ContractViolation>();
  for (const item of violations) {
    const signature = `${item.path}::${item.message}`;
    if (!deduped.has(signature)) {
      deduped.set(signature, item);
    }
  }
  return Array.from(deduped.values());
}

function coerceAnalysisOutput(
  raw: unknown,
  input: LlmInputPayload
): { spec: UiUxSpecV1; notes: string[] } {
  const root = asRecord(raw) ?? {};
  const rawSpec = asRecord(root.spec) ?? asRecord(raw) ?? {};

  const pageMetaRaw = asRecord(rawSpec.pageMeta);
  const viewportRaw = asRecord(pageMetaRaw?.viewport);

  const designTokensRaw = asRecord(rawSpec.designTokens);
  const layoutRaw = asRecord(rawSpec.layout);
  const accessibilityRaw = asRecord(rawSpec.accessibility);
  const heuristicsRaw = asRecord(rawSpec.heuristics);

  const spec: UiUxSpecV1 = {
    pageMeta: {
      url: toString(pageMetaRaw?.url, input.context.url),
      title: toString(pageMetaRaw?.title, input.context.title),
      viewport: {
        width: Math.max(1, Math.round(toNumber(viewportRaw?.width, input.context.viewport.width))),
        height: Math.max(1, Math.round(toNumber(viewportRaw?.height, input.context.viewport.height)))
      },
      capturedAt: toString(pageMetaRaw?.capturedAt, input.context.capturedAt)
    },
    designTokens: {
      colors: toStringArray(designTokensRaw?.colors),
      spacing: toStringArray(designTokensRaw?.spacing),
      radius: toStringArray(designTokensRaw?.radius),
      shadows: toStringArray(designTokensRaw?.shadows)
    },
    layout: {
      grid: toString(layoutRaw?.grid, "unknown"),
      sections: toLayoutSections(layoutRaw?.sections)
    },
    components: toComponents(rawSpec.components),
    interactions: toInteractions(rawSpec.interactions),
    accessibility: {
      score: toScore(accessibilityRaw?.score, 0),
      contrastIssues: toStringArray(accessibilityRaw?.contrastIssues),
      focusIssues: toStringArray(accessibilityRaw?.focusIssues),
      semanticIssues: toStringArray(accessibilityRaw?.semanticIssues)
    },
    heuristics: {
      visualHierarchy: toScore(heuristicsRaw?.visualHierarchy, 0),
      consistency: toScore(heuristicsRaw?.consistency, 0),
      clarity: toScore(heuristicsRaw?.clarity, 0),
      feedback: toScore(heuristicsRaw?.feedback, 0),
      score: toScore(heuristicsRaw?.score, 0)
    },
    evidence: toEvidence(rawSpec.evidence),
    confidence: toConfidence(rawSpec.confidence),
    conflicts: toConflicts(rawSpec.conflicts)
  };

  const validatedSpec = uiUxSpecSchema.parse(spec);

  const notes = toStringArray(root.notes);
  return {
    spec: validatedSpec,
    notes
  };
}

function coercePeerReviewOutput(raw: unknown): PeerReviewOutput {
  const parsed = peerReviewSchema.safeParse(raw);
  if (parsed.success) return parsed.data;

  const root = asRecord(raw) ?? {};
  const objections = toArray(root.objections)
    .map((item) => {
      const rec = asRecord(item);
      if (!rec) return undefined;
      const severityRaw = toString(rec.severity, "low");
      const severity = ALLOWED_SEVERITIES.has(severityRaw)
        ? (severityRaw as "low" | "medium" | "high")
        : "low";
      const rawPath = toString(rec.path, "").trim();
      const path = normalizeScopePath(rawPath);
      const reason = toString(rec.reason, "").trim();
      if (!path || !reason) return undefined;
      return { path, reason, severity };
    })
    .filter((item): item is { path: string; reason: string; severity: "low" | "medium" | "high" } =>
      Boolean(item)
    );

  const scopeDrift = toArray(root.scopeDrift)
    .map((item) => {
      const rec = asRecord(item);
      if (rec) {
        const severityRaw = toString(rec.severity, "medium");
        const severity = ALLOWED_SEVERITIES.has(severityRaw)
          ? (severityRaw as "low" | "medium" | "high")
          : "medium";
        const reason = toString(rec.reason ?? rec.detail ?? rec.message, "").trim();
        if (!reason) return undefined;
        const section = toString(rec.section, "").trim();
        return { path: section ? `${SCOPE_PATH_PREFIX}${section}` : "__scope__", reason, severity };
      }
      const reason = toString(item, "").trim();
      if (!reason) return undefined;
      return { path: "__scope__", reason, severity: "medium" as const };
    })
    .filter((item): item is { path: string; reason: string; severity: "low" | "medium" | "high" } =>
      Boolean(item)
    );

  return {
    objections: [...objections, ...scopeDrift],
    acceptedPaths: toStringArray(root.acceptedPaths)
  };
}

function parsePeerReviewMarkdown(markdown: string): PeerReviewOutput {
  const lines = markdown.split(/\r?\n/);
  let section: "none" | "objections" | "scope" | "accepted" = "none";

  const objections: PeerReviewOutput["objections"] = [];
  const acceptedPaths: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (/^##\s*objections\b/i.test(line)) {
      section = "objections";
      continue;
    }
    if (/^##\s*scope drift\b/i.test(line)) {
      section = "scope";
      continue;
    }
    if (/^##\s*accepted paths\b/i.test(line)) {
      section = "accepted";
      continue;
    }

    if (!/^[*-]\s+/.test(line)) continue;
    const bullet = line.replace(/^[*-]\s+/, "").trim();

    if (section === "objections") {
      const match = bullet.match(
        /^\[(low|medium|high)\]\s*([a-zA-Z0-9_.-]+)\s*[:：-]\s*(.+)$/i
      );
      if (!match) continue;
      objections.push({
        severity: match[1].toLowerCase() as "low" | "medium" | "high",
        path: match[2],
        reason: match[3].trim()
      });
      continue;
    }

    if (section === "scope") {
      if (/^none$/i.test(bullet)) continue;
      const match = bullet.match(/^\[(low|medium|high)\]\s*(.+)$/i);
      if (!match) continue;
      const scopeBody = match[2].trim();
      const scopedReasonMatch = scopeBody.match(/^(.+?)\s*[:：]\s*(.+)$/);
      const path = scopedReasonMatch
        ? normalizeScopePath(
          scopedReasonMatch[1].trim().toLowerCase() === "global"
            ? "__scope__"
            : `${SCOPE_PATH_PREFIX}${scopedReasonMatch[1].trim()}`
        )
        : "__scope__";
      const reason = scopedReasonMatch ? scopedReasonMatch[2].trim() : scopeBody;
      if (!reason) continue;
      objections.push({
        severity: match[1].toLowerCase() as "low" | "medium" | "high",
        path,
        reason
      });
      continue;
    }

    if (section === "accepted") {
      const path = bullet.split(/[:：]/)[0].trim();
      if (path) acceptedPaths.push(path);
    }
  }

  return {
    objections,
    acceptedPaths
  };
}

export class OpenAIResponseAdapter implements LlmProviderAdapter {
  constructor(private readonly config: LlmProviderEndpointConfig) { }

  async runAnalysis(input: LlmInputPayload, model: string): Promise<ModelAnalysisOutput> {
    const messages = buildAnalysisMessages(input);
    const withScreenshot = attachScreenshotToMessages(messages, input.screenshotDataUrl);

    let markdown = "";
    let screenshotAttached = false;
    let screenshotFallbackReason: string | undefined;

    try {
      markdown = await this.chatText(model, withScreenshot.payload, "analysis");
      screenshotAttached = withScreenshot.attached;
    } catch (error) {
      if (withScreenshot.attached && shouldFallbackWithoutScreenshot(error)) {
        screenshotFallbackReason = error instanceof Error ? error.message : "截图模式失败，已降级文本模式";
        markdown = await this.chatText(model, toChatPayload(messages), "analysis");
        screenshotAttached = false;
      } else {
        throw error;
      }
    }

    return {
      spec: buildMinimalSpecFromContext(input),
      notes: markdown ? [markdown] : [],
      debug: {
        requestModel: model,
        normalizedMode: "markdown_only",
        rawModelOutput: markdown,
        requestTimeoutMs: this.config.timeoutMs,
        requestBaseUrl: this.config.baseUrl,
        screenshotAttached,
        screenshotFallbackReason,
        contractViolations: []
      }
    };
  }

  async runPeerReview(input: PeerReviewInput, model: string): Promise<PeerReviewOutput> {
    const messages = buildPeerReviewMessages({
      ownSpec: input.ownSpec,
      peerSpec: input.peerSpec,
      analysisInput: input.input
    });
    const markdown = await this.chatText(model, toChatPayload(messages), "peer-review");
    return parsePeerReviewMarkdown(markdown);
  }

  async runSynthesis(input: SynthesisInput, model: string): Promise<string> {
    const messages = buildSynthesisMessages({
      locale: input.request.locale,
      finalSpec: input.finalSpec,
      modelAReport: input.modelAReport,
      modelBReport: input.modelBReport,
      reviewFromA: input.reviewFromA,
      reviewFromB: input.reviewFromB
    });
    return this.chatText(model, toChatPayload(messages), "synthesis");
  }

  async runReportScopeReview(input: ReportScopeReviewInput, model: string): Promise<PeerReviewOutput> {
    const messages = buildReportScopeReviewMessages({
      locale: input.locale,
      candidateReport: input.candidateReport
    });
    const markdown = await this.chatText(model, toChatPayload(messages), "peer-review");
    return parsePeerReviewMarkdown(markdown);
  }

  async runReportRevision(input: ReportRevisionInput, model: string): Promise<string> {
    const messages = buildReportRevisionMessages({
      locale: input.locale,
      candidateReport: input.candidateReport,
      scopeIssues: input.scopeIssues,
      finalSpec: input.finalSpec,
      round: input.round,
      maxRounds: input.maxRounds,
      targetSections: input.targetSections,
      lockedSections: input.lockedSections
    });
    return this.chatText(model, toChatPayload(messages), "synthesis");
  }

  private async chatText(
    model: string,
    messages: ChatMessagePayload[],
    mode: "analysis" | "peer-review" | "synthesis"
  ): Promise<string> {
    const baseUrl = this.config.baseUrl.replace(/\/$/, "");
    const endpoint = `${baseUrl}/chat/completions`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);

    const requestBase = {
      model,
      messages,
      temperature: mode === "analysis" ? 0.2 : mode === "peer-review" ? 0.1 : 0.15
    };

    const requestOnce = async (
      includeReasoningEffort: boolean
    ): Promise<{ response: Response; payload: ChatCompletionResponse }> => {
      let response: Response;

      try {
        const body: Record<string, unknown> = { ...requestBase };
        if (includeReasoningEffort) {
          body.reasoning_effort = this.config.reasoningEffort;
        }

        response = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this.config.apiKey}`
          },
          body: JSON.stringify(body),
          signal: controller.signal
        });
      } catch (error) {
        if (
          (error instanceof DOMException && error.name === "AbortError") ||
          (error instanceof Error && /aborted|abort/i.test(error.message))
        ) {
          throw new Error(timeoutHint);
        }
        throw error;
      }

      let payload: ChatCompletionResponse;
      try {
        payload = (await response.json()) as ChatCompletionResponse;
      } catch {
        throw new Error("提供商返回了非 JSON 响应");
      }

      return { response, payload };
    };

    let response: Response;
    let payload: ChatCompletionResponse;
    const timeoutHint = `请求超时（${this.config.timeoutMs}ms）：${endpoint}`;
    try {
      const preferReasoningEffort = mode === "analysis" || mode === "synthesis";
      ({ response, payload } = await requestOnce(preferReasoningEffort));

      if (preferReasoningEffort && !response.ok) {
        const message = payload.error?.message ?? `HTTP ${response.status}`;
        if (isReasoningEffortUnsupported(response.status, message)) {
          ({ response, payload } = await requestOnce(false));
        }
      }
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      const message = payload.error?.message ?? `HTTP ${response.status}`;
      throw new Error(`提供商请求失败：${message}`);
    }

    const content = payload.choices?.[0]?.message?.content;
    let text = "";

    if (Array.isArray(content)) {
      text = content
        .map((item) => {
          if (typeof item === "string") return item;
          if (item && typeof item === "object" && "text" in item && typeof item.text === "string") {
            return item.text;
          }
          return "";
        })
        .join("\n")
        .trim();
    } else if (typeof content === "string") {
      text = content.trim();
    } else if (content && typeof content === "object" && "text" in content && typeof content.text === "string") {
      text = content.text.trim();
    } else {
      throw new Error("模型响应内容为空或非文本格式");
    }

    if (!text) throw new Error("模型返回内容为空");

    // "OpenAI-Response" 格式处理：如果外层响应的 content 实际上是包含了又一层完整 OpenAI 响应的 JSON 字符串（常见于某些转译网关或特殊中间件）
    // 尝试将其解析并剥离出内部真实的 content。
    try {
      const parsedInner = JSON.parse(text);
      if (parsedInner && typeof parsedInner === "object" && Array.isArray(parsedInner.choices)) {
        const innerContent = parsedInner.choices[0]?.message?.content;
        if (typeof innerContent === "string") {
          return innerContent.trim();
        }
      }
    } catch {
      // 并非嵌套 JSON，忽略并返回作为直出的 Markdown 文本。
    }

    return text;
  }
}

function uniqueStrings(values: Array<string | undefined>, limit = 16): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const value = (raw ?? "").trim();
    if (!value) continue;
    if (!seen.has(value)) {
      seen.add(value);
      result.push(value);
    }
    if (result.length >= limit) break;
  }
  return result;
}

function inferComponentName(tag: string, role: string | null): string {
  const normalizedTag = tag.toLowerCase();
  const normalizedRole = (role ?? "").toLowerCase();

  if (normalizedRole === "navigation" || normalizedTag === "nav") return "Navigation";
  if (normalizedRole === "button" || normalizedTag === "button") return "Button";
  if (normalizedRole === "link" || normalizedTag === "a") return "Link";
  if (normalizedRole === "tab") return "Tab";
  if (normalizedRole === "menuitem") return "MenuItem";
  return normalizedTag.charAt(0).toUpperCase() + normalizedTag.slice(1);
}

function inferComponentPurpose(tag: string, role: string | null, text: string): string {
  const normalizedRole = (role ?? "").toLowerCase();
  if (normalizedRole === "navigation") return "承载导航结构";
  if (normalizedRole === "button") return "触发动作";
  if (normalizedRole === "link") return "用于页面跳转";
  if (normalizedRole === "tab") return "切换视图内容";

  const trimmed = text.trim();
  if (trimmed) return `展示“${trimmed.slice(0, 24)}”相关信息或入口`;
  return `${tag} 元素`;
}

export function buildMinimalSpecFromContext(input: LlmInputPayload): UiUxSpecV1 {
  const domNodes = input.context.domNodes;
  const animations = input.context.animations;
  const a11yHints = input.context.accessibilityHints;

  const colors = uniqueStrings(
    domNodes.flatMap((node) => [node.styles.color, node.styles.backgroundColor]),
    24
  );

  const spacing = uniqueStrings(
    domNodes.flatMap((node) => [node.styles.marginTop, node.styles.paddingTop, node.styles.gap]),
    20
  ).filter((value) => value !== "0px" && value !== "normal");
  const radius = uniqueStrings(domNodes.map((node) => node.styles.borderRadius), 12).filter(
    (value) => value !== "0px"
  );
  const shadows = uniqueStrings(domNodes.map((node) => node.styles.boxShadow), 12).filter(
    (value) => value !== "none"
  );

  const sections = domNodes
    .filter(
      (node) =>
        node.rect.width >= input.context.viewport.width * 0.22 &&
        node.rect.height >= 36 &&
        node.rect.y >= 0
    )
    .sort((a, b) => (a.rect.y === b.rect.y ? a.rect.x - b.rect.x : a.rect.y - b.rect.y))
    .slice(0, 8)
    .map((node, index) => ({
      name: `section-${index + 1}`,
      description: `${node.tag}${node.role ? `(${node.role})` : ""} ${Math.round(node.rect.width)}x${Math.round(
        node.rect.height
      )}`,
      selector: node.selector
    }));

  const componentCandidates = domNodes.filter((node) => {
    const tag = node.tag.toLowerCase();
    const role = (node.role ?? "").toLowerCase();
    return (
      ["button", "a", "input", "select", "textarea", "nav"].includes(tag) ||
      ["button", "link", "tab", "navigation", "menuitem"].includes(role)
    );
  });

  const seenSelectors = new Set<string>();
  const components: UiUxSpecV1["components"] = [];
  for (const node of componentCandidates) {
    const selector = node.selector.trim();
    if (!selector || seenSelectors.has(selector)) continue;
    seenSelectors.add(selector);

    const tokensUsed: string[] = [];
    if (node.styles.color) tokensUsed.push("color");
    if (node.styles.backgroundColor) tokensUsed.push("backgroundColor");
    if (node.styles.borderRadius) tokensUsed.push("borderRadius");
    if (node.styles.fontSize) tokensUsed.push("fontSize");

    components.push({
      name: inferComponentName(node.tag, node.role),
      selector,
      purpose: inferComponentPurpose(node.tag, node.role, node.text),
      states: ["default"],
      tokensUsed
    });

    if (components.length >= 18) break;
  }

  const interactions: UiUxSpecV1["interactions"] = animations.slice(0, 20).map((item) => ({
    trigger: "load_or_state_change",
    target: item.targetSelector,
    behavior: item.name,
    durationMs: Number.isFinite(item.durationMs) ? Math.max(0, item.durationMs) : 0,
    easing: item.easing
  }));

  const contrastIssues = uniqueStrings(
    a11yHints.filter((item) => item.issue === "contrast").map((item) => item.detail),
    20
  );
  const focusIssues = uniqueStrings(
    a11yHints.filter((item) => item.issue === "focus").map((item) => item.detail),
    20
  );
  const semanticIssues = uniqueStrings(
    a11yHints.filter((item) => item.issue === "semantic").map((item) => item.detail),
    20
  );

  const visualHierarchy = clamp01(0.3 + Math.min(0.25, sections.length * 0.04) + Math.min(0.2, colors.length * 0.01));
  const consistency = clamp01(0.5 + Math.min(0.2, Math.max(0, 10 - components.length) * 0.02));
  const clarity = clamp01(0.35 + Math.min(0.25, components.length * 0.02) + (sections.length > 0 ? 0.1 : 0));
  const feedback = clamp01(interactions.length > 0 ? 0.72 : 0.4);

  return {
    pageMeta: {
      url: input.context.url,
      title: input.context.title,
      viewport: input.context.viewport,
      capturedAt: input.context.capturedAt
    },
    designTokens: {
      colors,
      spacing,
      radius,
      shadows
    },
    layout: {
      grid: sections.length > 0 ? "freeform-flow" : "unknown",
      sections
    },
    components,
    interactions,
    accessibility: {
      score: clamp01(1 - Math.min(0.8, a11yHints.length * 0.04)),
      contrastIssues,
      focusIssues,
      semanticIssues
    },
    heuristics: {
      visualHierarchy,
      consistency,
      clarity,
      feedback,
      score: clamp01((visualHierarchy + consistency + clarity + feedback) / 4)
    },
    evidence: [],
    confidence: {
      global: 0,
      bySection: {}
    },
    conflicts: []
  };
}
