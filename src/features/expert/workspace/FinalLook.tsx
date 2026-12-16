import { useEffect, useState } from 'react'
import { Eye } from 'lucide-react'
import type { TranslateFn } from '../../../i18n'
import { lookBeforeApproval, type FinalLookNote } from '../../../shared/api'
import { useLocale } from '../../../shared/shell/LocaleContext'
import type { ReportSections } from '../../../shared/types'

/** One slip in plain words; sides, species and sexes come as codes, levels and sizes as written. */
export function finalLookText(n: FinalLookNote, t: TranslateFn): string {
  const word = (v: string | null | undefined) =>
    !v ? '' : n.kind === 'level' || n.kind === 'size' ? v : t(`finalLook.word.${v}`)
  return t(`finalLook.${n.kind}`, { said: word(n.said), expected: word(n.expected) })
}

/** Before approval: where the text contradicts itself or the patient record. It points out, it never blocks. */
export function FinalLook({ caseId, sections }: { caseId: string; sections: ReportSections }) {
  const { t } = useLocale()
  const [notes, setNotes] = useState<FinalLookNote[]>([])
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const ctrl = new AbortController()
    lookBeforeApproval(caseId, sections, ctrl.signal)
      .then((found) => {
        if (!ctrl.signal.aborted) setNotes(found)
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setFailed(true)
      })
    return () => ctrl.abort()
  }, [caseId, sections])

  if (failed) return <p className="text-xs text-slate-500">{t('finalLook.failed')}</p>
  if (!notes.length) return null
  return (
    <section role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-950">
      <p className="flex items-center gap-2 font-semibold">
        <Eye className="h-4 w-4 shrink-0 text-amber-600" aria-hidden /> {t('finalLook.title')}
      </p>
      <ul className="mt-1.5 space-y-2">
        {notes.map((n, i) => (
          <li key={`${n.kind}-${i}`}>
            <span className="block">{finalLookText(n, t)}</span>
            <q className="block text-xs text-amber-900/80">{n.sentence}</q>
          </li>
        ))}
      </ul>
    </section>
  )
}
