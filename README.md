<p align="center">
  <img src="brand/peach/svg/peach-wordmark-horizontal.svg" alt="Peach Visual HTML Editor" width="620" />
</p>

# Peach 🍑

> Edit existing HTML like slides — and export clean HTML or editable `.pptx` decks.

Peach is an open-source, DOM-first visual editor for **existing HTML pages** (including AI-generated landing pages, one-pagers, and HTML slide decks). The name echoes **Patch**: instead of regenerating an entire page when you only want to tweak a headline, swap an image, or delete a block, Peach compiles the live DOM into a **Visual AST** and applies localized, layout-safe patches with full undo/redo.

### Key Capabilities

- **Paste or upload any HTML**: Works with full HTML documents, snippets, and AI-generated pages (includes a 1-click sample slide deck to try immediately).
- **Direct visual editing**: Click text to edit in place, swap images, duplicate/reorder/delete blocks cleanly without breaking surrounding CSS layout.
- **Export Clean HTML**: Strips all editor instrumentation attributes (`data-vast-id`, highlight overlays) before download.
- **Export Editable PPTX (`16:9`)**: Powered by `pptxgenjs`, converts live rendered sections/slides (`.slide`, `[data-slide]`, `<section>`, or auto-paginated views) into native PowerPoint / Keynote shapes, tables, images, rasterized SVGs, and editable text boxes.

### Architecture Principles

1. **DOM-first, Vision-fallback** — parse the real browser DOM and computed styles directly.
2. **Visual AST as the edit layer** — semantic grouping without duplicating the source document.
3. **Browser as the layout solver** — rely on native browser reflow instead of brittle custom layout engines.
4. **Localized Typed Patches** — every edit is scoped, previewable, and undoable.

```text
Import HTML
  → Live DOM / CSS / Layout Snapshot
  → Visual AST Tree
  → Click to Edit Text / Swap Images / Reorder or Delete Blocks
  → Undo / Redo
  → Export Clean HTML or Editable .pptx Slides
```

### Quick Start

```bash
npm install
npm run dev
```

Open <http://localhost:3000>.

For static export:
```bash
STATIC_EXPORT=1 npm run build
```

### Documentation

- [Product PRD](docs/product-prd.md)
- [Technical Architecture v2.0](docs/technical-architecture-v2.md)
- [Visual Identity Guide](brand/peach/brand-guide.html) · [Brand Assets](brand/peach/README.md)

---

## 中文简介

Peach 是一个面向 **已有 HTML** 的开源可视化编辑器：粘贴或上传任意 HTML 页面，像改 PPT 一样直接点击改字、换图、删改模块而不把原有布局改崩，并支持一键导出**干净 HTML** 或 **原生可编辑的 16:9 PPTX 幻灯片**。

核心原则：**只改这一块，其余保持原样。**

## License

MIT
