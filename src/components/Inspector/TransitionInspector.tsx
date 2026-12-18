import { useEditor } from "@/state/projectStore";
import { CURATED_TRANSITIONS } from "@/types/project";
import { RotateCcwIcon, WandIcon } from "../Icons";
import { NumberField, Row, Section, Toggle } from "./fields";

export default function TransitionInspector() {
  const project = useEditor((s) => s.project);
  const resolved = useEditor((s) => s.resolved);
  const caps = useEditor((s) => s.caps);
  const index = useEditor((s) => s.selectedBoundary);
  const setBoundaryOverride = useEditor((s) => s.setBoundaryOverride);
  const clearBoundaryOverride = useEditor((s) => s.clearBoundaryOverride);

  if (index === null) return null;
  const boundary = resolved.boundaries[index];
  if (!boundary) return null;

  const override = project.transitionOverrides.find((o) => o.afterClipId === boundary.afterClipId);
  const def = project.defaultTransition;

  const kind = override?.kind ?? def.kind;
  const duration = override?.duration ?? def.duration;
  const enabled = override?.enabled ?? def.enabled;

  const all = caps?.transitions?.length ? caps.transitions : [...CURATED_TRANSITIONS];
  const options = [
    ...CURATED_TRANSITIONS.filter((t) => all.includes(t)),
    ...all.filter((t) => !CURATED_TRANSITIONS.includes(t as never)).sort(),
  ];

  return (
    <Section
      title={`Boundary ${index + 1}`}
      icon={<WandIcon className="w-3.5 h-3.5 text-violet-400" />}
      action={
        override ? (
          <button
            className="inline-flex items-center gap-1 text-[11px] text-cyan-400 hover:text-cyan-300 transition-colors"
            onClick={() => clearBoundaryOverride(boundary.afterClipId)}
          >
            <RotateCcwIcon className="w-3 h-3" />
            <span>Use default</span>
          </button>
        ) : (
          <span className="px-1.5 py-0.5 rounded bg-panelAlt text-[10px] text-slate-400">
            default
          </span>
        )
      }
    >
      <Toggle
        checked={!enabled}
        onChange={(v) => setBoundaryOverride(boundary.afterClipId, { enabled: !v })}
        label="Hard cut here"
      />

      {enabled && (
        <>
          <Row label="Transition">
            <select
              className="field py-1 px-2 text-xs"
              value={kind}
              onChange={(e) => setBoundaryOverride(boundary.afterClipId, { kind: e.target.value })}
            >
              {options.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </Row>

          <Row label="Duration">
            <NumberField
              value={duration}
              min={0.2}
              max={4}
              step={0.1}
              suffix="s"
              onChange={(v) => setBoundaryOverride(boundary.afterClipId, { duration: v })}
            />
          </Row>
        </>
      )}

      {boundary.demotedToCut && (
        <p className="rounded-lg bg-amber-500/10 border border-amber-400/30 px-2.5 py-1.5 text-[11px] text-amber-300 leading-snug">
          These clips are too short for a transition, so this boundary exports as a hard cut.
        </p>
      )}
      {boundary.clamped && !boundary.demotedToCut && (
        <p className="rounded-lg bg-amber-500/10 border border-amber-400/30 px-2.5 py-1.5 text-[11px] text-amber-300 leading-snug">
          Shortened to {boundary.transition?.duration.toFixed(2)}s so it fits between these clips.
        </p>
      )}
    </Section>
  );
}
