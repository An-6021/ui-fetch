import { defineBackground } from "wxt/utils/define-background";
import type { CapturePlan, ExtensionMessage, MessageResponse } from "@/core/messages/protocol";
import { listRolesWithMissingApiKey, resolveAllModelBindings } from "@/core/orchestrator/modelBindingResolver";
import { runSinglePageAnalysis } from "@/core/orchestrator/singlePageAnalyzer";
import {
  deleteProviderConfig,
  deleteBindingConfig,
  getActiveProviderConfig,
  loadBindingConfigCollection,
  loadProviderConfig,
  loadProviderConfigCollection,
  loadProvidersStore,
  saveProviderConfig,
  saveProvidersStore,
  setActiveBindingConfig,
  setActiveProviderConfig,
  upsertBindingConfig,
  upsertProviderConfig
} from "@/core/storage/settings";
import type {
  AnalysisFlowLiveStep,
  AnalysisQueueState,
  AnalysisQueueTask,
  AnalysisRequest,
  ExtractedPageContext,
  FinalAnalysisOutput
} from "@/core/schema/types";

const SEGMENT_DELAY_MS = 140;
const MAX_CAPTURE_SEGMENTS = 45;
const MAX_OUTPUT_HEIGHT_PX = 32_000;
const CAPTURE_VISIBLE_MIN_INTERVAL_MS = 600;

type CapturedSegment = {
  scrollY: number;
  dataUrl: string;
};

type ScreenshotCaptureResult = {
  dataUrl?: string;
  detail: string;
};

const SUPPORTED_PROTOCOLS = new Set(["http:", "https:", "file:"]);
const ANALYSIS_QUEUE_STORAGE_KEY = "uiux_analysis_queue_v1";
const ANALYSIS_QUEUE_ALARM = "uiux-analysis-queue-runner";
let captureSequence: Promise<void> = Promise.resolve();
let lastCaptureVisibleAtMs = 0;
let queueLoaded = false;
let queueTasks: AnalysisQueueTask[] = [];
let queueActiveRunId = "";
let queueRunning = false;
let queueActiveFlow: AnalysisFlowLiveStep[] = [];
let queueRunnerPromise: Promise<void> | null = null;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return "未知错误";
}

function isAnalysisRequest(value: unknown): value is AnalysisRequest {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<AnalysisRequest>;
  return (
    typeof candidate.url === "string" &&
    (candidate.locale === "zh-CN" || candidate.locale === "en-US") &&
    typeof candidate.includeMotion === "boolean" &&
    typeof candidate.fullPageScreenshot === "boolean"
  );
}

function isAnalysisQueueTask(value: unknown): value is AnalysisQueueTask {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<AnalysisQueueTask>;
  const status = candidate.status;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.tabId === "number" &&
    (status === "queued" || status === "running" || status === "success" || status === "failed") &&
    typeof candidate.createdAtMs === "number" &&
    isAnalysisRequest(candidate.request)
  );
}

function isCapturePlan(value: unknown): value is CapturePlan {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<CapturePlan>;
  return (
    typeof candidate.totalWidth === "number" &&
    typeof candidate.totalHeight === "number" &&
    typeof candidate.viewportWidth === "number" &&
    typeof candidate.viewportHeight === "number" &&
    typeof candidate.devicePixelRatio === "number" &&
    typeof candidate.initialScrollY === "number" &&
    typeof candidate.maxScrollY === "number"
  );
}

function isScrollData(value: unknown): value is { scrollY: number } {
  return !!value && typeof value === "object" && "scrollY" in value && typeof value.scrollY === "number";
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";

  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...chunk);
  }

  return btoa(binary);
}

function parseProviderModelIds(payload: unknown): string[] {
  if (!payload || typeof payload !== "object") {
    return [];
  }

  const rawData = (payload as { data?: unknown }).data;
  if (!Array.isArray(rawData)) {
    return [];
  }

  const seen = new Set<string>();
  const models: string[] = [];

  for (const item of rawData) {
    if (!item || typeof item !== "object") continue;
    const id = (item as { id?: unknown; name?: unknown }).id ?? (item as { name?: unknown }).name;
    if (typeof id !== "string") continue;
    const value = id.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    models.push(value);
  }

  return models;
}

async function fetchProviderModels(baseUrl: string, apiKey: string): Promise<string[]> {
  const normalizedBaseUrl = baseUrl.trim().replace(/\/$/, "");
  if (!normalizedBaseUrl) {
    throw new Error("服务地址不能为空");
  }
  if (!apiKey.trim()) {
    throw new Error("API 密钥不能为空");
  }

  const endpoint = `${normalizedBaseUrl}/models`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);

  try {
    const response = await fetch(endpoint, {
      method: "GET",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey.trim()}`
      },
      signal: controller.signal
    });

    if (!response.ok) {
      throw new Error(`拉取模型失败：HTTP ${response.status}`);
    }

    const payload = (await response.json()) as unknown;
    const models = parseProviderModelIds(payload).sort((a, b) => a.localeCompare(b));
    if (models.length === 0) {
      throw new Error("提供商返回了空模型列表");
    }
    return models;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error("拉取模型超时（15s）");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function dataUrlToImageBitmap(dataUrl: string): Promise<ImageBitmap> {
  const blob = await (await fetch(dataUrl)).blob();
  return createImageBitmap(blob);
}

async function sendTabMessage(tabId: number, message: ExtensionMessage): Promise<MessageResponse> {
  return (await chrome.tabs.sendMessage(tabId, message)) as MessageResponse;
}

function isNoReceiverError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /Receiving end does not exist|Could not establish connection/i.test(error.message);
}

function isChannelClosedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    /message channel closed before a response was received/i.test(error.message) ||
    /A listener indicated an asynchronous response by returning true/i.test(error.message)
  );
}

async function sendTabMessageWithRecovery(
  tabId: number,
  message: ExtensionMessage
): Promise<MessageResponse> {
  try {
    return await sendTabMessage(tabId, message);
  } catch (error) {
    if (!isNoReceiverError(error) && !isChannelClosedError(error)) {
      throw error;
    }
  }

  await ensureContentScript(tabId);
  return sendTabMessage(tabId, message);
}

function assertTabUrlSupported(url: string | undefined): void {
  if (!url) {
    throw new Error("无法识别当前页面地址，请切换到普通网页后重试。");
  }

  let protocol = "";
  try {
    protocol = new URL(url).protocol;
  } catch {
    throw new Error("当前页面地址格式异常，请切换到普通网页后重试。");
  }

  if (!SUPPORTED_PROTOCOLS.has(protocol)) {
    throw new Error(`当前页面协议 ${protocol} 不支持分析，请切换到 http/https 网页后重试。`);
  }
}

async function ensureContentScript(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content-scripts/content.js"]
  });
  await wait(60);
}

async function getActiveTab(): Promise<chrome.tabs.Tab> {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const tab = tabs[0];
  if (!tab || tab.id === undefined) throw new Error("未找到当前活动标签页");
  return tab;
}

function buildQueueState(): AnalysisQueueState {
  return {
    tasks: queueTasks,
    activeRunId: queueActiveRunId,
    running: queueRunning,
    activeFlow: queueActiveFlow,
    updatedAt: new Date().toISOString()
  };
}

async function persistQueueState(): Promise<void> {
  await chrome.storage.local.set({
    [ANALYSIS_QUEUE_STORAGE_KEY]: {
      tasks: queueTasks,
      activeRunId: queueActiveRunId,
      activeFlow: queueActiveFlow
    }
  });
}

async function loadQueueState(): Promise<void> {
  if (queueLoaded) return;
  queueLoaded = true;

  const stored = (await chrome.storage.local.get(ANALYSIS_QUEUE_STORAGE_KEY))[ANALYSIS_QUEUE_STORAGE_KEY] as
    | { tasks?: unknown; activeRunId?: unknown; activeFlow?: unknown }
    | undefined;

  if (!stored || !Array.isArray(stored.tasks)) {
    queueTasks = [];
    queueActiveRunId = "";
    queueActiveFlow = [];
    return;
  }

  queueTasks = stored.tasks
    .filter((item) => isAnalysisQueueTask(item))
    .map((task) => ({
      ...task,
      status: task.status === "running" ? "queued" : task.status
    }));
  queueActiveRunId = "";
  queueActiveFlow = Array.isArray(stored.activeFlow) ? (stored.activeFlow as AnalysisFlowLiveStep[]) : [];
}

function notifyQueueUpdated(): void {
  const message: ExtensionMessage = {
    type: "uiux/analysis-queue-updated",
    payload: buildQueueState()
  };
  void chrome.runtime.sendMessage(message).catch(() => {
    // noop: sidepanel may be closed
  });
}

async function commitQueueState(): Promise<void> {
  await persistQueueState();
  notifyQueueUpdated();
}

function scheduleQueueRunner(delayMs = 120): void {
  chrome.alarms.create(ANALYSIS_QUEUE_ALARM, {
    when: Date.now() + Math.max(50, delayMs)
  });
}

async function requestPageContext(tabId: number, includeMotion: boolean): Promise<ExtractedPageContext> {
  let response: MessageResponse;
  try {
    response = await sendTabMessageWithRecovery(tabId, {
      type: "uiux/extract-page",
      payload: { includeMotion }
    } as ExtensionMessage);
  } catch (error) {
    try {
      response = await sendTabMessageWithRecovery(tabId, {
        type: "uiux/extract-page",
        payload: { includeMotion }
      } as ExtensionMessage);
    } catch {
      throw new Error("无法连接到页面分析脚本，请刷新页面后重试。");
    }
  }

  if (!response?.ok) {
    throw new Error(response?.error ?? "页面内容提取失败");
  }

  return response.data as ExtractedPageContext;
}

async function captureVisible(windowId: number | undefined): Promise<string> {
  const task = async () => {
    const now = Date.now();
    const elapsed = now - lastCaptureVisibleAtMs;
    if (lastCaptureVisibleAtMs > 0 && elapsed < CAPTURE_VISIBLE_MIN_INTERVAL_MS) {
      await wait(CAPTURE_VISIBLE_MIN_INTERVAL_MS - elapsed);
    }

    const dataUrl =
      typeof windowId === "number"
        ? await chrome.tabs.captureVisibleTab(windowId, { format: "png" })
        : await chrome.tabs.captureVisibleTab({ format: "png" });
    lastCaptureVisibleAtMs = Date.now();
    return dataUrl;
  };

  const run = captureSequence.then(task, task);
  captureSequence = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function stitchCaptureSegments(plan: CapturePlan, segments: CapturedSegment[]): Promise<string> {
  if (typeof OffscreenCanvas === "undefined") {
    return segments[0].dataUrl;
  }

  const firstBitmap = await dataUrlToImageBitmap(segments[0].dataUrl);
  try {
    const capturedDpr = firstBitmap.width / Math.max(1, plan.viewportWidth);
    const effectiveDpr = Number.isFinite(capturedDpr) && capturedDpr > 0 ? capturedDpr : Math.max(1, plan.devicePixelRatio);

    const rawOutputHeight = Math.max(1, Math.round(plan.totalHeight * effectiveDpr));
    const scale = rawOutputHeight > MAX_OUTPUT_HEIGHT_PX ? MAX_OUTPUT_HEIGHT_PX / rawOutputHeight : 1;

    const outputWidth = Math.max(1, Math.round(firstBitmap.width * scale));
    const outputHeight = Math.max(1, Math.round(rawOutputHeight * scale));

    const canvas = new OffscreenCanvas(outputWidth, outputHeight);
    const context = canvas.getContext("2d");

    if (!context) {
      return segments[0].dataUrl;
    }

    context.clearRect(0, 0, outputWidth, outputHeight);

    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index];
      const bitmap = index === 0 ? firstBitmap : await dataUrlToImageBitmap(segment.dataUrl);

      try {
        const drawY = Math.max(0, Math.round(segment.scrollY * effectiveDpr * scale));
        if (drawY >= outputHeight) continue;

        const scaledHeight = Math.max(1, Math.round(bitmap.height * scale));
        const availableHeight = outputHeight - drawY;
        const destHeight = Math.min(scaledHeight, availableHeight);
        const sourceHeight = Math.max(1, Math.round((destHeight / scaledHeight) * bitmap.height));

        context.drawImage(bitmap, 0, 0, bitmap.width, sourceHeight, 0, drawY, outputWidth, destHeight);
      } finally {
        if (index !== 0) bitmap.close();
      }
    }

    const blob = await canvas.convertToBlob({ type: "image/png" });
    const base64 = arrayBufferToBase64(await blob.arrayBuffer());
    return `data:image/png;base64,${base64}`;
  } finally {
    firstBitmap.close();
  }
}

async function captureFullPage(tab: chrome.tabs.Tab): Promise<string> {
  if (tab.id === undefined) {
    throw new Error("截图失败：缺少标签页 ID");
  }

  const planResponse = await sendTabMessageWithRecovery(tab.id, { type: "uiux/get-capture-plan" });
  if (!planResponse.ok) {
    throw new Error(planResponse.error ?? "获取截图计划失败");
  }

  if (!isCapturePlan(planResponse.data)) {
    throw new Error("截图计划数据格式错误");
  }

  const plan = planResponse.data;

  if (plan.totalHeight <= plan.viewportHeight + 2) {
    return captureVisible(tab.windowId);
  }

  const estimatedSegments = Math.ceil(plan.maxScrollY / Math.max(1, plan.viewportHeight)) + 1;
  if (estimatedSegments > MAX_CAPTURE_SEGMENTS) {
    console.warn(
      `页面过长，超出 MVP 全页拼接上限（${estimatedSegments} > ${MAX_CAPTURE_SEGMENTS}），自动降级为可视区截图。`
    );
    return captureVisible(tab.windowId);
  }

  const targets: number[] = [];
  for (let y = 0; y <= plan.maxScrollY; y += Math.max(1, plan.viewportHeight)) {
    targets.push(y);
  }
  if (targets[targets.length - 1] !== plan.maxScrollY) {
    targets.push(plan.maxScrollY);
  }

  const segments: CapturedSegment[] = [];
  const seenScroll = new Set<number>();

  try {
    for (const targetY of targets) {
      const scrollResponse = await sendTabMessageWithRecovery(tab.id, {
        type: "uiux/set-scroll",
        payload: { y: targetY }
      });

      if (!scrollResponse.ok) {
        throw new Error(scrollResponse.error ?? "设置页面滚动位置失败");
      }
      if (!isScrollData(scrollResponse.data)) {
        throw new Error("滚动响应数据格式错误");
      }

      const actualY = Math.max(0, Math.round(scrollResponse.data.scrollY));
      if (seenScroll.has(actualY)) continue;
      seenScroll.add(actualY);

      await wait(SEGMENT_DELAY_MS);
      const dataUrl = await captureVisible(tab.windowId);
      segments.push({ scrollY: actualY, dataUrl });
    }
  } finally {
    void sendTabMessageWithRecovery(tab.id, {
      type: "uiux/set-scroll",
      payload: { y: plan.initialScrollY }
    }).catch(() => {
      // noop
    });
  }

  if (segments.length === 0) {
    throw new Error("未采集到截图分片");
  }

  if (segments.length === 1) {
    return segments[0].dataUrl;
  }

  segments.sort((a, b) => a.scrollY - b.scrollY);

  try {
    return await stitchCaptureSegments(plan, segments);
  } catch (error) {
    console.warn("全页拼接失败，已回退为首个截图分片。", error);
    return segments[0].dataUrl;
  }
}

async function captureScreenshot(
  tab: chrome.tabs.Tab,
  fullPageScreenshot: boolean
): Promise<ScreenshotCaptureResult> {
  if (!fullPageScreenshot) {
    try {
      return { dataUrl: await captureVisible(tab.windowId), detail: "可视区截图" };
    } catch (error) {
      return { detail: `可视区截图失败：${describeError(error)}` };
    }
  }

  try {
    return { dataUrl: await captureFullPage(tab), detail: "全页截图" };
  } catch (fullPageError) {
    console.warn("全页截图失败，正在回退为可视区截图。", fullPageError);
    try {
      const visible = await captureVisible(tab.windowId);
      return {
        dataUrl: visible,
        detail: `已降级为可视区截图（全页失败：${describeError(fullPageError)}）`
      };
    } catch (visibleError) {
      return {
        detail: `全页截图失败：${describeError(fullPageError)}；可视区截图失败：${describeError(visibleError)}`
      };
    }
  }
}

function sendAnalysisProgress(runId: string, flow: AnalysisFlowLiveStep[]): void {
  if (queueActiveRunId === runId) {
    queueActiveFlow = flow;
    void persistQueueState();
    notifyQueueUpdated();
  }

  const message: ExtensionMessage = {
    type: "uiux/analysis-progress",
    payload: {
      runId,
      flow
    }
  };
  void chrome.runtime.sendMessage(message).catch(() => {
    // no-op: sidepanel may be closed
  });
}

async function runSingleAnalysisOnTab(params: {
  tab: chrome.tabs.Tab;
  request: AnalysisRequest;
  runId: string;
}): Promise<FinalAnalysisOutput> {
  const config = await getActiveProviderConfig();
  resolveAllModelBindings(config);
  const missingApiKeyRoles = listRolesWithMissingApiKey(config);
  if (missingApiKeyRoles.length > 0) {
    const roleText = missingApiKeyRoles
      .map((role) => (role === "modelA" ? "模型 A" : role === "modelB" ? "模型 B" : "仲裁模型"))
      .join(" / ");
    throw new Error(`${roleText} 的 API Key 不能为空，请先在模型配置中保存。`);
  }

  assertTabUrlSupported(params.tab.url);
  const tabId = params.tab.id;
  if (tabId === undefined) {
    throw new Error("目标标签页不存在");
  }

  const extractStartMs = Date.now();
  const context = await requestPageContext(tabId, params.request.includeMotion);
  const extractDurationMs = Math.max(1, Date.now() - extractStartMs);
  const screenshotStartMs = Date.now();
  const screenshot = await captureScreenshot(params.tab, params.request.fullPageScreenshot);
  const screenshotDurationMs = Math.max(1, Date.now() - screenshotStartMs);

  return runSinglePageAnalysis({
    request: params.request,
    context,
    screenshotDataUrl: screenshot.dataUrl,
    screenshotCaptureDetail: screenshot.detail,
    inputStats: {
      rawDomNodes: context.domNodes.length,
      rawAnimations: context.animations.length,
      rawA11yHints: context.accessibilityHints.length,
      contextExtractDurationMs: extractDurationMs,
      screenshotDurationMs
    },
    config,
    onProgress: (flow) => {
      sendAnalysisProgress(params.runId, flow);
    }
  });
}

async function processQueuedTask(task: AnalysisQueueTask): Promise<void> {
  queueActiveRunId = task.id;
  queueRunning = true;
  queueActiveFlow = [];
  queueTasks = queueTasks.map((item) =>
    item.id === task.id
      ? {
          ...item,
          status: "running",
          startedAtMs: Date.now(),
          endedAtMs: undefined,
          error: undefined
        }
      : item
  );
  await commitQueueState();

  try {
    const tab = await chrome.tabs.get(task.tabId);
    const result = await runSingleAnalysisOnTab({
      tab,
      request: task.request,
      runId: task.id
    });

    queueTasks = queueTasks.map((item) =>
      item.id === task.id
        ? {
            ...item,
            status: "success",
            endedAtMs: Date.now(),
            result,
            error: undefined
          }
        : item
    );
    await commitQueueState();
  } catch (error) {
    queueTasks = queueTasks.map((item) =>
      item.id === task.id
        ? {
            ...item,
            status: "failed",
            endedAtMs: Date.now(),
            error: describeError(error)
          }
        : item
    );
    await commitQueueState();
  } finally {
    queueActiveRunId = "";
    queueRunning = false;
    queueActiveFlow = [];
    await commitQueueState();
  }
}

async function runQueueLoop(): Promise<void> {
  await loadQueueState();
  if (queueRunning) return;

  while (true) {
    const nextTask = queueTasks.find((item) => item.status === "queued");
    if (!nextTask) break;
    await processQueuedTask(nextTask);
  }
}

function triggerQueueRunner(): void {
  if (queueRunnerPromise) return;
  queueRunnerPromise = runQueueLoop().finally(() => {
    queueRunnerPromise = null;
  });
}

async function handleMessage(message: ExtensionMessage): Promise<MessageResponse> {
  switch (message.type) {
    case "uiux/ping": {
      return { ok: true, data: { pong: true } };
    }
    case "uiux/get-settings": {
      const settings = await loadProviderConfig();
      return { ok: true, data: settings };
    }
    case "uiux/list-provider-configs": {
      const collection = await loadProviderConfigCollection();
      return { ok: true, data: collection };
    }
    case "uiux/save-settings": {
      await saveProviderConfig(message.payload);
      return { ok: true };
    }
    case "uiux/upsert-provider-config": {
      const collection = await upsertProviderConfig(message.payload.config, {
        setActive: message.payload.setActive
      });
      return { ok: true, data: collection };
    }
    case "uiux/delete-provider-config": {
      const collection = await deleteProviderConfig(message.payload.id);
      return { ok: true, data: collection };
    }
    case "uiux/set-active-provider-config": {
      const collection = await setActiveProviderConfig(message.payload.id);
      return { ok: true, data: collection };
    }
    case "uiux/fetch-provider-models": {
      const models = await fetchProviderModels(message.payload.baseUrl, message.payload.apiKey);
      return { ok: true, data: { models } };
    }
    case "uiux/start-analysis": {
      const runId = message.payload.runId ?? crypto.randomUUID();
      const request = message.payload.request;
      const tab = await getActiveTab();
      const output = await runSingleAnalysisOnTab({
        tab,
        request,
        runId
      });
      return { ok: true, data: output };
    }
    case "uiux/enqueue-analysis-task": {
      await loadQueueState();
      const task: AnalysisQueueTask = {
        id: crypto.randomUUID(),
        tabId: message.payload.tabId,
        request: message.payload.request,
        status: "queued",
        createdAtMs: Date.now()
      };
      queueTasks = [...queueTasks, task];
      await commitQueueState();
      scheduleQueueRunner();
      triggerQueueRunner();
      return { ok: true, data: buildQueueState() };
    }
    case "uiux/list-analysis-tasks": {
      await loadQueueState();
      return { ok: true, data: buildQueueState() };
    }
    case "uiux/retry-analysis-task": {
      await loadQueueState();
      const source = queueTasks.find((task) => task.id === message.payload.taskId);
      if (!source) {
        return { ok: false, error: "未找到要重试的任务" };
      }

      const task: AnalysisQueueTask = {
        id: crypto.randomUUID(),
        tabId: source.tabId,
        request: source.request,
        status: "queued",
        createdAtMs: Date.now()
      };
      queueTasks = [...queueTasks, task];
      await commitQueueState();
      scheduleQueueRunner();
      triggerQueueRunner();
      return { ok: true, data: buildQueueState() };
    }
    case "uiux/clear-finished-analysis-tasks": {
      await loadQueueState();
      queueTasks = queueTasks.filter((task) => task.status === "queued" || task.status === "running");
      await commitQueueState();
      return { ok: true, data: buildQueueState() };
    }
    case "uiux/analysis-progress": {
      return { ok: true };
    }
    case "uiux/analysis-queue-updated": {
      return { ok: true };
    }
    case "uiux/list-providers": {
      const store = await loadProvidersStore();
      return { ok: true, data: store };
    }
    case "uiux/save-providers": {
      const store = await saveProvidersStore({ providers: message.payload.providers });
      return { ok: true, data: store };
    }
    case "uiux/list-binding-configs": {
      const collection = await loadBindingConfigCollection();
      return { ok: true, data: collection };
    }
    case "uiux/upsert-binding-config": {
      const collection = await upsertBindingConfig(message.payload.config, {
        setActive: message.payload.setActive
      });
      return { ok: true, data: collection };
    }
    case "uiux/delete-binding-config": {
      const collection = await deleteBindingConfig(message.payload.id);
      return { ok: true, data: collection };
    }
    case "uiux/set-active-binding-config": {
      const collection = await setActiveBindingConfig(message.payload.id);
      return { ok: true, data: collection };
    }
    default: {
      return { ok: false, error: "不支持的消息类型" };
    }
  }
}

export default defineBackground(() => {
  const enableSidePanelOnAction = () => {
    if (!chrome.sidePanel?.setPanelBehavior) return;
    chrome.sidePanel
      .setPanelBehavior({ openPanelOnActionClick: true })
      .catch((error) => console.error("设置侧边栏行为失败", error));
  };

  chrome.runtime.onInstalled.addListener(enableSidePanelOnAction);
  chrome.runtime.onStartup.addListener(enableSidePanelOnAction);
  chrome.runtime.onStartup.addListener(() => {
    scheduleQueueRunner(200);
  });

  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== ANALYSIS_QUEUE_ALARM) return;
    triggerQueueRunner();
  });

  void loadQueueState().then(() => {
    if (queueTasks.some((task) => task.status === "queued")) {
      scheduleQueueRunner(200);
      triggerQueueRunner();
    }
  });

  chrome.runtime.onMessage.addListener((message: ExtensionMessage, _sender, sendResponse) => {
    void handleMessage(message)
      .then((response) => sendResponse(response))
      .catch((error) => {
        const response: MessageResponse = {
          ok: false,
          error: error instanceof Error ? error.message : "发生未预期运行时错误"
        };
        sendResponse(response);
      });

    return true;
  });
});
