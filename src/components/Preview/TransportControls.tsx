import { useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import * as ipc from "@/lib/ipc";
import { useEditor } from "@/state/projectStore";
import { formatTimePrecise } from "@/lib/format";
import {
  CameraIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FastForwardIcon,
  PauseIcon,
  PlayIcon,
  RewindIcon,
  SkipBackIcon,
  SkipForwardIcon,
} from "../Icons";

function Btn({
  onClick,
  title,
  ariaLabel,
  children,
  disabled,
}: {
  onClick: () => void;
  title: string;
  ariaLabel: string;
  children: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      className="p-1.5 rounded-full text-slate-300 hover:text-white hover:bg-white/10
                 disabled:opacity-30 disabled:pointer-events-none active:scale-95 transition-colors"
      onClick={onClick}
      title={title}
      aria-label={ariaLabel}
      disabled={disabled}
    >
      {children}
    </button>
  );
}

export default function TransportControls() {
  const project = useEditor((s) => s.project);
  const resolved = useEditor((s) => s.resolved);
  const playhead = useEditor((s) => s.playhead);
  const isPlaying = useEditor((s) => s.isPlaying);
  const setPlaying = useEditor((s) => s.setPlaying);
  const setPlayhead = useEditor((s) => s.setPlayhead);
  const showToast = useEditor((s) => s.showToast);
  const fps = project.settings.fps;

  const [capturing, setCapturing] = useState(false);

  const total = resolved.totalDuration;
  const empty = resolved.clips.length === 0;
  const frame = 1 / Math.max(1, fps);

  const seek = (t: number) => setPlayhead(Math.max(0, Math.min(total, t)));

  const prevBoundary = () => {
    const stops = [0, ...resolved.clips.map((c) => c.start)].filter((s) => s < playhead - 0.05);
    seek(stops.length ? Math.max(...stops) : 0);
  };

  const nextBoundary = () => {
    const stops = [...resolved.clips.map((c) => c.start), total].filter((s) => s > playhead + 0.05);
    seek(stops.length ? Math.min(...stops) : total);
  };

  const saveCoverFrame = async () => {
    if (empty || capturing) return;
    if (isPlaying) setPlaying(false);
    const path = await save({
      defaultPath: "cover.png",
      filters: [
        { name: "PNG image", extensions: ["png"] },
        { name: "JPEG image", extensions: ["jpg", "jpeg"] },
      ],
    });
    if (!path) return;
    setCapturing(true);
    try {
      await ipc.captureFrame(project, playhead, path);
      const name = path.split(/[\\/]/).pop() ?? path;
      showToast("info", `Saved cover image: ${name}`);
    } catch (e) {
      showToast("error", String(e));
    } finally {
      setCapturing(false);
    }
  };

  return (
    <div className="shrink-0 border-t border-edge bg-panel px-4 py-2 flex items-center justify-between gap-3">
      <div className="hidden lg:flex items-center gap-1.5 text-[11px] text-slate-400 min-w-[140px]">
        <kbd className="px-1.5 py-0.5 rounded bg-panelAlt border border-edge font-mono text-[10px] text-slate-300">
          Space
        </kbd>
        <span>Play</span>
        <span className="text-slate-400">·</span>
        <kbd className="px-1.5 py-0.5 rounded bg-panelAlt border border-edge font-mono text-[10px] text-slate-300">
          ←/→
        </kbd>
        <span>Step</span>
      </div>

      <div className="flex items-center gap-1 px-2 py-1 rounded-full bg-panelAlt/90 border border-edge shadow-inner mx-auto">
        <Btn onClick={() => seek(0)} title="Go to start (Home)" ariaLabel="Go to start" disabled={empty}>
          <SkipBackIcon className="w-3.5 h-3.5" />
        </Btn>
        <Btn onClick={prevBoundary} title="Previous clip" ariaLabel="Previous clip" disabled={empty}>
          <RewindIcon className="w-3.5 h-3.5" />
        </Btn>
        <Btn onClick={() => seek(playhead - frame)} title="Back one frame (←)" ariaLabel="Back one frame" disabled={empty}>
          <ChevronLeftIcon className="w-4 h-4" />
        </Btn>
        <button
          className="mx-1 w-9 h-9 rounded-full grid place-items-center text-white
                     bg-gradient-to-b from-sky-700 to-cyan-800
                     border border-cyan-400/40
                     hover:from-cyan-700 hover:to-sky-800 active:scale-95
                     disabled:opacity-30 disabled:pointer-events-none transition-colors"
          onClick={() => setPlaying(!isPlaying)}
          title={isPlaying ? "Pause (Space)" : "Play (Space)"}
          aria-label={isPlaying ? "Pause" : "Play"}
          disabled={empty}
        >
          {isPlaying ? <PauseIcon className="w-4 h-4" /> : <PlayIcon className="w-4 h-4 ml-0.5" />}
        </button>
        <Btn onClick={() => seek(playhead + frame)} title="Forward one frame (→)" ariaLabel="Forward one frame" disabled={empty}>
          <ChevronRightIcon className="w-4 h-4" />
        </Btn>
        <Btn onClick={nextBoundary} title="Next clip" ariaLabel="Next clip" disabled={empty}>
          <FastForwardIcon className="w-3.5 h-3.5" />
        </Btn>
        <Btn onClick={() => seek(total)} title="Go to end (End)" ariaLabel="Go to end" disabled={empty}>
          <SkipForwardIcon className="w-3.5 h-3.5" />
        </Btn>
      </div>

      <div className="min-w-[140px] flex items-center justify-end gap-2">
        <button
          type="button"
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-panelAlt/90 border border-edge
                     text-[11px] font-medium text-slate-300 hover:text-cyan-200 hover:border-cyan-400/50
                     disabled:opacity-30 disabled:pointer-events-none active:scale-95 transition-colors"
          onClick={() => void saveCoverFrame()}
          disabled={empty || capturing}
          title="Save current frame as cover image (PNG / JPG)"
          aria-label="Save cover image"
        >
          <CameraIcon className="w-3.5 h-3.5 text-cyan-400" />
          <span className="hidden xl:inline">{capturing ? "Saving…" : "Save cover"}</span>
        </button>
        <span className="font-mono text-xs tabular-nums px-2.5 py-1 rounded-lg bg-[#070a12] border border-edge shadow-inner">
          <span className="text-cyan-300">{formatTimePrecise(playhead)}</span>
          <span className="text-slate-400"> / {formatTimePrecise(total)}</span>
        </span>
      </div>
    </div>
  );
}
