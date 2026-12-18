import { useEditor } from "@/state/projectStore";
import { formatTime } from "@/lib/format";
import { CpuChipIcon, InfoIcon, SlidersIcon } from "../Icons";
import ClipInspector from "./ClipInspector";
import TransitionInspector from "./TransitionInspector";
import MusicInspector from "./MusicInspector";
import { Section, Toggle } from "./fields";

export default function Inspector() {
  const caps = useEditor((s) => s.caps);
  const settings = useEditor((s) => s.project.settings);
  const setBlurVerticalBackground = useEditor((s) => s.setBlurVerticalBackground);
  const resolved = useEditor((s) => s.resolved);
  const setNormalizeAudio = useEditor((s) => s.setNormalizeAudio);
  const hasSelection = useEditor(
    (s) => s.selectedClipIds.length > 0 || s.selectedBoundary !== null
  );

  return (
    <div className="h-full overflow-y-auto">
      <ClipInspector />
      <TransitionInspector />

      {!hasSelection && (
        <Section
          title="Selection"
          icon={<SlidersIcon className="w-3.5 h-3.5 text-slate-400" />}
        >
          <div className="rounded-xl bg-panelAlt/50 border border-edge/80 p-3 flex gap-2.5 items-start">
            <InfoIcon className="w-4 h-4 text-cyan-400/80 mt-0.5" />
            <p className="text-[11px] text-slate-400 leading-relaxed">
              Click a clip to trim or mute it, or click any boundary between two clips to override
              that transition.
            </p>
          </div>
        </Section>
      )}

      <MusicInspector />

      <Section
        title="Project"
        icon={<CpuChipIcon className="w-3.5 h-3.5 text-cyan-400" />}
      >
        <div className="grid grid-cols-2 gap-1.5">
          <div className="rounded-lg bg-panelAlt/70 border border-edge/80 px-2.5 py-1.5">
            <div className="text-[10px] uppercase tracking-wider text-slate-400">Resolution</div>
            <div className="text-xs font-mono text-slate-200 tabular-nums">
              {settings.width}×{settings.height}
            </div>
          </div>
          <div className="rounded-lg bg-panelAlt/70 border border-edge/80 px-2.5 py-1.5">
            <div className="text-[10px] uppercase tracking-wider text-slate-400">Frame rate</div>
            <div className="text-xs font-mono text-slate-200 tabular-nums">{settings.fps} fps</div>
          </div>
          <div className="rounded-lg bg-panelAlt/70 border border-edge/80 px-2.5 py-1.5">
            <div className="text-[10px] uppercase tracking-wider text-slate-400">Clips</div>
            <div className="text-xs font-mono text-slate-200 tabular-nums">
              {resolved.clips.length}
            </div>
          </div>
          <div className="rounded-lg bg-panelAlt/70 border border-edge/80 px-2.5 py-1.5">
            <div className="text-[10px] uppercase tracking-wider text-slate-400">Length</div>
            <div className="text-xs font-mono text-cyan-300 tabular-nums">
              {formatTime(resolved.totalDuration)}
            </div>
          </div>
        </div>

        <div className="rounded-xl bg-panelAlt/50 border border-edge/80 px-2.5 py-2">
          <Toggle
            checked={settings.normalizeAudio}
            onChange={setNormalizeAudio}
            label="Even out audio"
          />
          <p className="text-[10px] text-slate-400 mt-1 leading-snug">
            Auto-level quiet voices and loud wind or waterfalls on export.
          </p>
        </div>

        <div className="rounded-xl bg-panelAlt/50 border border-edge/80 px-2.5 py-2">
          <Toggle
            checked={Boolean(settings.blurVerticalBackground)}
            onChange={(v) => setBlurVerticalBackground(v)}
            label="Blur background on vertical clips"
          />
        </div>

        <div
          className={`rounded-xl border px-2.5 py-2 flex items-center gap-2 text-[11px] ${
            caps
              ? caps.nvencH264 || caps.videotoolboxH264
                ? "bg-emerald-500/10 border-emerald-400/30 text-emerald-300"
                : "bg-amber-500/10 border-amber-400/30 text-amber-300"
              : "bg-panelAlt/60 border-edge text-slate-400"
          }`}
        >
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              caps
                ? caps.nvencH264 || caps.videotoolboxH264
                  ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]"
                  : "bg-amber-400"
                : "bg-slate-500 animate-pulse"
            }`}
          />
          <span className="font-medium">
            {caps
              ? caps.nvencH264
                ? "GPU encoding ready (NVENC)"
                : caps.videotoolboxH264
                  ? "GPU encoding ready (VideoToolbox)"
                  : "Software encoding (CPU) — slower"
              : "Checking encoder…"}
          </span>
        </div>

        {caps?.nvencError && (
          <div className="text-[10px] text-slate-400 leading-snug">{caps.nvencError}</div>
        )}
      </Section>
    </div>
  );
}
