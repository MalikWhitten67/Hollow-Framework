/**
 * Pseudo image URL scheme for live video surfaces owned by a native player.
 * Kept dependency-free so the paint/renderer/host layers can recognize frames
 * without importing the media hook or either media backend.
 */
export const MEDIA_FRAME_SCHEME = "hollow-media://";

/** Pseudo image URL that tells the native renderer to draw a player's latest frame. */
export function mediaFrameUrl(id: number): string {
  return MEDIA_FRAME_SCHEME + id;
}

/** Returns the native player id encoded in a pseudo frame URL, or null for ordinary paths. */
export function parseMediaFrameId(url: string | undefined | null): number | null {
  if (typeof url !== "string" || !url.startsWith(MEDIA_FRAME_SCHEME)) return null;
  const id = Number(url.slice(MEDIA_FRAME_SCHEME.length));
  return Number.isInteger(id) && id > 0 ? id : null;
}
