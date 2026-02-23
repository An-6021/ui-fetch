import type { UiUxSpecV1 } from "@/core/schema/types";

export function createBaseSpec(overrides: Partial<UiUxSpecV1> = {}): UiUxSpecV1 {
  return {
    pageMeta: {
      url: "https://example.com",
      title: "Example",
      viewport: { width: 1440, height: 900 },
      capturedAt: "2026-02-14T00:00:00.000Z"
    },
    designTokens: {
      colors: ["#111111", "#ffffff"],
      spacing: ["8px", "16px"],
      radius: ["8px"],
      shadows: ["0 2px 10px rgba(0,0,0,0.1)"]
    },
    layout: {
      grid: "12-column",
      sections: [{ name: "hero", description: "Top hero section", selector: "header.hero" }]
    },
    components: [
      {
        name: "PrimaryButton",
        selector: ".btn-primary",
        purpose: "Main call to action",
        states: ["default", "hover"],
        tokensUsed: ["#111111", "16px"]
      }
    ],
    interactions: [
      {
        trigger: "hover",
        target: ".btn-primary",
        behavior: "color darken",
        durationMs: 120,
        easing: "ease-out"
      }
    ],
    accessibility: {
      score: 0.82,
      contrastIssues: [],
      focusIssues: [],
      semanticIssues: []
    },
    heuristics: {
      visualHierarchy: 0.8,
      consistency: 0.78,
      clarity: 0.81,
      feedback: 0.76,
      score: 0.79
    },
    evidence: [
      {
        id: "e-1",
        type: "dom",
        nodeRef: ".btn-primary",
        snippet: "Sign up",
        confidence: 0.9
      }
    ],
    confidence: {
      global: 0.8,
      bySection: {
        designTokens: 0.8,
        layout: 0.8,
        components: 0.8,
        interactions: 0.8,
        accessibility: 0.8,
        heuristics: 0.8,
        evidence: 0.8,
        confidence: 0.8
      }
    },
    conflicts: [],
    ...overrides
  };
}
