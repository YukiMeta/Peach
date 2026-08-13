'use client';

import { useState } from 'react';
import { motion } from 'framer-motion';
import {
  Type,
  Layout,
  RotateCw,
  Trash2,
  ArrowUp,
  ArrowDown,
  Check,
  RefreshCw,
  FlipHorizontal2,
  FlipVertical2,
} from 'lucide-react';
import type { VisualNode } from '@/lib/vast/types';
import type { EditCommand } from '@/lib/editor/commands';
import {
  createSetTextCommand,
  createReplaceImageCommand,
  createResizeCommand,
  createRotateCommand,
  createFlipCommand,
  createDeleteNodeCommand,
  createMoveUpCommand,
  createMoveDownCommand,
} from '@/lib/editor/commands';

interface PropertyPanelProps {
  node: VisualNode | null;
  onCommand: (cmd: EditCommand) => void;
}

type TabId = 'content' | 'layout' | 'transform';

// Shared styling (hoisted to module scope — static values, no re-creation per render).
const inputClass =
  'w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm';
const labelClass = 'block text-xs font-medium text-gray-700 mb-1';
const primaryBtnClass =
  'flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed';
const ghostBtnClass =
  'flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-gray-300 text-gray-700 text-xs font-medium hover:bg-gray-50 transition-colors';

export default function PropertyPanel({ node, onCommand }: PropertyPanelProps) {
  const [activeTab, setActiveTab] = useState<TabId>('content');

  if (!node) {
    return (
      <div className="h-full flex items-center justify-center text-gray-400 p-8">
        <div className="text-center">
          <Layout className="w-8 h-8 mx-auto mb-2 opacity-50" />
          <p className="text-sm">点击页面中的元素</p>
          <p className="text-xs mt-1">即可编辑属性</p>
        </div>
      </div>
    );
  }

  const kindLabel = {
    document: '页面',
    section: '区域',
    'layout-group': '容器',
    component: '组件',
    text: '文字',
    image: '图片',
    svg: '图标',
    shape: '形状',
    decoration: '装饰',
    'raster-layer': '图层',
  }[node.kind] || '节点';

  const tabs: { id: TabId; label: string; icon: typeof Type }[] = [
    { id: 'content', label: '内容', icon: Type },
    { id: 'layout', label: '布局', icon: Layout },
    { id: 'transform', label: '变换', icon: RotateCw },
  ];

  return (
    <div className="h-full overflow-auto">
      <div className="p-4">
        {/* Header */}
        <div className="mb-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-gray-900">
              {node.role || kindLabel}
            </h3>
            <span className="text-xs text-gray-400 font-mono">{node.id}</span>
          </div>
          <p className="text-xs text-gray-500 mt-0.5">{kindLabel}</p>
        </div>

        {/* Tabs */}
        <div className="flex gap-1 mb-4 border-b border-gray-200">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium transition-colors ${
                  activeTab === tab.id
                    ? 'text-blue-600 border-b-2 border-blue-600'
                    : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Active tab — keyed by node.id so the field state below re-seeds when
            the selection changes, without any effect-based sync. */}
        <PropertyForm
          key={node.id}
          node={node}
          activeTab={activeTab}
          onCommand={onCommand}
        />

        {/* Delete (always visible) */}
        <button
          onClick={() => onCommand(createDeleteNodeCommand(node.id))}
          className="mt-4 w-full flex items-center justify-center gap-2 py-2 border border-red-200 text-red-600 rounded-lg text-sm hover:bg-red-50 transition-colors"
        >
          <Trash2 className="w-4 h-4" />
          删除此节点
        </button>
      </div>
    </div>
  );
}

/**
 * The editable form for a single node. Because the parent renders this with
 * `key={node.id}`, React remounts it (and re-runs the `useState` initializers)
 * whenever the selection changes, so every field re-seeds from the new node.
 *
 * Commit strategy: text / size / rotation edits are buffered in local state and
 * pushed to the command engine only on an explicit 应用 click (image uses 替换).
 * This keeps one command per user intent on the undo stack instead of one per
 * keystroke. Structural actions (move up/down, flip) are single-shot buttons and
 * fire immediately.
 */
function PropertyForm({
  node,
  activeTab,
  onCommand,
}: {
  node: VisualNode;
  activeTab: TabId;
  onCommand: (cmd: EditCommand) => void;
}) {
  const desktop = node.layout.geometryByViewport?.desktop;

  const [text, setText] = useState(node.content?.text ?? '');
  const [imageUrl, setImageUrl] = useState(node.content?.assetId ?? '');
  const [width, setWidth] = useState(desktop ? String(Math.round(desktop.width)) : '');
  const [height, setHeight] = useState(desktop ? String(Math.round(desktop.height)) : '');
  const [rotate, setRotate] = useState('0');

  const isTextNode = node.kind === 'text' || Boolean(node.content?.text);

  const commitText = () => onCommand(createSetTextCommand(node.id, text));

  const commitImage = () => {
    const src = imageUrl.trim();
    if (!src) return;
    onCommand(createReplaceImageCommand(node.id, src));
  };

  const commitResize = () => {
    if (!desktop) return;
    const w = Number(width);
    const h = Number(height);
    if (!Number.isFinite(w) || !Number.isFinite(h)) return;
    onCommand(createResizeCommand(node.id, { ...desktop, width: w, height: h }));
  };

  const commitRotate = () => {
    const deg = Number(rotate);
    if (!Number.isFinite(deg)) return;
    onCommand(createRotateCommand(node.id, deg));
  };

  return (
    <>
      {/* 内容 */}
      {activeTab === 'content' && (
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="space-y-4"
        >
          {isTextNode && (
            <div className="space-y-2">
              <label className={labelClass}>文字内容</label>
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={3}
                className={`${inputClass} resize-vertical`}
                placeholder="输入文字..."
              />
              <button onClick={commitText} className={`${primaryBtnClass} w-full`}>
                <Check className="w-3.5 h-3.5" />
                应用
              </button>
            </div>
          )}

          {node.kind === 'image' && (
            <div className="space-y-2">
              <label className={labelClass}>图片地址</label>
              <input
                type="text"
                value={imageUrl}
                onChange={(e) => setImageUrl(e.target.value)}
                className={inputClass}
                placeholder="https://..."
              />
              <button onClick={commitImage} className={`${primaryBtnClass} w-full`}>
                <RefreshCw className="w-3.5 h-3.5" />
                替换
              </button>
              {node.content?.alt && (
                <div className="space-y-1">
                  <label className={labelClass}>替代文字</label>
                  <p className="text-xs text-gray-500">{node.content.alt}</p>
                </div>
              )}
            </div>
          )}
        </motion.div>
      )}

      {/* 布局 */}
      {activeTab === 'layout' && (
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="space-y-4"
        >
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={labelClass}>宽度 (px)</label>
              <input
                type="number"
                value={width}
                onChange={(e) => setWidth(e.target.value)}
                className={inputClass}
                placeholder="auto"
              />
            </div>
            <div>
              <label className={labelClass}>高度 (px)</label>
              <input
                type="number"
                value={height}
                onChange={(e) => setHeight(e.target.value)}
                className={inputClass}
                placeholder="auto"
              />
            </div>
          </div>
          <button
            onClick={commitResize}
            disabled={!desktop}
            className={`${primaryBtnClass} w-full`}
          >
            <Check className="w-3.5 h-3.5" />
            应用尺寸
          </button>

          <div className="pt-3 border-t border-gray-200">
            <label className={`${labelClass} mb-2`}>层叠顺序</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => onCommand(createMoveUpCommand(node.id))}
                className={ghostBtnClass}
              >
                <ArrowUp className="w-3.5 h-3.5" />
                上移
              </button>
              <button
                onClick={() => onCommand(createMoveDownCommand(node.id))}
                className={ghostBtnClass}
              >
                <ArrowDown className="w-3.5 h-3.5" />
                下移
              </button>
            </div>
          </div>
        </motion.div>
      )}

      {/* 变换 */}
      {activeTab === 'transform' && (
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="space-y-4"
        >
          <div>
            <label className={labelClass}>旋转角度 (deg)</label>
            <input
              type="number"
              value={rotate}
              onChange={(e) => setRotate(e.target.value)}
              className={inputClass}
              placeholder="0"
            />
          </div>
          <button onClick={commitRotate} className={`${primaryBtnClass} w-full`}>
            <Check className="w-3.5 h-3.5" />
            应用旋转
          </button>

          <div className="pt-3 border-t border-gray-200">
            <label className={`${labelClass} mb-2`}>镜像翻转</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => onCommand(createFlipCommand(node.id, 'x'))}
                className={ghostBtnClass}
              >
                <FlipHorizontal2 className="w-3.5 h-3.5" />
                水平镜像
              </button>
              <button
                onClick={() => onCommand(createFlipCommand(node.id, 'y'))}
                className={ghostBtnClass}
              >
                <FlipVertical2 className="w-3.5 h-3.5" />
                垂直镜像
              </button>
            </div>
          </div>
        </motion.div>
      )}
    </>
  );
}
