"use client";

import { useEffect, useRef } from "react";

/** After each 15-minute close: once the data feed has the candle (+15 s), and again for a late candle (+75 s). */
export const CLOSE_OFFSETS_S = [15, 75] as const;
/**
 * After each HOURLY close also +150 s and +240 s: the AI's drawing is redrawn at the hourly close only (the
 * owner's answer of 9 December 2026) and lands a minute or two after it. Until the AI drawings exist these are
 * two more reads of the same snapshot.
 */
export const HOUR_OFFSETS_S = [150, 240] as const;

/** The moments (epoch ms) of the reads after the next close following `nowMs`, in order. */
export function closeRefreshTimes(nowMs: number): number[] {
  const out: number[] = [];
  const Q = 900_000;
  // the close just past still counts while its reads are ahead (a page opened at +10 s gets its +15 s read)
  for (let close = Math.floor(nowMs / Q) * Q; out.length === 0; close += Q) {
    const offsets = [...CLOSE_OFFSETS_S, ...(close % 3_600_000 === 0 ? HOUR_OFFSETS_S : [])];
    for (const s of offsets) if (close + s * 1000 > nowMs) out.push(close + s * 1000);
  }
  return out;
}

/**
 * Calls `load()` right after each 15-minute close (CLOSE_OFFSETS_S; at the hour also HOUR_OFFSETS_S), then
 * re-arms for the next close. `enabled` false (a past moment under review) schedules nothing. The caller keeps its
 * slower poll as a backstop. `load` may change between renders: the latest one is called.
 */
export function useCloseRefresh(load: () => void, enabled = true): void {
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const arm = () => {
      if (stopped) return;
      const next = closeRefreshTimes(Date.now())[0];
      timer = setTimeout(() => {
        if (stopped) return;
        loadRef.current();
        arm();
      }, Math.max(0, next - Date.now()));
    };
    arm();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [enabled]);
}
