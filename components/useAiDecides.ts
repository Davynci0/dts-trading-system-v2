"use client";

import { useSyncExternalStore } from "react";
import { aiDecidesAt, DECIDE_MARKETS } from "@/lib/ai-led/config";
import type { Market } from "@/lib/ta/types";

const noChange = () => () => undefined;

/**
 * Whether the AI decides this market's trades now (its switch moment has passed, AI-led design §2.1). Read from the
 * clock in the browser; the server's first render says "not yet", so the page never disagrees with itself on load.
 */
export function useAiDecides(pair: Market): boolean {
  return useSyncExternalStore(
    noChange,
    () => DECIDE_MARKETS.includes(pair) && aiDecidesAt(pair, Date.now() / 1000),
    () => false
  );
}
