import { formatTime } from "@/lib/format";
import { chooseMusic } from "@/lib/music";
import type { MusicTrack } from "@/types/project";
import { MusicIcon } from "../Icons";

// Subtle repeating SVG waveform bars for the background music lane.
const WAVEFORM_BG = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='48' height='24' viewBox='0 0 48 24'%3E%3Crect x='2' y='10' width='2' height='14' rx='1' fill='rgba(52,211,153,0.42)'/%3E%3Crect x='7' y='5' width='2' height='19' rx='1' fill='rgba(52,211,153,0.42)'/%3E%3Crect x='12' y='13' width='2' height='11' rx='1' fill='rgba(52,211,153,0.42)'/%3E%3Crect x='17' y='3' width='2' height='21' rx='1' fill='rgba(52,211,153,0.42)'/%3E%3Crect x='22' y='8' width='2' height='16' rx='1' fill='rgba(52,211,153,0.42)'/%3E%3Crect x='27' y='12' width='2' height='12' rx='1' fill='rgba(52,211,153,0.42)'/%3E%3Crect x='32' y='6' width='2' height='18' rx='1' fill='rgba(52,211,153,0.42)'/%3E%3Crect x='37' y='14' width='2' height='10' rx='1' fill='rgba(52,211,153,0.42)'/%3E%3Crect x='42' y='4' width='2' height='20' rx='1' fill='rgba(52,211,153,0.42)'/%3E%3C/svg%3E")`;

export default function MusicStrip({
  music,
  totalDuration,
  zoom,
}: {
  music: MusicTrack | null;
  totalDuration: number;
  zoom: number;
}) {
  if (!music) {
    return (
      <div className="mt-2 h-9 px-0">
        <button
          className="h-full w-72 rounded-lg border border-dashed border-emerald-500/35
                     bg-emerald-500/[0.04] hover:bg-emerald-500/10 hover:border-emerald-400/65
                     text-[11px] font-medium text-emerald-300/80 hover:text-emerald-200
                     inline-flex items-center justify-center gap-1.5 transition-all"
          onClick={() => void chooseMusic()}
        >
          <MusicIcon className="w-3.5 h-3.5" />
          <span>Add background music</span>
        </button>
      </div>
    );
  }

  const available = Math.max(0, music.duration - music.startOffset);
  const covered = music.loopToFit ? totalDuration : Math.min(available, totalDuration);
  const short = !music.loopToFit && available < totalDuration - 0.05;

  return (
    <div className="mt-2 h-9 relative">
      <div
        className="absolute top-0 h-full rounded-lg bg-gradient-to-r from-emerald-950/90 via-teal-950/80 to-emerald-950/90
                   border border-emerald-400/45 shadow-neon-emerald overflow-hidden"
        style={{ width: Math.max(2, covered * zoom) }}
        title={`${music.fileName} · ${formatTime(music.duration)}`}
      >
        {/* Volume is drawn as the filled waveform portion of the lane. */}
        <div
          className="absolute bottom-0 inset-x-0 bg-emerald-500/20"
          style={{
            height: `${Math.min(1, music.volume * 2) * 100}%`,
            backgroundImage: WAVEFORM_BG,
            backgroundRepeat: "repeat-x",
            backgroundPosition: "bottom left",
          }}
        />
        {music.fadeIn > 0 && (
          <div
            className="absolute top-0 left-0 h-full bg-gradient-to-r from-[#080a10] to-transparent"
            style={{ width: music.fadeIn * zoom }}
          />
        )}
        {music.fadeOut > 0 && (
          <div
            className="absolute top-0 right-0 h-full bg-gradient-to-l from-[#080a10] to-transparent"
            style={{ width: music.fadeOut * zoom }}
          />
        )}
        <div className="absolute left-2 top-1/2 -translate-y-1/2 flex items-center gap-1.5
                        px-2 py-0.5 rounded-full bg-black/55 backdrop-blur-sm border border-emerald-400/25
                        text-[11px] font-medium text-emerald-100 max-w-[calc(100%-16px)]">
          <MusicIcon className="w-3 h-3 text-emerald-400" />
          <span className="truncate">{music.fileName}</span>
        </div>
      </div>

      {short && (
        <div
          className="absolute top-1/2 -translate-y-1/2 px-2 py-0.5 rounded-full bg-amber-500/10
                     border border-amber-400/30 text-[10px] text-amber-300 whitespace-nowrap"
          style={{ left: covered * zoom + 8 }}
        >
          music ends here — enable loop to fill
        </div>
      )}
    </div>
  );
}
