import { useEditor } from "@/state/projectStore";
import { formatTime } from "@/lib/format";
import { CLIP_SPEEDS } from "@/types/project";
import { FilmIcon, RotateCwIcon, TrashIcon } from "../Icons";
import { NumberField, Row, Section, Slider, Toggle } from "./fields";

export default function ClipInspector() {
  const project = useEditor((s) => s.project);
  const resolved = useEditor((s) => s.resolved);
  const selectedClipIds = useEditor((s) => s.selectedClipIds);
  const trimClip = useEditor((s) => s.trimClip);
  const toggleClipMute = useEditor((s) => s.toggleClipMute);
  const setClipVolume = useEditor((s) => s.setClipVolume);
  const rotateClip = useEditor((s) => s.rotateClip);
  const setClipSpeed = useEditor((s) => s.setClipSpeed);
  const pushHistory = useEditor((s) => s.pushHistory);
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
  const speed = clip.speed || 1;
  const volume = clip.volume ?? 1;
  const rotation = clip.rotation ?? 0;
  const length = layout?.duration ?? (clip.outPoint - clip.inPoint) / speed;
  const audioDisabled = clip.muted || !media?.hasAudio;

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

      <Row label="Speed">
        <div className="grid grid-cols-4 gap-1 flex-1" role="group" aria-label="Clip speed">
          {CLIP_SPEEDS.map((preset) => {
            const active = speed === preset;
            return (
              <button
                key={preset}
                type="button"
                onClick={() => setClipSpeed(clip.id, preset)}
                className={`py-1 rounded-md text-[11px] font-mono font-medium border transition-all ${
                  active
                    ? "bg-gradient-to-r from-cyan-500/25 to-violet-500/25 border-cyan-400/70 text-cyan-200 shadow-neon-cyan"
                    : "bg-panelAlt/70 border-edge text-slate-400 hover:text-slate-200 hover:border-slate-600"
                }`}
              >
                {preset}×
              </button>
            );
          })}
        </div>
      </Row>

      <Row label="Rotation">
        <button
          type="button"
          className="btn py-1 px-2.5 text-xs"
          onClick={() => rotateClip(clip.id)}
          title="Rotate clip 90° clockwise"
        >
          <RotateCwIcon className="w-3.5 h-3.5 text-cyan-400" />
          <span>Rotate 90°</span>
        </button>
        <span
          className={`px-2 py-0.5 rounded-md border font-mono text-[11px] tabular-nums ${
            rotation !== 0
              ? "bg-cyan-500/15 border-cyan-400/40 text-cyan-300"
              : "bg-panelAlt/70 border-edge text-slate-400"
          }`}
        >
          {rotation}°
        </span>
      </Row>

      <Row label="Volume">
        <Slider
          value={volume}
          min={0}
          max={2}
          step={0.01}
          disabled={audioDisabled}
          onStart={pushHistory}
          onChange={(v) => setClipVolume(clip.id, v, true)}
        />
        <button
          type="button"
          disabled={audioDisabled}
          onClick={() => setClipVolume(clip.id, 1)}
          title="Click to reset volume to 100%"
          className="w-11 text-right text-xs font-mono text-cyan-300 tabular-nums hover:text-cyan-200
                     disabled:opacity-40 disabled:pointer-events-none"
        >
          {Math.round(volume * 100)}%
        </button>
      </Row>

      <Toggle
        checked={clip.muted}
        onChange={() => toggleClipMute(clip.id)}
        label={media?.hasAudio ? "Mute this clip's audio" : "No audio track in this clip"}
      />
    </Section>
  );
}
