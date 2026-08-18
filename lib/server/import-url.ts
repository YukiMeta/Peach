/**
 * Server-side URL import pipeline.
 *
 * Fetch a page with the SSRF-hardened client (lib/server/safe-fetch), then
 * sanitize + clean it server-side so the payload that reaches the browser is
 * already free of scripts, inline JS, dangerous CSS and hostile SVG. The
 * client still runs parseFullDocument for ID injection, but the dangerous
 * content never crosses the wire.
 */

import { safeFetch, SafeFetchError, validateTargetUrl, DEFAULT_MAX_BODY_BYTES } from './safe-fetch';
import { sanitizeHtmlText } from '../importer/sanitize';
import { parseFullDocument } from '../importer/html-importer';

export interface ImportUrlResult {
  ok: true;
  html: string; // Wrapped, sanitized full document (ready for the iframe)
  headHTML: string;
  bodyHTML: string;
  title: string;
  sourceUrl: string;
  contentType: string;
  warnings: string[];
}

export interface ImportUrlFailure {
  ok: false;
  status: number;
  error: string;
}

export async function importUrl(rawUrl: string): Promise<ImportUrlResult | ImportUrlFailure> {
  const validated = validateTargetUrl(rawUrl);
  if (!validated.ok) {
    return { ok: false, status: 400, error: validated.error };
  }

  let fetched;
  try {
    fetched = await safeFetch(validated.url.toString(), {
      maxBodyBytes: DEFAULT_MAX_BODY_BYTES,
      accept: 'text/html, application/xhtml+xml, text/plain;q=0.8, */*;q=0.1',
    });
  } catch (error) {
    if (error instanceof SafeFetchError) {
      const statusByKind: Partial<Record<SafeFetchError['kind'], number>> = {
        'blocked-ip': 403,
        'invalid-url': 400,
        'dns-failed': 502,
        'http-error': 502,
        'too-large': 413,
        timeout: 504,
        'too-many-redirects': 502,
        'unsupported-content-encoding': 502,
      };
      return {
        ok: false,
        status: statusByKind[error.kind] ?? 502,
        error: error.message,
      };
    }
    return { ok: false, status: 502, error: '无法读取这个网页，请检查链接是否可访问' };
  }

  if (fetched.statusCode >= 400) {
    return {
      ok: false,
      status: 502,
      error: `网页返回了 HTTP ${fetched.statusCode}`,
    };
  }

  if (!fetched.body.length || !fetched.body.toString('utf8').trim()) {
    return { ok: false, status: 422, error: '网页没有返回 HTML 内容' };
  }

  // ── Sanitize (scripts / dangerous CSS / hostile SVG) ────────
  const cleaned = sanitizeHtmlText(fetched.body.toString('utf8'));

  // ── Parse into the pieces the editor consumes ───────────────
  const parsed = parseFullDocument(cleaned, { baseUrl: fetched.finalUrl });

  const title = parsed.title || '';
  const safeTitle = escapeHTML(title || 'Peach 页面');
  const html = wrapFullDocument(parsed.headHTML, parsed.bodyHTML, safeTitle);

  return {
    ok: true,
    html,
    headHTML: parsed.headHTML,
    bodyHTML: parsed.bodyHTML,
    title,
    sourceUrl: fetched.finalUrl,
    contentType: fetched.contentType,
    warnings: parsed.warnings,
  };
}

// ── Helpers ───────────────────────────────────────────────────

function wrapFullDocument(headHTML: string, bodyHTML: string, safeTitle: string): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${safeTitle}</title>
  ${headHTML}
</head>
${bodyHTML}
</html>`;
}

function escapeHTML(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
