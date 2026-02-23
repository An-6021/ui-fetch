import type {
  AccessibilityHint,
  AnimationSnapshot,
  DomNodeSnapshot,
  ExtractedPageContext
} from "@/core/schema/types";

const STYLE_WHITELIST = [
  "color",
  "backgroundColor",
  "fontSize",
  "fontWeight",
  "lineHeight",
  "marginTop",
  "marginRight",
  "marginBottom",
  "marginLeft",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "borderRadius",
  "boxShadow",
  "display",
  "position",
  "gap"
] as const;

function normalizeText(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 160);
}

function buildSelector(element: Element): string {
  if (element.id) return `#${element.id}`;

  const cls = Array.from(element.classList).slice(0, 2).join(".");
  if (cls) return `${element.tagName.toLowerCase()}.${cls}`;

  const path: string[] = [];
  let current: Element | null = element;
  while (current && path.length < 4) {
    const tag = current.tagName.toLowerCase();
    const currentTag = current.tagName;
    const parent: Element | null = current.parentElement;
    if (!parent) {
      path.unshift(tag);
      break;
    }
    const siblings = Array.from(parent.children).filter((child) => child.tagName === currentTag);
    const index = siblings.indexOf(current) + 1;
    path.unshift(`${tag}:nth-of-type(${index})`);
    current = parent;
  }

  return path.join(" > ");
}

function parseRgb(color: string): [number, number, number] | null {
  const rgbMatch = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
  if (rgbMatch) {
    return [Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3])];
  }

  const hexMatch = color.match(/^#([a-fA-F\d]{6})$/);
  if (hexMatch) {
    const hex = hexMatch[1];
    return [
      Number.parseInt(hex.slice(0, 2), 16),
      Number.parseInt(hex.slice(2, 4), 16),
      Number.parseInt(hex.slice(4, 6), 16)
    ];
  }

  return null;
}

function parseTimeTokenToMs(token: string): number {
  const normalized = token.trim().toLowerCase();
  if (!normalized) return 0;
  if (normalized.endsWith("ms")) {
    const value = Number.parseFloat(normalized.slice(0, -2));
    return Number.isFinite(value) ? Math.max(0, value) : 0;
  }
  if (normalized.endsWith("s")) {
    const value = Number.parseFloat(normalized.slice(0, -1));
    return Number.isFinite(value) ? Math.max(0, value * 1000) : 0;
  }
  return 0;
}

function parseTimeListToMs(value: string): number[] {
  return value
    .split(",")
    .map((item) => parseTimeTokenToMs(item))
    .filter((item) => item > 0);
}

function parseList(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function atList<T>(items: T[], index: number, fallback: T): T {
  if (items.length === 0) return fallback;
  return items[index % items.length] ?? fallback;
}

function toFiniteNonNegativeNumber(value: unknown, fallback = 0): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return value < 0 ? 0 : value;
}

function animationDedupKey(item: AnimationSnapshot): string {
  return `${item.targetSelector}|${item.name}|${item.durationMs}|${item.delayMs}|${item.iterations}|${item.easing}`;
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const toLinear = (value: number): number => {
    const s = value / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const [lr, lg, lb] = [toLinear(r), toLinear(g), toLinear(b)];
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

function contrastRatio(fg: string, bg: string): number | null {
  const rgbFg = parseRgb(fg);
  const rgbBg = parseRgb(bg);
  if (!rgbFg || !rgbBg) return null;

  const l1 = relativeLuminance(rgbFg);
  const l2 = relativeLuminance(rgbBg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function collectDomNodes(limit: number): DomNodeSnapshot[] {
  if (!document.body) return [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
  const nodes: DomNodeSnapshot[] = [];

  while (walker.nextNode() && nodes.length < limit) {
    const el = walker.currentNode as HTMLElement;
    const rect = el.getBoundingClientRect();

    if (rect.width <= 0 || rect.height <= 0) continue;

    const styles = getComputedStyle(el);
    const snapshotStyles: Record<string, string> = {};
    for (const key of STYLE_WHITELIST) {
      snapshotStyles[key] = styles[key] ?? "";
    }

    nodes.push({
      selector: buildSelector(el),
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute("role"),
      text: normalizeText(el.textContent ?? ""),
      styles: snapshotStyles,
      rect: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height)
      }
    });
  }

  return nodes;
}

function collectRunningAnimations(limit: number): AnimationSnapshot[] {
  const animations = document.getAnimations();
  return animations.slice(0, limit).map((animation) => {
    const targetElement = (animation.effect as KeyframeEffect | null)?.target as Element | null;
    const timing = animation.effect?.getTiming();
    const animationName = animation instanceof CSSAnimation ? animation.animationName : "unknown";

    return {
      targetSelector: targetElement ? buildSelector(targetElement) : "unknown",
      name: animationName,
      durationMs: toFiniteNonNegativeNumber(timing?.duration, 0),
      delayMs: toFiniteNonNegativeNumber(timing?.delay, 0),
      iterations:
        timing?.iterations === Infinity ? "infinite" : Number.isFinite(timing?.iterations) ? Number(timing?.iterations) : 1,
      easing: String(timing?.easing ?? "linear")
    };
  });
}

function collectDeclaredAnimations(limit: number, existing: AnimationSnapshot[]): AnimationSnapshot[] {
  if (!document.body || limit <= 0) return [];

  const declared: AnimationSnapshot[] = [];
  const dedup = new Set(existing.map(animationDedupKey));
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
  let visited = 0;
  const VISIT_LIMIT = 2600;

  while (walker.nextNode() && declared.length < limit && visited < VISIT_LIMIT) {
    visited += 1;
    const el = walker.currentNode as HTMLElement;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;

    const selector = buildSelector(el);
    const style = getComputedStyle(el);

    const transitionDurations = parseTimeListToMs(style.transitionDuration);
    const transitionDelays = parseTimeListToMs(style.transitionDelay);
    const transitionProperties = parseList(style.transitionProperty);
    const transitionEasings = parseList(style.transitionTimingFunction);

    if (transitionDurations.length > 0 && style.transitionProperty !== "none") {
      const transitionsToTake = Math.min(transitionDurations.length, 2);
      for (let index = 0; index < transitionsToTake; index += 1) {
        const durationMs = Math.round(atList(transitionDurations, index, 0));
        if (durationMs <= 0) continue;
        const delayMs = Math.round(atList(transitionDelays, index, 0));
        const property = atList(transitionProperties, index, "all");
        const easing = atList(transitionEasings, index, "ease");
        const snapshot: AnimationSnapshot = {
          targetSelector: selector,
          name: `css-transition:${property}`,
          durationMs,
          delayMs: Math.max(0, delayMs),
          iterations: 1,
          easing
        };
        const key = animationDedupKey(snapshot);
        if (dedup.has(key)) continue;
        dedup.add(key);
        declared.push(snapshot);
        if (declared.length >= limit) break;
      }
    }

    if (declared.length >= limit) break;

    const animationNames = parseList(style.animationName).filter((name) => name !== "none");
    if (animationNames.length === 0) continue;

    const animationDurations = parseTimeListToMs(style.animationDuration);
    const animationDelays = parseTimeListToMs(style.animationDelay);
    const animationEasings = parseList(style.animationTimingFunction);
    const animationIterationsRaw = parseList(style.animationIterationCount);
    const animationsToTake = Math.min(animationNames.length, 2);

    for (let index = 0; index < animationsToTake; index += 1) {
      const durationMs = Math.round(atList(animationDurations, index, 0));
      if (durationMs <= 0) continue;
      const delayMs = Math.round(atList(animationDelays, index, 0));
      const iterationRaw = atList(animationIterationsRaw, index, "1");
      const parsedIteration = Number(iterationRaw);
      const iterations: number | "infinite" =
        iterationRaw.toLowerCase() === "infinite"
          ? "infinite"
          : Number.isFinite(parsedIteration) && parsedIteration > 0
            ? parsedIteration
            : 1;
      const snapshot: AnimationSnapshot = {
        targetSelector: selector,
        name: `css-animation:${animationNames[index]}`,
        durationMs,
        delayMs: Math.max(0, delayMs),
        iterations,
        easing: atList(animationEasings, index, "ease")
      };
      const key = animationDedupKey(snapshot);
      if (dedup.has(key)) continue;
      dedup.add(key);
      declared.push(snapshot);
      if (declared.length >= limit) break;
    }
  }

  return declared;
}

function collectAnimations(limit: number): AnimationSnapshot[] {
  const running = collectRunningAnimations(limit);
  if (running.length >= limit) return running.slice(0, limit);

  const declared = collectDeclaredAnimations(limit - running.length, running);
  return [...running, ...declared].slice(0, limit);
}

function collectAccessibilityHints(limit: number): AccessibilityHint[] {
  const hints: AccessibilityHint[] = [];

  const images = Array.from(document.querySelectorAll("img"));
  for (const img of images) {
    if (!img.alt || !img.alt.trim()) {
      hints.push({
        selector: buildSelector(img),
        issue: "semantic",
        detail: "Image is missing alt text",
        severity: "medium"
      });
    }
    if (hints.length >= limit) return hints;
  }

  const focusables = Array.from(
    document.querySelectorAll<HTMLElement>(
      "a, button, input, textarea, select, [tabindex], [role='button'], [role='link']"
    )
  );
  for (const node of focusables) {
    if (node.tabIndex < 0) {
      hints.push({
        selector: buildSelector(node),
        issue: "focus",
        detail: "Interactive element appears unfocusable (tabIndex < 0)",
        severity: "high"
      });
    }

    const style = getComputedStyle(node);
    const ratio = contrastRatio(style.color, style.backgroundColor);
    if (ratio !== null && ratio < 4.5) {
      hints.push({
        selector: buildSelector(node),
        issue: "contrast",
        detail: `Contrast ratio is low (${ratio.toFixed(2)}:1)`,
        severity: ratio < 3 ? "high" : "medium"
      });
    }

    if (hints.length >= limit) return hints;
  }

  return hints;
}

export function extractPageContext(options: {
  includeMotion: boolean;
  nodeLimit?: number;
  animationLimit?: number;
  a11yLimit?: number;
}): ExtractedPageContext {
  const nodeLimit = options.nodeLimit ?? 1200;
  const animationLimit = options.animationLimit ?? 200;
  const a11yLimit = options.a11yLimit ?? 200;

  return {
    url: location.href,
    title: document.title,
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight
    },
    capturedAt: new Date().toISOString(),
    domNodes: collectDomNodes(nodeLimit),
    animations: options.includeMotion ? collectAnimations(animationLimit) : [],
    accessibilityHints: collectAccessibilityHints(a11yLimit)
  };
}
