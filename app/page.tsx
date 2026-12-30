'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Sparkles,
  Undo,
  Redo,
  Download,
  Monitor,
  Smartphone,
  Presentation,
  Loader2,
} from 'lucide-react';
import { exportDocumentToPptx } from '@/lib/exporter';
import { parseFullDocument } from '@/lib/importer/html-importer';
import { compileVisualAST } from '@/lib/vast/compiler';
import type { VisualAST } from '@/lib/vast/types';
import { captureFullSnapshot } from '@/lib/snapshot/dom-snapshot';
import type { EditCommand } from '@/lib/editor/commands';
import {
  createEditHistory,
  createDeleteNodeCommand,
} from '@/lib/editor/commands';

import ImportPanel from '@/components/editor/ImportPanel';
import Canvas from '@/components/editor/Canvas';
import VASTTree from '@/components/editor/VASTTree';
import PropertyPanel from '@/components/editor/PropertyPanel';
import Toolbar from '@/components/editor/Toolbar';
import GenerationModal from '@/components/editor/GenerationModal';
import { generatePage, GenerationPrompt } from '@/lib/editor/generator';

export default function EditorPage() {
  // ── Import state ────────────────────────────────────────────
  const [htmlCleaned, setHtmlCleaned] = useState('');
  const [sourceName, setSourceName] = useState('');
  const [isImported, setIsImported] = useState(false);
  const [isImporting, setIsImporting] = useState(false);

  // ── Editor state ────────────────────────────────────────────
  const [ast, setAst] = useState<VisualAST | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [expandedModules, setExpandedModules] = useState<Set<string>>(new Set());
  const [revision, setRevision] = useState(0);
  const [previewMode, setPreviewMode] = useState<'desktop' | 'mobile'>('desktop');

  // ── Legacy AI generation & PPTX export state ────────────────
  const [showGenerationModal, setShowGenerationModal] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isExportingPptx, setIsExportingPptx] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  // ── Mutable refs (live iframe + command history) ────────────
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const historyRef = useRef(createEditHistory());
  // Bumped after each push/undo/redo so the undo/redo buttons re-read their
  // disabled state (the history object itself is mutated in place).
  const [historyVersion, setHistoryVersion] = useState(0);

  // ── Snapshot capture: iframe DOM → PageSnapshot → VisualAST ──
  const captureSnapshot = useCallback((iframe: HTMLIFrameElement, expandAll: boolean) => {
    const doc = iframe.contentDocument;
    if (!doc) return;
    try {
      const snapshot = captureFullSnapshot(doc, 'desktop');
      const nextAst = compileVisualAST(snapshot);
      setAst(nextAst);
      if (expandAll) {
        setExpandedModules(new Set(nextAst.modules.map((m) => m.id)));
      }
      setRevision((r) => r + 1);
    } catch (err) {
      console.error('[Peach] snapshot capture failed:', err);
    }
  }, []);

  // ── Command dispatch: push history → apply to iframe → re-capture ──
  const handleCommand = useCallback(
    (cmd: EditCommand) => {
      const iframe = iframeRef.current;
      const doc = iframe?.contentDocument;
      if (!iframe || !doc) return;

      historyRef.current.push(cmd);
      cmd.apply(doc);
      setHistoryVersion((v) => v + 1);
      captureSnapshot(iframe, false);
    },
    [captureSnapshot],
  );

  // ── Undo / Redo ─────────────────────────────────────────────
  const handleUndo = useCallback(() => {
    const iframe = iframeRef.current;
    const doc = iframe?.contentDocument;
    if (!iframe || !doc) return;

    const cmd = historyRef.current.undo(doc);
    if (cmd) {
      setHistoryVersion((v) => v + 1);
      captureSnapshot(iframe, false);
    }
  }, [captureSnapshot]);

  const handleRedo = useCallback(() => {
    const iframe = iframeRef.current;
    const doc = iframe?.contentDocument;
    if (!iframe || !doc) return;

    const cmd = historyRef.current.redo(doc);
    if (cmd) {
      setHistoryVersion((v) => v + 1);
      captureSnapshot(iframe, false);
    }
  }, [captureSnapshot]);

  // ── Delete (VASTTree + keyboard) ────────────────────────────
  const handleDeleteNode = useCallback(
    (nodeId: string) => {
      handleCommand(createDeleteNodeCommand(nodeId));
      setSelectedNodeId(null);
    },
    [handleCommand],
  );

  // ── Import: parse + clean, defer AST capture to iframe-ready ──
  const handleImport = useCallback(async (html: string, source: string) => {
    setIsImporting(true);
    try {
      const result = parseFullDocument(html);
      setHtmlCleaned(wrapFullHTML(result.headHTML, result.bodyHTML, result.title));
      setSourceName(source);
      setAst(null);
      setSelectedNodeId(null);
      setRevision(0);
      historyRef.current.reset();
      setHistoryVersion((v) => v + 1);
      setIsImported(true);
    } catch (err) {
      console.error('[Peach] import failed:', err);
    } finally {
      setIsImporting(false);
    }
  }, []);

  // ── iframe ready: store ref + first real capture ────────────
  const handleIframeReady = useCallback(
    (iframe: HTMLIFrameElement) => {
      iframeRef.current = iframe;
      captureSnapshot(iframe, true);
    },
    [captureSnapshot],
  );

  // ── Export: standalone HTML, editor artifacts stripped ──────
  const handleExport = useCallback(() => {
    const doc = iframeRef.current?.contentDocument;
    if (!doc?.documentElement) return;

    const clone = doc.documentElement.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('[data-vast-id]').forEach((el) => el.removeAttribute('data-vast-id'));
    clone.querySelectorAll('[data-peach-highlight]').forEach((el) => el.removeAttribute('data-peach-highlight'));

    const html = '<!DOCTYPE html>\n' + clone.outerHTML;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${sourceName || 'peach-export'}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, [sourceName]);

  // ── Export: Editable 16:9 PowerPoint (.pptx) ────────────────
  const handleExportPptx = useCallback(async () => {
    const doc = iframeRef.current?.contentDocument;
    if (!doc?.body || isExportingPptx) return;

    setIsExportingPptx(true);
    setExportNotice(null);
    try {
      const result = await exportDocumentToPptx(doc, sourceName);
      setExportNotice(`已导出 ${result.slideCount} 页可编辑 PPTX (${result.filename})`);
      window.setTimeout(() => setExportNotice(null), 4500);
    } catch (err) {
      console.error('[Peach] PPTX export failed:', err);
      setExportNotice('PPTX 导出失败，请检查页面内容后重试');
      window.setTimeout(() => setExportNotice(null), 4500);
    } finally {
      setIsExportingPptx(false);
    }
  }, [sourceName, isExportingPptx]);

  // ── Legacy AI generation (kept, non-blocking) ───────────────
  const handleGenerate = useCallback(
    async (prompt: GenerationPrompt) => {
      setIsGenerating(true);
      try {
        const result = await generatePage(prompt);
        const html = documentToHTML(result.document);
        await handleImport(html, `${prompt.topic}.html`);
      } catch (err) {
        console.error('[Peach] AI generation failed:', err);
      } finally {
        setIsGenerating(false);
        setShowGenerationModal(false);
      }
    },
    [handleImport],
  );

  const handleToggleModule = useCallback((moduleId: string) => {
    setExpandedModules((prev) => {
      const next = new Set(prev);
      if (next.has(moduleId)) next.delete(moduleId);
      else next.add(moduleId);
      return next;
    });
  }, []);

  // ── Clear selection if the selected node no longer exists ──
  useEffect(() => {
    if (selectedNodeId && ast && !ast.nodes[selectedNodeId]) {
      setSelectedNodeId(null);
    }
  }, [ast, selectedNodeId]);

  // ── Keyboard shortcuts ──────────────────────────────────────
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if (mod && e.key.toLowerCase() === 'z' && e.shiftKey) {
        e.preventDefault();
        handleRedo();
      } else if (mod && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setShowGenerationModal(true);
      } else if (e.key === 'Escape') {
        setSelectedNodeId(null);
      } else if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        selectedNodeId &&
        document.activeElement === document.body
      ) {
        handleDeleteNode(selectedNodeId);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo, handleDeleteNode, selectedNodeId]);

  // ── Derived ─────────────────────────────────────────────────
  const editorReady = isImported && ast !== null;
  const selectedNode =
    ast && selectedNodeId ? ast.nodes[selectedNodeId] ?? null : null;
  const previewWidth = previewMode === 'mobile' ? 375 : null;
  const canUndo = historyRef.current.canUndo();
  const canRedo = historyRef.current.canRedo();

  // ── Render ──────────────────────────────────────────────────
  return (
    <div className="h-screen flex flex-col bg-gray-50">
      {/* Header */}
      <header className="bg-white border-b border-gray-200 px-6 py-3 flex items-center justify-between flex-shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2 flex-shrink-0">
            <span className="text-xl">🍑</span>
            <span className="font-semibold text-lg text-gray-900">Peach</span>
          </div>

          {isImported && (
            <>
              <div className="h-5 w-px bg-gray-200" />
              <span className="text-sm text-gray-500 truncate max-w-[200px]">
                {sourceName}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2">
          {/* AI Generate (legacy) */}
          <button
            onClick={() => setShowGenerationModal(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-gradient-to-r from-blue-600 to-purple-600 text-white rounded-lg text-xs font-medium hover:opacity-90"
          >
            <Sparkles className="w-3.5 h-3.5" />
            AI 生成
          </button>

          {isImported && (
            <>
              {/* Preview toggle: desktop / mobile */}
              <div className="flex items-center rounded-lg border border-gray-200 overflow-hidden">
                <button
                  onClick={() => setPreviewMode('desktop')}
                  title="桌面端预览"
                  className={`p-1.5 ${previewMode === 'desktop' ? 'bg-gray-900 text-white' : 'text-gray-500 hover:bg-gray-100'}`}
                >
                  <Monitor className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setPreviewMode('mobile')}
                  title="移动端预览"
                  className={`p-1.5 ${previewMode === 'mobile' ? 'bg-gray-900 text-white' : 'text-gray-500 hover:bg-gray-100'}`}
                >
                  <Smartphone className="w-4 h-4" />
                </button>
              </div>

              {/* Undo / Redo */}
              <button
                onClick={handleUndo}
                disabled={!canUndo}
                className="p-1.5 rounded-lg hover:bg-gray-100 disabled:opacity-30"
                title="撤销 (⌘Z)"
              >
                <Undo className="w-4 h-4" />
              </button>
              <button
                onClick={handleRedo}
                disabled={!canRedo}
                className="p-1.5 rounded-lg hover:bg-gray-100 disabled:opacity-30"
                title="重做 (⌘⇧Z)"
              >
                <Redo className="w-4 h-4" />
              </button>

              <div className="h-5 w-px bg-gray-200" />

              {/* Export PPTX & HTML */}
              <button
                onClick={handleExportPptx}
                disabled={isExportingPptx}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-orange-500 text-white rounded-lg text-xs font-medium hover:bg-orange-600 disabled:opacity-60 transition-colors"
                title="一键将当前 HTML 转为可编辑 16:9 PPTX 幻灯片"
              >
                {isExportingPptx ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Presentation className="w-3.5 h-3.5" />
                )}
                {isExportingPptx ? '导出中...' : '导出 PPTX'}
              </button>
              <button
                onClick={handleExport}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-900 text-white rounded-lg text-xs font-medium hover:bg-gray-800"
              >
                <Download className="w-3.5 h-3.5" />
                导出 HTML
              </button>
            </>
          )}
        </div>
      </header>
      {exportNotice && (
        <div className="bg-gray-900 text-white text-xs px-4 py-2 text-center flex-shrink-0">
          {exportNotice}
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 flex overflow-hidden">
        {/* Left — page structure tree */}
        {editorReady && (
          <div className="w-64 bg-white border-r border-gray-200 flex-shrink-0">
            <VASTTree
              ast={ast}
              selectedNodeId={selectedNodeId}
              expandedModules={expandedModules}
              onSelectNode={setSelectedNodeId}
              onToggleModule={handleToggleModule}
              onDeleteNode={handleDeleteNode}
            />
          </div>
        )}

        {/* Center — canvas + bottom toolbar */}
        <div className="flex-1 flex flex-col min-w-0">
          <div className="flex-1 relative">
            {isImported ? (
              <Canvas
                htmlContent={htmlCleaned}
                selectedNodeId={selectedNodeId}
                revision={revision}
                previewWidth={previewWidth}
                onNodeSelect={setSelectedNodeId}
                onCommand={handleCommand}
                onIframeReady={handleIframeReady}
              />
            ) : (
              <ImportPanel onImport={handleImport} isImporting={isImporting} />
            )}
          </div>

          {editorReady && (
            <Toolbar selectedNodeId={selectedNodeId} onCommand={handleCommand} />
          )}
        </div>

        {/* Right — property panel */}
        {editorReady && (
          <div className="w-72 bg-white border-l border-gray-200 flex-shrink-0">
            <PropertyPanel node={selectedNode} onCommand={handleCommand} />
          </div>
        )}
      </div>

      {/* Generation Modal (legacy) */}
      <GenerationModal
        isOpen={showGenerationModal}
        onClose={() => setShowGenerationModal(false)}
        onGenerate={handleGenerate}
        isGenerating={isGenerating}
      />
    </div>
  );
}

// ── Helpers ──────────────────────────────────────────────────

function wrapFullHTML(headHTML: string, bodyHTML: string, title: string): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title || 'Peach 页面'}</title>
  ${headHTML}
</head>
${bodyHTML}
</html>`;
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
