/**
 * Self-contained HTML export service.
 *
 * Takes the live editor HTML and produces a single .html file with every
 * reachable resource inlined: stylesheets become <style> blocks, images /
 * fonts / favicons become data: URIs, CSS url()/@import payloads are
 * recursively rewritten. All network access goes through the SSRF-hardened
 * safe-fetch, so a hostile <img src="http://169.254.169.254/…"> in the
 * imported page cannot be used to probe internal services.
 */

import { rewriteHtml, resolveAgainst } from '../exporter/inliner';
import type { ResolvedResource, ResourceKind } from '../exporter/inliner';
import { safeFetch, SafeFetchError, DEFAULT_TIMEOUT_MS } from './safe-fetch';
import { sniffMime } from './mime';
import { sanitizeHtmlText } from '../importer/sanitize';

const LIMITS: Record<ResourceKind, number> = {
  css: 2 * 1024 * 1024,
  image: 8 * 1024 * 1024,
  font: 5 * 1024 * 1024,
  other: 4 * 1024 * 1024,
};
const TOTAL_BUDGET = 32 * 1024 * 1024;
const CONCURRENCY = 6;

export interface ExportResult {
  html: string;
  warnings: string[];
  stats: { inlined: number; skipped: number; bytes: number };
}

export async function exportSelfContained(
  html: string,
  options: { sourceUrl?: string } = {},
): Promise<ExportResult> {
  // Defense in depth: the input should already be clean, but re-run the
  // sanitizer so the export never ships scripts or hostile CSS/SVG.
  const cleaned = sanitizeHtmlText(html);

  const cache = new Map<string, ResolvedResource | null>();
  const usedBytes = { total: 0 };
  const warnings: string[] = [];
  let active = 0;
  const queue: (() => void)[] = [];

  const resolve = async (absoluteUrl: string, kind: ResourceKind): Promise<ResolvedResource | null> => {
    const cached = cache.get(absoluteUrl);
    if (cached !== undefined) return cached;

    // Concurrency pool — bounded so a page with 500 assets can't fan out
    // 500 parallel connections.
    if (active >= CONCURRENCY) {
      await new Promise<void>((r) => queue.push(r));
    }
    active++;

    let result: ResolvedResource | null = null;
    try {
      const fetched = await safeFetch(absoluteUrl, {
        maxBodyBytes: LIMITS[kind],
        timeoutMs: DEFAULT_TIMEOUT_MS,
      });

      if (usedBytes.total + fetched.body.length > TOTAL_BUDGET) {
        warnings.push(`总资源超过 32 MB，已停止内联: ${absoluteUrl}`);
        result = null;
      } else if (kind === 'css') {
        // Sniff the payload as CSS text (covers servers that send
        // application/octet-stream for stylesheets).
        const text = fetched.body.toString('utf8');
        if (looksLikeCss(text) || fetched.contentType.startsWith('text/')) {
          usedBytes.total += fetched.body.length;
          result = { cssText: text };
        } else {
          warnings.push(`样式表内容不是 CSS: ${absoluteUrl}`);
          result = null;
        }
      } else {
        usedBytes.total += fetched.body.length;
        const mime = sniffMime(fetched.body);
        result = { dataUri: `data:${mime};base64,${fetched.body.toString('base64')}` };
      }
    } catch (error) {
      const reason =
        error instanceof SafeFetchError ? error.message : '网络错误';
      warnings.push(`已跳过无法内联的资源: ${absoluteUrl}（${reason}）`);
      result = null;
    } finally {
      active--;
      queue.shift()?.();
    }

    cache.set(absoluteUrl, result);
    return result;
  };

  const inlined = await rewriteHtml(cleaned, {
    baseUrl: options.sourceUrl ? resolveAgainst(options.sourceUrl, null) : undefined,
    resolve,
  });

  return {
    html: inlined.html,
    warnings: [...warnings, ...inlined.warnings],
    stats: inlined.stats,
  };
}

function looksLikeCss(text: string): boolean {
  const head = text.trimStart().slice(0, 512);
  return /^@charset|^\/\*|^[.#@:a-z\[]/i.test(head) && /[{}]/.test(head);
}
