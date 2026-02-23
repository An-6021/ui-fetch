import { defineConfig } from "wxt";

export default defineConfig({
  srcDir: "src",
  manifest: {
    name: "UI/UX 规范提取器",
    description: "使用双模型协作分析网页并提取 UI/UX 设计规范。",
    permissions: ["activeTab", "scripting", "storage", "tabs", "sidePanel", "alarms"],
    host_permissions: ["<all_urls>"],
    action: {
      default_title: "UI/UX 规范提取器",
      default_popup: "popup.html"
    },
    side_panel: {
      default_path: "sidepanel.html"
    }
  }
});
