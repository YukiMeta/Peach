'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Sparkles,
  Undo,
  Redo,
  Download,
  Monitor,
  Smartphone,
} from 'lucide-react';
import { parseFullDocument } from '@/lib/importer/html-importer';
import { compileVisualAST } from '@/lib/vast/compiler';
import type { VisualAST } from '@/lib/vast/types';
import {
  captureAllViewports,
  captureFullSnapshot,
  settleLayout,
} from '@/lib/snapshot/dom-snapshot';
import type { ViewportSize } from '@/lib/snapshot/dom-snapshot';
import { analyzeAndGenerate } from '@/lib/responsive/adaptive';
import { applyAdaptiveCSS } from '@/lib/responsive/auto-fit';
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
  const [importError, setImportError] = useState<string | null>(null);
  const [importWarnings, setImportWarnings] = useState<string[]>([]);

  // ── Editor state ────────────────────────────────────────────
  const [ast, setAst] = useState<VisualAST | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [expandedModules, setExpandedModules] = useState<Set<string>>(new Set());
  const [revision, setRevision] = useState(0);
  const [previewMode, setPreviewMode] = useState<'desktop' | 'mobile'>('desktop');
  const [responsiveCount, setResponsiveCount] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  // The URL that relative resource paths resolve against (for export
  // inlining); local file/paste imports have none.
  const sourceBaseUrlRef = useRef<string | null>(null);

  // ── Legacy AI generation ────────────────────────────────────
  const [showGenerationModal, setShowGenerationModal] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);

  // ── Mutable refs (live iframe + command history) ────────────
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const historyRef = useRef(createEditHistory());

  // ── Snapshot capture: iframe DOM → PageSnapshot → VisualAST ──
  const captureSnapshot = useCallback(
    (iframe: HTMLIFrameElement, expandAll: boolean, viewport: ViewportSize = 'desktop') => {
      const doc = iframe.contentDocument;
      if (!doc) return;
      try {
        const snapshot = captureFullSnapshot(doc, viewport);
        const nextAst = compileVisualAST(snapshot);
        setAst(nextAst);
        if (expandAll) {
          setExpandedModules(new Set(nextAst.modules.map((m) => m.id)));
        }
        setRevision((r) => r + 1);
      } catch (err) {
        console.error('[Peach] snapshot capture failed:', err);
      }
    },
    [],
  );

  // ── Command dispatch: push history → apply to iframe → re-capture ──
  const handleCommand = useCallback(
    (cmd: EditCommand) => {
      const iframe = iframeRef.current;
      const doc = iframe?.contentDocument;
      if (!iframe || !doc) return;

      historyRef.current.push(cmd);
      cmd.apply(doc);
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
      captureSnapshot(iframe, false);
    }
  }, [captureSnapshot]);

  const handleRedo = useCallback(() => {
    const iframe = iframeRef.current;
    const doc = iframe?.contentDocument;
    if (!iframe || !doc) return;

    const cmd = historyRef.current.redo(doc);
    if (cmd) {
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
  const handleImport = useCallback(async (
    html: string,
    source: string,
    baseUrl?: string,
    warnings: string[] = [],
  ) => {
    setIsImporting(true);
    setImportError(null);
    setImportWarnings([]);
    try {
      const result = parseFullDocument(html, { baseUrl });
      if (!result.bodyHTML.trim()) {
        throw new Error('没有找到可渲染的 HTML 内容');
      }
      setHtmlCleaned(wrapFullHTML(result.headHTML, result.bodyHTML, result.title));
      setSourceName(source);
      sourceBaseUrlRef.current = baseUrl ?? null;
      setImportWarnings([...result.warnings, ...warnings]);
      setAst(null);
      setSelectedNodeId(null);
      setRevision(0);
      setResponsiveCount(0);
      historyRef.current.reset();
      setIsImported(true);
    } catch (err) {
      console.error('[Peach] import failed:', err);
      setImportError(err instanceof Error ? err.message : 'HTML 导入失败');
    } finally {
      setIsImporting(false);
    }
  }, []);

  const handleImportURL = useCallback(async (url: string) => {
    setIsImporting(true);
    setImportError(null);
    setImportWarnings([]);
    try {
      const response = await fetch('/api/import/url', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      const payload = (await response.json()) as {
        html?: string;
        sourceUrl?: string;
        warnings?: string[];
        error?: string;
      };
      if (!response.ok || !payload.html) {
        throw new Error(payload.error || '网页抓取失败');
      }

      const sourceUrl = payload.sourceUrl || url;
      let sourceName = url;
      try {
        const parsedURL = new URL(sourceUrl);
        sourceName = parsedURL.hostname + (parsedURL.pathname === '/' ? '' : parsedURL.pathname);
      } catch {
        // Keep the user-entered URL as a visible source label if it is unusual.
      }

      // The server returns an already-sanitized, wrapped document —
      // importing it verbatim instead of re-parsing keeps the two sides in sync.
      await handleImport(payload.html, sourceName, sourceUrl, payload.warnings ?? []);
    } catch (err) {
      console.error('[Peach] URL import failed:', err);
      setImportError(err instanceof Error ? err.message : '网页抓取失败');
    } finally {
      setIsImporting(false);
    }
  }, [handleImport]);

  // ── iframe ready: multi-viewport capture + responsive auto-fit ──
  const handleIframeReady = useCallback(
    (iframe: HTMLIFrameElement) => {
      iframeRef.current = iframe;
      void (async () => {
        try {
          const snapshot = await captureAllViewports(iframe);
          const doc = iframe.contentDocument;
          if (!snapshot || !doc) return;

          // Auto-fit: analyze real desktop→mobile layout difference and
          // inject adaptive CSS so the mobile preview genuinely reflows.
          const { fixes, css } = analyzeAndGenerate(snapshot);
          if (fixes.length > 0) {
            applyAdaptiveCSS(doc, fixes, css);
            setResponsiveCount(fixes.length);
            await settleLayout(doc);
          } else {
            setResponsiveCount(0);
          }

          captureSnapshot(iframe, true, 'desktop');
        } catch (err) {
          console.error('[Peach] initial multi-viewport capture failed:', err);
        }
      })();
    },
    [captureSnapshot],
  );

  // ── Preview toggle: re-capture at the new viewport once it reflows ──
  useEffect(() => {
    const iframe = iframeRef.current;
    const doc = iframe?.contentDocument;
    if (!iframe || !doc || !isImported) return;

    let cancelled = false;
    void settleLayout(doc).then(() => {
      if (!cancelled) captureSnapshot(iframe, false, previewMode);
    });
    return () => {
      cancelled = true;
    };
  }, [previewMode, isImported, captureSnapshot]);

  // ── Export: self-contained HTML via the server inliner ──────
  const handleExport = useCallback(async () => {
    const doc = iframeRef.current?.contentDocument;
    if (!doc?.documentElement) return;

    const clone = doc.documentElement.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('[data-vast-id]').forEach((el) => el.removeAttribute('data-vast-id'));
    clone.querySelectorAll('[data-peach-highlight]').forEach((el) => el.removeAttribute('data-peach-highlight'));

    const html = '<!DOCTYPE html>\n' + clone.outerHTML;
    setExporting(true);
    setExportNotice(null);
    try {
      const response = await fetch('/api/export', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          html,
          sourceUrl: sourceBaseUrlRef.current ?? undefined,
        }),
      });
      const payload = (await response.json()) as {
        html?: string;
        warnings?: string[];
        stats?: { inlined: number; bytes: number };
        error?: string;
      };
      if (!response.ok || !payload.html) {
        throw new Error(payload.error || '导出失败');
      }

      const blob = new Blob([payload.html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const filename = (sourceName || 'peach-export')
        .replace(/[^a-z0-9._-]+/gi, '-')
        .replace(/^-+|-+$/g, '') || 'peach-export';
      a.download = `${filename.replace(/\.html?$/i, '')}.html`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      const skipped = payload.warnings?.length ?? 0;
      const inlined = payload.stats?.inlined ?? 0;
      setExportNotice(
        skipped > 0
          ? `已导出（内联 ${inlined} 个资源，${skipped} 个保留外链）`
          : `已导出（内联 ${inlined} 个资源）`,
      );
      window.setTimeout(() => setExportNotice(null), 6000);
    } catch (err) {
      console.error('[Peach] export failed:', err);
      setExportNotice(err instanceof Error ? err.message : '导出失败');
    } finally {
      setExporting(false);
    }
  }, [sourceName]);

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
              {responsiveCount > 0 && (
                <span
                  className="text-xs text-emerald-600 bg-emerald-50 border border-emerald-200 rounded-full px-2 py-0.5 flex-shrink-0"
                  title={`已自动生成 ${responsiveCount} 条移动端自适应规则（网格堆叠 / 换行 / 流体宽度），可在移动端预览中查看`}
                >
                  已适配移动端 · {responsiveCount} 处
                </span>
              )}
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
            生成 HTML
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

              {/* Export */}
              <button
                onClick={handleExport}
                disabled={exporting}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-900 text-white rounded-lg text-xs font-medium hover:bg-gray-800 disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                {exporting ? '导出中…' : '导出'}
              </button>
            </>
          )}
        </div>
      </header>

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
            {isImported && importError && (
              <div className="absolute left-3 right-3 top-3 z-20 rounded-lg border border-red-200 bg-red-50/95 px-3 py-2 text-xs text-red-700 shadow-sm">
                {importError}
              </div>
            )}
            {isImported && importWarnings.length > 0 && (
              <div className={`absolute left-3 right-3 z-20 rounded-lg border border-amber-200 bg-amber-50/95 px-3 py-2 text-xs text-amber-800 shadow-sm ${importError ? 'top-12' : 'top-3'}`}>
                {importWarnings.join(' ')}
              </div>
            )}
            {isImported && exportNotice && (
              <div className="absolute left-3 right-3 z-20 rounded-lg border border-emerald-200 bg-emerald-50/95 px-3 py-2 text-xs text-emerald-700 shadow-sm top-3">
                {exportNotice}
              </div>
            )}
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
              <ImportPanel
                onImport={handleImport}
                onImportURL={handleImportURL}
                isImporting={isImporting}
                error={importError}
              />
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
  const safeTitle = escapeHTML(title || 'Peach 页面');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${safeTitle}</title>
  ${headHTML}
</head>
${bodyHTML}
</html>`;
}

function escapeHTML(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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
