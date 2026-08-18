import { describe, expect, it } from 'vitest';
import { sanitizeCssText, sanitizeHtml } from '@/lib/importer/sanitize';
import { parseFullDocument } from '@/lib/importer/html-importer';

describe('sanitizeCssText', () => {
  it('drops legacy execution vectors', () => {
    const css = [
      'body { color: red; }',
      '.a { width: expression(document.body.clientWidth); }',
      '.b { behavior: url(xss.htc); }',
      '.c { -moz-binding: url(binding.xml); }',
      '.d { margin: 0; }',
    ].join('\n');
    const out = sanitizeCssText(css);
    expect(out).toContain('color: red');
    expect(out).not.toContain('expression');
    expect(out).not.toContain('behavior');
    expect(out).not.toContain('-moz-binding');
    expect(out).toContain('margin: 0');
  });

  it('neutralizes executable url() payloads', () => {
    const css = 'body { background: url("javascript:alert(1)"); } .x { cursor: url(vbscript:evil); } .y { background-image: url(#frag); } .z { background: url(data:text/html,<svg onload=alert(1)>); }';
    const out = sanitizeCssText(css);
    expect(out).not.toContain('javascript:');
    expect(out).not.toContain('vbscript:');
    expect(out).not.toContain('text/html');
    expect(out).toContain('url(#frag)');
  });

  it('keeps normal urls untouched', () => {
    const css = 'body { background-image: url("/images/bg.png"); }';
    expect(sanitizeCssText(css)).toBe(css);
  });
});

describe('sanitizeHtml (full document)', () => {
  it('strips scripts, SVG hazards and hostile attributes', () => {
    const html = `<!DOCTYPE html><html><head><style>
      .a { width: expression(1); }
    </style></head><body>
      <script>alert(1)</script>
      <svg xmlns="http://www.w3.org/2000/svg">
        <script>alert(2)</script>
        <a xlink:href="javascript:alert(3)"></a>
        <foreignObject><div>bad</div></foreignObject>
        <set attributeName="href" to="javascript:alert(4)" />
      </svg>
      <div onclick="alert(5)">x</div>
    </body></html>`;
    const result = sanitizeHtml(html);
    expect(result.html).not.toContain('<script');
    expect(result.html).not.toContain('foreignObject');
    expect(result.html).not.toContain('javascript:');
    expect(result.html).not.toContain('expression');
    expect(result.html).toContain('<svg');
  });
});

describe('parseFullDocument (importer integration)', () => {
  it('strips scripts and inline JS, warns about them', () => {
    const result = parseFullDocument(
      `<!DOCTYPE html><html><head><title>T</title><script src="app.js"></script></head><body>
        <div onclick="evil()">a</div>
        <a href="javascript:void(0)">link</a>
        <svg xmlns="http://www.w3.org/2000/svg"><a xlink:href="javascript:x()"/></svg>
      </body></html>`,
    );
    expect(result.bodyHTML).not.toContain('onclick');
    expect(result.bodyHTML).not.toContain('javascript:');
    expect(result.scriptsStripped).toBe(1);
    expect(result.warnings.some((w) => w.includes('script'))).toBe(true);
  });

  it('injects stable data-vast-id into every element', () => {
    const result = parseFullDocument('<body><div><p>a</p></div><span>b</span></body>');
    expect(result.bodyHTML).toContain('data-vast-id="v0"');
    expect(result.bodyHTML).toContain('data-vast-id="v3"');
    expect(result.nodeCount).toBe(4); // body, div, p, span
  });

  it('injects a <base> from baseUrl when the page has none', () => {
    const result = parseFullDocument('<body><img src="img/a.png"></body>', {
      baseUrl: 'https://example.com/site/page',
    });
    expect(result.headHTML).toContain('<base href="https://example.com/site/page">');
  });
});
