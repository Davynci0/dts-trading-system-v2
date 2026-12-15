/** How many candles a chart shows when it opens, and the free room to their right. */
export function openingView(width: number): { bars: number; room: number } {
  const [bars, free] = width < 560 ? [60, Math.min(126, 0.48 * width)] : [150, Math.min(300, 0.32 * width)];
  return { bars, room: Math.ceil((bars * free) / (width - free)) };
}
