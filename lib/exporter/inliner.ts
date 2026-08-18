/**
 * Peach Export Inliner — pure rewriting logic for self-contained HTML.
 *
 * Collects every external resource reference in a document (stylesheets,
 * images, srcset, fonts, favicons, CSS url()/@import) and rewrites them via a
 * caller-supplied resolver. The resolver does the network + security work
 * (lib/server/export-service.ts wires it to safe-fetch); this module stays
 * pure so it is unit-testable without I/O.
 *
 * Resolution rule: a reference is skipped (left untouched) when it is a
 * fragment (`#…`), already a `data:`/`blob:` URI, or the resolver returns
 * null — the export then keeps the external URL and reports a warning.
 */

import * as parse5 from 'parse5';
import type { DefaultTreeAdapterMap } from 'parse5';

type Document = DefaultTreeAdapterMap['document'];
type Element = DefaultTreeAdapterMap['element'];
type ChildNode = DefaultTreeAdapterMap['childNode'];
type TextNode = DefaultTreeAdapterMap['textNode'];

// ── Types ─────────────────────────────────────────────────────

export type ResourceKind = 'css' | 'image' | 'font' | 'other';

export interface ResourceRef {
  /** Absolute URL to fetch. */
  url: string;
  kind: ResourceKind;
  /** Where the reference was found (for warnings). */
  context: string;
}

export interface ResolvedResource {
  /** data: URI ready to drop into an attribute. */
  dataUri?: string;
  /** Raw CSS text (used for stylesheets and @import). */
  cssText?: string;
}

/**
 * Turn an absolute URL into an inlinable resource. Return null to keep the
 * external URL (blocked / too large / fetch failed — caller records why).
 */
export type ResourceResolver = (
  absoluteUrl: string,
  kind: ResourceKind,
) => Promise<ResolvedResource | null>;

export interface InlineResult {
  html: string;
  warnings: string[];
  stats: { inlined: number; skipped: number; bytes: number };
}

// ── URL helpers ───────────────────────────────────────────────

const SKIP_SCHEMES = /^(data|blob|mailto|tel|sms|about|javascript|vbscript):/i;

/** Absolute-ize against a base; returns null for non-fetchable URLs. */
export function resolveAgainst(value: string, baseUrl: string | null): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (SKIP_SCHEMES.test(trimmed)) return null;
  if (trimmed.startsWith('#')) return null; // fragment / SVG reference
  try {
    const url = new URL(trimmed, baseUrl ?? undefined);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}

/** Extract the document <base href>, if any. */
export function extractBaseHref(html: string): string | null {
  try {
    const document = parse5.parse(html);
    const htmlNode = findChild(document, 'html') ?? document;
    const head = findChild(htmlNode, 'head');
    if (!head) return null;
    const base = findChild(head, 'base');
    const href = base ? attr(base, 'href') : null;
    if (!href || !href.trim()) return null;
    return resolveAgainst(href.trim(), null) ?? href.trim();
  } catch {
    return null;
  }
}

// ── CSS rewriting ─────────────────────────────────────────────

const CSS_IMPORT_RE =
  /@import\s+(?:url\(\s*(['"]?)(.*?)\1\s*\)|(['"])(.*?)\3)\s*([^;]*);/g;
const CSS_URL_RE = /url\(\s*(['"]?)([^'"]*?)\1\s*\)/g;

/**
 * Rewrite one CSS text: resolve every url() payload against `cssBaseUrl` and
 * inline @imported stylesheets recursively. @imports that cannot be inlined
 * are dropped (with a warning) — a frozen export must not re-import live CSS.
 */
export async function rewriteCssText(
  css: string,
  cssBaseUrl: string | null,
  resolve: ResourceResolver,
  context: string,
  warnings: string[],
): Promise<string> {
  let text = css;

  // @import first (they must precede rules; inlining at the same position
  // preserves cascade order).
  const imports: { match: string; url: string; media: string; index: number }[] = [];
  let m: RegExpExecArray | null;
  CSS_IMPORT_RE.lastIndex = 0;
  while ((m = CSS_IMPORT_RE.exec(text)) !== null) {
    const url = m[2] || m[4] || '';
    const media = (m[5] || '').trim();
    const abs = resolveAgainst(url, cssBaseUrl);
    if (abs) imports.push({ match: m[0], url: abs, media, index: m.index });
  }
  for (let i = imports.length - 1; i >= 0; i--) {
    const entry = imports[i];
    const resolved = await resolve(entry.url, 'css');
    if (resolved?.cssText) {
      const nested = await rewriteCssText(
        resolved.cssText,
        entry.url,
        resolve,
        `${context} → ${entry.url}`,
        warnings,
      );
      const wrapped = entry.media ? `@media ${entry.media} {\n${nested}\n}` : nested;
      text = text.slice(0, entry.index) + wrapped + text.slice(entry.index + entry.match.length);
    } else {
      warnings.push(`已跳过无法内联的 @import: ${entry.url}（${context}）`);
      text = text.slice(0, entry.index) + text.slice(entry.index + entry.match.length);
    }
  }

  // url() payloads.
  const urls: { match: string; arg: string; abs: string; index: number }[] = [];
  CSS_URL_RE.lastIndex = 0;
  while ((m = CSS_URL_RE.exec(text)) !== null) {
    const arg = m[2] || '';
    if (arg.startsWith('#') || /^data:/i.test(arg)) continue;
    const abs = resolveAgainst(arg, cssBaseUrl);
    if (abs) urls.push({ match: m[0], arg, abs, index: m.index });
  }
  for (let i = urls.length - 1; i >= 0; i--) {
    const entry = urls[i];
    const resolved = await resolve(entry.abs, entry.abs.match(/\.(woff2?|ttf|otf|eot)(\?|#|$)/i) ? 'font' : 'image');
    if (resolved?.dataUri) {
      text = text.slice(0, entry.index) + `url("${resolved.dataUri}")` + text.slice(entry.index + entry.match.length);
    } else {
      // Absolute-ize so the exported file still works from anywhere.
      warnings.push(`已跳过无法内联的资源: ${entry.abs}（${context}）`);
      text = text.slice(0, entry.index) + `url("${entry.abs}")` + text.slice(entry.index + entry.match.length);
    }
  }

  return text;
}

// ── HTML rewriting ────────────────────────────────────────────

const URL_ATTR_BY_TAG: Record<string, { attr: string; kind: ResourceKind }[]> = {
  img: [
    { attr: 'src', kind: 'image' },
    { attr: 'srcset', kind: 'image' },
    { attr: 'poster', kind: 'image' },
  ],
  source: [
    { attr: 'src', kind: 'image' },
    { attr: 'srcset', kind: 'image' },
  ],
  video: [
    { attr: 'src', kind: 'other' },
    { attr: 'poster', kind: 'image' },
  ],
  audio: [{ attr: 'src', kind: 'other' }],
  input: [{ attr: 'src', kind: 'image' }],
  image: [
    { attr: 'href', kind: 'image' },
    { attr: 'xlink:href', kind: 'image' },
  ],
  body: [{ attr: 'background', kind: 'image' }],
  td: [{ attr: 'background', kind: 'image' }],
  table: [{ attr: 'background', kind: 'image' }],
};

/**
 * Rewrite an `srcset` attribute: each candidate URL is resolved and swapped
 * for its data URI; descriptors are preserved. Returns null when nothing
 * could be inlined (caller keeps the original attribute).
 */
async function rewriteSrcset(
  srcset: string,
  baseUrl: string | null,
  resolve: ResourceResolver,
  context: string,
  warnings: string[],
  stats: { inlined: number; skipped: number; bytes: number },
): Promise<string | null> {
  const parts = srcset.split(',').map((p) => p.trim()).filter(Boolean);
  let changed = false;
  const out: string[] = [];

  for (const part of parts) {
    const segments = part.split(/\s+/);
    const candidate = segments[0];
    const descriptor = segments.slice(1).join(' ');
    const abs = resolveAgainst(candidate, baseUrl);
    if (!abs) {
      out.push(part);
      continue;
    }
    const resolved = await resolve(abs, 'image');
    if (resolved?.dataUri) {
      changed = true;
      stats.inlined++;
      stats.bytes += resolved.dataUri.length;
      out.push([resolved.dataUri, descriptor].filter(Boolean).join(' '));
    } else {
      // Absolute-ize the skipped candidate.
      out.push([abs, descriptor].filter(Boolean).join(' '));
      changed = true;
      warnings.push(`已跳过无法内联的资源: ${abs}（${context}）`);
    }
  }
  return changed ? out.join(', ') : null;
}

/**
 * Rewrite a full HTML document: stylesheets become inline <style> blocks,
 * asset attributes become data: URIs, style attributes and <style> contents
 * have their url() payloads rewritten. Editor artifacts (data-vast-id,
 * highlights, adaptive marker, contenteditable) are stripped so the export
 * is a clean, standalone page.
 */
export async function rewriteHtml(
  html: string,
  options: { baseUrl?: string | null; resolve: ResourceResolver },
): Promise<InlineResult> {
  const warnings: string[] = [];
  const stats = { inlined: 0, skipped: 0, bytes: 0 };
  const document = parse5.parse(html);
  const baseUrl = options.baseUrl ?? extractBaseHref(html);

  await walk(document);

  const htmlNode = findChild(document, 'html');
  const serialized = htmlNode ? parse5.serializeOuter(htmlNode) : parse5.serialize(document);
  return {
    html: `<!DOCTYPE html>\n${serialized}`,
    warnings,
    stats,
  };

  async function walk(parent: Element | Document): Promise<void> {
    const children = parent.childNodes || [];
    const replacements = new Map<ChildNode, ChildNode | null>();

    for (const child of children) {
      if (!isElement(child)) continue;
      await walk(child);

      // Strip editor artifacts from the exported DOM.
      child.attrs = (child.attrs || []).filter(
        (a) =>
          a.name !== 'data-vast-id' &&
          a.name !== 'data-peach-highlight' &&
          a.name !== 'data-peach-adaptive' &&
          a.name !== 'contenteditable',
      );

      // The <base> was only needed for resolution — a self-contained export
      // must not carry a live dependency on the source site.
      if (child.tagName === 'base') {
        replacements.set(child, null);
        continue;
      }

      // Stylesheet links → inline <style>.
      if (child.tagName === 'link') {
        const rel = (attr(child, 'rel') || '').toLowerCase();
        if (/\bstylesheet\b/.test(rel)) {
          const href = attr(child, 'href') || '';
          const abs = resolveAgainst(href, baseUrl);
          if (abs) {
            const resolved = await options.resolve(abs, 'css');
            if (resolved?.cssText) {
              const rewritten = await rewriteCssText(
                resolved.cssText,
                abs,
                options.resolve,
                `样式表 ${href}`,
                warnings,
              );
              const style = parse5.parseFragment(`<style>${rewritten}</style>`);
              const styleEl = (style.childNodes || []).find(isElement);
              if (styleEl) {
                replacements.set(child, styleEl);
                stats.inlined++;
                stats.bytes += rewritten.length;
              }
            } else {
              setAttr(child, 'href', abs); // absolute-ize, keep the link
              warnings.push(`已跳过无法内联的样式表: ${abs}`);
              stats.skipped++;
            }
          }
          continue;
        }
        // Other links (icon, preload…) — inline their href when possible.
        const href = attr(child, 'href') || '';
        const abs = resolveAgainst(href, baseUrl);
        if (abs) {
          const resolved = await options.resolve(abs, 'other');
          if (resolved?.dataUri) {
            setAttr(child, 'href', resolved.dataUri);
            stats.inlined++;
            stats.bytes += resolved.dataUri.length;
          }
        }
        continue;
      }

      // Attribute URLs.
      const rules = URL_ATTR_BY_TAG[child.tagName] || [];
      for (const rule of rules) {
        const value = attr(child, rule.attr);
        if (!value) continue;
        const context = `<${child.tagName} ${rule.attr}>`;
        if (rule.attr === 'srcset') {
          const next = await rewriteSrcset(value, baseUrl, options.resolve, context, warnings, stats);
          if (next) setAttr(child, rule.attr, next);
          continue;
        }
        const abs = resolveAgainst(value, baseUrl);
        if (!abs) continue;
        const resolved = await options.resolve(abs, rule.kind);
        if (resolved?.dataUri) {
          setAttr(child, rule.attr, resolved.dataUri);
          stats.inlined++;
          stats.bytes += resolved.dataUri.length;
        } else {
          // Absolute-ize the skipped URL so the export has no base dependency.
          setAttr(child, rule.attr, abs);
          warnings.push(`已跳过无法内联的资源: ${abs}（${context}）`);
          stats.skipped++;
        }
      }

      // <style> contents.
      if (child.tagName === 'style') {
        const textChildren = (child.childNodes || []).filter(isTextNode);
        if (textChildren.length > 0) {
          const raw = textChildren.map((t) => t.value || '').join('');
          const rewritten = await rewriteCssText(raw, baseUrl, options.resolve, '内联样式', warnings);
          textChildren[0].value = rewritten;
          child.childNodes = [textChildren[0]];
        }
      }

      // style="" attributes.
      const styleAttr = attr(child, 'style');
      if (styleAttr) {
        const rewritten = await rewriteCssText(styleAttr, baseUrl, options.resolve, 'style 属性', warnings);
        setAttr(child, 'style', rewritten);
      }
    }

    // Apply replacements (link → style swaps and removals collected above).
    for (const [original, replacement] of replacements) {
      const siblings = parent.childNodes || [];
      const index = siblings.indexOf(original);
      if (index < 0) continue;
      if (replacement) siblings[index] = replacement;
      else siblings.splice(index, 1);
    }
  }
}

// ── parse5 helpers ────────────────────────────────────────────

function isElement(node: ChildNode): node is Element {
  return 'tagName' in node;
}

function isTextNode(node: ChildNode): node is TextNode {
  return !('tagName' in node) && 'value' in node;
}

function attr(el: Element, name: string): string | undefined {
  return (el.attrs || []).find((a) => a.name === name)?.value;
}

function setAttr(el: Element, name: string, value: string): void {
  const attrs = el.attrs || (el.attrs = []);
  const found = attrs.find((a) => a.name === name);
  if (found) found.value = value;
  else attrs.push({ name, value });
}

function findChild(parent: Element | Document, tagName: string): Element | null {
  for (const child of parent.childNodes || []) {
    if (isElement(child) && child.tagName === tagName) return child;
  }
  return null;
}
