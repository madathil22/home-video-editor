import { useEffect, useRef, useState } from "react";
import { useEditor } from "@/state/projectStore";
import { HistoryIcon, RedoIcon, UndoIcon } from "./Icons";

function formatClock(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return "";
  }
}

export default function HistoryPopover() {
  const past = useEditor((s) => s.past);
  const future = useEditor((s) => s.future);
  const historyLabel = useEditor((s) => s.historyLabel);
  const historyTimestamp = useEditor((s) => s.historyTimestamp);
  const undo = useEditor((s) => s.undo);
  const redo = useEditor((s) => s.redo);
  const jumpToHistory = useEditor((s) => s.jumpToHistory);

  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const canUndo = past.length > 0;
  const canRedo = future.length > 0;
  const hasHistory = canUndo || canRedo;
  const currentIndex = past.length;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const entries = [
    ...past.map((entry, idx) => ({
      index: idx,
      label: entry.label,
      timestamp: entry.timestamp,
      kind: "past" as const,
    })),
    {
      index: currentIndex,
      label: historyLabel,
      timestamp: historyTimestamp,
      kind: "current" as const,
    },
    ...future.map((entry, offset) => ({
      index: currentIndex + 1 + offset,
      label: entry.label,
      timestamp: entry.timestamp,
      kind: "future" as const,
    })),
  ].reverse();

  return (
    <div ref={containerRef} className="relative flex items-center bg-panelAlt/70 border border-edge rounded-lg p-0.5">
      <button
        type="button"
        className="p-1.5 rounded-md text-slate-300 hover:text-white hover:bg-white/[0.08]
                   disabled:opacity-30 disabled:pointer-events-none transition-colors"
        onClick={undo}
        disabled={!canUndo}
        title={canUndo ? `Undo: ${historyLabel} (Ctrl+Z)` : "Undo (Ctrl+Z)"}
        aria-label={canUndo ? `Undo: ${historyLabel}` : "Undo"}
      >
        <UndoIcon className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        className="p-1.5 rounded-md text-slate-300 hover:text-white hover:bg-white/[0.08]
                   disabled:opacity-30 disabled:pointer-events-none transition-colors"
        onClick={redo}
        disabled={!canRedo}
        title={canRedo ? `Redo: ${future[0].label} (Ctrl+Shift+Z)` : "Redo (Ctrl+Shift+Z)"}
        aria-label={canRedo ? `Redo: ${future[0].label}` : "Redo"}
      >
        <RedoIcon className="w-3.5 h-3.5" />
      </button>
      <div className="w-px h-4 bg-edge mx-0.5" />
      <button
        type="button"
        className={`flex items-center gap-1 px-1.5 py-1.5 rounded-md transition-colors ${
          open
            ? "bg-cyan-500/20 text-cyan-200"
            : "text-slate-300 hover:text-white hover:bg-white/[0.08]"
        }`}
        onClick={() => setOpen((v) => !v)}
        title="Edit history — inspect and jump to any previous state"
        aria-label="Edit history"
        aria-expanded={open}
      >
        <HistoryIcon className="w-3.5 h-3.5" />
        {hasHistory && (
          <span className="text-[10px] font-mono tabular-nums text-cyan-300">
            {past.length}
          </span>
        )}
      </button>

      {open && (
        <div
          className="absolute right-0 top-full mt-2 w-72 rounded-xl bg-panel/95 backdrop-blur-xl
                     border border-edge shadow-[0_20px_50px_-12px_rgba(0,0,0,0.9),0_0_32px_-12px_rgba(34,211,238,0.28)]
                     overflow-hidden z-50 animate-fade-in-up"
        >
          <div className="h-[2px] w-full bg-cyan-500/60" />
          <div className="px-3 py-2 border-b border-edge flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <HistoryIcon className="w-3.5 h-3.5 text-cyan-400" />
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-200">
                Edit History
              </span>
            </div>
            <span className="text-[10px] font-mono text-slate-400 tabular-nums">
              {entries.length} {entries.length === 1 ? "state" : "states"}
            </span>
          </div>

          <div className="max-h-72 overflow-y-auto py-1.5 px-1.5 space-y-0.5">
            {entries.map((item) => {
              const isCurrent = item.kind === "current";
              const isFuture = item.kind === "future";
              return (
                <button
                  key={`${item.index}-${item.timestamp}`}
                  type="button"
                  onClick={() => jumpToHistory(item.index)}
                  className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left transition-colors ${
                    isCurrent
                      ? "bg-cyan-500/15 border border-cyan-400/40 text-white"
                      : isFuture
                        ? "text-slate-400 hover:text-slate-200 hover:bg-white/[0.05] border border-transparent"
                        : "text-slate-300 hover:text-white hover:bg-white/[0.06] border border-transparent"
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      isCurrent
                        ? "bg-cyan-400"
                        : isFuture
                          ? "bg-slate-500"
                          : "bg-slate-400/70"
                    }`}
                  />
                  <span className={`flex-1 truncate text-xs ${isCurrent ? "font-semibold" : ""}`}>
                    {item.label}
                  </span>
                  {isCurrent ? (
                    <span className="px-1.5 py-0.5 rounded-full bg-cyan-500/20 border border-cyan-400/30 text-[10px] font-semibold uppercase tracking-wide text-cyan-200 shrink-0">
                      Current
                    </span>
                  ) : isFuture ? (
                    <span className="text-[10px] font-mono text-slate-400 shrink-0">Redo</span>
                  ) : (
                    <span className="text-[10px] font-mono text-slate-400 tabular-nums shrink-0">
                      {formatClock(item.timestamp)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="px-3 py-1.5 border-t border-edge bg-panelAlt/40 text-[10px] text-slate-400">
            Click any state to jump directly to it.
          </div>
        </div>
      )}
    </div>
  );
}
