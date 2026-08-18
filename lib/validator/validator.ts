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
import type { Rect } from '../vast/types';
import { decodePng, diffImages, PixelDiffError } from './pixel-diff';
import type { Inflate } from './pixel-diff';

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

// ── Pixel Validator ──────────────────────────────────────────

export interface PixelCheckResult {
  valid: boolean;
  errors: PatchValidationError[];
  /** Diff statistics for diagnostics (undefined when no screenshots ran). */
  stats?: {
    checkedPixels: number;
    changedPixels: number;
    changedRatio: number;
  };
}

export interface ValidatePixelsOptions {
  /**
   * Regions (viewport-relative rects) that must stay unchanged — typically
   * the protected nodes' bounding boxes. Omitted = compare the whole image.
   */
  protectedRegions?: Rect[];
  /** Max per-channel delta before a pixel counts as changed (default 16). */
  maxChannelDelta?: number;
  /** Changed / checked ratio ceiling (default 0.01 = 1%). */
  thresholdRatio?: number;
  /** Environment inflate for PNG decode (node:zlib or DecompressionStream). */
  inflate?: Inflate;
}

/**
 * Real pixel validation: decode both PNG screenshots and diff them
 * region-aware. Without screenshots this reports valid (no pixel evidence
 * was requested); with unreadable screenshots it fails closed — a broken
 * capture must never pass validation silently.
 */
export function validatePixels(
  preScreenshot: ArrayBuffer | undefined,
  postScreenshot: ArrayBuffer | undefined,
  transaction: PatchTransaction,
  options: ValidatePixelsOptions = {},
): PixelCheckResult {
  const errors: PatchValidationError[] = [];

  if (!preScreenshot || !postScreenshot) {
    return {
      valid: true,
      errors,
      // No screenshots supplied — caller decided pixel evidence is
      // unavailable for this operation (e.g. headless capture off).
    };
  }

  const nodeId =
    (transaction.operations[0] && 'nodeId' in transaction.operations[0]
      ? (transaction.operations[0] as { nodeId: string }).nodeId
      : undefined) ?? 'page';

  try {
    const inflate = options.inflate ?? nodeInflate();
    const pre = decodePng(new Uint8Array(preScreenshot), inflate);
    const post = decodePng(new Uint8Array(postScreenshot), inflate);
    const diff = diffImages(pre, post, {
      regions: options.protectedRegions,
      maxChannelDelta: options.maxChannelDelta,
      thresholdRatio: options.thresholdRatio,
    });

    if (!diff.valid) {
      errors.push({
        type: 'pixel',
        nodeId,
        message: diff.sizeMismatch
          ? '前后截图尺寸不一致'
          : `像素差异超限：${(diff.changedRatio * 100).toFixed(2)}% 的像素发生变化`,
        expectedValue: `≤ ${((options.thresholdRatio ?? 0.01) * 100).toFixed(2)}%`,
        actualValue: `${(diff.changedRatio * 100).toFixed(2)}%`,
      });
    }

    return {
      valid: diff.valid,
      errors,
      stats: {
        checkedPixels: diff.checkedPixels,
        changedPixels: diff.changedPixels,
        changedRatio: diff.changedRatio,
      },
    };
  } catch (error) {
    // Unreadable screenshots must not pass validation silently.
    errors.push({
      type: 'pixel',
      nodeId,
      message: error instanceof PixelDiffError ? error.message : '截图解码失败',
      expectedValue: '可解码的截图',
      actualValue: '解码错误',
    });
    return { valid: false, errors };
  }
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
  pixelOptions?: ValidatePixelsOptions,
): FullValidationResult {
  const structure = validateStructure(transaction, preSnapshot, postSnapshot);
  const layout = validateLayout(preLayouts, postLayouts, transaction);
  const pixel = validatePixels(preScreenshot, postScreenshot, transaction, pixelOptions);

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

/**
 * Node-side zlib inflate. The validator is isomorphic; Node callers get a
 * synchronous inflate out of the box, browser callers pass an explicit one
 * (DecompressionStream is async and must be wired by the caller).
 */
function nodeInflate(): Inflate {
  return (deflated: Uint8Array): Uint8Array => {
    // `node:` prefix keeps bundlers from trying to polyfill this import
    // in browser bundles.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const zlib = require('node:zlib') as { inflateSync(b: Uint8Array): Uint8Array };
    return zlib.inflateSync(deflated);
  };
}
