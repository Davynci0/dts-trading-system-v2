/** The gold chart as a picture (15-minute; 1-hour for a trendline or Fibonacci setup), for the AI and for Telegram. See scene.ts (what is drawn) and png.tsx (the PNG). */
export { buildChartScene, formingHour, plainText, readOf, spread, textWidth, CHART_BARS, CHART_HEIGHT, CHART_WIDTH, type ChartCandles, type ChartInput, type ChartLevels, type ChartScene, type ChartText, type SceneFib, type SceneLine, type SceneTa, CHART_BARS_H1_MAX } from "./scene";
export { loadChartCandles, makeChartPng, renderChartPng, tryChartPng, type ChartPngOptions } from "./png";
