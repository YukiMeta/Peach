'use client';

import { useState, useCallback } from 'react';
import { motion } from 'framer-motion';
import { Type, Palette, Layout, Trash2 } from 'lucide-react';
import type { VisualNode } from '@/lib/vast/types';

interface PropertyPanelProps {
  node: VisualNode | null;
  onUpdateText: (nodeId: string, text: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onUpdateStyle: (nodeId: string, prop: string, value: string) => void;
}

type TabId = 'content' | 'style';

export default function PropertyPanel({
  node,
  onUpdateText,
  onDeleteNode,
  onUpdateStyle,
}: PropertyPanelProps) {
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
          {[
            { id: 'content' as TabId, label: '内容', icon: Type },
            { id: 'style' as TabId, label: '样式', icon: Palette },
          ].map((tab) => {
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

        {/* Content Tab */}
        {activeTab === 'content' && (
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            className="space-y-4"
          >
            {/* Text editing */}
            {(node.kind === 'text' || node.content?.text) && (
              <div className="space-y-2">
                <label className="block text-xs font-medium text-gray-700">
                  文字内容
                </label>
                <textarea
                  value={node.content?.text || ''}
                  onChange={(e) => onUpdateText(node.id, e.target.value)}
                  rows={3}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm resize-vertical"
                  placeholder="输入文字..."
                />
              </div>
            )}

            {/* Image editing */}
            {node.kind === 'image' && (
              <div className="space-y-2">
                <label className="block text-xs font-medium text-gray-700">
                  图片地址
                </label>
                <input
                  type="text"
                  defaultValue={node.content?.assetId || ''}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm"
                  placeholder="https://..."
                />
                {node.content?.alt && (
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-gray-700">
                      替代文字
                    </label>
                    <p className="text-xs text-gray-500">{node.content.alt}</p>
                  </div>
                )}
              </div>
            )}

            {/* Node info */}
            <div className="pt-3 border-t border-gray-200">
              <h4 className="text-xs font-medium text-gray-500 uppercase mb-2">节点信息</h4>
              <div className="space-y-1 text-xs text-gray-600">
                <div className="flex justify-between">
                  <span>类型</span>
                  <span>{node.kind}</span>
                </div>
                <div className="flex justify-between">
                  <span>布局</span>
                  <span>{node.layout.mode}</span>
                </div>
                {node.moduleId && (
                  <div className="flex justify-between">
                    <span>所属模块</span>
                    <span>{node.moduleId}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span>置信度</span>
                  <span>{Math.round(node.confidence * 100)}%</span>
                </div>
              </div>
            </div>

            {/* Policies */}
            <div className="pt-3 border-t border-gray-200">
              <h4 className="text-xs font-medium text-gray-500 uppercase mb-2">编辑策略</h4>
              <div className="space-y-1 text-xs text-gray-600">
                <div className="flex justify-between">
                  <span>文字溢出</span>
                  <span>{node.policies.textOverflow}</span>
                </div>
                <div className="flex justify-between">
                  <span>移动</span>
                  <span>{node.policies.move}</span>
                </div>
                <div className="flex justify-between">
                  <span>删除</span>
                  <span>{node.policies.delete}</span>
                </div>
                <div className="flex justify-between">
                  <span>缩放</span>
                  <span>{node.policies.resize}</span>
                </div>
              </div>
            </div>

            {/* Delete button */}
            <button
              onClick={() => onDeleteNode(node.id)}
              className="w-full flex items-center justify-center gap-2 py-2 border border-red-200 text-red-600 rounded-lg text-sm hover:bg-red-50 transition-colors"
            >
              <Trash2 className="w-4 h-4" />
              删除此节点
            </button>
          </motion.div>
        )}

        {/* Style Tab */}
        {activeTab === 'style' && (
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            className="space-y-4"
          >
            <div className="space-y-2">
              <label className="block text-xs font-medium text-gray-700">
                内联样式
              </label>
              <p className="text-xs text-gray-400">
                样式编辑通过 AI Patch 操作完成。选择元素后，输入自然语言指令如「把这个标题变大」「改为红色」。
              </p>
            </div>
          </motion.div>
        )}
      </div>
    </div>
  );
}
