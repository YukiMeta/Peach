'use client';

import { useState, useCallback, useEffect, useReducer } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Sparkles,
  Undo,
  Redo,
  Download,
  Layout,
  PanelLeft,
  PanelRight,
} from 'lucide-react';
import { importHTML, parseFullDocument } from '@/lib/importer/html-importer';
import { compileVisualAST } from '@/lib/vast/compiler';
import type { VisualAST, VisualNode } from '@/lib/vast/types';
import type { PatchTransaction, VisualPatch } from '@/lib/vast/patch';
import type { PageSnapshot } from '@/lib/snapshot/dom-snapshot';
import {
  createPatchLog,
  pushPatch,
  undoPatch,
  redoPatch,
} from '@/lib/patch/patch-engine';

import ImportPanel from '@/components/editor/ImportPanel';
import Canvas from '@/components/editor/Canvas';
import VASTTree from '@/components/editor/VASTTree';
import PropertyPanel from '@/components/editor/PropertyPanel';
import GenerationModal from '@/components/editor/GenerationModal';
import { generatePage, GenerationPrompt } from '@/lib/editor/generator';

// ── State ────────────────────────────────────────────────────

interface EditorAppState {
  // Import
  htmlSource: string;
  htmlCleaned: string;
  sourceName: string;
  isImported: boolean;
  isImporting: boolean;

  // VAST
  ast: VisualAST | null;

  // Selection
  selectedNodeId: string | null;
  expandedModules: Set<string>;

  // Undo/Redo
  patchLog: ReturnType<typeof createPatchLog>;

  // Generation (legacy)
  showGenerationModal: boolean;
  isGenerating: boolean;
}

type EditorAction =
  | { type: 'START_IMPORT' }
  | { type: 'IMPORT_DONE'; htmlSource: string; htmlCleaned: string; ast: VisualAST; sourceName: string }
  | { type: 'SET_HTML'; html: string }
  | { type: 'SELECT_NODE'; nodeId: string | null }
  | { type: 'TOGGLE_MODULE'; moduleId: string }
  | { type: 'APPLY_PATCH'; transaction: PatchTransaction }
  | { type: 'UNDO' }
  | { type: 'REDO' }
  | { type: 'SHOW_GENERATION_MODAL'; show: boolean }
  | { type: 'SET_GENERATING'; generating: boolean };

function initialState(): EditorAppState {
  return {
    htmlSource: '',
    htmlCleaned: '',
    sourceName: '',
    isImported: false,
    isImporting: false,
    ast: null,
    selectedNodeId: null,
    expandedModules: new Set(),
    patchLog: createPatchLog(),
    showGenerationModal: false,
    isGenerating: false,
  };
}

function editorReducer(state: EditorAppState, action: EditorAction): EditorAppState {
  switch (action.type) {
    case 'START_IMPORT':
      return { ...state, isImporting: true };

    case 'IMPORT_DONE':
      return {
        ...state,
        isImporting: false,
        isImported: true,
        htmlSource: action.htmlSource,
        htmlCleaned: action.htmlCleaned,
        ast: action.ast,
        sourceName: action.sourceName,
        // Auto-expand all modules
        expandedModules: new Set(action.ast.modules.map((m) => m.id)),
      };

    case 'SET_HTML':
      return { ...state, htmlCleaned: action.html };

    case 'SELECT_NODE':
      return { ...state, selectedNodeId: action.nodeId };

    case 'TOGGLE_MODULE': {
      const next = new Set(state.expandedModules);
      if (next.has(action.moduleId)) {
        next.delete(action.moduleId);
      } else {
        next.add(action.moduleId);
      }
      return { ...state, expandedModules: next };
    }

    case 'APPLY_PATCH':
      return {
        ...state,
        patchLog: pushPatch(state.patchLog, action.transaction),
      };

    case 'UNDO':
      return { ...state, patchLog: state.patchLog }; // Handled via callback

    case 'REDO':
      return { ...state, patchLog: state.patchLog }; // Handled via callback

    case 'SHOW_GENERATION_MODAL':
      return { ...state, showGenerationModal: action.show };

    case 'SET_GENERATING':
      return { ...state, isGenerating: action.generating };

    default:
      return state;
  }
}

// ── Page Component ───────────────────────────────────────────

export default function EditorPage() {
  const [state, dispatch] = useReducer(editorReducer, null, initialState);
  const [iframeEl, setIframeEl] = useState<HTMLIFrameElement | null>(null);

  // ── Import Handler ──────────────────────────────────────────

  const handleImport = useCallback(async (html: string, source: string) => {
    dispatch({ type: 'START_IMPORT' });

    try {
      // Parse and clean HTML
      const result = parseFullDocument(html);

      // Build a simple snapshot (in-browser, mock for now)
      // Future: full PageSnapshot via iframe capture
      const mockSnapshot = buildMockSnapshot(result.bodyHTML, result.sourceHash);

      // Compile Visual AST
      const ast = compileVisualAST(mockSnapshot);

      dispatch({
        type: 'IMPORT_DONE',
        htmlSource: html,
        htmlCleaned: wrapFullHTML(result.headStyles, result.bodyHTML, result.title),
        ast,
        sourceName: source,
      });
    } catch (err) {
      console.error('Import failed:', err);
      dispatch({ type: 'SET_GENERATING', generating: false });
    }
  }, []);

  // ── Text Edit Handler ──────────────────────────────────────

  const handleUpdateText = useCallback(
    (nodeId: string, text: string) => {
      if (!state.ast) return;

      const node = state.ast.nodes[nodeId];
      if (!node) return;

      const patch: VisualPatch = {
        type: 'set-text',
        nodeId,
        value: text,
      };

      const transaction: PatchTransaction = {
        id: `tx-${Date.now()}`,
        operations: [patch],
        preconditions: [],
        allowedImpactNodes: [nodeId, ...getAncestorIds(nodeId, state.ast)],
        protectedNodes: [],
        inverseOperations: [
          {
            type: 'set-text',
            nodeId,
            value: node.content?.text || '',
          },
        ],
        validationProfile: 'content',
        description: `Edit text of ${nodeId}`,
        source: 'user',
      };

      // Apply to iframe
      if (iframeEl?.contentDocument) {
        const el = iframeEl.contentDocument.querySelector(`[data-vast-id="${nodeId}"]`);
        if (el) el.textContent = text;
      }

      // Update VAST
      const updatedNode = { ...node, content: { ...node.content, text } };
      const updatedAst = {
        ...state.ast,
        nodes: { ...state.ast.nodes, [nodeId]: updatedNode },
      };

      dispatch({ type: 'APPLY_PATCH', transaction });
    },
    [state.ast, iframeEl],
  );

  // ── Delete Handler ─────────────────────────────────────────

  const handleDeleteNode = useCallback(
    (nodeId: string) => {
      if (!state.ast) return;

      const node = state.ast.nodes[nodeId];
      if (!node) return;

      // Apply to iframe
      if (iframeEl?.contentDocument) {
        const el = iframeEl.contentDocument.querySelector(`[data-vast-id="${nodeId}"]`);
        if (el?.parentElement) {
          el.parentElement.removeChild(el);
        }
      }

      const transaction: PatchTransaction = {
        id: `tx-${Date.now()}`,
        operations: [{ type: 'delete-node', nodeId, compactPolicy: 'compact' }],
        preconditions: [],
        allowedImpactNodes: [nodeId, node.parentId || '', ...(node.parentId ? getAncestorIds(node.parentId, state.ast) : [])],
        protectedNodes: [],
        inverseOperations: [],
        validationProfile: 'layout',
        description: `Delete node ${nodeId}`,
        source: 'user',
      };

      dispatch({ type: 'APPLY_PATCH', transaction });
      dispatch({ type: 'SELECT_NODE', nodeId: null });
    },
    [state.ast, iframeEl],
  );

  // ── Undo / Redo ────────────────────────────────────────────

  const handleUndo = useCallback(() => {
    if (iframeEl) {
      const { log } = undoPatch(state.patchLog, iframeEl.contentDocument?.body || iframeEl);
      // Force re-render by toggling
    }
  }, [state.patchLog, iframeEl]);

  const handleRedo = useCallback(() => {
    if (iframeEl) {
      redoPatch(state.patchLog, iframeEl.contentDocument?.body || iframeEl);
    }
  }, [state.patchLog, iframeEl]);

  // ── Export ─────────────────────────────────────────────────

  const handleExport = useCallback(() => {
    if (!iframeEl?.contentDocument) return;
    const html = '<!DOCTYPE html>\n' + iframeEl.contentDocument.documentElement.outerHTML;
    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${state.sourceName || 'peach-export'}.html`;
    a.click();
    URL.revokeObjectURL(url);
  }, [iframeEl, state.sourceName]);

  // ── Legacy AI Generation ───────────────────────────────────

  const handleGenerate = useCallback(
    async (prompt: GenerationPrompt) => {
      dispatch({ type: 'SET_GENERATING', generating: true });
      try {
        const result = await generatePage(prompt);
        // Convert old block document to HTML string for import
        const html = documentToHTML(result.document);
        await handleImport(html, `${prompt.topic}.html`);
      } catch (err) {
        console.error('AI generation failed:', err);
      } finally {
        dispatch({ type: 'SET_GENERATING', generating: false });
        dispatch({ type: 'SHOW_GENERATION_MODAL', show: false });
      }
    },
    [handleImport],
  );

  // ── Keyboard Shortcuts ─────────────────────────────────────

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      }
      if ((e.metaKey || e.ctrlKey) && e.key === 'z' && e.shiftKey) {
        e.preventDefault();
        handleRedo();
      }
      if ((e.metaKey || e.ctrlKey) && e.key === 'n') {
        e.preventDefault();
        dispatch({ type: 'SHOW_GENERATION_MODAL', show: true });
      }
      if (e.key === 'Escape') {
        dispatch({ type: 'SELECT_NODE', nodeId: null });
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (state.selectedNodeId && document.activeElement === document.body) {
          handleDeleteNode(state.selectedNodeId);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleUndo, handleRedo, handleDeleteNode, state.selectedNodeId]);

  // ── Render ─────────────────────────────────────────────────

  const selectedNode = state.ast && state.selectedNodeId
    ? state.ast.nodes[state.selectedNodeId] || null
    : null;

  // Sidebar visibility
  const showLeftSidebar = state.isImported;
  const showRightSidebar = state.isImported && selectedNode;

  return (
    <div className="h-screen flex flex-col bg-gray-50">
      {/* Header */}
      <header className="bg-white border-b border-gray-200 px-6 py-3 flex items-center justify-between flex-shrink-0">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="text-xl">🍑</span>
            <span className="font-semibold text-lg text-gray-900">Peach</span>
          </div>

          {state.isImported && (
            <>
              <div className="h-5 w-px bg-gray-200" />
              <span className="text-sm text-gray-500 truncate max-w-[200px]">
                {state.sourceName}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2">
          {/* AI Generate */}
          <button
            onClick={() => dispatch({ type: 'SHOW_GENERATION_MODAL', show: true })}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-gradient-to-r from-blue-600 to-purple-600 text-white rounded-lg text-xs font-medium hover:opacity-90"
          >
            <Sparkles className="w-3.5 h-3.5" />
            AI 生成
          </button>

          {state.isImported && (
            <>
              {/* Undo/Redo */}
              <button
                onClick={handleUndo}
                disabled={state.patchLog.undoStack.length === 0}
                className="p-1.5 rounded-lg hover:bg-gray-100 disabled:opacity-30"
                title="撤销 (⌘Z)"
              >
                <Undo className="w-4 h-4" />
              </button>
              <button
                onClick={handleRedo}
                disabled={state.patchLog.redoStack.length === 0}
                className="p-1.5 rounded-lg hover:bg-gray-100 disabled:opacity-30"
                title="重做 (⌘⇧Z)"
              >
                <Redo className="w-4 h-4" />
              </button>

              <div className="h-5 w-px bg-gray-200" />

              {/* Export */}
              <button
                onClick={handleExport}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-900 text-white rounded-lg text-xs font-medium hover:bg-gray-800"
              >
                <Download className="w-3.5 h-3.5" />
                导出
              </button>
            </>
          )}
        </div>
      </header>

      {/* Main Content */}
      <div className="flex-1 flex overflow-hidden">
        {/* Left Sidebar — VAST Tree */}
        {showLeftSidebar && (
          <div className="w-64 bg-white border-r border-gray-200 flex-shrink-0">
            <VASTTree
              ast={state.ast}
              selectedNodeId={state.selectedNodeId}
              expandedModules={state.expandedModules}
              onSelectNode={(id) => dispatch({ type: 'SELECT_NODE', nodeId: id })}
              onToggleModule={(id) => dispatch({ type: 'TOGGLE_MODULE', moduleId: id })}
              onDeleteNode={handleDeleteNode}
            />
          </div>
        )}

        {/* Center — Canvas or Import */}
        <div className="flex-1">
          {state.isImported ? (
            <Canvas
              htmlContent={state.htmlCleaned}
              snapshot={null}
              selectedNodeId={state.selectedNodeId}
              onNodeSelect={(id) => dispatch({ type: 'SELECT_NODE', nodeId: id })}
              onSnapshotUpdate={() => {}}
              onIframeReady={setIframeEl}
            />
          ) : (
            <ImportPanel onImport={handleImport} isImporting={state.isImporting} />
          )}
        </div>

        {/* Right Sidebar — Property Panel */}
        {showRightSidebar && (
          <div className="w-72 bg-white border-l border-gray-200 flex-shrink-0">
            <PropertyPanel
              node={selectedNode}
              onUpdateText={handleUpdateText}
              onDeleteNode={handleDeleteNode}
              onUpdateStyle={(nodeId, prop, value) => {
                // Style updates go through patch system
                console.log('Style update:', nodeId, prop, value);
              }}
            />
          </div>
        )}
      </div>

      {/* Generation Modal (legacy) */}
      <GenerationModal
        isOpen={state.showGenerationModal}
        onClose={() => dispatch({ type: 'SHOW_GENERATION_MODAL', show: false })}
        onGenerate={handleGenerate}
        isGenerating={state.isGenerating}
      />
    </div>
  );
}

// ── Helpers ──────────────────────────────────────────────────

function getAncestorIds(nodeId: string, ast: VisualAST): string[] {
  const ids: string[] = [];
  let current = ast.nodes[nodeId];
  while (current?.parentId) {
    ids.push(current.parentId);
    current = ast.nodes[current.parentId];
  }
  return ids;
}

function wrapFullHTML(headStyles: string, bodyHTML: string, title: string): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title || 'Peach 页面'}</title>
  ${headStyles}
</head>
<body>
  ${bodyHTML}
</body>
</html>`;
}

function buildMockSnapshot(bodyHTML: string, sourceHash: string): PageSnapshot {
  return {
    id: `snap-${Date.now()}`,
    timestamp: new Date(),
    sourceHash,
    domNodes: new Map(),
    rootVastId: 'v0',
    cssRules: [],
    computedStyles: new Map(),
    layouts: new Map(),
    assets: [],
  };
}

function documentToHTML(doc: import('@/lib/types').Document): string {
  const blocks = doc.blocks
    .filter((b) => b.config.visible)
    .map((b) => {
      return `<section data-vast-id="gen-${b.id}">
  ${b.data.title ? `<h2>${b.data.title}</h2>` : ''}
  ${b.data.subtitle ? `<p>${b.data.subtitle}</p>` : ''}
  ${b.data.description ? `<p>${b.data.description}</p>` : ''}
</section>`;
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <title>${doc.config.title}</title>
  <script src="https://cdn.tailwindcss.com"><\/script>
</head>
<body>
  <div class="max-w-5xl mx-auto px-4 py-16">
    ${blocks}
  </div>
</body>
</html>`;
}
