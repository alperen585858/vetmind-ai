import { BrandMark } from './BrandMark'

export function Logo({
  dark = false,
  size = 'md',
  accent = 'teal',
}: {
  dark?: boolean
  size?: 'md' | 'lg'
  accent?: 'teal' | 'sky' | 'navy'
}) {
  const text = size === 'lg' ? 'text-2xl' : 'text-lg'
  const ai = accent === 'sky' ? 'text-sky-400' : accent === 'navy' ? 'text-teal-300' : 'text-teal-400'
  return (
    <div className="flex items-center gap-2.5">
      <BrandMark onDark={dark} className={size === 'lg' ? 'h-9' : 'h-7'} />
      <span className={`${text} font-bold tracking-tight ${dark ? 'text-white' : 'text-navy-900'}`}>
        VetMind <span className={ai}>AI</span>
      </span>
    </div>
  )
}
