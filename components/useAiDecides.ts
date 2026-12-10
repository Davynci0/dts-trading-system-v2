"use client";

import { useSyncExternalStore } from "react";
import { aiDecidesAt, DECIDE_MARKETS } from "@/lib/ai-led/config";
import type { Market } from "@/lib/ta/types";

const noChange = () => () => undefined;

/**
 * Whether the AI analyses this market now (its switch moment has passed, AI-led design §2.1). Both switch moments are
 * in the past since 10 December 2026, so the server's first render and the browser say the same.
 */
export function useAiDecides(pair: Market): boolean {
  const now = () => DECIDE_MARKETS.includes(pair) && aiDecidesAt(pair, Date.now() / 1000);
  return useSyncExternalStore(noChange, now, now);
}
