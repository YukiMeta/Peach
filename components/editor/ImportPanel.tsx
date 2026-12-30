'use client';

import { useState, useCallback, useRef } from 'react';
import { motion } from 'framer-motion';
import { Upload, Code, FileText, Presentation } from 'lucide-react';

const SAMPLE_SLIDES_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>Peach 演示模板</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; background: #f3f4f6; padding: 24px; display: flex; flex-direction: column; gap: 24px; align-items: center; }
    .slide { width: 960px; height: 540px; background: #ffffff; border-radius: 16px; padding: 56px 64px; display: flex; flex-direction: column; justify-content: space-between; box-shadow: 0 12px 32px rgba(15, 23, 42, 0.08); }
    .slide.dark { background: #141413; color: #ffffff; }
    .kicker { font-size: 13px; letter-spacing: 0.14em; text-transform: uppercase; color: #2563eb; font-weight: 700; }
    .slide.dark .kicker { color: #93c5fd; }
    h1 { font-size: 46px; line-height: 1.18; font-weight: 800; color: #111827; margin-top: 14px; }
    .slide.dark h1 { color: #ffffff; }
    h2 { font-size: 32px; line-height: 1.25; font-weight: 700; color: #111827; margin-top: 10px; }
    .lead { font-size: 19px; line-height: 1.6; color: #4b5563; margin-top: 18px; max-width: 680px; }
    .slide.dark .lead { color: #d1d5db; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; margin-top: 28px; }
    .card { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 22px; }
    .card h3 { font-size: 18px; font-weight: 700; color: #0f172a; margin-bottom: 8px; }
    .card p { font-size: 14px; line-height: 1.6; color: #475569; }
    .foot { display: flex; justify-content: space-between; font-size: 13px; color: #94a3b8; border-top: 1px solid rgba(148, 163, 184, 0.25); padding-top: 16px; }
  </style>
</head>
<body>
  <section class="slide dark" data-slide="1">
    <div>
      <div class="kicker">PEACH HTML TO PPTX</div>
      <h1>把网页页面，直接变成可编辑的 PPTX 幻灯片</h1>
      <p class="lead">点击任意文字就能原地修改，调好排版后点击右上角「导出 PPTX」，文字、卡片和表格全部原生可编辑。</p>
    </div>
    <div class="foot"><span>01 / Cover</span><span>Peach Visual Editor</span></div>
  </section>
  <section class="slide" data-slide="2">
    <div>
      <div class="kicker">WORKFLOW</div>
      <h2>三步搞定 HTML 到演示文稿</h2>
      <div class="grid">
        <div class="card">
          <h3>01 粘贴或上传 HTML</h3>
          <p>支持 AI 生成的网页、单页汇报或 .slide 多页幻灯片结构。</p>
        </div>
        <div class="card">
          <h3>02 像画 PPT 一样微调</h3>
          <p>点击直接改字、换图、删模块，不破坏原有布局。</p>
        </div>
        <div class="card">
          <h3>03 一键导出可编辑 PPTX</h3>
          <p>自动识别分页与版式，导出 16:9 原生 PowerPoint 文件。</p>
        </div>
      </div>
    </div>
    <div class="foot"><span>02 / Workflow</span><span>Editable Native Shapes &amp; Text</span></div>
  </section>
</body>
</html>`;

interface ImportPanelProps {
  onImport: (html: string, source: string) => void;
  isImporting: boolean;
}

export default function ImportPanel({ onImport, isImporting }: ImportPanelProps) {
  const [activeTab, setActiveTab] = useState<'paste' | 'upload'>('paste');
  const [pastedHTML, setPastedHTML] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handlePasteImport = useCallback(() => {
    if (!pastedHTML.trim()) return;
    onImport(pastedHTML, 'paste');
  }, [pastedHTML, onImport]);

  const handleFileUpload = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;

      const reader = new FileReader();
      reader.onload = (ev) => {
        const content = ev.target?.result as string;
        if (content) {
          onImport(content, file.name);
        }
      };
      reader.readAsText(file);
    },
    [onImport],
  );

  return (
    <div className="h-full flex items-center justify-center bg-gray-50">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="w-full max-w-2xl mx-auto p-8"
      >
        {/* Header */}
        <div className="text-center mb-8">
          <div className="text-5xl mb-4">🍑</div>
          <h1 className="text-3xl font-bold text-gray-900 mb-2">Peach</h1>
          <p className="text-lg text-gray-500">
            导入已有 HTML，像画 PPT 一样修改，并一键导出可编辑 PPTX
          </p>
        </div>

        {/* Tabs */}
        <div className="bg-white rounded-2xl shadow-lg border border-gray-200 overflow-hidden">
          <div className="flex border-b border-gray-200">
            <button
              onClick={() => setActiveTab('paste')}
              className={`flex-1 flex items-center justify-center gap-2 py-4 text-sm font-medium transition-colors ${
                activeTab === 'paste'
                  ? 'text-blue-600 border-b-2 border-blue-600 bg-blue-50/50'
                  : 'text-gray-500 hover:text-gray-700'
              }`}
            >
              <Code className="w-4 h-4" />
              粘贴 HTML
            </button>
            <button
              onClick={() => setActiveTab('upload')}
              className={`flex-1 flex items-center justify-center gap-2 py-4 text-sm font-medium transition-colors ${
                activeTab === 'upload'
                  ? 'text-blue-600 border-b-2 border-blue-600 bg-blue-50/50'
                  : 'text-gray-500 hover:text-gray-700'
              }`}
            >
              <Upload className="w-4 h-4" />
              上传文件
            </button>
          </div>

          {/* Paste Tab */}
          {activeTab === 'paste' && (
            <div className="p-6 space-y-4">
              <div className="relative">
                <textarea
                  value={pastedHTML}
                  onChange={(e) => setPastedHTML(e.target.value)}
                  placeholder="在此粘贴你的 HTML 代码...&#10;&#10;支持：完整 HTML 文档、HTML 片段、AI 生成的页面"
                  rows={10}
                  className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent resize-vertical font-mono text-sm"
                  disabled={isImporting}
                />
              </div>
              <div className="flex items-center gap-3">
                <button
                  onClick={handlePasteImport}
                  disabled={!pastedHTML.trim() || isImporting}
                  className="flex-1 py-3 bg-gradient-to-r from-blue-600 to-purple-600 text-white rounded-lg font-medium hover:opacity-90 transition-opacity disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {isImporting ? (
                    <>
                      <motion.div
                        animate={{ rotate: 360 }}
                        transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}
                        className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full"
                      />
                      导入中...
                    </>
                  ) : (
                    <>
                      <FileText className="w-5 h-5" />
                      导入并开始编辑
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => onImport(SAMPLE_SLIDES_HTML, 'peach-sample-deck.html')}
                  disabled={isImporting}
                  className="px-4 py-3 bg-white border border-gray-300 text-gray-700 rounded-lg text-sm font-medium hover:bg-gray-50 transition-colors flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Presentation className="w-4 h-4 text-orange-500" />
                  试玩 PPT 模板
                </button>
              </div>
            </div>
          )}

          {/* Upload Tab */}
          {activeTab === 'upload' && (
            <div className="p-6">
              <div
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-gray-300 rounded-lg p-12 text-center cursor-pointer hover:border-blue-400 hover:bg-blue-50/30 transition-colors"
              >
                <Upload className="w-10 h-10 mx-auto mb-3 text-gray-400" />
                <p className="text-sm text-gray-600 mb-1">
                  点击上传 HTML 文件
                </p>
                <p className="text-xs text-gray-400">
                  支持 .html 文件
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".html,.htm"
                  onChange={handleFileUpload}
                  className="hidden"
                />
              </div>
            </div>
          )}
        </div>

        {/* Features */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-6">
          {[
            { icon: '✏️', title: '改文字', desc: '点击直接编辑' },
            { icon: '🖼️', title: '换图片', desc: '拖入替换' },
            { icon: '🗑️', title: '删模块', desc: '自动补位' },
            { icon: '📊', title: '转 PPTX', desc: '可编辑幻灯片' },
          ].map((f) => (
            <div
              key={f.title}
              className="text-center p-3 rounded-lg bg-white/60 backdrop-blur border border-gray-100"
            >
              <div className="text-2xl mb-1">{f.icon}</div>
              <div className="text-sm font-medium text-gray-700">{f.title}</div>
              <div className="text-xs text-gray-400">{f.desc}</div>
            </div>
          ))}
        </div>
      </motion.div>
    </div>
  );
}
