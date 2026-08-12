/**
 * Peach Validator
 *
 * Three-tier validation for every PatchTransaction:
 *   1. Structural: Are the right nodes affected? No unintended DOM changes?
 *   2. Layout: No overflow, no overlaps, no giant holes, no shift in protected areas?
 *   3. Pixel: Pixel-level diff between pre/post patch in target vs protected regions
 */

import type { PatchTransaction, PatchValidationError } from '../vast/patch';
import type { PageSnapshot, LayoutSnapshot } from '../snapshot/dom-snapshot';
import type { VisualAST, Rect } from '../vast/types';

// ── Structural Validator ─────────────────────────────────────

export interface StructuralCheckResult {
  valid: boolean;
  errors: PatchValidationError[];
}

/**
 * Verify that only expected nodes were changed by a patch.
 */
export function validateStructure(
  transaction: PatchTransaction,
  preSnapshot: PageSnapshot,
  postSnapshot: PageSnapshot,
): StructuralCheckResult {
  const errors: PatchValidationError[] = [];

  // Check 1: All preconditions still hold
  for (const precondition of transaction.preconditions) {
    const result = checkPrecondition(precondition, postSnapshot);
    if (!result.pass) {
      errors.push({
        type: 'structure',
        nodeId: precondition.target,
        message: `Precondition failed: ${precondition.type}`,
        expectedValue: precondition.expected,
        actualValue: result.actual,
      });
    }
  }

  // Check 2: Protected nodes unchanged
  for (const protectedId of transaction.protectedNodes) {
    const preNode = preSnapshot.domNodes.get(protectedId);
    const postNode = postSnapshot.domNodes.get(protectedId);

    if (!preNode || !postNode) {
      errors.push({
        type: 'structure',
        nodeId: protectedId,
        message: 'Protected node was added or removed',
        expectedValue: preNode?.tagName || 'exists',
        actualValue: postNode?.tagName || 'missing',
      });
      continue;
    }

    // Check attributes haven't changed (except vast-id)
    const preAttrs = { ...preNode.attributes };
    const postAttrs = { ...postNode.attributes };
    delete preAttrs['data-vast-id'];
    delete postAttrs['data-vast-id'];

    if (JSON.stringify(preAttrs) !== JSON.stringify(postAttrs)) {
      errors.push({
        type: 'structure',
        nodeId: protectedId,
        message: 'Protected node attributes changed',
        expectedValue: preAttrs,
        actualValue: postAttrs,
      });
    }
  }

  // Check 3: All changed nodes are in allowedImpactNodes
  const changedIds = findChangedNodes(preSnapshot, postSnapshot);
  const unauthorizedChanges = changedIds.filter(
    (id) => !transaction.allowedImpactNodes.includes(id),
  );

  for (const id of unauthorizedChanges) {
    // Only flag if it's not a descendant of an allowed node
    const isDescendant = transaction.allowedImpactNodes.some(
      (allowedId) => isDescendantOf(id, allowedId, postSnapshot),
    );
    if (!isDescendant) {
      errors.push({
        type: 'structure',
        nodeId: id,
        message: 'Unauthorized node was changed by patch',
        expectedValue: 'unchanged',
        actualValue: 'changed',
      });
    }
  }

  return { valid: errors.length === 0, errors };
}

// ── Layout Validator ─────────────────────────────────────────

export interface LayoutCheckResult {
  valid: boolean;
  errors: PatchValidationError[];
}

/**
 * Verify no layout regressions in the viewport.
 */
export function validateLayout(
  preLayouts: Map<string, LayoutSnapshot>,
  postLayouts: Map<string, LayoutSnapshot>,
  transaction: PatchTransaction,
): LayoutCheckResult {
  const errors: PatchValidationError[] = [];

  // Check 1: No unexpected overlaps
  for (const [nodeId, postLayout] of postLayouts) {
    const preLayout = preLayouts.get(nodeId);
    if (!preLayout) continue;

    for (const [otherId, otherLayout] of postLayouts) {
      if (otherId === nodeId) continue;
      const preOther = preLayouts.get(otherId);
      if (!preOther) continue;

      const preOverlap = rectsOverlap(preLayout.boundingBox, preOther.boundingBox);
      const postOverlap = rectsOverlap(postLayout.boundingBox, otherLayout.boundingBox);

      // New overlap that didn't exist before
      if (!preOverlap && postOverlap) {
        // Only flag if one of them is a protected node
        if (
          transaction.protectedNodes.includes(nodeId) ||
          transaction.protectedNodes.includes(otherId)
        ) {
          errors.push({
            type: 'layout',
            nodeId,
            message: `New overlap detected with ${otherId}`,
            expectedValue: 'no overlap',
            actualValue: 'overlap',
          });
        }
      }
    }
  }

  // Check 2: No giant holes in the layout (simplified check)
  for (const protectedId of transaction.protectedNodes) {
    const preLayout = preLayouts.get(protectedId);
    const postLayout = postLayouts.get(protectedId);
    if (!preLayout || !postLayout) continue;

    const dx = Math.abs(postLayout.boundingBox.x - preLayout.boundingBox.x);
    const dy = Math.abs(postLayout.boundingBox.y - preLayout.boundingBox.y);

    // Protected nodes shouldn't shift by more than 2px
    if (dx > 2 || dy > 2) {
      errors.push({
        type: 'layout',
        nodeId: protectedId,
        message: `Protected node shifted by (${dx}, ${dy})px`,
        expectedValue: `(${preLayout.boundingBox.x}, ${preLayout.boundingBox.y})`,
        actualValue: `(${postLayout.boundingBox.x}, ${postLayout.boundingBox.y})`,
      });
    }
  }

  return { valid: errors.length === 0, errors };
}

// ── Pixel Validator (simplified) ─────────────────────────────

export interface PixelCheckResult {
  valid: boolean;
  errors: PatchValidationError[];
}

/**
 * Simplified pixel diff — checks that protected regions haven't changed.
 * Full pixel-level comparison requires screenshots (deferred to Phase 2).
 */
export function validatePixels(
  _preScreenshot: ArrayBuffer | undefined,
  _postScreenshot: ArrayBuffer | undefined,
  _transaction: PatchTransaction,
): PixelCheckResult {
  // Phase 1: Skip pixel diff on every operation
  // Full pixel validation requires Headless Chrome screenshots
  // and will be implemented in Phase 2 with the capture service
  return { valid: true, errors: [] };
}

// ── Combined Validation ──────────────────────────────────────

export interface FullValidationResult {
  valid: boolean;
  structure: StructuralCheckResult;
  layout: LayoutCheckResult;
  pixel: PixelCheckResult;
  allErrors: PatchValidationError[];
}

export function runFullValidation(
  transaction: PatchTransaction,
  preSnapshot: PageSnapshot,
  postSnapshot: PageSnapshot,
  preLayouts: Map<string, LayoutSnapshot>,
  postLayouts: Map<string, LayoutSnapshot>,
  preScreenshot?: ArrayBuffer,
  postScreenshot?: ArrayBuffer,
): FullValidationResult {
  const structure = validateStructure(transaction, preSnapshot, postSnapshot);
  const layout = validateLayout(preLayouts, postLayouts, transaction);
  const pixel = validatePixels(preScreenshot, postScreenshot, transaction);

  return {
    valid: structure.valid && layout.valid && pixel.valid,
    structure,
    layout,
    pixel,
    allErrors: [...structure.errors, ...layout.errors, ...pixel.errors],
  };
}

// ── Helpers ──────────────────────────────────────────────────

function checkPrecondition(
  precondition: PatchTransaction['preconditions'][0],
  snapshot: PageSnapshot,
): { pass: boolean; actual: unknown } {
  switch (precondition.type) {
    case 'selector-exists': {
      const exists = snapshot.domNodes.has(precondition.target);
      return { pass: exists === precondition.expected, actual: exists };
    }
    case 'geometry-unchanged': {
      const layout = snapshot.layouts.get('desktop')?.get(precondition.target);
      return {
        pass: layout !== undefined,
        actual: layout?.boundingBox || 'not found',
      };
    }
    case 'count-unchanged': {
      return {
        pass: snapshot.domNodes.size === (precondition.expected as number),
        actual: snapshot.domNodes.size,
      };
    }
    default:
      return { pass: true, actual: null };
  }
}

function findChangedNodes(
  pre: PageSnapshot,
  post: PageSnapshot,
): string[] {
  const changed: string[] = [];

  for (const [id, postNode] of post.domNodes) {
    const preNode = pre.domNodes.get(id);
    if (!preNode) {
      changed.push(id); // New node
      continue;
    }

    // Check text content
    if (preNode.textContent !== postNode.textContent) {
      changed.push(id);
      continue;
    }

    // Check attributes
    const preAttrs = { ...preNode.attributes };
    const postAttrs = { ...postNode.attributes };
    delete preAttrs['data-vast-id'];
    delete postAttrs['data-vast-id'];

    if (JSON.stringify(preAttrs) !== JSON.stringify(postAttrs)) {
      changed.push(id);
    }
  }

  // Check for removed nodes
  for (const id of pre.domNodes.keys()) {
    if (!post.domNodes.has(id)) {
      changed.push(id);
    }
  }

  return changed;
}

function isDescendantOf(
  nodeId: string,
  ancestorId: string,
  snapshot: PageSnapshot,
): boolean {
  let current = snapshot.domNodes.get(nodeId);
  while (current) {
    if (current.vastId === ancestorId) return true;
    current = current.parentVastId
      ? snapshot.domNodes.get(current.parentVastId)
      : undefined;
  }
  return false;
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return !(
    a.x + a.width < b.x ||
    b.x + b.width < a.x ||
    a.y + a.height < b.y ||
    b.y + b.height < a.y
  );
}
