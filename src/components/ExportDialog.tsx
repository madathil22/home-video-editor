import { useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import * as ipc from "@/lib/ipc";
import { useEditor } from "@/state/projectStore";
import { formatBytes, formatEta, formatTime } from "@/lib/format";
import {
  buildDefaultOutputPath,
  EXPORT_TARGETS,
  extractDirectory,
  formatEstimatedSize,
  loadSavedExportPrefs,
  matchExportTarget,
  saveExportPrefs,
  type ExportTargetPreset,
} from "@/lib/exportPresets";
import type {
  DiskSpaceReport,
  ExportDoneEvent,
  ExportPlan,
  ExportPreset,
  ExportProgressEvent,
  ExportSettings,
} from "@/types/project";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  CheckCircleIcon,
  CrownIcon,
  ExternalLinkIcon,
  FilmIcon,
  FolderIcon,
  GaugeIcon,
  HardDriveIcon,
  RocketIcon,
  ShareIcon,
  TerminalIcon,
  TvIcon,
  XIcon,
  ZapIcon,
} from "./Icons";
import { Toggle } from "./Inspector/fields";

const RESOLUTIONS = [
  { label: "4K UHD — 3840×2160", width: 3840, height: 2160, bitrate: 45 },
  { label: "1440p — 2560×1440", width: 2560, height: 1440, bitrate: 24 },
  { label: "1080p — 1920×1080", width: 1920, height: 1080, bitrate: 14 },
];

type Phase = "idle" | "running" | "done" | "error";

export default function ExportDialog({ onClose }: { onClose: () => void }) {
  const project = useEditor((s) => s.project);
  const resolved = useEditor((s) => s.resolved);
  const caps = useEditor((s) => s.caps);
  const showToast = useEditor((s) => s.showToast);
  const setNormalizeAudio = useEditor((s) => s.setNormalizeAudio);
  const setBlurVerticalBackground = useEditor((s) => s.setBlurVerticalBackground);

  const savedPrefs = useMemo(() => loadSavedExportPrefs(), []);
  const [lastOutputDir, setLastOutputDir] = useState<string | undefined>(
    () => savedPrefs?.lastOutputDir
  );

  const [settings, setSettings] = useState<ExportSettings>(() => {
    const savedCodec =
      savedPrefs?.codec === "hevc" && caps && !caps.nvencHevc
        ? "h264"
        : (savedPrefs?.codec ?? "h264");
    return {
      outputPath: "",
      width: savedPrefs?.width ?? project.settings.width,
      height: savedPrefs?.height ?? project.settings.height,
      fps: savedPrefs?.fps ?? project.settings.fps,
      codec: savedCodec,
      quality: 19,
      bitrateMbps: savedPrefs?.bitrateMbps ?? 45,
      audioBitrateKbps: 384,
      useNvdec: savedPrefs?.useNvdec ?? false,
      preset: savedPrefs?.preset ?? "balanced",
    };
  });

  const [plan, setPlan] = useState<ExportPlan | null>(null);
  const [diskSpace, setDiskSpace] = useState<DiskSpaceReport | null>(null);
  const [showCommand, setShowCommand] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [progress, setProgress] = useState<ExportProgressEvent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [finishedPath, setFinishedPath] = useState<string | null>(null);
  const startedAt = useRef<number>(0);

  const patch = (p: Partial<ExportSettings>) => setSettings((s) => ({ ...s, ...p }));

  // Persist user-selected export preferences so reopening picks up where they left off.
  useEffect(() => {
    saveExportPrefs({
      preset: settings.preset,
      width: settings.width,
      height: settings.height,
      fps: settings.fps,
      codec: settings.codec,
      bitrateMbps: settings.bitrateMbps,
      useNvdec: settings.useNvdec,
      lastOutputDir,
    });
  }, [
    settings.preset,
    settings.width,
    settings.height,
    settings.fps,
    settings.codec,
    settings.bitrateMbps,
    settings.useNvdec,
    lastOutputDir,
  ]);

  useEffect(() => {
    const unlisten = [
      listen<ExportProgressEvent>("export:progress", (e) => setProgress(e.payload)),
      listen<ExportDoneEvent>("export:done", (e) => {
        if (e.payload.cancelled) {
          setPhase("idle");
          setProgress(null);
          showToast("info", "Export cancelled.");
        } else {
          setPhase("done");
          setFinishedPath(e.payload.outputPath);
        }
      }),
      listen<{ message: string }>("export:error", (e) => {
        setPhase("error");
        setError(e.payload.message);
      }),
    ];
    return () => {
      void Promise.all(unlisten).then((fns) => fns.forEach((f) => f()));
    };
  }, [showToast]);

  // Keep the command preview honest about the settings currently on screen.
  useEffect(() => {
    let cancelled = false;
    ipc
      .planExport(project, settings)
      .then((p) => {
        if (!cancelled) setPlan(p);
      })
      .catch((e) => {
        if (!cancelled) {
          setPlan(null);
          setError(String(e));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [project, settings]);

  // Check free space on both the temp workdir drive and output drive before exporting.
  useEffect(() => {
    let cancelled = false;
    if (resolved.totalDuration <= 0) {
      setDiskSpace(null);
      return;
    }
    ipc
      .checkExportDiskSpace(
        settings.outputPath,
        resolved.totalDuration,
        settings.bitrateMbps,
        settings.audioBitrateKbps
      )
      .then((report) => {
        if (!cancelled) setDiskSpace(report);
      })
      .catch(() => {
        if (!cancelled) setDiskSpace(null);
      });
    return () => {
      cancelled = true;
    };
  }, [
    settings.outputPath,
    settings.bitrateMbps,
    settings.audioBitrateKbps,
    resolved.totalDuration,
  ]);

  const chooseOutput = async () => {
    const suggested = `${project.timeline.length ? "home-video" : "video"}.mp4`;
    const path = await save({
      defaultPath: buildDefaultOutputPath(lastOutputDir, suggested),
      filters: [{ name: "MP4 video", extensions: ["mp4"] }],
    });
    if (path) {
      const dir = extractDirectory(path);
      if (dir) setLastOutputDir(dir);
      patch({ outputPath: path });
    }
  };

  const start = async () => {
    if (!settings.outputPath) {
      await chooseOutput();
      return;
    }
    if (diskSpace?.overallSeverity === "critical") {
      return;
    }
    setError(null);
    setProgress(null);
    setPhase("running");
    startedAt.current = Date.now();
    try {
      await ipc.startExport(project, settings);
    } catch (e) {
      setPhase("error");
      setError(String(e));
    }
  };

  const cancel = async () => {
    try {
      await ipc.cancelExport();
    } catch (e) {
      showToast("error", String(e));
    }
  };

  const elapsed = phase === "running" ? (Date.now() - startedAt.current) / 1000 : 0;
  const pct = Math.round((progress?.fraction ?? 0) * 100);

  const diskSpaceCritical = diskSpace?.overallSeverity === "critical";

  const blockers = useMemo(() => {
    const list: string[] = [];
    if (resolved.clips.length === 0) list.push("Add at least one clip to the timeline.");
    if (!settings.outputPath) list.push("Choose where to save the file.");
    return list;
  }, [resolved.clips.length, settings.outputPath]);

  const busy = phase === "running";
  const isHw = plan
    ? plan.hardware
    : Boolean(caps?.nvencH264 || caps?.videotoolboxH264);
  const isVideoToolbox = plan
    ? plan.encoder.includes("videotoolbox")
    : Boolean(!caps?.nvencH264 && caps?.videotoolboxH264);
  const activeTargetId = matchExportTarget(settings);
  const estimatedSize = formatEstimatedSize(
    resolved.totalDuration,
    settings.bitrateMbps,
    settings.audioBitrateKbps
  );

  const applyTarget = (target: ExportTargetPreset) => {
    patch({
      width: target.width,
      height: target.height,
      bitrateMbps: target.bitrateMbps,
      codec: target.codec,
      preset: target.preset,
    });
  };

  const targetIcon = (id: ExportTargetPreset["id"]) => {
    if (id === "youtube-4k") return <TvIcon className="w-4 h-4 text-cyan-400" />;
    if (id === "youtube-1080p") return <FilmIcon className="w-4 h-4 text-sky-400" />;
    return <ShareIcon className="w-4 h-4 text-violet-400" />;
  };

  const presetCards: {
    id: ExportPreset;
    title: string;
    subtitle: string;
    icon: React.ReactNode;
  }[] = [
    {
      id: "fast",
      title: "Fast",
      subtitle: isVideoToolbox
        ? "VT speed · Quickest"
        : isHw
          ? "p4 · Quickest"
          : "veryfast · Quickest",
      icon: <ZapIcon className="w-4 h-4 text-cyan-400" />,
    },
    {
      id: "balanced",
      title: "Balanced",
      subtitle: isVideoToolbox
        ? "VT balanced · Recommended"
        : isHw
          ? "p4 HQ · Recommended"
          : "fast · Recommended",
      icon: <GaugeIcon className="w-4 h-4 text-sky-400" />,
    },
    {
      id: "quality",
      title: "High quality",
      subtitle: isVideoToolbox
        ? "VT lookahead · Maximum"
        : isHw
          ? "p6 HQ · Maximum"
          : "medium · Maximum",
      icon: <CrownIcon className="w-4 h-4 text-violet-400" />,
    },
  ];

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm grid place-items-center p-6">
      <div
        className="w-[600px] max-h-full overflow-y-auto bg-panel/95 backdrop-blur-xl border border-edge rounded-2xl
                   shadow-[0_25px_70px_-15px_rgba(0,0,0,0.95),0_0_50px_-18px_rgba(34,211,238,0.28)]
                   animate-fade-in-up"
      >
        <div className="h-[2px] w-full bg-gradient-to-r from-cyan-400 via-sky-500 to-violet-500" />

        <div className="flex items-center justify-between px-5 py-3.5 border-b border-edge">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-cyan-400 to-violet-600
                            grid place-items-center text-white shadow-neon-cyan">
              <RocketIcon className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white leading-tight">Export video</h2>
              <p className="text-[11px] text-slate-400">Chunked GPU-accelerated MP4 pipeline</p>
            </div>
          </div>
          <button
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10
                       disabled:opacity-35 disabled:pointer-events-none transition-colors"
            onClick={onClose}
            disabled={busy}
            title={busy ? "Cancel the export first" : "Close"}
          >
            <XIcon className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-4 space-y-4">
          <div>
            <div className="label">Quick export targets</div>
            <div className="grid grid-cols-3 gap-2">
              {EXPORT_TARGETS.map((target) => {
                const active = activeTargetId === target.id;
                const targetSize = formatEstimatedSize(
                  resolved.totalDuration,
                  target.bitrateMbps,
                  settings.audioBitrateKbps
                );
                return (
                  <button
                    key={target.id}
                    type="button"
                    disabled={busy}
                    onClick={() => applyTarget(target)}
                    title={target.description}
                    className={`text-left p-2.5 rounded-xl border transition-all duration-150
                                disabled:opacity-45 disabled:pointer-events-none ${
                                  active
                                    ? "border-cyan-400 bg-gradient-to-br from-cyan-500/15 to-violet-500/15 shadow-neon-cyan text-white"
                                    : "border-edge bg-panelAlt/60 hover:border-slate-600 text-slate-300"
                                }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      {targetIcon(target.id)}
                      {resolved.totalDuration > 0 ? (
                        <span className="text-[10px] font-mono text-cyan-300/90 tabular-nums">
                          {targetSize}
                        </span>
                      ) : active ? (
                        <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,1)]" />
                      ) : null}
                    </div>
                    <div className="text-xs font-semibold leading-tight">{target.label}</div>
                    <div className="text-[10px] text-slate-400 mt-0.5 font-mono">
                      {target.badge}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="label">Save to</div>
            <div className="flex gap-2">
              <input
                readOnly
                value={settings.outputPath}
                placeholder="Choose an output location…"
                className="field flex-1 text-xs truncate font-mono"
              />
              <button
                className="btn text-xs shrink-0"
                onClick={() => void chooseOutput()}
                disabled={busy}
              >
                <FolderIcon className="w-3.5 h-3.5 text-cyan-400" />
                <span>Browse…</span>
              </button>
            </div>
          </div>

          <div>
            <div className="label">Speed / quality preset</div>
            <div className="grid grid-cols-3 gap-2">
              {presetCards.map((card) => {
                const active = settings.preset === card.id;
                return (
                  <button
                    key={card.id}
                    type="button"
                    disabled={busy}
                    onClick={() => patch({ preset: card.id })}
                    className={`text-left p-2.5 rounded-xl border transition-all duration-150
                                disabled:opacity-45 disabled:pointer-events-none ${
                                  active
                                    ? "border-cyan-400 bg-gradient-to-br from-cyan-500/15 to-violet-500/15 shadow-neon-cyan text-white"
                                    : "border-edge bg-panelAlt/60 hover:border-slate-600 text-slate-300"
                                }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      {card.icon}
                      {active && (
                        <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,1)]" />
                      )}
                    </div>
                    <div className="text-xs font-semibold leading-tight">{card.title}</div>
                    <div className="text-[10px] text-slate-400 mt-0.5 font-mono">
                      {card.subtitle}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="text-[11px] text-slate-400">
              <span className="label">Resolution</span>
              <select
                className="field text-xs"
                value={`${settings.width}x${settings.height}`}
                disabled={busy}
                onChange={(e) => {
                  const r = RESOLUTIONS.find(
                    (x) => `${x.width}x${x.height}` === e.target.value
                  );
                  if (r) patch({ width: r.width, height: r.height, bitrateMbps: r.bitrate });
                }}
              >
                {RESOLUTIONS.map((r) => (
                  <option key={r.label} value={`${r.width}x${r.height}`}>
                    {r.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="text-[11px] text-slate-400">
              <span className="label">Frame rate</span>
              <select
                className="field text-xs"
                value={settings.fps}
                disabled={busy}
                onChange={(e) => patch({ fps: Number(e.target.value) })}
              >
                {[24, 25, 30, 50, 60].map((f) => (
                  <option key={f} value={f}>
                    {f} fps
                  </option>
                ))}
              </select>
            </label>

            <label className="text-[11px] text-slate-400">
              <span className="label">Codec</span>
              <select
                className="field text-xs"
                value={settings.codec}
                disabled={busy}
                onChange={(e) => patch({ codec: e.target.value as "h264" | "hevc" })}
              >
                <option value="h264">H.264 — plays everywhere</option>
                <option
                  value="hevc"
                  disabled={caps ? !caps.nvencHevc && !caps.videotoolboxHevc : false}
                >
                  HEVC — smaller file
                </option>
              </select>
            </label>

            <div className="text-[11px] text-slate-400">
              <span className="label">Target bitrate</span>
              <div className="mt-1.5 flex items-center gap-2">
                <input
                  type="range"
                  min={8}
                  max={80}
                  step={1}
                  value={settings.bitrateMbps}
                  disabled={busy}
                  onChange={(e) => patch({ bitrateMbps: Number(e.target.value) })}
                  className="flex-1"
                />
                <span className="px-2 py-0.5 rounded-md bg-[#090c13] border border-edge
                                 text-[11px] font-mono text-cyan-300 tabular-nums w-16 text-center">
                  {settings.bitrateMbps} Mb/s
                </span>
              </div>
            </div>
          </div>

          <div className="rounded-xl bg-panelAlt/50 border border-edge/80 px-3 py-2.5 space-y-2.5">
            <Toggle
              checked={project.settings.normalizeAudio}
              disabled={busy}
              onChange={setNormalizeAudio}
              label="Even out audio — balance quiet speech and loud wind/waterfalls"
            />
            <div className="h-px bg-edge/60" />
            <Toggle
              checked={Boolean(project.settings.blurVerticalBackground)}
              disabled={busy}
              onChange={(v) => setBlurVerticalBackground(v)}
              label="Blurred background fill for vertical phone clips (replaces black bars)"
            />
            <div className="h-px bg-edge/60" />
            <Toggle
              checked={settings.useNvdec}
              disabled={busy}
              onChange={(v) => patch({ useNvdec: v })}
              label="Decode on GPU (NVDEC) — faster on some systems, slower on others"
            />
          </div>

          <div className="rounded-xl bg-[#090c13] border border-edge px-3.5 py-2.5 text-[11px] space-y-1.5">
            <div className="flex justify-between items-center text-slate-400">
              <span>Timeline length</span>
              <span className="font-mono text-slate-200 tabular-nums">
                {formatTime(resolved.totalDuration)}
              </span>
            </div>
            <div
              className="flex justify-between items-center text-slate-400"
              title={`Estimated from ${settings.bitrateMbps} Mb/s video + ${settings.audioBitrateKbps} kb/s audio`}
            >
              <span>Estimated output size</span>
              <span className="font-mono text-cyan-300 font-medium tabular-nums">
                {estimatedSize}
              </span>
            </div>
            {diskSpace && (
              <div className="flex justify-between items-center text-slate-400">
                <span className="inline-flex items-center gap-1">
                  <HardDriveIcon className="w-3 h-3 text-slate-500" />
                  <span>Temp scratch needed</span>
                </span>
                <span className="font-mono text-slate-200 tabular-nums">
                  ~{formatBytes(diskSpace.estimatedTempBytes)}
                </span>
              </div>
            )}
            {diskSpace && (
              <div className="flex justify-between items-center text-slate-400">
                <span>Available space</span>
                <span className="font-mono text-slate-300 tabular-nums">
                  {diskSpace.sameDrive || !diskSpace.outputDrive
                    ? `${diskSpace.tempDrive.label} ${formatBytes(diskSpace.tempDrive.availableBytes)} free`
                    : `Temp ${diskSpace.tempDrive.label} ${formatBytes(diskSpace.tempDrive.availableBytes)} · Save ${diskSpace.outputDrive.label} ${formatBytes(diskSpace.outputDrive.availableBytes)}`}
                </span>
              </div>
            )}
            <div className="flex justify-between items-center text-slate-400">
              <span>Encoder</span>
              {plan ? (
                <span
                  className={`px-2 py-0.5 rounded-full border font-mono text-[10px] font-medium ${
                    plan.hardware
                      ? "bg-emerald-500/10 border-emerald-400/30 text-emerald-300"
                      : "bg-amber-500/10 border-amber-400/30 text-amber-300"
                  }`}
                >
                  {plan.encoder}
                  {plan.hardware ? " (GPU)" : " (CPU)"}
                </span>
              ) : (
                <span className="text-slate-500">…</span>
              )}
            </div>
            {plan && (
              <button
                className="inline-flex items-center gap-1.5 text-cyan-400 hover:text-cyan-300 pt-0.5 transition-colors"
                onClick={() => setShowCommand((v) => !v)}
              >
                <TerminalIcon className="w-3.5 h-3.5" />
                <span>{showCommand ? "Hide" : "Show"} ffmpeg command</span>
              </button>
            )}
            {showCommand && plan && (
              <pre className="mt-1.5 max-h-36 overflow-auto whitespace-pre-wrap break-all
                              rounded-lg bg-black/50 border border-edge p-2.5 font-mono
                              text-[10px] text-slate-400 leading-relaxed">
                {plan.commandPreview}
              </pre>
            )}
          </div>

          {phase === "running" && (
            <div className="rounded-xl bg-panelAlt/70 border border-cyan-400/30 p-3 space-y-2">
              <div className="relative h-2.5 rounded-full bg-[#070a12] border border-edge overflow-hidden">
                <div
                  className="relative h-full rounded-full bg-gradient-to-r from-cyan-400 via-sky-500 to-violet-500
                             shadow-neon-cyan transition-[width] duration-200 overflow-hidden"
                  style={{ width: `${pct}%` }}
                >
                  <div className="absolute inset-0 w-1/2 bg-gradient-to-r from-transparent via-white/35 to-transparent animate-shimmer" />
                </div>
              </div>
              <div className="flex justify-between text-[11px] text-slate-400 font-mono tabular-nums">
                <span>
                  <span className="text-cyan-300 font-semibold">{pct}%</span> ·{" "}
                  {formatTime(progress?.outTime ?? 0)} / {formatTime(resolved.totalDuration)}
                </span>
                <span>
                  {progress?.speed ? `${progress.speed.toFixed(2)}x · ` : ""}
                  {progress?.etaSecs != null
                    ? `${formatEta(progress.etaSecs)} left`
                    : `${formatEta(elapsed)} elapsed`}
                </span>
              </div>
            </div>
          )}

          {phase === "done" && (
            <div className="rounded-xl bg-emerald-500/10 border border-emerald-400/35 shadow-neon-emerald
                            px-3.5 py-2.5 text-xs text-emerald-200 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <CheckCircleIcon className="w-4 h-4 text-emerald-400" />
                <span className="truncate font-medium">Export finished successfully.</span>
              </div>
              <button
                className="shrink-0 inline-flex items-center gap-1 text-emerald-300 hover:text-emerald-200 font-medium"
                onClick={() => finishedPath && void revealItemInDir(finishedPath)}
              >
                <span>Show in Explorer</span>
                <ExternalLinkIcon className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {phase === "error" && error && (
            <div className="rounded-xl bg-rose-500/10 border border-rose-500/40 px-3.5 py-2.5 space-y-1.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-rose-300">
                <AlertCircleIcon className="w-4 h-4 text-rose-400" />
                <span>Export failed</span>
              </div>
              <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-[10px]
                              text-rose-200/85 leading-relaxed">
                {error}
              </pre>
            </div>
          )}

          {phase === "idle" && diskSpace?.message && diskSpace.overallSeverity !== "ok" && (
            <div
              role="alert"
              className={`rounded-xl px-3.5 py-2.5 text-xs flex items-start gap-2.5 border ${
                diskSpace.overallSeverity === "critical"
                  ? "bg-rose-500/10 border-rose-500/45 text-rose-200"
                  : "bg-amber-500/10 border-amber-400/40 text-amber-200"
              }`}
            >
              {diskSpace.overallSeverity === "critical" ? (
                <AlertCircleIcon className="w-4 h-4 text-rose-400 mt-0.5 shrink-0" />
              ) : (
                <AlertTriangleIcon className="w-4 h-4 text-amber-400 mt-0.5 shrink-0" />
              )}
              <div className="space-y-0.5 leading-relaxed">
                <div className="font-semibold">
                  {diskSpace.overallSeverity === "critical"
                    ? "Insufficient disk space"
                    : "Low disk space warning"}
                </div>
                <div className="text-[11px] opacity-90">{diskSpace.message}</div>
              </div>
            </div>
          )}

          {phase === "idle" && blockers.length > 0 && (
            <ul className="text-[11px] text-amber-300/90 space-y-1">
              {blockers.map((b) => (
                <li key={b} className="flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                  <span>{b}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex justify-end gap-2 px-5 py-3.5 border-t border-edge bg-panelAlt/40">
          {busy ? (
            <button
              className="px-4 py-1.5 rounded-lg bg-rose-500/20 border border-rose-500/40
                         hover:bg-rose-500/35 text-xs font-medium text-rose-200 transition-colors"
              onClick={() => void cancel()}
            >
              Cancel export
            </button>
          ) : (
            <>
              <button className="btn-ghost text-xs" onClick={onClose}>
                Close
              </button>
              <button
                className="btn-primary text-xs"
                onClick={() => void start()}
                disabled={resolved.clips.length === 0 || (Boolean(settings.outputPath) && diskSpaceCritical)}
              >
                <RocketIcon className="w-3.5 h-3.5" />
                <span>{phase === "done" ? "Export again" : "Start export"}</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
