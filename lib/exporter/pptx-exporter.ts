'use client';

export interface PptxExportResult {
  slideCount: number;
  elementCount: number;
  filename: string;
}

const SLIDE_W_IN = 13.333;
const SLIDE_H_IN = 7.5;

function parseRgba(input: string | null | undefined): { hex: string; alpha: number } | null {
  if (!input) return null;
  const s = input.trim().toLowerCase();
  if (!s || s === 'transparent' || s === 'none') return null;

  const rgbaMatch = s.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+%?))?\s*\)/);
  if (rgbaMatch) {
    const r = Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[1]))));
    const g = Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[2]))));
    const b = Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[3]))));
    let a = 1;
    if (rgbaMatch[4] !== undefined) {
      a = rgbaMatch[4].endsWith('%') ? parseFloat(rgbaMatch[4]) / 100 : parseFloat(rgbaMatch[4]);
    }
    if (a <= 0.01) return null;
    const hex = [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('').toUpperCase();
    return { hex, alpha: Math.max(0, Math.min(1, a)) };
  }

  const hexMatch = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hexMatch) {
    const raw = hexMatch[1];
    const hex =
      raw.length === 3
        ? raw.split('').map((c) => c + c).join('').toUpperCase()
        : raw.toUpperCase();
    return { hex, alpha: 1 };
  }

  return null;
}

function hasCjk(text: string): boolean {
  return /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(text);
}

function pickFontFace(computedFamily: string, text: string): string {
  if (hasCjk(text)) return 'Microsoft YaHei';
  const first = (computedFamily || '')
    .split(',')[0]
    ?.replace(/['"]/g, '')
    .trim();
  if (!first || /system-ui|-apple-system|blinkmacsystemfont|sans-serif/i.test(first)) {
    return 'Arial';
  }
  if (/monospace|sfmono|menlo|consolas|courier/i.test(first)) {
    return 'Courier New';
  }
  if (/georgia|times|serif/i.test(first)) {
    return 'Georgia';
  }
  return first;
}

async function imageToDataUrl(img: HTMLImageElement): Promise<string | null> {
  const src = img.currentSrc || img.src || '';
  if (!src) return null;
  if (src.startsWith('data:image/png') || src.startsWith('data:image/jpeg') || src.startsWith('data:image/gif')) {
    return src;
  }
  try {
    const w = img.naturalWidth || Math.max(1, Math.round(img.getBoundingClientRect().width));
    const h = img.naturalHeight || Math.max(1, Math.round(img.getBoundingClientRect().height));
    if (w <= 0 || h <= 0) return null;
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(w, 1600);
    canvas.height = Math.round((canvas.width / w) * h);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

async function svgToDataUrl(svg: SVGSVGElement, rect: DOMRect): Promise<string | null> {
  try {
    const w = Math.max(16, Math.round(rect.width));
    const h = Math.max(16, Math.round(rect.height));
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(w));
    clone.setAttribute('height', String(h));
    const serialized = new XMLSerializer().serializeToString(clone);
    const blob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = url;
      });
      const scale = 2;
      const canvas = document.createElement('canvas');
      canvas.width = Math.min(w * scale, 1600);
      canvas.height = Math.round((canvas.width / w) * h);
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/png');
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
}

interface SlideRegion {
  root: Element;
  left: number;
  top: number;
  width: number;
  height: number;
  bgHex: string;
}

function detectSlideRegions(doc: Document, win: Window): SlideRegion[] {
  const body = doc.body;
  const bodyStyle = win.getComputedStyle(body);
  const docBg = parseRgba(bodyStyle.backgroundColor)?.hex || 'FFFFFF';

  const scrollX = win.scrollX || 0;
  const scrollY = win.scrollY || 0;

  const explicitSelectors = [
    '[data-slide]',
    '.slide',
    '.slides > section',
    'section.slide',
    '.ppt-slide',
  ];

  for (const sel of explicitSelectors) {
    const found = Array.from(doc.querySelectorAll(sel)).filter((el) => {
      const st = win.getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return st.display !== 'none' && st.visibility !== 'hidden' && r.width >= 240 && r.height >= 160;
    });
    if (found.length >= 1) {
      return found.map((el) => {
        const r = el.getBoundingClientRect();
        const st = win.getComputedStyle(el);
        const bgHex = parseRgba(st.backgroundColor)?.hex || docBg;
        return {
          root: el,
          left: r.left + scrollX,
          top: r.top + scrollY,
          width: r.width,
          height: r.height,
          bgHex,
        };
      });
    }
  }

  // Try semantic top-level <section> blocks if there are multiple substantial sections
  const sections = Array.from(doc.querySelectorAll('section')).filter((el) => {
    if (el.parentElement?.closest('section')) return false;
    const st = win.getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return st.display !== 'none' && st.visibility !== 'hidden' && r.width >= 320 && r.height >= 200;
  });

  if (sections.length >= 2 && sections.length <= 24) {
    return sections.map((el) => {
      const r = el.getBoundingClientRect();
      const st = win.getComputedStyle(el);
      const bgHex = parseRgba(st.backgroundColor)?.hex || docBg;
      return {
        root: el,
        left: r.left + scrollX,
        top: r.top + scrollY,
        width: r.width,
        height: r.height,
        bgHex,
      };
    });
  }

  // Fallback: paginate the full rendered page cleanly into 16:9 slide slices
  const fullW = Math.max(doc.documentElement.scrollWidth, body.scrollWidth, win.innerWidth || 1280);
  const fullH = Math.max(doc.documentElement.scrollHeight, body.scrollHeight, win.innerHeight || 720);
  const sliceH = Math.max(540, Math.round(fullW * (SLIDE_H_IN / SLIDE_W_IN)));
  const count = Math.min(20, Math.max(1, Math.ceil(fullH / sliceH)));

  const regions: SlideRegion[] = [];
  for (let i = 0; i < count; i++) {
    regions.push({
      root: body,
      left: 0,
      top: i * sliceH,
      width: fullW,
      height: sliceH,
      bgHex: docBg,
    });
  }
  return regions;
}

function isVisible(el: Element, win: Window): boolean {
  const st = win.getComputedStyle(el);
  if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) <= 0.02) {
    return false;
  }
  const r = el.getBoundingClientRect();
  return r.width > 1 && r.height > 1;
}

function hasDirectText(el: Element): boolean {
  for (let i = 0; i < el.childNodes.length; i++) {
    const n = el.childNodes[i];
    if (n.nodeType === Node.TEXT_NODE && (n.textContent || '').trim().length > 0) {
      return true;
    }
  }
  return false;
}

function isLeafTextContainer(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (['script', 'style', 'noscript', 'svg', 'img', 'video', 'canvas', 'iframe', 'table'].includes(tag)) {
    return false;
  }
  const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
  if (!text) return false;

  // Inline-only children (e.g. h1 with <span>/<em>/<strong>) should be exported as one cohesive text box
  const blockChildren = Array.from(el.children).filter((child) => {
    const ct = child.tagName.toLowerCase();
    return !['span', 'strong', 'b', 'em', 'i', 'u', 'code', 'small', 'mark', 'br', 'sup', 'sub', 'a'].includes(ct);
  });

  if (blockChildren.length === 0) {
    return true;
  }

  // If it has direct text alongside block children, export only direct text if substantial
  return hasDirectText(el);
}

/**
 * Exports the live rendered Peach iframe document into a natively editable
 * 16:9 PowerPoint (.pptx) deck directly in the browser.
 */
export async function exportDocumentToPptx(
  doc: Document,
  sourceName: string,
): Promise<PptxExportResult> {
  const win = doc.defaultView;
  if (!win || !doc.body) {
    throw new Error('Canvas document is not ready for PPTX export.');
  }

  const pptxMod = await import('pptxgenjs');
  const PptxGenJS = pptxMod.default ?? (pptxMod as unknown as new () => import('pptxgenjs').default);
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.author = 'Peach Visual Editor';
  pptx.title = doc.title || sourceName || 'Peach Presentation';

  const regions = detectSlideRegions(doc, win);
  const scrollX = win.scrollX || 0;
  const scrollY = win.scrollY || 0;

  let totalElements = 0;

  for (const region of regions) {
    const slide = pptx.addSlide();
    slide.background = { color: region.bgHex };

    // Map region pixels to 13.333" x 7.5" proportionally while preserving aspect ratio
    const padX = region.root === doc.body ? 0 : 0.25;
    const padY = region.root === doc.body ? 0 : 0.2;
    const availW = SLIDE_W_IN - padX * 2;
    const availH = SLIDE_H_IN - padY * 2;
    const scaleX = availW / Math.max(1, region.width);
    const scaleY = availH / Math.max(1, region.height);
    const scale = Math.min(scaleX, scaleY);
    const offsetX = padX + (availW - region.width * scale) / 2;
    const offsetY = padY + (availH - region.height * scale) / 2;

    const toBox = (r: DOMRect) => {
      const rx = r.left + scrollX - region.left;
      const ry = r.top + scrollY - region.top;
      return {
        x: Math.max(0, offsetX + rx * scale),
        y: Math.max(0, offsetY + ry * scale),
        w: Math.max(0.15, r.width * scale),
        h: Math.max(0.15, r.height * scale),
      };
    };

    const inRegion = (r: DOMRect) => {
      const cy = r.top + scrollY + r.height / 2;
      const cx = r.left + scrollX + r.width / 2;
      return (
        cy >= region.top - 4 &&
        cy <= region.top + region.height + 4 &&
        cx >= region.left - 4 &&
        cx <= region.left + region.width + 4
      );
    };

    const skippedTextRoots = new Set<Element>();
    const walker = doc.createTreeWalker(region.root, NodeFilter.SHOW_ELEMENT);
    const elements: Element[] = [];
    let current = walker.nextNode();
    while (current) {
      elements.push(current as Element);
      current = walker.nextNode();
    }

    // Pass 1: Background shapes (cards, pills, buttons, panels)
    for (const el of elements) {
      if (el.hasAttribute('data-peach-highlight')) continue;
      if (el.closest('svg, table')) continue;
      if (!isVisible(el, win)) continue;

      const r = el.getBoundingClientRect();
      if (!inRegion(r)) continue;
      if (r.width > region.width * 0.98 && r.height > region.height * 0.98) continue;

      const st = win.getComputedStyle(el);
      const fill = parseRgba(st.backgroundColor);
      const borderW = parseFloat(st.borderTopWidth) || 0;
      const borderColor = borderW > 0 && st.borderTopStyle !== 'none' ? parseRgba(st.borderTopColor) : null;

      if (!fill && !borderColor) continue;
      if (fill && fill.hex === region.bgHex && !borderColor) continue;

      const box = toBox(r);
      const radiusPx = parseFloat(st.borderTopLeftRadius) || 0;
      const shapeType = radiusPx >= 4 ? pptx.ShapeType.roundRect : pptx.ShapeType.rect;
      const shapeOpts: Record<string, unknown> = {
        x: box.x,
        y: box.y,
        w: Math.min(SLIDE_W_IN - box.x, box.w),
        h: Math.min(SLIDE_H_IN - box.y, box.h),
      };

      if (fill) {
        shapeOpts.fill = {
          color: fill.hex,
          transparency: Math.round((1 - fill.alpha) * 100),
        };
      } else {
        shapeOpts.fill = { color: region.bgHex, transparency: 100 };
      }

      if (borderColor) {
        shapeOpts.line = {
          color: borderColor.hex,
          width: Math.max(0.5, Math.min(3, borderW * 0.75)),
          transparency: Math.round((1 - borderColor.alpha) * 100),
        };
      } else {
        shapeOpts.line = { width: 0, transparency: 100 };
      }

      if (radiusPx >= 4) {
        const minSide = Math.max(1, Math.min(r.width, r.height));
        shapeOpts.rectRadius = Math.min(0.45, Math.max(0.04, (radiusPx / minSide) * 0.6));
      }

      slide.addShape(shapeType, shapeOpts);
      totalElements++;
    }

    // Pass 2: Tables, Images, SVGs, and Editable Text
    for (const el of elements) {
      if (el.hasAttribute('data-peach-highlight')) continue;
      if (!isVisible(el, win)) continue;
      if (Array.from(skippedTextRoots).some((root) => root.contains(el))) continue;

      const tag = el.tagName.toLowerCase();
      const r = el.getBoundingClientRect();
      if (!inRegion(r)) continue;

      if (tag === 'table') {
        const rows = Array.from(el.querySelectorAll('tr'));
        if (rows.length > 0) {
          const tableData = rows.map((tr) =>
            Array.from(tr.querySelectorAll('th, td')).map((cell) => {
              const cst = win.getComputedStyle(cell);
              const cFill = parseRgba(cst.backgroundColor);
              const cColor = parseRgba(cst.color);
              const cellText = (cell.textContent || '').replace(/\s+/g, ' ').trim();
              return {
                text: cellText,
                options: {
                  bold: cell.tagName.toLowerCase() === 'th' || Number(cst.fontWeight) >= 600,
                  fontSize: Math.max(8, Math.min(18, Math.round(parseFloat(cst.fontSize || '13') * 0.75 * scale * 96 / 72))),
                  color: cColor?.hex || '1A1A1A',
                  fill: cFill ? { color: cFill.hex } : undefined,
                  fontFace: pickFontFace(cst.fontFamily, cellText),
                  valign: 'middle' as const,
                },
              };
            }),
          );
          const box = toBox(r);
          slide.addTable(tableData, {
            x: box.x,
            y: box.y,
            w: Math.min(SLIDE_W_IN - box.x, box.w),
            border: { type: 'solid', pt: 0.5, color: 'D1D5DB' },
            margin: 4,
          });
          skippedTextRoots.add(el);
          totalElements++;
        }
        continue;
      }

      if (tag === 'img') {
        const dataUrl = await imageToDataUrl(el as HTMLImageElement);
        if (dataUrl) {
          const box = toBox(r);
          slide.addImage({
            data: dataUrl,
            x: box.x,
            y: box.y,
            w: Math.min(SLIDE_W_IN - box.x, box.w),
            h: Math.min(SLIDE_H_IN - box.y, box.h),
          });
          totalElements++;
        }
        continue;
      }

      if (tag === 'svg' && !el.parentElement?.closest('svg')) {
        if (r.width >= 14 && r.height >= 14) {
          const dataUrl = await svgToDataUrl(el as SVGSVGElement, r);
          if (dataUrl) {
            const box = toBox(r);
            slide.addImage({
              data: dataUrl,
              x: box.x,
              y: box.y,
              w: Math.min(SLIDE_W_IN - box.x, box.w),
              h: Math.min(SLIDE_H_IN - box.y, box.h),
            });
            skippedTextRoots.add(el);
            totalElements++;
          }
        }
        continue;
      }

      if (isLeafTextContainer(el)) {
        // Extract clean text: if it has block children, take direct text nodes only
        const blockChildren = Array.from(el.children).filter((child) => {
          const ct = child.tagName.toLowerCase();
          return !['span', 'strong', 'b', 'em', 'i', 'u', 'code', 'small', 'mark', 'br', 'sup', 'sub', 'a'].includes(ct);
        });

        let text = '';
        if (blockChildren.length === 0) {
          text = (el.textContent || '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n/g, '\n').trim();
          skippedTextRoots.add(el);
        } else {
          text = Array.from(el.childNodes)
            .filter((n) => n.nodeType === Node.TEXT_NODE)
            .map((n) => n.textContent || '')
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim();
        }

        if (!text) continue;

        const st = win.getComputedStyle(el);
        const color = parseRgba(st.color)?.hex || '111827';
        const pxSize = parseFloat(st.fontSize || '16');
        // 1 in = 96 CSS px = 72 pt; scaled CSS px -> pt = pxSize * scale * 72
        const ptSize = Math.max(8, Math.min(64, Math.round(pxSize * scale * 72 * 0.96)));
        const weight = parseInt(st.fontWeight, 10) || (st.fontWeight === 'bold' ? 700 : 400);
        const alignMap: Record<string, 'left' | 'center' | 'right' | 'justify'> = {
          center: 'center',
          right: 'right',
          end: 'right',
          justify: 'justify',
        };
        const align = alignMap[st.textAlign] || 'left';
        const box = toBox(r);

        slide.addText(text, {
          x: box.x,
          y: box.y,
          w: Math.min(SLIDE_W_IN - box.x, box.w * 1.04 + 0.08),
          h: Math.min(SLIDE_H_IN - box.y, Math.max(box.h * 1.06, (ptSize / 72) * 1.35)),
          fontSize: ptSize,
          fontFace: pickFontFace(st.fontFamily, text),
          color,
          bold: weight >= 600,
          italic: st.fontStyle === 'italic',
          align,
          valign: 'top',
          margin: 0,
          wrap: true,
        });
        totalElements++;
      }
    }
  }

  const base = (sourceName || doc.title || 'peach-deck')
    .replace(/\.(html?|pptx)$/i, '')
    .replace(/[^\w\u4e00-\u9fff-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'peach-deck';
  const filename = `${base}.pptx`;

  await pptx.writeFile({ fileName: filename });

  return {
    slideCount: regions.length,
    elementCount: totalElements,
    filename,
  };
}
