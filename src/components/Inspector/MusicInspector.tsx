import { useEditor } from "@/state/projectStore";
import { formatTime } from "@/lib/format";
import { chooseMusic } from "@/lib/music";
import { MusicIcon, TrashIcon } from "../Icons";
import { NumberField, Row, Section, Slider, Toggle } from "./fields";

export default function MusicInspector() {
  const music = useEditor((s) => s.project.music);
  const total = useEditor((s) => s.resolved.totalDuration);
  const updateMusic = useEditor((s) => s.updateMusic);
  const setMusic = useEditor((s) => s.setMusic);

  if (!music) {
    return (
      <Section
        title="Background music"
        icon={<MusicIcon className="w-3.5 h-3.5 text-emerald-400" />}
      >
        <button
          className="btn w-full text-xs border-emerald-500/30 hover:border-emerald-400/55"
          onClick={() => void chooseMusic()}
        >
          <MusicIcon className="w-3.5 h-3.5 text-emerald-400" />
          <span>Choose a track…</span>
        </button>
      </Section>
    );
  }

  const available = Math.max(0, music.duration - music.startOffset);
  const short = !music.loopToFit && available < total - 0.05;

  return (
    <Section
      title="Background music"
      icon={<MusicIcon className="w-3.5 h-3.5 text-emerald-400" />}
      action={
        <button
          className="inline-flex items-center gap-1 text-[11px] text-rose-400 hover:text-rose-300 transition-colors"
          onClick={() => setMusic(null)}
        >
          <TrashIcon className="w-3 h-3" />
          <span>Remove</span>
        </button>
      }
    >
      <div className="rounded-lg bg-emerald-500/[0.08] border border-emerald-400/25 px-2.5 py-2 space-y-0.5">
        <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-200 truncate" title={music.path}>
          <MusicIcon className="w-3.5 h-3.5 text-emerald-400" />
          <span className="truncate">{music.fileName}</span>
        </div>
        <div className="text-[10px] font-mono text-emerald-300/70">
          {formatTime(music.duration)} · timeline {formatTime(total)}
        </div>
      </div>

      <Row label="Volume">
        <Slider
          value={music.volume}
          min={0}
          max={1}
          step={0.01}
          onChange={(v) => updateMusic({ volume: v })}
        />
        <span className="w-10 text-right text-xs font-mono text-cyan-300 tabular-nums">
          {Math.round(music.volume * 100)}%
        </span>
      </Row>

      <Row label="Fade in">
        <NumberField
          value={music.fadeIn}
          min={0}
          max={30}
          step={0.5}
          suffix="s"
          onChange={(v) => updateMusic({ fadeIn: Math.max(0, v) })}
        />
      </Row>
      <Row label="Fade out">
        <NumberField
          value={music.fadeOut}
          min={0}
          max={30}
          step={0.5}
          suffix="s"
          onChange={(v) => updateMusic({ fadeOut: Math.max(0, v) })}
        />
      </Row>
      <Row label="Start at">
        <NumberField
          value={music.startOffset}
          min={0}
          max={Math.max(0, music.duration - 1)}
          step={0.5}
          suffix="s"
          onChange={(v) => updateMusic({ startOffset: Math.max(0, v) })}
        />
      </Row>

      <Toggle
        checked={music.loopToFit}
        onChange={(v) => updateMusic({ loopToFit: v })}
        label="Loop to fill the timeline"
      />

      <Toggle
        checked={music.duckMusic}
        onChange={(v) => updateMusic({ duckMusic: v })}
        label="Duck under clip audio"
      />

      {short && (
        <p className="rounded-lg bg-amber-500/10 border border-amber-400/30 px-2.5 py-1.5 text-[11px] text-amber-300 leading-snug">
          The track runs out {formatTime(total - available)} before the video ends. Turn on looping
          or pick a longer track.
        </p>
      )}
    </Section>
  );
}
