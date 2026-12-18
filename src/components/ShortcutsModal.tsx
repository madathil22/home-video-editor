import { useEffect } from "react";
import { KeyboardIcon, XIcon } from "./Icons";

interface ShortcutItem {
  keys: string[];
  separator?: "+" | "/";
  description: string;
}

interface ShortcutGroup {
  title: string;
  items: ShortcutItem[];
}

const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: "Playback",
    items: [
      { keys: ["Space"], description: "Play / Pause preview" },
      { keys: ["←", "→"], separator: "/", description: "Step backward / forward one frame" },
      { keys: ["Shift", "← / →"], separator: "+", description: "Jump backward / forward 1 second" },
      { keys: ["Home", "End"], separator: "/", description: "Jump to start / end of timeline" },
    ],
  },
  {
    title: "Editing",
    items: [
      { keys: ["S"], description: "Split clip at playhead" },
      { keys: ["Del", "Backspace"], separator: "/", description: "Delete selected clip(s)" },
      { keys: ["Ctrl", "Z"], separator: "+", description: "Undo last edit" },
      { keys: ["Ctrl", "Shift", "Z"], separator: "+", description: "Redo (or Ctrl+Y)" },
      { keys: ["Ctrl", "A"], separator: "+", description: "Select all clips on timeline" },
      { keys: ["Ctrl", "Scroll"], separator: "+", description: "Zoom timeline in / out" },
      { keys: ["Esc"], description: "Clear selection / close dialog" },
    ],
  },
  {
    title: "Project & Export",
    items: [
      { keys: ["Ctrl", "O"], separator: "+", description: "Open project" },
      { keys: ["Ctrl", "S"], separator: "+", description: "Save project" },
      { keys: ["Ctrl", "Shift", "S"], separator: "+", description: "Save project as…" },
      { keys: ["Ctrl", "E"], separator: "+", description: "Export video" },
      { keys: ["?"], description: "Show / hide this cheat sheet" },
    ],
  },
];

export default function ShortcutsModal({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm grid place-items-center p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-modal-title"
        className="w-[540px] max-w-full max-h-full overflow-y-auto bg-panel/95 backdrop-blur-xl
                   border border-edge rounded-2xl
                   shadow-[0_25px_70px_-15px_rgba(0,0,0,0.95)]
                   animate-fade-in-up"
      >
        <div className="h-[2px] w-full bg-cyan-500/70" />

        <div className="flex items-center justify-between px-5 py-3.5 border-b border-edge">
          <div className="flex items-center gap-2.5">
            <div
              className="w-8 h-8 rounded-lg bg-cyan-700/35 border border-cyan-400/40
                         grid place-items-center text-cyan-200"
            >
              <KeyboardIcon className="w-4 h-4" />
            </div>
            <div>
              <h2 id="shortcuts-modal-title" className="text-sm font-semibold text-white leading-tight">
                Keyboard Shortcuts
              </h2>
              <p className="text-[11px] text-slate-400">
                Fast editing controls across playback, timeline &amp; export
              </p>
            </div>
          </div>
          <button
            type="button"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
            onClick={onClose}
            title="Close (Esc)"
            aria-label="Close keyboard shortcuts"
          >
            <XIcon className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-4 space-y-4">
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.title}>
              <div className="label">{group.title}</div>
              <div className="rounded-xl bg-[#090c13] border border-edge divide-y divide-edge/60 overflow-hidden">
                {group.items.map((item) => (
                  <div
                    key={item.description}
                    className="flex items-center justify-between gap-3 px-3.5 py-2 text-xs"
                  >
                    <span className="text-slate-300">{item.description}</span>
                    <div className="flex items-center gap-1 shrink-0">
                      {item.keys.map((k, idx) => (
                        <span key={`${k}-${idx}`} className="inline-flex items-center gap-1">
                          {idx > 0 && item.separator && (
                            <span className="text-[10px] text-slate-400">{item.separator}</span>
                          )}
                          <kbd
                            className="px-1.5 py-0.5 rounded-md bg-panelAlt border border-edge
                                       text-[11px] font-mono text-cyan-200 shadow-sm"
                          >
                            {k}
                          </kbd>
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="flex items-center justify-between px-5 py-3 border-t border-edge bg-panelAlt/40">
          <span className="text-[11px] text-slate-400">
            Press{" "}
            <kbd className="px-1.5 py-0.5 rounded bg-panelAlt border border-edge font-mono text-cyan-200">
              ?
            </kbd>{" "}
            anytime to toggle this sheet
          </span>
          <button type="button" className="btn text-xs py-1" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
