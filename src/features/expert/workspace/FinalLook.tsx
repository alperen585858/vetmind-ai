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

/** Same note when kind, section and sentence match: an acknowledgement is for this text only. */
export function noteKey(n: Pick<FinalLookNote, 'kind' | 'section' | 'sentence'>): string {
  return `${n.kind}|${n.section}|${n.sentence.split(/\s+/).filter(Boolean).join(' ')}`
}

/** Before approval: where the text contradicts itself or the patient record. With ``onAcknowledge``
 *  each note gets a box: the server approves only when every note on the approved text is ticked. */
export function FinalLook({
  caseId,
  sections,
  acknowledged,
  onAcknowledge,
  onNotes,
}: {
  caseId: string
  sections: ReportSections
  acknowledged?: Set<string>
  onAcknowledge?: (note: FinalLookNote, on: boolean) => void
  /** ``null`` while the notes for this text are loading. */
  onNotes?: (notes: FinalLookNote[] | null) => void
}) {
  const { t } = useLocale()
  const [notes, setNotes] = useState<FinalLookNote[]>([])
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const ctrl = new AbortController()
    setFailed(false)
    setLoading(true)
    onNotes?.(null)
    lookBeforeApproval(caseId, sections, ctrl.signal)
      .then((found) => {
        if (ctrl.signal.aborted) return
        setNotes(found)
        setLoading(false)
        onNotes?.(found)
      })
      .catch(() => {
        if (ctrl.signal.aborted) return
        setFailed(true)
        setLoading(false)
        // The server checks again at approval, so a failed look does not hold the button.
        onNotes?.([])
      })
    return () => ctrl.abort()
    // onNotes is a setter from the parent; the look reruns only when the text changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseId, sections])

  if (failed) return <p className="text-xs text-slate-500">{t('finalLook.failed')}</p>
  // Only with boxes does the dialog wait for the look, so only then is the wait shown.
  if (loading) return onAcknowledge ? <p className="text-xs text-slate-500">{t('finalLook.checking')}</p> : null
  if (!notes.length) return null
  return (
    <section role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-950">
      <p className="flex items-center gap-2 font-semibold">
        <Eye className="h-4 w-4 shrink-0 text-amber-600" aria-hidden /> {t('finalLook.title')}
      </p>
      <ul className="mt-1.5 space-y-2">
        {notes.map((n, i) => {
          const body = (
            <>
              <span className="block">{finalLookText(n, t)}</span>
              <q className="block text-xs text-amber-900/80">{n.sentence}</q>
            </>
          )
          return (
            <li key={`${n.kind}-${i}`}>
              {onAcknowledge ? (
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-amber-400 accent-teal-600"
                    checked={Boolean(acknowledged?.has(noteKey(n)))}
                    onChange={(e) => onAcknowledge(n, e.target.checked)}
                  />
                  <span>
                    {body}
                    <span className="mt-0.5 block text-xs font-medium">{t('finalLook.acknowledge')}</span>
                  </span>
                </label>
              ) : (
                body
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
