import { useCallback, useEffect, useMemo, useRef } from "react";
import { useEditor } from "@/state/projectStore";
import { formatTime } from "@/lib/format";
import { slotIndexAtTime } from "@/lib/timelineSlots";
import { findSplitTarget } from "@/lib/timelineEditing";
import ClipItem from "./ClipItem";
import Ruler from "./Ruler";
import TransitionMarker from "./TransitionMarker";
import MusicStrip from "./MusicStrip";
import { ScissorsIcon, SlidersIcon, ZoomInIcon, ZoomOutIcon } from "../Icons";

const TRACK_HEIGHT = 84;

export default function Timeline() {
  const project = useEditor((s) => s.project);
  const resolved = useEditor((s) => s.resolved);
  const zoom = useEditor((s) => s.zoom);
  const setZoom = useEditor((s) => s.setZoom);
  const playhead = useEditor((s) => s.playhead);
  const setPlayhead = useEditor((s) => s.setPlayhead);
  const selectedClipIds = useEditor((s) => s.selectedClipIds);
  const selectedBoundary = useEditor((s) => s.selectedBoundary);
  const selectClip = useEditor((s) => s.selectClip);
  const selectBoundary = useEditor((s) => s.selectBoundary);
  const clearSelection = useEditor((s) => s.clearSelection);
  const trimClip = useEditor((s) => s.trimClip);
  const moveClip = useEditor((s) => s.moveClip);
  const toggleClipMute = useEditor((s) => s.toggleClipMute);
  const splitClipAtPlayhead = useEditor((s) => s.splitClipAtPlayhead);
  const showToast = useEditor((s) => s.showToast);
  const pushHistory = useEditor((s) => s.pushHistory);

  const scrollRef = useRef<HTMLDivElement>(null);
  const contentWidth = Math.max(600, (resolved.totalDuration + 4) * zoom);

  const mediaById = useMemo(
    () => Object.fromEntries(project.media.map((m) => [m.id, m])),
    [project.media]
  );

  // --- trim dragging -------------------------------------------------------
  const trimRef = useRef<{
    clipId: string;
    edge: "in" | "out";
    startX: number;
    startIn: number;
    startOut: number;
  } | null>(null);

  const startTrim = useCallback(
    (clipId: string, edge: "in" | "out", e: React.MouseEvent) => {
      const clip = project.timeline.find((c) => c.id === clipId);
      if (!clip) return;
      // One history entry for the whole gesture, not one per mouse move.
      pushHistory("Trim clip");
      trimRef.current = {
        clipId,
        edge,
        startX: e.clientX,
        startIn: clip.inPoint,
        startOut: clip.outPoint,
      };
    },
    [project.timeline, pushHistory]
  );

  // --- reorder dragging ----------------------------------------------------
  const moveRef = useRef<{ clipId: string; startX: number; moved: boolean } | null>(null);

  const startMove = useCallback((clipId: string, e: React.MouseEvent) => {
    moveRef.current = { clipId, startX: e.clientX, moved: false };
  }, []);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const trim = trimRef.current;
      if (trim) {
        const delta = (e.clientX - trim.startX) / zoom;
        if (trim.edge === "in") {
          trimClip(trim.clipId, trim.startIn + delta, trim.startOut, true);
        } else {
          trimClip(trim.clipId, trim.startIn, trim.startOut + delta, true);
        }
        return;
      }

      const move = moveRef.current;
      if (move && Math.abs(e.clientX - move.startX) > 6) {
        move.moved = true;
      }
    };

    const onUp = (e: MouseEvent) => {
      const move = moveRef.current;
      if (move?.moved) {
        const rect = scrollRef.current?.getBoundingClientRect();
        const scrollLeft = scrollRef.current?.scrollLeft ?? 0;
        if (rect) {
          const x = e.clientX - rect.left + scrollLeft;
          const time = x / zoom;
          // Drop into whichever slot the cursor is nearest.
          const target = Math.min(
            slotIndexAtTime(resolved.clips, time),
            project.timeline.length - 1
          );
          moveClip(move.clipId, target);
        }
      }
      trimRef.current = null;
      moveRef.current = null;
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [zoom, trimClip, moveClip, resolved.clips, project.timeline.length]);

  // --- drag from the media bin ---------------------------------------------
  const trackRef = useRef<HTMLDivElement>(null);
  const mediaDrag = useEditor((s) => s.mediaDrag);
  const addToTimeline = useEditor((s) => s.addToTimeline);
  const endMediaDrag = useEditor((s) => s.endMediaDrag);
  const resolvedClipsRef = useRef(resolved.clips);
  resolvedClipsRef.current = resolved.clips;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  /** Insertion slot under the pointer, or null when it is not over the track. */
  const slotAt = useCallback((x: number, y: number): number | null => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect) return null;
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null;
    return slotIndexAtTime(resolvedClipsRef.current, (x - rect.left) / zoomRef.current);
  }, []);

  const dragging = mediaDrag !== null;
  useEffect(() => {
    if (!dragging) return;
    const onUp = (e: MouseEvent) => {
      const drag = useEditor.getState().mediaDrag;
      const slot = slotAt(e.clientX, e.clientY);
      if (drag && slot !== null) addToTimeline(drag.mediaIds, slot);
      endMediaDrag();
    };
    window.addEventListener("mouseup", onUp);
    return () => window.removeEventListener("mouseup", onUp);
  }, [dragging, slotAt, addToTimeline, endMediaDrag]);

  const dropSlot = mediaDrag ? slotAt(mediaDrag.x, mediaDrag.y) : null;
  const clips = resolved.clips;
  const dropX =
    dropSlot === null
      ? null
      : (dropSlot < clips.length ? clips[dropSlot].start : (clips[clips.length - 1]?.end ?? 0)) *
        zoom;

  const seekFromEvent = (e: React.MouseEvent) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    setPlayhead(Math.min(resolved.totalDuration, Math.max(0, x / zoom)));
  };

  const onWheel = (e: React.WheelEvent) => {
    if (!e.ctrlKey) return;
    setZoom(zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
  };

  const canSplit = useMemo(
    () => findSplitTarget(project, resolved, selectedClipIds, playhead) !== null,
    [project, resolved, selectedClipIds, playhead]
  );

  const handleSplit = () => {
    if (splitClipAtPlayhead()) {
      showToast("info", `Split clip at ${formatTime(playhead)}.`);
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#080a10]">
      <div className="flex items-center gap-3 px-3.5 py-1.5 border-b border-edge bg-panel/90 shrink-0">
        <div className="flex items-center gap-1.5">
          <SlidersIcon className="w-3.5 h-3.5 text-cyan-400" />
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            Timeline
          </span>
        </div>
        <span className="px-2 py-0.5 rounded-full bg-panelAlt border border-edge text-[11px] font-mono text-slate-300 tabular-nums">
          {project.timeline.length} clip{project.timeline.length === 1 ? "" : "s"} ·{" "}
          <span className="text-cyan-300">{formatTime(resolved.totalDuration)}</span>
        </span>
        <button
          type="button"
          className="btn text-xs py-1 px-2.5 shrink-0"
          disabled={!canSplit}
          onClick={handleSplit}
          title={
            canSplit
              ? "Split clip at playhead (S)"
              : "Move the playhead at least 0.1s inside a clip to split (S)"
          }
        >
          <ScissorsIcon className="w-3.5 h-3.5 text-cyan-400" />
          <span>Split</span>
          <kbd className="hidden sm:inline-block ml-0.5 px-1 py-0 rounded bg-[#090c13] border border-edge text-[10px] font-mono text-slate-400">
            S
          </kbd>
        </button>
        <div className="flex-1" />
        <div className="hidden sm:flex items-center gap-1 text-[10px] text-slate-500">
          <kbd className="px-1.5 py-0.5 rounded bg-panelAlt border border-edge font-mono text-slate-400">
            Ctrl+Scroll
          </kbd>
          <span>zoom</span>
        </div>
        <ZoomOutIcon className="w-3.5 h-3.5 text-slate-500" />
        <input
          type="range"
          min={4}
          max={200}
          step={1}
          value={zoom}
          onChange={(e) => setZoom(Number(e.target.value))}
          className="w-28"
        />
        <ZoomInIcon className="w-3.5 h-3.5 text-slate-500" />
      </div>

      <div
        ref={scrollRef}
        className="flex-1 overflow-x-auto overflow-y-hidden min-h-0 studio-grid"
        onWheel={onWheel}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) clearSelection();
        }}
      >
        <div style={{ width: contentWidth }} className="relative pb-2.5">
          <div onMouseDown={seekFromEvent} className="cursor-pointer">
            <Ruler duration={resolved.totalDuration} zoom={zoom} width={contentWidth} />
          </div>

          <div
            ref={trackRef}
            className="relative mt-2.5 mx-0"
            style={{ height: TRACK_HEIGHT }}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) {
                clearSelection();
                seekFromEvent(e);
              }
            }}
          >
            {project.timeline.length === 0 && (
              <div className="absolute inset-0 mx-3 rounded-xl border border-dashed border-edge/80
                              bg-panelAlt/25 grid place-items-center text-slate-500 text-xs">
                Drag clips here from the Media Bin to start building your video.
              </div>
            )}

            {dropX !== null && (
              <div
                className="absolute top-0 bottom-0 w-0.5 bg-cyan-400 shadow-[0_0_12px_rgba(34,211,238,0.95)]
                           z-50 pointer-events-none"
                style={{ left: dropX }}
              >
                <div className="w-2.5 h-2.5 -ml-[4px] -mt-1 bg-cyan-300 rotate-45 rounded-[1px] shadow-[0_0_8px_rgba(34,211,238,1)]" />
                <div className="w-2.5 h-2.5 -ml-[4px] absolute -bottom-1 bg-cyan-300 rotate-45 rounded-[1px] shadow-[0_0_8px_rgba(34,211,238,1)]" />
              </div>
            )}

            {resolved.clips.map((layout, i) => {
              const clip = project.timeline[i];
              if (!clip) return null;
              return (
                <ClipItem
                  key={clip.id}
                  clip={clip}
                  media={mediaById[clip.mediaId]}
                  layout={layout}
                  zoom={zoom}
                  selected={selectedClipIds.includes(clip.id)}
                  onSelect={(additive) => selectClip(clip.id, additive)}
                  onStartTrim={(edge, e) => startTrim(clip.id, edge, e)}
                  onStartMove={(e) => startMove(clip.id, e)}
                  onToggleMute={() => toggleClipMute(clip.id)}
                />
              );
            })}

            {resolved.boundaries.map((b) => {
              const next = resolved.clips[b.index + 1];
              if (!next) return null;
              return (
                <TransitionMarker
                  key={b.afterClipId}
                  boundary={b}
                  next={next}
                  zoom={zoom}
                  selected={selectedBoundary === b.index}
                  onSelect={() => selectBoundary(b.index)}
                />
              );
            })}
          </div>

          <MusicStrip
            music={project.music}
            totalDuration={resolved.totalDuration}
            zoom={zoom}
          />

          {/* Playhead spans the ruler and both tracks. */}
          <div
            className="absolute top-0 bottom-0 w-[1.5px] bg-rose-500 shadow-neon-rose pointer-events-none z-40"
            style={{ left: playhead * zoom }}
          >
            <div className="w-3 h-3 -ml-[5.25px] bg-rose-500 rotate-45 rounded-[2px] border border-rose-200/80 shadow-neon-rose" />
          </div>
        </div>
      </div>
    </div>
  );
}
