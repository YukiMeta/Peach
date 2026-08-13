/**
 * Server-only LLM provider clients (native fetch — no SDK).
 *
 * SECURITY: this module reads API keys from process.env and MUST only be
 * imported by server code (route handlers). Never import it from a
 * 'use client' module or reference these keys anywhere on the client.
 */

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

type WireMessage = { role: string; content: unknown };

interface OpenAICompatResponse {
  choices?: Array<{ message?: { content?: string } }>;
}

interface AnthropicResponse {
  content?: Array<{ type: string; text?: string }>;
}

const DEFAULT_MAX_TOKENS = 4096;

function getKey(name: string): string | undefined {
  const key = process.env[name];
  return key && key.trim().length > 0 ? key.trim() : undefined;
}

async function chatOpenAICompatible(opts: {
  url: string;
  apiKey: string;
  model: string;
  messages: WireMessage[];
  maxTokens?: number;
  temperature?: number;
}): Promise<string> {
  const res = await fetch(opts.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${opts.apiKey}`,
    },
    body: JSON.stringify({
      model: opts.model,
      messages: opts.messages,
      max_tokens: opts.maxTokens ?? DEFAULT_MAX_TOKENS,
      ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`LLM request failed (${res.status}): ${body.slice(0, 500)}`);
  }

  const data = (await res.json()) as OpenAICompatResponse;
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error('LLM returned empty content');
  return content;
}

/**
 * DeepSeek — general text understanding / intent resolution / patch planning.
 * OpenAI-compatible chat completions API.
 */
export async function chatDeepSeek(opts: {
  messages: ChatMessage[];
  model?: string;
  maxTokens?: number;
  temperature?: number;
}): Promise<string> {
  const apiKey = getKey('DEEPSEEK_API_KEY');
  if (!apiKey) throw new Error('DEEPSEEK_API_KEY is not configured');
  return chatOpenAICompatible({
    url: 'https://api.deepseek.com/chat/completions',
    apiKey,
    model: opts.model ?? 'deepseek-chat',
    messages: opts.messages,
    maxTokens: opts.maxTokens,
    temperature: opts.temperature,
  });
}

/**
 * Qwen — layout / visual understanding (Qwen3-VL).
 * DashScope OpenAI-compatible endpoint. Supports an optional image for vision.
 */
export async function chatQwen(opts: {
  messages: ChatMessage[];
  model?: string;
  maxTokens?: number;
  temperature?: number;
  imageBase64?: string; // raw base64 (no data: prefix)
  imageMimeType?: string;
}): Promise<string> {
  const apiKey = getKey('QWEN_API_KEY');
  if (!apiKey) throw new Error('QWEN_API_KEY is not configured');

  const messages: WireMessage[] = opts.imageBase64
    ? buildVisionMessages(opts.messages, opts.imageBase64, opts.imageMimeType ?? 'image/png')
    : opts.messages;

  return chatOpenAICompatible({
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    apiKey,
    model: opts.model ?? 'qwen3-vl-plus',
    messages,
    maxTokens: opts.maxTokens,
    temperature: opts.temperature,
  });
}

function buildVisionMessages(
  messages: ChatMessage[],
  imageBase64: string,
  mimeType: string,
): WireMessage[] {
  const out: WireMessage[] = [];
  let imageAttached = false;
  for (const m of messages) {
    if (m.role === 'user' && !imageAttached) {
      out.push({
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: `data:${mimeType};base64,${imageBase64}` } },
          { type: 'text', text: m.content },
        ],
      });
      imageAttached = true;
    } else {
      out.push({ role: m.role, content: m.content });
    }
  }
  return out;
}

/**
 * Anthropic — structured patch / block-plan output.
 * Native Messages API (x-api-key + anthropic-version headers).
 */
export async function chatAnthropic(opts: {
  system?: string;
  messages: ChatMessage[];
  model?: string;
  maxTokens?: number;
}): Promise<string> {
  const apiKey = getKey('ANTHROPIC_API_KEY');
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not configured');

  const model =
    opts.model ?? process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-5';

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: opts.maxTokens ?? DEFAULT_MAX_TOKENS,
      ...(opts.system ? { system: opts.system } : {}),
      messages: opts.messages
        .filter((m) => m.role !== 'system')
        .map((m) => ({ role: m.role, content: m.content })),
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Anthropic request failed (${res.status}): ${body.slice(0, 500)}`);
  }

  const data = (await res.json()) as AnthropicResponse;
  const text = (data.content ?? [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text ?? '')
    .join('');
  if (!text) throw new Error('Anthropic returned empty content');
  return text;
}

/**
 * Extract a JSON object/array from an LLM response, tolerating markdown
 * code fences and surrounding prose.
 */
export function extractJSON<T>(text: string): T | null {
  let s = text.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence && fence[1]) s = fence[1].trim();

  const start = s.search(/[\[{]/);
  if (start === -1) return null;

  const openChar = s[start];
  const closeChar = openChar === '{' ? '}' : ']';
  const end = s.lastIndexOf(closeChar);
  if (end === -1 || end < start) return null;

  try {
    return JSON.parse(s.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}
