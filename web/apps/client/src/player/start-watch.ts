/** How long a load may go without a frame before it counts as a failure, as on Android. */
export const START_WINDOW_MS = 30_000;

/**
 * Calls late once ms pass with no frame loaded on video, whether or not it
 * plays; the returned function stops watching.
 */
export function watchStart(video: HTMLMediaElement, ms: number, late: () => void): () => void {
  const timer = setTimeout(
    () => video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA && late(),
    ms,
  );
  const loaded = () => clearTimeout(timer);
  video.addEventListener("loadeddata", loaded, { once: true });
  return () => {
    clearTimeout(timer);
    video.removeEventListener("loadeddata", loaded);
  };
}
