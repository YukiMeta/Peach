/**
 * Peach Visual AST — Core Types
 *
 * Visual AST is the editing semantic layer between raw DOM and user intent.
 * It does NOT replace DOM or browser layout — it annotates them.
 *
 * Philosophy: DOM/CSS provides facts, VAST expresses editing semantics,
 * Browser is the only layout solver.
 */

// ── Visual Node ──────────────────────────────────────────────

export type VisualNodeKind =
  | 'document'
  | 'section'
  | 'layout-group'
  | 'component'
  | 'text'
  | 'image'
  | 'svg'
  | 'shape'
  | 'decoration'
  | 'raster-layer';

export type LayoutMode =
  | 'block'
  | 'flex'
  | 'grid'
  | 'absolute'
  | 'fixed'
  | 'overlay';

export type TextOverflowPolicy = 'grow' | 'shrink-font' | 'truncate' | 'clip';
export type MovePolicy = 'reorder' | 'offset' | 'detach';
export type DeletePolicy = 'compact' | 'keep-slot';
export type ResizePolicy = 'reflow' | 'transform';

export type ProvenanceSource = 'dom' | 'css' | 'geometry' | 'vlm' | 'vision' | 'user';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GridPlacement {
  row: number;
  column: number;
  rowSpan: number;
  columnSpan: number;
}

export interface VisualNodeEffects {
  layout: boolean;       // Changing this affects layout
  paint: boolean;        // Changing this affects visual rendering only
  typography: boolean;   // Changing this affects text layout
  stacking: boolean;     // Changing this affects z-order
  interaction: boolean;  // Changing this affects user interaction
  responsive: boolean;   // Changing this affects responsive behavior
}

export interface VisualNodePolicies {
  textOverflow: TextOverflowPolicy;
  move: MovePolicy;
  delete: DeletePolicy;
  resize: ResizePolicy;
}

export interface SourceRef {
  domBackendNodeId?: number;
  selector?: string;
  htmlFile?: string;
  cssRuleIds?: string[];
  assetId?: string;
}

export interface VisualNode {
  id: string;
  kind: VisualNodeKind;
  role?: string; // e.g., 'heading', 'button', 'nav', 'card', 'hero'

  // Back-reference to source
  sourceRefs: SourceRef;

  // Tree structure
  children: string[];
  parentId?: string;

  // Layout information
  layout: {
    mode: LayoutMode;
    formattingContextId: string;
    geometryByViewport: Record<string, Rect>; // 'desktop' | 'tablet' | 'mobile'
    order?: number;
    gridPlacement?: GridPlacement;
    zIndex?: number;
  };

  // Content
  content?: {
    text?: string;
    assetId?: string;
    alt?: string;
  };

  // Effect classification
  effects: VisualNodeEffects;

  // Edit policies
  policies: VisualNodePolicies;

  // Confidence and provenance
  confidence: number; // 0.0 - 1.0
  provenance: ProvenanceSource[];

  // Module membership
  moduleId?: string;
}

// ── Visual AST ───────────────────────────────────────────────

export interface VisualAST {
  id: string;
  rootNodeId: string;
  nodes: Record<string, VisualNode>;
  modules: VisualModule[];
  createdAt: Date;
  sourceHash: string;
}

// ── Module ───────────────────────────────────────────────────

export interface VisualModule {
  id: string;
  type: 'header' | 'hero' | 'features' | 'gallery' | 'content' | 'cta' | 'footer' | 'nav' | 'unknown';
  name: string;
  rootNodeId: string;
  childNodeIds: string[];
  boundary: Rect;
  layoutPattern: LayoutMode;
  confidence: number;
}

// ── Layout Dependency Graph ──────────────────────────────────

export interface LayoutDependencyEdge {
  from: string;  // node ID
  to: string;    // node ID
  type: 'parent-contains' | 'flow-sibling' | 'flex-alignment' | 'grid-placement' | 'absolute-reference';
}

export interface LayoutDependencyGraph {
  nodes: Set<string>;
  edges: LayoutDependencyEdge[];
  formattingContexts: Map<string, string[]>; // contextId → nodeIds
}

// ── Style Token Graph ────────────────────────────────────────

export interface StyleToken {
  name: string;       // e.g., '--color-primary'
  value: string;      // e.g., '#3b82f6'
  category: 'color' | 'font' | 'spacing' | 'radius' | 'shadow' | 'border' | 'other';
  usedByNodes: string[];
}

export interface StyleTokenGraph {
  tokens: Map<string, StyleToken>;
  nodeTokenMap: Map<string, string[]>; // nodeId → token names
}

// ── Patch Log ────────────────────────────────────────────────

export interface PatchLogEntry {
  id: string;
  timestamp: Date;
  transactionId: string;
  description: string;
  forwardPatch: unknown;
  inversePatch: unknown;
}

// ── Render Baseline ──────────────────────────────────────────

export interface RenderBaseline {
  viewport: 'desktop' | 'tablet' | 'mobile';
  screenshot: ArrayBuffer;
  nodeSnapshots: Map<string, Rect>;
  protectedMasks: Map<string, Rect>; // nodeId → protected region
}

// ── Uncertainty Registry ─────────────────────────────────────

export interface UncertaintyEntry {
  nodeId: string;
  field: string;       // what is uncertain
  reason: string;
  alternatives: string[];
  resolvedBy?: 'user' | 'heuristic';
  resolvedValue?: unknown;
}

export interface UncertaintyRegistry {
  entries: Map<string, UncertaintyEntry[]>;
}
