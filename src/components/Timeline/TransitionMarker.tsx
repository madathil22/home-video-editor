import type { ResolvedBoundary, ResolvedClip } from "@/types/project";

/**
 * Drawn over the region where two clips genuinely overlap on the output
 * timeline, so the picture matches what the export actually renders. Boundaries
 * that resolved to a hard cut get a thin seam marker instead.
 */
export default function TransitionMarker({
  boundary,
  next,
  zoom,
  selected,
  onSelect,
}: {
  boundary: ResolvedBoundary;
  next: ResolvedClip;
  zoom: number;
  selected: boolean;
  onSelect: () => void;
}) {
  if (!boundary.transition) {
    return (
      <div
        className={`absolute top-0 h-full w-1.5 -ml-[3px] cursor-pointer z-30 transition-all ${
          selected
            ? "bg-cyan-400 shadow-[0_0_10px_rgba(34,211,238,0.9)]"
            : "bg-slate-600/80 hover:bg-violet-400"
        }`}
        style={{ left: next.start * zoom }}
        onMouseDown={(e) => {
          e.stopPropagation();
          onSelect();
        }}
        title={
          boundary.demotedToCut
            ? "Hard cut - these clips are too short for a transition"
            : "Hard cut - click to add a transition here"
        }
      />
    );
  }

  const width = Math.max(4, boundary.transition.duration * zoom);
  const narrow = width < 54;

  return (
    <div
      className={`absolute top-0 h-full cursor-pointer z-30 border-x backdrop-blur-[1px] transition-all
                  bg-[repeating-linear-gradient(45deg,rgba(34,211,238,0.28)_0_6px,rgba(168,85,247,0.22)_6px_12px)]
                  ${
                    selected
                      ? "border-cyan-300 ring-1 ring-cyan-400 shadow-neon-cyan"
                      : "border-cyan-400/45 hover:border-cyan-300"
                  }`}
      style={{ left: next.start * zoom, width }}
      onMouseDown={(e) => {
        e.stopPropagation();
        onSelect();
      }}
      title={`${boundary.transition.kind} · ${boundary.transition.duration.toFixed(2)}s${
        boundary.clamped
          ? `\nShortened from ${boundary.requestedDuration.toFixed(1)}s to fit these clips`
          : ""
      }`}
    >
      {!narrow && (
        <div className="absolute inset-0 grid place-items-center px-1">
          <span className="text-[9px] font-medium text-cyan-100 bg-panel/80 border border-cyan-300/30
                           rounded-full px-1.5 py-0.5 truncate max-w-full shadow">
            {boundary.transition.kind}
          </span>
        </div>
      )}
      {boundary.clamped && (
        <div
          className="absolute top-1 right-1 w-2 h-2 rounded-full bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.95)]"
          title="Shortened to fit"
        />
      )}
    </div>
  );
}
