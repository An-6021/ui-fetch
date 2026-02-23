import { z } from "zod";

const numericScore = z.number().min(0).max(1);

const evidenceItemSchema = z.object({
  id: z.string().min(1),
  type: z.enum(["dom", "style", "screenshot", "animation", "a11y"]),
  nodeRef: z.string().optional(),
  snippet: z.string().optional(),
  screenshotRef: z.string().optional(),
  confidence: numericScore
});

const conflictItemSchema = z.object({
  path: z.string().min(1),
  modelAValue: z.unknown(),
  modelBValue: z.unknown(),
  winner: z.enum(["modelA", "modelB", "unresolved"]),
  reason: z.string().min(1),
  delta: numericScore
});

export const uiUxSpecSchema = z.object({
  pageMeta: z.object({
    url: z.string().url(),
    title: z.string(),
    viewport: z.object({
      width: z.number().int().positive(),
      height: z.number().int().positive()
    }),
    capturedAt: z.string().min(1)
  }),
  designTokens: z.object({
    colors: z.array(z.string()),
    spacing: z.array(z.string()),
    radius: z.array(z.string()),
    shadows: z.array(z.string())
  }),
  layout: z.object({
    grid: z.string(),
    sections: z.array(
      z.object({
        name: z.string(),
        description: z.string(),
        selector: z.string().optional()
      })
    )
  }),
  components: z.array(
    z.object({
      name: z.string(),
      selector: z.string(),
      purpose: z.string(),
      states: z.array(z.string()),
      tokensUsed: z.array(z.string())
    })
  ),
  interactions: z.array(
    z.object({
      trigger: z.string(),
      target: z.string(),
      behavior: z.string(),
      durationMs: z.number().nonnegative().optional(),
      easing: z.string().optional()
    })
  ),
  accessibility: z.object({
    score: numericScore,
    contrastIssues: z.array(z.string()),
    focusIssues: z.array(z.string()),
    semanticIssues: z.array(z.string())
  }),
  heuristics: z.object({
    visualHierarchy: numericScore,
    consistency: numericScore,
    clarity: numericScore,
    feedback: numericScore,
    score: numericScore
  }),
  evidence: z.array(evidenceItemSchema),
  confidence: z.object({
    global: numericScore,
    bySection: z.record(numericScore)
  }),
  conflicts: z.array(conflictItemSchema)
});

export type UiUxSpecSchema = z.infer<typeof uiUxSpecSchema>;

export const peerReviewSchema = z.object({
  objections: z.array(
    z.object({
      path: z.string().min(1),
      reason: z.string().min(1),
      severity: z.enum(["low", "medium", "high"])
    })
  ),
  acceptedPaths: z.array(z.string())
});
