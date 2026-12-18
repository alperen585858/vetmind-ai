import type { ViewerMark } from '../../api/marks'
import { ArrowOverlay, CordOverlay, VhsOverlay } from './viewerParts'

/**
 * Kept marks of the shown slice (#347), in native pixels like MeasurementLayer. Another reader's
 * marks are drawn fainter so the reader can tell their own from a colleague's.
 */
export function SavedMarksLayer({
  cols,
  rows,
  marks,
  mySubject,
}: {
  cols: number
  rows: number
  marks: ViewerMark[]
  mySubject?: string | null
}) {
  if (!marks.length) return null
  const stroke = Math.max(1.5, cols / 350)
  const font = Math.max(10, Math.round(Math.max(cols, rows) / 45))
  return (
    <svg
      className="pointer-events-none absolute inset-0 h-full w-full"
      viewBox={`0 0 ${cols} ${rows}`}
      preserveAspectRatio="none"
      data-testid="saved-marks"
    >
      {marks.map((m) => {
        const mine = !mySubject || m.author_subject === mySubject
        const last = m.points[m.points.length - 1]
        return (
          <g key={m.mark_id} opacity={mine ? 1 : 0.55} data-mark-kind={m.kind}>
            {m.kind === 'distance' && m.points.length === 2 && (
              <line x1={m.points[0]!.x} y1={m.points[0]!.y} x2={m.points[1]!.x} y2={m.points[1]!.y} stroke="#5eead4" strokeWidth={stroke} />
            )}
            {m.kind === 'angle' && m.points.length === 3 && (
              <polyline
                points={m.points.map((p) => `${p.x},${p.y}`).join(' ')}
                fill="none"
                stroke="#fbbf24"
                strokeWidth={stroke}
              />
            )}
            {m.kind === 'vhs' && <VhsOverlay points={m.points} stroke={stroke} />}
            {m.kind === 'cord' && <CordOverlay points={m.points} stroke={stroke} />}
            {m.kind === 'arrow' && last && (
              <ArrowOverlay arrows={[{ x: last.x, y: last.y, color: m.color ?? 'yellow' }]} size={Math.max(cols, rows)} />
            )}
            {m.label && last && (
              <text
                x={last.x + font * 0.4}
                y={last.y - font * 0.4}
                fontSize={font}
                fill="#ffffff"
                stroke="#0f172a"
                strokeWidth={font / 8}
                paintOrder="stroke"
              >
                {m.label}
              </text>
            )}
          </g>
        )
      })}
    </svg>
  )
}
