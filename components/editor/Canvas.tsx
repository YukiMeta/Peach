'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Box } from '@/lib/editor/geometry';
import { readTransform } from '@/lib/editor/geometry';
import {
  createFlipCommand,
  createMoveCommand,
  createResizeCommand,
  createRotateCommand,
  createSetTextCommand,
  queryById,
} from '@/lib/editor/commands';
import type { EditCommand } from '@/lib/editor/commands';
import SelectionGizmo from './SelectionGizmo';

interface CanvasProps {
  htmlContent: string;
  selectedNodeId: string | null;
  /** Bump to force Canvas to re-measure the selected element's box. */
  revision: number;
  /** null = fluid full-width; number = fixed-width centered canvas (mobile preview). */
  previewWidth: number | null;
  onNodeSelect: (nodeId: string | null) => void;
  onCommand: (cmd: EditCommand) => void;
  onIframeReady: (iframe: HTMLIFrameElement) => void;
}

interface SelectionState {
  /** Selected element's bounding box, in PARENT (overlay) coordinates. */
  box: Box | null;
  /** Offset to subtract from parent coords to get iframe-local (readBox) coords. */
  iframeOffset: { x: number; y: number };
  tagName: string;
  label: string;
  rotation: number;
}

const EMPTY_SELECTION: SelectionState = {
  box: null,
  iframeOffset: { x: 0, y: 0 },
  tagName: '',
  label: '',
  rotation: 0,
};

// Human-readable fallback label when an element has no text of its own.
const TAG_KIND_LABEL: Record<string, string> = {
  h1: '标题', h2: '标题', h3: '标题', h4: '标题', h5: '标题', h6: '标题',
  p: '段落', span: '文字', a: '链接', button: '按钮', img: '图片',
  svg: '图标', section: '区域', div: '容器', nav: '导航', footer: '页脚',
  header: '页头', main: '主体', article: '卡片', li: '列表项', ul: '列表', ol: '列表',
};

function labelForElement(el: HTMLElement): string {
  const text = (el.textContent || '').trim().replace(/\s+/g, ' ');
  if (text) return text.length > 16 ? text.slice(0, 16) + '…' : text;
  return TAG_KIND_LABEL[el.tagName.toLowerCase()] || el.tagName.toLowerCase();
}

function waitForImage(image: HTMLImageElement): Promise<void> {
  if (image.complete) return Promise.resolve();

  return new Promise((resolve) => {
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      image.removeEventListener('load', settle);
      image.removeEventListener('error', settle);
      resolve();
    };

    image.addEventListener('load', settle, { once: true });
    image.addEventListener('error', settle, { once: true });
    // A blocked third-party asset must not prevent the page from becoming
    // editable. The browser will still paint it if it becomes available later.
    window.setTimeout(settle, 2500);
  });
}

function waitForStylesheet(link: HTMLLinkElement): Promise<void> {
  if (link.sheet) return Promise.resolve();

  return new Promise((resolve) => {
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      link.removeEventListener('load', settle);
      link.removeEventListener('error', settle);
      resolve();
    };

    link.addEventListener('load', settle, { once: true });
    link.addEventListener('error', settle, { once: true });
    window.setTimeout(settle, 2500);
  });
}

/**
 * External pages often need more than two animation frames to settle: linked
 * CSS, web fonts and images can all change the geometry that the VAST compiler
 * reads. Wait for those resources (with a hard cap) before taking the first
 * snapshot so the visual tree and the canvas describe the same layout.
 */
async function waitForStableRender(doc: Document): Promise<void> {
  const win = doc.defaultView;
  if (!win) return;

  const images = Array.from(doc.images).map(waitForImage);
  const stylesheets = Array.from(
    doc.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"]'),
  ).map(waitForStylesheet);
  const fonts = doc.fonts?.ready ?? Promise.resolve();

  await Promise.race([
    Promise.all([...images, ...stylesheets, fonts]),
    new Promise<void>((resolve) => window.setTimeout(resolve, 3000)),
  ]);

  await new Promise<void>((resolve) => win.requestAnimationFrame(() => resolve()));
  await new Promise<void>((resolve) => win.requestAnimationFrame(() => resolve()));
}

/**
 * Isolated iframe canvas for rendering imported HTML.
 *
 * The iframe runs in a sandboxed context. User clicks on elements are captured
 * and the corresponding vast-id is sent back. The selection UI (a gizmo with
 * resize/rotate/flip handles) is rendered as an overlay sibling of the iframe —
 * never injected into the iframe DOM — so it can never leak into exported HTML.
 */
export default function Canvas({
  htmlContent,
  selectedNodeId,
  revision,
  previewWidth,
  onNodeSelect,
  onCommand,
  onIframeReady,
}: CanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [isReady, setIsReady] = useState(false);
  const [selection, setSelection] = useState<SelectionState>(EMPTY_SELECTION);

  // Keep latest callbacks in refs so iframe event listeners never go stale and
  // the load effect doesn't re-run (and reload the iframe) on callback identity
  // churn from the parent.
  const onNodeSelectRef = useRef(onNodeSelect);
  useEffect(() => {
    onNodeSelectRef.current = onNodeSelect;
  }, [onNodeSelect]);

  const onIframeReadyRef = useRef(onIframeReady);
  useEffect(() => {
    onIframeReadyRef.current = onIframeReady;
  }, [onIframeReady]);

  const onCommandRef = useRef(onCommand);
  useEffect(() => {
    onCommandRef.current = onCommand;
  }, [onCommand]);

  // Click-to-select (and deselect on empty canvas) + hover preview.
  const setupIframeInteraction = useCallback((iframe: HTMLIFrameElement) => {
    const doc = iframe.contentDocument;
    if (!doc) return;

    doc.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const vastEl = target.closest('[data-vast-id]');
      if (vastEl) {
        e.preventDefault();
        e.stopPropagation();
        const id = vastEl.getAttribute('data-vast-id');
        if (id) onNodeSelectRef.current(id);
      } else {
        // Clicked empty canvas → deselect.
        onNodeSelectRef.current(null);
      }
    });

    doc.addEventListener('mouseover', (e) => {
      const target = e.target as HTMLElement;
      const vastEl = target.closest('[data-vast-id]');
      if (vastEl && !vastEl.hasAttribute('data-peach-highlight')) {
        (vastEl as HTMLElement).style.outline = '1px dashed #93c5fd';
        (vastEl as HTMLElement).style.outlineOffset = '1px';
      }
    });

    doc.addEventListener('mouseout', (e) => {
      const target = e.target as HTMLElement;
      const vastEl = target.closest('[data-vast-id]');
      if (vastEl && !vastEl.hasAttribute('data-peach-highlight')) {
        (vastEl as HTMLElement).style.outline = '';
      }
    });

    // ── Inline text editing (double-click a leaf text node) ──
    // Runs entirely in the sandboxed iframe. On double-click we make the node
    // contentEditable, let the user type, then commit on blur/Enter (or cancel
    // on Escape) via createSetTextCommand.
    let editingNodeId: string | null = null;
    let editingOriginal: string | null = null;

    const finishEdit = (commit: boolean) => {
      const nodeId = editingNodeId;
      const original = editingOriginal;
      editingNodeId = null;
      editingOriginal = null;
      if (!nodeId) return;

      const editing = doc.querySelector(`[data-vast-id="${nodeId}"]`) as HTMLElement | null;
      if (!editing) return;
      editing.removeAttribute('contenteditable');

      if (commit && original !== null) {
        const newText = editing.textContent || '';
        // Restore the original first so createSetTextCommand captures it lazily
        // as the "old" value; its apply() then sets the new text (undo restores).
        editing.textContent = original;
        if (newText !== original) {
          onCommandRef.current(createSetTextCommand(nodeId, newText));
        }
      }
    };

    doc.addEventListener('dblclick', (e) => {
      const target = e.target as HTMLElement;
      const vastEl = target.closest('[data-vast-id]');
      if (!vastEl) return;

      // Only leaf, text-bearing nodes are inline-editable (a heading, paragraph,
      // span, link …). Containers with element children are skipped.
      if (vastEl.children.length > 0) return;
      const tag = vastEl.tagName.toLowerCase();
      if (['img', 'svg', 'canvas', 'video', 'picture', 'input', 'button', 'select', 'textarea'].includes(tag)) return;
      if (!(vastEl.textContent || '').trim()) return;

      e.preventDefault();
      e.stopPropagation();

      editingNodeId = vastEl.getAttribute('data-vast-id');
      editingOriginal = vastEl.textContent || '';
      vastEl.setAttribute('contenteditable', 'true');
      (vastEl as HTMLElement).focus();
      const sel = doc.defaultView?.getSelection?.();
      if (sel) {
        const range = doc.createRange();
        range.selectNodeContents(vastEl);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    });

    doc.addEventListener('keydown', (e) => {
      if (!editingNodeId) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        finishEdit(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finishEdit(false);
      }
    });

    // Commit when focus leaves the edited node (click elsewhere on the canvas).
    // `focusout` targets the element losing focus (the contenteditable itself),
    // so we compare against `editing` directly rather than a containment check.
    doc.addEventListener('focusout', (e) => {
      if (!editingNodeId) return;
      const editing = doc.querySelector(`[data-vast-id="${editingNodeId}"]`);
      if (editing && e.target === editing) {
        finishEdit(true);
      }
    });
  }, []);

  // Load HTML into the sandboxed iframe.
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;

    // The iframe is an imperative external system; reset its loading state
    // before replacing the document it owns.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setIsReady(false);
    setSelection(EMPTY_SELECTION);

    const doc = iframe.contentDocument;
    if (!doc) return;

    doc.open();
    doc.write(htmlContent);
    doc.close();

    let cancelled = false;

    // Wait for rendering, external resources and layout stability, then wire
    // interaction and report readiness. This is deliberately tied to this
    // document instance so a fast second import cannot publish a stale AST.
    void waitForStableRender(doc).then(() => {
      if (cancelled) return;
      setupIframeInteraction(iframe);
      setIsReady(true);
      onIframeReadyRef.current(iframe);
    });

    return () => {
      cancelled = true;
    };
  }, [htmlContent, setupIframeInteraction]);

  // Measure the selected element's live box in PARENT coordinates. The element's
  // own getBoundingClientRect() is in iframe-viewport space (already scroll- and
  // transform-aware); adding the iframe's offset within the container maps it to
  // the overlay's coordinate space.
  const measure = useCallback(() => {
    const container = containerRef.current;
    const iframe = iframeRef.current;
    if (!container || !iframe || !selectedNodeId) {
      setSelection(EMPTY_SELECTION);
      return;
    }

    const doc = iframe.contentDocument;
    if (!doc) {
      setSelection(EMPTY_SELECTION);
      return;
    }

    const el = queryById(doc, selectedNodeId);
    if (!el) {
      setSelection(EMPTY_SELECTION);
      return;
    }

    const containerRect = container.getBoundingClientRect();
    const iframeRect = iframe.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();

    const iframeOffset = {
      x: iframeRect.left - containerRect.left,
      y: iframeRect.top - containerRect.top,
    };

    setSelection({
      box: {
        x: elRect.left + iframeOffset.x,
        y: elRect.top + iframeOffset.y,
        width: elRect.width,
        height: elRect.height,
      },
      iframeOffset,
      tagName: el.tagName.toLowerCase(),
      label: labelForElement(el),
      rotation: readTransform(el).rotateDeg,
    });
  }, [selectedNodeId]);

  // Re-measure whenever selection, revision, or iframe readiness changes.
  useLayoutEffect(() => {
    const frame = window.requestAnimationFrame(() => measure());
    return () => window.cancelAnimationFrame(frame);
  }, [measure, revision, isReady]);

  const measureRef = useRef(measure);
  useEffect(() => {
    measureRef.current = measure;
  }, [measure]);

  // Keep the overlay aligned while the iframe scrolls internally or resizes.
  useEffect(() => {
    if (!isReady) return;
    const iframe = iframeRef.current;
    const doc = iframe?.contentDocument;
    const win = doc?.defaultView;
    if (!doc || !win) return;

    const onScrollOrResize = () => measureRef.current();
    doc.addEventListener('scroll', onScrollOrResize, true);
    win.addEventListener('resize', onScrollOrResize);
    window.addEventListener('resize', onScrollOrResize);

    return () => {
      doc.removeEventListener('scroll', onScrollOrResize, true);
      win.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [isReady, htmlContent]);

  // ── Gizmo → command translation ─────────────────────────────
  // The gizmo emits raw geometry; Canvas wraps it into EditCommands and
  // forwards them via onCommand (the integration layer applies + pushes history).

  const handleMove = useCallback(
    (dx: number, dy: number) => {
      if (!selectedNodeId) return;
      onCommand(createMoveCommand(selectedNodeId, dx, dy));
    },
    [selectedNodeId, onCommand]
  );

  const handleResize = useCallback(
    (newBox: Box) => {
      if (!selectedNodeId) return;
      onCommand(createResizeCommand(selectedNodeId, newBox));
    },
    [selectedNodeId, onCommand]
  );

  const handleRotate = useCallback(
    (deg: number) => {
      if (!selectedNodeId) return;
      onCommand(createRotateCommand(selectedNodeId, deg));
    },
    [selectedNodeId, onCommand]
  );

  const handleFlip = useCallback(
    (axis: 'x' | 'y') => {
      if (!selectedNodeId) return;
      onCommand(createFlipCommand(selectedNodeId, axis));
    },
    [selectedNodeId, onCommand]
  );

  const handleDeselect = useCallback(() => {
    onNodeSelect(null);
  }, [onNodeSelect]);

  return (
    <div ref={containerRef} className="relative h-full w-full overflow-auto">
      {/* Fixed-width centered canvas (mobile preview) or fluid full-width. */}
      <div
        className={previewWidth == null ? 'h-full w-full' : 'mx-auto h-full'}
        style={previewWidth != null ? { width: `${previewWidth}px` } : undefined}
      >
        {!isReady && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-white/80">
            <div className="flex items-center gap-2 text-gray-500">
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-gray-300 border-t-blue-500" />
              加载中...
            </div>
          </div>
        )}
        <iframe
          ref={iframeRef}
          className="h-full w-full border-0"
          sandbox="allow-same-origin"
          title="Peach Editor Canvas"
        />
      </div>

      <SelectionGizmo
        selectedBox={selection.box}
        nodeId={selectedNodeId}
        tagName={selection.tagName}
        label={selection.label}
        iframeOffset={selection.iframeOffset}
        rotation={selection.rotation}
        onMove={handleMove}
        onResize={handleResize}
        onRotate={handleRotate}
        onFlip={handleFlip}
        onDeselect={handleDeselect}
      />
    </div>
  );
}
