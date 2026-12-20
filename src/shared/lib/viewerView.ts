/**
 * #411: where a reader left a case in the viewer (slice, zoom, pan, window), so it opens there
 * again. Kept in this browser per reader and case, and removed at sign-out with the cached images.
 */
export type SavedView = {
  sop: string
  frame: number
  zoom: number
  panX: number
  panY: number
  wc: number
  ww: number
}

export type ViewStore = { load: () => SavedView | null; save: (view: SavedView) => void }

const PREFIX = 'vetmind.viewer.'
const MAX_CASES = 100

/** Null for anything that is not a complete, usable view. */
export function parseView(raw: string | null): SavedView | null {
  try {
    const v = JSON.parse(raw ?? 'null') as Partial<SavedView> | null
    if (!v || typeof v.sop !== 'string' || !v.sop) return null
    const numbers = [v.frame, v.zoom, v.panX, v.panY, v.wc, v.ww]
    if (!numbers.every((n) => typeof n === 'number' && Number.isFinite(n))) return null
    return v.zoom! > 0 && v.ww! > 0 ? (v as SavedView) : null
  } catch {
    return null
  }
}

function keys(): string[] {
  return Object.keys(localStorage).filter((k) => k.startsWith(PREFIX))
}

export function viewStore(reader: string | null | undefined, caseId: string | null | undefined): ViewStore | undefined {
  if (!reader || !caseId) return undefined
  const key = `${PREFIX}${reader}.${caseId}`
  return {
    load: () => {
      try {
        return parseView(localStorage.getItem(key))
      } catch {
        return null
      }
    },
    save: (view) => {
      // A full or blocked storage only means the case opens at its first slice.
      try {
        if (localStorage.getItem(key) === null) {
          const old = keys()
          if (old.length >= MAX_CASES) old.forEach((k) => localStorage.removeItem(k))
        }
        localStorage.setItem(key, JSON.stringify(view))
      } catch {
        /* ignore */
      }
    },
  }
}

export function clearSavedViews(): void {
  try {
    keys().forEach((k) => localStorage.removeItem(k))
  } catch {
    /* ignore */
  }
}
