import { expect, test } from '@playwright/test';

/**
 * Peach editor regression suite.
 *
 * Covers the production-blocking flows:
 *   1. URL import (sanitized, script-free) → editable canvas.
 *   2. Responsive auto-fit: a fixed-width desktop grid genuinely reflows at
 *      the 375px mobile preview instead of clipping.
 *   3. Self-contained export: the exported HTML holds no external references
 *      for reachable assets.
 *   4. Editing round-trip: text edit + undo.
 */

const FIXTURE_ORIGIN = 'http://localhost:3123';

/** Open the URL tab of the import panel and import a fixture page. */
async function importUrl(page: import('@playwright/test').Page, path: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: '网页链接' }).click();
  await page.getByPlaceholder('https://example.com/page').fill(`${FIXTURE_ORIGIN}${path}`);
  await page.getByRole('button', { name: '导入网页并开始编辑' }).click();
}

test.describe('URL import', () => {
  test('imports a page and renders it in the editor canvas', async ({ page }) => {
    await importUrl(page, '/desktop-grid.html');

    // Editor shell appears with the source name in the header.
    await expect(page.getByText('desktop-grid.html').first()).toBeVisible({ timeout: 30_000 });

    // The iframe canvas renders the imported page.
    const frame = page.frameLocator('iframe[title="Peach Editor Canvas"]');
    await expect(frame.locator('h1')).toHaveText('Peach 适配测试页');

    // Scripts never enter the payload — the page is safe by construction.
    const frameDoc = await page.evaluate(() => {
      const iframe = document.querySelector('iframe[title="Peach Editor Canvas"]') as HTMLIFrameElement;
      return iframe?.contentDocument?.documentElement.outerHTML ?? '';
    });
    expect(frameDoc).not.toContain('<script');
  });

  test('sanitizes hostile HTML from the fixture origin', async ({ page }) => {
    await importUrl(page, '/hostile.html');

    const frame = page.frameLocator('iframe[title="Peach Editor Canvas"]');
    await expect(frame.locator('img')).toBeVisible({ timeout: 30_000 });

    const frameDoc = await page.evaluate(() => {
      const iframe = document.querySelector('iframe[title="Peach Editor Canvas"]') as HTMLIFrameElement;
      return iframe?.contentDocument?.documentElement.outerHTML ?? '';
    });
    expect(frameDoc).not.toContain('<script');
    expect(frameDoc).not.toContain('javascript:');
    expect(frameDoc).not.toContain('expression(');
    expect(frameDoc).not.toContain('foreignObject');
  });
});

test.describe('Responsive auto-fit', () => {
  test('a fixed-width desktop grid truly reflows at the mobile preview', async ({ page }) => {
    await importUrl(page, '/desktop-grid.html');

    // Wait for the adaptive pass to finish — the badge appears in the header.
    await expect(page.getByText(/已适配移动端/)).toBeVisible({ timeout: 30_000 });

    // Desktop preview: the grid lays out in three columns, no overflow.
    const desktopOverflow = await page.evaluate(() => {
      const iframe = document.querySelector('iframe[title="Peach Editor Canvas"]') as HTMLIFrameElement;
      const doc = iframe.contentDocument!;
      const card = doc.querySelector('.card')!;
      const cards = doc.querySelectorAll('.card');
      const first = cards[0].getBoundingClientRect();
      const second = cards[1].getBoundingClientRect();
      return { sideBySide: second.left > first.right - 1, cardWidth: card.getBoundingClientRect().width };
    });
    expect(desktopOverflow.sideBySide).toBe(true);

    // Switch to the mobile preview.
    await page.getByTitle('移动端预览', { exact: true }).click();

    // Wait for the iframe to actually reach 375px and the grid to reflow
    // (the resize + settle is asynchronous).
    await page.waitForFunction(() => {
      const iframe = document.querySelector('iframe[title="Peach Editor Canvas"]') as HTMLIFrameElement | null;
      const doc = iframe?.contentDocument;
      if (!doc || doc.documentElement.clientWidth !== 375) return false;
      const cards = doc.querySelectorAll('.card');
      if (cards.length < 2) return false;
      const a = cards[0].getBoundingClientRect();
      const b = cards[1].getBoundingClientRect();
      return b.top >= a.bottom - 1;
    });

    // The 375px preview must show a genuinely reflowed single column:
    // no horizontal scroll, cards stacked, all content within the viewport.
    const mobile = await page.evaluate(() => {
      const iframe = document.querySelector('iframe[title="Peach Editor Canvas"]') as HTMLIFrameElement;
      const doc = iframe.contentDocument!;
      const cards = Array.from(doc.querySelectorAll('.card'));
      const first = cards[0].getBoundingClientRect();
      const second = cards[1].getBoundingClientRect();
      return {
        viewportWidth: doc.documentElement.clientWidth,
        stacked: second.top >= first.bottom - 1,
        maxRight: Math.max(
          ...Array.from(doc.querySelectorAll('body *')).map((el) =>
            el.getBoundingClientRect().right,
          ),
        ),
        hasAdaptiveStyle: Boolean(doc.getElementById('peach-adaptive')),
      };
    });
    expect(mobile.viewportWidth).toBe(375);
    expect(mobile.stacked).toBe(true);
    expect(mobile.maxRight).toBeLessThanOrEqual(375 + 1);
    expect(mobile.hasAdaptiveStyle).toBe(true);
  });
});

test.describe('Export', () => {
  test('exports a self-contained page: stylesheet and images inlined', async ({ page, request }) => {
    // Import the fixture page.
    await importUrl(page, '/desktop-grid.html');
    await expect(page.getByText('desktop-grid.html').first()).toBeVisible({ timeout: 30_000 });

    // Capture the exported HTML by calling the export endpoint with the
    // editor's live DOM (what the 导出 button posts).
    const exportPayload = await page.evaluate(() => {
      const iframe = document.querySelector('iframe[title="Peach Editor Canvas"]') as HTMLIFrameElement;
      const clone = iframe.contentDocument!.documentElement.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('[data-vast-id]').forEach((el) => el.removeAttribute('data-vast-id'));
      return '<!DOCTYPE html>\n' + clone.outerHTML;
    });

    const response = await request.post('/api/export', {
      data: { html: exportPayload, sourceUrl: `${FIXTURE_ORIGIN}/desktop-grid.html` },
    });
    expect(response.ok()).toBe(true);
    const payload = await response.json();
    const html = payload.html as string;

    // Self-containment: no external stylesheet link, no external image refs
    // pointing back at the fixture origin.
    expect(html).not.toContain('<link');
    expect(html).not.toContain(`${FIXTURE_ORIGIN}`);
    expect(html).not.toContain('data-vast-id');
    expect(html).toContain('data:image/png;base64');
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
  });

  test('keeps unfetchable resources as absolute URLs with a warning (fail-open)', async ({ request }) => {
    // The e2e dev server runs with PEACH_ALLOW_PRIVATE=1 (fixture imports),
    // so this exercises the other fail-open path: a resource that cannot be
    // fetched (closed port) stays in the export as an absolute URL with a
    // warning — the export never hangs and never fails wholesale. The
    // private-IP block itself is unit-tested in safe-fetch.test.ts.
    const response = await request.post('/api/export', {
      data: {
        html: '<!DOCTYPE html><html><body><img src="http://127.0.0.1:59999/closed.png"></body></html>',
        sourceUrl: `${FIXTURE_ORIGIN}/page`,
      },
    });
    const payload = await response.json();
    expect(payload.html).toContain('http://127.0.0.1:59999/closed.png');
    expect(payload.warnings.length).toBeGreaterThan(0);
  });
});

test.describe('Editing round-trip', () => {
  test('inline text edit commits and undo restores', async ({ page }) => {
    await importUrl(page, '/desktop-grid.html');

    const frame = page.frameLocator('iframe[title="Peach Editor Canvas"]');
    const heading = frame.locator('h2').first();
    await expect(heading).toHaveText('卡片一');

    // Double-click to edit, type, Enter to commit.
    await heading.dblclick();
    await frame.locator('h2[contenteditable="true"]').first().fill('新标题');
    await frame.locator('h2[contenteditable="true"]').first().press('Enter');
    await expect(frame.locator('h2').first()).toHaveText('新标题');

    // Undo restores the original text.
    await page.getByTitle('撤销 (⌘Z)').click();
    await expect(frame.locator('h2').first()).toHaveText('卡片一');
  });
});
