/**
 * Peach HTML Importer
 *
 * Parses user-provided HTML (local file or pasted) into a clean,
 * self-contained, ID-injected document ready for snapshot capture.
 *
 * Uses parse5 for standards-compliant HTML5 parsing in Node.js.
 */

import * as parse5 from 'parse5';
import type { DefaultTreeAdapterMap } from 'parse5';

type Document = DefaultTreeAdapterMap['document'];
type Element = DefaultTreeAdapterMap['element'];
type TextNode = DefaultTreeAdapterMap['textNode'];
type ChildNode = DefaultTreeAdapterMap['childNode'];

// ── Import Result ────────────────────────────────────────────

export interface ImportResult {
  html: string;              // Cleaned, ID-injected HTML string
  rootElement: string;       // Tag name of root element
  nodeCount: number;         // Total elements injected with data-vast-id
  warnings: string[];        // Non-fatal issues found during import
  sourceHash: string;        // Hash of original input
}

// ── HTML Cleaning ────────────────────────────────────────────

/**
 * Parse and clean user-provided HTML.
 *
 * Steps:
 *   1. Parse with parse5
 *   2. Extract only the body content (or full document if no body)
 *   3. Inline any linked resources (future: fonts, images)
 *   4. Strip scripts (freeze JS — Phase 1 policy)
 *   5. Inject stable data-vast-id into every element
 *   6. Serialize back to clean HTML
 */
export async function importHTML(rawHTML: string): Promise<ImportResult> {
  const warnings: string[] = [];
  const sourceHash = hashString(rawHTML);

  // Step 1: Parse
  const document = parse5.parse(rawHTML, {
    sourceCodeLocationInfo: true,
  });

  // Step 2: Find body or use document element
  const htmlNode = findChild(document, 'html');
  const bodyNode = htmlNode ? findChild(htmlNode, 'body') : null;
  const headNode = htmlNode ? findChild(htmlNode, 'head') : null;

  if (!bodyNode) {
    warnings.push('No <body> found — wrapping content in <body>');
  }

  // Step 3: Strip scripts
  let scriptCount = 0;
  if (bodyNode) {
    scriptCount = stripScripts(bodyNode);
  }
  if (scriptCount > 0) {
    warnings.push(`Stripped ${scriptCount} <script> tags (JavaScript frozen in Phase 1)`);
  }

  // Step 4: Inject data-vast-id
  let counter = 0;
  if (bodyNode) {
    counter = injectIds(bodyNode, 0);
  }

  // Step 5: Serialize
  const cleanHTML = parse5.serialize(bodyNode || document);

  return {
    html: cleanHTML,
    rootElement: bodyNode ? 'body' : 'html',
    nodeCount: counter,
    warnings,
    sourceHash,
  };
}

/**
 * Parse a full HTML document and return both head and body content.
 */
export function parseFullDocument(rawHTML: string): {
  headStyles: string;
  bodyHTML: string;
  title: string;
  nodeCount: number;
  sourceHash: string;
  warnings: string[];
} {
  const warnings: string[] = [];
  const sourceHash = hashString(rawHTML);

  const document = parse5.parse(rawHTML, {
    sourceCodeLocationInfo: true,
  });

  const htmlNode = findChild(document, 'html');
  const headNode = htmlNode ? findChild(htmlNode, 'head') : null;
  const bodyNode = htmlNode ? findChild(htmlNode, 'body') : null;

  let title = '';
  if (headNode) {
    const titleNode = findChild(headNode, 'title');
    if (titleNode) {
      title = getTextContent(titleNode);
    }
  }

  // Extract styles from head
  let headStyles = '';
  if (headNode) {
    for (const child of headNode.childNodes || []) {
      if (isElement(child) && (child.tagName === 'style' || child.tagName === 'link')) {
        headStyles += parse5.serialize(child);
      }
    }
  }

  // Strip scripts
  if (bodyNode) stripScripts(bodyNode);

  // Inject IDs
  let counter = 0;
  const rootElement = bodyNode || document;
  if (isElement(rootElement as ChildNode)) {
    counter = injectIds(rootElement as Element, 0);
  }

  const bodyHTML = parse5.serialize(bodyNode || document);

  return {
    headStyles,
    bodyHTML,
    title,
    nodeCount: counter,
    sourceHash,
    warnings,
  };
}

// ── Helpers ──────────────────────────────────────────────────

function isElement(node: ChildNode): node is Element {
  return 'tagName' in node;
}

function isTextNode(node: ChildNode): node is TextNode {
  return node.nodeName === '#text';
}

function findChild(parent: Element | Document, tagName: string): Element | null {
  const children = 'childNodes' in parent ? parent.childNodes : [];
  for (const child of children || []) {
    if (isElement(child) && child.tagName === tagName) {
      return child;
    }
  }
  return null;
}

function getTextContent(el: Element): string {
  let text = '';
  for (const child of el.childNodes || []) {
    if (isTextNode(child)) {
      text += child.value || '';
    } else if (isElement(child)) {
      text += getTextContent(child);
    }
  }
  return text;
}

/**
 * Recursively strip all <script> tags. Returns count of removed scripts.
 */
function stripScripts(parent: Element): number {
  let count = 0;
  const filtered: ChildNode[] = [];

  for (const child of parent.childNodes || []) {
    if (isElement(child) && child.tagName === 'script') {
      count++;
      continue;
    }
    if (isElement(child)) {
      count += stripScripts(child);
    }
    filtered.push(child);
  }

  parent.childNodes = filtered;
  return count;
}

/**
 * Recursively inject data-vast-id into every element.
 * Returns the ID counter value after all injections.
 */
function injectIds(el: Element, startCounter: number): number {
  let counter = startCounter;

  el.attrs = el.attrs || [];
  // Check if already has data-vast-id
  const hasExisting = el.attrs.some((a) => a.name === 'data-vast-id');
  if (!hasExisting) {
    el.attrs.push({ name: 'data-vast-id', value: `v${counter}` });
    counter++;
  }

  for (const child of el.childNodes || []) {
    if (isElement(child)) {
      counter = injectIds(child, counter);
    }
  }

  return counter;
}

function hashString(str: string): string {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash;
  }
  return Math.abs(hash).toString(36);
}
