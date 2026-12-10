/**
 * OpenRouter vision client. Supports image input for chart analysis.
 * Vision AI is advisory: it's called AFTER all deterministic checks pass,
 * and can only REJECT a signal (skip it), never create one.
 *
 * Env:
 *   OPENROUTER_API_KEY      — required
 *   OPENROUTER_VISION_MODEL — default: "anthropic/claude-sonnet-5.5"
 */

const DEFAULT_MODEL = "anthropic/claude-sonnet-5.5";
/** Room for a model that reasons before it answers (its reasoning counts as output); the prompt keeps the answer itself short. */
const MAX_TOKENS = 3000;

export interface OpenRouterVisionCall {
  prompt: string;
  /** base64-encoded PNG/JPEG, no data: prefix */
  imageBase64?: string;
  mimeType?: string;
  model?: string;
  maxTokens?: number;
}

/** Returns the model's text, or throws. */
export async function openrouterAnalyze({ prompt, imageBase64, mimeType = "image/png", model, maxTokens = MAX_TOKENS }: OpenRouterVisionCall): Promise<string> {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set");

  const parts: unknown[] = [{ type: "text", text: prompt }];
  if (imageBase64) {
    parts.push({ type: "image_url", image_url: { url: `data:${mimeType};base64,${imageBase64}` } });
  }

  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "HTTP-Referer": process.env.VERCEL_URL || "https://dts-trading-system-v2.vercel.app",
      "X-Title": "DTS Trading System",
    },
    body: JSON.stringify({
      model: model ?? process.env.OPENROUTER_VISION_MODEL ?? DEFAULT_MODEL,
      max_tokens: maxTokens,
      messages: [{ role: "user", content: parts }],
    }),
  });
  if (!res.ok) {
    throw new Error(`OpenRouter ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  const json = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const text = json.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error("OpenRouter returned no text");
  return text;
}

// ───────────── a picture and a question, for the setup review and the AI suggestion (since 8 December 2026) ─────────────

type Env = Record<string, string | undefined>;

/** The model the setup review and the AI suggestion ask: OPENROUTER_REVIEW_MODEL, else this (the same as REVIEW_MODEL_DEFAULT in lib/ai/review.ts). */
export const IMAGE_MODEL_DEFAULT = "anthropic/claude-sonnet-5.5";
export const reviewModel = (env: Env = process.env): string => env.OPENROUTER_REVIEW_MODEL || IMAGE_MODEL_DEFAULT;

export interface ImageQuestion {
  /** what is asked, with the numbers that go with the picture */
  text: string;
  /** the standing instructions (the system prompt) */
  system?: string;
  /** the picture as PNG bytes (lib/chart-image), or already as base64; none = the question goes alone */
  png?: Uint8Array | null;
  /** several pictures (PNG bytes), sent in this order before the text — e.g. the 15-minute and the 1-hour chart; empty ones are left out */
  pngs?: (Uint8Array | null | undefined)[];
  imageBase64?: string | null;
  mimeType?: string;
  /** default: reviewModel(env) */
  model?: string;
  maxTokens?: number;
  /** the answer is given up after this long (default 35 s: the scan's function has 60 s in all) */
  timeoutMs?: number;
  /** an outside stop, on top of the time limit */
  signal?: AbortSignal;
  /** the name OpenRouter shows the call under */
  title?: string;
  /** OpenRouter plugins, passed as given (e.g. the web search plugin with its engine pinned) */
  plugins?: unknown[];
  /** OpenRouter's reasoning setting, passed as given (e.g. { effort: "low" }) */
  reasoning?: Record<string, unknown>;
  env?: Env;
}

export interface ImageAnswer {
  /** the model's text; may be empty — the caller reads it and decides */
  text: string;
  finishReason: string | null;
  /** what the call cost, when OpenRouter says */
  costUsd?: number;
  model: string;
  /** whether a picture went with the question */
  withImage: boolean;
  /** how many pictures went with it */
  images?: number;
}

/**
 * Asks the model once, with the picture first and the text after it (a
 * picture before the question is read best), and the system prompt when
 * given. Throws a short error that never carries the key: no key, no answer
 * in time ("no answer within N seconds"), or OpenRouter's refusal
 * ("OpenRouter <status>: …").
 */
export async function askWithImage(q: ImageQuestion): Promise<ImageAnswer> {
  const env = q.env ?? process.env;
  const apiKey = env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set");
  const timeoutMs = q.timeoutMs ?? 35_000;
  const model = q.model ?? reviewModel(env);
  const b64 = q.imageBase64 ?? (q.png && q.png.byteLength > 0 ? Buffer.from(q.png).toString("base64") : null);
  const more = (q.pngs ?? []).filter((p): p is Uint8Array => !!p && p.byteLength > 0).map((p) => Buffer.from(p).toString("base64"));
  const images = [...(b64 ? [b64] : []), ...more];
  const content: unknown[] = [];
  for (const img of images) content.push({ type: "image_url", image_url: { url: `data:${q.mimeType ?? "image/png"};base64,${img}` } });
  content.push({ type: "text", text: q.text });
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = q.signal ? AbortSignal.any([q.signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://dts-trading-system-v2.vercel.app",
        "X-Title": q.title ?? "DTS chart reading",
      },
      body: JSON.stringify({
        model,
        max_tokens: q.maxTokens ?? 6000,
        usage: { include: true },
        ...(q.plugins ? { plugins: q.plugins } : {}),
        ...(q.reasoning ? { reasoning: q.reasoning } : {}),
        messages: [...(q.system ? [{ role: "system", content: q.system }] : []), { role: "user", content }],
      }),
      signal,
    });
  } catch (e) {
    if (timeout.aborted) throw new Error(`no answer within ${Math.round(timeoutMs / 1000)} seconds`);
    const msg = (e as Error).message ?? String(e);
    throw new Error(msg.split(apiKey).join("<key>").slice(0, 160));
  }
  if (!res.ok) throw new Error(`OpenRouter ${res.status}: ${(await res.text()).split(apiKey).join("<key>").slice(0, 160)}`);
  let json: { choices?: { finish_reason?: string; message?: { content?: string | null } }[]; usage?: { cost?: number } };
  try {
    json = (await res.json()) as typeof json;
  } catch (e) {
    if (timeout.aborted) throw new Error(`no answer within ${Math.round(timeoutMs / 1000)} seconds`);
    throw new Error(`OpenRouter answered with no JSON: ${(e as Error).message.slice(0, 120)}`);
  }
  return {
    text: (json.choices?.[0]?.message?.content ?? "").trim(),
    finishReason: json.choices?.[0]?.finish_reason ?? null,
    costUsd: typeof json.usage?.cost === "number" ? json.usage.cost : undefined,
    model,
    withImage: images.length > 0,
    images: images.length,
  };
}
