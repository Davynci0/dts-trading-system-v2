/** Prompt for the dashboard's Ask AI button: a read of the chart, never an instruction. */
export function askAiPrompt(question?: string): string {
  return `You are a chart analyst. Analyze the attached chart screenshot: trend, key structure, notable levels, the trendlines (a touch, a rejection, a breakout or a retest), and what would prove this read wrong. ${
    question ? `The user also asks: ${question} ` : ""
  }Keep it under 6 short sentences in plain words. Never tell the user to buy, sell, enter or place anything, and never claim a chance or a win rate. This is analysis only: the user decides.`;
}
