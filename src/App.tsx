import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { confirm, open, save } from "@tauri-apps/plugin-dialog";
import * as ipc from "@/lib/ipc";
import { checkForUpdate, type UpdateInfo } from "@/lib/updater";
import { useEditor } from "@/state/projectStore";
import { buildProxies, importPaths, isAudioFile } from "@/lib/import";
import { formatTime } from "@/lib/format";
import {
  clearRecentProjects,
  clearRecoverySnapshot,
  confirmDiscardUnsavedChanges,
  formatRelativeTimestamp,
  loadRecentProjects,
  loadRecoverySnapshot,
  projectNameFromPath,
  recordRecentProject,
  removeRecentProject,
  saveRecoverySnapshot,
  type RecentProject,
  type RecoverySnapshot,
} from "@/lib/projectPersistence";
import MediaBin from "@/components/MediaBin";
import TransitionBar from "@/components/TransitionBar";
import Timeline from "@/components/Timeline/Timeline";
import PreviewPlayer from "@/components/Preview/PreviewPlayer";
import Inspector from "@/components/Inspector/Inspector";
import ExportDialog from "@/components/ExportDialog";
import HistoryPopover from "@/components/HistoryPopover";
import RecentProjectsMenu from "@/components/RecentProjectsMenu";
import ShortcutsModal from "@/components/ShortcutsModal";
import UpdateBanner from "@/components/UpdateBanner";
import {
  AlertCircleIcon,
  ClapperSparkIcon,
  CpuChipIcon,
  FilmIcon,
  HelpCircleIcon,
  RefreshCwIcon,
  RocketIcon,
  RotateCcwIcon,
  SaveIcon,
  SparklesIcon,
  XIcon,
} from "@/components/Icons";

const AUTOSAVE_DEBOUNCE_MS = 2500;
const AUTOSAVE_INTERVAL_MS = 30000;

export default function App() {
  const store = useEditor;
  const project = useEditor((s) => s.project);
  const dirty = useEditor((s) => s.dirty);
  const busy = useEditor((s) => s.busy);
  const toast = useEditor((s) => s.toast);
  const projectPath = useEditor((s) => s.projectPath);
  const caps = useEditor((s) => s.caps);
  const dismissToast = useEditor((s) => s.dismissToast);
  const [dropping, setDropping] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [availableUpdate, setAvailableUpdate] = useState<UpdateInfo | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const startupHandledRef = useRef(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [recovery, setRecovery] = useState<RecoverySnapshot | null>(() => loadRecoverySnapshot());
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>(() => loadRecentProjects());
  const closePromptOpenRef = useRef(false);

  const runUpdateCheck = useCallback(
    async (manual: boolean) => {
      if (checkingUpdate) return;
      setCheckingUpdate(true);
      try {
        const res = await checkForUpdate();
        if (res.status === "available" && res.update) {
          setAvailableUpdate(res.update);
          if (manual) {
            store
              .getState()
              .showToast("info", `Version v${res.update.version} is available.`);
          }
        } else if (manual) {
          store
            .getState()
            .showToast(
              res.status === "offline" ? "error" : "info",
              res.message ?? `You are on the latest version (v${res.currentVersion}).`
            );
        }
      } catch {
        if (manual) {
          store
            .getState()
            .showToast("error", "Could not check for updates — please try again later.");
        }
      } finally {
        setCheckingUpdate(false);
      }
    },
    [checkingUpdate, store]
  );

  // --- startup -------------------------------------------------------------
  useEffect(() => {
    void store.getState().refreshResolved();
    ipc
      .detectCapabilities()
      .then((detected) => {
        store.getState().setCaps(detected);
        const hasHw = detected.nvencH264 || detected.videotoolboxH264;
        if (!hasHw && detected.nvencError) {
          store
            .getState()
            .showToast("info", "GPU encoding is unavailable — exports will use the CPU.");
        }
      })
      .catch((e) =>
        store.getState().showToast("error", `Could not start the media engine: ${e}`)
      );
  }, [store]);

  useEffect(() => {
    if (!toast || toast.kind === "error") return;
    const id = setTimeout(dismissToast, 6000);
    return () => clearTimeout(id);
  }, [toast, dismissToast]);

  // --- auto-save recovery (debounced on edits + periodic safety flush) -----
  useEffect(() => {
    if (!dirty) return;
    const id = setTimeout(() => {
      const s = store.getState();
      if (s.dirty) saveRecoverySnapshot(s.project, s.projectPath);
    }, AUTOSAVE_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [dirty, project, projectPath, store]);

  useEffect(() => {
    const id = setInterval(() => {
      const s = store.getState();
      if (s.dirty) saveRecoverySnapshot(s.project, s.projectPath);
    }, AUTOSAVE_INTERVAL_MS);
    return () => clearInterval(id);
  }, [store]);

  // --- unsaved-changes close prompt ----------------------------------------
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let active = true;

    try {
      void getCurrentWindow()
        .onCloseRequested(async (event) => {
          if (!store.getState().dirty) return;
          if (closePromptOpenRef.current) {
            event.preventDefault();
            return;
          }
          closePromptOpenRef.current = true;
          try {
            const leave = await confirmDiscardUnsavedChanges(confirm, "close without saving");
            if (!leave) {
              event.preventDefault();
            } else {
              clearRecoverySnapshot();
            }
          } finally {
            closePromptOpenRef.current = false;
          }
        })
        .then((fn) => {
          if (active) {
            unlisten = fn;
          } else {
            fn();
          }
        })
        .catch(() => {
          // Running in a plain browser or test environment without Tauri window APIs.
        });
    } catch {
      // Non-Tauri runtime.
    }

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!store.getState().dirty) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);

    return () => {
      active = false;
      unlisten?.();
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [store]);

  // --- project persistence -------------------------------------------------
  const saveProject = useCallback(
    async (forcePrompt: boolean) => {
      const s = store.getState();
      let path = s.projectPath;
      if (!path || forcePrompt) {
        path = await save({
          defaultPath: path ?? "home-video.hveproj",
          filters: [{ name: "Home Video project", extensions: ["hveproj"] }],
        });
      }
      if (!path) return;
      try {
        await ipc.saveProjectFile(path, s.project);
        store.getState().markSaved(path);
        clearRecoverySnapshot();
        setRecovery(null);
        setRecentProjects(
          recordRecentProject({ path, clipCount: s.project.timeline.length })
        );
        store.getState().showToast("info", "Project saved.");
      } catch (e) {
        store.getState().showToast("error", `Could not save: ${e}`);
      }
    },
    [store]
  );

  const openProjectAtPath = useCallback(
    async (path: string) => {
      if (store.getState().dirty) {
        const proceed = await confirmDiscardUnsavedChanges(
          confirm,
          "open another project and discard your unsaved changes"
        );
        if (!proceed) return;
      }
      try {
        const loaded = await ipc.loadProjectFile(path);
        store.getState().loadProject(loaded, path);
        clearRecoverySnapshot();
        setRecovery(null);
        setRecentProjects(
          recordRecentProject({ path, clipCount: loaded.timeline.length })
        );

        const missing = await ipc.missingMedia(loaded);
        if (missing.length > 0) {
          store
            .getState()
            .showToast("error", `${missing.length} source file(s) could not be found.`);
        }
        // Cached proxies make this instant; anything missing gets rebuilt.
        void buildProxies(loaded.media);
      } catch (e) {
        store.getState().showToast("error", `Could not open that project: ${e}`);
      }
    },
    [store]
  );

  const openProject = useCallback(async () => {
    const path = await open({
      multiple: false,
      filters: [{ name: "Home Video project", extensions: ["hveproj"] }],
    });
    if (typeof path !== "string") return;
    await openProjectAtPath(path);
  }, [openProjectAtPath]);

  useEffect(() => {
    if (startupHandledRef.current) return;
    startupHandledRef.current = true;
    // Open a `.hveproj` file if the user double-clicked one to launch the app.
    void ipc
      .getStartupProject()
      .then((startupPath) => {
        if (startupPath) {
          void openProjectAtPath(startupPath);
        }
      })
      .catch(() => {});

    // Quiet background check on launch; silently ignored when offline.
    void checkForUpdate()
      .then((res) => {
        if (res.status === "available" && res.update) {
          setAvailableUpdate(res.update);
        }
      })
      .catch(() => {});
  }, [openProjectAtPath]);

  const restoreRecovery = useCallback(async () => {
    if (!recovery) return;
    const snap = recovery;
    setRecovery(null);
    store.getState().restoreProject(snap.project, snap.projectPath);
    try {
      const missing = await ipc.missingMedia(snap.project);
      if (missing.length > 0) {
        store
          .getState()
          .showToast("error", `${missing.length} source file(s) could not be found.`);
      } else {
        store.getState().showToast("info", "Recovered unsaved changes.");
      }
    } catch {
      store.getState().showToast("info", "Recovered unsaved changes.");
    }
    void buildProxies(snap.project.media);
  }, [recovery, store]);

  const dismissRecovery = useCallback(() => {
    clearRecoverySnapshot();
    setRecovery(null);
  }, []);

  const handleRemoveRecent = useCallback((path: string) => {
    setRecentProjects(removeRecentProject(path));
  }, []);

  const handleClearRecent = useCallback(() => {
    clearRecentProjects();
    setRecentProjects([]);
  }, []);

  // --- drag and drop -------------------------------------------------------
  useEffect(() => {
    const promise = getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type === "over") {
        setDropping(true);
      } else if (event.payload.type === "drop") {
        setDropping(false);
        const paths = event.payload.paths ?? [];
        const projectFile = paths.find((p) => p.toLowerCase().endsWith(".hveproj"));
        if (projectFile) {
          void openProjectAtPath(projectFile);
          return;
        }
        const audio = paths.filter((p) => isAudioFile(p));
        const rest = paths.filter((p) => !isAudioFile(p));
        if (rest.length > 0) void importPaths(rest);
        if (audio.length > 0 && rest.length === 0) {
          void ipc
            .probeMusic(audio[0])
            .then((info) =>
              store.getState().setMusic({
                path: info.path,
                fileName: info.fileName,
                duration: info.duration,
                volume: 0.18,
                fadeIn: 2,
                fadeOut: 3,
                startOffset: 0,
                loopToFit: false,
                duckMusic: false,
              })
            )
            .catch((e) => store.getState().showToast("error", String(e)));
        }
      } else {
        setDropping(false);
      }
    });
    return () => {
      void promise.then((unlisten) => unlisten());
    };
  }, [store, openProjectAtPath]);

  // --- keyboard ------------------------------------------------------------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      // Never steal keys from a field the user is typing into.
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      const s = store.getState();
      const frame = 1 / Math.max(1, s.project.settings.fps);
      const ctrl = e.ctrlKey || e.metaKey;

      if (!ctrl && !e.altKey && e.key === "?" && !showExport) {
        e.preventDefault();
        setShowShortcuts((v) => !v);
        return;
      }
      // Don't mutate the timeline while a modal dialog is open.
      if (showExport || showShortcuts) return;
      if (ctrl && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void saveProject(e.shiftKey);
        return;
      }
      if (ctrl && e.key.toLowerCase() === "o") {
        e.preventDefault();
        void openProject();
        return;
      }
      if (ctrl && e.key.toLowerCase() === "e") {
        e.preventDefault();
        setShowExport(true);
        return;
      }
      if (ctrl && e.key.toLowerCase() === "z") {
        e.preventDefault();
        e.shiftKey ? s.redo() : s.undo();
        return;
      }
      if (ctrl && e.key.toLowerCase() === "y") {
        e.preventDefault();
        s.redo();
        return;
      }
      if (ctrl && e.key.toLowerCase() === "a") {
        e.preventDefault();
        s.selectAllClips();
        return;
      }

      if (!ctrl && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (s.splitClipAtPlayhead()) {
          s.showToast("info", `Split clip at ${formatTime(s.playhead)}.`);
        } else if (s.project.timeline.length > 0) {
          s.showToast("info", "Place the playhead at least 0.1s inside a clip to split it.");
        }
        return;
      }

      switch (e.key) {
        case " ":
          e.preventDefault();
          s.setPlaying(!s.isPlaying);
          break;
        case "Delete":
        case "Backspace":
          if (s.selectedClipIds.length > 0) {
            e.preventDefault();
            s.deleteSelectedClips();
          }
          break;
        case "ArrowLeft":
          e.preventDefault();
          s.setPlayhead(s.playhead - (e.shiftKey ? 1 : frame));
          break;
        case "ArrowRight":
          e.preventDefault();
          s.setPlayhead(
            Math.min(s.resolved.totalDuration, s.playhead + (e.shiftKey ? 1 : frame))
          );
          break;
        case "Home":
          e.preventDefault();
          s.setPlayhead(0);
          break;
        case "End":
          e.preventDefault();
          s.setPlayhead(s.resolved.totalDuration);
          break;
        case "Escape":
          s.clearSelection();
          break;
      }
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [store, saveProject, openProject, showExport, showShortcuts]);

  const fileName = projectPath?.split(/[\\/]/).pop() ?? "Untitled project";

  return (
    <div className="h-screen flex flex-col bg-canvas text-slate-200 select-none ambient-glow">
      <header className="relative shrink-0 h-12 px-3.5 flex items-center gap-2.5 border-b border-edge bg-panel/90 backdrop-blur-md z-20">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-cyan-400 via-sky-500 to-violet-600
                          grid place-items-center text-white shadow-neon-cyan shrink-0">
            <ClapperSparkIcon className="w-4 h-4" />
          </div>
          <span className="text-sm font-semibold tracking-tight bg-gradient-to-r from-white via-cyan-100 to-violet-200 bg-clip-text text-transparent">
            Home Video Editor
          </span>
          <div
            className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-panelAlt/80 border border-edge
                       text-xs text-slate-400 max-w-[230px]"
            title={projectPath ?? "Unsaved project"}
          >
            <span className="truncate">{fileName}</span>
            {dirty && (
              <span
                className="w-1.5 h-1.5 rounded-full bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.9)] shrink-0"
                title="Unsaved changes"
              />
            )}
          </div>
        </div>

        <div className="flex-1" />

        {busy && (
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-cyan-500/10 border border-cyan-400/30
                          text-[11px] text-cyan-200">
            <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-ping" />
            <span>{busy}</span>
          </div>
        )}

        {caps && (
          <div
            className={`hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-medium ${
              caps.nvencH264 || caps.videotoolboxH264
                ? "bg-emerald-500/10 border-emerald-400/30 text-emerald-300"
                : "bg-amber-500/10 border-amber-400/30 text-amber-300"
            }`}
            title={
              caps.nvencH264
                ? "NVIDIA NVENC hardware acceleration ready"
                : caps.videotoolboxH264
                  ? "Apple VideoToolbox hardware acceleration ready"
                  : caps.nvencError ?? "Hardware encoder unavailable — using CPU"
            }
          >
            <CpuChipIcon className="w-3.5 h-3.5" />
            <span>
              {caps.nvencH264
                ? "NVENC GPU"
                : caps.videotoolboxH264
                  ? "VideoToolbox GPU"
                  : "CPU Mode"}
            </span>
          </div>
        )}

        <button
          type="button"
          className="btn-ghost text-xs"
          onClick={() => void runUpdateCheck(true)}
          disabled={checkingUpdate}
          title="Check for app updates"
        >
          <RefreshCwIcon
            className={`w-3.5 h-3.5 text-slate-400 ${checkingUpdate ? "animate-spin text-cyan-400" : ""}`}
          />
          <span className="hidden lg:inline">
            {checkingUpdate ? "Checking…" : "Updates"}
          </span>
        </button>

        <HistoryPopover />

        <button
          type="button"
          className="p-1.5 rounded-lg text-slate-400 hover:text-cyan-300 hover:bg-white/[0.07] transition-colors"
          onClick={() => setShowShortcuts(true)}
          title="Keyboard shortcuts (?)"
          aria-label="Keyboard shortcuts"
        >
          <HelpCircleIcon className="w-4 h-4" />
        </button>

        <RecentProjectsMenu
          recentProjects={recentProjects}
          currentPath={projectPath}
          onBrowse={() => void openProject()}
          onSelectRecent={(path) => void openProjectAtPath(path)}
          onRemoveRecent={handleRemoveRecent}
          onClearRecent={handleClearRecent}
        />
        <button
          className="btn-ghost text-xs"
          onClick={() => void saveProject(false)}
          title="Save project (Ctrl+S)"
        >
          <SaveIcon className="w-3.5 h-3.5 text-slate-400" />
          <span>Save</span>
        </button>
        <button
          className="btn-primary text-xs"
          onClick={() => setShowExport(true)}
          title="Export video (Ctrl+E)"
        >
          <RocketIcon className="w-3.5 h-3.5" />
          <span>Export</span>
        </button>

        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-edge" />
      </header>

      {availableUpdate && (
        <UpdateBanner
          update={availableUpdate}
          onDismiss={() => setAvailableUpdate(null)}
        />
      )}

      {recovery && (
        <div
          role="region"
          aria-label="Auto-save recovery"
          className="shrink-0 px-4 py-2 bg-gradient-to-r from-amber-500/15 via-panel/95 to-cyan-500/15
                     border-b border-amber-400/35 flex items-center gap-3 text-xs z-10"
        >
          <div className="w-6 h-6 rounded-lg bg-amber-500/15 border border-amber-400/35 grid place-items-center text-amber-300 shrink-0">
            <RotateCcwIcon className="w-3.5 h-3.5" />
          </div>
          <div className="min-w-0 flex-1 text-slate-200">
            <span className="font-medium text-amber-200">Unsaved session found: </span>
            <span className="font-medium text-white">
              {recovery.projectPath ? projectNameFromPath(recovery.projectPath) : "Untitled project"}
            </span>
            <span className="text-slate-400">
              {" "}
              · {recovery.project.timeline.length} clip
              {recovery.project.timeline.length === 1 ? "" : "s"}
              {recovery.savedAt ? ` · auto-saved ${formatRelativeTimestamp(recovery.savedAt)}` : ""}
            </span>
          </div>
          <button
            type="button"
            className="px-3 py-1 rounded-lg bg-amber-400/20 hover:bg-amber-400/30 border border-amber-300/45
                       text-amber-100 font-medium transition-colors shrink-0"
            onClick={() => void restoreRecovery()}
          >
            Restore session
          </button>
          <button
            type="button"
            className="btn-ghost text-xs py-1 px-2 text-slate-400 hover:text-white shrink-0"
            onClick={dismissRecovery}
            title="Discard recovered session"
          >
            <XIcon className="w-3.5 h-3.5" />
            <span>Discard</span>
          </button>
        </div>
      )}

      <div className="flex-1 flex min-h-0">
        <div className="w-56 xl:w-64 shrink-0 border-r border-edge bg-panel/70">
          <MediaBin />
        </div>

        <div className="flex-1 flex flex-col min-w-0">
          <div className="flex-1 min-h-0">
            <PreviewPlayer />
          </div>
          <TransitionBar />
          <div className="h-[224px] xl:h-[256px] shrink-0 border-t border-edge">
            <Timeline />
          </div>
        </div>

        <div className="w-64 xl:w-72 shrink-0 border-l border-edge bg-panel/70">
          <Inspector />
        </div>
      </div>

      {dropping && (
        <div className="fixed inset-0 z-40 pointer-events-none bg-canvas/75 backdrop-blur-sm p-4 flex">
          <div className="flex-1 rounded-2xl border-2 border-dashed border-cyan-400/80 bg-cyan-500/[0.06]
                          shadow-neon-cyan grid place-items-center">
            <div className="flex items-center gap-3 px-5 py-3 rounded-xl bg-panel/95 border border-cyan-400/40
                            shadow-neon-cyan text-sm font-medium text-white animate-fade-in-up">
              <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-cyan-400 to-violet-600 grid place-items-center">
                <FilmIcon className="w-4 h-4 text-white" />
              </div>
              <span>Drop videos, photos, or music to import</span>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div
          role={toast.kind === "error" ? "alert" : "status"}
          aria-live={toast.kind === "error" ? "assertive" : "polite"}
          className={`fixed bottom-5 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2.5 pl-4 pr-2.5 py-2 rounded-full
                      backdrop-blur-md shadow-2xl text-xs font-medium animate-fade-in-up ${
                        toast.kind === "error"
                          ? "bg-rose-950/95 border border-rose-500/60 text-rose-100"
                          : "bg-panel/95 border border-cyan-400/45 text-slate-100"
                      }`}
        >
          {toast.kind === "error" ? (
            <AlertCircleIcon className="w-4 h-4 text-rose-400 shrink-0" />
          ) : (
            <SparklesIcon className="w-4 h-4 text-cyan-400 shrink-0" />
          )}
          <span>{toast.message}</span>
          <button
            type="button"
            onClick={dismissToast}
            aria-label="Dismiss notification"
            className="p-1 rounded-full text-slate-300 hover:text-white hover:bg-white/10 transition-colors shrink-0"
          >
            <XIcon className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {showExport && <ExportDialog onClose={() => setShowExport(false)} />}
      {showShortcuts && <ShortcutsModal onClose={() => setShowShortcuts(false)} />}
    </div>
  );
}
