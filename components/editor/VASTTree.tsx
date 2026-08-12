'use client';

import { motion } from 'framer-motion';
import {
  ChevronRight,
  ChevronDown,
  Type,
  Image,
  Layout,
  Square,
  Trash2,
  Eye,
} from 'lucide-react';
import type { VisualAST, VisualModule, VisualNode } from '@/lib/vast/types';

interface VASTTreeProps {
  ast: VisualAST | null;
  selectedNodeId: string | null;
  expandedModules: Set<string>;
  onSelectNode: (nodeId: string) => void;
  onToggleModule: (moduleId: string) => void;
  onDeleteNode: (nodeId: string) => void;
}

const kindIcons: Record<string, typeof Type> = {
  document: Layout,
  section: Layout,
  'layout-group': Square,
  component: Square,
  text: Type,
  image: Image,
  svg: Image,
  shape: Square,
  decoration: Eye,
  'raster-layer': Image,
};

const kindLabels: Record<string, string> = {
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
};

export default function VASTTree({
  ast,
  selectedNodeId,
  expandedModules,
  onSelectNode,
  onToggleModule,
  onDeleteNode,
}: VASTTreeProps) {
  if (!ast) {
    return (
      <div className="h-full flex items-center justify-center text-gray-400 p-8">
        <div className="text-center">
          <Layout className="w-8 h-8 mx-auto mb-2 opacity-50" />
          <p className="text-sm">导入 HTML 后</p>
          <p className="text-xs mt-1">这里会显示页面结构</p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto">
      <div className="p-4">
        <h3 className="text-sm font-semibold text-gray-900 uppercase tracking-wide mb-3">
          页面结构
        </h3>

        {/* Modules */}
        {ast.modules.map((mod) => (
          <ModuleSection
            key={mod.id}
            module={mod}
            ast={ast}
            selectedNodeId={selectedNodeId}
            isExpanded={expandedModules.has(mod.id)}
            onToggle={() => onToggleModule(mod.id)}
            onSelectNode={onSelectNode}
            onDeleteNode={onDeleteNode}
          />
        ))}

        {/* Node count */}
        <div className="mt-4 pt-3 border-t border-gray-200">
          <p className="text-xs text-gray-400">
            {Object.keys(ast.nodes).length} 个节点 · {ast.modules.length} 个模块
          </p>
          {ast.modules.length === 0 && (
            <p className="text-xs text-amber-500 mt-1">
              未检测到模块 — 可能页面结构较简单
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function ModuleSection({
  module,
  ast,
  selectedNodeId,
  isExpanded,
  onToggle,
  onSelectNode,
  onDeleteNode,
}: {
  module: VisualModule;
  ast: VisualAST;
  selectedNodeId: string | null;
  isExpanded: boolean;
  onToggle: () => void;
  onSelectNode: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
}) {
  const Icon = ChevronRight;
  const moduleLabel = {
    hero: 'Hero',
    header: '头部',
    features: '功能',
    gallery: '画廊',
    content: '内容',
    cta: 'CTA',
    footer: '底部',
    nav: '导航',
    unknown: '模块',
  }[module.type];

  // Get top-level nodes in this module
  const rootNode = ast.nodes[module.rootNodeId];
  const editableNodes = module.childNodeIds
    .map((id) => ast.nodes[id])
    .filter((n) => n && n.kind !== 'layout-group') as VisualNode[];

  return (
    <div className="mb-1">
      {/* Module Header */}
      <button
        onClick={onToggle}
        className="w-full flex items-center gap-2 py-2 px-2 rounded-lg hover:bg-gray-50 text-left"
      >
        {isExpanded ? (
          <ChevronDown className="w-4 h-4 text-gray-400 flex-shrink-0" />
        ) : (
          <ChevronRight className="w-4 h-4 text-gray-400 flex-shrink-0" />
        )}
        <span className="text-sm font-medium text-gray-700 truncate">
          {moduleLabel}
        </span>
        <span className="text-xs text-gray-400 ml-auto">
          {editableNodes.length}
        </span>
      </button>

      {/* Module Children */}
      {isExpanded && (
        <motion.div
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: 'auto' }}
          className="ml-4 space-y-0.5"
        >
          {editableNodes.slice(0, 20).map((node) => {
            const KindIcon = kindIcons[node.kind] || Square;
            const isSelected = selectedNodeId === node.id;

            return (
              <div
                key={node.id}
                className="group flex items-center gap-2 py-1.5 px-2 rounded cursor-pointer hover:bg-gray-50"
                style={{
                  backgroundColor: isSelected ? '#eff6ff' : undefined,
                  color: isSelected ? '#2563eb' : undefined,
                }}
                onClick={() => onSelectNode(node.id)}
              >
                <KindIcon className="w-3.5 h-3.5 flex-shrink-0 text-gray-400" />
                <span className="text-xs truncate flex-1">
                  {node.content?.text?.slice(0, 30) ||
                    node.role ||
                    kindLabels[node.kind]}
                </span>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteNode(node.id);
                  }}
                  className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-red-100 text-gray-400 hover:text-red-500"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            );
          })}
          {editableNodes.length > 20 && (
            <p className="text-xs text-gray-400 py-1">
              ... 还有 {editableNodes.length - 20} 个节点
            </p>
          )}
        </motion.div>
      )}
    </div>
  );
}
