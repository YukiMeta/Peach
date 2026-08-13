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

export function createMoveCommand(nodeId: string, dx: number, dy: number): EditCommand {
  let oldTransform: TransformState | undefined;
  return {
    kind: 'move',
    label: '移动',
    apply(doc) {
      const el = queryById(doc, nodeId);
      if (!el) return;
      if (oldTransform === undefined) oldTransform = readTransform(el);
      el.style.transform = buildTransform({
        ...oldTransform,
        translateX: oldTransform.translateX + dx,
        translateY: oldTransform.translateY + dy,
      });
    },
    undo(doc) {
      const el = queryById(doc, nodeId);
      if (el && oldTransform) el.style.transform = buildTransform(oldTransform);
    },
  };
}

export function createResizeCommand(nodeId: string, newBox: Box): EditCommand {
  let oldBox: Box | undefined;
  let mode: 'reflow' | 'transform' | undefined;
  return {
    kind: 'resize',
    label: '调整大小',
    apply(doc) {
      const el = queryById(doc, nodeId);
      if (!el) return;
      if (oldBox === undefined) oldBox = readBox(el);
      if (mode === undefined) mode = resizeMode(el);
      applyBox(el, newBox, mode);
    },
    undo(doc) {
      const el = queryById(doc, nodeId);
      if (el && oldBox && mode) applyBox(el, oldBox, mode);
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

/** Pick a resize strategy: reflow for img/empty decoration, transform otherwise. */
function resizeMode(el: HTMLElement): 'reflow' | 'transform' {
  const tag = el.tagName.toLowerCase();
  if (tag === 'img' || tag === 'svg' || tag === 'canvas' || tag === 'video' || tag === 'picture') {
    return 'reflow';
  }
  return (el.textContent || '').trim() ? 'transform' : 'reflow';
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
