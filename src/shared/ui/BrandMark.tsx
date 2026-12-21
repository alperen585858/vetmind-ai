/**
 * The VetMind mark: a standing V and the shadow it throws behind itself. Two flat colours only.
 * The V takes the text colour, so it follows light and dark surfaces. The browser-tab icon in
 * `index.html` draws the same shape on a blue tile: change both together.
 */
export function BrandMark({ className = 'h-7', onDark = false }: { className?: string; onDark?: boolean }) {
  return (
    <svg
      viewBox="8 16 114 70"
      className={`vm-brand-mark w-auto shrink-0 ${onDark ? 'text-[#fff4e0]' : 'text-[#10263d]'} ${className}`}
      aria-hidden
    >
      <path fill="#4aabe0" d="M37.75 31.4L61.75 31.4L61.9 64.16L97.75 31.4L121.75 31.4L61 86L39 86Z" />
      <path fill="currentColor" d="M8 16h24l18 42 18-42h24L61 86H39Z" />
    </svg>
  )
}
