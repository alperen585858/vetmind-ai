import type { EvidenceBox } from './viewerParts'

/**
 * Finding marks (AI red, specialist blue; dashed unless selected) in native pixels over the canvas.
 * Not painted into the image: lines and labels stay sharp and the same size on a small study.
 */
export function EvidenceLayer({ cols, rows, boxes }: { cols: number; rows: number; boxes: EvidenceBox[] }) {
  if (!boxes.length) return null
  const unit = Math.max(cols, rows) / 700
  return (
    <svg
      className="pointer-events-none absolute inset-0 h-full w-full"
      viewBox={`0 0 ${cols} ${rows}`}
      preserveAspectRatio="none"
      data-testid="evidence-boxes"
    >
      {boxes.map((b) => {
        const color = b.style === 'vet' ? '#3b82f6' : '#ef4444'
        return (
          <g key={b.evidenceId}>
            <rect
              x={b.bbox.x_min}
              y={b.bbox.y_min}
              width={Math.max(1, b.bbox.x_max - b.bbox.x_min)}
              height={Math.max(1, b.bbox.y_max - b.bbox.y_min)}
              fill="none"
              stroke={color}
              strokeWidth={unit * (b.selected ? 3 : 2)}
              strokeDasharray={b.selected ? undefined : `${unit * 6} ${unit * 4}`}
            />
            <text
              x={b.bbox.x_min + unit * 2}
              y={Math.max(unit * 15, b.bbox.y_min - unit * 6)}
              fontSize={unit * 14}
              fontWeight={b.selected ? 700 : 600}
              fill="#ffffff"
              stroke={color}
              strokeWidth={unit * 4}
              paintOrder="stroke"
              strokeLinejoin="round"
            >
              {b.label}
            </text>
          </g>
        )
      })}
    </svg>
  )
}
