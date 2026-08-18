/**
 * Peach DOM Snapshot Service
 *
 * Captures a complete, frozen snapshot of an HTML page:
 *   - DOM tree with stable IDs
 *   - CSSOM with rule sources
 *   - Computed styles per element
 *   - Layout geometry (bounding boxes)
 *   - Accessibility tree
 *   - Asset manifest
 *
 * Browser is the only layout solver — we capture its output, not recalculate.
 */

import type { Rect } from '../vast/types';

// ── Snapshot Types ───────────────────────────────────────────

export type ViewportSize = 'desktop' | 'tablet' | 'mobile';

export interface ViewportConfig {
  name: ViewportSize;
  width: number;
  height: number;
}

export const DEFAULT_VIEWPORTS: Record<ViewportSize, ViewportConfig> = {
  desktop: { name: 'desktop', width: 1440, height: 900 },
  tablet:  { name: 'tablet',  width: 768,  height: 1024 },
  mobile:  { name: 'mobile',  width: 375,  height: 812 },
};

export interface DOMNodeSnapshot {
  vastId: string;
  tagName: string;
  nodeType: number; // 1=Element, 3=Text, 8=Comment
  attributes: Record<string, string>;
  textContent?: string;
  childVastIds: string[];
  parentVastId?: string;
  sourceLocation?: {
    htmlFile?: string;
    lineStart?: number;
    lineEnd?: number;
  };
}

export interface CSSRuleSnapshot {
  id: string;
  selector: string;
  properties: Record<string, string>;
  sourceFile?: string;
  sourceLine?: number;
  specificity: number;
  mediaQuery?: string;
}

export interface ComputedStyleSnapshot {
  vastId: string;
  display: string;
  position: string;
  flexDirection?: string;
  gridTemplateColumns?: string;
  gridTemplateRows?: string;
  width: number;
  height: number;
  margin: { top: number; right: number; bottom: number; left: number };
  padding: { top: number; right: number; bottom: number; left: number };
  border: { top: number; right: number; bottom: number; left: number };
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  lineHeight: number;
  color: string;
  backgroundColor: string;
  opacity: number;
  transform: string;
  zIndex: number;
  overflow: string;
  boxSizing: string;
  // Raw computed style map
  raw: Record<string, string>;
}

export interface LayoutSnapshot {
  vastId: string;
  viewport: ViewportSize;
  boundingBox: Rect;
  paddingBox: Rect;
  borderBox: Rect;
  marginBox: Rect;
  stackingContext: boolean;
  formattingContext: 'block' | 'flex' | 'grid' | 'none';
  containingBlockId?: string;
}

export interface AssetManifestEntry {
  id: string;
  type: 'image' | 'font' | 'svg' | 'css' | 'js' | 'other';
  url: string;
  localPath?: string;
  size: number; // bytes
  hash: string;
}

// ── Full Page Snapshot ───────────────────────────────────────

export interface PageSnapshot {
  id: string;
  timestamp: Date;
  sourceHash: string;

  // DOM
  domNodes: Map<string, DOMNodeSnapshot>;
  rootVastId: string;

  // CSS
  cssRules: CSSRuleSnapshot[];
  computedStyles: Map<string, ComputedStyleSnapshot>;

  // Layout per viewport
  layouts: Map<ViewportSize, Map<string, LayoutSnapshot>>;

  // Assets
  assets: AssetManifestEntry[];

  // Accessibility
  accessibilityTree?: unknown;

  // Screenshot references
  screenshots?: Map<ViewportSize, ArrayBuffer>;
}

// ── Snapshot Service ─────────────────────────────────────────

/**
 * Inject stable data-vast-id attributes into every element in the DOM.
 * This is the first step of import — IDs must be stable and unique so
 * patches can target specific nodes even after DOM mutations.
 */
export function injectVastIds(container: Element): Map<string, Element> {
  const idMap = new Map<string, Element>();
  let counter = 0;

  function walk(el: Element): void {
    const id = `v${counter++}`;
    el.setAttribute('data-vast-id', id);
    idMap.set(id, el);
    for (const child of Array.from(el.children)) {
      walk(child);
    }
  }

  walk(container);
  return idMap;
}

/**
 * Capture the DOM tree snapshot from a root element.
 * Must run AFTER injectVastIds.
 */
export function captureDOMSnapshot(root: Element): {
  nodes: Map<string, DOMNodeSnapshot>;
  rootId: string;
} {
  const nodes = new Map<string, DOMNodeSnapshot>();
  const rootId = root.getAttribute('data-vast-id') || 'v0';

  function walk(el: Element, parentId?: string): void {
    const vastId = el.getAttribute('data-vast-id');
    if (!vastId) return;

    const childIds: string[] = [];
    for (const child of Array.from(el.children)) {
      const childId = child.getAttribute('data-vast-id');
      if (childId) childIds.push(childId);
    }

    // Extract text content from direct text nodes only
    let textContent = '';
    for (const node of Array.from(el.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) {
        textContent += node.textContent || '';
      }
    }

    const attributes: Record<string, string> = {};
    for (const attr of Array.from(el.attributes)) {
      // Skip our injected ID
      if (attr.name === 'data-vast-id') continue;
      attributes[attr.name] = attr.value;
    }

    nodes.set(vastId, {
      vastId,
      tagName: el.tagName.toLowerCase(),
      nodeType: Node.ELEMENT_NODE,
      attributes,
      textContent: textContent.trim() || undefined,
      childVastIds: childIds,
      parentVastId: parentId,
    });

    for (const child of Array.from(el.children)) {
      walk(child, vastId);
    }
  }

  walk(root);
  return { nodes, rootId };
}

/**
 * Resolve the correct window for an element, falling back to the global
 * window. When capturing from an <iframe>'s contentDocument, the parent
 * window is the wrong global — computed styles must be read from the
 * element's own document's default view.
 */
function elementWindow(el: Element): Window {
  return el.ownerDocument.defaultView ?? window;
}

/**
 * Capture computed styles for all elements with data-vast-id.
 */
export function captureComputedStyles(
  idMap: Map<string, Element>,
  viewport: ViewportSize,
): Map<string, ComputedStyleSnapshot> {
  const styles = new Map<string, ComputedStyleSnapshot>();

  for (const [vastId, el] of idMap) {
    const cs = elementWindow(el).getComputedStyle(el);
    const rect = el.getBoundingClientRect();

    styles.set(vastId, {
      vastId,
      display: cs.display,
      position: cs.position,
      flexDirection: cs.flexDirection !== 'row' ? cs.flexDirection : undefined,
      gridTemplateColumns: cs.gridTemplateColumns !== 'none' ? cs.gridTemplateColumns : undefined,
      gridTemplateRows: cs.gridTemplateRows !== 'none' ? cs.gridTemplateRows : undefined,
      width: rect.width,
      height: rect.height,
      margin: {
        top: parseFloat(cs.marginTop) || 0,
        right: parseFloat(cs.marginRight) || 0,
        bottom: parseFloat(cs.marginBottom) || 0,
        left: parseFloat(cs.marginLeft) || 0,
      },
      padding: {
        top: parseFloat(cs.paddingTop) || 0,
        right: parseFloat(cs.paddingRight) || 0,
        bottom: parseFloat(cs.paddingBottom) || 0,
        left: parseFloat(cs.paddingLeft) || 0,
      },
      border: {
        top: parseFloat(cs.borderTopWidth) || 0,
        right: parseFloat(cs.borderRightWidth) || 0,
        bottom: parseFloat(cs.borderBottomWidth) || 0,
        left: parseFloat(cs.borderLeftWidth) || 0,
      },
      fontFamily: cs.fontFamily,
      fontSize: parseFloat(cs.fontSize) || 16,
      fontWeight: parseFloat(cs.fontWeight) || 400,
      lineHeight: parseFloat(cs.lineHeight) || 0,
      color: cs.color,
      backgroundColor: cs.backgroundColor,
      opacity: parseFloat(cs.opacity) || 1,
      transform: cs.transform,
      zIndex: parseInt(cs.zIndex) || 0,
      overflow: cs.overflow,
      boxSizing: cs.boxSizing,
      raw: Object.fromEntries(
        Array.from(cs).map((prop) => [prop, cs.getPropertyValue(prop)]),
      ),
    });
  }

  return styles;
}

/**
 * Capture layout geometry for all elements.
 */
export function captureLayoutSnapshot(
  idMap: Map<string, Element>,
  viewport: ViewportSize,
): Map<string, LayoutSnapshot> {
  const layouts = new Map<string, LayoutSnapshot>();

  for (const [vastId, el] of idMap) {
    const cs = elementWindow(el).getComputedStyle(el);
    const bbox = el.getBoundingClientRect();

    // Determine formatting context
    let formattingContext: LayoutSnapshot['formattingContext'] = 'none';
    if (cs.display === 'flex' || cs.display === 'inline-flex') {
      formattingContext = 'flex';
    } else if (cs.display === 'grid' || cs.display === 'inline-grid') {
      formattingContext = 'grid';
    } else if (cs.display === 'block' || cs.display === 'inline-block' || cs.display === 'flow-root') {
      formattingContext = 'block';
    }

    // Determine containing block (simplified)
    let containingBlockId: string | undefined;
    let parent = el.parentElement;
    while (parent) {
      const parentCs = elementWindow(parent).getComputedStyle(parent);
      if (
        parentCs.position !== 'static' ||
        parentCs.display === 'flex' ||
        parentCs.display === 'grid' ||
        parentCs.transform !== 'none'
      ) {
        containingBlockId = parent.getAttribute('data-vast-id') || undefined;
        break;
      }
      parent = parent.parentElement;
    }

    layouts.set(vastId, {
      vastId,
      viewport,
      boundingBox: {
        x: bbox.x,
        y: bbox.y,
        width: bbox.width,
        height: bbox.height,
      },
      paddingBox: {
        x: bbox.x + (parseFloat(cs.borderLeftWidth) || 0),
        y: bbox.y + (parseFloat(cs.borderTopWidth) || 0),
        width: bbox.width - (parseFloat(cs.borderLeftWidth) || 0) - (parseFloat(cs.borderRightWidth) || 0),
        height: bbox.height - (parseFloat(cs.borderTopWidth) || 0) - (parseFloat(cs.borderBottomWidth) || 0),
      },
      borderBox: { x: bbox.x, y: bbox.y, width: bbox.width, height: bbox.height },
      marginBox: {
        x: bbox.x - (parseFloat(cs.marginLeft) || 0),
        y: bbox.y - (parseFloat(cs.marginTop) || 0),
        width: bbox.width + (parseFloat(cs.marginLeft) || 0) + (parseFloat(cs.marginRight) || 0),
        height: bbox.height + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0),
      },
      stackingContext: cs.zIndex !== 'auto' || cs.position !== 'static' || cs.opacity !== '1' || cs.transform !== 'none',
      formattingContext,
      containingBlockId,
    });
  }

  return layouts;
}

/**
 * Generate a content hash for the source HTML for change detection.
 */
export function hashSource(html: string): string {
  let hash = 0;
  for (let i = 0; i < html.length; i++) {
    const char = html.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash; // Convert to 32-bit integer
  }
  return Math.abs(hash).toString(36);
}

/**
 * Capture a full page snapshot in a single entry point.
 *
 * Works on any document — including an <iframe>'s contentDocument — by
 * reading computed styles and layout through each element's own window
 * (see elementWindow), so coordinates remain relative to the iframe's
 * local viewport.
 *
 * The importer (lib/importer/html-importer.ts) already injects `v0`, `v1`,
 * … data-vast-id values into the HTML before it's written into the iframe,
 * so this function reads those ids rather than clobbering them. It only
 * injects a fresh id when an element is missing one, continuing the same
 * `v<n>` numbering past the highest existing numeric id.
 *
 * Also records the CSSOM (`cssRules`) and the asset manifest (`assets`) so
 * the snapshot is a complete description of what the page depends on.
 */
export function captureFullSnapshot(
  doc: Document,
  viewport: ViewportSize = 'desktop',
): PageSnapshot {
  const { idMap, rootId, nodes } = buildIdMap(doc);
  const computedStyles = captureComputedStyles(idMap, viewport);
  const layouts = captureLayoutSnapshot(idMap, viewport);
  const cssRules = captureCSSRules(doc);
  const assets = captureAssetManifest(doc);

  const sourceHash = hashSource(
    doc.documentElement?.outerHTML ?? doc.body?.outerHTML ?? '',
  );

  return {
    id: `snap-${sourceHash}`,
    timestamp: new Date(),
    sourceHash,
    domNodes: nodes,
    rootVastId: rootId,
    cssRules,
    computedStyles,
    layouts: new Map([[viewport, layouts]]),
    assets,
  };
}

/**
 * Build the stable id map for a document (existing `v<n>` ids are reused,
 * missing ones injected continuing the same numbering). Shared by
 * captureFullSnapshot and captureAllViewports.
 */
export function buildIdMap(doc: Document): {
  idMap: Map<string, Element>;
  root: Element;
  rootId: string;
  nodes: Map<string, DOMNodeSnapshot>;
} {
  const root = doc.body ?? doc.documentElement;

  // Pre-scan: find the highest existing numeric data-vast-id so any fresh
  // injections continue the same v<n> numbering without re-numbering.
  let counter = 0;
  (function scanMax(el: Element): void {
    const id = el.getAttribute('data-vast-id');
    if (id) {
      const match = /^v(\d+)$/.exec(id);
      if (match) {
        const n = parseInt(match[1], 10) + 1;
        if (n > counter) counter = n;
      }
    }
    for (const child of Array.from(el.children)) {
      scanMax(child);
    }
  })(root);

  // Build idMap by reading existing ids, injecting a fresh id only where missing.
  const idMap = new Map<string, Element>();
  (function walk(el: Element): void {
    let id = el.getAttribute('data-vast-id');
    if (!id) {
      id = `v${counter++}`;
      el.setAttribute('data-vast-id', id);
    }
    idMap.set(id, el);
    for (const child of Array.from(el.children)) {
      walk(child);
    }
  })(root);

  const { nodes, rootId } = captureDOMSnapshot(root);
  return { idMap, root, rootId, nodes };
}

/**
 * Wait for a document's layout to settle: two animation frames plus pending
 * fonts. External images/stylesheets are handled by the caller
 * (waitForStableRender in Canvas) before the first snapshot.
 */
export async function settleLayout(doc: Document): Promise<void> {
  const win = doc.defaultView;
  if (!win) return;
  await new Promise<void>((resolve) => win.requestAnimationFrame(() => resolve()));
  await new Promise<void>((resolve) => win.requestAnimationFrame(() => resolve()));
  await Promise.race([
    doc.fonts?.ready ?? Promise.resolve(),
    new Promise<void>((resolve) => setTimeout(resolve, 800)),
  ]);
}

/**
 * Capture desktop + tablet + mobile layouts by genuinely resizing the
 * iframe element between captures — the browser reflows at each width (the
 * page's own media queries respond to the viewport), so every viewport's
 * geometry is real measured layout, never a transform or estimate.
 *
 * Computed styles and CSSOM are captured once (desktop); the original
 * iframe width is restored before returning.
 */
export async function captureAllViewports(
  iframe: HTMLIFrameElement,
): Promise<PageSnapshot | null> {
  const doc = iframe.contentDocument;
  if (!doc) return null;

  const { idMap, rootId, nodes } = buildIdMap(doc);
  const originalWidth = iframe.style.width;

  const layouts = new Map<ViewportSize, Map<string, LayoutSnapshot>>();
  const setWidth = async (width: number) => {
    iframe.style.width = `${width}px`;
    await settleLayout(doc);
  };

  try {
    // Desktop first (computed styles + CSS rules + assets captured here).
    await setWidth(DEFAULT_VIEWPORTS.desktop.width);
    const computedStyles = captureComputedStyles(idMap, 'desktop');
    const cssRules = captureCSSRules(doc);
    const assets = captureAssetManifest(doc);
    layouts.set('desktop', captureLayoutSnapshot(idMap, 'desktop'));

    await setWidth(DEFAULT_VIEWPORTS.tablet.width);
    layouts.set('tablet', captureLayoutSnapshot(idMap, 'tablet'));

    await setWidth(DEFAULT_VIEWPORTS.mobile.width);
    layouts.set('mobile', captureLayoutSnapshot(idMap, 'mobile'));

    const sourceHash = hashSource(
      doc.documentElement?.outerHTML ?? doc.body?.outerHTML ?? '',
    );

    return {
      id: `snap-${sourceHash}`,
      timestamp: new Date(),
      sourceHash,
      domNodes: nodes,
      rootVastId: rootId,
      cssRules,
      computedStyles,
      layouts,
      assets,
    };
  } finally {
    iframe.style.width = originalWidth;
    await settleLayout(doc);
  }
}

// ── CSSOM capture ─────────────────────────────────────────────

/**
 * Best-effort CSS rule capture from the live CSSOM. Same-origin sheets are
 * read directly; cross-origin sheets (e.g. Google Fonts) are unreachable
 * from script and are skipped with a note. Nested rules (@media, @supports)
 * are flattened with their enclosing condition recorded.
 */
export function captureCSSRules(doc: Document): CSSRuleSnapshot[] {
  const rules: CSSRuleSnapshot[] = [];
  let counter = 0;

  for (const sheet of Array.from(doc.styleSheets)) {
    let sheetRules: CSSRuleList;
    try {
      sheetRules = sheet.cssRules;
    } catch {
      continue; // Cross-origin stylesheet — cannot be read from script.
    }
    const sourceFile = sheet.href || undefined;

    const visit = (ruleList: CSSRuleList, mediaQuery?: string) => {
      for (const rule of Array.from(ruleList)) {
        if (rule.type === CSSRule.MEDIA_RULE || rule.type === CSSRule.SUPPORTS_RULE) {
          const condition = (rule as CSSMediaRule).conditionText;
          visit((rule as CSSMediaRule).cssRules, mediaQuery ? `${mediaQuery} and ${condition}` : condition);
          continue;
        }
        if (rule.type !== CSSRule.STYLE_RULE) continue;
        const styleRule = rule as CSSStyleRule;
        const properties: Record<string, string> = {};
        for (const prop of Array.from(styleRule.style)) {
          const value = styleRule.style.getPropertyValue(prop);
          if (value) properties[prop] = value;
        }
        rules.push({
          id: `css-${counter++}`,
          selector: styleRule.selectorText,
          properties,
          sourceFile,
          specificity: cssSpecificity(styleRule.selectorText),
          mediaQuery,
        });
      }
    };

    visit(sheetRules);
  }

  return rules;
}

/** Simple CSS specificity (a, b, c) computed from the selector text. */
export function cssSpecificity(selector: string): number {
  let ids = 0;
  let classes = 0;
  let elements = 0;
  const clean = selector.replace(/::?[a-z-]+/g, '');
  for (const part of clean.split(/[\s>+~,]+/)) {
    if (!part) continue;
    if (part.startsWith('#')) {
      ids += part.split('#').length - 1;
      continue;
    }
    for (const piece of part.split('#')) {
      if (!piece) continue;
      for (const sub of piece.split('.')) {
        if (!sub) continue;
        if (/^[a-z][a-z0-9-]*$/i.test(sub)) elements++;
        else classes++;
      }
    }
  }
  return ids * 10000 + classes * 100 + elements;
}

// ── Asset manifest capture ────────────────────────────────────

const ASSET_URL_ATTRS: [string, AssetManifestEntry['type']][] = [
  ['src', 'image'],
  ['href', 'css'],
  ['poster', 'image'],
];

/** Best-effort manifest of the external resources the page references. */
export function captureAssetManifest(doc: Document): AssetManifestEntry[] {
  const entries: AssetManifestEntry[] = [];
  let counter = 0;

  const push = (url: string, type: AssetManifestEntry['type']) => {
    const trimmed = url.trim();
    if (!trimmed || trimmed.startsWith('#') || /^data:/i.test(trimmed)) return;
    entries.push({
      id: `asset-${counter++}`,
      type,
      url: trimmed,
      size: 0, // Not fetched at snapshot time; the exporter re-reads these.
      hash: hashSource(trimmed),
    });
  };

  doc.querySelectorAll('link, img, video, source, audio, iframe, embed').forEach((el) => {
    const tag = el.tagName.toLowerCase();
    for (const [attrName, defaultType] of ASSET_URL_ATTRS) {
      const value = el.getAttribute(attrName);
      if (!value) continue;
      let type = defaultType;
      if (tag === 'video' || tag === 'audio') type = 'other';
      if (tag === 'iframe' || tag === 'embed') type = 'other';
      push(value, type);
    }
    const srcset = el.getAttribute('srcset');
    if (srcset) {
      for (const part of srcset.split(',')) {
        const candidate = part.trim().split(/\s+/)[0];
        if (candidate) push(candidate, 'image');
      }
    }
  });

  // Fonts the browser actually loaded.
  for (const face of Array.from(doc.fonts || [])) {
    push(face.family, 'font');
  }

  return entries;
}
