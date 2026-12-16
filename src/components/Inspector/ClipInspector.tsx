import { useEditor } from "@/state/projectStore";
import { formatTime } from "@/lib/format";
import { canSplitClipAt } from "@/lib/timelineEditing";
import { FilmIcon, ScissorsIcon, TrashIcon } from "../Icons";
import { NumberField, Row, Section, Toggle } from "./fields";

export default function ClipInspector() {
  const project = useEditor((s) => s.project);
  const resolved = useEditor((s) => s.resolved);
  const playhead = useEditor((s) => s.playhead);
  const selectedClipIds = useEditor((s) => s.selectedClipIds);
  const trimClip = useEditor((s) => s.trimClip);
  const toggleClipMute = useEditor((s) => s.toggleClipMute);
  const splitClip = useEditor((s) => s.splitClip);
  const showToast = useEditor((s) => s.showToast);
  const deleteSelectedClips = useEditor((s) => s.deleteSelectedClips);

  if (selectedClipIds.length === 0) return null;

  if (selectedClipIds.length > 1) {
    return (
      <Section
        title={`${selectedClipIds.length} clips selected`}
        icon={<FilmIcon className="w-3.5 h-3.5 text-cyan-400" />}
      >
        <button
          className="w-full inline-flex items-center justify-center gap-1.5 text-xs font-medium
                     px-3 py-1.5 rounded-lg bg-rose-500/15 border border-rose-500/35 text-rose-300
                     hover:bg-rose-500/25 hover:text-rose-200 transition-colors"
          onClick={deleteSelectedClips}
        >
          <TrashIcon className="w-3.5 h-3.5" />
          <span>Delete {selectedClipIds.length} clips</span>
        </button>
      </Section>
    );
  }

  const clip = project.timeline.find((c) => c.id === selectedClipIds[0]);
  if (!clip) return null;
  const media = project.media.find((m) => m.id === clip.mediaId);
  const index = project.timeline.indexOf(clip);
  const layout = resolved.clips[index];
  const length = clip.outPoint - clip.inPoint;
  const canSplitHere = canSplitClipAt(clip, layout, playhead);

  return (
    <Section
      title="Clip"
      icon={<FilmIcon className="w-3.5 h-3.5 text-cyan-400" />}
      action={
        <button
          className="inline-flex items-center gap-1 text-[11px] text-rose-400 hover:text-rose-300 transition-colors"
          onClick={deleteSelectedClips}
        >
          <TrashIcon className="w-3 h-3" />
          <span>Delete</span>
        </button>
      }
    >
      <div className="rounded-lg bg-panelAlt/65 border border-edge/80 px-2.5 py-2 space-y-0.5">
        <div className="text-xs font-medium text-slate-100 truncate" title={media?.path}>
          {media?.fileName ?? "Missing file"}
        </div>
        <div className="text-[10px] font-mono text-slate-400">
          {media ? `${media.width}×${media.height} · ${media.fps.toFixed(2)} fps · ` : ""}
          src {formatTime(media?.duration ?? 0)}
        </div>
      </div>

      <Row label="In">
        <NumberField
          value={clip.inPoint}
          min={0}
          max={media?.duration}
          onChange={(v) => trimClip(clip.id, v, clip.outPoint)}
          suffix="s"
        />
      </Row>
      <Row label="Out">
        <NumberField
          value={clip.outPoint}
          min={0}
          max={media?.duration}
          onChange={(v) => trimClip(clip.id, clip.inPoint, v)}
          suffix="s"
        />
      </Row>
      <Row label="Length">
        <span className="text-xs font-mono text-cyan-300 tabular-nums">{formatTime(length)}</span>
      </Row>
      {layout && (
        <Row label="Starts at">
          <span className="text-xs font-mono text-slate-400 tabular-nums">
            {formatTime(layout.start)}
          </span>
        </Row>
      )}

      <Toggle
        checked={clip.muted}
        onChange={() => toggleClipMute(clip.id)}
        label={media?.hasAudio ? "Mute this clip's audio" : "No audio track in this clip"}
      />

      <button
        type="button"
        className="btn w-full text-xs py-1.5"
        disabled={!canSplitHere}
        onClick={() => {
          if (splitClip(clip.id, playhead)) {
            showToast("info", `Split clip at ${formatTime(playhead)}.`);
          }
        }}
        title={
          canSplitHere
            ? `Split this clip at ${formatTime(playhead)} (S)`
            : "Move the playhead at least 0.1s inside this clip to split"
        }
      >
        <ScissorsIcon className="w-3.5 h-3.5 text-cyan-400" />
        <span>Split at playhead</span>
        <kbd className="ml-auto px-1.5 py-0 rounded bg-[#090c13] border border-edge text-[10px] font-mono text-slate-400">
          S
        </kbd>
      </button>
    </Section>
  );
}
