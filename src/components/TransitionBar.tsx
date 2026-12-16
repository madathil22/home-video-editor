import { useMemo, useState } from "react";
import { useEditor } from "@/state/projectStore";
import { CURATED_TRANSITIONS } from "@/types/project";
import { RotateCcwIcon, ScissorsIcon, ShuffleIcon, SparklesIcon, WandIcon } from "./Icons";

export default function TransitionBar() {
  const project = useEditor((s) => s.project);
  const resolved = useEditor((s) => s.resolved);
  const caps = useEditor((s) => s.caps);
  const applyToAll = useEditor((s) => s.applyTransitionToAll);
  const randomizeTransitions = useEditor((s) => s.randomizeTransitions);
  const setEnabled = useEditor((s) => s.setTransitionsEnabled);
  const clearAllOverrides = useEditor((s) => s.clearAllOverrides);
  const showToast = useEditor((s) => s.showToast);

  const [kind, setKind] = useState(project.defaultTransition.kind);
  const [duration, setDuration] = useState(project.defaultTransition.duration);
  const [showAll, setShowAll] = useState(false);

  const boundaryCount = Math.max(0, project.timeline.length - 1);
  const overrideCount = project.transitionOverrides.length;
  const clampedCount = resolved.clampedCount;
  const cutCount = resolved.boundaries.filter((b) => b.demotedToCut).length;

  // The curated list first, then anything else the bundled ffmpeg reports.
  const options = useMemo(() => {
    const all = caps?.transitions ?? [];
    const curated = CURATED_TRANSITIONS.filter((t) => all.length === 0 || all.includes(t));
    if (!showAll) return curated;
    const rest = all.filter((t) => !curated.includes(t as never)).sort();
    return [...curated, ...rest];
  }, [caps, showAll]);

  const disabled = boundaryCount === 0;

  return (
    <div className="flex items-center gap-2.5 px-3.5 py-2 border-y border-edge bg-panel/90 backdrop-blur-md shrink-0">
      <div className="flex items-center gap-1.5 shrink-0">
        <WandIcon className="w-3.5 h-3.5 text-violet-400" />
        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
          Transitions
        </span>
      </div>

      <select
        className="field w-36 text-xs py-1"
        value={kind}
        disabled={disabled}
        onChange={(e) => setKind(e.target.value)}
      >
        {options.map((t) => (
          <option key={t} value={t}>
            {t}
          </option>
        ))}
      </select>

      <label
        className={`flex items-center gap-1.5 px-2 py-1 rounded-lg border text-[11px] cursor-pointer
                    transition-colors shrink-0 ${
                      showAll
                        ? "bg-violet-500/15 border-violet-400/40 text-violet-200"
                        : "bg-panelAlt/60 border-edge text-slate-400 hover:text-slate-200"
                    }`}
      >
        <input
          type="checkbox"
          checked={showAll}
          onChange={(e) => setShowAll(e.target.checked)}
          className="sr-only"
        />
        <span>all {caps?.transitions.length ? `(${caps.transitions.length})` : ""}</span>
      </label>

      <div className="flex items-center gap-2 shrink-0">
        <input
          type="range"
          min={0.2}
          max={3}
          step={0.1}
          value={duration}
          disabled={disabled}
          onChange={(e) => setDuration(Number(e.target.value))}
          className="w-28"
        />
        <span className="px-2 py-0.5 rounded-md bg-[#090c13] border border-edge text-[11px]
                         font-mono text-cyan-300 tabular-nums w-12 text-center">
          {duration.toFixed(1)}s
        </span>
      </div>

      <button
        className="btn-primary text-xs py-1 shrink-0"
        disabled={disabled}
        onClick={() => {
          applyToAll(kind, duration);
          showToast(
            "info",
            `Applied ${kind} to ${boundaryCount} transition${boundaryCount === 1 ? "" : "s"}.`
          );
        }}
        title={
          overrideCount > 0
            ? `Applies to all ${boundaryCount} boundaries and clears ${overrideCount} custom override${
                overrideCount === 1 ? "" : "s"
              }`
            : `Applies to all ${boundaryCount} boundaries`
        }
      >
        <SparklesIcon className="w-3.5 h-3.5" />
        <span>Apply to all</span>
      </button>

      <button
        className="btn text-xs py-1 shrink-0"
        disabled={disabled || options.length === 0}
        onClick={() => {
          const count = randomizeTransitions([...options], duration);
          if (count > 0) {
            showToast(
              "info",
              `Randomized ${count} transition${count === 1 ? "" : "s"} using ${
                showAll ? `all ${options.length}` : `${options.length} curated`
              } styles.`
            );
          }
        }}
        title={`Assign a different transition from the ${
          showAll ? `full (${options.length})` : `curated (${options.length})`
        } list to each boundary without back-to-back repeats`}
      >
        <ShuffleIcon className="w-3.5 h-3.5 text-violet-400" />
        <span>Randomize</span>
      </button>

      <button
        className="btn text-xs py-1 shrink-0"
        disabled={disabled}
        onClick={() => setEnabled(!project.defaultTransition.enabled)}
        title="Switch every boundary between transitions and hard cuts"
      >
        {project.defaultTransition.enabled ? (
          <>
            <ScissorsIcon className="w-3.5 h-3.5 text-slate-400" />
            <span>Use hard cuts</span>
          </>
        ) : (
          <>
            <WandIcon className="w-3.5 h-3.5 text-cyan-400" />
            <span>Use transitions</span>
          </>
        )}
      </button>

      {overrideCount > 0 && (
        <button
          className="btn text-xs py-1 shrink-0"
          onClick={clearAllOverrides}
          title="Remove per-boundary customisations and go back to a single uniform transition"
        >
          <RotateCcwIcon className="w-3.5 h-3.5 text-amber-400" />
          <span>Reset {overrideCount} custom</span>
        </button>
      )}

      <div className="flex-1" />

      {/* Clamping is expected with short clips, so it is reported quietly here
          rather than blocking the bulk action with a dialog. */}
      {clampedCount > 0 && (
        <span
          className="px-2.5 py-0.5 rounded-full bg-amber-500/10 border border-amber-400/30
                     text-[11px] text-amber-300 shrink-0"
          title={`${clampedCount} transition${
            clampedCount === 1 ? " was" : "s were"
          } shortened to fit between short clips.${
            cutCount > 0 ? ` ${cutCount} became a hard cut.` : ""
          }`}
        >
          {clampedCount} shortened
          {cutCount > 0 && `, ${cutCount} cut`}
        </span>
      )}
    </div>
  );
}
