import { describe, expect, it } from 'vitest';
import { analyzeResponsive, generateAdaptiveCSS } from '@/lib/responsive/adaptive';
import type { PageSnapshot } from '@/lib/snapshot/dom-snapshot';

/**
 * Build a synthetic multi-viewport snapshot. The caller supplies per-node
 * geometry for desktop (1440) and mobile (375).
 */
function snapshot(
  nodes: {
    id: string;
    tag: string;
    attrs?: Record<string, string>;
    parentId?: string;
    childIds?: string[];
    desktop: { x: number; y: number; width: number; height: number };
    mobile: { x: number; y: number; width: number; height: number };
    /** Desktop computed styles used by the analyzer. */
    display?: string;
    gridTemplateColumns?: string;
    flexWrap?: string;
    width?: string;
  }[],
): PageSnapshot {
  const domNodes = new Map(
    nodes.map((n) => [
      n.id,
      {
        vastId: n.id,
        tagName: n.tag,
        nodeType: 1,
        attributes: n.attrs ?? {},
        childVastIds: n.childIds ?? [],
        parentVastId: n.parentId,
      },
    ]),
  );
  const computedStyles = new Map(
    nodes.map((n) => [
      n.id,
      {
        vastId: n.id,
        display: n.display ?? 'block',
        position: 'static',
        gridTemplateColumns: n.gridTemplateColumns,
        width: 0,
        height: 0,
        margin: { top: 0, right: 0, bottom: 0, left: 0 },
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
        border: { top: 0, right: 0, bottom: 0, left: 0 },
        fontFamily: '',
        fontSize: 16,
        fontWeight: 400,
        lineHeight: 1,
        color: '',
        backgroundColor: '',
        opacity: 1,
        transform: 'none',
        zIndex: 0,
        overflow: 'visible',
        boxSizing: 'content-box',
        raw: {
          'grid-template-columns': n.gridTemplateColumns ?? 'none',
          'flex-wrap': n.flexWrap ?? 'wrap',
          width: n.width ?? '',
        },
      },
    ]),
  );
  const makeLayouts = (key: 'desktop' | 'mobile') =>
    new Map(
      nodes.map((n) => [
        n.id,
        {
          vastId: n.id,
          viewport: key,
          boundingBox: n[key],
          paddingBox: n[key],
          borderBox: n[key],
          marginBox: n[key],
          stackingContext: false,
          formattingContext: (n.display === 'grid' ? 'grid' : n.display === 'flex' ? 'flex' : 'block') as 'block' | 'flex' | 'grid' | 'none',
        },
      ]),
    );
  return {
    id: 'test',
    timestamp: new Date(),
    sourceHash: 'test',
    domNodes,
    rootVastId: 'v0',
    cssRules: [],
    computedStyles,
    layouts: new Map([
      ['desktop', makeLayouts('desktop')],
      ['mobile', makeLayouts('mobile')],
    ]),
    assets: [],
  };
}

describe('analyzeResponsive', () => {
  it('collapses an overflowing multi-column grid at mobile', () => {
    const snap = snapshot([
      {
        id: 'v0', tag: 'body', display: 'block',
        childIds: ['v1'],
        desktop: { x: 0, y: 0, width: 1440, height: 800 },
        mobile: { x: 0, y: 0, width: 375, height: 2400 },
      },
      {
        id: 'v1', tag: 'div', display: 'grid', gridTemplateColumns: '360px 360px 360px',
        parentId: 'v0', attrs: { class: 'grid' },
        desktop: { x: 0, y: 0, width: 1200, height: 600 },
        mobile: { x: 0, y: 0, width: 1200, height: 1800 }, // overflows 375
      },
    ]);
    const fixes = analyzeResponsive(snap);
    const gridFix = fixes.find((f) => f.nodeId === 'v1');
    expect(gridFix).toBeDefined();
    expect(gridFix!.kind).toBe('grid-stack');
    expect(gridFix!.selector).toBe('.grid.grid');
    expect(gridFix!.rule).toContain('grid-template-columns');
  });

  it('flags overflowing media and fixed-width containers', () => {
    const snap = snapshot([
      {
        id: 'v0', tag: 'body', childIds: ['v1', 'v2'],
        desktop: { x: 0, y: 0, width: 1440, height: 800 },
        mobile: { x: 0, y: 0, width: 375, height: 1200 },
      },
      {
        id: 'v1', tag: 'img', parentId: 'v0',
        desktop: { x: 0, y: 0, width: 640, height: 360 },
        mobile: { x: 0, y: 0, width: 640, height: 360 }, // overflows
      },
      {
        id: 'v2', tag: 'div', parentId: 'v0', width: '900px',
        desktop: { x: 0, y: 400, width: 900, height: 100 },
        mobile: { x: 0, y: 400, width: 900, height: 100 }, // overflows
      },
    ]);
    const fixes = analyzeResponsive(snap);
    expect(fixes.find((f) => f.nodeId === 'v1')?.kind).toBe('media-fit');
    expect(fixes.find((f) => f.nodeId === 'v2')?.kind).toBe('fluid-width');
  });

  it('generates a generated class when the element has no stable selector', () => {
    const snap = snapshot([
      {
        id: 'v0', tag: 'body', childIds: ['v1'],
        desktop: { x: 0, y: 0, width: 1440, height: 800 },
        mobile: { x: 0, y: 0, width: 375, height: 1200 },
      },
      {
        id: 'v1', tag: 'table', parentId: 'v0',
        desktop: { x: 0, y: 0, width: 800, height: 200 },
        mobile: { x: 0, y: 0, width: 800, height: 200 },
      },
    ]);
    const fixes = analyzeResponsive(snap);
    const fix = fixes.find((f) => f.nodeId === 'v1');
    expect(fix).toBeDefined();
    expect(fix!.generatedClass).toMatch(/^peach-a\d+$/);
    expect(fix!.selector).toBe(`.${fix!.generatedClass}.${fix!.generatedClass}`);
  });

  it('does not fix elements that already reflow', () => {
    const snap = snapshot([
      {
        id: 'v0', tag: 'body', childIds: ['v1'],
        desktop: { x: 0, y: 0, width: 1440, height: 800 },
        mobile: { x: 0, y: 0, width: 375, height: 400 },
      },
      {
        id: 'v1', tag: 'div', parentId: 'v0',
        desktop: { x: 0, y: 0, width: 1200, height: 100 },
        mobile: { x: 0, y: 0, width: 351, height: 300 }, // fits
      },
    ]);
    expect(analyzeResponsive(snap)).toEqual([]);
  });
});

describe('generateAdaptiveCSS', () => {
  it('wraps fixes in a max-width media query plus baseline rules', () => {
    const css = generateAdaptiveCSS([
      {
        nodeId: 'v1',
        kind: 'grid-stack',
        selector: '.grid.grid',
        rule: 'grid-template-columns: minmax(0, 1fr); width: auto; max-width: 100%;',
        reason: 'test',
      },
    ]);
    expect(css).toContain('img, video, canvas, svg, picture, table');
    expect(css).toContain('@media (max-width: 767px)');
    expect(css).toContain('.grid.grid {');
  });
});
