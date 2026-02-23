import { defineContentScript } from "wxt/utils/define-content-script";
import { extractPageContext } from "@/core/extract/pageExtractor";
import type { CapturePlan, ExtensionMessage, MessageResponse } from "@/core/messages/protocol";

function getCapturePlan(): CapturePlan {
  const doc = document.documentElement;
  const body = document.body;

  const totalHeight = Math.max(
    doc?.scrollHeight ?? 0,
    doc?.offsetHeight ?? 0,
    body?.scrollHeight ?? 0,
    body?.offsetHeight ?? 0
  );
  const totalWidth = Math.max(
    doc?.scrollWidth ?? 0,
    doc?.offsetWidth ?? 0,
    body?.scrollWidth ?? 0,
    body?.offsetWidth ?? 0
  );

  const viewportHeight = window.innerHeight;
  const viewportWidth = window.innerWidth;
  const maxScrollY = Math.max(0, totalHeight - viewportHeight);

  return {
    totalWidth,
    totalHeight,
    viewportWidth,
    viewportHeight,
    devicePixelRatio: window.devicePixelRatio || 1,
    initialScrollY: window.scrollY || doc.scrollTop || 0,
    maxScrollY
  };
}

async function scrollToY(targetY: number): Promise<number> {
  window.scrollTo({ top: targetY, left: 0, behavior: "auto" });
  await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
  await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
  return window.scrollY || document.documentElement.scrollTop || 0;
}

export default defineContentScript({
  matches: ["<all_urls>"],
  runAt: "document_idle",
  main() {
    chrome.runtime.onMessage.addListener((message: ExtensionMessage, _sender, sendResponse) => {
      switch (message.type) {
        case "uiux/extract-page": {
          try {
            const context = extractPageContext({ includeMotion: message.payload.includeMotion });
            const response: MessageResponse = { ok: true, data: context };
            sendResponse(response);
          } catch (error) {
            const response: MessageResponse = {
              ok: false,
              error: error instanceof Error ? error.message : "页面上下文提取失败"
            };
            sendResponse(response);
          }
          return;
        }
        case "uiux/get-capture-plan": {
          try {
            const response: MessageResponse = { ok: true, data: getCapturePlan() };
            sendResponse(response);
          } catch (error) {
            const response: MessageResponse = {
              ok: false,
              error: error instanceof Error ? error.message : "获取截图计划失败"
            };
            sendResponse(response);
          }
          return;
        }
        case "uiux/set-scroll": {
          void scrollToY(message.payload.y)
            .then((scrollY) => {
              const response: MessageResponse = { ok: true, data: { scrollY } };
              sendResponse(response);
            })
            .catch((error) => {
              const response: MessageResponse = {
                ok: false,
                error: error instanceof Error ? error.message : "设置滚动位置失败"
              };
              sendResponse(response);
            });
          return true;
        }
        default:
          return;
      }
    });

    chrome.runtime.sendMessage({ type: "uiux/ping" } as ExtensionMessage).catch(() => {
      // noop: used to warm up the service worker in cold starts
    });
  }
});
