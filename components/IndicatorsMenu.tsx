"use client";

import { useEffect, useRef, useState } from "react";

export interface MenuLayer {
  id: string;
  label: string;
  title: string;
  /** "r,g,b" */
  color: string | null;
  group: string;
}

/** TradingView's "Indicators" button: a drop-down list of everything the chart can draw, each switched on or off. */
export default function IndicatorsMenu<Id extends string>({
  layers,
  on,
  onToggle,
}: {
  layers: readonly (MenuLayer & { id: Id })[];
  on: Record<Id, boolean>;
  onToggle: (id: Id) => void;
}) {
  const [open, setOpen] = useState(false);
  /** how far left the menu moves so it ends inside the screen */
  const [shift, setShift] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const groups = [...new Set(layers.map((l) => l.group))];
  const count = layers.filter((l) => on[l.id]).length;

  return (
    <div ref={boxRef} className="relative">
      <button
        type="button"
        onClick={() => {
          const left = boxRef.current?.getBoundingClientRect().left ?? 0;
          setShift(Math.max(0, left + 320 + 8 - window.innerWidth));
          setOpen((o) => !o);
        }}
        aria-expanded={open}
        aria-haspopup="menu"
        className={`flex h-8 items-center gap-1.5 rounded px-2 text-sm transition-colors hover:bg-[#2a2e39] ${open ? "bg-[#2a2e39] text-white" : "text-[#d1d4dc]"}`}
      >
        <svg viewBox="0 0 28 28" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
          <path d="M8 21c2 0 2.5-1.5 3-4l1.5-7c.5-2.5 1-4 3-4M9.5 11.5h6M16 14l5 6M21 14l-5 6" />
        </svg>
        Indicators
        <span className="rounded bg-[#2a2e39] px-1 text-[11px] tabular-nums text-[#b2b5be]">{count}</span>
      </button>
      {open && (
        <div role="menu" style={{ left: -shift }} className="absolute top-9 z-30 w-80 max-w-[calc(100vw-1rem)] overflow-hidden rounded-md border border-[#2a2e39] bg-[#1e222d] py-1 shadow-2xl shadow-black/60">
          {groups.map((g) => (
            <div key={g} className="py-1">
              <div className="px-3 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#787b86]">{g}</div>
              {layers
                .filter((l) => l.group === g)
                .map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={on[l.id]}
                    onClick={() => onToggle(l.id)}
                    className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left hover:bg-[#2a2e39]"
                  >
                    <span
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border ${on[l.id] ? "border-[#2962ff] bg-[#2962ff]" : "border-[#50535e]"}`}
                      aria-hidden
                    >
                      {on[l.id] && (
                        <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="white" strokeWidth="2">
                          <path d="M2.5 6.5l2.5 2.5 4.5-5" />
                        </svg>
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-sm text-[#d1d4dc]">
                        {l.color && <span className="inline-block h-2 w-2 rounded-sm" style={{ backgroundColor: `rgb(${l.color})` }} />}
                        {l.label}
                      </span>
                      <span className="block truncate text-[11px] text-[#787b86]">{l.title}</span>
                    </span>
                  </button>
                ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
