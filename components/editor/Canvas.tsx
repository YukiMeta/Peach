'use client';

import { useRef, useEffect, useCallback, useState } from 'react';
import type { PageSnapshot } from '@/lib/snapshot/dom-snapshot';

interface CanvasProps {
  htmlContent: string;
  snapshot: PageSnapshot | null;
  selectedNodeId: string | null;
  onNodeSelect: (nodeId: string | null) => void;
  onSnapshotUpdate: (snapshot: PageSnapshot) => void;
  onIframeReady?: (iframe: HTMLIFrameElement) => void;
}

/**
 * Isolated iframe canvas for rendering imported HTML.
 *
 * The iframe runs in a sandboxed context. User clicks on elements
 * are captured and the corresponding vast-id is sent back.
 * The iframe is the ONLY layout solver — we never recalculate layout ourselves.
 */
export default function Canvas({
  htmlContent,
  snapshot,
  selectedNodeId,
  onNodeSelect,
  onSnapshotUpdate,
  onIframeReady,
}: CanvasProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [isReady, setIsReady] = useState(false);

  // Load HTML into iframe
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;

    setIsReady(false);

    const doc = iframe.contentDocument;
    if (!doc) return;

    doc.open();
    doc.write(htmlContent);
    doc.close();

    // Wait for rendering
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        setupIframeInteraction(iframe);
        setIsReady(true);
        onIframeReady?.(iframe);
      });
    });
  }, [htmlContent, onIframeReady]);

  // Highlight selected node
  useEffect(() => {
    if (!isReady || !iframeRef.current) return;
    const doc = iframeRef.current.contentDocument;
    if (!doc) return;

    // Remove previous highlight
    doc.querySelectorAll('[data-peach-highlight]').forEach((el) => {
      el.removeAttribute('data-peach-highlight');
      (el as HTMLElement).style.outline = '';
    });

    // Add new highlight
    if (selectedNodeId) {
      const el = doc.querySelector(`[data-vast-id="${selectedNodeId}"]`);
      if (el instanceof HTMLElement) {
        el.setAttribute('data-peach-highlight', 'true');
        el.style.outline = '2px solid #3b82f6';
        el.style.outlineOffset = '2px';
      }
    }
  }, [selectedNodeId, isReady]);

  const setupIframeInteraction = useCallback((iframe: HTMLIFrameElement) => {
    const doc = iframe.contentDocument;
    if (!doc) return;

    // Click handler — select elements
    doc.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const vastEl = target.closest('[data-vast-id]');
      if (vastEl) {
        e.preventDefault();
        e.stopPropagation();
        const id = vastEl.getAttribute('data-vast-id');
        if (id) onNodeSelect(id);

        // Capture fresh snapshot on click for latest layout data
        captureSnapshotFromIframe(iframe, (snap) => {
          if (snap) onSnapshotUpdate(snap);
        });
      }
    });

    // Hover handler — preview selection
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
  }, [onNodeSelect, onSnapshotUpdate]);

  return (
    <div className="h-full relative">
      {!isReady && (
        <div className="absolute inset-0 flex items-center justify-center bg-white/80 z-10">
          <div className="flex items-center gap-2 text-gray-500">
            <div className="w-4 h-4 border-2 border-gray-300 border-t-blue-500 rounded-full animate-spin" />
            加载中...
          </div>
        </div>
      )}
      <iframe
        ref={iframeRef}
        className="w-full h-full border-0"
        sandbox="allow-same-origin"
        title="Peach Editor Canvas"
      />
    </div>
  );
}

/**
 * Capture a PageSnapshot from the iframe's current state.
 * Uses the browser's live computed styles — no second layout engine.
 */
function captureSnapshotFromIframe(
  iframe: HTMLIFrameElement,
  callback: (snapshot: PageSnapshot | null) => void,
): void {
  try {
    const doc = iframe.contentDocument;
    if (!doc) { callback(null); return; }

    // This is a lightweight inline capture — full capture uses
    // the snapshot service from dom-snapshot.ts
    const rootEl = doc.body;
    if (!rootEl) { callback(null); return; }

    // For now, return a minimal snapshot placeholder
    // Full snapshot capture happens via the snapshot service
    // when the import pipeline runs
    callback(null);
  } catch {
    callback(null);
  }
}
