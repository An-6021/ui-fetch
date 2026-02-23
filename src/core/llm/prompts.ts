import type { LlmInputPayload, PeerReviewOutput, PromptMessage, UiUxSpecV1 } from "@/core/schema/types";
import { getReportContract } from "@/core/report/contract";

const MAX_PROMPT_DOM_NODES = 120;
const MAX_PROMPT_ANIMATIONS = 24;
const FORBIDDEN_OUTPUT_PATTERNS = [
  "```json",
  "{\"spec\":",
  "\"pageMeta\":",
  "\"designTokens\":"
] as const;
const MAX_SYNTHESIS_REPORT_CHARS = 12_000;

const INTERACTIVE_TAGS = new Set(["button", "a", "input", "select", "textarea"]);
const INTERACTIVE_ROLES = new Set(["button", "link", "tab", "menuitem", "navigation", "textbox", "combobox"]);

function formatSectionOrder(sections: readonly string[]): string {
  return sections.map((section, index) => `${index + 1}) ${section}`).join(" ");
}

function reportLanguageHint(locale: "zh-CN" | "en-US"): string {
  return locale === "zh-CN" ? "Simplified Chinese" : "English";
}

function scoreDomNode(node: LlmInputPayload["context"]["domNodes"][number]): number {
  const area = Math.max(1, node.rect.width * node.rect.height);
  let score = Math.min(3, area / 120_000);

  if (INTERACTIVE_TAGS.has(node.tag)) score += 2.5;
  if (node.role && INTERACTIVE_ROLES.has(node.role)) score += 2.5;
  if (node.text.trim()) score += 1;
  if (node.styles.position === "fixed" || node.styles.position === "sticky") score += 0.6;
  if (node.styles.display.includes("flex") || node.styles.display.includes("grid")) score += 0.4;

  return score;
}

function pickDomNodesForPrompt(input: LlmInputPayload): LlmInputPayload["context"]["domNodes"] {
  const ranked = [...input.context.domNodes]
    .sort((a, b) => scoreDomNode(b) - scoreDomNode(a))
    .slice(0, MAX_PROMPT_DOM_NODES * 2);

  const seen = new Set<string>();
  const selected: LlmInputPayload["context"]["domNodes"] = [];
  for (const node of ranked) {
    const key = `${node.selector}|${node.tag}|${node.role ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push(node);
    if (selected.length >= MAX_PROMPT_DOM_NODES) break;
  }

  return selected;
}

export function summarizeInputForPrompt(input: LlmInputPayload): unknown {
  const domNodes = pickDomNodesForPrompt(input).map((node) => ({
    selector: node.selector,
    tag: node.tag,
    role: node.role,
    text: node.text.slice(0, 120),
    rect: node.rect,
    styles: {
      color: node.styles.color,
      backgroundColor: node.styles.backgroundColor,
      fontSize: node.styles.fontSize,
      fontWeight: node.styles.fontWeight,
      display: node.styles.display,
      gap: node.styles.gap,
      marginTop: node.styles.marginTop,
      paddingTop: node.styles.paddingTop,
      borderRadius: node.styles.borderRadius,
      boxShadow: node.styles.boxShadow
    }
  }));

  const animations = input.context.animations.slice(0, MAX_PROMPT_ANIMATIONS);

  return {
    analysisMode: "reverse_design_spec",
    locale: input.request.locale,
    signals: {
      viewport: input.context.viewport,
      domNodes,
      animations
    },
    screenshot: {
      included: Boolean(input.screenshotDataUrl),
      note: input.screenshotDataUrl
        ? "Screenshot is captured and may be attached to model as image_url in the request."
        : "No screenshot provided."
    }
  };
}

export function buildAnalysisPromptSnapshot(input: LlmInputPayload): {
  summarizedInput: unknown;
  messages: PromptMessage[];
} {
  const summarizedInput = summarizeInputForPrompt(input);
  const reportContract = getReportContract(input.request.locale);
  const messages: PromptMessage[] = [
    {
      role: "system",
      content:
        `You are a principal UI design system specialist. The output must be a universal, reusable design specification inferred from evidence. It is NOT a page analysis. Output Markdown only (no JSON, no code block). Follow requested language exactly: ${reportLanguageHint(input.request.locale)}. Use exactly these H2 sections in order: ${formatSectionOrder(reportContract.requiredSections)}.`
    },
    {
      role: "user",
      content: JSON.stringify({
        task: "Generate a universal UI design specification by reverse-inferring design rules from evidence.",
        locale: input.request.locale,
        outputLanguage: reportLanguageHint(input.request.locale),
        constraints: [
          "Only infer from evidence",
          "Do not output JSON",
          "Do not output code fences",
          "Output only normative design rules, not page-content analysis",
          "Do NOT mention page URL/title/menu/tab/module/chart/business text",
          "Do NOT mention DOM counts, evidence counts, confidence, or conflict discussion",
          "Do NOT narrate what the current page contains",
          "Use concise, measurable, reusable rules",
          "For components, must include color/radius/shadow/spacing/state guidance",
          "Do NOT output font-family or font stack analysis",
          "If evidence is insufficient, provide conservative default ranges instead of speculation"
        ],
        markdownContract: {
          requiredSections: reportContract.requiredSections,
          forbiddenOutputPatterns: FORBIDDEN_OUTPUT_PATTERNS,
          requiredBulletStyle: "- item"
        },
        input: summarizedInput
      })
    }
  ];

  return { summarizedInput, messages };
}

export function buildAnalysisMessages(input: LlmInputPayload): Array<{ role: "system" | "user"; content: string }> {
  return buildAnalysisPromptSnapshot(input).messages;
}

export function buildPeerReviewMessages(input: {
  ownSpec: UiUxSpecV1;
  peerSpec: UiUxSpecV1;
  analysisInput: LlmInputPayload;
}): Array<{ role: "system" | "user"; content: string }> {
  return [
    {
      role: "system",
      content:
        "You are a strict reviewer. Output Markdown only (no JSON, no code block). Use exactly three H2 sections: 1) Objections 2) Scope Drift 3) Accepted Paths."
    },
    {
      role: "user",
      content: JSON.stringify({
        task: "Review peer spec against evidence and your own spec. Raise objections for unsupported claims and explicitly check if the peer output drifts away from universal design-spec goals.",
        guidance: [
          "In Objections section, each bullet must follow: - [low|medium|high] <path>: <reason>",
          "Use dot paths like designTokens.colors",
          "Prefer high severity only for material factual risk",
          "In Scope Drift section, each bullet must follow: - [low|medium|high] <reason>",
          "Scope Drift must flag any page-analysis narration (URL/title/menu/tab/module/chart/dashboard/DOM/evidence/confidence/conflict/process narration)",
          "Scope Drift should also flag over-detailed font family fallback stacks",
          "If no scope drift found, write exactly: - none",
          "In Accepted Paths section, each bullet must be: - <path>"
        ],
        input: {
          ownSpec: input.ownSpec,
          peerSpec: input.peerSpec,
          evidenceSummary: summarizeInputForPrompt(input.analysisInput)
        }
      })
    }
  ];
}

function trimForSynthesis(text: string): string {
  if (text.length <= MAX_SYNTHESIS_REPORT_CHARS) return text;
  return `${text.slice(0, MAX_SYNTHESIS_REPORT_CHARS)}\n\n[truncated]`;
}

function summarizePeerReview(review: PeerReviewOutput): {
  objectionCount: number;
  acceptedCount: number;
  scopeDriftCount: number;
  highSeverityObjections: Array<{ path: string; reason: string }>;
  highSeverityScopeDrift: string[];
} {
  const scopeDrift = review.objections.filter((item) => item.path === "__scope__" || item.path.startsWith("__scope__::"));
  return {
    objectionCount: review.objections.length,
    acceptedCount: review.acceptedPaths.length,
    scopeDriftCount: scopeDrift.length,
    highSeverityObjections: review.objections
      .filter((item) => item.severity === "high")
      .slice(0, 12)
      .map((item) => ({
        path: item.path,
        reason: item.reason
      })),
    highSeverityScopeDrift: scopeDrift
      .filter((item) => item.severity === "high")
      .slice(0, 12)
      .map((item) => item.reason)
  };
}

export function buildSynthesisMessages(input: {
  locale: "zh-CN" | "en-US";
  finalSpec: UiUxSpecV1;
  modelAReport: string;
  modelBReport: string;
  reviewFromA: PeerReviewOutput;
  reviewFromB: PeerReviewOutput;
}): Array<{ role: "system" | "user"; content: string }> {
  const reportContract = getReportContract(input.locale);
  return [
    {
      role: "system",
      content:
        `You are a principal design system architect producing the FINAL universal UI design specification. Output Markdown only (no JSON, no code fences). The document must be normative and reusable across products, not a report of this specific page. Follow requested language exactly: ${reportLanguageHint(input.locale)}.`
    },
    {
      role: "user",
      content: JSON.stringify({
        task: "Synthesize one final universal UI design spec from dual-model drafts and peer reviews.",
        locale: input.locale,
        outputLanguage: reportLanguageHint(input.locale),
        outputContract: {
          requiredSections: reportContract.requiredSections,
          constraints: [
            "If model A/B disagree, choose one and keep only final normative rules",
            "Write for design system governance, not coding task breakdown",
            "Every section must be bullet-oriented, concrete, measurable",
            "Do NOT mention page content, module names, menu items, URL, title, or evidence statistics",
            "Do NOT output confidence/conflict process narration",
            "Do NOT output font-family or font stack analysis",
            "Focus on portable visual rules that can be reused across all products"
          ]
        },
        inputs: {
          localStructuredSpec: input.finalSpec,
          modelAReport: trimForSynthesis(input.modelAReport),
          modelBReport: trimForSynthesis(input.modelBReport),
          peerReviewSummary: {
            fromA: summarizePeerReview(input.reviewFromA),
            fromB: summarizePeerReview(input.reviewFromB)
          }
        }
      })
    }
  ];
}

export function buildReportScopeReviewMessages(input: {
  locale: "zh-CN" | "en-US";
  candidateReport: string;
}): Array<{ role: "system" | "user"; content: string }> {
  const reportContract = getReportContract(input.locale);
  return [
    {
      role: "system",
      content:
        `You are a strict report scope reviewer. Output Markdown only (no JSON, no code block). Follow requested language exactly: ${reportLanguageHint(input.locale)}. Use exactly three H2 sections: 1) Objections 2) Scope Drift 3) Accepted Paths.`
    },
    {
      role: "user",
      content: JSON.stringify({
        task: "Review the candidate markdown report and detect scope drift only.",
        locale: input.locale,
        outputLanguage: reportLanguageHint(input.locale),
        rules: [
          "Scope Drift means page-analysis/process narration instead of portable design specification",
          "Scope Drift also includes font-family/font-stack discussion",
          "In Scope Drift, each bullet must follow: - [low|medium|high] <section-title-or-GLOBAL>: <reason>",
          "section-title must be one exact H2 title from the required section list (or GLOBAL for whole-document issue)",
          "If no scope drift found, write exactly: - none in Scope Drift section",
          "Objections section can be empty; prefer using Scope Drift section for drift findings",
          "Accepted Paths can be empty"
        ],
        markdownContract: {
          requiredSections: ["Objections", "Scope Drift", "Accepted Paths"],
          scopeDriftBullet: "- [low|medium|high] <section-title-or-GLOBAL>: <reason>"
        },
        reportRequiredSections: reportContract.requiredSections,
        candidateReport: trimForSynthesis(input.candidateReport)
      })
    }
  ];
}

export function buildReportRevisionMessages(input: {
  locale: "zh-CN" | "en-US";
  candidateReport: string;
  scopeIssues: string[];
  finalSpec: UiUxSpecV1;
  round: number;
  maxRounds: number;
  targetSections: string[];
  lockedSections: string[];
}): Array<{ role: "system" | "user"; content: string }> {
  const reportContract = getReportContract(input.locale);
  return [
    {
      role: "system",
      content:
        `You are a senior design spec editor. Perform incremental revision only. Output Markdown only. Follow requested language exactly: ${reportLanguageHint(input.locale)}.`
    },
    {
      role: "user",
      content: JSON.stringify({
        task: "Revise the candidate report incrementally to eliminate all scope drift findings.",
        locale: input.locale,
        outputLanguage: reportLanguageHint(input.locale),
        revisionMode: "incremental_section_patch",
        round: input.round,
        maxRounds: input.maxRounds,
        targetSections: input.targetSections,
        lockedSections: input.lockedSections,
        outputContract: {
          requiredSections: reportContract.requiredSections,
          constraints: [
            "Do NOT mention page URL/title/menu/tab/module/chart/business text",
            "Do NOT mention DOM/evidence/confidence/conflict/process narration",
            "Do NOT output font-family or font stack analysis",
            "Use concise measurable design rules",
            "Only modify targetSections",
            "For lockedSections, keep original wording and bullets as stable as possible",
            "Do not rewrite the whole document when only a subset needs fixing"
          ]
        },
        scopeIssues: input.scopeIssues.slice(0, 40),
        referenceSpec: input.finalSpec,
        candidateReport: trimForSynthesis(input.candidateReport)
      })
    }
  ];
}
