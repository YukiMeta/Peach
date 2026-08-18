import { describe, expect, it } from 'vitest';
import {
  resolveAgainst,
  rewriteCssText,
  rewriteHtml,
  extractBaseHref,
} from '@/lib/exporter/inliner';
import type { ResolvedResource, ResourceKind } from '@/lib/exporter/inliner';

/** Resolver that fakes every fetch as a tiny red PNG data URI. */
function fakeResolver(): (url: string, kind: ResourceKind) => Promise<ResolvedResource | null> {
  const cssTexts: Record<string, string> = {
    'https://cdn.example.com/theme.css': 'body { color: red; }',
    'https://cdn.example.com/css/nested.css': 'h1 { font-weight: bold; }',
  };
  return async (url, kind) => {
    if (kind === 'css' && cssTexts[url]) {
      return { cssText: cssTexts[url] };
    }
    if (kind === 'font' && /\.woff2/.test(url)) {
      return { dataUri: 'data:font/woff2;base64,Zm9udA==' };
    }
    if (kind === 'image' || kind === 'other') {
      return { dataUri: 'data:image/png;base64,iVBORw0KGgo=' };
    }
    return null;
  };
}

describe('resolveAgainst', () => {
  it('resolves relative and protocol-relative URLs', () => {
    expect(resolveAgainst('/img/a.png', 'https://example.com/sub/page')).toBe('https://example.com/img/a.png');
    expect(resolveAgainst('img/a.png', 'https://example.com/sub/page')).toBe('https://example.com/sub/img/a.png');
    expect(resolveAgainst('//cdn.example.com/x.css', 'https://example.com/')).toBe('https://cdn.example.com/x.css');
  });

  it('skips non-fetchable schemes and fragments', () => {
    expect(resolveAgainst('data:image/png;base64,xx', 'https://e.com')).toBeNull();
    expect(resolveAgainst('javascript:alert(1)', 'https://e.com')).toBeNull();
    expect(resolveAgainst('#frag', 'https://e.com')).toBeNull();
    expect(resolveAgainst('mailto:x@y.com', 'https://e.com')).toBeNull();
  });

  it('strips hash fragments', () => {
    expect(resolveAgainst('a.png#v1', 'https://e.com/p/')).toBe('https://e.com/p/a.png');
  });
});

describe('rewriteCssText', () => {
  it('rewrites url() against the CSS base and inlines @import', async () => {
    const warnings: string[] = [];
    const css = [
      '@import url("nested.css");',
      '.a { background: url(../img/bg.png); }',
      '@font-face { src: url(fonts/f.woff2); }',
      '.b { background: url(#svg-frag); }',
    ].join('\n');
    const out = await rewriteCssText(
      css,
      'https://cdn.example.com/css/main.css',
      fakeResolver(),
      'test',
      warnings,
    );
    // @import inlined (resolved against the CSS file URL)
    expect(out).toContain('font-weight: bold');
    expect(out).not.toContain('@import');
    // url() rewritten against the CSS file URL
    expect(out).toContain('url("data:image/png;base64');
    // font url() rewritten
    expect(out).toContain('data:font/woff2');
    // fragment untouched
    expect(out).toContain('url(#svg-frag)');
  });

  it('drops unfetchable @imports with a warning', async () => {
    const warnings: string[] = [];
    const out = await rewriteCssText(
      '@import url("https://blocked.example.com/x.css");\nbody { color: black; }',
      'https://example.com/',
      fakeResolver(),
      'test',
      warnings,
    );
    expect(out).not.toContain('@import');
    expect(out).toContain('color: black');
    expect(warnings.some((w) => w.includes('blocked.example.com'))).toBe(true);
  });
});

describe('rewriteHtml', () => {
  it('inlines stylesheets, images, favicons and strips editor artifacts', async () => {
    const html = [
      '<!DOCTYPE html><html><head>',
      '<link rel="stylesheet" href="https://cdn.example.com/theme.css">',
      '<link rel="icon" href="/favicon.png">',
      '</head><body>',
      '<img src="hero.png" data-vast-id="v1" data-peach-highlight="1" contenteditable="true">',
      '<img srcset="a.png 1x, b.png 2x" data-vast-id="v2">',
      '<div style="background-image: url(\'bg.png\')">x</div>',
      '<style>.s { background: url(bg2.png); }</style>',
      '</body></html>',
    ].join('');
    const result = await rewriteHtml(html, {
      baseUrl: 'https://example.com/page',
      resolve: fakeResolver(),
    });

    // Stylesheet became inline <style>; the <link> is gone.
    expect(result.html).not.toContain('<link rel="stylesheet"');
    expect(result.html).toContain('<style>body { color: red; }</style>');
    // Editor artifacts stripped.
    expect(result.html).not.toContain('data-vast-id');
    expect(result.html).not.toContain('data-peach-highlight');
    expect(result.html).not.toContain('contenteditable');
    // Images and favicon inlined.
    expect(result.html).toContain('src="data:image/png;base64');
    expect(result.html).toContain('href="data:image/png;base64');
    // srcset candidates rewritten.
    expect(result.html).not.toContain('a.png');
    expect(result.html).toContain('1x');
    // Inline style + <style> url() rewritten.
    expect(result.html).not.toContain("url('bg.png')");
    expect(result.html).not.toContain('bg2.png');
    // Starts with a doctype.
    expect(result.html.startsWith('<!DOCTYPE html>')).toBe(true);
  });

  it('keeps unfetchable external URLs with a warning', async () => {
    const result = await rewriteHtml('<html><body><img src="https://private.example.com/x.png"></body></html>', {
      baseUrl: 'https://example.com/',
      resolve: async () => null,
    });
    expect(result.html).toContain('https://private.example.com/x.png');
    expect(result.warnings.length).toBeGreaterThan(0);
  });
});

describe('extractBaseHref', () => {
  it('reads the <base> tag', () => {
    const html = '<html><head><base href="https://example.com/site/"></head><body></body></html>';
    expect(extractBaseHref(html)).toBe('https://example.com/site/');
  });

  it('returns null without a base', () => {
    expect(extractBaseHref('<html><body></body></html>')).toBeNull();
  });
});
