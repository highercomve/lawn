/** 83.4 → "1:23", 3725 → "1:02:05". Rounds down, like a video player's clock. */
export function formatTimestamp(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const ss = String(secs).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${ss}` : `${minutes}:${ss}`;
}

/** Epoch milliseconds → ISO 8601, so the model doesn't have to do date arithmetic. */
export function isoTime(ms: number | undefined) {
  return typeof ms === "number" && Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

/** Round to a frame-friendly precision for display (milliseconds). */
export function roundSeconds(seconds: number) {
  return Math.round(seconds * 1000) / 1000;
}
