import { describe, expect, it } from "vitest";
import {
  listRolesWithMissingApiKey,
  resolveAllModelBindings,
  resolveModelBinding
} from "@/core/orchestrator/modelBindingResolver";
import type { ProviderConfig } from "@/core/schema/types";

function createConfig(partial: Partial<ProviderConfig> = {}): ProviderConfig {
  const base: ProviderConfig = {
    id: "test",
    providers: [
      {
        id: "p1",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-a",
        models: ["gpt-4.1-mini", "gpt-4.1"],
        timeoutMs: 300000,
        reasoningEffort: "medium"
      },
      {
        id: "p2",
        baseUrl: "https://example.com/v1",
        apiKey: "sk-b",
        models: ["model-x"],
        timeoutMs: 300000,
        reasoningEffort: "low"
      }
    ],
    modelBindings: {
      modelA: { providerId: "p1", model: "gpt-4.1-mini" },
      modelB: { providerId: "p2", model: "model-x" },
      judge: { providerId: "p1", model: "gpt-4.1" }
    }
  };

  return {
    ...base,
    ...partial,
    providers: partial.providers ?? base.providers,
    modelBindings: partial.modelBindings ?? base.modelBindings
  };
}

describe("modelBindingResolver", () => {
  it("resolves three role bindings into endpoint configs", () => {
    const resolved = resolveAllModelBindings(createConfig());

    expect(resolved.modelA.endpoint.baseUrl).toBe("https://api.openai.com/v1");
    expect(resolved.modelA.endpoint.model).toBe("gpt-4.1-mini");
    expect(resolved.modelB.endpoint.baseUrl).toBe("https://example.com/v1");
    expect(resolved.judge.endpoint.reasoningEffort).toBe("medium");
  });

  it("throws when a role points to a missing provider", () => {
    const config = createConfig({
      modelBindings: {
        modelA: { providerId: "missing", model: "gpt-4.1-mini" },
        modelB: { providerId: "p2", model: "model-x" },
        judge: { providerId: "p1", model: "gpt-4.1" }
      }
    });

    expect(() => resolveModelBinding(config, "modelA")).toThrow(/提供商不存在/);
  });

  it("reports roles missing api key", () => {
    const config = createConfig({
      providers: [
        {
          id: "p1",
          baseUrl: "https://api.openai.com/v1",
          apiKey: "",
          models: ["gpt-4.1-mini", "gpt-4.1"],
          timeoutMs: 300000,
          reasoningEffort: "medium"
        },
        {
          id: "p2",
          baseUrl: "https://example.com/v1",
          apiKey: "sk-b",
          models: ["model-x"],
          timeoutMs: 300000,
          reasoningEffort: "low"
        }
      ]
    });

    expect(listRolesWithMissingApiKey(config)).toEqual(["modelA", "judge"]);
  });
});
