import { chatAnthropic, chatDeepSeek, chatQwen, extractJSON } from '@/lib/server/llm';
import type { PatchTransaction, VisualPatch } from '@/lib/vast/patch';

const PATCH_OPS: readonly string[] = [
  'set-text',
  'replace-asset',
  'insert-node',
  'delete-node',
  'reparent-node',
  'reorder-node',
  'set-grid-placement',
  'set-style-property',
  'set-transform',
  'resize-node',
  'set-token',
  'set-layout-policy',
];

const VALIDATION_PROFILES: readonly string[] = ['content', 'layout', 'appearance', 'theme'];

interface PatchRequest {
  instruction: string;
  nodes?: Array<{ id: string; tag?: string; text?: string; kind?: string }>;
  imageBase64?: string;
  imageMimeType?: string;
}

const INTENT_SYSTEM_PROMPT = `You are the Intent Resolver for Peach, a visual HTML editor.
Given a natural-language instruction, classify the user's intent.
Output ONLY a JSON object — no markdown, no commentary:
{ "intent": "short summary of what the user wants", "action": "set-text|delete|insert|reorder|restyle|resize|move|unknown", "targetNodes": ["node ids if referenced, else empty"], "targetSelector": "optional CSS selector" }`;

const PATCH_SYSTEM_PROMPT = `You are the Typed Patch Planner for Peach, a visual HTML editor.
You output a PatchTransaction as a single JSON object — no markdown, no commentary.

Schema:
{
  "id": "string (unique tx id)",
  "operations": [ Operation ],
  "preconditions": [ Invariant ],
  "allowedImpactNodes": ["node ids"],
  "protectedNodes": ["node ids"],
  "inverseOperations": [ Operation ],
  "validationProfile": "content|layout|appearance|theme",
  "description": "string",
  "source": "ai"
}

Operation types (exactly one of these per object):
- set-text: { "type": "set-text", "nodeId", "value" }
- replace-asset: { "type": "replace-asset", "nodeId", "src", "preserveLayout": true }
- insert-node: { "type": "insert-node", "parentId", "index", "kind", "content": {} }
- delete-node: { "type": "delete-node", "nodeId", "compactPolicy": "compact" }
- reparent-node: { "type": "reparent-node", "nodeId", "newParentId", "newIndex" }
- reorder-node: { "type": "reorder-node", "nodeId", "newIndex" }
- set-grid-placement: { "type": "set-grid-placement", "nodeId", "row", "column", "rowSpan", "columnSpan" }
- set-style-property: { "type": "set-style-property", "nodeId", "property", "value", "source": "inline" }
- set-transform: { "type": "set-transform", "nodeId", "transform" }
- resize-node: { "type": "resize-node", "nodeId", "mode": "reflow", "width"?, "height"? }
- set-token: { "type": "set-token", "nodeId", "tokenName", "tokenValue" }
- set-layout-policy: { "type": "set-layout-policy", "nodeId", "policy": "grow|shrink-font|truncate|clip" }

Invariant: { "type": "selector-exists|geometry-unchanged|style-equals|count-unchanged", "target", "expected" }

Rules:
- Never output raw HTML or CSS — only the PatchTransaction JSON.
- Only reference nodeIds that exist in the provided node list.
- Keep operations minimal and correct; provide a sensible inverseOperations array.`;

function isValidTransaction(tx: unknown): tx is PatchTransaction {
  if (!tx || typeof tx !== 'object') return false;
  const t = tx as Record<string, unknown>;

  if (typeof t.id !== 'string') return false;
  if (!Array.isArray(t.operations) || t.operations.length === 0) return false;
  if (t.source !== 'ai' && t.source !== 'user' && t.source !== 'system') return false;
  if (typeof t.validationProfile !== 'string' || !VALIDATION_PROFILES.includes(t.validationProfile)) {
    return false;
  }

  for (const op of t.operations as Array<Record<string, unknown>>) {
    if (!op || typeof op !== 'object' || typeof op.type !== 'string') return false;
    if (!PATCH_OPS.includes(op.type)) return false;
    if (op.type !== 'insert-node' && typeof op.nodeId !== 'string') return false;
  }

  return true;
}

function buildIntentUserPrompt(
  instruction: string,
  nodes: PatchRequest['nodes'],
  visionContext: string,
): string {
  const parts = [`Instruction: ${instruction}`];
  if (nodes && nodes.length > 0) {
    parts.push(
      'Available nodes:',
      JSON.stringify(
        nodes.map((n) => ({ id: n.id, tag: n.tag, kind: n.kind, text: n.text?.slice(0, 120) })),
        null,
        2,
      ),
    );
  }
  if (visionContext) parts.push(`Visual context: ${visionContext}`);
  return parts.join('\n');
}

function buildPatchUserPrompt(
  instruction: string,
  nodes: PatchRequest['nodes'],
  visionContext: string,
  intent: string,
): string {
  const parts = [`Instruction: ${instruction}`];
  if (nodes && nodes.length > 0) {
    parts.push('Available nodes:', JSON.stringify(nodes, null, 2));
  }
  if (intent) parts.push(`Resolved intent: ${intent}`);
  if (visionContext) parts.push(`Visual context: ${visionContext}`);
  parts.push('', 'Output the PatchTransaction JSON now.');
  return parts.join('\n');
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const raw = (body ?? {}) as Record<string, unknown>;
  const instruction = typeof raw.instruction === 'string' ? raw.instruction.trim() : '';
  if (!instruction) {
    return Response.json({ error: 'instruction is required' }, { status: 400 });
  }

  const req: PatchRequest = {
    instruction,
    nodes: Array.isArray(raw.nodes) ? (raw.nodes as PatchRequest['nodes']) : undefined,
    imageBase64: typeof raw.imageBase64 === 'string' ? raw.imageBase64 : undefined,
    imageMimeType: typeof raw.imageMimeType === 'string' ? raw.imageMimeType : 'image/png',
  };

  const hasPlanner = !!(process.env.ANTHROPIC_API_KEY || process.env.DEEPSEEK_API_KEY);
  if (!hasPlanner) {
    return Response.json(
      { error: 'No LLM API keys configured (set ANTHROPIC_API_KEY or DEEPSEEK_API_KEY)' },
      { status: 503 },
    );
  }

  try {
    // 1) Qwen vision (optional) — layout/visual context when an image is supplied
    let visionContext = '';
    if (req.imageBase64 && process.env.QWEN_API_KEY) {
      try {
        visionContext = await chatQwen({
          messages: [
            {
              role: 'user',
              content:
                'Describe the current layout, alignment, spacing, overflow and any visual issues in this page. Be concise.',
            },
          ],
          imageBase64: req.imageBase64,
          imageMimeType: req.imageMimeType,
          model: 'qwen3-vl-plus',
          maxTokens: 1024,
        });
      } catch (err) {
        console.error('[patch] qwen vision failed:', err);
      }
    }

    // 2) DeepSeek — intent resolution
    let intent = '';
    if (process.env.DEEPSEEK_API_KEY) {
      try {
        intent = await chatDeepSeek({
          messages: [
            { role: 'system', content: INTENT_SYSTEM_PROMPT },
            { role: 'user', content: buildIntentUserPrompt(instruction, req.nodes, visionContext) },
          ],
          maxTokens: 512,
        });
      } catch (err) {
        console.error('[patch] deepseek intent failed:', err);
      }
    }

    // 3) Anthropic — structured PatchTransaction output (primary)
    let transaction: PatchTransaction | null = null;
    if (process.env.ANTHROPIC_API_KEY) {
      try {
        const text = await chatAnthropic({
          system: PATCH_SYSTEM_PROMPT,
          messages: [
            { role: 'user', content: buildPatchUserPrompt(instruction, req.nodes, visionContext, intent) },
          ],
          maxTokens: 4096,
        });
        const parsed = extractJSON<PatchTransaction>(text);
        if (isValidTransaction(parsed)) transaction = parsed;
      } catch (err) {
        console.error('[patch] anthropic failed:', err);
      }
    }

    // 4) DeepSeek — structured output fallback
    if (!transaction && process.env.DEEPSEEK_API_KEY) {
      try {
        const text = await chatDeepSeek({
          messages: [
            { role: 'system', content: PATCH_SYSTEM_PROMPT },
            { role: 'user', content: buildPatchUserPrompt(instruction, req.nodes, visionContext, intent) },
          ],
          maxTokens: 4096,
        });
        const parsed = extractJSON<PatchTransaction>(text);
        if (isValidTransaction(parsed)) transaction = parsed;
      } catch (err) {
        console.error('[patch] deepseek patch failed:', err);
      }
    }

    if (!transaction) {
      return Response.json(
        { error: 'Failed to produce a valid PatchTransaction' },
        { status: 502 },
      );
    }

    return Response.json({ transaction });
  } catch (err) {
    console.error('[patch] unexpected error:', err);
    return Response.json({ error: 'Internal error while planning patch' }, { status: 500 });
  }
}
