import { useEffect, useRef, useState } from "react";
import {
  formatRelativeTimestamp,
  parentDirFromPath,
  type RecentProject,
} from "@/lib/projectPersistence";
import {
  ChevronDownIcon,
  ClockIcon,
  FilmIcon,
  FolderOpenIcon,
  XIcon,
} from "./Icons";

interface RecentProjectsMenuProps {
  recentProjects: RecentProject[];
  currentPath: string | null;
  onBrowse: () => void;
  onSelectRecent: (path: string) => void;
  onRemoveRecent: (path: string) => void;
  onClearRecent: () => void;
}

export default function RecentProjectsMenu({
  recentProjects,
  currentPath,
  onBrowse,
  onSelectRecent,
  onRemoveRecent,
  onClearRecent,
}: RecentProjectsMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative flex items-center">
      <div className="flex items-center rounded-lg border border-transparent hover:border-edge/80 bg-transparent hover:bg-white/[0.03] transition-colors">
        <button
          type="button"
          className="btn-ghost text-xs rounded-r-none pr-2"
          onClick={onBrowse}
          title="Open project (Ctrl+O)"
        >
          <FolderOpenIcon className="w-3.5 h-3.5 text-slate-400" />
          <span>Open</span>
        </button>
        <button
          type="button"
          aria-label="Recent projects"
          aria-expanded={open}
          aria-haspopup="menu"
          className={`px-1.5 py-1.5 rounded-r-lg text-slate-400 hover:text-white hover:bg-white/[0.07]
                      border-l border-edge/60 transition-colors ${
                        open ? "bg-white/[0.08] text-cyan-300" : ""
                      }`}
          onClick={() => setOpen((v) => !v)}
          title="Recent projects"
        >
          <ChevronDownIcon
            className={`w-3.5 h-3.5 transition-transform duration-150 ${open ? "rotate-180" : ""}`}
          />
        </button>
      </div>

      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full mt-2 w-80 rounded-xl bg-panel/95 backdrop-blur-xl
                     border border-edge shadow-[0_22px_50px_-12px_rgba(0,0,0,0.92),0_0_32px_-12px_rgba(34,211,238,0.28)]
                     overflow-hidden z-50 animate-fade-in-up"
        >
          <div className="h-[2px] w-full bg-cyan-500/60" />
          <div className="flex items-center justify-between px-3 py-2 border-b border-edge bg-panelAlt/50">
            <div className="flex items-center gap-1.5">
              <ClockIcon className="w-3.5 h-3.5 text-cyan-400" />
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                Recent projects
              </span>
            </div>
            {recentProjects.length > 0 && (
              <button
                type="button"
                className="text-[11px] text-slate-400 hover:text-rose-300 transition-colors"
                onClick={onClearRecent}
              >
                Clear list
              </button>
            )}
          </div>

          {recentProjects.length === 0 ? (
            <div className="px-4 py-6 text-center space-y-1.5">
              <div className="text-xs font-medium text-slate-300">No recent projects yet</div>
              <p className="text-[11px] text-slate-400">
                Saved or opened <span className="font-mono text-slate-300">.hveproj</span> trips
                appear here for one-click access.
              </p>
            </div>
          ) : (
            <ul className="max-h-72 overflow-y-auto divide-y divide-edge/60">
              {recentProjects.map((entry) => {
                const isCurrent =
                  currentPath !== null &&
                  currentPath.replace(/\\/g, "/").toLowerCase() ===
                    entry.path.replace(/\\/g, "/").toLowerCase();
                const parentDir = parentDirFromPath(entry.path);
                const when = formatRelativeTimestamp(entry.lastOpenedAt);
                return (
                  <li
                    key={entry.path}
                    className="group flex items-center gap-2 px-3 py-2 hover:bg-cyan-500/[0.08] transition-colors"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      className="flex-1 min-w-0 text-left flex items-start gap-2.5"
                      onClick={() => {
                        setOpen(false);
                        onSelectRecent(entry.path);
                      }}
                      title={entry.path}
                    >
                      <div
                        className={`mt-0.5 w-6 h-6 rounded-lg grid place-items-center shrink-0 border ${
                          isCurrent
                            ? "bg-cyan-500/20 border-cyan-400/40 text-cyan-300"
                            : "bg-panelAlt border-edge text-slate-400 group-hover:text-cyan-300 group-hover:border-cyan-400/30"
                        }`}
                      >
                        <FilmIcon className="w-3.5 h-3.5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-medium text-slate-100 truncate">
                            {entry.name}
                          </span>
                          {isCurrent && (
                            <span className="px-1.5 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-400/30 text-[10px] font-medium text-cyan-300 shrink-0">
                              Open
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-slate-400 truncate font-mono mt-0.5">
                          {parentDir || entry.path}
                        </div>
                        <div className="flex items-center gap-2 text-[10px] text-slate-400 mt-0.5">
                          <span>
                            {entry.clipCount} clip{entry.clipCount === 1 ? "" : "s"}
                          </span>
                          {when && (
                            <>
                              <span className="text-slate-400">·</span>
                              <span>{when}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </button>
                    <button
                      type="button"
                      className="p-1.5 rounded-md text-slate-400 opacity-0 group-hover:opacity-100 focus-visible:opacity-100
                                 hover:text-rose-300 hover:bg-rose-500/10 transition-colors shrink-0"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveRecent(entry.path);
                      }}
                      title="Remove from recent projects"
                      aria-label={`Remove ${entry.name} from recent projects`}
                    >
                      <XIcon className="w-3.5 h-3.5" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="px-3 py-2 border-t border-edge bg-panelAlt/40">
            <button
              type="button"
              className="w-full btn text-xs justify-center"
              onClick={() => {
                setOpen(false);
                onBrowse();
              }}
            >
              <FolderOpenIcon className="w-3.5 h-3.5 text-cyan-400" />
              <span>Browse for project…</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
