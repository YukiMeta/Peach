/**
 * Server-side Document builder for AI generation.
 *
 * Converts an LLM block plan (or a deterministic fallback) into a typed
 * Document whose blocks merge LLM content with the block registry defaults.
 * Runs only on the server; the client receives the finished Document as JSON.
 */

import { getBlockSchema } from '../blocks/registry';
import type { Block, BlockData, BlockType, Document, ID, PageConfig, Theme } from '../types';
import type { GenerationPrompt } from '../editor/generator';

const VALID_BLOCK_TYPES: ReadonlySet<string> = new Set<BlockType>([
  'hero',
  'features',
  'gallery',
  'text',
  'stats',
  'cta',
  'testimonial',
  'footer',
]);

export interface BlockPlan {
  type: string;
  data?: Record<string, unknown>;
}

export interface PagePlan {
  title?: string;
  description?: string;
  blocks?: BlockPlan[];
}

export function getThemeForStyle(style: GenerationPrompt['style']): Theme {
  const themes: Record<GenerationPrompt['style'], Theme> = {
    professional: {
      id: 'professional',
      name: 'Professional',
      colors: {
        primary: '#1e3a5f',
        secondary: '#64748b',
        background: '#ffffff',
        text: '#1e293b',
        accent: '#3b82f6',
      },
      fonts: { heading: 'Inter', body: 'Inter' },
      spacing: { section: '6rem', content: '1.5rem' },
    },
    creative: {
      id: 'creative',
      name: 'Creative',
      colors: {
        primary: '#8b5cf6',
        secondary: '#ec4899',
        background: '#faf5ff',
        text: '#1e1b4b',
        accent: '#f59e0b',
      },
      fonts: { heading: 'Poppins', body: 'Inter' },
      spacing: { section: '8rem', content: '2rem' },
    },
    minimal: {
      id: 'minimal',
      name: 'Minimal',
      colors: {
        primary: '#000000',
        secondary: '#6b7280',
        background: '#ffffff',
        text: '#111827',
        accent: '#000000',
      },
      fonts: { heading: 'system-ui', body: 'system-ui' },
      spacing: { section: '4rem', content: '1rem' },
    },
    bold: {
      id: 'bold',
      name: 'Bold',
      colors: {
        primary: '#dc2626',
        secondary: '#1f2937',
        background: '#111827',
        text: '#ffffff',
        accent: '#fbbf24',
      },
      fonts: { heading: 'Montserrat', body: 'Inter' },
      spacing: { section: '8rem', content: '2rem' },
    },
  };

  return themes[style];
}

export function buildDocumentFromPlan(
  prompt: GenerationPrompt,
  plan: PagePlan,
): Document {
  const rawBlocks = Array.isArray(plan.blocks) ? plan.blocks : [];
  const blocks: Block[] = [];

  for (let i = 0; i < rawBlocks.length; i++) {
    const raw = rawBlocks[i];
    if (!raw || typeof raw.type !== 'string') continue;
    const type = VALID_BLOCK_TYPES.has(raw.type) ? (raw.type as BlockType) : 'text';
    const data =
      raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)
        ? (raw.data as Record<string, unknown>)
        : {};
    blocks.push(createBlock(type, data, i));
  }

  if (blocks.length === 0) {
    return buildFallbackDocument(prompt);
  }

  const config: PageConfig = {
    id: generateId(),
    title:
      typeof plan.title === 'string' && plan.title.trim()
        ? plan.title.trim()
        : prompt.topic,
    description:
      typeof plan.description === 'string' && plan.description.trim()
        ? plan.description.trim()
        : `AI-generated ${prompt.purpose} page`,
    meta: {
      author: 'Peach AI',
      createdAt: new Date(),
      updatedAt: new Date(),
      version: 1,
      tags: [prompt.style, prompt.tone, prompt.purpose],
    },
    theme: getThemeForStyle(prompt.style),
    layout: 'flow',
    shareFormat: 'web',
  };

  return { id: generateId(), config, blocks, history: [] };
}

export function buildFallbackDocument(prompt: GenerationPrompt): Document {
  return buildDocumentFromPlan(prompt, {
    title: prompt.topic,
    blocks: fallbackBlockPlans(prompt),
  });
}

function createBlock(type: BlockType, data: Record<string, unknown>, order: number): Block {
  const schema = getBlockSchema(type);
  return {
    id: generateId(),
    type,
    order,
    config: {
      layout: schema.defaultConfig.layout ?? 'full',
      theme: schema.defaultConfig.theme ?? 'default',
      visible: true,
      spacing: schema.defaultConfig.spacing ?? 'normal',
      animation: schema.defaultConfig.animation ?? 'none',
    },
    data: { ...schema.defaultData, ...data } as BlockData,
  };
}

function fallbackBlockPlans(prompt: GenerationPrompt): BlockPlan[] {
  switch (prompt.purpose) {
    case 'landing':
      return [
        {
          type: 'hero',
          data: {
            title: prompt.topic,
            subtitle: `The best solution for ${prompt.topic.toLowerCase()}`,
            description: 'Discover why thousands trust our platform.',
          },
        },
        { type: 'stats', data: { title: 'Trusted by Industry Leaders' } },
        { type: 'features', data: { title: 'Everything you need' } },
        { type: 'cta', data: { title: 'Ready to get started?' } },
      ];
    case 'presentation':
      return [
        { type: 'hero', data: { title: prompt.topic, subtitle: 'Quarterly Review 2025' } },
        { type: 'stats', data: { title: 'Key Metrics' } },
        { type: 'gallery', data: { title: 'Highlights' } },
        { type: 'text', data: { title: 'Looking Ahead' } },
      ];
    case 'portfolio':
      return [
        { type: 'hero', data: { title: prompt.topic, subtitle: 'Creative Portfolio' } },
        { type: 'gallery', data: { title: 'Selected Works' } },
        { type: 'text', data: { title: 'About' } },
      ];
    case 'report':
      return [
        { type: 'hero', data: { title: prompt.topic, subtitle: 'Executive Summary' } },
        { type: 'stats', data: { title: 'Performance Overview' } },
        { type: 'features', data: { title: 'Key Findings' } },
        { type: 'text', data: { title: 'Recommendations' } },
      ];
    default:
      return [
        { type: 'hero', data: { title: prompt.topic } },
        { type: 'text', data: { title: 'About' } },
      ];
  }
}

export function buildSuggestions(prompt: GenerationPrompt, blocks: Block[]): string[] {
  const suggestions: string[] = [];

  if (blocks.length < 3) {
    suggestions.push('Add a gallery section to showcase visuals');
  }
  if (!blocks.some((b) => b.type === 'stats')) {
    suggestions.push('Include statistics to build credibility');
  }
  if (prompt.purpose === 'landing' && !blocks.some((b) => b.type === 'cta')) {
    suggestions.push('Add a clear call-to-action');
  }

  suggestions.push('Click any text to edit it directly');
  suggestions.push('Try different themes in the style panel');

  return suggestions;
}

function generateId(): ID {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}
