/**
 * AI Page Generator — client.
 *
 * Sends the generation prompt to the server route (`/api/ai/generate`), which
 * calls the LLM providers. This module runs in the browser and MUST NOT read
 * or reference any API keys (all keys live server-side via process.env).
 */

import type { Document } from '../types';
import type { PatchTransaction } from '../vast/patch';

export interface GenerationPrompt {
  topic: string;
  style: 'professional' | 'creative' | 'minimal' | 'bold';
  tone: 'formal' | 'casual' | 'enthusiastic';
  purpose: 'landing' | 'presentation' | 'portfolio' | 'report';
}

export interface GeneratedPage {
  document: Document;
  suggestions: string[];
}

export interface PatchRequest {
  instruction: string;
  nodes?: Array<{ id: string; tag?: string; text?: string; kind?: string }>;
  imageBase64?: string;
  imageMimeType?: string;
}

async function postJSON<T>(url: string, body: unknown, label: string): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    let message = `${label} failed (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data && typeof data.error === 'string') message = data.error;
    } catch {
      /* ignore non-JSON error body */
    }
    throw new Error(message);
  }

  return (await res.json()) as T;
}

export async function generatePage(prompt: GenerationPrompt): Promise<GeneratedPage> {
  return postJSON<GeneratedPage>('/api/ai/generate', prompt, 'Generation');
}

export async function planPatch(request: PatchRequest): Promise<PatchTransaction> {
  const data = await postJSON<{ transaction: PatchTransaction }>(
    '/api/ai/patch',
    request,
    'Patch planning',
  );
  return data.transaction;
}
