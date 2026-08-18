/**
 * Peach HTML Importer
 *
 * Parses user-provided HTML (local file or pasted) into a clean,
 * self-contained, ID-injected document ready for snapshot capture.
 *
 * Uses parse5 for standards-compliant HTML5 parsing.
 *
 * ── Why serializeOuter() everywhere ───────────────────────────────
 * parse5's `serialize(node)` returns the node's CHILDREN (inner-HTML
 * semantics): for a void element like <link> it returns "" and for
 * <style> it returns the CSS text without the <style> wrapper. Feeding
 * either straight into a reconstructed <head> silently kills the style.
 * `serializeOuter(node)` returns the full element — <link …>, <style>…</style>,
 * <body …>…</body> — which is what a reconstructed document needs.
 */

import * as parse5 from 'parse5';
import type { DefaultTreeAdapterMap } from 'parse5';
import { sanitizeCssText, sanitizeSvgTree } from './sanitize';

type Document = DefaultTreeAdapterMap['document'];
type Element = DefaultTreeAdapterMap['element'];
type ChildNode = DefaultTreeAdapterMap['childNode'];

// ── Import Result ────────────────────────────────────────────

export interface ImportResult {
  html: string;              // Cleaned, ID-injected HTML string
  rootElement: string;       // Tag name of root element
  nodeCount: number;         // Total elements injected with data-vast-id
  warnings: string[];        // Non-fatal issues found during import
  sourceHash: string;        // Hash of original input
}

/** Rich result of `parseFullDocument` — what the editor actually consumes. */
export interface ParsedDocument {
  /** Serialized <head> children worth keeping: <meta>/<link>/<style>/<base>. */
  headHTML: string;
  /** `serializeOuter(<body>)` — includes the <body> tag itself (class/style/ids survive). */
  bodyHTML: string;
  title: string;
  nodeCount: number;
  sourceHash: string;
  warnings: string[];
  /** Number of <script> tags stripped (JS is frozen in the edit canvas). */
  scriptsStripped: number;
}

export interface ParseFullDocumentOptions {
  /**
   * The URL the document was fetched from. When the source has no explicit
   * <base>, a synthetic one is inserted so relative CSS, image and font URLs
   * continue to work inside the preview iframe and in the exported HTML.
   */
  baseUrl?: string;
}

// ── HTML Cleaning ────────────────────────────────────────────

/**
 * Parse and clean user-provided HTML (legacy single-result entry point).
 */
export async function importHTML(rawHTML: string): Promise<ImportResult> {
  const parsed = parseFullDocument(rawHTML);

  return {
    html: parsed.bodyHTML,
    rootElement: 'body',
    nodeCount: parsed.nodeCount,
    warnings: parsed.warnings,
    sourceHash: parsed.sourceHash,
  };
}

const KEEP_HEAD_TAGS = new Set(['style', 'link', 'base']);

/**
 * Parse a full HTML document and return the pieces needed to rebuild a clean
 * document: preserved head children, the outer-serialized body, and diagnostics.
 */
export function parseFullDocument(
  rawHTML: string,
  options: ParseFullDocumentOptions = {},
): ParsedDocument {
  const warnings: string[] = [];
  const sourceHash = hashString(rawHTML);

  const document = parse5.parse(rawHTML, {
    sourceCodeLocationInfo: true,
  });

  // ── Security sanitization: CSS execution vectors + hostile SVG ──
  // Applied to the parsed tree so every import path (URL / file / paste)
  // gets the same cleaning, in addition to the script stripping below.
  const sanitizeStats = sanitizeParsedTree(document);
  if (sanitizeStats.cssStyles > 0) {
    warnings.push(`已从样式表中移除 ${sanitizeStats.cssStyles} 处危险 CSS`);
  }
  if (sanitizeStats.svgNodes > 0) {
    warnings.push(`已从 SVG 中移除 ${sanitizeStats.svgNodes} 处危险节点或属性`);
  }

  const htmlNode = findChild(document, 'html');
  const headNode = htmlNode ? findChild(htmlNode, 'head') : null;
  const bodyNode = htmlNode ? findChild(htmlNode, 'body') : null;

  let title = '';
  if (headNode) {
    const titleNode = findChild(headNode, 'title');
    if (titleNode) title = getTextContent(titleNode);
  }

  // ── Head: keep meta/link/style/base, drop scripts & duplicates ──
  let headHTML = '';
  let scriptsStripped = 0;
  let hasBaseTag = false;
  if (headNode) {
    for (const child of headNode.childNodes || []) {
      if (!isElement(child)) continue;

      if (child.tagName === 'script') {
        scriptsStripped += 1 + countDescendantScripts(child);
        continue;
      }
      if (child.tagName === 'title' || child.tagName === 'noscript' || child.tagName === 'template') {
        continue;
      }
      if (child.tagName === 'meta') {
        const name = attr(child, 'name')?.toLowerCase() ?? '';
        const httpEquiv = attr(child, 'http-equiv')?.toLowerCase() ?? '';
        // charset / viewport / refresh are re-supplied by wrapFullHTML.
        // A source page's CSP is tied to its original response and can blank
        // external CSS/assets when the frozen copy runs in the editor iframe.
        if (
          name === 'viewport' ||
          name === 'charset' ||
          httpEquiv === 'refresh' ||
          httpEquiv === 'content-security-policy' ||
          httpEquiv === 'content-security-policy-report-only'
        ) continue;
        headHTML += parse5.serializeOuter(child);
        continue;
      }
      if (child.tagName === 'base') {
        // A <base href> makes the page's relative URLs resolvable in the iframe.
        const href = attr(child, 'href');
        if (href && href.trim()) {
          const resolvedHref = options.baseUrl
            ? resolveURL(href.trim(), options.baseUrl)
            : null;
          headHTML += resolvedHref
            ? `<base href="${escapeAttribute(resolvedHref)}">`
            : parse5.serializeOuter(child);
          hasBaseTag = true;
        }
        continue;
      }
      if (KEEP_HEAD_TAGS.has(child.tagName)) {
        headHTML += parse5.serializeOuter(child);
        continue;
      }
      // Unknown head elements — drop.
    }
  }

  // A fetched URL is the missing piece of context for relative assets. Keep
  // the document's own <base> when it has one; otherwise make the fetch URL
  // explicit before any stylesheet or preload is evaluated by the iframe.
  if (!hasBaseTag && options.baseUrl) {
    const normalizedBase = normalizeBaseUrl(options.baseUrl);
    if (normalizedBase) {
      headHTML = `<base href="${escapeAttribute(normalizedBase)}">` + headHTML;
      hasBaseTag = true;
    }
  }

  if (scriptsStripped > 0) {
    warnings.push(
      `已冻结 ${scriptsStripped} 个 <script>（编辑画布不运行脚本；可用「原样预览」查看脚本渲染效果）`,
    );
  }

  // ── Body: strip scripts + inline JS, inject stable ids, serialize OUTER ──
  if (bodyNode) {
    scriptsStripped += stripScripts(bodyNode);
  }

  let inlineJsCount = 0;
  if (bodyNode) {
    inlineJsCount = stripInlineJs(bodyNode);
  }
  if (inlineJsCount > 0) {
    warnings.push(`已移除 ${inlineJsCount} 处内联脚本（on* 事件 / javascript: 链接）`);
  }

  let counter = 0;
  if (bodyNode) {
    counter = injectIds(bodyNode, 0);
  }

  // ── Relative resource detection (only meaningful when there is no <base>) ──
  if (bodyNode && !hasBaseTag) {
    const relative = findRelativeResources(bodyNode);
    if (relative.total > 0) {
      const samples = relative.samples
        .map((s) => (s.length > 60 ? s.slice(0, 57) + '…' : s))
        .join('、');
      warnings.push(
        `检测到 ${relative.total} 个相对资源路径（如 ${samples}）——若缺少基准地址，导入后这些资源无法加载；建议改为绝对地址或 Data URL。`,
      );
    }
  }

  const bodyHTML = bodyNode ? parse5.serializeOuter(bodyNode) : '';

  return {
    headHTML,
    bodyHTML,
    title,
    nodeCount: counter,
    sourceHash,
    warnings,
    scriptsStripped,
  };
}

// ── Helpers ──────────────────────────────────────────────────

function isElement(node: ChildNode): node is Element {
  return 'tagName' in node;
}

/**
 * Walk the parsed tree and apply security sanitization:
 *   - `<style>` text runs through the CSS sanitizer (expression/behavior/
 *     executable url() removed).
 *   - SVG subtrees drop foreignObject, URL-writing animations, and
 *     javascript: attribute values.
 */
function sanitizeParsedTree(root: Element | Document): {
  cssStyles: number;
  svgNodes: number;
} {
  let cssStyles = 0;
  let svgNodes = 0;

  function walk(parent: Element | Document): void {
    for (const child of parent.childNodes || []) {
      if (!isElement(child)) continue;
      if (child.tagName === 'style') {
        const textChildren = (child.childNodes || []).filter(
          (n): n is DefaultTreeAdapterMap['textNode'] =>
            !isElement(n) && 'value' in n,
        );
        const raw = textChildren.map((t) => t.value || '').join('');
        const cleaned = sanitizeCssText(raw);
        if (cleaned !== raw) {
          cssStyles++;
          if (textChildren.length > 0) {
            textChildren[0].value = cleaned;
            child.childNodes = [textChildren[0]];
          }
        }
      }
      if (
        child.tagName === 'svg' ||
        child.namespaceURI === 'http://www.w3.org/2000/svg'
      ) {
        svgNodes += sanitizeSvgTree(child);
      }
      walk(child);
    }
  }

  walk(root);
  return { cssStyles, svgNodes };
}

function attr(el: Element, name: string): string | undefined {
  const found = (el.attrs || []).find((a) => a.name === name);
  return found?.value;
}

function normalizeBaseUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}

function resolveURL(value: string, baseUrl: string): string | null {
  try {
    const resolved = new URL(value, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
    resolved.hash = '';
    return resolved.toString();
  } catch {
    return null;
  }
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function findChild(parent: Element | Document, tagName: string): Element | null {
  for (const child of parent.childNodes || []) {
    if (isElement(child) && child.tagName === tagName) return child;
  }
  return null;
}

function getTextContent(el: Element): string {
  let text = '';
  for (const child of el.childNodes || []) {
    if (isElement(child)) text += getTextContent(child);
    else if ('value' in child) text += child.value || '';
  }
  return text;
}

/** Count <script> elements nested anywhere under `el` (used for head counting). */
function countDescendantScripts(el: Element): number {
  let count = 0;
  for (const child of el.childNodes || []) {
    if (isElement(child)) {
      if (child.tagName === 'script') count += 1;
      count += countDescendantScripts(child);
    }
  }
  return count;
}

/**
 * Recursively strip all <script> tags. Returns count of removed scripts.
 */
function stripScripts(parent: Element): number {
  let count = 0;
  const filtered: ChildNode[] = [];

  for (const child of parent.childNodes || []) {
    if (isElement(child) && child.tagName === 'script') {
      count++;
      continue;
    }
    if (isElement(child)) {
      count += stripScripts(child);
    }
    filtered.push(child);
  }

  parent.childNodes = filtered;
  return count;
}

/**
 * Remove inline JavaScript: `on*` event attributes and `javascript:` URLs.
 * Keeps the edit canvas (and exports) free of executable JS.
 * Returns the number of attributes/values removed.
 */
function stripInlineJs(root: Element): number {
  let count = 0;

  function walk(el: Element): void {
    const next: { name: string; value: string }[] = [];
    for (const a of el.attrs || []) {
      if (/^on/i.test(a.name)) {
        count++;
        continue;
      }
      if (
        a.name === 'href' ||
        a.name === 'xlink:href' ||
        a.name === 'src' ||
        a.name === 'action' ||
        a.name === 'formaction' ||
        a.name === 'poster' ||
        a.name === 'data'
      ) {
        const v = (a.value || '').trim().toLowerCase();
        if (v.startsWith('javascript:') || v.startsWith('vbscript:')) {
          count++;
          continue;
        }
      }
      next.push(a);
    }
    el.attrs = next;

    for (const child of el.childNodes || []) {
      if (isElement(child)) walk(child);
    }
  }

  walk(root);
  return count;
}

/**
 * Recursively inject data-vast-id into every element.
 * Returns the ID counter value after all injections.
 */
function injectIds(el: Element, startCounter: number): number {
  let counter = startCounter;

  el.attrs = el.attrs || [];
  const hasExisting = el.attrs.some((a) => a.name === 'data-vast-id');
  if (!hasExisting) {
    el.attrs.push({ name: 'data-vast-id', value: `v${counter}` });
    counter++;
  }

  for (const child of el.childNodes || []) {
    if (isElement(child)) {
      counter = injectIds(child, counter);
    }
  }

  return counter;
}

// ── Relative resource detection ──────────────────────────────

const URL_ATTRS = ['src', 'href', 'poster', 'data'];
const ABSOLUTE_RE = /^(https?:|data:|blob:|mailto:|tel:|sms:|about:|#)/i;
const PROTOCOL_RELATIVE_RE = /^\/\//;

function isAbsoluteUrl(value: string): boolean {
  return ABSOLUTE_RE.test(value) || PROTOCOL_RELATIVE_RE.test(value) || value === '';
}

/** Find relative resource references in element attrs, srcset and CSS url(). */
function findRelativeResources(root: Element): { total: number; samples: string[] } {
  const samples: string[] = [];
  let total = 0;

  function note(url: string): void {
    const trimmed = (url || '').trim();
    if (!trimmed || isAbsoluteUrl(trimmed)) return;
    total++;
    if (samples.length < 3) samples.push(trimmed);
  }

  function scanCss(text: string | null | undefined): void {
    if (!text) return;
    const re = /url\(\s*(['"]?)([^)'"]+)\1\s*\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) note(m[2]);
  }

  function walk(el: Element): void {
    for (const a of el.attrs || []) {
      if (URL_ATTRS.includes(a.name)) {
        if (a.name === 'src' && /^data:/i.test(a.value || '')) continue;
        note(a.value);
      } else if (a.name === 'srcset') {
        for (const part of (a.value || '').split(',')) {
          const candidate = part.trim().split(/\s+/)[0];
          note(candidate);
        }
      } else if (a.name === 'style') {
        scanCss(a.value);
      }
    }

    if (el.tagName === 'style') {
      scanCss(getTextContent(el));
    }

    for (const child of el.childNodes || []) {
      if (isElement(child)) walk(child);
    }
  }

  walk(root);
  return { total, samples };
}

function hashString(str: string): string {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash;
  }
  return Math.abs(hash).toString(36);
}
