/**
 * Peach Typed Patch System
 *
 * Patches are the ONLY way to modify HTML. Models output Typed Patches,
 * never raw HTML/CSS. Each Patch targets specific nodes and declares its
 * expected impact range.
 */

import type { VisualNodeKind, LayoutMode, TextOverflowPolicy } from './types';

// ── Patch Operations ─────────────────────────────────────────

export interface SetText {
  type: 'set-text';
  nodeId: string;
  value: string;
}

export interface ReplaceAsset {
  type: 'replace-asset';
  nodeId: string;
  src: string;
  preserveLayout: boolean; // inherit original dimensions/fit/position
}

export interface InsertNode {
  type: 'insert-node';
  parentId: string;
  index: number;
  kind: VisualNodeKind;
  content?: Record<string, unknown>;
  templateNodeId?: string; // clone from existing node as template
}

export interface DeleteNode {
  type: 'delete-node';
  nodeId: string;
  compactPolicy: 'compact' | 'keep-slot';
}

export interface ReparentNode {
  type: 'reparent-node';
  nodeId: string;
  newParentId: string;
  newIndex: number;
}

export interface ReorderNode {
  type: 'reorder-node';
  nodeId: string;
  newIndex: number;
}

export interface SetGridPlacement {
  type: 'set-grid-placement';
  nodeId: string;
  row: number;
  column: number;
  rowSpan: number;
  columnSpan: number;
}

export interface SetStyleProperty {
  type: 'set-style-property';
  nodeId: string;
  property: string;
  value: string;
  source: 'inline' | 'class' | 'token';
}

export interface SetTransform {
  type: 'set-transform';
  nodeId: string;
  transform: string; // CSS transform value
}

export interface ResizeNode {
  type: 'resize-node';
  nodeId: string;
  width?: number;
  height?: number;
  mode: 'reflow' | 'transform';
}

export interface SetToken {
  type: 'set-token';
  nodeId: string;
  tokenName: string;
  tokenValue: string;
}

export interface SetLayoutPolicy {
  type: 'set-layout-policy';
  nodeId: string;
  policy: TextOverflowPolicy;
}

export type VisualPatch =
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
  | SetLayoutPolicy;

// ── Patch Transaction ────────────────────────────────────────

export interface PatchInvariant {
  type: 'selector-exists' | 'geometry-unchanged' | 'style-equals' | 'count-unchanged';
  target: string;
  expected: unknown;
}

export type ValidationProfile = 'content' | 'layout' | 'appearance' | 'theme';

export interface PatchTransaction {
  id: string;
  operations: VisualPatch[];

  // Safety guarantees
  preconditions: PatchInvariant[];
  allowedImpactNodes: string[];
  protectedNodes: string[];

  // Rollback
  inverseOperations: VisualPatch[];

  // Validation
  validationProfile: ValidationProfile;

  // Metadata
  description: string;
  source: 'user' | 'ai' | 'system';
}

// ── Patch Result ─────────────────────────────────────────────

export interface PatchValidationError {
  type: 'structure' | 'layout' | 'pixel';
  nodeId: string;
  message: string;
  expectedValue: unknown;
  actualValue: unknown;
}

export interface PatchResult {
  success: boolean;
  transactionId: string;
  affectedNodes: string[];
  errors: PatchValidationError[];
  appliedAt: Date;
  duration: number; // ms
}
