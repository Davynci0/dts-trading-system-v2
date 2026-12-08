import type { NextRequest } from "next/server";
import { makeChartPng } from "@/lib/chart-image";

export const maxDuration = 30;

/** A picture is kept this long: the read changes once every 15 minutes, and a minute late is no harm on a picture. */
const KEEP_SECONDS = 60;

/** The last picture made by this server instance, and the one being made, so a burst of requests draws it once. */
let kept: { at: number; png: Buffer } | null = null;
let making: Promise<{ at: number; png: Buffer }> | null = null;

/**
 * GET /api/chart-image?instrument=XAU_USD
 * The 15-minute gold chart as the AI is shown it (lib/chart-image): candles,
 * swings and breaks of structure, zones, EMAs, quiet hours and entry levels,
 * as a PNG. For the dashboard and for checking the picture. Public and safe to
 * expose: it calls no AI, reads only prices, holds no secret, and is drawn at
 * most once a minute per server instance (and cached at the edge for as long)
 * whatever the query string — so it cannot be used to run up costs.
 */
export async function GET(req: NextRequest) {
  const instrument = req.nextUrl.searchParams.get("instrument") ?? "XAU_USD";
  if (instrument !== "XAU_USD") {
    return Response.json({ error: "Only the gold chart (XAU_USD) is drawn" }, { status: 400 });
  }
  try {
    if (!kept || Date.now() - kept.at > KEEP_SECONDS * 1000) {
      making ??= makeChartPng({ instrument })
        .then((png) => (kept = { at: Date.now(), png }))
        .finally(() => {
          making = null;
        });
      await making;
    }
    const picture = kept!;
    const left = Math.max(1, KEEP_SECONDS - Math.floor((Date.now() - picture.at) / 1000));
    return new Response(new Uint8Array(picture.png), {
      headers: {
        "Content-Type": "image/png",
        "Content-Length": String(picture.png.length),
        // the browser and Vercel's edge keep it for what is left of the minute
        "Cache-Control": `public, max-age=${left}, s-maxage=${left}`,
      },
    });
  } catch (e) {
    return Response.json({ error: `The chart picture could not be made: ${(e as Error).message.slice(0, 200)}` }, { status: 502 });
  }
}
