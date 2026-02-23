import { describe, expect, it } from "vitest";
import { getReportContract } from "@/core/report/contract";

describe("getReportContract", () => {
  it("returns localized required section titles", () => {
    const zh = getReportContract("zh-CN");
    const en = getReportContract("en-US");

    expect(zh.requiredSections).toHaveLength(9);
    expect(en.requiredSections).toHaveLength(9);
    expect(zh.requiredSections[0]).toBe("视觉原则与设计目标");
    expect(en.requiredSections[0]).toBe("Visual Principles and Design Goals");
  });
});
