<p align="center">
  <img src="brand/peach/svg/peach-wordmark-horizontal.svg" alt="Peach by Luckie" width="620" />
</p>

# Peach 🍑

> 像画 PPT 一样画 HTML。

Peach 是 Luckie 推出的、面向 **已有 HTML** 的 AI 原生可视化编辑器。名字既来自桃子的品牌意象，也呼应 **Patch**——每一次修改都是一个精准的局部 patch，只改你动的那部分。它不把“重新生成整页”当作修改，而是在 DOM/CSS 与用户意图之间建立 Visual AST，通过 Typed Patch、浏览器原生 Reflow 和逐次验证，让用户稳定修改文字、图片、模块和布局。

## 产品目标

生成网页已经很便宜，可靠地修改网页仍然很贵。Peach 希望做到：

- 改叶子，不伤枝干；
- 改枝干，叶子自动重排；
- 换皮不换骨；
- 每一次修改都可预览、可验证、可撤销；
- 模型负责理解，Layout 系统负责不把页面改坏。

## 已确认的架构原则

1. **DOM-first，Vision-fallback。**
2. **Visual AST 是编辑语义层，不是第二份 HTML。**
3. **浏览器是唯一布局求解器。**
4. **模型只输出 Typed Patch，不直接重写整页。**
5. **每次 Patch 都经过结构、布局和像素验证。**
6. **图片分层/截图重建与正常 HTML 编辑是两条独立管线。**

## 第一阶段范围

第一阶段优先打通一条完整闭环：

```text
导入 HTML
  → （本地文件 / 粘贴代码 / 网页 URL）
  → 建立 DOM/CSS/Layout Snapshot
  → 生成 Visual AST
  → 点击选择
  → 修改文字 / 替换图片 / 删除模块
  → 局部验证
  → Undo / Redo
  → 导出 HTML
```

网页 URL 会在服务端抓取后冻结成 HTML 快照：脚本不进入编辑画布，外链 CSS、图片和字体通过 `<base>` 保持相对路径。不会先训练 UI 检测模型，也不会把大型图片分层模型放进每次导入的主链路。

## 文档

- [产品 PR 稿](docs/product-prd.md)
- [技术方案 v2.0 定稿](docs/technical-architecture-v2.md)
- [Peach 品牌视觉规范](brand/peach/brand-guide.html)
- [品牌资源说明](brand/peach/README.md)

## 当前代码状态

仓库中的现有 Next.js 编辑器是第一版原型，保留用于验证已有交互和实现。其“从零生成 + 固定 Block Schema”理念将逐步迁移到新的 DOM-first 架构，而不是继续作为产品核心。

## 本地运行

```bash
npm install
npm run dev
```

打开 <http://localhost:3000>。

## License

MIT
