/**
 * Peach Patch Engine
 *
 * Core editing engine that applies Typed Patches to the Visual AST
 * and its underlying DOM. Runs in three phases:
 *   1. Simulate: Apply patch to a cloned DOM, measure results
 *   2. Validate: Check structure, layout, and pixel invariants
 *   3. Commit: Write validated changes to the real DOM/CSS
 */

import type { VisualAST } from '../vast/types';
import type {
  VisualPatch,
  PatchTransaction,
  PatchResult,
  PatchValidationError,
} from '../vast/patch';
import type { PageSnapshot } from '../snapshot/dom-snapshot';

// ── Patch Simulator ──────────────────────────────────────────

export interface SimulationContext {
  ast: VisualAST;
  snapshot: PageSnapshot;
  cloneContainer: HTMLElement;
}

/**
 * Simulate applying a PatchTransaction on a cloned DOM container.
 * Returns the set of actually affected node IDs.
 */
export function simulatePatch(
  transaction: PatchTransaction,
  context: SimulationContext,
): { affectedNodes: Set<string>; errors: PatchValidationError[] } {
  const affectedNodes = new Set<string>();
  const errors: PatchValidationError[] = [];

  for (const op of transaction.operations) {
    try {
      const result = simulateOperation(op, context);
      result.affected.forEach((id) => affectedNodes.add(id));
    } catch (e) {
      errors.push({
        type: 'structure',
        nodeId: (op as { nodeId?: string }).nodeId || 'unknown',
        message: e instanceof Error ? e.message : 'Unknown simulation error',
        expectedValue: null,
        actualValue: null,
      });
    }
  }

  return { affectedNodes, errors };
}

function simulateOperation(
  op: VisualPatch,
  context: SimulationContext,
): { affected: Set<string> } {
  const affected = new Set<string>();
  const container = context.cloneContainer;
  const ast = context.ast;

  switch (op.type) {
    case 'set-text': {
      const el = findElementById(container, op.nodeId);
      if (el) {
        el.textContent = op.value;
        affected.add(op.nodeId);
        // Mark parent containers as potentially affected
        markAncestorsAffected(op.nodeId, ast, affected);
      }
      break;
    }

    case 'replace-asset': {
      const el = findElementById(container, op.nodeId);
      if (el instanceof HTMLImageElement) {
        el.src = op.src;
        affected.add(op.nodeId);
      } else if (el) {
        el.setAttribute('src', op.src);
        affected.add(op.nodeId);
      }
      break;
    }

    case 'delete-node': {
      const el = findElementById(container, op.nodeId);
      if (el && el.parentElement) {
        const parentId = el.parentElement.getAttribute('data-vast-id') || '';
        el.parentElement.removeChild(el);
        affected.add(op.nodeId);
        affected.add(parentId);
        // Siblings of deleted node need reflow
        const siblings = el.parentElement.children;
        for (const sib of Array.from(siblings)) {
          affected.add(sib.getAttribute('data-vast-id') || '');
        }
      }
      break;
    }

    case 'insert-node': {
      const parentEl = findElementById(container, op.parentId);
      if (parentEl) {
        const newNode = document.createElement('div');
        newNode.setAttribute('data-vast-id', `new-${Date.now()}`);
        if (op.content) {
          Object.entries(op.content).forEach(([key, val]) => {
            newNode.setAttribute(`data-${key}`, String(val));
          });
        }
        const children = Array.from(parentEl.children);
        if (op.index < children.length) {
          parentEl.insertBefore(newNode, children[op.index]);
        } else {
          parentEl.appendChild(newNode);
        }
        affected.add(op.parentId);
        affected.add(newNode.getAttribute('data-vast-id') || '');
      }
      break;
    }

    case 'set-style-property': {
      const el = findElementById(container, op.nodeId);
      if (el instanceof HTMLElement) {
        el.style.setProperty(op.property, op.value);
        affected.add(op.nodeId);
        // If the property affects layout, mark ancestors
        if (isLayoutProperty(op.property)) {
          markAncestorsAffected(op.nodeId, ast, affected);
        }
      }
      break;
    }

    case 'set-transform': {
      const el = findElementById(container, op.nodeId);
      if (el instanceof HTMLElement) {
        el.style.transform = op.transform;
        affected.add(op.nodeId);
      }
      break;
    }

    case 'resize-node': {
      const el = findElementById(container, op.nodeId);
      if (el instanceof HTMLElement) {
        if (op.width !== undefined) el.style.width = `${op.width}px`;
        if (op.height !== undefined) el.style.height = `${op.height}px`;
        affected.add(op.nodeId);
        markAncestorsAffected(op.nodeId, ast, affected);
      }
      break;
    }

    case 'set-token': {
      const el = findElementById(container, op.nodeId);
      if (el instanceof HTMLElement) {
        el.style.setProperty(op.tokenName, op.tokenValue);
        affected.add(op.nodeId);
      }
      break;
    }

    default: {
      // reparent-node, reorder-node, set-grid-placement, set-layout-policy
      // These are more complex and will be fully implemented with the
      // constraint propagation system in Phase 2
      break;
    }
  }

  return { affected };
}

// ── Helpers ──────────────────────────────────────────────────

function findElementById(container: HTMLElement, vastId: string): Element | null {
  return container.querySelector(`[data-vast-id="${vastId}"]`);
}

function markAncestorsAffected(
  nodeId: string,
  ast: VisualAST,
  affected: Set<string>,
): void {
  let current = ast.nodes[nodeId];
  while (current && current.parentId) {
    affected.add(current.parentId);
    current = ast.nodes[current.parentId];
  }
}

function isLayoutProperty(prop: string): boolean {
  const layoutProps = new Set([
    'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height',
    'display', 'position', 'flex-direction', 'flex-wrap', 'flex-grow', 'flex-shrink',
    'grid-template-columns', 'grid-template-rows', 'grid-column', 'grid-row',
    'justify-content', 'align-items', 'align-content', 'align-self',
    'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
    'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'gap', 'row-gap', 'column-gap',
    'box-sizing', 'overflow',
  ]);
  return layoutProps.has(prop);
}

// ── Source Writer ────────────────────────────────────────────

/**
 * Write validated patch results back to the real DOM.
 * Mutations are applied directly to the live preview container.
 */
export function commitPatch(
  transaction: PatchTransaction,
  liveContainer: HTMLElement,
): PatchResult {
  const affectedNodes: string[] = [];
  const errors: PatchValidationError[] = [];
  const startTime = performance.now();

  for (const op of transaction.operations) {
    try {
      const ids = applyOperationToLive(op, liveContainer);
      affectedNodes.push(...ids);
    } catch (e) {
      errors.push({
        type: 'structure',
        nodeId: (op as { nodeId?: string }).nodeId || 'unknown',
        message: e instanceof Error ? e.message : 'Failed to apply operation',
        expectedValue: null,
        actualValue: null,
      });
    }
  }

  return {
    success: errors.length === 0,
    transactionId: transaction.id,
    affectedNodes,
    errors,
    appliedAt: new Date(),
    duration: performance.now() - startTime,
  };
}

function applyOperationToLive(
  op: VisualPatch,
  container: HTMLElement,
): string[] {
  const affected: string[] = [];

  switch (op.type) {
    case 'set-text': {
      const el = findElementById(container, op.nodeId);
      if (el) {
        el.textContent = op.value;
        affected.push(op.nodeId);
      }
      break;
    }

    case 'replace-asset': {
      const el = findElementById(container, op.nodeId);
      if (el) {
        if (el instanceof HTMLImageElement) {
          el.src = op.src;
        }
        el.setAttribute('src', op.src);
        affected.push(op.nodeId);
      }
      break;
    }

    case 'delete-node': {
      const el = findElementById(container, op.nodeId);
      if (el && el.parentElement) {
        affected.push(el.parentElement.getAttribute('data-vast-id') || '');
        el.parentElement.removeChild(el);
        affected.push(op.nodeId);
      }
      break;
    }

    case 'set-style-property': {
      const el = findElementById(container, op.nodeId);
      if (el instanceof HTMLElement) {
        el.style.setProperty(op.property, op.value);
        affected.push(op.nodeId);
      }
      break;
    }

    case 'set-transform': {
      const el = findElementById(container, op.nodeId);
      if (el instanceof HTMLElement) {
        el.style.transform = op.transform;
        affected.push(op.nodeId);
      }
      break;
    }

    case 'resize-node': {
      const el = findElementById(container, op.nodeId);
      if (el instanceof HTMLElement) {
        if (op.width !== undefined) el.style.width = `${op.width}px`;
        if (op.height !== undefined) el.style.height = `${op.height}px`;
        affected.push(op.nodeId);
      }
      break;
    }

    default:
      // More complex operations deferred
      break;
  }

  return affected;
}

// ── Patch Log for Undo/Redo ──────────────────────────────────

export interface PatchLog {
  undoStack: PatchTransaction[];
  redoStack: PatchTransaction[];
}

export function createPatchLog(): PatchLog {
  return { undoStack: [], redoStack: [] };
}

export function pushPatch(
  log: PatchLog,
  transaction: PatchTransaction,
): PatchLog {
  return {
    undoStack: [...log.undoStack, transaction],
    redoStack: [], // Clear redo on new action
  };
}

export function undoPatch(
  log: PatchLog,
  liveContainer: HTMLElement,
): { log: PatchLog; applied: PatchTransaction | null } {
  if (log.undoStack.length === 0) return { log, applied: null };

  const toUndo = log.undoStack[log.undoStack.length - 1];

  // Apply inverse operations
  for (const inverseOp of toUndo.inverseOperations) {
    try {
      applyOperationToLive(inverseOp, liveContainer);
    } catch {
      // Log but don't fail — inverse ops are best-effort
      console.warn('Failed to apply inverse operation:', inverseOp);
    }
  }

  return {
    log: {
      undoStack: log.undoStack.slice(0, -1),
      redoStack: [toUndo, ...log.redoStack],
    },
    applied: toUndo,
  };
}

export function redoPatch(
  log: PatchLog,
  liveContainer: HTMLElement,
): { log: PatchLog; applied: PatchTransaction | null } {
  if (log.redoStack.length === 0) return { log, applied: null };

  const toRedo = log.redoStack[0];

  for (const op of toRedo.operations) {
    try {
      applyOperationToLive(op, liveContainer);
    } catch {
      console.warn('Failed to redo operation:', op);
    }
  }

  return {
    log: {
      undoStack: [...log.undoStack, toRedo],
      redoStack: log.redoStack.slice(1),
    },
    applied: toRedo,
  };
}
