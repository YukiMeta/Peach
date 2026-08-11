# HTML Weaver 技术方案 v2.0 定稿

## 1. 架构结论

HTML Weaver 的技术核心不是“用视觉模型重新识别一个网页”，而是：

> DOM/CSS 提供事实，Visual AST 表达编辑语义，浏览器负责真实布局，Typed Patch 负责最小修改，Validator 负责证明没有误伤。

六条最终原则：

1. DOM-first，Vision-fallback。
2. Visual AST 是编辑语义层，不是第二份 HTML。
3. 浏览器是唯一布局求解器。
4. 模型只输出 Typed Patch，不直接重写整页。
5. 每次 Patch 都经过结构、布局和像素验证。
6. 图片分层/截图重建与正常 HTML 编辑是两条独立管线。

## 2. 研究路线的采用方式

| 路线 | 采用内容 | 不采用内容 |
|---|---|---|
| ReDesign | 树式解析、工具编排、逐节点接受/剪枝/重试、Edit Replay | 不用栅格重建替代已有 DOM |
| Reve | Layout as Code、规划与渲染分离、区域可寻址 | 不依赖闭源 Layout 模型作为底座 |
| Qwen-Image-Layered | 将烘焙图片拆成语义 RGBA 层 | 不把 RGBA 层直接当 HTML 组件 |
| LayerD | 顶层迭代提取、LaMa 补背景、逆 Alpha、调色板修边 | 不用于常规 HTML 主结构解析 |
| DOne | 截图路径中的结构分割、细节检索、Schema 引导 | 不用于已有源码页面主路径 |
| Logics-Parsing | 截图/PDF 的文字、结构和阅读顺序恢复 | 不重复解析已有 DOM 文本 |
| UI-DETR / YOLO | 截图或无 DOM 界面中的候选元素检测 | 不进入第一阶段 HTML 导入链路 |
| CCL | 拆分同一图片层中的不连通区域 | 不负责 HTML 语义模块分组 |
| SAM2 | 对模型或用户已定位对象做精细分割 | 不负责布局关系推理 |

## 3. 总体架构

```mermaid
flowchart TD
    A["本地 HTML / 文件夹 / URL"] --> B["隔离导入沙箱"]
    B --> C["DOM + CSSOM + Layout + Assets + A11y + Screenshots"]
    C --> D["Visual AST Compiler"]
    D --> E["Visual AST"]
    D --> F["Layout Dependency Graph"]
    D --> G["Source Map"]

    H["点击、拖拽、自然语言"] --> I["Intent Resolver"]
    I --> J["Typed Patch Planner"]
    E --> J
    F --> J

    J --> K["Clone 中模拟执行"]
    K --> L["结构 + 布局 + 像素验证"]
    L -->|"通过"| M["提交到原 DOM/CSS"]
    L -->|"失败"| N["回滚 / 换 Patch 策略"]
    N --> J

    M --> O["Undo / Redo Patch Log"]
    M --> P["导出 HTML 包或源码 Diff"]

    C --> Q{"DOM 无法解释？"}
    Q -->|"是"| R["Vision Worker"]
    R --> R1["OCR / GroundingDINO / SAM2"]
    R --> R2["Qwen-Image-Layered / LayerD"]
    R2 --> R3["CCL / VTracer"]
    R1 --> E
    R3 --> E
```

系统维护三个不同的事实对象：

- **Source Snapshot**：原始 HTML、CSS、资源、规则位置和文件映射；
- **Visual AST**：用户可以理解和编辑的语义结构；
- **Render Baseline**：不同视口下的真实渲染结果。

Visual AST 不能取代源码，也不能取代浏览器布局。

## 4. HTML 导入

### 4.1 源码模式

用户上传 HTML 文件夹或项目：

- 保留文件结构；
- 建立 DOM 节点到源码位置的映射；
- 导出最小源码 Diff；
- 第一阶段冻结 JavaScript，只编辑稳定渲染状态。

### 4.2 URL 捕获模式

用户粘贴网页链接：

- 在隔离浏览器中加载；
- 缓存字体、图片、CSS 和 SVG；
- 冻结当前状态；
- 生成可独立运行的 HTML 副本；
- 不承诺保留原站 React/Vue 业务逻辑。

### 4.3 采集内容

通过 Chromium/CDP 获取：

- DOM、iframe、Shadow DOM；
- CSSOM、规则来源与 computed style；
- Flex、Grid、Block、Absolute 和 stacking context；
- bounding box 与文字行盒；
- Accessibility Tree；
- 字体、图片、SVG 和背景资源；
- 桌面、平板、手机三个视口截图。

导入页面运行在独立源和隔离浏览器上下文中。第三方脚本默认冻结，外部资源通过受控缓存代理获取，导入页面不能访问编辑器或用户本地数据。

## 5. 页面理解与模块分组

正常 HTML 不使用 CCL 作为主分组算法，而是组合多项证据：

```text
ModuleScore =
  DOM 共同祖先
+ 共同 Formatting Context
+ 共同视觉背景
+ 对齐和间距规律
+ 重复结构相似度
+ ARIA / HTML 语义
+ 响应式共同移动关系
```

高置信度时建立语义模块；低置信度时保留原 DOM 层级并标记 `uncertain`。

VLM 只补充 title、body、button、hero、card 等角色，以及装饰/内容判断和自然语言节点定位。坐标、尺寸和布局模式优先取自浏览器事实。

## 6. Visual AST

```ts
interface VisualNode {
  id: string
  kind:
    | "document"
    | "section"
    | "layout-group"
    | "component"
    | "text"
    | "image"
    | "svg"
    | "shape"
    | "decoration"
    | "raster-layer"

  role?: string

  sourceRefs: {
    domBackendNodeId?: number
    selector?: string
    htmlFile?: string
    cssRuleIds?: string[]
    assetId?: string
  }

  children: string[]

  layout: {
    mode: "block" | "flex" | "grid" | "absolute" | "fixed" | "overlay"
    formattingContextId: string
    geometryByViewport: Record<string, Rect>
    order?: number
    gridPlacement?: GridPlacement
    zIndex?: number
  }

  content?: {
    text?: string
    assetId?: string
    alt?: string
  }

  effects: {
    layout: boolean
    paint: boolean
    typography: boolean
    stacking: boolean
    interaction: boolean
    responsive: boolean
  }

  policies: {
    textOverflow: "grow" | "shrink-font" | "truncate" | "clip"
    move: "reorder" | "offset" | "detach"
    delete: "compact" | "keep-slot"
    resize: "reflow" | "transform"
  }

  confidence: number
  provenance: Array<"dom" | "css" | "geometry" | "vlm" | "vision" | "user">
}
```

另行维护：

- `LayoutDependencyGraph`：变化可能影响哪些节点；
- `StyleTokenGraph`：颜色、字体、阴影、圆角的语义映射；
- `PatchLog`：操作和逆操作；
- `RenderBaseline`：各视口保护区域基线；
- `UncertaintyRegistry`：低置信度节点和人工修正结果。

## 7. Structure / Content / Appearance / Behavior

不采用绝对的 Bone/Skin 二分。

### Structure

DOM 拓扑、display、position、Flex/Grid、尺寸、order、gap、margin、padding、overflow 和响应式规则。

### Content

文字、图片、SVG、视频、链接目标和可访问性文本。

### Appearance

颜色、背景、圆角、阴影、描边、透明度和滤镜。

### Behavior

链接与按钮行为、hover/focus/active、动画、事件、滚动和 sticky。

属性可以同时影响多层。例如 `font-size` 影响视觉、排版和布局，`transform` 影响绘制、层叠和命中测试。因此 AST 保存 `effects`，而不是简单的结构属性/皮肤属性二分。

## 8. Typed Patch

```ts
type VisualPatch =
  | SetText
  | ReplaceAsset
  | InsertNode
  | DeleteNode
  | ReparentNode
  | ReorderNode
  | SetGridPlacement
  | SetStyleProperty
  | SetTransform
  | ResizeNode
  | SetToken
  | SetLayoutPolicy

interface PatchTransaction {
  id: string
  operations: VisualPatch[]
  preconditions: Invariant[]
  allowedImpactNodes: string[]
  protectedNodes: string[]
  inverseOperations: VisualPatch[]
  validationProfile: "content" | "layout" | "appearance" | "theme"
}
```

执行顺序：

1. 在克隆页面中模拟；
2. 等待字体、图片和布局稳定；
3. 计算实际变化节点；
4. 检查结构、布局和像素；
5. 通过后提交；
6. 保存逆 Patch；
7. 失败则换策略或请求用户确认。

LLM 只能生成符合 Schema 的 PatchTransaction，不能自由输出整页 HTML/CSS。

## 9. 六项核心操作

### 9.1 修改文字

- 修改 Text 节点；
- 浏览器执行真实换行；
- 根据 `textOverflow` 决定容器增长、缩字或截断；
- 允许祖先尺寸和后续 Flow 节点移动；
- 保护不相关模块的样式和横向位置。

### 9.2 替换图片

- 只替换资源引用；
- 保留容器、尺寸、`object-fit`、圆角和滤镜；
- 默认不改变布局盒；
- 图片承担宽高比约束时进入布局验证。

### 9.3 移动元素

- Flex/Grid/Block 元素：重排；
- 装饰对象：Transform Offset；
- 用户明确自由摆放：Detach 为 Overlay。

拖动不能默认把普通内容转成绝对定位。

### 9.4 删除模块

- Flow/Flex 默认压缩；
- Grid 根据模块语义选择重新 auto-placement 或保留 Slot；
- Absolute 检查占位关系；
- 删除前显示补位预览。

### 9.5 插入内容

- 优先从相邻组件生成模板；
- 插入正确 DOM 位置；
- 使用原容器 Flex/Grid 规则 Reflow；
- 不直接计算绝对坐标。

### 9.6 缩放、旋转和镜像

- 图片、SVG、装饰优先 Transform；
- 布局容器优先修改尺寸或 Flex/Grid 参数；
- 验证碰撞、裁切和 stacking context。

## 10. 浏览器是唯一布局求解器

系统不实现第二套浏览器布局引擎，只负责：

1. 把用户动作转成正确的 DOM/CSS 操作；
2. 预测和限制允许跟随变化的节点范围。

应用层标记的是“允许变化集合”，不是假装能控制浏览器只重排几个像素。CSS containment 只对经过验证的独立 Section 使用，避免改变原有 containing block 和 stacking context。

## 11. 验证闭环

每次 Patch 都执行三类检查。

### 结构验证

- 只增删预期节点；
- 稳定 ID 唯一；
- AST、DOM 与源码映射同步；
- 没有意外修改事件和可访问性信息。

### 布局验证

- 非预期重叠；
- 巨大空洞；
- 文字溢出；
- 容器越界；
- 保护节点位移；
- 响应式异常；
- 新的滚动条或裁切。

### 像素验证

- `target mask`：允许自由变化；
- `propagation mask`：允许布局传播；
- `protected mask`：只能在阈值内变化。

失败时回滚并尝试另一种 Patch；仍失败则向用户展示多个行为方案。

## 12. 视觉模型调用阶梯

```text
原生 DOM / SVG
    ↓ 无法解释
图片元数据与 Alpha
    ↓
OCR / 图片内文字恢复
    ↓
GroundingDINO 定位 + SAM2 抠图
    ↓
Qwen-Image-Layered 语义分层
    ↓
CCL 拆分同层不连通对象
    ↓
VTracer 矢量化简单图形
    ↓
LayerD 作为分层失败回退
```

视觉模型失败时只影响单个图片节点，不能污染整页 Layout。大型模型通过异步 GPU 任务执行，不进入普通 HTML 导入请求。

## 13. 主题与版式

### Theme

第一阶段安全切换颜色、背景、圆角、阴影、描边和透明度。字体家族、字号、行高需要经过三个视口验证。

### Layout Variant

横版、竖版、16:9、A4 和手机比例不是 Theme，而是独立版式变体：

```ts
interface LayoutVariant {
  id: string
  viewport: Viewport
  moduleOverrides: Record<string, LayoutOverride>
}
```

## 14. 工程模块

```text
editor-app
├── canvas-overlay
├── property-panel
└── history-ui

capture-service
├── sandbox-browser
├── dom-snapshot
├── css-source-map
└── asset-cache

vast-core
├── ast-compiler
├── module-grouper
├── layout-graph
└── token-graph

patch-engine
├── intent-resolver
├── patch-planner
├── simulator
└── source-writer

validator
├── structural-validator
├── layout-validator
├── responsive-validator
└── pixel-diff

vision-worker
├── ocr
├── grounding-sam
├── qwen-layered
├── layerd
└── vectorizer

exporter
├── html-bundle
└── source-diff
```

推荐技术：React + TypeScript、隔离 iframe、Chromium/CDP、PostCSS 或 Lightning CSS、parse5、JSON Schema 约束的 AI 状态机，以及独立 Python GPU Worker。

## 15. 开发里程碑

### M0：架构验证

- 导入 10–20 个真实 AI 生成 HTML；
- 注入稳定 `data-vast-id`；
- 构建 DOM/CSS/Layout Snapshot；
- 三视口渲染前后无明显变化；
- 建立源码映射和隔离沙箱。

### M1：最小完整闭环

- HTML/文件夹导入；
- Visual AST；
- 点击选择和模块树；
- 修改文字；
- 替换图片；
- 删除节点；
- Undo/Redo；
- 事务验证；
- 导出 HTML 包。

### M2：Layout 编辑

- Flex/Grid/Block 拖拽重排；
- 插入内容；
- 缩放、旋转、镜像；
- Layout Dependency Graph；
- 三视口验证；
- 不确定布局人工修正入口。

### M3：AI 与主题

- 自然语言节点定位；
- Schema 约束 Patch；
- 语义 Token 抽取；
- 主题切换；
- 字体主题验证；
- 操作预览与方案选择。

### M4：视觉增强

- 图片内部对象编辑；
- OCR、GroundingDINO、SAM2；
- Qwen-Image-Layered；
- CCL、VTracer；
- LayerD 回退；
- 截图导入。

## 16. 第一版边界

支持：

- 单页静态 HTML/CSS；
- 本地 HTML 文件夹；
- 公开 URL 的冻结副本；
- Block、Flex、Grid、Absolute；
- 文字、图片、SVG；
- 六项核心操作；
- 桌面编辑，平板与手机验证；
- Undo/Redo；
- HTML Bundle 导出。

暂不承诺：

- 保留任意 React/Vue 应用业务逻辑；
- 编辑 Canvas、WebGL、视频内部；
- 跨域 iframe 内部编辑；
- 完整恢复第三方网站源码；
- 图片分层实时返回；
- 自动修改复杂 JavaScript 交互。

## 17. 验收标准

建立 `HTML Edit Replay` 测试集：至少 100 个真实页面、六种操作、三个视口，并为每次操作标注 target、propagation 和 protected 区域。

M1 通过条件：

- 注入稳定 ID 后页面像素差异不超过 0.1%；
- 支持范围内原子编辑成功率不低于 90%；
- 保护区域意外变化不超过 0.5%；
- Undo 后 DOM/CSS Hash 恢复；
- Undo 后截图差异不超过 0.1%；
- 导出文件重新打开后与编辑器预览一致；
- 普通编辑提交延迟不超过 200ms；
- 所有 AI 修改都可预览、撤销和审计。

## 18. 实施起点

下一步直接进入 M0 与 M1：先打通“导入—选择—改文字/图片/删除—验证—撤销—导出”，不先训练 YOLO，也不先接入 Qwen-Image-Layered。只有这条闭环稳定后，才扩展高级 Layout、主题和视觉分层。
