/**
 * Peach 🍑 - DOM-first AI HTML Editor
 * Philosophy: "Import First, Edit Second, Generate Third"
 *
 * Key Principles:
 * 1. DOM-first, Vision-fallback
 * 2. Visual AST is the editing semantic layer, not a second HTML
 * 3. Browser is the only layout solver
 * 4. Model outputs Typed Patch only, never rewrites the full page
 * 5. Every Patch is validated for structure, layout, and pixel
 */

export * from './types';
export * from './blocks/registry';
export * from './editor/state';

// New DOM-first architecture (M1)
// Note: LayoutMode is re-exported from both ./types and ./vast — use vast version
export * from './vast';
export * from './snapshot';
export * from './patch';
export * from './validator';
export * from './importer';

// Version
export const VERSION = '0.2.0';
export const CODENAME = 'Peach';
