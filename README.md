# UI/UX Spec Extractor (Chrome Extension MVP)

基于 Chrome MV3 + WXT 的页面 UI/UX 规范提取扩展。

## MVP 能力

- 单页面分析（营销/官网）
- 输入证据：DOM + CSS 样式快照 + 动效元数据 + 截图（支持全页滚动拼接，超长页面时自动降级为可视区截图）
- 双模型流程：并行分析 -> 互审 -> 本地仲裁 -> 仲裁模型最终整合轮（失败直接报错并保留调试信息）
- 自定义 OpenAI 兼容提供商：先配置提供商（`baseUrl / apiKey / timeout / reasoning / models`），再绑定 `模型 A / 模型 B / 仲裁模型`
- 支持拉取提供商模型列表，并可手动增删模型
- 模型配置支持多配置管理（增删改查 + 激活切换）
- 支持在分析前预览“即将发送给模型”的 Prompt Messages 与输入摘要
- 支持在分析后预览模型 A/B 原始返回（Markdown/JSON）、规范化结果与回退原因（若有）
- 模型分析与互审当前为 Markdown-only 输出；结构化 `spec` 由本地规则从证据生成
- 导出报告默认为「给 Coding Agent 的实施规范」格式（任务、约束、验收导向）
- 输出：结构化 `JSON` + 可读 `Markdown` 报告
- Post-MVP 预留：多 tab 批量分析接口与 UI 插槽（默认关闭）

## 快速开始

```bash
npm install
npm run dev
```

WXT dev 启动后：

1. 打开 `chrome://extensions`
2. 开启开发者模式
3. 加载目录：`.output/chrome-mv3`

## 使用方式

1. 点击扩展图标，打开 popup，先配置提供商与模型列表，再绑定 A/B/仲裁三个模型
2. 打开目标页面
3. 打开 side panel，点击 `分析当前页面`
4. 分析完成后可导出：
   - `uiux-spec.json`
   - `uiux-spec-report.md`

## 关键路径

- 后台编排：`/Users/dalaoshuzhanbuzhu/Desktop/Chrome/ui-fetch/src/entrypoints/background.ts`
- 内容抽取：`/Users/dalaoshuzhanbuzhu/Desktop/Chrome/ui-fetch/src/entrypoints/content.ts`
- 单页分析流程：`/Users/dalaoshuzhanbuzhu/Desktop/Chrome/ui-fetch/src/core/orchestrator/singlePageAnalyzer.ts`
- 仲裁：`/Users/dalaoshuzhanbuzhu/Desktop/Chrome/ui-fetch/src/core/orchestrator/arbitration.ts`
- OpenAI 兼容适配：`/Users/dalaoshuzhanbuzhu/Desktop/Chrome/ui-fetch/src/core/llm/openaiCompatAdapter.ts`
- Schema：`/Users/dalaoshuzhanbuzhu/Desktop/Chrome/ui-fetch/src/core/schema/uiuxSpec.schema.ts`
- Batch 预留：`/Users/dalaoshuzhanbuzhu/Desktop/Chrome/ui-fetch/src/core/orchestrator/batchQueue.ts`

## 测试

```bash
npm run typecheck
npm test
npm run build
```
