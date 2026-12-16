import { useState } from 'react'
import { Ruler } from 'lucide-react'
import { useLocale } from '../../shell/LocaleContext'

export interface DistanceCommit {
  mm: number
  /** What was measured, in the radiologist's words; empty when they left it out. */
  what: string
  series?: string
  slice?: number
}

/** A finished, calibrated distance: name it if you like, and add it to the report. */
export function DistanceStatusBar({ measured, onCommit }: { measured: Omit<DistanceCommit, 'what'>; onCommit: (what: string) => void }) {
  const { t } = useLocale()
  const [what, setWhat] = useState('')
  const commit = () => {
    onCommit(what.trim())
    setWhat('')
  }
  return (
    <div
      className="flex flex-wrap items-center gap-2 border-b border-white/10 bg-[#0b1727] px-3 py-1.5 text-[11px] text-slate-200"
      role="group"
      aria-label={t('distance.title')}
    >
      <Ruler className="h-3.5 w-3.5 text-teal-300" aria-hidden />
      <strong className="text-white">{measured.mm.toFixed(1)} mm</strong>
      {measured.slice != null ? <span className="text-slate-400">{t('cord.reportSlice', { n: measured.slice })}</span> : null}
      <input
        value={what}
        maxLength={60}
        onChange={(e) => setWhat(e.target.value)}
        onKeyDown={(e) => {
          // The viewer's letter shortcuts must not fire while somebody types.
          e.stopPropagation()
          if (e.key === 'Enter') commit()
        }}
        placeholder={t('distance.whatPlaceholder')}
        aria-label={t('distance.what')}
        className="min-w-0 flex-1 rounded border border-white/15 bg-[#132238] px-2 py-0.5 text-[11px] text-white placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-teal-400"
      />
      <button type="button" onClick={commit} className="rounded bg-[#0D827B] px-2 py-0.5 font-semibold text-white hover:bg-[#0b6f69]">
        {t('vhs.addToReport')}
      </button>
    </div>
  )
}
