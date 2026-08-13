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
  type: 'image' | 'font' | 'svg' | 'css' | 'js';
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
 */
export function captureFullSnapshot(
  doc: Document,
  viewport: ViewportSize = 'desktop',
): PageSnapshot {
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
  const computedStyles = captureComputedStyles(idMap, viewport);
  const layouts = captureLayoutSnapshot(idMap, viewport);

  const sourceHash = hashSource(
    doc.documentElement?.outerHTML ?? doc.body?.outerHTML ?? '',
  );

  return {
    id: `snap-${sourceHash}`,
    timestamp: new Date(),
    sourceHash,
    domNodes: nodes,
    rootVastId: rootId,
    cssRules: [],
    computedStyles,
    layouts: new Map([[viewport, layouts]]),
    assets: [],
  };
}
