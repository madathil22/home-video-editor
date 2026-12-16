import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  downloadAndInstallUpdate,
  formatDownloadSize,
  summarizeReleaseNotes,
  type UpdateInfo,
  type UpdateProgressEvent,
} from "@/lib/updater";
import { AlertCircleIcon, DownloadIcon, SparklesIcon, XIcon } from "./Icons";

interface Props {
  update: UpdateInfo;
  onDismiss: () => void;
}

export default function UpdateBanner({ update, onDismiss }: Props) {
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<UpdateProgressEvent | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!installing) return;
    const unlistenPromise = listen<UpdateProgressEvent>("updater:progress", (event) => {
      setProgress(event.payload);
    });
    return () => {
      void unlistenPromise.then((unlisten) => unlisten());
    };
  }, [installing]);

  const startUpdate = async () => {
    setError(null);
    setInstalling(true);
    setProgress({
      downloaded: 0,
      total: null,
      fraction: 0,
      stage: "downloading",
    });
    try {
      await downloadAndInstallUpdate(update.downloadUrl, update.version);
    } catch (e) {
      setInstalling(false);
      setError(String(e));
    }
  };

  const pct = progress?.fraction != null ? Math.round(progress.fraction * 100) : null;
  const summary = summarizeReleaseNotes(update.notes);

  const stageLabel =
    progress?.stage === "restarting"
      ? "Restarting to finish update…"
      : progress?.stage === "installing"
        ? "Launching installer…"
        : progress?.total
          ? `Downloading ${formatDownloadSize(progress.downloaded)} / ${formatDownloadSize(progress.total)}`
          : progress && progress.downloaded > 0
            ? `Downloading ${formatDownloadSize(progress.downloaded)}…`
            : "Starting download…";

  return (
    <div
      className="relative shrink-0 px-4 py-2 border-b border-cyan-400/30
                 bg-gradient-to-r from-cyan-950/75 via-panel/95 to-violet-950/75
                 backdrop-blur-md z-10 animate-fade-in-up"
    >
      <div className="flex items-center gap-3">
        <div
          className="w-7 h-7 rounded-lg bg-gradient-to-br from-cyan-400/25 to-violet-500/30
                     border border-cyan-400/40 grid place-items-center text-cyan-300 shrink-0"
        >
          <SparklesIcon className="w-3.5 h-3.5" />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-semibold text-white">
              Update available — v{update.version}
            </span>
            <span className="px-1.5 py-0.5 rounded-full bg-cyan-400/15 border border-cyan-400/30 text-[10px] font-mono text-cyan-200">
              current v{update.currentVersion}
            </span>
            {summary && !installing && !error && (
              <span className="text-[11px] text-slate-300 truncate">{summary}</span>
            )}
          </div>

          {installing && (
            <div className="mt-1.5 flex items-center gap-2.5">
              <div className="relative flex-1 max-w-md h-1.5 rounded-full bg-[#070a12] border border-edge overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-cyan-400 via-sky-500 to-violet-500
                             shadow-neon-cyan transition-[width] duration-200"
                  style={{ width: `${pct ?? 18}%` }}
                />
              </div>
              <span className="text-[11px] font-mono text-cyan-200 tabular-nums shrink-0">
                {pct != null ? `${pct}% · ` : ""}
                {stageLabel}
              </span>
            </div>
          )}

          {error && (
            <div className="mt-1 flex items-center gap-1.5 text-[11px] text-rose-300">
              <AlertCircleIcon className="w-3.5 h-3.5 text-rose-400" />
              <span className="truncate">{error}</span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            className="btn-primary text-xs py-1 px-3 disabled:opacity-50 disabled:pointer-events-none"
            onClick={() => void startUpdate()}
            disabled={installing}
          >
            <DownloadIcon className="w-3.5 h-3.5" />
            <span>{installing ? "Updating…" : error ? "Retry update" : "Update & Restart"}</span>
          </button>

          {!installing && (
            <button
              type="button"
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
              onClick={onDismiss}
              title="Dismiss update notification"
            >
              <XIcon className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
