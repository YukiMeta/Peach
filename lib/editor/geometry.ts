/**
 * Peach Editing Engine — Geometry & CSS Transform Math
 *
 * Pure, dependency-free helpers shared by the command layer. All math is
 * expressed in the element's own rendered coordinate space and is designed to
 * round-trip cleanly: `applyBox(el, readBox(el), mode)` is a no-op.
 *
 * MVP note: `readBox` is a direct `getBoundingClientRect` with no scroll or
 * offset compensation. Move/resize math stays internally consistent because
 * every read and write happens in the same space.
 */

// ── Box ─────────────────────────────────────────────────────

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Read an element's bounding box in its local (containing-block) coordinate
 * space.
 */
export function readBox(el: Element): Box {
  const rect = el.getBoundingClientRect();
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
}

/**
 * Write position/size.
 *
 * `reflow` sets inline `width`/`height` (plus `left`/`top` when the element is
 * absolutely or fixed positioned) so the layout engine reflows content.
 *
 * `transform` expresses the delta between the current box and `box` as a CSS
 * `translate(...) scale(...)`. `transform-origin` is pinned to the top-left so
 * the scale is measured from the same corner `readBox` reports, which keeps
 * the mapping exact.
 */
export function applyBox(el: HTMLElement, box: Box, mode: 'reflow' | 'transform'): void {
  if (mode === 'reflow') {
    el.style.width = `${box.width}px`;
    el.style.height = `${box.height}px`;
    const view = el.ownerDocument.defaultView;
    const computed = view ? view.getComputedStyle(el) : getComputedStyle(el);
    if (computed.position === 'absolute' || computed.position === 'fixed') {
      el.style.left = `${box.x}px`;
      el.style.top = `${box.y}px`;
    }
    return;
  }

  const current = readBox(el);
  const sx = current.width > 0 ? box.width / current.width : 1;
  const sy = current.height > 0 ? box.height / current.height : 1;
  const dx = box.x - current.x;
  const dy = box.y - current.y;
  el.style.transformOrigin = '0 0';
  el.style.transform = `translate(${fmt(dx)}px, ${fmt(dy)}px) scale(${fmt(sx)}, ${fmt(sy)})`;
}

// ── Transform ────────────────────────────────────────────────

export interface TransformState {
  translateX: number;
  translateY: number;
  rotateDeg: number;
  scaleX: number;
  scaleY: number;
}

const IDENTITY: TransformState = {
  translateX: 0,
  translateY: 0,
  rotateDeg: 0,
  scaleX: 1,
  scaleY: 1,
};

/**
 * Parse the element's current `style.transform` into a `TransformState`.
 * Best-effort: understands `matrix(...)`, `matrix3d(...)` and the individual
 * `translate*`, `rotate` and `scale*` functions. Unparseable input yields the
 * identity transform.
 */
export function readTransform(el: Element): TransformState {
  const raw = (el as HTMLElement).style.transform;
  if (!raw || raw === 'none') return { ...IDENTITY };

  const t: TransformState = { ...IDENTITY };
  const funcRe = /([a-zA-Z]+)\(\s*([^)]*)\)/g;
  let match: RegExpExecArray | null;

  while ((match = funcRe.exec(raw)) !== null) {
    const name = match[1].toLowerCase();
    const args = match[2].split(',').map((s) => s.trim());

    switch (name) {
      case 'translate':
        t.translateX += parseFloatCss(args[0], 0);
        t.translateY += parseFloatCss(args[1], 0);
        break;
      case 'translatex':
        t.translateX += parseFloatCss(args[0], 0);
        break;
      case 'translatey':
        t.translateY += parseFloatCss(args[0], 0);
        break;
      case 'rotate':
        t.rotateDeg += parseAngleCss(args[0]);
        break;
      case 'scale': {
        const sx = parseFloatCss(args[0], 1);
        const sy = args.length > 1 ? parseFloatCss(args[1], 1) : sx;
        t.scaleX *= sx;
        t.scaleY *= sy;
        break;
      }
      case 'scalex':
        t.scaleX *= parseFloatCss(args[0], 1);
        break;
      case 'scaley':
        t.scaleY *= parseFloatCss(args[0], 1);
        break;
      case 'matrix':
        if (args.length >= 6) {
          applyMatrix(
            t,
            parseFloatCss(args[0], 1),
            parseFloatCss(args[1], 0),
            parseFloatCss(args[2], 0),
            parseFloatCss(args[3], 1),
            parseFloatCss(args[4], 0),
            parseFloatCss(args[5], 0)
          );
        }
        break;
      case 'matrix3d':
        if (args.length >= 16) {
          // 2D subset of matrix3d: a=m11, b=m12, c=m21, d=m22, e=m41, f=m42.
          applyMatrix(
            t,
            parseFloatCss(args[0], 1),
            parseFloatCss(args[1], 0),
            parseFloatCss(args[4], 0),
            parseFloatCss(args[5], 1),
            parseFloatCss(args[12], 0),
            parseFloatCss(args[13], 0)
          );
        }
        break;
      default:
        break;
    }
  }

  return t;
}

/**
 * Serialize a `TransformState` back to a CSS `transform` value
 * (`translate … rotate … scale`, or `'none'` for the identity transform).
 */
export function buildTransform(t: TransformState): string {
  const parts: string[] = [];
  if (t.translateX !== 0 || t.translateY !== 0) {
    parts.push(`translate(${fmt(t.translateX)}px, ${fmt(t.translateY)}px)`);
  }
  if (t.rotateDeg !== 0) {
    parts.push(`rotate(${fmt(t.rotateDeg)}deg)`);
  }
  if (t.scaleX !== 1 || t.scaleY !== 1) {
    parts.push(`scale(${fmt(t.scaleX)}, ${fmt(t.scaleY)})`);
  }
  return parts.length > 0 ? parts.join(' ') : 'none';
}

/**
 * Mirror around the element's own axis: negate `scaleX` for `'x'`, `scaleY`
 * for `'y'`. Translate and rotate are preserved.
 */
export function flipTransform(t: TransformState, axis: 'x' | 'y'): TransformState {
  return {
    ...t,
    scaleX: axis === 'x' ? -t.scaleX : t.scaleX,
    scaleY: axis === 'y' ? -t.scaleY : t.scaleY,
  };
}

// ── Local helpers ────────────────────────────────────────────

/** Round to 4 decimals to keep serialized values clean and round-trips stable. */
function fmt(n: number): number {
  const rounded = Math.round(n * 1e4) / 1e4;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Parse a CSS length/number, stripping units and falling back when empty. */
function parseFloatCss(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === '') return fallback;
  const value = parseFloat(raw);
  return Number.isNaN(value) ? fallback : value;
}

/** Parse a CSS angle into degrees (handles deg, rad, turn, grad). */
function parseAngleCss(raw: string | undefined): number {
  const value = parseFloatCss(raw, 0);
  if (!raw) return value;
  const s = raw.trim().toLowerCase();
  if (s.endsWith('rad')) return (value * 180) / Math.PI;
  if (s.endsWith('turn')) return value * 360;
  if (s.endsWith('grad')) return value * 0.9;
  return value;
}

/** Decompose a 2D matrix `matrix(a, b, c, d, e, f)` into `t`. */
function applyMatrix(
  t: TransformState,
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number
): void {
  const scaleX = Math.sqrt(a * a + b * b);
  const scaleY = Math.sqrt(c * c + d * d);
  const det = a * d - b * c;
  t.translateX = e;
  t.translateY = f;
  t.rotateDeg = (Math.atan2(b, a) * 180) / Math.PI;
  t.scaleX = scaleX;
  t.scaleY = det < 0 ? -scaleY : scaleY;
}
