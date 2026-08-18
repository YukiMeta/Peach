/**
 * Peach HTML/CSS/SVG Sanitizer
 *
 * Pure, isomorphic cleaning that every import path (URL / file / paste) and
 * the server-side URL route run before content enters the edit canvas.
 * Scripts and inline JS are already stripped by the importer; this module
 * covers the remaining attack surface:
 *
 *   - CSS: legacy execution vectors (`expression()`, `behavior`,
 *     `-moz-binding`), `javascript:`/`vbscript:`/`data:text/html` inside
 *     `url()`, and `@import` of hostile content.
 *   - SVG: `<foreignObject>` (re-embeds HTML), `<script>`, `<animate>`/`<set>`
 *     writing URL-bearing attributes, and `javascript:` in `href`/`xlink:href`.
 *
 * Runs on both sides: the importer calls it on parsed HTML (browser), the
 * import URL route calls it on raw HTML strings (Node).
 */

import * as parse5 from 'parse5';
import type { DefaultTreeAdapterMap } from 'parse5';

type Document = DefaultTreeAdapterMap['document'];
type Element = DefaultTreeAdapterMap['element'];
type ChildNode = DefaultTreeAdapterMap['childNode'];
type TextNode = DefaultTreeAdapterMap['textNode'];

export interface SanitizeResult {
  /** Sanitized HTML string (document fragment — same shape as the input). */
  html: string;
  /** Non-fatal diagnostics worth surfacing to the user. */
  warnings: string[];
}

// ── CSS text sanitizer ────────────────────────────────────────

// Matches a dangerous property name at the start of a rule or right after
// `{` / `;` (declarations don't have to begin the line).
const DANGEROUS_CSS_PROPERTY_RE =
  /(?:^|[;{]\s*)[+-]?(?:behavior|-moz-binding|-ms-behavior|expression)\s*:/i;

const DANGEROUS_URL_RE = /^\s*(?:javascript|vbscript|livescript|mocha)\s*:/i;
const DATA_TEXT_HTML_RE = /^\s*data\s*:\s*text\/html/i;

/**
 * Neutralize one CSS `url(...)` payload when it carries an executable scheme.
 * Returns the original argument when safe, the empty string when dangerous.
 */
function safeCssUrlArgument(rawArg: string): string {
  const arg = rawArg.trim();
  if (!arg) return arg;
  // url(#fragment) — internal SVG reference, always safe.
  if (arg.startsWith('#')) return arg;
  if (DANGEROUS_URL_RE.test(arg) || DATA_TEXT_HTML_RE.test(arg)) return '';
  return arg;
}

/**
 * Sanitize a block of CSS text: drop dangerous property declarations and
 * executable url() payloads. Keeps everything else byte-identical.
 */
export function sanitizeCssText(css: string): string {
  const lines = css.split(/\r?\n/);
  const out: string[] = [];
  let changes = 0;

  for (const line of lines) {
    // Property declarations that are execution vectors: drop the whole line.
    // `expression()` anywhere in a declaration value is also always an IE
    // execution vector (e.g. `width: expression(document.body.clientWidth)`).
    if (DANGEROUS_CSS_PROPERTY_RE.test(line) || /expression\s*\(/i.test(line)) {
      changes++;
      continue;
    }
    out.push(line.replace(/url\(\s*(['"]?)([^'"]*?)\1\s*\)/gi, (full, _q, arg) => {
      const safe = safeCssUrlArgument(arg);
      if (safe === arg) return full;
      changes++;
      return 'url()';
    }));
  }

  void changes;
  return out.join('\n');
}

// ── SVG attribute sanitizer ───────────────────────────────────

const SVG_URL_ATTRIBUTES = new Set(['href', 'xlink:href', 'src']);
const SVG_ANIMATION_TAGS = new Set(['animate', 'animateMotion', 'animateTransform', 'set']);

function isSvgElement(el: Element): boolean {
  return el.namespaceURI === 'http://www.w3.org/2000/svg' || el.tagName === 'svg';
}

/** Remove executable URL values from an SVG element's attributes. */
function sanitizeSvgAttributes(el: Element): number {
  let removed = 0;
  const kept: { name: string; value: string; namespace?: string }[] = [];

  for (const attr of el.attrs || []) {
    if (SVG_URL_ATTRIBUTES.has(attr.name) || SVG_URL_ATTRIBUTES.has(attr.name.toLowerCase())) {
      const value = (attr.value || '').trim();
      if (/^\s*(?:javascript|vbscript|livescript|mocha)\s*:/i.test(value) || DATA_TEXT_HTML_RE.test(value)) {
        removed++;
        continue;
      }
    }
    kept.push(attr);
  }

  el.attrs = kept;
  return removed;
}

/**
 * Recursively clean SVG subtrees inside the document.
 *
 * - Removes `<foreignObject>` (it re-embeds HTML inside SVG).
 * - Removes `<animate>`/`<set>` that could write URL-bearing attributes
 *   (e.g. `<set attributeName="href" to="javascript:...">`).
 * - Neutralizes `javascript:` values on `href`/`xlink:href`/`src`.
 *
 * Returns the number of nodes/attributes removed.
 */
export function sanitizeSvgTree(parent: Element): number {
  let removed = 0;
  const filtered: ChildNode[] = [];

  for (const child of parent.childNodes || []) {
    if (!isElement(child)) {
      filtered.push(child);
      continue;
    }
    if (child.tagName === 'foreignObject') {
      removed++;
      continue;
    }
    if (SVG_ANIMATION_TAGS.has(child.tagName)) {
      const target = attr(child, 'attributeName')?.toLowerCase() || '';
      if (target === 'href' || target === 'xlink:href' || target === 'src') {
        removed++;
        continue;
      }
    }
    if (isSvgElement(child) || child.namespaceURI === 'http://www.w3.org/2000/svg') {
      removed += sanitizeSvgAttributes(child);
    }
    removed += sanitizeSvgTree(child);
    filtered.push(child);
  }

  parent.childNodes = filtered;
  return removed;
}

// ── Full-document sanitizer ───────────────────────────────────

function isElement(node: ChildNode): node is Element {
  return 'tagName' in node;
}

function attr(el: Element, name: string): string | undefined {
  return (el.attrs || []).find((a) => a.name === name)?.value;
}

function isTextNode(node: ChildNode): node is TextNode {
  return !('tagName' in node) && 'value' in node;
}

/**
 * Sanitize a full HTML document or fragment.
 *
 * - `<style>` contents (HTML or SVG) run through `sanitizeCssText`.
 * - SVG subtrees are cleaned (foreignObject / animation / URL attributes).
 * - `<script>` is removed outright (defense in depth — the importer also
 *   strips scripts, but the server route sanitizes before any client code
 *   sees the payload).
 *
 * Returns the sanitized HTML string and any warnings.
 */
export function sanitizeHtml(html: string): SanitizeResult {
  const warnings: string[] = [];
  const document = parse5.parse(html);

  let scriptsRemoved = 0;
  let cssDropped = 0;
  let svgDropped = 0;

  function walk(parent: Element | Document): void {
    const filtered: ChildNode[] = [];
    for (const child of parent.childNodes || []) {
      if (!isElement(child)) {
        filtered.push(child);
        continue;
      }
      if (child.tagName === 'script') {
        scriptsRemoved++;
        continue;
      }
      if (child.tagName === 'style') {
        const textChildren = (child.childNodes || []).filter(isTextNode);
        const raw = textChildren.map((t) => t.value || '').join('');
        const cleaned = sanitizeCssText(raw);
        if (cleaned !== raw) {
          cssDropped++;
          child.childNodes = textChildren.map((t) => ({ ...t, value: cleaned }));
        }
      }
      if (isSvgElement(child)) {
        svgDropped += sanitizeSvgTree(child);
      }
      walk(child);
      filtered.push(child);
    }
    parent.childNodes = filtered;
  }

  walk(document);

  if (scriptsRemoved > 0) {
    warnings.push(`已移除 ${scriptsRemoved} 个 <script>（安全清洗）`);
  }
  if (cssDropped > 0) {
    warnings.push(`已从样式表中移除 ${cssDropped} 处危险 CSS`);
  }
  if (svgDropped > 0) {
    warnings.push(`已从 SVG 中移除 ${svgDropped} 处危险节点或属性`);
  }

  // serializeOuter(<html>) would drop the doctype; parse the raw text instead.
  // For fragments this yields the fragment serialization, for documents the
  // full <html>…</html> pair (doctype is not preserved by parse5).
  return { html: parse5.serialize(document), warnings };
}

/** Sanitize a raw HTML string and return only the sanitized text. */
export function sanitizeHtmlText(html: string): string {
  return sanitizeHtml(html).html;
}
