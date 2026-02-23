import { describe, expect, it } from "vitest";
import { arbitrateFinalSpec } from "@/core/orchestrator/arbitration";
import { createBaseSpec } from "./fixtures";

describe("arbitrateFinalSpec", () => {
  it("selects modelB section when score delta is significant", () => {
    const modelA = {
      spec: createBaseSpec({
        evidence: [{ id: "a", type: "dom", confidence: 0.2 }],
        designTokens: {
          colors: ["#111111"],
          spacing: [],
          radius: [],
          shadows: []
        }
      }),
      notes: []
    };

    const modelB = {
      spec: createBaseSpec({
        evidence: Array.from({ length: 16 }).map((_, index) => ({
          id: `b-${index}`,
          type: "dom" as const,
          confidence: 0.9
        })),
        designTokens: {
          colors: ["#123456", "#abcdef"],
          spacing: [],
          radius: [],
          shadows: []
        }
      }),
      notes: []
    };

    const result = arbitrateFinalSpec({
      modelA,
      modelB,
      reviewFromA: {
        objections: [],
        acceptedPaths: ["designTokens", "layout"]
      },
      reviewFromB: {
        objections: [{ path: "designTokens", reason: "weak evidence", severity: "high" }],
        acceptedPaths: []
      }
    });

    expect(result.finalSpec.designTokens.colors).toEqual(["#123456", "#abcdef"]);
    expect(result.conflicts.find((item) => item.path === "designTokens")?.winner).toBe("modelB");
  });

  it("marks unresolved when score delta is below threshold", () => {
    const baseA = createBaseSpec();
    const baseB = createBaseSpec({
      layout: {
        grid: "auto",
        sections: [{ name: "hero", description: "Alternative" }]
      }
    });

    const result = arbitrateFinalSpec({
      modelA: { spec: baseA, notes: [] },
      modelB: { spec: baseB, notes: [] },
      reviewFromA: { objections: [], acceptedPaths: ["layout"] },
      reviewFromB: { objections: [], acceptedPaths: ["layout"] }
    });

    expect(result.conflicts.some((item) => item.path === "layout" && item.winner === "unresolved")).toBe(true);
  });

  it("penalizes scope-drifted model during arbitration", () => {
    const modelA = {
      spec: createBaseSpec({
        designTokens: {
          colors: ["#111111", "#ffffff"],
          spacing: [],
          radius: [],
          shadows: []
        }
      }),
      notes: []
    };

    const modelB = {
      spec: createBaseSpec({
        designTokens: {
          colors: ["#22aa88", "#e6fff5"],
          spacing: [],
          radius: [],
          shadows: []
        }
      }),
      notes: []
    };

    const result = arbitrateFinalSpec({
      modelA,
      modelB,
      reviewFromA: {
        objections: [
          {
            path: "__scope__::Color System (Roles and Hierarchy)",
            reason: "narrates page modules",
            severity: "high"
          }
        ],
        acceptedPaths: ["designTokens"]
      },
      reviewFromB: {
        objections: [],
        acceptedPaths: ["designTokens"]
      }
    });

    expect(result.finalSpec.designTokens.colors).toEqual(["#111111", "#ffffff"]);
    expect(result.conflicts.find((item) => item.path === "designTokens")?.winner).toBe("modelA");
  });
});
