import { describe, expect, it } from "vitest";
import { coerceJsonFromModelContent } from "@/core/llm/json";

describe("coerceJsonFromModelContent", () => {
  it("parses fenced json", () => {
    const output = coerceJsonFromModelContent("```json\n{\"a\":1}\n```") as { a: number };
    expect(output.a).toBe(1);
  });

  it("parses text array payload", () => {
    const output = coerceJsonFromModelContent([
      { type: "text", text: "{\"ok\":true}" }
    ]) as { ok: boolean };

    expect(output.ok).toBe(true);
  });
});
