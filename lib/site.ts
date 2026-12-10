/**
 * The address of the live site — the one constant every link and every push
 * subject is built from, so a note never points at a preview deployment.
 */
export const SITE_URL = "https://dts-trading-system-v2.vercel.app";

/**
 * The dashboard with the chart as it stood when a 15-minute candle closed
 * (`closedAt`, epoch seconds). `focus` opens it on the 1-hour chart with that
 * strategy's drawing on (the trendline and Fibonacci notes).
 */
export const chartPath = (closedAt: number, focus?: "trendline" | "fibonacci"): string =>
  `/?asOf=${new Date(closedAt * 1000).toISOString().replace(".000Z", "Z")}${focus ? `&focus=${focus}` : ""}`;
