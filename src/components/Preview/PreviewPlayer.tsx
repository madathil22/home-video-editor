import { useCallback, useEffect, useMemo, useRef } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useEditor } from "@/state/projectStore";
import {
  kenBurnsScaleAt,
  normalizeSlideTheme,
  shouldBlurVertical,
  slideOpacityAt,
} from "@/lib/visual";
import { SLIDE_THEMES, type ClipRotation, type SlideConfig } from "@/types/project";
import { FilmIcon } from "../Icons";
import TransportControls from "./TransportControls";

/** How far a video may drift from the timeline clock before we re-seek it. */
const DRIFT_TOLERANCE = 0.25;
/** Start loading the following clip this many seconds before it is needed. */
const PRELOAD_LEAD = 3;

interface VideoSlot {
  clipIndex: number;
  opacity: number;
  /** Source time to show, in the media's own timebase. */
  mediaTime: number;
  src: string;
  muted: boolean;
  hasAudio: boolean;
  volume: number;
  rotation: ClipRotation;
  speed: number;
  blurBg: boolean;
}

/**
 * Rotate a video element and, for 90°/270° turns, scale it so the rotated frame
 * still fits inside the stage instead of clipping at the top and bottom.
 */
function applyVideoRotation(el: HTMLVideoElement, rotation: ClipRotation) {
  if (rotation === 0) {
    el.style.transform = "";
    return;
  }
  if (rotation === 90 || rotation === 270) {
    const cw = el.clientWidth;
    const ch = el.clientHeight;
    const vw = el.videoWidth;
    const vh = el.videoHeight;
    if (cw > 0 && ch > 0 && vw > 0 && vh > 0) {
      const contain = Math.min(cw / vw, ch / vh);
      const dw = vw * contain;
      const dh = vh * contain;
      const fit = Math.min(cw / dh, ch / dw);
      el.style.transform = `rotate(${rotation}deg) scale(${fit.toFixed(4)})`;
      return;
    }
  }
  el.style.transform = `rotate(${rotation}deg)`;
}

type OverlayLayer =
  | {
      kind: "slide";
      clipId: string;
      clipIndex: number;
      opacity: number;
      slide: SlideConfig;
    }
  | {
      kind: "image";
      clipId: string;
      clipIndex: number;
      opacity: number;
      src: string;
      scale: number;
      blurBg: boolean;
      rotation: ClipRotation;
    };

export default function PreviewPlayer() {
  const project = useEditor((s) => s.project);
  const resolved = useEditor((s) => s.resolved);
  const playhead = useEditor((s) => s.playhead);
  const isPlaying = useEditor((s) => s.isPlaying);
  const setPlayhead = useEditor((s) => s.setPlayhead);
  const setPlaying = useEditor((s) => s.setPlaying);

  const videoA = useRef<HTMLVideoElement>(null);
  const videoB = useRef<HTMLVideoElement>(null);
  const bgVideoA = useRef<HTMLVideoElement>(null);
  const bgVideoB = useRef<HTMLVideoElement>(null);
  const musicRef = useRef<HTMLAudioElement>(null);
  const loadedSrc = useRef<[string, string]>(["", ""]);
  const loadedBgSrc = useRef<[string, string]>(["", ""]);

  const mediaById = useMemo(
    () => Object.fromEntries(project.media.map((m) => [m.id, m])),
    [project.media]
  );

  const sourceFor = useCallback(
    (mediaId: string): string | null => {
      const m = mediaById[mediaId];
      if (!m) return null;
      // Proxies are the whole point of the preview path; only fall back to the
      // 4K original while the proxy is still being built.
      return convertFileSrc(m.proxyPath ?? m.path);
    },
    [mediaById]
  );

  const isClipActiveAt = useCallback(
    (t: number, start: number, end: number, index: number) => {
      if (t >= start && t < end) return true;
      // Keep the final clip visible when parked exactly at the end of the timeline.
      return (
        resolved.totalDuration > 0 &&
        index === resolved.clips.length - 1 &&
        Math.abs(t - resolved.totalDuration) < 1e-4 &&
        end >= resolved.totalDuration - 1e-4
      );
    },
    [resolved.clips.length, resolved.totalDuration]
  );

  /**
   * Work out what each of the two video elements should be showing right now.
   * Clips alternate between the elements by index parity, so a hard cut is a
   * handoff to an element that already has the right file loaded.
   */
  const planVideoSlots = useCallback(
    (t: number): VideoSlot[] => {
      const slots: VideoSlot[] = [];
      resolved.clips.forEach((layout, i) => {
        if (!isClipActiveAt(t, layout.start, layout.end, i)) return;
        const clip = project.timeline[i];
        if (!clip || clip.slide) return;
        const media = mediaById[clip.mediaId];
        if (!media || media.kind === "image") return;
        const src = sourceFor(clip.mediaId);
        if (!src) return;

        // Inside an overlap the incoming clip fades up over the outgoing one.
        const boundary = resolved.boundaries[i - 1];
        let opacity = 1;
        if (boundary?.transition) {
          const p = (t - layout.start) / boundary.transition.duration;
          if (p < 1) opacity = Math.max(0, Math.min(1, p));
        }

        const speed = clip.speed || 1;
        const rotation = clip.rotation ?? 0;
        const localTime = Math.max(0, Math.min(layout.duration, t - layout.start));
        slots.push({
          clipIndex: i,
          opacity,
          mediaTime: clip.inPoint + localTime * speed,
          src,
          muted: clip.muted,
          hasAudio: Boolean(media.hasAudio),
          volume: clip.volume ?? 1,
          rotation,
          speed,
          blurBg: shouldBlurVertical(media, project.settings, rotation),
        });
      });
      return slots;
    },
    [resolved, project.timeline, project.settings, mediaById, sourceFor, isClipActiveAt]
  );

  /** Active non-video visual layers (slides and still photos) at the playhead. */
  const overlayLayers = useMemo<OverlayLayer[]>(() => {
    const layers: OverlayLayer[] = [];
    resolved.clips.forEach((layout, i) => {
      if (!isClipActiveAt(playhead, layout.start, layout.end, i)) return;
      const clip = project.timeline[i];
      if (!clip) return;

      const boundary = resolved.boundaries[i - 1];
      let transOpacity = 1;
      if (boundary?.transition) {
        const p = (playhead - layout.start) / boundary.transition.duration;
        if (p < 1) transOpacity = Math.max(0, Math.min(1, p));
      }

      const localTime = Math.max(0, Math.min(layout.duration, playhead - layout.start));

      if (clip.slide) {
        const fadeOpacity = slideOpacityAt(
          localTime,
          layout.duration,
          clip.slide.fadeIn,
          clip.slide.fadeOut
        );
        layers.push({
          kind: "slide",
          clipId: clip.id,
          clipIndex: i,
          opacity: transOpacity * fadeOpacity,
          slide: clip.slide,
        });
        return;
      }

      const media = mediaById[clip.mediaId];
      if (!media || media.kind !== "image") return;
      const src = sourceFor(clip.mediaId);
      if (!src) return;

      const rotation = clip.rotation ?? 0;
      layers.push({
        kind: "image",
        clipId: clip.id,
        clipIndex: i,
        opacity: transOpacity,
        src,
        scale: kenBurnsScaleAt(localTime, layout.duration, Boolean(clip.kenBurns)),
        blurBg: shouldBlurVertical(media, project.settings, rotation),
        rotation,
      });
    });
    return layers;
  }, [playhead, resolved, project.timeline, project.settings, mediaById, sourceFor, isClipActiveAt]);

  const syncMusic = useCallback(
    (t: number, playing: boolean, slots: VideoSlot[]) => {
      const el = musicRef.current;
      const music = project.music;
      if (!el) return;
      if (!music) {
        if (!el.paused) el.pause();
        return;
      }

      const total = resolved.totalDuration;
      const fadeIn = music.fadeIn > 0 ? Math.min(1, t / music.fadeIn) : 1;
      const remaining = total - t;
      const fadeOut = music.fadeOut > 0 ? Math.min(1, Math.max(0, remaining / music.fadeOut)) : 1;
      const hasActiveClipAudio = slots.some((s) => !s.muted && s.hasAudio && s.volume > 0);
      const duckGain = music.duckMusic && hasActiveClipAudio ? 0.35 : 1;
      el.volume = Math.max(0, Math.min(1, music.volume * fadeIn * fadeOut * duckGain));

      const want = music.startOffset + t;
      const source = music.loopToFit ? want % Math.max(0.1, music.duration) : want;

      if (source >= music.duration) {
        if (!el.paused) el.pause();
        return;
      }

      if (playing) {
        if (Math.abs(el.currentTime - source) > DRIFT_TOLERANCE) el.currentTime = source;
        if (el.paused) void el.play().catch(() => {});
      } else {
        if (!el.paused) el.pause();
        if (Math.abs(el.currentTime - source) > 0.05) el.currentTime = source;
      }
    },
    [project.music, resolved.totalDuration]
  );

  const sync = useCallback(
    (t: number, playing: boolean) => {
      const els = [videoA.current, videoB.current];
      const bgEls = [bgVideoA.current, bgVideoB.current];
      const slots = planVideoSlots(t);

      const used = new Set<number>();
      const usedBg = new Set<number>();

      for (const slot of slots) {
        const slotIdx = slot.clipIndex % 2;
        const el = els[slotIdx];
        if (!el) continue;
        used.add(slotIdx);

        if (loadedSrc.current[slotIdx] !== slot.src) {
          loadedSrc.current[slotIdx] = slot.src;
          el.src = slot.src;
        }

        el.style.opacity = String(slot.opacity);
        el.style.zIndex = String(10 + slot.clipIndex * 2 + 1);
        applyVideoRotation(el, slot.rotation);
        el.muted = slot.muted || slot.volume <= 0;
        el.volume = Math.max(0, Math.min(1, slot.opacity * slot.volume));
        if (el.playbackRate !== slot.speed) {
          el.playbackRate = slot.speed;
        }

        const driftTol = DRIFT_TOLERANCE * Math.max(1, slot.speed);
        const pausedTol = 0.02 * Math.max(1, slot.speed);

        if (playing) {
          if (Math.abs(el.currentTime - slot.mediaTime) > driftTol) {
            el.currentTime = slot.mediaTime;
          }
          if (el.paused) void el.play().catch(() => {});
        } else {
          if (!el.paused) el.pause();
          if (Math.abs(el.currentTime - slot.mediaTime) > pausedTol) {
            el.currentTime = slot.mediaTime;
          }
        }

        const bgEl = bgEls[slotIdx];
        if (bgEl && slot.blurBg) {
          usedBg.add(slotIdx);
          if (loadedBgSrc.current[slotIdx] !== slot.src) {
            loadedBgSrc.current[slotIdx] = slot.src;
            bgEl.src = slot.src;
          }
          bgEl.style.opacity = String(slot.opacity);
          bgEl.style.zIndex = String(10 + slot.clipIndex * 2);
          bgEl.style.transform = slot.rotation ? `rotate(${slot.rotation}deg) scale(1.12)` : "";
          bgEl.muted = true;
          if (bgEl.playbackRate !== slot.speed) {
            bgEl.playbackRate = slot.speed;
          }

          if (playing) {
            if (Math.abs(bgEl.currentTime - slot.mediaTime) > driftTol) {
              bgEl.currentTime = slot.mediaTime;
            }
            if (bgEl.paused) void bgEl.play().catch(() => {});
          } else {
            if (!bgEl.paused) bgEl.pause();
            if (Math.abs(bgEl.currentTime - slot.mediaTime) > pausedTol) {
              bgEl.currentTime = slot.mediaTime;
            }
          }
        }
      }

      // Whichever element is idle gets the next video clip queued up, so a cut
      // does not stall on a fresh disk load.
      const nextIndex = resolved.clips.findIndex((c, idx) => {
        if (c.start <= t) return false;
        const clip = project.timeline[idx];
        if (!clip || clip.slide) return false;
        const m = mediaById[clip.mediaId];
        return Boolean(m && m.kind !== "image");
      });
      if (nextIndex >= 0 && resolved.clips[nextIndex].start - t < PRELOAD_LEAD) {
        const slotIdx = nextIndex % 2;
        if (!used.has(slotIdx)) {
          const clip = project.timeline[nextIndex];
          const src = clip ? sourceFor(clip.mediaId) : null;
          const el = els[slotIdx];
          if (el && src) {
            if (loadedSrc.current[slotIdx] !== src) {
              loadedSrc.current[slotIdx] = src;
              el.src = src;
              el.currentTime = clip.inPoint;
            }
            el.style.opacity = "0";
            applyVideoRotation(el, clip.rotation ?? 0);
            if (!el.paused) el.pause();
          }
        }
      }

      for (let i = 0; i < els.length; i++) {
        const el = els[i];
        if (el && !used.has(i)) {
          el.style.opacity = "0";
          el.style.transform = "";
          if (!el.paused) el.pause();
        }
        const bgEl = bgEls[i];
        if (bgEl && !usedBg.has(i)) {
          bgEl.style.opacity = "0";
          bgEl.style.transform = "";
          if (!bgEl.paused) bgEl.pause();
        }
      }

      syncMusic(t, playing, slots);
    },
    [planVideoSlots, resolved.clips, project.timeline, mediaById, sourceFor, syncMusic]
  );

  // Playback clock. Driving the timeline from our own clock rather than from a
  // video element keeps the video elements, photos, slides, music, and
  // playhead agreeing through transitions where two clips are on screen at once.
  useEffect(() => {
    if (!isPlaying) return;
    let raf = 0;
    let last = performance.now();

    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      const next = useEditor.getState().playhead + dt;
      if (next >= resolved.totalDuration) {
        setPlayhead(resolved.totalDuration);
        setPlaying(false);
        return;
      }
      setPlayhead(next);
      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying, resolved.totalDuration, setPlayhead, setPlaying]);

  useEffect(() => {
    sync(playhead, isPlaying);
  }, [playhead, isPlaying, sync]);

  // Pause everything when the timeline empties out.
  useEffect(() => {
    if (resolved.clips.length === 0 && isPlaying) setPlaying(false);
  }, [resolved.clips.length, isPlaying, setPlaying]);

  return (
    <div className="flex flex-col h-full min-h-0 bg-canvas/75 relative">
      <div className="flex-1 min-h-0 p-3.5 relative">
        {/* The stage fills the pane and clips letterbox/fill inside it. */}
        <div className="relative w-full h-full rounded-xl bg-black border border-white/10
                        shadow-[0_20px_50px_-12px_rgba(0,0,0,0.95),0_0_40px_-15px_rgba(34,211,238,0.2)]
                        overflow-hidden">
          {/* Blurred backdrop videos for vertical/narrow video clips */}
          <video
            ref={bgVideoA}
            className="absolute inset-0 w-full h-full object-cover scale-110 blur-2xl brightness-75 transition-none pointer-events-none"
            style={{ opacity: 0 }}
            preload="auto"
            playsInline
            muted
          />
          <video
            ref={bgVideoB}
            className="absolute inset-0 w-full h-full object-cover scale-110 blur-2xl brightness-75 transition-none pointer-events-none"
            style={{ opacity: 0 }}
            preload="auto"
            playsInline
            muted
          />

          {/* Sharp foreground videos */}
          <video
            ref={videoA}
            className="absolute inset-0 w-full h-full object-contain transition-none"
            style={{ opacity: 0 }}
            preload="auto"
            playsInline
            onLoadedMetadata={() =>
              sync(useEditor.getState().playhead, useEditor.getState().isPlaying)
            }
          />
          <video
            ref={videoB}
            className="absolute inset-0 w-full h-full object-contain transition-none"
            style={{ opacity: 0 }}
            preload="auto"
            playsInline
            onLoadedMetadata={() =>
              sync(useEditor.getState().playhead, useEditor.getState().isPlaying)
            }
          />

          {/* Photo & Slide layers */}
          {overlayLayers.map((layer) => {
            if (layer.kind === "slide") {
              const theme = SLIDE_THEMES[normalizeSlideTheme(layer.slide.theme)];
              return (
                <div
                  key={layer.clipId}
                  className="absolute inset-0 flex flex-col items-center justify-center text-center px-12 select-none pointer-events-none"
                  style={{
                    zIndex: 10 + layer.clipIndex * 2 + 1,
                    opacity: layer.opacity,
                    background: theme.gradientCss,
                  }}
                >
                  {layer.slide.title.trim() && (
                    <div
                      className="text-3xl md:text-4xl font-bold tracking-tight whitespace-pre-line leading-tight max-w-3xl"
                      style={{ color: theme.titleHex }}
                    >
                      {layer.slide.title}
                    </div>
                  )}
                  <div
                    className="w-20 h-1 rounded-full my-4 opacity-85"
                    style={{ backgroundColor: theme.accentHex }}
                  />
                  {layer.slide.subtitle.trim() && (
                    <div
                      className="text-base md:text-lg font-medium whitespace-pre-line leading-relaxed max-w-2xl opacity-90"
                      style={{ color: theme.subtitleHex }}
                    >
                      {layer.slide.subtitle}
                    </div>
                  )}
                </div>
              );
            }

            const rot = layer.rotation ? `rotate(${layer.rotation}deg) ` : "";
            return (
              <div
                key={layer.clipId}
                className="absolute inset-0 overflow-hidden bg-black pointer-events-none"
                style={{
                  zIndex: 10 + layer.clipIndex * 2 + 1,
                  opacity: layer.opacity,
                }}
              >
                {layer.blurBg && (
                  <img
                    src={layer.src}
                    alt=""
                    className="absolute inset-0 w-full h-full object-cover blur-2xl brightness-75"
                    style={{ transform: `${rot}scale(${(layer.scale * 1.12).toFixed(4)})` }}
                  />
                )}
                <img
                  src={layer.src}
                  alt=""
                  className="absolute inset-0 w-full h-full object-contain"
                  style={{ transform: `${rot}scale(${layer.scale.toFixed(4)})` }}
                />
              </div>
            );
          })}

          {resolved.clips.length > 0 && (
            <div className="pointer-events-none absolute top-3 left-3 z-[200] flex items-center gap-2
                            px-2.5 py-1 rounded-full bg-panel/75 backdrop-blur-md border border-white/10
                            text-[10px] font-mono text-slate-300">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  isPlaying
                    ? "bg-rose-500 shadow-neon-rose animate-pulse"
                    : "bg-cyan-400/70"
                }`}
              />
              <span>
                {project.settings.width}×{project.settings.height} · {project.settings.fps}fps
              </span>
              {project.settings.blurVerticalBackground && (
                <span className="text-cyan-300">· Blur Fill</span>
              )}
            </div>
          )}

          {resolved.clips.length === 0 && (
            <div className="absolute inset-0 studio-grid grid place-items-center">
              <div className="flex flex-col items-center gap-2.5 text-center px-6">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-cyan-500/20 to-violet-500/20
                                border border-cyan-400/30 shadow-neon-cyan grid place-items-center text-cyan-300">
                  <FilmIcon className="w-6 h-6" />
                </div>
                <div className="text-sm font-medium text-slate-200">Your stage is ready</div>
                <div className="text-xs text-slate-500">
                  Drag clips or photos from the Media Bin, or add a Title Slide to get started
                </div>
              </div>
            </div>
          )}
          <audio
            ref={musicRef}
            src={project.music ? convertFileSrc(project.music.path) : undefined}
            preload="auto"
          />
        </div>
      </div>
      <TransportControls />
    </div>
  );
}
