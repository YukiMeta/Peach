'use client';

import { useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import type { Box } from '@/lib/editor/geometry';

type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
type DragMode = 'move' | 'resize' | 'rotate';

interface DragSession {
  mode: DragMode;
  handle: ResizeHandle | null;
  pointerId: number;
  startX: number;
  startY: number;
  startBox: Box;
  startRotation: number;
  moved: boolean;
}

interface SelectionGizmoProps {
  /** Selected element's bounding box, in PARENT (overlay) coordinates. */
  selectedBox: Box | null;
  nodeId: string | null;
  /** Selected element's tagName (lowercase). */
  tagName: string;
  /** Human-readable label shown on the selection badge (text snippet or kind). */
  label: string;
  /** Offset to subtract from parent coords to get iframe-local (readBox) coords. */
  iframeOffset: { x: number; y: number };
  /** Current absolute rotation of the element, in degrees. */
  rotation: number;
  /** Fire on drag END with total pointer delta (parent px == iframe px). */
  onMove: (dx: number, dy: number) => void;
  /** Fire on drag END with the new box in IFRAME-LOCAL coords. */
  onResize: (newBox: Box) => void;
  /** Fire on drag END with the new absolute rotation (deg). */
  onRotate: (deg: number) => void;
  /** Fire on flip-button click. */
  onFlip: (axis: 'x' | 'y') => void;
  /** Click empty canvas (wired by Canvas; actual detection happens in the iframe). */
  onDeselect: () => void;
}

const MIN_SIZE = 4;
const HANDLE_SIZE = 12;
const CLICK_THRESHOLD = 3; // px

const RESIZE_HANDLES: { id: ResizeHandle; style: CSSProperties; cursor: string }[] = [
  { id: 'nw', style: { left: -HANDLE_SIZE / 2, top: -HANDLE_SIZE / 2 }, cursor: 'nwse-resize' },
  { id: 'n', style: { left: '50%', top: -HANDLE_SIZE / 2, transform: 'translateX(-50%)' }, cursor: 'ns-resize' },
  { id: 'ne', style: { right: -HANDLE_SIZE / 2, top: -HANDLE_SIZE / 2 }, cursor: 'nesw-resize' },
  { id: 'e', style: { right: -HANDLE_SIZE / 2, top: '50%', transform: 'translateY(-50%)' }, cursor: 'ew-resize' },
  { id: 'se', style: { right: -HANDLE_SIZE / 2, bottom: -HANDLE_SIZE / 2 }, cursor: 'nwse-resize' },
  { id: 's', style: { left: '50%', bottom: -HANDLE_SIZE / 2, transform: 'translateX(-50%)' }, cursor: 'ns-resize' },
  { id: 'sw', style: { left: -HANDLE_SIZE / 2, bottom: -HANDLE_SIZE / 2 }, cursor: 'nesw-resize' },
  { id: 'w', style: { left: -HANDLE_SIZE / 2, top: '50%', transform: 'translateY(-50%)' }, cursor: 'ew-resize' },
];

/**
 * Resize the box by dragging `handle` by (dx, dy), keeping the opposite edge
 * anchored and clamping to a minimum size.
 */
function resizeBox(start: Box, handle: ResizeHandle, dx: number, dy: number): Box {
  let left = start.x;
  let top = start.y;
  let right = start.x + start.width;
  let bottom = start.y + start.height;

  if (handle === 'nw' || handle === 'w' || handle === 'sw') left += dx;
  if (handle === 'ne' || handle === 'e' || handle === 'se') right += dx;
  if (handle === 'nw' || handle === 'n' || handle === 'ne') top += dy;
  if (handle === 'sw' || handle === 's' || handle === 'se') bottom += dy;

  if (right - left < MIN_SIZE) {
    if (handle === 'nw' || handle === 'w' || handle === 'sw') left = right - MIN_SIZE;
    else right = left + MIN_SIZE;
  }
  if (bottom - top < MIN_SIZE) {
    if (handle === 'nw' || handle === 'n' || handle === 'ne') top = bottom - MIN_SIZE;
    else bottom = top + MIN_SIZE;
  }

  return { x: left, y: top, width: right - left, height: bottom - top };
}

function normalizeAngle(deg: number): number {
  let d = deg % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

/**
 * On-canvas selection UI: outline box, 8 resize handles, a rotate handle, and
 * flip buttons, all positioned over the selected element in PARENT coordinates.
 *
 * The overlay container is `pointer-events: none` so clicks pass through to the
 * iframe (select another element / deselect); only the interactive children
 * (box, handles, buttons) opt back into `pointer-events: auto`.
 */
export default function SelectionGizmo({
  selectedBox,
  nodeId,
  tagName,
  label,
  iframeOffset,
  rotation,
  onMove,
  onResize,
  onRotate,
  onFlip,
  onDeselect,
}: SelectionGizmoProps) {
  const [liveBox, setLiveBox] = useState<Box | null>(null);
  const dragRef = useRef<DragSession | null>(null);

  if (!selectedBox || !nodeId) return null;

  const box = liveBox ?? selectedBox;

  const startDrag = (
    e: ReactPointerEvent<HTMLElement>,
    mode: DragMode,
    handle: ResizeHandle | null
  ) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = {
      mode,
      handle,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startBox: selectedBox,
      startRotation: rotation,
      moved: false,
    };
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;

    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < CLICK_THRESHOLD) return;
    drag.moved = true;

    if (drag.mode === 'move') {
      setLiveBox({ ...drag.startBox, x: drag.startBox.x + dx, y: drag.startBox.y + dy });
    } else if (drag.mode === 'resize') {
      setLiveBox(resizeBox(drag.startBox, drag.handle!, dx, dy));
    }
    // rotate: no live preview — the element only rotates once the command applies.
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;

    dragRef.current = null;
    setLiveBox(null);
    if (!drag.moved) return; // under threshold — treat as a click, not a drag

    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;

    if (drag.mode === 'move') {
      onMove(dx, dy);
    } else if (drag.mode === 'resize') {
      const newBox = resizeBox(drag.startBox, drag.handle!, dx, dy);
      onResize({
        x: newBox.x - iframeOffset.x,
        y: newBox.y - iframeOffset.y,
        width: newBox.width,
        height: newBox.height,
      });
    } else if (drag.mode === 'rotate') {
      const cx = drag.startBox.x + drag.startBox.width / 2;
      const cy = drag.startBox.y + drag.startBox.height / 2;
      const startAngle = Math.atan2(drag.startY - cy, drag.startX - cx);
      const endAngle = Math.atan2(e.clientY - cy, e.clientX - cx);
      const deltaDeg = ((endAngle - startAngle) * 180) / Math.PI;
      onRotate(normalizeAngle(drag.startRotation + deltaDeg));
    }
  };

  const handlePointerCancel = () => {
    dragRef.current = null;
    setLiveBox(null);
  };

  return (
    <div className="pointer-events-none absolute inset-0">
      {/* Selection box — move drag surface */}
      <div
        data-tag={tagName}
        className="absolute border-2 border-blue-500 bg-blue-500/20"
        style={{
          left: box.x,
          top: box.y,
          width: box.width,
          height: box.height,
          pointerEvents: 'auto',
          cursor: 'move',
          boxShadow: '0 0 0 1px rgba(59,130,246,0.25), 0 2px 10px rgba(59,130,246,0.20)',
        }}
        onPointerDown={(e) => startDrag(e, 'move', null)}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
      >
        {/* Name badge — always inside the top-left so it never clips */}
        {label && (
          <div
            className="absolute left-0 top-0 rounded-br bg-blue-600 px-1.5 py-0.5 text-[10px] font-medium leading-none text-white"
            style={{ pointerEvents: 'none' }}
          >
            {label}
          </div>
        )}

        {/* 8 resize handles */}
        {RESIZE_HANDLES.map((h) => (
          <div
            key={h.id}
            className="absolute rounded-[2px] border border-blue-600 bg-white"
            style={{
              ...h.style,
              width: HANDLE_SIZE,
              height: HANDLE_SIZE,
              pointerEvents: 'auto',
              cursor: h.cursor,
            }}
            onPointerDown={(e) => startDrag(e, 'resize', h.id)}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
          />
        ))}

        {/* Rotate handle (above top edge) */}
        <div
          className="pointer-events-none absolute left-1/2 flex -translate-x-1/2 flex-col items-center"
          style={{ top: -30 }}
        >
          <div
            className="flex h-5 w-5 cursor-grab items-center justify-center rounded-full border border-blue-600 bg-white"
            style={{ pointerEvents: 'auto' }}
            title="旋转"
            onPointerDown={(e) => startDrag(e, 'rotate', null)}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
          >
            <div className="h-2 w-2 rounded-full bg-blue-500" />
          </div>
          <div className="h-2.5 w-px bg-blue-500" />
        </div>

        {/* Flip buttons (below bottom-right corner) */}
        <div className="absolute right-0 flex gap-1" style={{ bottom: -30, pointerEvents: 'auto' }}>
          <button
            type="button"
            title="水平翻转"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onFlip('x')}
            className="flex h-6 w-6 items-center justify-center rounded border border-blue-500 bg-white text-xs text-blue-600 hover:bg-blue-50"
          >
            ↔
          </button>
          <button
            type="button"
            title="垂直翻转"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onFlip('y')}
            className="flex h-6 w-6 items-center justify-center rounded border border-blue-500 bg-white text-xs text-blue-600 hover:bg-blue-50"
          >
            ↕
          </button>
        </div>
      </div>
    </div>
  );
}
