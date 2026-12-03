/** 840 → "840 ms", 12 340 → "12.3 s"; null when the model did not run. */
export function durationText(ms: number | null | undefined): string | null {
  if (ms == null) return null
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`
}
