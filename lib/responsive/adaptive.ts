/**
 * Peach Responsive Adaptation Engine — pure analysis & CSS generation.
 *
 * Imported pages are frequently fixed-width desktop layouts: the mobile
 * preview "becomes" 375px but the grid inside still overflows and clips.
 * This module compares the page's real desktop and mobile layout snapshots
 * (both measured by the browser — see captureAllViewports) and emits
 * targeted CSS that makes the page genuinely reflow at narrow widths:
 *
 *   - multi-column grids collapse to one column,
 *   - nowrap flex rows wrap,
 *   - fixed-width containers become fluid,
 *   - media (img/video/svg/table) shrink to fit.
 *
 * Rules are scoped inside `@media (max-width: 767px)` and target stable
 * selectors (`#id`, existing classes doubled for specificity, or a generated
 * `.peach-a<n>` class that the apply step adds to the element), so the
 * adaptive CSS survives export — it is part of the page, not the editor.
 */

import type { PageSnapshot, LayoutSnapshot, ComputedStyleSnapshot } from '../snapshot/dom-snapshot';

export const MOBILE_BREAKPOINT = 767; // px — `max-width` media query boundary
export const ADAPTIVE_STYLE_ID = 'peach-adaptive';
export const GENERATED_CLASS_PREFIX = 'peach-a';

export type AdaptiveFixKind =
  | 'grid-stack'
  | 'flex-wrap'
  | 'fluid-width'
  | 'media-fit'
  | 'table-fit';

export interface AdaptiveFix {
  nodeId: string;
  kind: AdaptiveFixKind;
  /** Selector used in the generated CSS (stable across exports). */
  selector: string;
  /** Class the apply step must add to the element (generated selectors). */
  generatedClass?: string;
  /** CSS declaration block applied inside the mobile media query. */
  rule: string;
  /** Why the fix was emitted (shown in the editor badge tooltip). */
  reason: string;
}

export interface AdaptiveAnalysis {
  fixes: AdaptiveFix[];
  /** Full CSS text (media query + baseline rules) to inject as one <style>. */
  css: string;
}

// ── Analysis ──────────────────────────────────────────────────

export interface AnalyzeOptions {
  mobileWidth?: number;
  /** Skip nodes whose overflow is a descendant of a node that already got a fix. */
}

/**
 * Analyze the multi-viewport snapshot and produce fixes for elements that
 * overflow the mobile viewport or cannot reflow by themselves.
 */
export function analyzeResponsive(
  snapshot: PageSnapshot,
  options: AnalyzeOptions = {},
): AdaptiveFix[] {
  const mobileWidth = options.mobileWidth ?? 375;
  const tolerance = 1; // sub-pixel rounding
  const mobileLayouts = snapshot.layouts.get('mobile');
  const desktopLayouts = snapshot.layouts.get('desktop');
  if (!mobileLayouts || !desktopLayouts) return [];

  const fixes: AdaptiveFix[] = [];
  const fixedSubtrees = new Set<string>();
  let generatedCounter = 0;

  // An element needs a fix when it sticks out of the mobile viewport AND
  // the overflow is "its own": its computed width exceeds the viewport or
  // it is a multi-track grid / nowrap flex / media element.
  for (const [nodeId, mobileLayout] of mobileLayouts) {
    const domNode = snapshot.domNodes.get(nodeId);
    const desktopLayout = desktopLayouts.get(nodeId);
    const computed = snapshot.computedStyles.get(nodeId);
    if (!domNode || !desktopLayout || !computed) continue;

    const bbox = mobileLayout.boundingBox;
    const overflows = bbox.x + bbox.width > mobileWidth + tolerance;

    const kind = detectFixKind(domNode.tagName, computed, desktopLayout, overflows);
    if (!kind) continue;

    // An overflowing child of a grid that itself got a stack fix will reflow
    // once the parent collapses — skip it to keep the CSS small.
    if (overflows && isInsideFixedSubtree(nodeId, fixedSubtrees, snapshot)) continue;

    const { selector, generatedClass } = buildSelector(domNode, generatedCounter);
    if (generatedClass) generatedCounter++;

    const fix: AdaptiveFix = {
      nodeId,
      kind,
      selector,
      generatedClass,
      rule: ruleForKind(kind),
      reason: describeFix(kind, computed, bbox, mobileWidth),
    };

    // Grid/flex/fluid fixes change how children reflow — record the subtree.
    if (kind === 'grid-stack' || kind === 'flex-wrap' || kind === 'fluid-width') {
      fixedSubtrees.add(nodeId);
    }

    fixes.push(fix);
  }

  return fixes;
}

function detectFixKind(
  tagName: string,
  computed: ComputedStyleSnapshot,
  desktopLayout: LayoutSnapshot,
  overflows: boolean,
): AdaptiveFixKind | null {
  const tag = tagName.toLowerCase();

  // Media elements always get the baseline fit; only emit a per-node rule
  // when they actually overflow.
  if ((tag === 'img' || tag === 'video' || tag === 'svg' || tag === 'canvas' || tag === 'picture') && overflows) {
    return 'media-fit';
  }
  if (tag === 'table' && overflows) return 'table-fit';

  if (!overflows && desktopLayout.formattingContext !== 'grid') return null;

  // Multi-track grid that doesn't already collapse.
  if (desktopLayout.formattingContext === 'grid') {
    const tracks = computed.gridTemplateColumns || '';
    const count = tracks.split(/\s+/).filter((t) => t && t !== 'none').length;
    if (count > 1) return 'grid-stack';
  }

  // Nowrap flex rows whose content overflows at mobile. (Computed
  // `flex-wrap` is 'nowrap' on EVERY element — only meaningful on an
  // actual flex container.)
  if (
    desktopLayout.formattingContext === 'flex' &&
    computed.raw['flex-wrap'] === 'nowrap' &&
    overflows
  ) {
    return 'flex-wrap';
  }

  // Fixed pixel width wider than the viewport.
  if (overflows) {
    const widthValue = computed.raw['width'] || '';
    const pxMatch = /^([\d.]+)px$/.exec(widthValue.trim());
    if (pxMatch && parseFloat(pxMatch[1]) > 375) {
      return 'fluid-width';
    }
    // Any other still-overflowing container gets the fluid cap.
    if (computed.display !== 'inline' && computed.display !== 'contents') {
      return 'fluid-width';
    }
  }

  return null;
}

function isInsideFixedSubtree(
  nodeId: string,
  fixedSubtrees: Set<string>,
  snapshot: PageSnapshot,
): boolean {
  let current = snapshot.domNodes.get(nodeId)?.parentVastId;
  while (current) {
    if (fixedSubtrees.has(current)) return true;
    current = snapshot.domNodes.get(current)?.parentVastId;
  }
  return false;
}

function buildSelector(
  domNode: { attributes: Record<string, string>; tagName: string },
  counter: number,
): { selector: string; generatedClass?: string } {
  const id = domNode.attributes.id;
  if (id && /^[a-zA-Z][\w-]*$/.test(id)) {
    return { selector: `#${id}` };
  }
  const className = (domNode.attributes.class || domNode.attributes.className || '')
    .split(/\s+/)
    .find((c) => c && !c.startsWith(GENERATED_CLASS_PREFIX));
  if (className && /^[a-zA-Z_-][\w-]*$/.test(className)) {
    // Doubled for specificity — beats single-class rules in the page's own CSS.
    return { selector: `.${className}.${className}` };
  }
  const generated = `${GENERATED_CLASS_PREFIX}${counter}`;
  return { selector: `.${generated}.${generated}`, generatedClass: generated };
}

function ruleForKind(kind: AdaptiveFixKind): string {
  // `box-sizing: border-box` is part of every width cap: content-box pages
  // (the common case) otherwise add their padding ON TOP of max-width and
  // keep overflowing.
  switch (kind) {
    case 'grid-stack':
      return 'grid-template-columns: minmax(0, 1fr); width: auto; max-width: 100%; box-sizing: border-box;';
    case 'flex-wrap':
      return 'flex-wrap: wrap; max-width: 100%; box-sizing: border-box;';
    case 'fluid-width':
      return 'width: auto; max-width: 100%; box-sizing: border-box;';
    case 'media-fit':
      return 'max-width: 100%; height: auto;';
    case 'table-fit':
      return 'display: block; max-width: 100%; overflow-x: auto;';
  }
}

function describeFix(
  kind: AdaptiveFixKind,
  computed: ComputedStyleSnapshot,
  bbox: { x: number; width: number },
  mobileWidth: number,
): string {
  const overhang = Math.round(bbox.x + bbox.width - mobileWidth);
  switch (kind) {
    case 'grid-stack':
      return `网格容器在移动端溢出 ${overhang}px，改为单列堆叠`;
    case 'flex-wrap':
      return `横向 flex 溢出 ${overhang}px，允许换行`;
    case 'fluid-width':
      return `固定宽度容器溢出 ${overhang}px，改为自适应宽度`;
    case 'media-fit':
    case 'table-fit':
      return `内容溢出 ${overhang}px，限制为视口宽度`;
  }
}

// ── CSS generation ────────────────────────────────────────────

const BASELINE_RULES = [
  'img, video, canvas, svg, picture, table { max-width: 100%; }',
  'img, video, canvas, svg { height: auto; }',
  'pre { max-width: 100%; overflow-x: auto; }',
  'input, select, textarea, button { max-width: 100%; }',
];

/**
 * Serialize the fixes into one adaptive <style> block: baseline rules for
 * all media elements plus one media-query rule per fix.
 */
export function generateAdaptiveCSS(fixes: AdaptiveFix[]): string {
  const lines: string[] = [];

  // Baseline applies at every width (pure safety, no layout change on
  // pages that already reflow).
  for (const rule of BASELINE_RULES) {
    lines.push(rule);
  }

  if (fixes.length > 0) {
    lines.push('');
    lines.push(`@media (max-width: ${MOBILE_BREAKPOINT}px) {`);
    for (const fix of fixes) {
      lines.push(`  ${fix.selector} { ${fix.rule} }`);
    }
    lines.push('}');
  }

  return lines.join('\n');
}

export function analyzeAndGenerate(snapshot: PageSnapshot): AdaptiveAnalysis {
  const fixes = analyzeResponsive(snapshot);
  return { fixes, css: generateAdaptiveCSS(fixes) };
}
