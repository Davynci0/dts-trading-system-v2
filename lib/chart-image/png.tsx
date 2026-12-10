/**
 * The chart picture as a PNG (see lib/chart-image/scene.ts for what is drawn).
 *
 * Rendered with Next's own image generation (next/og ImageResponse: Satori and
 * Resvg). It brings its own font (Geist, shipped inside the next package) and
 * turns every letter into outlines before the picture is made, so the text is
 * readable on Vercel's servers, which have no fonts installed. Only plain
 * characters are used: a character the font lacks would make it fetch another
 * font from the internet while drawing.
 */
import { ImageResponse } from "next/og";
import { fetchCandles } from "@/lib/oanda";
import { SCAN_HISTORY } from "@/lib/analysis/execution";
import type { TrendState } from "@/lib/analysis/trend";
import { buildChartScene, type ChartCandles, type ChartInput, type ChartLevels } from "./scene";
import type { PictureScene } from "./aiScene";

export interface ChartPngOptions {
  /** gold, or (the "ta" pictures, AI-led design §2.6) Bitcoin */
  instrument?: "XAU_USD" | "BTC_USD";
  /** the closed candles to draw; fetched as the scanner fetches them when not given (gold only: a "ta" picture is always given its candles) */
  candles?: ChartCandles;
  /** the read of the last closed candle; worked out from the candles when not given */
  read?: TrendState | null;
  /** the rules' setup, drawn as entry, stop and target over a green/red box */
  setup?: ChartLevels | null;
  /** AI suggestions, drawn as dashed purple lines marked "AI" */
  suggestions?: ChartLevels[];
  /** candles shown (default 120) */
  bars?: number;
  /** the 1-hour chart, with a trendline or Fibonacci drawing (the review of those strategies' setups) */
  view?: ChartInput["view"];
  drawings?: ChartInput["drawings"];
  /** "ta": the technical-analysis picture (no rules); with `ta`, `digits`, `dayLevels`, `aiDrawing`, `situation` — see ChartInput */
  mode?: ChartInput["mode"];
  ta?: ChartInput["ta"];
  digits?: number;
  dayLevels?: ChartInput["dayLevels"];
  aiDrawing?: ChartInput["aiDrawing"];
  situation?: ChartInput["situation"];
}

/** The closed 15-minute, 1-hour and daily candles the scanner reads (the same calls and counts as fetchScanCandles in lib/engine/scanner.ts, which this file cannot import without a loop through the AI review). */
export async function loadChartCandles(instrument = "XAU_USD"): Promise<ChartCandles> {
  const [m15, h1, daily] = await Promise.all([
    fetchCandles({ instrument, granularity: "M15", count: SCAN_HISTORY.m15 }),
    fetchCandles({ instrument, granularity: "H1", count: SCAN_HISTORY.h1 }),
    fetchCandles({ instrument, granularity: "D", count: SCAN_HISTORY.daily }),
  ]);
  return { m15, h1, daily };
}

/** The scene as the element tree the renderer draws: the lines and candles as one picture, the text on top of it. */
function sceneElement(scene: PictureScene) {
  const src = `data:image/svg+xml;base64,${Buffer.from(scene.svg).toString("base64")}`;
  return (
    <div style={{ width: scene.width, height: scene.height, display: "flex", position: "relative", backgroundColor: scene.background }}>
      {/* eslint-disable-next-line @next/next/no-img-element -- drawn by Satori into a PNG, not a web page */}
      <img src={src} width={scene.width} height={scene.height} alt="" style={{ position: "absolute", left: 0, top: 0 }} />
      {scene.texts.map((t, k) => {
        const pad = t.bg ? 3 : 0;
        const pos = t.align === "right" ? { right: scene.width - t.x } : t.align === "center" ? { left: t.x - 200, width: 400, justifyContent: "center" } : { left: t.x };
        return (
          <div key={k} style={{ position: "absolute", top: t.y, display: "flex", ...pos }}>
            <div
              style={{
                display: "flex",
                fontSize: t.size,
                lineHeight: 1.1,
                color: t.color,
                whiteSpace: "nowrap",
                ...(t.bg ? { backgroundColor: t.bg, paddingLeft: pad + 1, paddingRight: pad + 1, paddingTop: 1, paddingBottom: 1, borderRadius: 2 } : {}),
                ...(t.bold ? { fontWeight: 700 } : {}),
              }}
            >
              {t.text}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** A scene as PNG bytes. */
export async function renderChartPng(scene: PictureScene): Promise<Buffer> {
  const res = new ImageResponse(sceneElement(scene), { width: scene.width, height: scene.height });
  const bytes = Buffer.from(await res.arrayBuffer());
  // the renderer reports its failures inside the stream; an empty or broken answer is a failure too
  if (bytes.length < 8 || bytes.readUInt32BE(0) !== 0x89504e47) throw new Error("the chart picture could not be made");
  return bytes;
}

/**
 * The 15-minute gold chart as a PNG (about 1200 × 700): the last 120 closed
 * candles with the swings and breaks of structure, the support/resistance and
 * fresh supply/demand zones, the EMAs, the quiet hours, the entry levels while
 * a setup is possible, and the setup or AI suggestions given. Throws on
 * failure — use tryChartPng where a missing picture must not stop anything.
 */
export async function makeChartPng(opts: ChartPngOptions = {}): Promise<Buffer> {
  const instrument = opts.instrument ?? "XAU_USD";
  if (!opts.candles && (opts.mode === "ta" || instrument !== "XAU_USD")) throw new Error("a technical-analysis or Bitcoin picture needs its candles");
  const candles = opts.candles ?? (await loadChartCandles(instrument));
  const scene = buildChartScene({
    instrument,
    candles,
    read: opts.read,
    setup: opts.setup,
    suggestions: opts.suggestions,
    bars: opts.bars,
    view: opts.view,
    drawings: opts.drawings,
    mode: opts.mode,
    ta: opts.ta,
    digits: opts.digits,
    dayLevels: opts.dayLevels,
    aiDrawing: opts.aiDrawing,
    situation: opts.situation,
  });
  return renderChartPng(scene);
}

/**
 * makeChartPng that never throws and never takes longer than `timeoutMs`:
 * null when the picture could not be made in time. For the AI review and the
 * AI suggestion, which go on without a picture rather than not at all.
 */
export async function tryChartPng(opts: ChartPngOptions = {}, timeoutMs = 10_000): Promise<Buffer | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      makeChartPng(opts),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
  } catch (e) {
    console.error(`[chart-image] no picture: ${(e as Error).message.slice(0, 200)}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}
