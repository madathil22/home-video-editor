export interface ScrubPositionInput {
  clientX: number;
  containerLeft: number;
  scrollLeft: number;
  zoom: number;
  totalDuration: number;
}

/**
 * Convert a viewport horizontal pointer position into a clamped timeline time
 * in seconds, accounting for the scroll container's viewport offset, horizontal
 * scroll position, and current zoom level (px/sec).
 */
export function timeFromScrubPosition({
  clientX,
  containerLeft,
  scrollLeft,
  zoom,
  totalDuration,
}: ScrubPositionInput): number {
  if (
    !Number.isFinite(clientX) ||
    !Number.isFinite(containerLeft) ||
    !Number.isFinite(scrollLeft) ||
    !Number.isFinite(zoom) ||
    zoom <= 0 ||
    !Number.isFinite(totalDuration) ||
    totalDuration <= 0
  ) {
    return 0;
  }

  const contentX = clientX - containerLeft + scrollLeft;
  const seconds = contentX / zoom;
  if (seconds <= 0) return 0;
  if (seconds >= totalDuration) return totalDuration;
  return seconds;
}

export interface EdgeAutoScrollInput {
  clientX: number;
  containerLeft: number;
  containerRight: number;
  scrollLeft: number;
  maxScrollLeft: number;
  marginPx?: number;
  maxStepPx?: number;
}

/**
 * Compute how many pixels to nudge horizontal scroll when dragging near or past
 * the left/right edges of a zoomed timeline viewport. Returns 0 when inside the
 * safe inner region or already at the scroll limit.
 */
export function edgeAutoScrollDelta({
  clientX,
  containerLeft,
  containerRight,
  scrollLeft,
  maxScrollLeft,
  marginPx = 20,
  maxStepPx = 28,
}: EdgeAutoScrollInput): number {
  if (maxScrollLeft <= 0 || containerRight <= containerLeft) return 0;

  const leftEdge = containerLeft + marginPx;
  if (clientX < leftEdge && scrollLeft > 0) {
    const distance = leftEdge - clientX;
    const step = Math.min(maxStepPx, Math.max(4, Math.round(distance * 0.4)));
    return -Math.min(scrollLeft, step);
  }

  const rightEdge = containerRight - marginPx;
  const remaining = maxScrollLeft - scrollLeft;
  if (clientX > rightEdge && remaining > 0) {
    const distance = clientX - rightEdge;
    const step = Math.min(maxStepPx, Math.max(4, Math.round(distance * 0.4)));
    return Math.min(remaining, step);
  }

  return 0;
}
