/**
 * The words of a trendline's steps — the same four everywhere the owner reads them (message, notice, update, panel,
 * picture, chart): TOUCH, REJECTION, BREAKOUT, RETEST, and BREAKOUT FAILED. Pure, light: the browser uses it.
 */
import { nth, priceWords, whenUtc } from "@/lib/ai-led/format";
import type { AskedStep, LineStep, Market, TaLine } from "./types";

/** The step in the owner's word; "" while nothing happens on the line. */
export function stepName(step: LineStep | AskedStep | "false break" | undefined): string {
  switch (step) {
    case "false break":
      return "FALSE BREAK";
    case "touching":
      return "TOUCH";
    case "rejected":
    case "rejection":
      return "REJECTION";
    case "broken":
    case "breakout":
      return "BREAKOUT";
    case "retesting":
    case "held":
    case "retest":
      return "RETEST";
    case "failed":
      return "BREAKOUT FAILED";
    default:
      return "";
  }
}

/** Why a trendline's step is shown but not asked about: no accepted place for the wrong level on the other side of its line. */
export const NO_NEAR_LEVEL = "no near level where the idea would be wrong";

export const tfWords = (tf: "H1" | "H4") => (tf === "H4" ? "4-hour" : "1-hour");
/** "falling 1-hour line" */
export const lineName = (l: { dir: 1 | -1; tf: "H1" | "H4" }) => `${l.dir === 1 ? "rising" : "falling"} ${tfWords(l.tf)} line`;

/** What a line's step needs to be put into words. */
export type LineState = Pick<TaLine, "tf" | "dir" | "broke" | "retest" | "failedAt" | "valueNow"> & {
  step: LineStep;
  touchNo?: number;
  /** the last 15-minute candle closed beyond a line still live */
  over?: boolean;
  /** counted touches, A and B included */
  counted: number;
  /** it had its 3rd touch before it was closed through */
  validated: boolean;
};

/** A moment in the viewer's own time, as the dashboard's time axis shows it: "08:00", with the day when it is not that of `now` ("8 Dec 08:00"). */
export function whenLocal(sec: number, now: number): string {
  const d = new Date(sec * 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  const day = d.toDateString() === new Date(now * 1000).toDateString() ? "" : `${d.getDate()} ${d.toDateString().slice(4, 7)} `;
  return `${day}${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** The short tag on the chart and the picture ("BREAKOUT 13:00", with the day when it was not today), or undefined. The time is on the clock of the axis beside it: UTC on the picture, the viewer's own on the dashboard (`clock` = whenLocal). */
export function lineTag(l: Pick<LineState, "step" | "broke">, now: number, clock: (sec: number, now: number) => string = (sec, at) => whenUtc(sec, at).replace(" UTC", "")): string | undefined {
  if (l.step === "broken") return `BREAKOUT${l.broke?.at == null ? " not confirmed" : ` ${clock(l.broke.time, now)}`}`;
  if (l.step === "held") return "RETEST held";
  if (l.step === "failed") return l.broke?.at == null ? "NO BREAKOUT" : "BREAKOUT FAILED";
  return stepName(l.step) || undefined;
}

/** "at 13:00 UTC", or "on 4 Dec 18:00 UTC" when it was another day */
const atWhen = (sec: number, now: number) => {
  const w = whenUtc(sec, now);
  return `${/^\d+ /.test(w) ? "on" : "at"} ${w}`;
};

/** The step in one plain sentence, or undefined while nothing happens on the line. */
export function lineWords(pair: Market, l: LineState, now: number): string | undefined {
  const name = lineName(l);
  const tf = tfWords(l.tf);
  const at = priceWords(pair, l.valueNow);
  // a falling line is broken upwards, a rising one downwards
  const beyond = l.dir === -1 ? "above" : "below";
  const back = l.dir === -1 ? "below" : "above";
  const few = l.validated ? "" : " The line had only 2 touches: not analysed.";
  switch (l.step) {
    case "touching":
      return l.over
        ? `TOUCH · a 15-minute candle has closed ${beyond} the ${name} (${at}). The ${tf} close decides.`
        : `TOUCH · ${name}${l.touchNo ? ` (${nth(l.touchNo)} touch)` : ""} at ${at}. Waiting for a candle that turns away.`;
    case "rejected":
      return `REJECTION · price turned ${l.dir === 1 ? "up" : "down"} at the ${name} (${at}).`;
    case "broken":
      return l.broke?.at == null
        ? `BREAKOUT not confirmed · a ${tf} candle closed just ${beyond} the ${name}${l.broke ? ` ${atWhen(l.broke.time, now)}` : ""}. One more ${tf} close ${beyond} it confirms the breakout.${few}`
        : `BREAKOUT · a ${tf} candle closed ${beyond} the ${name} ${atWhen(l.broke.time, now)}. Next: does price come back to it (${at})?${few}`;
    case "retesting":
      return `RETEST · price is back at the broken ${name} from ${beyond} (${at}). Waiting for it to hold.${few}`;
    case "held":
      return `RETEST · held: the broken ${name} now acts as ${l.dir === -1 ? "support" : "resistance"} (${at}).${few}`;
    case "failed":
      return l.broke?.at == null
        ? `NO BREAKOUT · the ${tf} close just ${beyond} the ${name} was taken back${l.failedAt ? ` ${atWhen(l.failedAt, now)}` : ""}.`
        : `BREAKOUT FAILED · price closed back ${back} the ${name}${l.failedAt ? ` ${atWhen(l.failedAt, now)}` : ""}.`;
    default:
      return undefined;
  }
}
