import { useEditor } from "@/state/projectStore";
import { formatTime } from "@/lib/format";
import { canSplitClipAt } from "@/lib/timelineEditing";
import { normalizeSlideTheme } from "@/lib/visual";
import { SLIDE_THEME_LIST } from "@/types/project";
import { FilmIcon, ImageIcon, ScissorsIcon, SlideIcon, TrashIcon } from "../Icons";
import { NumberField, Row, Section, Toggle } from "./fields";

export default function ClipInspector() {
  const project = useEditor((s) => s.project);
  const resolved = useEditor((s) => s.resolved);
  const playhead = useEditor((s) => s.playhead);
  const selectedClipIds = useEditor((s) => s.selectedClipIds);
  const trimClip = useEditor((s) => s.trimClip);
  const toggleClipMute = useEditor((s) => s.toggleClipMute);
  const toggleClipKenBurns = useEditor((s) => s.toggleClipKenBurns);
  const setClipDuration = useEditor((s) => s.setClipDuration);
  const updateClipSlide = useEditor((s) => s.updateClipSlide);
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

  if (clip.slide) {
    const slide = clip.slide;
    const activeTheme = normalizeSlideTheme(slide.theme);
    return (
      <Section
        title="Slide"
        icon={<SlideIcon className="w-3.5 h-3.5 text-sky-400" />}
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
        <label className="block space-y-1">
          <span className="text-[11px] text-slate-400">Title</span>
          <input
            type="text"
            className="field py-1.5 px-2 text-xs"
            value={slide.title}
            placeholder="Slide title…"
            onChange={(e) => updateClipSlide(clip.id, { title: e.target.value })}
          />
        </label>

        <label className="block space-y-1">
          <span className="text-[11px] text-slate-400">Subtitle</span>
          <textarea
            rows={2}
            className="field py-1.5 px-2 text-xs resize-none"
            value={slide.subtitle}
            placeholder="Optional subtitle…"
            onChange={(e) => updateClipSlide(clip.id, { subtitle: e.target.value })}
          />
        </label>

        <div className="space-y-1">
          <span className="text-[11px] text-slate-400">Background</span>
          <div className="grid grid-cols-2 gap-1.5">
            {SLIDE_THEME_LIST.map((t) => {
              const active = activeTheme === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => updateClipSlide(clip.id, { theme: t.id })}
                  className={`flex items-center gap-1.5 px-2 py-1.5 rounded-lg border text-[11px] font-medium transition-all ${
                    active
                      ? "border-cyan-400 bg-cyan-500/10 text-white shadow-neon-cyan"
                      : "border-edge bg-panelAlt/60 text-slate-300 hover:border-slate-600"
                  }`}
                >
                  <span
                    className="w-3.5 h-3.5 rounded shrink-0 ring-1 ring-white/20"
                    style={{ background: t.gradientCss }}
                  />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <Row label="Duration">
          <NumberField
            value={length}
            min={0.5}
            max={300}
            step={0.5}
            onChange={(v) => setClipDuration(clip.id, v)}
            suffix="s"
          />
        </Row>
        <Row label="Fade in">
          <NumberField
            value={slide.fadeIn}
            min={0}
            max={length / 2}
            step={0.1}
            onChange={(v) => updateClipSlide(clip.id, { fadeIn: v })}
            suffix="s"
          />
        </Row>
        <Row label="Fade out">
          <NumberField
            value={slide.fadeOut}
            min={0}
            max={length / 2}
            step={0.1}
            onChange={(v) => updateClipSlide(clip.id, { fadeOut: v })}
            suffix="s"
          />
        </Row>
        {layout && (
          <Row label="Starts at">
            <span className="text-xs font-mono text-slate-400 tabular-nums">
              {formatTime(layout.start)}
            </span>
          </Row>
        )}
      </Section>
    );
  }

  if (media?.kind === "image") {
    return (
      <Section
        title="Photo"
        icon={<ImageIcon className="w-3.5 h-3.5 text-violet-400" />}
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
          <div className="text-xs font-medium text-slate-100 truncate" title={media.path}>
            {media.fileName}
          </div>
          <div className="text-[10px] font-mono text-slate-400">
            {media.width}×{media.height} · Still photo
          </div>
        </div>

        <Row label="Duration">
          <NumberField
            value={length}
            min={0.5}
            max={300}
            step={0.5}
            onChange={(v) => setClipDuration(clip.id, v)}
            suffix="s"
          />
        </Row>
        {layout && (
          <Row label="Starts at">
            <span className="text-xs font-mono text-slate-400 tabular-nums">
              {formatTime(layout.start)}
            </span>
          </Row>
        )}

        <Toggle
          checked={Boolean(clip.kenBurns)}
          onChange={() => toggleClipKenBurns(clip.id)}
          label="Ken Burns slow zoom (1.0× → 1.08×)"
        />
      </Section>
    );
  }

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
