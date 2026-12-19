import type { ReactNode } from 'react'
import type { Point as VhsPoint } from '../../lib/vhs'
import type { NativeBBox } from '../viewerCoords'

export type Tool = 'wwwl' | 'pan' | 'zoom' | 'measure' | 'angle' | 'roi' | 'annotate' | 'vhs' | 'cord' | 'levels' | 'arrows'

/** Which finding a new box belongs to: an existing finding, or a new one of a catalog type. */
export type AnnotateLabelChoice = { findingId: string } | { code: string; text?: string }

/** One entry in the "which finding is this?" list under a new box. */
export type AnnotateLabelOption = { value: string; label: string; group: 'case' | 'new'; choice: AnnotateLabelChoice; needsText?: boolean }

export type AnnotateCommitPayload = {
  mode: 'create' | 'edit'
  bbox: NativeBBox
  evidenceId?: string
  sopInstanceUid?: string | null
  frameIndex?: number | null
  label?: AnnotateLabelChoice
}

export type WindowPreset = { id: string; labelKey: string; wc: number; ww: number }

export const PRESET_DEFS: WindowPreset[] = [
  { id: 'auto', labelKey: 'dicom.viewer.presetAuto', wc: 0, ww: 0 },
  { id: 'soft', labelKey: 'dicom.viewer.presetSoft', wc: 40, ww: 400 },
  { id: 'brain', labelKey: 'dicom.viewer.presetBrain', wc: 40, ww: 80 },
  { id: 'bone', labelKey: 'dicom.viewer.presetBone', wc: 300, ww: 1500 },
  { id: 'lung', labelKey: 'dicom.viewer.presetLung', wc: -600, ww: 1500 },
  { id: 'abdomen', labelKey: 'dicom.viewer.presetAbdomen', wc: 40, ww: 350 },
]

type PresetFrame = {
  modality?: string
  defaultWindowCenter?: number
  defaultWindowWidth?: number
  pixelMin?: number
  pixelMax?: number
}

/**
 * Window presets that make sense for the image. Hounsfield presets are only meaningful for CT;
 * radiographs and the rest get the file's own window and contrast steps relative to the pixel range.
 * `auto` always comes first (wc/ww 0 = "compute from the frame").
 */
export function presetsFor(frame?: PresetFrame | null): WindowPreset[] {
  if (frame?.modality?.trim().toUpperCase() === 'CT') return PRESET_DEFS
  const out: WindowPreset[] = [PRESET_DEFS[0]!]
  if (!frame) return out
  if (frame.defaultWindowCenter != null && frame.defaultWindowWidth != null && frame.defaultWindowWidth > 0) {
    out.push({ id: 'file', labelKey: 'dicom.viewer.presetFile', wc: frame.defaultWindowCenter, ww: frame.defaultWindowWidth })
  }
  const { pixelMin: min, pixelMax: max } = frame
  if (min != null && max != null && Number.isFinite(min) && Number.isFinite(max) && max > min) {
    const range = max - min
    const mid = min + range / 2
    out.push(
      { id: 'lowContrast', labelKey: 'dicom.viewer.presetLowContrast', wc: mid, ww: range * 1.5 },
      { id: 'fullRange', labelKey: 'dicom.viewer.presetFullRange', wc: mid, ww: range },
      { id: 'highContrast', labelKey: 'dicom.viewer.presetHighContrast', wc: mid, ww: range * 0.5 },
    )
  }
  return out
}

export function ToolButton({
  active,
  title,
  onClick,
  children,
}: {
  active?: boolean
  title: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium transition ${
        active
          ? 'bg-[#0D827B] text-white shadow-sm'
          : 'text-slate-300 hover:bg-white/5 hover:text-white'
      }`}
    >
      {children}
    </button>
  )
}

export function formatDistance(
  dx: number,
  dy: number,
  spacing?: [number, number],
  uncalibrated = ' (kalibre değil)',
): { text: string; calibrated: boolean; mm: number | null } {
  const pxDist = Math.hypot(dx, dy)
  if (spacing) {
    const [rowMm, colMm] = spacing
    const mm = Math.hypot(dx * colMm, dy * rowMm)
    return { text: `${mm.toFixed(1)} mm`, calibrated: true, mm }
  }
  return { text: `${pxDist.toFixed(1)} px${uncalibrated}`, calibrated: false, mm: null }
}

export const VHS_LABELS = ['1', '2', '3', '4', 'T4', 'T8']

/** Long axis (1→2), short axis (3→4) and the T4→T8 spine scale with one tick per vertebra. */
export function VhsOverlay({ points, stroke }: { points: VhsPoint[]; stroke: number }) {
  const [a, b, c, d, t4, t8] = points
  const line = (p: VhsPoint | undefined, q: VhsPoint | undefined, color: string) =>
    p && q ? <line x1={p.x} y1={p.y} x2={q.x} y2={q.y} stroke={color} strokeWidth={stroke} /> : null
  const ticks =
    t4 && t8
      ? [1, 2, 3].map((k) => (
          <circle
            key={k}
            cx={t4.x + ((t8.x - t4.x) * k) / 4}
            cy={t4.y + ((t8.y - t4.y) * k) / 4}
            r={stroke * 1.6}
            fill="#38bdf8"
          />
        ))
      : null
  return (
    <g>
      {line(a, b, '#fb7185')}
      {line(c, d, '#fda4af')}
      {line(t4, t8, '#38bdf8')}
      {ticks}
      {points.map((p, i) => (
        <g key={i}>
          <circle
            data-vhs-point={VHS_LABELS[i]}
            cx={p.x}
            cy={p.y}
            r={stroke * 2.4}
            fill={i >= 4 ? '#38bdf8' : '#fb7185'}
            stroke="#0b1727"
            strokeWidth={stroke / 2}
          />
          <text x={p.x + stroke * 3} y={p.y - stroke * 3} fill="#fff" fontSize={stroke * 9} fontFamily="monospace">
            {VHS_LABELS[i]}
          </text>
        </g>
      ))}
    </g>
  )
}

export const CORD_LABELS = ['Kr', 'Kd', 'L2', 'L2']

/** Lesion extent (violet) and the L2 body length it is compared with (sky). */
export function CordOverlay({ points, stroke }: { points: VhsPoint[]; stroke: number }) {
  const [a, b, c, d] = points
  const line = (p: VhsPoint | undefined, q: VhsPoint | undefined, color: string) =>
    p && q ? <line x1={p.x} y1={p.y} x2={q.x} y2={q.y} stroke={color} strokeWidth={stroke} /> : null
  return (
    <g>
      {line(a, b, '#c4b5fd')}
      {line(c, d, '#38bdf8')}
      {points.map((p, i) => (
        <g key={i}>
          <circle
            data-cord-point={i + 1}
            cx={p.x}
            cy={p.y}
            r={stroke * 2.4}
            fill={i >= 2 ? '#38bdf8' : '#c4b5fd'}
            stroke="#0b1727"
            strokeWidth={stroke / 2}
          />
          <text x={p.x + stroke * 3} y={p.y - stroke * 3} fill="#fff" fontSize={stroke * 9} fontFamily="monospace">
            {CORD_LABELS[i]}
          </text>
        </g>
      ))}
    </g>
  )
}

/** Level map marks on the live image: discs as dots with names, lesion levels in red. */
export function LevelOverlay({
  items,
  lesion,
  stroke,
}: {
  items: { label: string; kind: 'disc' | 'body'; x: number; y: number }[]
  lesion: ReadonlySet<string>
  stroke: number
}) {
  return (
    <g>
      {items.map((it) => {
        const red = lesion.has(it.label)
        if (it.kind === 'body' && !red) return null
        const color = red ? '#e5484d' : '#2dd4bf'
        return (
          <g key={it.label}>
            <circle data-level-point={it.label} cx={it.x} cy={it.y} r={stroke * 2.2} fill={color} stroke="#0b1727" strokeWidth={stroke / 2} />
            <text
              x={it.x - stroke * 4}
              y={it.y + stroke * 3}
              textAnchor="end"
              fill={red ? '#fecaca' : '#e2e8f0'}
              fontSize={stroke * 8}
              fontFamily="sans-serif"
              paintOrder="stroke"
              stroke="#0b1727"
              strokeWidth={stroke * 1.5}
            >
              {it.label}
            </text>
          </g>
        )
      })}
    </g>
  )
}

export const ARROW_HEX: Record<'yellow' | 'cyan' | 'red', string> = {
  yellow: '#facc15',
  cyan: '#22d3ee',
  red: '#e5484d',
}

/** Report-figure arrows on the current slice; the tip is the clicked point. */
export function ArrowOverlay({
  arrows,
  size,
}: {
  arrows: { x: number; y: number; color: 'yellow' | 'cyan' | 'red' }[]
  size: number
}) {
  const len = size * 0.09
  const head = len * 0.32
  return (
    <g>
      {arrows.map((a, i) => {
        const sx = a.x - len * 0.707
        const sy = a.y - len * 0.707
        const ang = Math.PI / 4
        const bx = a.x - head * 0.8 * Math.cos(ang)
        const by = a.y - head * 0.8 * Math.sin(ang)
        const w1 = `${a.x - head * Math.cos(ang - 0.45)},${a.y - head * Math.sin(ang - 0.45)}`
        const w2 = `${a.x - head * Math.cos(ang + 0.45)},${a.y - head * Math.sin(ang + 0.45)}`
        const color = ARROW_HEX[a.color]
        return (
          <g key={i} data-figure-arrow={i}>
            <line x1={sx} y1={sy} x2={bx} y2={by} stroke="#000" strokeWidth={head * 0.42} />
            <line x1={sx} y1={sy} x2={bx} y2={by} stroke={color} strokeWidth={head * 0.22} />
            <polygon points={`${a.x},${a.y} ${w1} ${w2}`} fill={color} stroke="#000" strokeWidth={head * 0.08} />
          </g>
        )
      })}
    </g>
  )
}

export type EvidenceBox = {
  evidenceId: string
  label: string
  bbox: { x_min: number; y_min: number; x_max: number; y_max: number }
  style: 'ai' | 'vet'
  selected?: boolean
}

/** Paint evidence bboxes (AI red, vet blue; dashed unless selected) with their labels. */
export function drawEvidenceBoxes(ctx: CanvasRenderingContext2D, boxes: EvidenceBox[]): void {
  for (const item of boxes) {
    const color = item.style === 'vet' ? '#1d4ed8' : '#dc2626'
    const selected = Boolean(item.selected)
    ctx.save()
    ctx.strokeStyle = color
    ctx.lineWidth = selected ? 3 : 2
    if (!selected || item.style === 'ai') ctx.setLineDash(selected ? [] : [6, 4])
    else ctx.setLineDash([])
    const x = item.bbox.x_min
    const y = item.bbox.y_min
    const w = Math.max(1, item.bbox.x_max - item.bbox.x_min)
    const h = Math.max(1, item.bbox.y_max - item.bbox.y_min)
    ctx.strokeRect(x, y, w, h)
    ctx.setLineDash([])
    ctx.fillStyle = color
    ctx.font = selected ? 'bold 12px sans-serif' : '12px sans-serif'
    ctx.fillText(item.label, x + 2, Math.max(12, y - 4))
    ctx.restore()
  }
}
