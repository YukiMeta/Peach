/**
 * Peach Editing Engine — Commands & Undo/Redo History
 *
 * A command is a self-contained closure that knows how to apply AND undo one
 * user edit against the sandboxed iframe's live `Document`. Elements are
 * located by their stable `data-vast-id` attribute.
 *
 * Each command captures the state it needs to undo the first time it touches
 * the element (before mutating anything), so undo stays correct no matter what
 * edits happen afterwards. The history is UI-agnostic and never owns a
 * `Document` — the caller pushes a command, applies it with `cmd.apply(doc)`,
 * and passes the document to `undo`/`redo`.
 */

import { applyBox, buildTransform, flipTransform, readBox, readTransform } from './geometry';
import type { Box, TransformState } from './geometry';

// ── Command model ────────────────────────────────────────────

export type EditCommandKind =
  | 'set-text'
  | 'replace-image'
  | 'move'
  | 'resize'
  | 'rotate'
  | 'flip'
  | 'add-node'
  | 'duplicate-node'
  | 'delete-node'
  | 'move-up'
  | 'move-down';

export interface EditCommand {
  kind: EditCommandKind;
  label: string;
  apply(doc: Document): void;
  undo(doc: Document): void;
}

/**
 * Locate an element by its `data-vast-id`. Returns `null` when the id is empty
 * or no element matches.
 */
export function queryById(doc: Document, id: string): HTMLElement | null {
  if (!id) return null;
  const escaped = id.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return doc.querySelector(`[data-vast-id="${escaped}"]`) as HTMLElement | null;
}

// ── Text / image ─────────────────────────────────────────────

export function createSetTextCommand(nodeId: string, newText: string): EditCommand {
  let oldText: string | null | undefined;
  return {
    kind: 'set-text',
    label: '编辑文字',
    apply(doc) {
      const el = queryById(doc, nodeId);
      if (!el) return;
      if (oldText === undefined) oldText = el.textContent;
      el.textContent = newText;
    },
    undo(doc) {
      const el = queryById(doc, nodeId);
      if (el && oldText !== undefined) el.textContent = oldText;
    },
  };
}

export function createReplaceImageCommand(nodeId: string, newSrc: string): EditCommand {
  let oldSrc: string | null | undefined;
  return {
    kind: 'replace-image',
    label: '替换图片',
    apply(doc) {
      const el = queryById(doc, nodeId);
      if (!el) return;
      if (oldSrc === undefined) oldSrc = el.getAttribute('src');
      el.setAttribute('src', newSrc);
    },
    undo(doc) {
      const el = queryById(doc, nodeId);
      if (!el || oldSrc === undefined) return;
      if (oldSrc === null) el.removeAttribute('src');
      else el.setAttribute('src', oldSrc);
    },
  };
}

// ── Geometry transforms ──────────────────────────────────────

/**
 * Move strategy, decided on first apply from the element's live layout
 * context. Transform is the pixel-exact fallback; flow contexts get real
 * layout moves so siblings reflow around the element instead of it floating
 * above them.
 */
type MoveStrategy =
  | 'transform' // absolute/fixed or already transformed — translate(dx, dy)
  | 'order' // flex/grid item moved along the main axis — re-rank via `order`
  | 'margin' // cross-axis or block horizontal shift — margin offset
  | 'sibling'; // block vertical shift — reorder among siblings

interface MoveCapture {
  transform?: TransformState;
  /** order strategy: childVastId → previous inline `order` value. */
  previousOrders?: Map<string, string>;
  previousMarginTop?: string;
  previousMarginLeft?: string;
  previousSiblingId?: string | null;
  parentId?: string;
}

/**
 * Create a flow-aware move command. Same API as before, but elements in
 * flow / flex / grid contexts now move with real layout properties:
 *   - flex/grid item on the main axis → `order` re-rank (siblings reflow),
 *   - cross-axis → `margin` offset,
 *   - block flow vertical → sibling reorder,
 *   - block flow horizontal → `margin-left` offset,
 *   - absolutely positioned / already transformed → CSS transform.
 */
export function createMoveCommand(nodeId: string, dx: number, dy: number): EditCommand {
  let strategy: MoveStrategy | undefined;
  let captured: MoveCapture | undefined;

  return {
    kind: 'move',
    label: '移动',
    apply(doc) {
      const el = queryById(doc, nodeId);
      if (!el) return;
      if (!strategy) {
        strategy = detectMoveStrategy(el, dx, dy);
        captured = captureMoveState(el, strategy);
      }
      applyMove(el, strategy, dx, dy);
    },
    undo(doc) {
      const el = queryById(doc, nodeId);
      if (!el || !strategy || !captured) return;
      restoreMove(el, strategy, captured);
    },
  };
}

function detectMoveStrategy(el: HTMLElement, dx: number, dy: number): MoveStrategy {
  const view = el.ownerDocument.defaultView;
  if (!view) return 'transform';
  const cs = view.getComputedStyle(el);

  if (cs.position === 'absolute' || cs.position === 'fixed') return 'transform';
  if ((el.style.transform || '') !== '' && (el.style.transform || '') !== 'none') {
    return 'transform';
  }

  const parent = el.parentElement;
  const pcs = parent ? view.getComputedStyle(parent) : null;
  const dominant: 'x' | 'y' = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';

  if (pcs && (pcs.display === 'flex' || pcs.display === 'inline-flex')) {
    const column =
      pcs.flexDirection === 'column' || pcs.flexDirection === 'column-reverse';
    const mainAxis: 'x' | 'y' = column ? 'y' : 'x';
    return dominant === mainAxis ? 'order' : 'margin';
  }
  if (pcs && (pcs.display === 'grid' || pcs.display === 'inline-grid')) {
    const flowColumn = (pcs.gridAutoFlow || '').includes('column');
    const mainAxis: 'x' | 'y' = flowColumn ? 'y' : 'x';
    return dominant === mainAxis ? 'order' : 'margin';
  }

  return dominant === 'y' ? 'sibling' : 'margin';
}

function captureMoveState(el: HTMLElement, strategy: MoveStrategy): MoveCapture {
  if (strategy === 'transform') {
    return { transform: readTransform(el) };
  }
  if (strategy === 'order') {
    const parent = el.parentElement;
    const previousOrders = new Map<string, string>();
    if (parent) {
      for (const child of Array.from(parent.children)) {
        const id = child.getAttribute('data-vast-id');
        if (id) previousOrders.set(id, (child as HTMLElement).style.order || '');
      }
    }
    return { previousOrders };
  }
  if (strategy === 'margin') {
    return {
      previousMarginTop: el.style.marginTop || '',
      previousMarginLeft: el.style.marginLeft || '',
    };
  }
  // sibling
  const prev = el.previousElementSibling;
  return {
    previousSiblingId: prev ? prev.getAttribute('data-vast-id') ?? null : null,
    parentId: el.parentElement?.getAttribute('data-vast-id') ?? '',
  };
}

function applyMove(el: HTMLElement, strategy: MoveStrategy, dx: number, dy: number): void {
  if (strategy === 'transform') {
    const old = readTransform(el);
    el.style.transform = buildTransform({
      ...old,
      translateX: old.translateX + dx,
      translateY: old.translateY + dy,
    });
    return;
  }

  if (strategy === 'order') {
    const parent = el.parentElement;
    if (!parent) return;
    const view = el.ownerDocument.defaultView;
    if (!view) return;
    const pcs = view.getComputedStyle(parent);
    const vertical =
      pcs.flexDirection === 'column' ||
      pcs.flexDirection === 'column-reverse' ||
      (pcs.gridAutoFlow || '').includes('column');

    // Rank every child (element included) by its center on the main axis;
    // CSS order indexes the whole sibling list, so all children are
    // re-ranked together and the layout reflows around the moved element.
    const items = Array.from(parent.children).map((child) => {
      const rect = child.getBoundingClientRect();
      const center = vertical
        ? rect.top + rect.height / 2
        : rect.left + rect.width / 2;
      return { child, center, id: child.getAttribute('data-vast-id') ?? '' };
    });
    // Nudge the moved element's center by the drag delta before ranking.
    const self = items.find((item) => item.child === el);
    if (self) self.center += vertical ? dy : dx;

    items.sort((a, b) => a.center - b.center);
    items.forEach((item, index) => {
      (item.child as HTMLElement).style.order = String(index);
    });
    return;
  }

  if (strategy === 'margin') {
    const dominant: 'x' | 'y' = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
    if (dominant === 'x') {
      el.style.marginLeft = addPx(el.style.marginLeft, dx);
    } else {
      el.style.marginTop = addPx(el.style.marginTop, dy);
    }
    return;
  }

  // sibling: insert the element at the rank its dragged center lands in.
  const parent = el.parentElement;
  if (!parent) return;
  const view = el.ownerDocument.defaultView;
  if (!view) return;
  const elRect = el.getBoundingClientRect();
  const draggedCenter = elRect.top + elRect.height / 2 + dy;
  const siblings = Array.from(parent.children).filter((child) => child !== el);

  let insertBefore: Element | null = null;
  for (const sibling of siblings) {
    const rect = sibling.getBoundingClientRect();
    if (rect.top + rect.height / 2 >= draggedCenter) {
      insertBefore = sibling;
      break;
    }
  }
  parent.insertBefore(el, insertBefore);
}

function restoreMove(el: HTMLElement, strategy: MoveStrategy, captured: MoveCapture): void {
  if (strategy === 'transform') {
    el.style.transform = buildTransform(captured.transform || {
      translateX: 0,
      translateY: 0,
      rotateDeg: 0,
      scaleX: 1,
      scaleY: 1,
    });
    return;
  }
  if (strategy === 'order') {
    const parent = el.parentElement;
    if (!parent || !captured.previousOrders) return;
    for (const child of Array.from(parent.children)) {
      const id = child.getAttribute('data-vast-id');
      if (id && captured.previousOrders.has(id)) {
        (child as HTMLElement).style.order = captured.previousOrders.get(id)!;
      }
    }
    return;
  }
  if (strategy === 'margin') {
    el.style.marginTop = captured.previousMarginTop ?? '';
    el.style.marginLeft = captured.previousMarginLeft ?? '';
    return;
  }
  // sibling: put the element back after its previously-previous sibling.
  const parent = captured.parentId ? queryById(el.ownerDocument, captured.parentId) : el.parentElement;
  if (!parent) return;
  const previous = captured.previousSiblingId
    ? queryById(el.ownerDocument, captured.previousSiblingId)
    : null;
  parent.insertBefore(el, previous ? previous.nextSibling : parent.firstChild);
}

function addPx(current: string, delta: number): string {
  const value = current ? parseFloat(current) : 0;
  const next = (Number.isNaN(value) ? 0 : value) + delta;
  return `${Math.round(next * 100) / 100}px`;
}

export function createResizeCommand(nodeId: string, newBox: Box): EditCommand {
  let oldBox: Box | undefined;
  let mode: 'reflow' | 'transform' | undefined;
  let oldInline: { width?: string; height?: string; left?: string; top?: string } | undefined;
  return {
    kind: 'resize',
    label: '调整大小',
    apply(doc) {
      const el = queryById(doc, nodeId);
      if (!el) return;
      if (oldBox === undefined) {
        oldBox = readBox(el);
        oldInline = {
          width: el.style.width || undefined,
          height: el.style.height || undefined,
          left: el.style.left || undefined,
          top: el.style.top || undefined,
        };
      }
      if (mode === undefined) mode = resizeMode(el);
      applyBox(el, newBox, mode);
    },
    undo(doc) {
      const el = queryById(doc, nodeId);
      if (!el || mode === undefined) return;
      if (mode === 'reflow' && oldInline) {
        // Restore the exact inline values so `auto`/unset widths survive undo.
        el.style.width = oldInline.width ?? '';
        el.style.height = oldInline.height ?? '';
        el.style.left = oldInline.left ?? '';
        el.style.top = oldInline.top ?? '';
      } else if (oldBox) {
        applyBox(el, oldBox, mode);
      }
    },
  };
}

export function createRotateCommand(nodeId: string, rotateDeg: number): EditCommand {
  let oldTransform: TransformState | undefined;
  return {
    kind: 'rotate',
    label: '旋转',
    apply(doc) {
      const el = queryById(doc, nodeId);
      if (!el) return;
      if (oldTransform === undefined) oldTransform = readTransform(el);
      el.style.transform = buildTransform({ ...oldTransform, rotateDeg });
    },
    undo(doc) {
      const el = queryById(doc, nodeId);
      if (el && oldTransform) el.style.transform = buildTransform(oldTransform);
    },
  };
}

export function createFlipCommand(nodeId: string, axis: 'x' | 'y'): EditCommand {
  let oldTransform: TransformState | undefined;
  return {
    kind: 'flip',
    label: '镜像翻转',
    apply(doc) {
      const el = queryById(doc, nodeId);
      if (!el) return;
      if (oldTransform === undefined) oldTransform = readTransform(el);
      el.style.transform = buildTransform(flipTransform(oldTransform, axis));
    },
    undo(doc) {
      const el = queryById(doc, nodeId);
      if (el && oldTransform) el.style.transform = buildTransform(oldTransform);
    },
  };
}

// ── Structure (add / duplicate / delete / reorder) ───────────

export function createAddNodeCommand(
  parentId: string,
  kind: 'text' | 'image',
  index?: number
): EditCommand {
  let createdId: string | undefined;
  return {
    kind: 'add-node',
    label: '添加元素',
    apply(doc) {
      const parent = resolveParent(doc, parentId);
      if (!parent) return;
      const id = nextVastId(doc);
      const el = createDefaultNode(doc, kind, id);
      insertAt(parent, el, index);
      createdId = id;
    },
    undo(doc) {
      if (!createdId) return;
      queryById(doc, createdId)?.remove();
    },
  };
}

export function createDuplicateNodeCommand(nodeId: string): EditCommand {
  let cloneId: string | undefined;
  return {
    kind: 'duplicate-node',
    label: '复制',
    apply(doc) {
      const orig = queryById(doc, nodeId);
      if (!orig) return;
      const clone = orig.cloneNode(true) as HTMLElement;
      // A deep clone copies the source's `data-vast-id` attributes, so assign
      // fresh unique ids to the clone and every descendant to avoid collisions.
      const nextId = createIdSequence(doc);
      const nodes = [clone, ...Array.from(clone.querySelectorAll('[data-vast-id]'))];
      for (const node of nodes) node.setAttribute('data-vast-id', nextId());
      cloneId = clone.getAttribute('data-vast-id') ?? undefined;
      orig.parentElement?.insertBefore(clone, orig.nextSibling);
    },
    undo(doc) {
      if (!cloneId) return;
      queryById(doc, cloneId)?.remove();
    },
  };
}

export function createDeleteNodeCommand(nodeId: string): EditCommand {
  let captured: { html: string; parentId: string; index: number } | undefined;
  return {
    kind: 'delete-node',
    label: '删除',
    apply(doc) {
      const el = queryById(doc, nodeId);
      if (!el) return;
      if (!captured) {
        const parent = el.parentElement;
        captured = {
          html: el.outerHTML,
          parentId: parent?.getAttribute('data-vast-id') ?? '',
          index: parent ? Array.from(parent.children).indexOf(el) : 0,
        };
      }
      el.remove();
    },
    undo(doc) {
      if (!captured) return;
      const parent = resolveParent(doc, captured.parentId);
      if (!parent) return;
      const template = doc.createElement('template');
      template.innerHTML = captured.html;
      const node = template.content.firstElementChild;
      if (!node) return;
      const children = Array.from(parent.children);
      const ref = children[captured.index] ?? null;
      if (ref) parent.insertBefore(node, ref);
      else parent.appendChild(node);
    },
  };
}

export function createMoveUpCommand(nodeId: string): EditCommand {
  let moved = false;
  return {
    kind: 'move-up',
    label: '上移一层',
    apply(doc) {
      const el = queryById(doc, nodeId);
      if (!el) return;
      const prev = el.previousElementSibling;
      if (!prev) return;
      el.parentElement?.insertBefore(el, prev);
      moved = true;
    },
    undo(doc) {
      const el = queryById(doc, nodeId);
      if (!el || !moved) return;
      const next = el.nextElementSibling;
      if (!next) return;
      el.parentElement?.insertBefore(el, next.nextSibling);
    },
  };
}

export function createMoveDownCommand(nodeId: string): EditCommand {
  let moved = false;
  return {
    kind: 'move-down',
    label: '下移一层',
    apply(doc) {
      const el = queryById(doc, nodeId);
      if (!el) return;
      const next = el.nextElementSibling;
      if (!next) return;
      el.parentElement?.insertBefore(el, next.nextSibling);
      moved = true;
    },
    undo(doc) {
      const el = queryById(doc, nodeId);
      if (!el || !moved) return;
      const prev = el.previousElementSibling;
      if (!prev) return;
      el.parentElement?.insertBefore(el, prev);
    },
  };
}

// ── History ──────────────────────────────────────────────────

export interface EditHistory {
  push(cmd: EditCommand): void;
  undo(doc: Document): EditCommand | null;
  redo(doc: Document): EditCommand | null;
  canUndo(): boolean;
  canRedo(): boolean;
  reset(): void;
}

export function createEditHistory(): EditHistory {
  let undoStack: EditCommand[] = [];
  let redoStack: EditCommand[] = [];

  return {
    push(cmd) {
      undoStack.push(cmd);
      redoStack = [];
    },
    undo(doc) {
      const cmd = undoStack.pop();
      if (!cmd) return null;
      cmd.undo(doc);
      redoStack.push(cmd);
      return cmd;
    },
    redo(doc) {
      const cmd = redoStack.pop();
      if (!cmd) return null;
      cmd.apply(doc);
      undoStack.push(cmd);
      return cmd;
    },
    canUndo() {
      return undoStack.length > 0;
    },
    canRedo() {
      return redoStack.length > 0;
    },
    reset() {
      undoStack = [];
      redoStack = [];
    },
  };
}

// ── Local helpers ────────────────────────────────────────────

const PLACEHOLDER_IMAGE_SRC =
  'data:image/svg+xml;charset=utf-8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160">' +
      '<rect width="100%" height="100%" fill="#e2e8f0" stroke="#cbd5e1" stroke-width="2"/>' +
      '<text x="50%" y="50%" font-size="14" fill="#64748b" text-anchor="middle" dominant-baseline="middle">图片</text>' +
      '</svg>'
  );

function createDefaultNode(doc: Document, kind: 'text' | 'image', id: string): HTMLElement {
  if (kind === 'image') {
    const img = doc.createElement('img');
    img.setAttribute('data-vast-id', id);
    img.setAttribute('src', PLACEHOLDER_IMAGE_SRC);
    img.setAttribute('alt', '');
    return img;
  }
  const p = doc.createElement('p');
  p.setAttribute('data-vast-id', id);
  p.textContent = '双击编辑文字';
  return p;
}

function resolveParent(doc: Document, parentId: string): Element | null {
  const el = parentId ? queryById(doc, parentId) : null;
  return el || doc.body;
}

function insertAt(parent: Element, el: Element, index?: number): void {
  const children = Array.from(parent.children);
  if (index === undefined || index >= children.length) {
    parent.appendChild(el);
    return;
  }
  parent.insertBefore(el, children[Math.max(0, index)] ?? null);
}

/**
 * Pick a resize strategy.
 *
 * Flow-context elements (static position, non-inline display) get real
 * width/height changes so their content and siblings reflow. Transform is
 * reserved for elements that already carry a transform (translate/rotate/
 * scale must compose with the existing state) and inline boxes, which
 * ignore width/height.
 */
function resizeMode(el: HTMLElement): 'reflow' | 'transform' {
  const style = el.style.transform || '';
  if (style !== '' && style !== 'none') return 'transform';

  const view = el.ownerDocument.defaultView;
  const cs = view ? view.getComputedStyle(el) : null;
  if (cs && (cs.display === 'inline' || cs.display === 'contents')) return 'transform';

  return 'reflow';
}

/** Highest numeric `v<n>` id currently present in the document. */
function maxVastIndex(doc: Document): number {
  let max = -1;
  doc.querySelectorAll('[data-vast-id]').forEach((el) => {
    const match = /^v(\d+)$/.exec(el.getAttribute('data-vast-id') || '');
    if (match) max = Math.max(max, parseInt(match[1], 10));
  });
  return max;
}

/** One fresh, collision-free `v<n>` id. */
function nextVastId(doc: Document): string {
  return `v${maxVastIndex(doc) + 1}`;
}

/** A sequence of fresh, collision-free `v<n>` ids (for assigning many at once). */
function createIdSequence(doc: Document): () => string {
  let next = maxVastIndex(doc) + 1;
  return () => `v${next++}`;
}
