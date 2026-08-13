import { chatAnthropic, chatDeepSeek, extractJSON } from '@/lib/server/llm';
import {
  buildDocumentFromPlan,
  buildFallbackDocument,
  buildSuggestions,
  type PagePlan,
} from '@/lib/server/page-builder';
import type { GenerationPrompt } from '@/lib/editor/generator';

const STYLES: readonly string[] = ['professional', 'creative', 'minimal', 'bold'];
const TONES: readonly string[] = ['formal', 'casual', 'enthusiastic'];
const PURPOSES: readonly string[] = ['landing', 'presentation', 'portfolio', 'report'];

const SYSTEM_PROMPT = `You are the page generator for Peach, a visual HTML editor. You output ONLY a single JSON object — no markdown fences, no commentary.

The JSON schema is:
{
  "title": "string (page title)",
  "description": "string (short page description)",
  "blocks": [
    { "type": "hero|features|gallery|text|stats|cta|testimonial|footer", "data": { ... } }
  ]
}

Available block types and their data fields:
- hero: { title, subtitle?, description? }
- features: { title?, description?, items: [{ title, description? }] }
- gallery: { title?, images: [{ src, alt, caption? }] }
- stats: { title?, stats: [{ label, value, suffix? }] }
- text: { title?, description? }
- cta: { title?, subtitle?, cta?: { text, href, variant } }
- testimonial: { title?, description? }
- footer: { title?, description? }

Rules:
- Return 3 to 6 blocks in a sensible order for the requested purpose.
- Use ONLY the block types listed above.
- Fill realistic, concise content tailored to the user's topic.
- JSON only.`;

function buildUserPrompt(prompt: GenerationPrompt): string {
  return [
    `Topic: ${prompt.topic}`,
    `Purpose: ${prompt.purpose}`,
    `Style: ${prompt.style}`,
    `Tone: ${prompt.tone}`,
    '',
    'Generate the page plan JSON now.',
  ].join('\n');
}

async function tryGenerate(prompt: GenerationPrompt): Promise<PagePlan | null> {
  const user = buildUserPrompt(prompt);

  // 1) Anthropic — primary for structured block-plan output
  if (process.env.ANTHROPIC_API_KEY) {
    try {
      const text = await chatAnthropic({
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: user }],
        maxTokens: 8000,
      });
      const plan = extractJSON<PagePlan>(text);
      if (plan && Array.isArray(plan.blocks) && plan.blocks.length > 0) {
        return plan;
      }
    } catch (err) {
      console.error('[generate] anthropic failed:', err);
    }
  }

  // 2) DeepSeek — fallback provider
  if (process.env.DEEPSEEK_API_KEY) {
    try {
      const text = await chatDeepSeek({
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: user },
        ],
        maxTokens: 8000,
      });
      const plan = extractJSON<PagePlan>(text);
      if (plan && Array.isArray(plan.blocks) && plan.blocks.length > 0) {
        return plan;
      }
    } catch (err) {
      console.error('[generate] deepseek failed:', err);
    }
  }

  return null;
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const raw = (body ?? {}) as Record<string, unknown>;
  const topic = typeof raw.topic === 'string' ? raw.topic.trim() : '';
  if (!topic) {
    return Response.json({ error: 'topic is required' }, { status: 400 });
  }

  const prompt: GenerationPrompt = {
    topic,
    style:
      typeof raw.style === 'string' && STYLES.includes(raw.style)
        ? (raw.style as GenerationPrompt['style'])
        : 'professional',
    tone:
      typeof raw.tone === 'string' && TONES.includes(raw.tone)
        ? (raw.tone as GenerationPrompt['tone'])
        : 'formal',
    purpose:
      typeof raw.purpose === 'string' && PURPOSES.includes(raw.purpose)
        ? (raw.purpose as GenerationPrompt['purpose'])
        : 'landing',
  };

  let plan: PagePlan | null = null;
  try {
    plan = await tryGenerate(prompt);
  } catch (err) {
    console.error('[generate] provider error:', err);
  }

  // Deterministic fallback keeps the UI functional with no keys configured.
  const document = plan ? buildDocumentFromPlan(prompt, plan) : buildFallbackDocument(prompt);
  const suggestions = buildSuggestions(prompt, document.blocks);

  return Response.json({ document, suggestions });
}
