# Peach MVP 施工图：导入 HTML，像 PPT 一样直接修改

## 1. 交付目标

第一版只交付一个网页编辑器：用户导入一份 HTML（本地文件、粘贴代码或网页 URL 快照），页面在编辑画布中打开；用户点击任意可编辑元素，即可修改文字、替换图片、移动、删除、增加、缩放、旋转或镜像；所有操作都能撤销，最后导出修改后的 HTML。

首版的产品闭环只有一条：

```text
上传单个 HTML 或网页 URL
  → 安全加载到 iframe
  → 给元素注入稳定 ID
  → 浏览器采集 DOM / 样式 / 几何
  → 点击画布选中元素
  → 执行一个局部 Command
  → 浏览器自然 Reflow
  → 做轻量校验
  → 写入 Undo / Redo 历史
  → 导出可独立打开的 HTML
```

第一版不是 AI 生成器，也不依赖 AI 才能完成任何基础编辑。

## 2. 第一版范围

### 必须支持

- 单个 `.html` 文件上传、直接粘贴 HTML，或通过网页 URL 抓取静态 HTML 快照。
- 静态 HTML/CSS；导入时冻结并移除 JavaScript。
- 选择普通 DOM 元素，包括文字、`img`、SVG、容器和装饰元素。
- 六项编辑能力全部可实际操作。
- Undo / Redo。
- 导出单个 HTML，重新打开后结果与编辑器一致。
- 桌面画布编辑，桌面/手机两种宽度预览。

### 第一版明确不做

- 从零生成 HTML。
- AI 自然语言修改。
- React/Vue 项目导入及运行时行为保留。
- ZIP/文件夹及复杂相对资源离线打包。
- 截图还原、OCR、图片内部分层。
- 完整源码级 CSS Rule 定位和最小 Git Diff。
- 自研布局引擎、像素级全页面验证、多浏览器兼容。

单 HTML 内的图片可使用绝对 URL、Data URL 或替换时嵌入的新图片。ZIP/文件夹导入放到 MVP 跑通后的下一小版本。

## 3. 页面长什么样

```text
┌──────────────────────────────────────────────────────────────────┐
│ Peach   文件名     桌面/手机预览       撤销 重做       导出 HTML │
├──────────────┬─────────────────────────────────┬─────────────────┤
│              │                                 │  内容            │
│ 页面结构树   │        HTML iframe 画布          │  文字 / 换图     │
│              │                                 │                 │
│ 页面         │     ┌─ 选中框 + 8 个控制点 ─┐   │  布局            │
│ ├─ Hero      │     │                       │   │  宽高 / 排列      │
│ ├─ Features  │     └───────────────────────┘   │                 │
│ └─ Footer    │                                 │  变换            │
│              │                                 │  旋转 / 镜像      │
├──────────────┴─────────────────────────────────┴─────────────────┤
│  ＋文字  ＋图片  复制模块    上移/下移    删除                  │
└──────────────────────────────────────────────────────────────────┘
```

画布交互优先，右侧属性面板作为精确输入和兜底。任何编辑都不要求用户理解 DOM 或 CSS。

## 4. 首版“骨架”：Minimal Visual AST

完整研究版 VAST 暂时收缩成运行时所需的最小结构。DOM 是唯一真相，VAST 是随时可重建的编辑索引，不再维护第二份页面状态。

```ts
interface EditableNode {
  id: string
  tag: string
  kind: 'text' | 'image' | 'svg' | 'container' | 'decoration'
  parentId: string | null
  childIds: string[]
  rect: { x: number; y: number; width: number; height: number }
  layoutMode: 'block' | 'flex' | 'grid' | 'absolute' | 'fixed'
  capabilities: Array<
    'edit-text' | 'replace-image' | 'move' | 'delete' |
    'insert' | 'resize' | 'rotate' | 'mirror'
  >
  policies: {
    move: 'reorder' | 'offset'
    delete: 'compact' | 'keep-slot'
    resize: 'reflow' | 'transform'
  }
}
```

首版不保存 `confidence`、`provenance`、完整 Style Token Graph、完整 Layout Dependency Graph 或多视口几何。需要验证时直接重新读取 iframe 中浏览器计算后的结果。

## 5. 单一状态源

当前代码同时维护 `htmlCleaned`、iframe DOM、VAST 和 Patch Log，导致修改后很容易不同步。首版改为：

```text
iframe DOM                         唯一页面真相
    ├── capture() ───────────────→ EditableNode 索引
    ├── serialize() ─────────────→ 导出 HTML
    └── apply(command) ──────────→ DOM/CSS 局部修改

React state
    ├── selectedNodeId
    ├── currentSnapshotVersion
    ├── viewport
    └── history cursor
```

每个 Command 完成后只做三件事：重新采集受影响节点、增加 `snapshotVersion` 触发界面刷新、记录逆 Command。不得在页面组件里手写 DOM 修改。

## 6. 六项能力的实现合同

### 6.1 修改文字

- 只允许选择“文字叶子节点”直接编辑，避免一次修改误删内部图标或嵌套标签。
- 双击进入就地编辑，右侧文本框提供精确编辑。
- 修改 `textContent` 后让浏览器自然换行和撑高容器。
- 两帧后重新采集目标、祖先和后续兄弟节点的位置。
- 如果出现水平溢出，提示“内容过长”，允许用户撤销；首版不自动偷偷缩小字体。

验收：标题变成两行时，同一流中的后续内容下移，不相关模块样式不变。

### 6.2 替换图片

- 点击 `img` 后可拖入或选择本地图片。
- 新图片转换为 Data URL 写入 `src`，确保单 HTML 可以直接导出。
- 保留原 `img` 元素、宽高、`object-fit`、圆角、滤镜、类名和父容器。
- 默认固定原布局盒；用户可随后使用缩放控制点调整。

验收：换图后原图位置、显示尺寸和视觉样式不变，导出的 HTML 离线重新打开仍能显示新图。

### 6.3 移动元素并自动避让

移动不是一个算法，而是两种明确策略：

- 父容器是 Block/Flex/Grid：拖动时显示插入线，松手后执行 DOM `reorder`，由浏览器自动 Reflow。
- 元素是 Absolute/Fixed：拖动后修改 `left/top` 或平移量，周围普通流内容保持不动。

首版绝不把普通流元素自动转成绝对定位，也不承诺任意像素自由拖放。

验收：卡片在列表中换位后，其他卡片自动补位；绝对定位装饰拖动后不扰动正文。

### 6.4 删除模块并自动补位

- 叶子节点可直接删除。
- 容器节点删除前显示影响范围和确认。
- Block/Flex 默认删除节点并压缩；Grid 默认重新自动排布。
- 删除操作记录父节点、原索引和完整 `outerHTML`，保证可以精确撤销。

验收：删除列表中间卡片后不留空洞，Undo 后节点内容、位置和样式恢复。

### 6.5 增加内容并自动 Reflow

首版提供三种新增方式：

- 新增文字：在选中容器末尾插入与邻近文字相同标签和基础类名的节点。
- 新增图片：在选中容器末尾插入 `img`，继承相邻图片的类名和布局属性。
- 复制模块：深拷贝选中模块，重置内部稳定 ID，插入到原节点之后。

新节点只插入 DOM 顺序，不计算绝对坐标，布局完全交给原容器的 Block/Flex/Grid 规则。

验收：复制一张卡片后，同一列表自然扩展或换行；Undo 后新节点完全消失。

### 6.6 移动、缩放、旋转和镜像

- 移动沿用 6.3 的 `reorder` / `offset` 两种策略。
- 普通布局元素缩放修改 `width/height`，触发真实 Reflow。
- 图片、SVG 和装饰对象的旋转、镜像使用合成后的 `transform`。
- 八个控制点完成缩放；旋转手柄完成旋转；面板提供水平/垂直镜像按钮。
- 保存导入时的基准 transform，Peach 的旋转和镜像在其后合成，不能相互覆盖。

验收：连续执行缩放、旋转、镜像后结果可组合，逐步 Undo 能按相反顺序恢复。

## 7. Command 与历史系统

六项能力统一走 Command，不允许组件直接修改 iframe：

```ts
interface EditorCommand {
  id: string
  type: 'set-text' | 'replace-image' | 'reorder' | 'offset' |
        'delete' | 'insert' | 'resize' | 'transform'
  targetId: string
  payload: unknown
  before: DOMFragment
  after?: DOMFragment
  affectedIds: string[]
}
```

执行协议：

1. 确认目标仍存在。
2. 保存目标和必要父容器的修改前状态。
3. 在 iframe DOM 中执行一个 Command。
4. 等待两个 `requestAnimationFrame` 和图片解码完成。
5. 重新采集受影响区域。
6. 检查溢出、异常空洞、不可见目标和非预期横向滚动条。
7. 通过则写入 History；失败则立即恢复 `before`。
8. 更新结构树、属性面板和选择框。

Undo/Redo 操作同一个 Command 栈，不再分别修改 DOM 和 React 状态。

## 8. 代码施工分区

```text
app/page.tsx
  只负责装配 EditorShell，不再包含具体编辑逻辑

components/editor/
├── EditorShell.tsx             页面状态和面板编排
├── Canvas.tsx                  iframe 生命周期
├── CanvasOverlay.tsx           选择框、拖拽、缩放、旋转手柄
├── ContextToolbar.tsx          新增、复制、排序、删除
├── PropertyPanel.tsx           文字、图片、尺寸、变换精确输入
├── StructureTree.tsx           从当前 DOM 索引生成的结构树
└── ImportPanel.tsx             粘贴和单 HTML 上传

lib/runtime/
├── iframe-runtime.ts           加载、事件桥接、等待布局稳定
├── capture.ts                  DOM、computed style、rect 采集
├── selection.ts                命中测试和能力判断
└── serializer.ts               清除编辑器标记并导出 HTML

lib/editor/
├── commands/types.ts
├── commands/content.ts         改文字、换图片
├── commands/structure.ts       增加、删除、复制、重排
├── commands/geometry.ts        位移、缩放、旋转、镜像
├── command-runner.ts           执行、校验、回滚
└── history.ts                  Undo / Redo

lib/vast/
├── types.ts                    收缩后的 EditableNode 类型
└── compiler.ts                 从真实 iframe snapshot 生成索引

lib/validator/
└── quick-validator.ts          溢出、空洞、越界、目标可见性

tests/
├── fixtures/                   真实 HTML 测试页
└── editor/*.spec.ts            六类操作的浏览器测试
```

现有 `lib/blocks`、`lib/editor/state.ts`、`lib/server/page-builder.ts` 和“AI 生成”入口不参与 MVP 主线。先从界面隐藏并停止新增依赖，待新闭环稳定后再删除。

## 9. 施工顺序

### P0：打通真实地基（第 1–2 天）

- 让 iframe 完成加载后采集真实 DOM、computed style 和 rect。
- 以真实 Snapshot 编译最小 VAST，删除 `buildMockSnapshot`。
- 画布选择框移到 iframe 外层 overlay，不再给用户页面写 outline。
- 建立 iframe DOM 单一状态源和 snapshot version。

完成门槛：上传 HTML 后，画布与结构树都能选中同一个真实节点；文字、图片和容器分类正确。

### P1：内容与结构闭环（第 3–5 天）

- Command Runner 和统一 History。
- 修改文字、替换图片、删除模块。
- 新增文字、新增图片、复制模块。
- 导出清理与重新打开验证。

完成门槛：四类操作可以连续执行、逐步撤销、重做并导出，不发生 DOM/VAST/UI 不同步。

### P2：布局与直接操作（第 6–8 天）

- Block/Flex/Grid 拖拽排序。
- Absolute/Fixed 偏移。
- 八点缩放、旋转手柄、水平/垂直镜像。
- 右侧面板的尺寸和变换精确输入。

完成门槛：拖拽语义由父容器布局决定，不会把普通流元素误改成 absolute。

### P3：稳定与交付（第 9–10 天）

- 20 个真实 HTML fixture，每项能力至少 10 条回放用例。
- 桌面/手机宽度预览。
- 导入错误、外部资源失败、超长文字和复杂 transform 的提示。
- 修复所有阻断级问题，部署一个可公开试用的版本。

完成门槛：六项操作的主路径全部通过自动回放，并可以从上传走到导出。

## 10. MVP 验收清单

- 上传一份单 HTML 后 3 秒内进入可编辑状态（不含外部资源网络等待）。
- 95% 的可见普通 DOM 元素可被准确点选。
- 六项能力各自在支持范围内成功率达到 90%。
- 每项操作都有 Undo / Redo，撤销后目标 DOM 片段恢复一致。
- 连续执行 20 个操作后，画布、结构树和属性面板仍指向同一节点状态。
- 导出的 HTML 不包含选择框、编辑器事件、临时 Blob URL 或内部 UI 标记。
- 导出文件重新打开后，编辑结果与编辑器预览一致。
- 不相关模块不出现新增水平滚动、元素消失或明显重叠。

## 11. 关键决策与红线

1. **先做编辑器，不做生成器。** “AI 生成”从 MVP 界面隐藏。
2. **DOM 是唯一页面状态。** VAST 只做可重建的编辑索引。
3. **浏览器负责 Reflow。** 不开发自己的布局求解器。
4. **移动必须尊重布局语义。** 普通流重排，绝对元素偏移。
5. **所有修改统一走 Command。** 禁止 UI 组件直接操作 iframe DOM。
6. **先保证可撤销和可导出，再加智能。** AI Patch、主题和完整验证均排在六项能力之后。

## 12. 第一刀从哪里下

第一个 PR 只完成这一条纵向切片：

```text
上传 HTML
  → iframe 真实采集
  → 生成可选择的 EditableNode
  → 修改一个文字叶子
  → 浏览器 Reflow
  → Undo / Redo
  → 导出并重新打开一致
```

这个 PR 会同时替换 `buildMockSnapshot`、空的 `onSnapshotUpdate`、页面组件内的直接 DOM 修改和失效的 Undo/Redo。它不是“做一个底层模块”，而是第一次把用户闭环完整跑通。之后五项能力都只是在同一条 Command 管线上增加新的操作类型。
