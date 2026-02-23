import type {
  ConflictItem,
  ModelAnalysisOutput,
  PeerReviewOutput,
  UiUxSpecV1
} from "@/core/schema/types";

type SectionKey =
  | "designTokens"
  | "layout"
  | "components"
  | "interactions"
  | "accessibility"
  | "heuristics";

const SECTIONS: SectionKey[] = [
  "designTokens",
  "layout",
  "components",
  "interactions",
  "accessibility",
  "heuristics"
];

function isScopeDriftPath(path: string): boolean {
  const normalized = path.trim().toLowerCase();
  return (
    normalized === "__scope__" ||
    normalized.startsWith("__scope__::") ||
    normalized === "scope" ||
    normalized === "scopedrift"
  );
}

function scopeSeverityWeight(severity: "low" | "medium" | "high"): number {
  if (severity === "high") return 3;
  if (severity === "medium") return 2;
  return 1;
}

function clamp01(value: number): number {
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([key, val]) => `${JSON.stringify(key)}:${stableStringify(val)}`).join(",")}}`;
}

function countObjections(review: PeerReviewOutput, section: SectionKey): number {
  return review.objections.filter((item) => item.path === section || item.path.startsWith(`${section}.`)).length;
}

function countAcceptedPaths(review: PeerReviewOutput, section: SectionKey): number {
  return review.acceptedPaths.filter((path) => path === section || path.startsWith(`${section}.`)).length;
}

function calcScopeDriftPenalty(review: PeerReviewOutput): number {
  return review.objections
    .filter((item) => isScopeDriftPath(item.path))
    .reduce((total, item) => total + scopeSeverityWeight(item.severity), 0);
}

function calcPeerVote(params: {
  section: SectionKey;
  reviewAgainstThisModel: PeerReviewOutput;
}): number {
  const objections = countObjections(params.reviewAgainstThisModel, params.section);
  const accepted = countAcceptedPaths(params.reviewAgainstThisModel, params.section);
  const scopeDriftPenalty = calcScopeDriftPenalty(params.reviewAgainstThisModel);
  return accepted - objections - scopeDriftPenalty;
}

export function arbitrateFinalSpec(input: {
  modelA: ModelAnalysisOutput;
  modelB: ModelAnalysisOutput;
  reviewFromA: PeerReviewOutput;
  reviewFromB: PeerReviewOutput;
}): { finalSpec: UiUxSpecV1; conflicts: ConflictItem[] } {
  const specA = input.modelA.spec;
  const specB = input.modelB.spec;
  const conflicts: ConflictItem[] = [];

  const finalSpec: UiUxSpecV1 = {
    pageMeta: specA.pageMeta,
    designTokens: specA.designTokens,
    layout: specA.layout,
    components: specA.components,
    interactions: specA.interactions,
    accessibility: specA.accessibility,
    heuristics: specA.heuristics,
    evidence: specA.evidence,
    confidence: specA.confidence,
    conflicts: []
  };

  for (const section of SECTIONS) {
    const valueA = specA[section];
    const valueB = specB[section];

    if (stableStringify(valueA) === stableStringify(valueB)) {
      (finalSpec as Record<string, unknown>)[section] = valueA;
      continue;
    }

    const voteA = calcPeerVote({
      section,
      reviewAgainstThisModel: input.reviewFromB
    });
    const voteB = calcPeerVote({
      section,
      reviewAgainstThisModel: input.reviewFromA
    });

    const delta = Math.abs(voteA - voteB);
    if (voteA !== voteB) {
      const winner = voteA > voteB ? "modelA" : "modelB";
      (finalSpec as Record<string, unknown>)[section] = winner === "modelA" ? valueA : valueB;
      conflicts.push({
        path: section,
        modelAValue: valueA,
        modelBValue: valueB,
        winner,
        reason: `互审投票胜出（A=${voteA}, B=${voteB}）。`,
        delta: clamp01(delta / 4)
      });
      continue;
    }

    (finalSpec as Record<string, unknown>)[section] = valueA;
    conflicts.push({
      path: section,
      modelAValue: valueA,
      modelBValue: valueB,
      winner: "unresolved",
      reason: `互审投票持平（A=${voteA}, B=${voteB}），保留 modelA 并建议人工复核。`,
      delta: 0
    });
  }

  finalSpec.confidence = {
    global: 0,
    bySection: {}
  };
  finalSpec.conflicts = conflicts;

  return { finalSpec, conflicts };
}
