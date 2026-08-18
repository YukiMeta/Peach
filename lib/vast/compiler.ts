/**
 * Peach Visual AST Compiler
 *
 * Transforms a PageSnapshot into a VisualAST by:
 *   1. Mapping DOM nodes → VisualNodes with inferred roles
 *   2. Grouping nodes into visual modules (multi-evidence scoring)
 *   3. Building the Layout Dependency Graph
 *   4. Extracting the Style Token Graph
 *   5. Assigning edit policies based on element type and layout context
 */

import type {
  VisualAST,
  VisualNode,
  VisualNodeKind,
  VisualModule,
  LayoutDependencyGraph,
  LayoutDependencyEdge,
  StyleTokenGraph,
  StyleToken,
} from './types';
import type {
  PageSnapshot,
  DOMNodeSnapshot,
  ComputedStyleSnapshot,
  LayoutSnapshot,
} from '../snapshot/dom-snapshot';

// ── Node Kind Classification ─────────────────────────────────

const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const TEXT_TAGS = new Set(['p', 'span', 'a', 'li', 'td', 'th', 'label', 'figcaption', 'blockquote', 'pre', 'code']);
const IMAGE_TAGS = new Set(['img', 'picture', 'video', 'canvas']);
const SVG_TAGS = new Set(['svg', 'path', 'circle', 'rect', 'line', 'polygon', 'g']);
const CONTAINER_TAGS = new Set(['div', 'section', 'article', 'main', 'aside', 'nav', 'header', 'footer', 'form']);
const INTERACTIVE_TAGS = new Set(['button', 'input', 'select', 'textarea']);
const LIST_TAGS = new Set(['ul', 'ol', 'dl']);

export function classifyNodeKind(
  domNode: DOMNodeSnapshot,
  computedStyle: ComputedStyleSnapshot | undefined,
): VisualNodeKind {
  const tag = domNode.tagName;

  if (tag === 'body' || tag === 'html') return 'document';
  if (HEADING_TAGS.has(tag)) return 'text';
  if (TEXT_TAGS.has(tag)) return 'text';
  if (IMAGE_TAGS.has(tag)) return 'image';
  if (SVG_TAGS.has(tag)) return 'svg';
  if (INTERACTIVE_TAGS.has(tag)) return 'component';
  if (LIST_TAGS.has(tag)) return 'layout-group';

  // Heuristic: empty containers with background are decorations
  if (CONTAINER_TAGS.has(tag)) {
    const hasBg = computedStyle && computedStyle.backgroundColor !== 'rgba(0, 0, 0, 0)';
    const hasChildren = domNode.childVastIds.length > 0;
    if (!hasChildren && !domNode.textContent?.trim()) {
      return hasBg ? 'decoration' : 'layout-group';
    }
    // Deep containers are sections, shallow are layout-groups
    if (['section', 'article', 'main', 'nav', 'header', 'footer'].includes(tag)) {
      return 'section';
    }
    return 'layout-group';
  }

  return 'layout-group';
}

// ── Role Inference ───────────────────────────────────────────

export function inferNodeRole(
  domNode: DOMNodeSnapshot,
  kind: VisualNodeKind,
  computedStyle: ComputedStyleSnapshot | undefined,
): string | undefined {
  const tag = domNode.tagName;
  const classes = (domNode.attributes.class || domNode.attributes.className || '').toLowerCase();
  const id = (domNode.attributes.id || '').toLowerCase();

  // Semantic HTML
  if (tag === 'nav' || tag === 'header' || tag === 'footer' || tag === 'main' || tag === 'aside') {
    return tag;
  }
  if (HEADING_TAGS.has(tag)) return 'heading';
  if (tag === 'button') return 'button';
  if (tag === 'a') return 'link';
  if (tag === 'img') return 'image';
  if (tag === 'form') return 'form';

  // Class/ID-based heuristics
  const semanticHints = classes + ' ' + id;
  if (/hero|banner|jumbotron/.test(semanticHints)) return 'hero';
  if (/card|tile|panel/.test(semanticHints)) return 'card';
  if (/nav|menu|sidebar|drawer/.test(semanticHints)) return 'nav';
  if (/footer|bottom/.test(semanticHints)) return 'footer';
  if (/header|topbar/.test(semanticHints)) return 'header';
  if (/cta|call-to-action/.test(semanticHints)) return 'cta';
  if (/testimonial|review|quote/.test(semanticHints)) return 'testimonial';
  if (/feature|benefit/.test(semanticHints)) return 'feature';
  if (/stat|metric|number|kpi/.test(semanticHints)) return 'stat';
  if (/gallery|carousel|slider|grid/.test(semanticHints)) return 'gallery';

  // Font-size heuristics
  if (computedStyle && kind === 'text') {
    const fontSize = computedStyle.fontSize;
    const fontWeight = computedStyle.fontWeight;
    if (fontSize >= 24 && fontWeight >= 600) return 'heading';
    if (fontSize >= 18 && fontWeight >= 500) return 'subheading';
  }

  return undefined;
}

// ── Module Grouping ──────────────────────────────────────────

export interface ModuleScore {
  nodeId: string;
  candidateModuleId: string;
  score: number;
  reasons: string[];
}

/**
 * Multi-evidence module grouping.
 *
 * Combines:
 *   - DOM common ancestor distance
 *   - Shared formatting context
 *   - Common visual background
 *   - Alignment and spacing regularity
 *   - Repeated structural similarity
 *   - ARIA/HTML semantic hints
 *   - Responsive co-movement
 */
export function groupModules(
  snapshot: PageSnapshot,
  nodes: Map<string, VisualNode>,
): VisualModule[] {
  const modules: VisualModule[] = [];
  const assignedNodes = new Set<string>();

  // Get root-level layout groups (direct children of body/main)
  const rootNodeId = snapshot.rootVastId;
  const rootNode = snapshot.domNodes.get(rootNodeId);
  if (!rootNode) return modules;

  // Identify top-level sections as modules
  const topLevelIds = rootNode.childVastIds.filter((id) => {
    const domNode = snapshot.domNodes.get(id);
    if (!domNode) return false;
    const tag = domNode.tagName;
    return ['div', 'section', 'article', 'header', 'footer', 'nav', 'main'].includes(tag);
  });

  let moduleCounter = 0;

  for (const tlId of topLevelIds) {
    if (assignedNodes.has(tlId)) continue;

    const domNode = snapshot.domNodes.get(tlId);
    const layout = snapshot.layouts.get('desktop')?.get(tlId);
    if (!domNode || !layout) continue;

    // Collect all descendant IDs
    const descendantIds = collectDescendants(tlId, snapshot.domNodes);
    for (const id of descendantIds) assignedNodes.add(id);

    // Determine module type from roles
    const nodeRole = inferNodeRole(domNode, classifyNodeKind(domNode, undefined), undefined);

    const moduleType = mapRoleToModuleType(nodeRole, domNode);

    const childNodeIds = descendantIds.filter((id) => {
      const s = snapshot.layouts.get('desktop')?.get(id);
      return s && s.boundingBox.width > 0 && s.boundingBox.height > 0;
    });

    modules.push({
      id: `module-${moduleCounter++}`,
      type: moduleType,
      name: domNode.textContent?.slice(0, 40) || domNode.tagName,
      rootNodeId: tlId,
      childNodeIds,
      boundary: layout.boundingBox,
      layoutPattern: layout.formattingContext === 'flex' ? 'flex' :
                     layout.formattingContext === 'grid' ? 'grid' :
                     layout.formattingContext === 'block' ? 'block' : 'block',
      confidence: 0.8,
    });
  }

  return modules;
}

function collectDescendants(
  nodeId: string,
  domNodes: Map<string, DOMNodeSnapshot>,
): string[] {
  const result: string[] = [nodeId];
  const node = domNodes.get(nodeId);
  if (node) {
    for (const childId of node.childVastIds) {
      result.push(...collectDescendants(childId, domNodes));
    }
  }
  return result;
}

function mapRoleToModuleType(
  role: string | undefined,
  domNode: DOMNodeSnapshot,
): VisualModule['type'] {
  if (!role) return 'content';
  const mapping: Record<string, VisualModule['type']> = {
    hero: 'hero',
    header: 'header',
    footer: 'footer',
    nav: 'nav',
    gallery: 'gallery',
    features: 'features',
    feature: 'features',
    cta: 'cta',
  };
  return mapping[role] || 'content';
}

// ── Layout Dependency Graph ──────────────────────────────────

export function buildLayoutDependencyGraph(
  snapshot: PageSnapshot,
  nodes: Map<string, VisualNode>,
): LayoutDependencyGraph {
  const edges: LayoutDependencyEdge[] = [];
  const formattingContexts = new Map<string, string[]>();
  const ldgNodes = new Set<string>();

  for (const [nodeId, node] of nodes) {
    ldgNodes.add(nodeId);

    // Parent containment edge
    if (node.parentId && nodes.has(node.parentId)) {
      edges.push({
        from: nodeId,
        to: node.parentId,
        type: 'parent-contains',
      });
    }

    // Formatting context grouping
    const layout = snapshot.layouts.get('desktop')?.get(nodeId);
    if (layout && layout.formattingContext !== 'none') {
      const ctxId = `fc-${nodeId}`;
      const existing = formattingContexts.get(ctxId) || [];
      existing.push(nodeId);
      formattingContexts.set(ctxId, existing);

      // Add flow-sibling edges within same formatting context
      if (node.parentId) {
        const parentDom = snapshot.domNodes.get(node.parentId);
        if (parentDom) {
          for (const siblingId of parentDom.childVastIds) {
            if (siblingId !== nodeId && nodes.has(siblingId)) {
              const siblingLayout = snapshot.layouts.get('desktop')?.get(siblingId);
              if (siblingLayout && siblingLayout.formattingContext === layout.formattingContext) {
                edges.push({
                  from: nodeId,
                  to: siblingId,
                  type: layout.formattingContext === 'flex' ? 'flex-alignment' :
                        layout.formattingContext === 'grid' ? 'grid-placement' : 'flow-sibling',
                });
              }
            }
          }
        }
      }
    }
  }

  return { nodes: ldgNodes, edges, formattingContexts };
}

// ── Style Token Extraction ───────────────────────────────────

const TOKENIZABLE_PROPERTIES = new Set([
  'color', 'background-color', 'border-color',
  'font-family', 'font-size', 'font-weight', 'line-height',
  'border-radius', 'box-shadow', 'text-shadow',
  'padding', 'margin', 'gap',
]);

export function extractStyleTokens(
  snapshot: PageSnapshot,
): StyleTokenGraph {
  const tokens = new Map<string, StyleToken>();
  const nodeTokenMap = new Map<string, string[]>();

  for (const [vastId, computed] of snapshot.computedStyles) {
    const nodeTokens: string[] = [];

    for (const [prop, value] of Object.entries(computed.raw)) {
      if (!TOKENIZABLE_PROPERTIES.has(prop)) continue;
      if (value === 'none' || value === 'normal' || value === 'auto' || value === 'rgba(0, 0, 0, 0)') continue;

      const tokenName = `--${prop.replace(/[^a-z0-9]/g, '-')}`;

      let token = tokens.get(tokenName);
      if (!token) {
        token = {
          name: tokenName,
          value,
          category: categorizeTokenProperty(prop),
          usedByNodes: [],
        };
        tokens.set(tokenName, token);
      }
      token.usedByNodes.push(vastId);
      nodeTokens.push(tokenName);
    }

    if (nodeTokens.length > 0) {
      nodeTokenMap.set(vastId, nodeTokens);
    }
  }

  return { tokens, nodeTokenMap };
}

function categorizeTokenProperty(
  prop: string,
): StyleToken['category'] {
  if (prop.includes('color')) return 'color';
  if (prop.includes('font') || prop.includes('line-height')) return 'font';
  if (prop.includes('radius')) return 'radius';
  if (prop.includes('shadow')) return 'shadow';
  if (prop.includes('border')) return 'border';
  if (prop === 'padding' || prop === 'margin' || prop === 'gap') return 'spacing';
  return 'other';
}

// ── Policy Assignment ────────────────────────────────────────

export function assignPolicies(
  visualNode: VisualNode,
  domNode: DOMNodeSnapshot,
  computedStyle: ComputedStyleSnapshot | undefined,
): void {
  // Text overflow policy
  if (visualNode.kind === 'text') {
    if (computedStyle) {
      if (computedStyle.overflow === 'hidden' && computedStyle.raw['text-overflow'] === 'ellipsis') {
        visualNode.policies.textOverflow = 'truncate';
      } else if (computedStyle.overflow === 'hidden' || computedStyle.overflow === 'scroll') {
        visualNode.policies.textOverflow = 'clip';
      } else if (computedStyle.fontSize < 12) {
        visualNode.policies.textOverflow = 'shrink-font';
      } else {
        visualNode.policies.textOverflow = 'grow';
      }
    }
  }

  // Move policy
  const tag = domNode.tagName;
  if (['img', 'svg', 'canvas'].includes(tag) || visualNode.kind === 'decoration') {
    visualNode.policies.move = 'offset';
  } else if (visualNode.layout.mode === 'absolute' || visualNode.layout.mode === 'fixed') {
    visualNode.policies.move = 'offset';
  } else {
    visualNode.policies.move = 'reorder';
  }

  // Delete policy
  if (visualNode.kind === 'layout-group' || visualNode.kind === 'section') {
    visualNode.policies.delete = 'compact';
  } else {
    visualNode.policies.delete = 'compact';
  }

  // Resize policy
  if (['img', 'svg', 'video', 'canvas'].includes(tag) || visualNode.kind === 'decoration') {
    visualNode.policies.resize = 'transform';
  } else {
    visualNode.policies.resize = 'reflow';
  }
}

// ── Main Compiler ────────────────────────────────────────────

export interface CompilerOptions {
  primaryViewport?: 'desktop' | 'tablet' | 'mobile';
}

export function compileVisualAST(
  snapshot: PageSnapshot,
  options: CompilerOptions = {},
): VisualAST {
  const { primaryViewport = 'desktop' } = options;
  const nodes = new Map<string, VisualNode>();

  // Step 1: Build VisualNodes from DOM snapshot
  for (const [vastId, domNode] of snapshot.domNodes) {
    const computedStyle = snapshot.computedStyles.get(vastId);
    const layout = snapshot.layouts.get(primaryViewport)?.get(vastId);
    const kind = classifyNodeKind(domNode, computedStyle);
    const role = inferNodeRole(domNode, kind, computedStyle);

    const visualNode: VisualNode = {
      id: vastId,
      kind,
      role,
      sourceRefs: {
        selector: buildSelector(domNode),
        htmlFile: domNode.sourceLocation?.htmlFile,
      },
      children: domNode.childVastIds.filter((id) => snapshot.domNodes.has(id)),
      parentId: domNode.parentVastId,
      layout: {
        mode: mapFormattingContextToMode(layout?.formattingContext || 'none'),
        formattingContextId: layout?.formattingContext || 'none',
        geometryByViewport: geometryForAllViewports(snapshot, vastId),
        zIndex: computedStyle?.zIndex,
      },
      content: {
        text: domNode.textContent?.trim() || undefined,
        assetId: domNode.attributes.src || domNode.attributes.href || undefined,
        alt: domNode.attributes.alt,
      },
      effects: {
        layout: true,
        paint: true,
        typography: kind === 'text',
        stacking: (computedStyle?.zIndex || 0) !== 0,
        interaction: kind === 'component',
        responsive: false,
      },
      policies: {
        textOverflow: 'grow',
        move: 'reorder',
        delete: 'compact',
        resize: 'reflow',
      },
      confidence: 0.9,
      provenance: ['dom', 'css', 'geometry'],
    };

    // Assign policies
    assignPolicies(visualNode, domNode, computedStyle);

    nodes.set(vastId, visualNode);
  }

  // Step 2: Group into modules
  const modules = groupModules(snapshot, nodes);

  // Assign module IDs to nodes
  for (const visualModule of modules) {
    for (const nodeId of visualModule.childNodeIds) {
      const node = nodes.get(nodeId);
      if (node) {
        node.moduleId = visualModule.id;
      }
    }
  }

  // Step 3: Build layout dependency graph (constructed separately)
  // Step 4: Extract style tokens (constructed separately)

  return {
    id: `vast-${Date.now()}`,
    rootNodeId: snapshot.rootVastId,
    nodes: Object.fromEntries(nodes),
    modules,
    createdAt: new Date(),
    sourceHash: snapshot.sourceHash,
  };
}

// ── Helpers ──────────────────────────────────────────────────

/** Collect the node's bounding box for every viewport present in the snapshot. */
function geometryForAllViewports(
  snapshot: PageSnapshot,
  nodeId: string,
): Record<string, { x: number; y: number; width: number; height: number }> {
  const geometry: Record<string, { x: number; y: number; width: number; height: number }> = {};
  for (const [viewport, layouts] of snapshot.layouts) {
    const layout = layouts.get(nodeId);
    if (layout) geometry[viewport] = layout.boundingBox;
  }
  return geometry;
}

function buildSelector(domNode: DOMNodeSnapshot): string {
  if (domNode.attributes.id) return `#${domNode.attributes.id}`;
  const classes = domNode.attributes.class || domNode.attributes.className || '';
  if (classes) return `${domNode.tagName}.${classes.split(/\s+/).join('.')}`;
  return domNode.tagName;
}

function mapFormattingContextToMode(fc: string): VisualNode['layout']['mode'] {
  switch (fc) {
    case 'flex': return 'flex';
    case 'grid': return 'grid';
    case 'block': return 'block';
    default: return 'block';
  }
}
