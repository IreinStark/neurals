"use client";

/** The board's controls: who and where on top, tools at the side (bottom on a phone), history and zoom in the corner. */
import { useEffect, useRef, useState } from "react";
import type { BoardConnection } from "@/collab/useBoard";
import type { Peer } from "@/collab/presence";
import { Flower, Icon, Menu, panel, picked, quiet, strong } from "./chrome";
import type { ExportFormat } from "./exporting";
import { PALETTE, STICKY_COLORS, STROKE_WIDTHS, useCanvasStore, type Tool } from "./store";

const TOOL_BUTTONS: { tool: Tool; label: string; key: string; editOnly: boolean }[] = [
  { tool: "select", label: "Select", key: "V", editOnly: false },
  { tool: "pan", label: "Pan", key: "H", editOnly: false },
  { tool: "pen", label: "Pen", key: "P", editOnly: true },
  { tool: "rect", label: "Rectangle", key: "R", editOnly: true },
  { tool: "ellipse", label: "Ellipse", key: "O", editOnly: true },
  { tool: "arrow", label: "Arrow", key: "A", editOnly: true },
  { tool: "sticky", label: "Sticky note", key: "N", editOnly: true },
  { tool: "region", label: "Style area", key: "S", editOnly: true },
];

const DRAWING: readonly Tool[] = ["pen", "rect", "ellipse", "arrow"];
const SAVE_AS: { format: ExportFormat; label: string; about: string }[] = [
  { format: "png", label: "PNG", about: "A picture" },
  { format: "svg", label: "SVG", about: "Stays sharp at any size" },
  { format: "mp4", label: "MP4", about: "A video that replays the drawing" },
];
const square = "flex h-11 w-11 items-center justify-center";

function useFps(enabled: boolean): number | null {
  const [fps, setFps] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let frames = 0;
    let last = performance.now();
    let raf = 0;
    const loop = (t: number) => {
      frames++;
      if (t - last >= 1000) {
        const value = (frames * 1000) / (t - last);
        setFps(Math.round(value));
        (window as unknown as { __fps?: number }).__fps = value;
        frames = 0;
        last = t;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [enabled]);
  return fps;
}

export interface ToolbarProps {
  board: BoardConnection;
  editable: boolean;
  peers: Peer[];
  nodeCount: number;
  roomId: string;
  debug: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomFit: () => void;
  onDelete: () => void;
  onAddImage: (file: File) => void;
  onStyleSelection: () => void;
  onExport: (format: ExportFormat) => void;
  /** Shown while an export or upload runs, or when it failed. */
  notice: string | null;
  exporting: boolean;
  roomName?: string;
  /** The people list, on boards with accounts. There the link is the same for everyone. */
  members?: React.ReactNode;
}

export function Toolbar({
  board,
  editable,
  peers,
  nodeCount,
  roomId,
  debug,
  onZoomIn,
  onZoomOut,
  onZoomFit,
  onDelete,
  onAddImage,
  onStyleSelection,
  onExport,
  notice,
  exporting,
  roomName,
  members,
}: ToolbarProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const tool = useCanvasStore((s) => s.tool);
  const color = useCanvasStore((s) => s.color);
  const strokeWidth = useCanvasStore((s) => s.strokeWidth);
  const stickyColor = useCanvasStore((s) => s.stickyColor);
  const scale = useCanvasStore((s) => s.viewport.scale);
  const selectionCount = useCanvasStore((s) => s.selection.length);
  const { setTool, setColor, setStrokeWidth, setStickyColor } = useCanvasStore.getState();
  const [copied, setCopied] = useState<string | null>(null);
  const fps = useFps(debug);

  const copyLink = async (role: "editor" | "viewer") => {
    const url = new URL(window.location.href);
    url.search = role === "viewer" ? "?role=viewer" : "";
    try {
      await navigator.clipboard.writeText(url.toString());
      setCopied(role);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      window.prompt("Copy this link", url.toString());
    }
  };

  const statusLabel =
    board.status === "connected"
      ? "Live"
      : board.failedAttempts > 2
        ? "Can't reach sync server"
        : board.status === "connecting"
          ? "Connecting…"
          : "Offline — reconnecting";

  const swatch = (on: boolean) => ({
    boxShadow: on ? "0 0 0 2px var(--chrome), 0 0 0 4px var(--chrome-text)" : "0 0 0 1px #59617a",
  });

  return (
    <div className="pointer-events-none absolute inset-0 z-10 text-sm [&>*]:pointer-events-auto">
      <header className="absolute inset-x-2 top-2 flex items-start justify-between gap-2 sm:inset-x-4 sm:top-4" style={{ pointerEvents: "none" }}>
        <div className={`${panel} pointer-events-auto flex h-12 min-w-0 items-center gap-2 pl-1 pr-3 sm:gap-3 sm:pl-2 sm:pr-4`}>
          {/* "/" is a rewrite to the static studio page, so use a full navigation rather than next/link */}
          <a href="/" aria-label="Back to the studio" title="Back to the studio" className={`${quiet} flex h-9 w-9 shrink-0 items-center justify-center !px-0`}>
            <Flower />
          </a>
          <span className="truncate text-base font-semibold" title={roomId}>
            {roomName ?? `Board ${roomId.slice(0, 8)}`}
          </span>
          <span role="status" className="flex shrink-0 items-center gap-1.5 text-chrome-muted" data-testid="connection-status">
            <span aria-hidden="true" className={`h-2 w-2 rounded-full ${board.status === "connected" ? "bg-[#4ade80]" : "bg-[#fbbf24]"}`} />
            <span className="max-sm:sr-only">{statusLabel}</span>
          </span>
          {!editable && <span className="shrink-0 text-chrome-muted">View only</span>}
        </div>

        <div className={`${panel} pointer-events-auto flex h-12 shrink-0 items-center gap-1 px-1.5 sm:gap-2 sm:pl-3`}>
          <ul className="flex gap-1 max-sm:hidden" aria-label="People on this board">
            {[{ id: "me", name: `${board.identity.name} (you)`, color: board.identity.color }]
              .concat(peers.map((p) => ({ id: String(p.clientId), name: `${p.user.name}${p.user.role === "viewer" ? " (viewer)" : ""}`, color: p.user.color })))
              .map((p) => (
                <li
                  key={p.id}
                  title={p.name}
                  className="flex h-[30px] w-[30px] items-center justify-center rounded-full font-semibold text-white [text-shadow:0_0_3px_rgb(0_0_0/0.6)]"
                  style={{ background: p.color }}
                >
                  {p.name[0]}
                </li>
              ))}
          </ul>
          <span className="sr-only" data-testid="peer-count">
            {peers.length + 1} here
          </span>
          <Menu label="Save" className={`${quiet} h-9`}>
            {SAVE_AS.map((f) => (
              <button
                key={f.format}
                type="button"
                aria-label={f.label}
                className={`${quiet} flex h-11 items-center justify-between gap-4`}
                disabled={exporting || nodeCount === 0}
                onClick={() => onExport(f.format)}
              >
                {f.label}
                <span className="font-normal text-chrome-muted">{f.about}</span>
              </button>
            ))}
            {nodeCount === 0 && <p className="px-3 pb-2 pt-1 text-chrome-muted">Draw something first.</p>}
          </Menu>
          <Menu label="Share" className={`${strong} h-9`}>
            {members ? (
              <button type="button" className={`${quiet} h-11 text-left`} onClick={() => copyLink("editor")}>
                {copied ? "Copied" : "Copy board link"}
              </button>
            ) : (
              <>
                <button type="button" className={`${quiet} h-11 text-left`} onClick={() => copyLink("editor")}>
                  {copied === "editor" ? "Copied" : "Copy edit link"}
                </button>
                <button type="button" className={`${quiet} h-11 text-left`} onClick={() => copyLink("viewer")}>
                  {copied === "viewer" ? "Copied" : "Copy view link"}
                </button>
              </>
            )}
            {members}
          </Menu>
        </div>
      </header>

      <nav
        aria-label="Tools"
        className={`${panel} absolute inset-x-2 bottom-2 flex p-1.5 sm:inset-x-auto sm:bottom-auto sm:left-4 sm:top-20 sm:flex-col sm:gap-1 [@media(max-height:620px)]:sm:max-h-[calc(100dvh-6rem)] [@media(max-height:620px)]:sm:overflow-y-auto`}
      >
        {TOOL_BUTTONS.map((t) => (
          <button
            key={t.tool}
            type="button"
            aria-label={t.label}
            aria-pressed={tool === t.tool}
            aria-keyshortcuts={t.key}
            title={`${t.label} (${t.key})`}
            disabled={t.editOnly && !editable}
            className={`${picked(tool === t.tool)} flex h-11 min-w-0 flex-1 items-center justify-center sm:w-11 sm:flex-none`}
            onClick={() => setTool(t.tool)}
          >
            <Icon name={t.tool} />
          </button>
        ))}
        {editable && (
          <>
            <button
              type="button"
              aria-label="Picture"
              title="Add a picture (or drop or paste one)"
              className={`${picked(false)} flex h-11 min-w-0 flex-1 items-center justify-center sm:w-11 sm:flex-none`}
              onClick={() => fileRef.current?.click()}
            >
              <Icon name="picture" />
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              aria-label="Picture file"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = ""; // so the same file can be picked again
                if (file) onAddImage(file);
              }}
            />
          </>
        )}
      </nav>

      {editable && DRAWING.includes(tool) && (
        <div className={`${panel} absolute bottom-[4.5rem] left-2 flex flex-col gap-2 p-2 sm:bottom-auto sm:left-[5.25rem] sm:top-20`}>
          <div role="group" aria-label="Colour" className="grid grid-cols-4 gap-1">
            {PALETTE.map((c) => (
              <button key={c} type="button" aria-label={`Colour ${c}`} aria-pressed={color === c} className={`${picked(false)} flex h-8 w-8 items-center justify-center`} onClick={() => setColor(c)}>
                <span className="h-[22px] w-[22px] rounded-full" style={{ background: c, ...swatch(color === c) }} />
              </button>
            ))}
          </div>
          <div role="group" aria-label="Width" className="grid grid-cols-4 gap-1">
            {STROKE_WIDTHS.map((w) => (
              <button key={w} type="button" aria-label={`Stroke width ${w}`} aria-pressed={strokeWidth === w} className={`${picked(strokeWidth === w)} flex h-8 w-8 items-center justify-center`} onClick={() => setStrokeWidth(w)}>
                <span className="w-5 rounded-full bg-chrome-text" style={{ height: w }} />
              </button>
            ))}
          </div>
        </div>
      )}
      {editable && tool === "sticky" && (
        <div role="group" aria-label="Sticky note colour" className={`${panel} absolute bottom-[4.5rem] left-2 flex gap-1 p-2 sm:bottom-auto sm:left-[5.25rem] sm:top-20`}>
          {STICKY_COLORS.map((c) => (
            <button key={c} type="button" aria-label={`Sticky colour ${c}`} aria-pressed={stickyColor === c} className={`${picked(false)} flex h-8 w-8 items-center justify-center`} onClick={() => setStickyColor(c)}>
              <span className="h-[22px] w-[22px] rounded" style={{ background: c, ...swatch(stickyColor === c) }} />
            </button>
          ))}
        </div>
      )}

      {editable && nodeCount === 0 && board.status === "connected" && (
        <p className="!pointer-events-none absolute inset-x-6 top-1/2 text-center text-base text-[#4b5268]">Pick a tool to start, or drop a picture here.</p>
      )}

      {editable && selectionCount > 0 && (
        <div role="group" aria-label="Selected objects" className={`${panel} absolute bottom-[4.5rem] left-2 flex h-12 items-center gap-1 p-1 sm:bottom-4 sm:left-1/2 sm:-translate-x-1/2`}>
          <button type="button" className={`${quiet} flex h-10 items-center gap-2`} onClick={onStyleSelection} title="Paint the selected objects in a style">
            <Icon name="region" className="h-5 w-5" />
            Style
          </button>
          <button type="button" className={`${quiet} flex h-10 items-center gap-2`} onClick={onDelete} title="Delete (⌫)">
            <Icon name="delete" className="h-5 w-5" />
            Delete
          </button>
        </div>
      )}

      {notice && (
        <p role="status" data-testid="board-notice" className={`${panel} absolute left-1/2 top-[4.5rem] w-max max-w-[calc(100vw-1rem)] -translate-x-1/2 px-4 py-3`}>
          {notice}
        </p>
      )}

      <div className="absolute bottom-[4.5rem] right-2 flex gap-2 sm:bottom-4 sm:right-4">
        {editable && (
          <div className={`${panel} flex p-0.5`}>
            <button type="button" aria-label="Undo" title="Undo (⌘Z)" className={`${picked(false)} ${square}`} onClick={board.undo}>
              <Icon name="undo" className="h-5 w-5" />
            </button>
            <button type="button" aria-label="Redo" title="Redo (⇧⌘Z)" className={`${picked(false)} ${square}`} onClick={board.redo}>
              <Icon name="redo" className="h-5 w-5" />
            </button>
          </div>
        )}
        <div className={`${panel} flex items-center p-0.5 max-sm:hidden`}>
          <button type="button" className={`${picked(false)} ${square} text-xl`} onClick={onZoomOut} aria-label="Zoom out">
            −
          </button>
          <button type="button" className={`${picked(false)} h-11 w-14 font-medium tabular-nums`} onClick={onZoomFit} title="Fit the whole board on screen">
            <span className="sr-only">Fit, now </span>
            <span data-testid="zoom-level">{Math.round(scale * 100)}%</span>
          </button>
          <button type="button" className={`${picked(false)} ${square} text-xl`} onClick={onZoomIn} aria-label="Zoom in">
            +
          </button>
        </div>
      </div>

      <div className="!pointer-events-none absolute bottom-5 left-4 text-[#4b5268] max-sm:sr-only">
        <span data-testid="node-count">
          {nodeCount === 1 ? "1 object" : `${nodeCount} objects`}
        </span>
        {selectionCount > 0 && <span>, {selectionCount} selected</span>}
        {debug && fps !== null && <span data-testid="fps">, {fps} fps</span>}
      </div>
    </div>
  );
}
