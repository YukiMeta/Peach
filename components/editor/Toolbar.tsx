'use client';

import {
  Plus,
  Type,
  Image,
  Copy,
  ArrowUp,
  ArrowDown,
  Trash2,
} from 'lucide-react';
import type { EditCommand } from '@/lib/editor/commands';
import {
  createAddNodeCommand,
  createDuplicateNodeCommand,
  createMoveUpCommand,
  createMoveDownCommand,
  createDeleteNodeCommand,
} from '@/lib/editor/commands';

interface ToolbarProps {
  selectedNodeId: string | null;
  onCommand: (cmd: EditCommand) => void;
}

const btnClass =
  'flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-gray-700 hover:bg-gray-100 transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
const dangerBtnClass = `${btnClass} text-red-600 hover:bg-red-50`;

/**
 * Bottom action toolbar for structural edits (add / duplicate / reorder / delete).
 *
 * Add-parent choice: when an element is selected we add the new node as a child
 * of that selection; otherwise we fall back to `'v0'` — the id injected onto the
 * body element (`data-vast-id="v0"`) — so new nodes land in the document body.
 */
export default function Toolbar({ selectedNodeId, onCommand }: ToolbarProps) {
  const addParentId = selectedNodeId ?? 'v0';
  const hasSelection = selectedNodeId !== null;

  return (
    <div className="flex items-center gap-1 px-3 py-2 bg-white border-t border-gray-200">
      <button
        onClick={() => onCommand(createAddNodeCommand(addParentId, 'text'))}
        className={btnClass}
      >
        <Plus className="w-3.5 h-3.5" />
        <Type className="w-3.5 h-3.5" />
        文字
      </button>

      <button
        onClick={() => onCommand(createAddNodeCommand(addParentId, 'image'))}
        className={btnClass}
      >
        <Plus className="w-3.5 h-3.5" />
        <Image className="w-3.5 h-3.5" />
        图片
      </button>

      <div className="w-px h-5 bg-gray-200 mx-1" />

      <button
        onClick={() =>
          selectedNodeId && onCommand(createDuplicateNodeCommand(selectedNodeId))
        }
        disabled={!hasSelection}
        className={btnClass}
      >
        <Copy className="w-3.5 h-3.5" />
        复制模块
      </button>

      <button
        onClick={() =>
          selectedNodeId && onCommand(createMoveUpCommand(selectedNodeId))
        }
        disabled={!hasSelection}
        className={btnClass}
      >
        <ArrowUp className="w-3.5 h-3.5" />
        上移
      </button>

      <button
        onClick={() =>
          selectedNodeId && onCommand(createMoveDownCommand(selectedNodeId))
        }
        disabled={!hasSelection}
        className={btnClass}
      >
        <ArrowDown className="w-3.5 h-3.5" />
        下移
      </button>

      <button
        onClick={() =>
          selectedNodeId && onCommand(createDeleteNodeCommand(selectedNodeId))
        }
        disabled={!hasSelection}
        className={dangerBtnClass}
      >
        <Trash2 className="w-3.5 h-3.5" />
        删除
      </button>
    </div>
  );
}
