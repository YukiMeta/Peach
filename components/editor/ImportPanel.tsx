'use client';

import { useState, useCallback, useRef } from 'react';
import { motion } from 'framer-motion';
import { Upload, Code, Link, FileText } from 'lucide-react';

interface ImportPanelProps {
  onImport: (html: string, source: string) => void;
  onImportURL: (url: string) => void;
  isImporting: boolean;
  error?: string | null;
}

export default function ImportPanel({
  onImport,
  onImportURL,
  isImporting,
  error,
}: ImportPanelProps) {
  const [activeTab, setActiveTab] = useState<'paste' | 'upload' | 'url'>('paste');
  const [pastedHTML, setPastedHTML] = useState('');
  const [sourceURL, setSourceURL] = useState('');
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

  const handleURLImport = useCallback(() => {
    const url = sourceURL.trim();
    if (!url || isImporting) return;
    onImportURL(url);
  }, [isImporting, onImportURL, sourceURL]);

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
            导入已有 HTML，像画 PPT 一样修改它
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
            <button
              onClick={() => setActiveTab('url')}
              className={`flex-1 flex items-center justify-center gap-2 py-4 text-sm font-medium transition-colors ${
                activeTab === 'url'
                  ? 'text-blue-600 border-b-2 border-blue-600 bg-blue-50/50'
                  : 'text-gray-500 hover:text-gray-700'
              }`}
            >
              <Link className="w-4 h-4" />
              网页链接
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
              <button
                onClick={handlePasteImport}
                disabled={!pastedHTML.trim() || isImporting}
                className="w-full py-3 bg-gradient-to-r from-blue-600 to-purple-600 text-white rounded-lg font-medium hover:opacity-90 transition-opacity disabled:opacity-50 flex items-center justify-center gap-2"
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

          {/* URL Tab */}
          {activeTab === 'url' && (
            <div className="p-6 space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  网页地址
                </label>
                <input
                  type="url"
                  value={sourceURL}
                  onChange={(e) => setSourceURL(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleURLImport();
                  }}
                  placeholder="https://example.com/page"
                  className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm"
                  disabled={isImporting}
                />
                <p className="text-xs text-gray-400 mt-2">
                  Peach 会抓取当前静态页面，冻结脚本，并保留外链样式、图片和字体的相对路径。
                </p>
              </div>
              <button
                onClick={handleURLImport}
                disabled={!sourceURL.trim() || isImporting}
                className="w-full py-3 bg-gradient-to-r from-blue-600 to-purple-600 text-white rounded-lg font-medium hover:opacity-90 transition-opacity disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isImporting ? (
                  <>
                    <motion.div
                      animate={{ rotate: 360 }}
                      transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}
                      className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full"
                    />
                    抓取并渲染中...
                  </>
                ) : (
                  <>
                    <Link className="w-5 h-5" />
                    导入网页并开始编辑
                  </>
                )}
              </button>
            </div>
          )}
        </div>

        {error && (
          <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        )}

        {/* Features */}
        <div className="grid grid-cols-3 gap-4 mt-6">
          {[
            { icon: '✏️', title: '改文字', desc: '点击直接编辑' },
            { icon: '🖼️', title: '换图片', desc: '拖入替换' },
            { icon: '🗑️', title: '删模块', desc: '自动补位' },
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
