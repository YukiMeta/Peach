'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Box } from '@/lib/editor/geometry';
import { readTransform } from '@/lib/editor/geometry';
import {
  createFlipCommand,
  createMoveCommand,
  createResizeCommand,
  createRotateCommand,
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
  rotation: number;
}

const EMPTY_SELECTION: SelectionState = {
  box: null,
  iframeOffset: { x: 0, y: 0 },
  tagName: '',
  rotation: 0,
};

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
  }, []);

  // Load HTML into the sandboxed iframe.
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;

    setIsReady(false);
    setSelection(EMPTY_SELECTION);

    const doc = iframe.contentDocument;
    if (!doc) return;

    doc.open();
    doc.write(htmlContent);
    doc.close();

    // Wait for rendering, then wire interaction and report readiness.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        setupIframeInteraction(iframe);
        setIsReady(true);
        onIframeReadyRef.current(iframe);
      });
    });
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
      rotation: readTransform(el).rotateDeg,
    });
  }, [selectedNodeId]);

  // Re-measure whenever selection, revision, or iframe readiness changes.
  useLayoutEffect(() => {
    measure();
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
