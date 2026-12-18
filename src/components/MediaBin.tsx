import { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useEditor } from "@/state/projectStore";
import { formatTime } from "@/lib/format";
import { importPaths, pickVideoFiles, pickVideoFolder } from "@/lib/import";
import {
  CalendarSortIcon,
  FilePlusIcon,
  FilmIcon,
  FolderPlusIcon,
  ImageIcon,
  LayersPlusIcon,
  SlideIcon,
  XIcon,
} from "./Icons";
import SlideModal from "./SlideModal";

const DRAG_THRESHOLD_PX = 6;

export default function MediaBin() {
  const media = useEditor((s) => s.project.media);
  const proxyStatus = useEditor((s) => s.proxyStatus);
  const addToTimeline = useEditor((s) => s.addToTimeline);
  const removeMedia = useEditor((s) => s.removeMedia);
  const sortMediaByDate = useEditor((s) => s.sortMediaByDate);
  const showToast = useEditor((s) => s.showToast);
  const timeline = useEditor((s) => s.project.timeline);
  const selectedMediaIds = useEditor((s) => s.selectedMediaIds);
  const selectMedia = useEditor((s) => s.selectMedia);
  const clearMediaSelection = useEditor((s) => s.clearMediaSelection);
  const mediaDrag = useEditor((s) => s.mediaDrag);
  const [showSlideModal, setShowSlideModal] = useState(false);

  const usedCount = (mediaId: string) => timeline.filter((c) => c.mediaId === mediaId).length;

  // A press only becomes a drag after the pointer travels a few pixels, so
  // clicks and double-clicks keep working.
  const pressRef = useRef<{ x: number; y: number; ids: string[] } | null>(null);

  const onCardMouseDown = (e: React.MouseEvent, id: string) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    const state = useEditor.getState();
    const selected = state.selectedMediaIds.includes(id);
    const wanted = new Set(selected ? state.selectedMediaIds : [id]);
    const ids = state.project.media
      .filter((m) => wanted.has(m.id) && state.proxyStatus[m.id] !== "error")
      .map((m) => m.id);
    pressRef.current = ids.length > 0 ? { x: e.clientX, y: e.clientY, ids } : null;
  };

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const state = useEditor.getState();
      if (state.mediaDrag) {
        state.updateMediaDrag(e.clientX, e.clientY);
        return;
      }
      const press = pressRef.current;
      if (
        press &&
        Math.hypot(e.clientX - press.x, e.clientY - press.y) > DRAG_THRESHOLD_PX
      ) {
        pressRef.current = null;
        state.beginMediaDrag(press.ids, e.clientX, e.clientY);
      }
    };
    const onUp = () => {
      pressRef.current = null;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        pressRef.current = null;
        useEditor.getState().endMediaDrag();
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const dragThumb = mediaDrag
    ? media.find((m) => m.id === mediaDrag.mediaIds[0])?.thumbnailPath
    : null;

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="px-3 py-2.5 border-b border-edge flex items-center justify-between shrink-0">
        <div className="flex items-center gap-1.5">
          <FilmIcon className="w-3.5 h-3.5 text-cyan-400" />
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            Media Bin
          </span>
        </div>
        {media.length > 0 && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-medium
                         bg-panelAlt/80 border border-edge text-slate-300 hover:text-white
                         hover:border-cyan-400/50 hover:bg-slate-800/80
                         disabled:opacity-35 disabled:pointer-events-none transition-colors"
              disabled={media.length < 2}
              onClick={() => {
                const changed = sortMediaByDate();
                showToast(
                  "info",
                  changed
                    ? `Sorted ${media.length} clips by date recorded.`
                    : "Clips are already sorted by date recorded."
                );
              }}
              title="Sort clips chronologically by date recorded"
            >
              <CalendarSortIcon className="w-3 h-3 text-cyan-400" />
              <span>Date</span>
            </button>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold
                             bg-cyan-500/15 text-cyan-300 border border-cyan-400/30">
              {media.length}
            </span>
          </div>
        )}
      </div>

      <div className="p-2.5 space-y-1.5 shrink-0">
        <div className="flex gap-1.5">
          <button
            className="btn flex-1 text-xs py-1.5"
            onClick={() => void pickVideoFiles().then(importPaths)}
            title="Import video clips or photos"
          >
            <FilePlusIcon className="w-3.5 h-3.5 text-cyan-400" />
            <span>Add files</span>
          </button>
          <button
            className="btn flex-1 text-xs py-1.5"
            onClick={() => void pickVideoFolder().then(importPaths)}
            title="Import all videos and photos from a folder"
          >
            <FolderPlusIcon className="w-3.5 h-3.5 text-violet-400" />
            <span>Add folder</span>
          </button>
        </div>
        <button
          className="btn w-full text-xs py-1.5"
          onClick={() => setShowSlideModal(true)}
          title="Insert a title screen, chapter divider, or ending credits slide"
        >
          <SlideIcon className="w-3.5 h-3.5 text-sky-400" />
          <span>Add Slide</span>
        </button>
      </div>

      {media.length > 0 && (
        <div className="px-2.5 pb-2.5 shrink-0">
          <button
            className="btn-primary w-full text-xs py-1.5"
            onClick={() => addToTimeline(media.map((m) => m.id))}
          >
            <LayersPlusIcon className="w-3.5 h-3.5" />
            <span>Add all {media.length} to timeline</span>
          </button>
        </div>
      )}

      <div
        className="flex-1 overflow-y-auto min-h-0 px-2.5 pb-2.5 space-y-1.5 select-none"
        onClick={(e) => {
          if (e.target === e.currentTarget) clearMediaSelection();
        }}
      >
        {media.length === 0 && (
          <div className="mt-2 rounded-xl border border-dashed border-edge bg-panelAlt/35 px-4 py-9
                          text-center flex flex-col items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-cyan-500/20 to-violet-500/20
                            border border-cyan-400/30 grid place-items-center text-cyan-300">
              <FilmIcon className="w-5 h-5" />
            </div>
            <div className="text-xs font-medium text-slate-300">No media imported</div>
            <div className="text-[11px] text-slate-400 leading-relaxed">
              Drop video or photo files anywhere here, or use the buttons above.
            </div>
          </div>
        )}

        {media.map((m) => {
          const status = proxyStatus[m.id] ?? "pending";
          const used = usedCount(m.id);
          const isSelected = selectedMediaIds.includes(m.id);
          return (
            <div
              key={m.id}
              className={`group flex gap-2 p-1.5 rounded-xl border cursor-pointer transition-all duration-150 ${
                isSelected
                  ? "border-cyan-400/80 bg-cyan-500/10 shadow-neon-cyan"
                  : "bg-panelAlt/65 border-edge/90 hover:border-cyan-400/40 hover:bg-panelAlt"
              }`}
              onMouseDown={(e) => onCardMouseDown(e, m.id)}
              onClick={(e) =>
                selectMedia(m.id, e.shiftKey ? "range" : e.ctrlKey || e.metaKey ? "toggle" : "single")
              }
              onDoubleClick={() => addToTimeline([m.id])}
              title={`${m.path}\n\nDrag to the timeline, or double-click to add`}
            >
              <div className="w-20 h-12 shrink-0 rounded-lg overflow-hidden bg-black relative ring-1 ring-white/10">
                {m.thumbnailPath ? (
                  <img
                    src={convertFileSrc(m.thumbnailPath)}
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                    alt=""
                  />
                ) : (
                  <div className="w-full h-full grid place-items-center text-[10px] text-slate-400">
                    {status === "working" ? "…" : "—"}
                  </div>
                )}
                {used > 0 && (
                  <div className="absolute top-0.5 left-0.5 bg-cyan-700
                                  text-white text-[10px] font-semibold px-1.5 rounded-full leading-4 shadow">
                    {used}×
                  </div>
                )}
                <div className="absolute bottom-0.5 right-0.5 bg-black/80
                                text-[10px] font-mono text-slate-200 px-1 rounded">
                  {formatTime(m.duration)}
                </div>
              </div>

              <div className="flex-1 min-w-0 flex flex-col justify-between py-0.5">
                <div className="truncate text-xs font-medium text-slate-100">{m.fileName}</div>
                <div className="text-[10px] text-slate-400 font-mono flex items-center gap-1">
                  {m.kind === "image" ? (
                    <>
                      <ImageIcon className="w-3 h-3 text-violet-300" />
                      <span className="text-violet-300">Photo</span>
                      <span>
                        · {m.width}×{m.height}
                      </span>
                    </>
                  ) : (
                    <>
                      {m.height >= 2160 ? "4K" : `${m.height}p`}
                      {m.fps >= 1 && ` · ${Math.round(m.fps)}fps`}
                    </>
                  )}
                </div>
                <div className="flex items-center gap-1.5 text-[10px]">
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      status === "done"
                        ? "bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]"
                        : status === "working"
                          ? "bg-amber-400 animate-pulse"
                          : status === "error"
                            ? "bg-rose-500"
                            : "bg-slate-600"
                    }`}
                  />
                  {status === "done" && <span className="text-emerald-400">ready</span>}
                  {status === "working" && <span className="text-amber-300">preparing…</span>}
                  {status === "pending" && <span className="text-slate-400">queued</span>}
                  {status === "error" && <span className="text-rose-400">preview failed</span>}
                  {m.kind !== "image" && !m.hasAudio && (
                    <span className="text-slate-400 bg-white/5 px-1 rounded">muted</span>
                  )}
                </div>
              </div>

              <button
                className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-slate-400 hover:text-rose-400
                           p-1 rounded transition-colors self-start"
                title="Remove from project"
                aria-label={`Remove ${m.fileName} from project`}
                onClick={(e) => {
                  e.stopPropagation();
                  removeMedia(m.id);
                }}
              >
                <XIcon className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })}
      </div>

      {mediaDrag && (
        <div
          className="fixed z-[100] pointer-events-none w-24 h-14 rounded-xl overflow-hidden bg-black
                     border-2 border-cyan-400 shadow-neon-cyan"
          style={{ left: mediaDrag.x + 10, top: mediaDrag.y + 10 }}
        >
          {dragThumb && (
            <img src={convertFileSrc(dragThumb)} className="w-full h-full object-cover" alt="" />
          )}
          {mediaDrag.mediaIds.length > 1 && (
            <div className="absolute bottom-1 right-1 bg-gradient-to-r from-cyan-500 to-violet-600
                            text-white text-[10px] font-semibold px-1.5 rounded-full shadow">
              {mediaDrag.mediaIds.length}
            </div>
          )}
        </div>
      )}

      {showSlideModal && <SlideModal onClose={() => setShowSlideModal(false)} />}
    </div>
  );
}
