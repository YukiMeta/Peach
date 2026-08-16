const MAX_HTML_BYTES = 5 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;

function isSupportedUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url;
  } catch {
    return null;
  }
}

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
  const target = isSupportedUrl(rawUrl);

  if (!target) {
    return Response.json(
      { error: '只支持 http:// 或 https:// 网页链接' },
      { status: 400 },
    );
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(target, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        accept: 'text/html, application/xhtml+xml, text/plain;q=0.8, */*;q=0.1',
        'user-agent': 'Peach HTML Importer/0.1 (+https://github.com/YukiMeta/Peach)',
      },
      cache: 'no-store',
    });

    if (!response.ok) {
      return Response.json(
        { error: `网页返回了 HTTP ${response.status}` },
        { status: 502 },
      );
    }

    const contentLength = Number(response.headers.get('content-length') || 0);
    if (contentLength > MAX_HTML_BYTES) {
      return Response.json(
        { error: '网页源码超过 5 MB，暂时无法导入' },
        { status: 413 },
      );
    }

    const html = await response.text();
    if (!html.trim()) {
      return Response.json({ error: '网页没有返回 HTML 内容' }, { status: 422 });
    }
    if (new TextEncoder().encode(html).byteLength > MAX_HTML_BYTES) {
      return Response.json(
        { error: '网页源码超过 5 MB，暂时无法导入' },
        { status: 413 },
      );
    }

    return Response.json(
      {
        html,
        sourceUrl: response.url || target.toString(),
        contentType: response.headers.get('content-type') || '',
      },
      { headers: { 'cache-control': 'no-store' } },
    );
  } catch (error) {
    const message = error instanceof Error && error.name === 'AbortError'
      ? '网页加载超时（超过 15 秒）'
      : '无法读取这个网页，请检查链接是否可访问';
    return Response.json({ error: message }, { status: 502 });
  } finally {
    clearTimeout(timeout);
  }
}
