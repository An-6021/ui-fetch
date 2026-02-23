import type { AnalysisRequest } from "@/core/schema/types";

export type ReportLocale = AnalysisRequest["locale"];

type ReportContract = {
  requiredSections: readonly string[];
};

const REPORT_CONTRACTS: Record<ReportLocale, ReportContract> = {
  "zh-CN": {
    requiredSections: [
      "视觉原则与设计目标",
      "色彩规范（角色与层级）",
      "排版规范（字号、字重、行高）",
      "间距与布局节奏",
      "圆角、边框与阴影体系",
      "通用组件视觉规范",
      "状态与交互反馈规范",
      "可访问性硬性规范",
      "设计系统落地与治理"
    ]
  },
  "en-US": {
    requiredSections: [
      "Visual Principles and Design Goals",
      "Color System (Roles and Hierarchy)",
      "Typography (Size, Weight, Line Height)",
      "Spacing and Layout Rhythm",
      "Radius, Border, and Shadow System",
      "Shared Component Visual Rules",
      "States and Interaction Feedback",
      "Accessibility Hard Requirements",
      "Design System Adoption and Governance"
    ]
  }
};

export function getReportContract(locale: ReportLocale): ReportContract {
  return REPORT_CONTRACTS[locale];
}
