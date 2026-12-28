"use client";

/**
 * The board's frame: night-blue panels over a paper canvas (design: "StarryNight whiteboard redesign").
 * The paper stays light in every theme, because people on a shared board must see the same colours.
 */
import { useEffect, useRef, useState } from "react";
import type { Tool } from "./store";

const focus = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#a78bfa]";
export const panel = "rounded-[10px] bg-chrome text-chrome-text";
export const quiet = `rounded-[7px] px-3 font-medium hover:bg-chrome-2 disabled:pointer-events-none disabled:opacity-40 ${focus}`;
export const strong = `rounded-[7px] bg-chrome-accent px-4 font-semibold text-white hover:bg-[#7565e6] disabled:pointer-events-none disabled:opacity-40 ${focus}`;
export const picked = (on: boolean) => `rounded-[7px] disabled:pointer-events-none disabled:opacity-40 ${focus} ${on ? "bg-chrome-accent text-white" : "hover:bg-chrome-2"}`;

const PATHS: Record<Tool | "picture" | "undo" | "redo" | "delete", string> = {
  select: "M5 3l14 8-6 1.6L10 19z",
  pan: "M8 12V6a1.5 1.5 0 0 1 3 0v5V4.5a1.5 1.5 0 0 1 3 0V11V6a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-7 7c-3 0-4.5-1.5-6-4l-2-3.5a1.5 1.5 0 0 1 2.5-1.5L8 14",
  pen: "M4 20l1-5L16 4l4 4L9 19zM13.500 6.500l4 4",
  rect: "M4 6h16v12H4z",
  ellipse: "M3 12a9 7 0 1 0 18 0a9 7 0 1 0-18 0",
  arrow: "M5 19L19 5M10 5h9v9",
  sticky: "M4 4h16v10l-6 6H4zM20 14h-6v6",
  picture: "M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01",
  region: "M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M12 8l1.2 2.8L16 12l-2.8 1.2L12 16l-1.200-2.8L8 12l2.8-1.2z",
  undo: "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3",
  redo: "m15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3",
  delete: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5",
};

export function Icon({ name, className = "h-[22px] w-[22px]" }: { name: keyof typeof PATHS; className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[name]} />
    </svg>
  );
}

/** The studio's flower mark. */
export function Flower({ className = "h-7 w-7" }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 32 32" className={className} fill="currentColor">
      <mask id="flower-eye">
        <rect width="32" height="32" fill="#fff" />
        <circle cx="16" cy="16" r="2.7" fill="#000" />
      </mask>
      <g mask="url(#flower-eye)">
        {[[16, 7.2], [23.6, 11.6], [23.6, 20.4], [16, 24.8], [8.4, 20.4], [8.4, 11.6]].map(([x, y]) => (
          <circle key={`${x}-${y}`} cx={x} cy={y} r="5.2" />
        ))}
      </g>
    </svg>
  );
}

/** A button that opens a small panel. Escape or a click elsewhere closes it. */
export function Menu({ label, className, children }: { label: string; className: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);
  return (
    <div
      ref={root}
      className="relative"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        e.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }}
    >
      <button ref={trigger} type="button" className={className} aria-expanded={open} onClick={() => setOpen(!open)}>
        {label}
      </button>
      {open && (
        <div role="group" aria-label={label} className={`${panel} absolute right-0 top-[calc(100%+14px)] flex w-72 max-w-[calc(100vw-1rem)] flex-col gap-1 p-2 shadow-lg`}>
          {children}
        </div>
      )}
    </div>
  );
}
