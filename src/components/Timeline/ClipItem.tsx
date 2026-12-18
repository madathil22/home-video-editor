import { convertFileSrc } from "@tauri-apps/api/core";
import { formatTime } from "@/lib/format";
import { normalizeSlideTheme } from "@/lib/visual";
import { SLIDE_THEMES, type Clip, type MediaItem, type ResolvedClip } from "@/types/project";
import { ImageIcon, SlideIcon, Volume2Icon, VolumeXIcon } from "../Icons";

export default function ClipItem({
  clip,
  media,
  layout,
  zoom,
  selected,
  onSelect,
  onStartTrim,
  onStartMove,
  onToggleMute,
}: {
  clip: Clip;
  media: MediaItem | undefined;
  layout: ResolvedClip;
  zoom: number;
  selected: boolean;
  onSelect: (additive: boolean) => void;
  onStartTrim: (edge: "in" | "out", e: React.MouseEvent) => void;
  onStartMove: (e: React.MouseEvent) => void;
  onToggleMute: () => void;
}) {
  const width = Math.max(2, layout.duration * zoom);
  const narrow = width < 90;
  const slide = clip.slide ?? null;
  const isImage = !slide && media?.kind === "image";
  const slideTheme = slide ? SLIDE_THEMES[normalizeSlideTheme(slide.theme)] : null;
  const label = slide
    ? slide.title || slide.subtitle || "Untitled slide"
    : (media?.fileName ?? "missing");
  const tooltip = slide
    ? `Slide: ${label}\n${formatTime(layout.duration)}`
    : media
      ? `${media.fileName}${isImage ? " (Photo)" : ""}\n${formatTime(layout.duration)}`
      : "Missing media";

  return (
    <div
      className={`group absolute top-0 h-full rounded-lg overflow-hidden border transition-all duration-150 ${
        selected
          ? "border-cyan-400 shadow-neon-cyan ring-1 ring-cyan-400/50 z-20"
          : "border-slate-700/70 hover:border-cyan-400/50 z-10"
      }`}
      style={{ left: layout.start * zoom, width }}
      onMouseDown={(e) => {
        // Trim handles and mute buttons manage their own interactions.
        if ((e.target as HTMLElement).closest("[data-handle]")) return;
        onSelect(e.ctrlKey || e.metaKey || e.shiftKey);
        onStartMove(e);
      }}
      title={tooltip}
    >
      <div
        className="absolute inset-0 bg-panelAlt"
        style={slideTheme ? { background: slideTheme.gradientCss } : undefined}
      >
        {!slide && media?.thumbnailPath && (
          <img
            src={convertFileSrc(media.thumbnailPath)}
            className="w-full h-full object-cover opacity-55 group-hover:opacity-65 transition-opacity"
            alt=""
            draggable={false}
          />
        )}
      </div>

      <div className="absolute inset-0 bg-gradient-to-b from-slate-950/35 via-transparent to-slate-950/85" />
      <div
        className={`absolute inset-x-0 top-0 h-[2px] ${
          slide
            ? ""
            : isImage
              ? "bg-gradient-to-r from-violet-400 via-fuchsia-400 to-cyan-400"
              : "bg-gradient-to-r from-cyan-400 via-sky-400 to-violet-500"
        } ${selected ? "opacity-100" : "opacity-60 group-hover:opacity-95"}`}
        style={slideTheme ? { backgroundColor: slideTheme.accentHex } : undefined}
      />

      {!narrow && (
        <div className="absolute inset-x-0 top-1 px-2 flex items-center gap-1">
          {slide && <SlideIcon className="w-3 h-3 text-sky-300 shrink-0" />}
          {isImage && <ImageIcon className="w-3 h-3 text-violet-300 shrink-0" />}
          <span className="truncate text-[11px] font-medium text-slate-100 drop-shadow">
            {label}
          </span>
        </div>
      )}

      <div className="absolute inset-x-0 bottom-1 px-1.5 flex items-center justify-between gap-1">
        <div className="flex items-center gap-1 min-w-0">
          <span className="px-1.5 py-0.5 rounded bg-black/75 text-[10px] font-mono text-slate-200 tabular-nums">
            {formatTime(layout.duration)}
          </span>
          {!slide && !isImage && (clip.speed ?? 1) !== 1 && (
            <span
              className="px-1.5 py-0.5 rounded bg-cyan-800/90 border border-cyan-400/40
                         text-[10px] font-mono font-semibold text-white tabular-nums"
              title={`Playback speed ${clip.speed}×`}
            >
              {clip.speed}×
            </span>
          )}
        </div>
        {!narrow && slide && (
          <span className="px-1.5 py-0.5 rounded bg-black/75 text-[10px] font-semibold uppercase tracking-wider text-sky-300">
            Slide
          </span>
        )}
        {!narrow && isImage && (
          <span className="px-1.5 py-0.5 rounded bg-black/75 text-[10px] font-semibold uppercase tracking-wider text-violet-300">
            {clip.kenBurns ? "Zoom" : "Photo"}
          </span>
        )}
        {!narrow && !slide && !isImage && (
          <button
            data-handle="mute"
            className={`p-1.5 rounded bg-black/75 transition-colors ${
              clip.muted
                ? "text-rose-400 hover:text-rose-300"
                : media?.hasAudio
                  ? "text-slate-300 hover:text-cyan-300"
                  : "text-slate-400"
            }`}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onToggleMute();
            }}
            aria-label={
              clip.muted
                ? "Unmute clip audio"
                : media?.hasAudio
                  ? "Mute clip audio"
                  : "No audio stream"
            }
            title={
              clip.muted
                ? "Clip audio is muted"
                : media?.hasAudio
                  ? "Mute this clip's audio"
                  : "No audio stream"
            }
          >
            {clip.muted || !media?.hasAudio ? (
              <VolumeXIcon className="w-3 h-3" />
            ) : (
              <Volume2Icon className="w-3 h-3" />
            )}
          </button>
        )}
      </div>

      {/* Trim handles */}
      <div
        data-handle="in"
        className="group/handle absolute left-0 top-0 h-full w-4 cursor-ew-resize
                   hover:bg-cyan-400/25 active:bg-cyan-400/40 flex items-center justify-start pl-1 transition-colors"
        onMouseDown={(e) => {
          e.stopPropagation();
          onStartTrim("in", e);
        }}
        title="Drag to trim the start"
      >
        <span className="w-0.5 h-6 rounded-full bg-white/30 group-hover/handle:bg-cyan-300 transition-colors" />
      </div>
      <div
        data-handle="out"
        className="group/handle absolute right-0 top-0 h-full w-4 cursor-ew-resize
                   hover:bg-cyan-400/25 active:bg-cyan-400/40 flex items-center justify-end pr-1 transition-colors"
        onMouseDown={(e) => {
          e.stopPropagation();
          onStartTrim("out", e);
        }}
        title="Drag to trim the end"
      >
        <span className="w-0.5 h-6 rounded-full bg-white/30 group-hover/handle:bg-cyan-300 transition-colors" />
      </div>
    </div>
  );
}
