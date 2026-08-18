/**
 * POST /api/export — produce a self-contained HTML file from the editor DOM.
 *
 * Body: { html: string, sourceUrl?: string }
 * The export service downloads every reachable resource (stylesheets,
 * images, fonts, favicons, CSS url()/@import) server-side via the
 * SSRF-hardened fetcher and inlines them, so the downloaded page renders
 * standalone with no external requests.
 */

import { exportSelfContained } from '@/lib/server/export-service';

const MAX_HTML_BYTES = 10 * 1024 * 1024;

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: '请输入有效的 JSON 请求' }, { status: 400 });
  }

  if (
    !body ||
    typeof body !== 'object' ||
    !('html' in body) ||
    typeof body.html !== 'string'
  ) {
    return Response.json({ error: '缺少要导出的 HTML 内容' }, { status: 400 });
  }

  const html = body.html;
  if (new TextEncoder().encode(html).byteLength > MAX_HTML_BYTES) {
    return Response.json({ error: 'HTML 超过 10 MB，无法导出' }, { status: 413 });
  }

  const sourceUrl =
    'sourceUrl' in body && typeof body.sourceUrl === 'string'
      ? body.sourceUrl
      : undefined;

  try {
    const result = await exportSelfContained(html, { sourceUrl });
    return Response.json(
      {
        html: result.html,
        warnings: result.warnings,
        stats: result.stats,
      },
      { headers: { 'cache-control': 'no-store' } },
    );
  } catch (error) {
    console.error('[Peach] export failed:', error);
    return Response.json({ error: '导出失败，请稍后重试' }, { status: 500 });
  }
}
