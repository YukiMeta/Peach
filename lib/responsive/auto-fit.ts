/**
 * Peach Auto-Fit — DOM application of the responsive analysis.
 *
 * Browser-side companion to lib/responsive/adaptive.ts: adds the generated
 * classes to their elements and injects (or replaces) the adaptive <style>
 * block. The block is part of the document, so it travels with the page on
 * export — the editor only marks it for replacement on re-runs.
 */

import { ADAPTIVE_STYLE_ID } from './adaptive';
import type { AdaptiveFix } from './adaptive';

export interface AutoFitResult {
  fixes: AdaptiveFix[];
  /** Number of generated classes added (rules using #id / existing classes count 0 here). */
  classApplied: number;
}

export function applyAdaptiveCSS(
  doc: Document,
  fixes: AdaptiveFix[],
  css: string,
): AutoFitResult {
  let classApplied = 0;

  for (const fix of fixes) {
    if (!fix.generatedClass) continue;
    const el = doc.querySelector(`[data-vast-id="${fix.nodeId}"]`);
    if (el && !el.classList.contains(fix.generatedClass)) {
      el.classList.add(fix.generatedClass);
      classApplied++;
    }
  }

  let styleEl = doc.getElementById(ADAPTIVE_STYLE_ID);
  if (!styleEl) {
    styleEl = doc.createElement('style');
    styleEl.id = ADAPTIVE_STYLE_ID;
    styleEl.setAttribute('data-peach-adaptive', 'true');
    doc.head.appendChild(styleEl);
  }
  styleEl.textContent = css;

  return { fixes, classApplied };
}

/** Remove the adaptive style block and generated classes (re-adapt from scratch). */
export function clearAdaptiveCSS(doc: Document): void {
  doc.getElementById(ADAPTIVE_STYLE_ID)?.remove();
  doc
    .querySelectorAll('[class*="peach-a"]')
    .forEach((el) => {
      const classes = (el.getAttribute('class') || '')
        .split(/\s+/)
        .filter((c) => !/^peach-a\d+$/.test(c))
        .join(' ');
      if (classes) el.setAttribute('class', classes);
      else el.removeAttribute('class');
    });
}
