/**
 * POST /api/import/url — fetch a web page server-side and return a frozen,
 * sanitized HTML snapshot for the edit canvas.
 *
 * Security: SSRF / private-IP / DNS-rebinding / redirect-to-internal
 * protection lives in lib/server/safe-fetch.ts; HTML/CSS/SVG cleaning in
 * lib/importer/sanitize.ts. Scripts never enter the payload.
 */

import { importUrl } from '@/lib/server/import-url';

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: '请输入有效的 JSON 请求' }, { status: 400 });
  }

  const rawUrl =
    body && typeof body === 'object' && 'url' in body && typeof body.url === 'string'
      ? body.url.trim()
      : '';

  const result = await importUrl(rawUrl);

  if (!result.ok) {
    return Response.json({ error: result.error }, { status: result.status });
  }

  return Response.json(
    {
      html: result.html,
      headHTML: result.headHTML,
      bodyHTML: result.bodyHTML,
      title: result.title,
      sourceUrl: result.sourceUrl,
      contentType: result.contentType,
      warnings: result.warnings,
    },
    { headers: { 'cache-control': 'no-store' } },
  );
}
