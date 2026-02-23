import { describe, expect, it } from "vitest";
import { uiUxSpecSchema } from "@/core/schema/uiuxSpec.schema";
import { createBaseSpec } from "./fixtures";

describe("uiUxSpecSchema", () => {
  it("accepts valid spec", () => {
    const spec = createBaseSpec();
    const result = uiUxSpecSchema.safeParse(spec);
    expect(result.success).toBe(true);
  });

  it("rejects invalid confidence score", () => {
    const spec = createBaseSpec({
      confidence: {
        global: 1.4,
        bySection: {}
      }
    });
    const result = uiUxSpecSchema.safeParse(spec);
    expect(result.success).toBe(false);
  });
});
