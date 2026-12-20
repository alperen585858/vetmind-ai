import { useState } from 'react'
import { ClipboardCheck, Loader2 } from 'lucide-react'
import { recordOutcome } from '../../shared/api'
import { toastErrorBody } from '../../shared/lib/apiErrors'
import { actorName } from '../../shared/lib/caseTimeline'
import { fmtDateTimeLocal } from '../../shared/lib/format'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import type { OutcomeMatch, OutcomeSource, VetCase } from '../../shared/types'
import { Button } from '../../shared/ui/Button'

const SOURCES: OutcomeSource[] = ['surgery', 'pathology', 'laboratory', 'course', 'necropsy']
const MATCHES: OutcomeMatch[] = ['matches', 'partly', 'differs', 'unclear']
// Only the referring clinic records how the case ended (the server refuses everyone else).
const CLINIC = new Set(['vet', 'clinic_owner'])

/** After an approved report: the clinic tells how the case ended, and the radiologist learns it. */
export function CaseOutcomeCard({ c, onChanged }: { c: VetCase; onChanged: () => void }) {
  const { t, locale } = useLocale()
  const { role, pushToast } = useApp()
  const [editing, setEditing] = useState(false)
  const [source, setSource] = useState<OutcomeSource | ''>('')
  const [match, setMatch] = useState<OutcomeMatch | ''>('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const outcome = c.outcome
  const mayWrite = CLINIC.has(role ?? '') && c.status === 'onaylandi' && Boolean(c.backendCaseId)
  if (!outcome && !mayWrite) return null

  const edit = () => {
    setSource(outcome?.source ?? '')
    setMatch(outcome?.match ?? '')
    setNote(outcome?.note ?? '')
    setEditing(true)
  }
  const save = async () => {
    if (!source || !match) return
    setBusy(true)
    try {
      await recordOutcome(c.backendCaseId ?? c.id, { source, match, note: note.trim() })
      setEditing(false)
      pushToast({ tone: 'success', title: t('care.outcome.saved') })
      onChanged()
    } catch (err) {
      pushToast({ tone: 'error', title: t('care.outcome.failed'), body: toastErrorBody(err, t) })
    } finally {
      setBusy(false)
    }
  }

  const choice = <T extends string>(label: string, name: string, values: T[], value: T | '', set: (v: T) => void) => (
    <fieldset>
      <legend className="text-xs font-medium text-slate-600">{label}</legend>
      <div className="mt-1.5 flex flex-wrap gap-2">
        {values.map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={value === v}
            onClick={() => set(v)}
            className={`min-h-9 rounded-full px-3 py-1 text-xs font-semibold ring-1 ring-inset ${
              value === v ? 'bg-teal-50 text-teal-900 ring-teal-400' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50'
            }`}
          >
            {t(`care.outcome.${name}.${v}`)}
          </button>
        ))}
      </div>
    </fieldset>
  )

  return (
    <section className="rounded-2xl bg-white px-4 py-3.5 shadow-sm ring-1 ring-slate-200">
      <div className="flex flex-wrap items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-teal-50 text-teal-700 ring-1 ring-teal-200">
          <ClipboardCheck className="h-5 w-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-base font-semibold text-navy-900">{t(outcome ? 'care.outcome.title' : 'care.outcome.ask')}</h2>
          {outcome && !editing ? (
            <>
              <p className="mt-1 flex flex-wrap gap-1.5 text-xs font-semibold">
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-slate-700">{t(`care.outcome.sources.${outcome.source}`)}</span>
                <span className="rounded-full bg-teal-50 px-2.5 py-0.5 text-teal-800">
                  {t('care.outcome.match')}: {t(`care.outcome.matches.${outcome.match}`)}
                </span>
              </p>
              <p className="mt-1.5 whitespace-pre-line break-words text-sm text-slate-700">{outcome.note}</p>
              <p className="mt-1 text-xs text-slate-500">
                {t('care.outcome.by', { name: actorName(outcome.recorded_by, t), when: fmtDateTimeLocal(outcome.recorded_at, locale) })}
              </p>
            </>
          ) : !outcome ? (
            <p className="mt-0.5 text-sm text-slate-600">{t('care.outcome.askHint')}</p>
          ) : null}
        </div>
        {mayWrite && !editing ? (
          <Button size="sm" variant="secondary" onClick={edit}>
            {t(outcome ? 'care.outcome.edit' : 'care.outcome.add')}
          </Button>
        ) : null}
      </div>
      {editing ? (
        <form
          className="mt-3 space-y-3 border-t border-slate-100 pt-3"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          {choice(t('care.outcome.source'), 'sources', SOURCES, source, setSource)}
          {choice(t('care.outcome.match'), 'matches', MATCHES, match, setMatch)}
          <label className="block text-xs font-medium text-slate-600">
            {t('care.outcome.note')}
            <textarea
              className="input mt-1 min-h-[72px]"
              maxLength={600}
              value={note}
              placeholder={t('care.outcome.notePlaceholder')}
              onChange={(e) => setNote(e.target.value)}
            />
            <span className="mt-1 block font-normal text-slate-500">{t('care.outcome.noPersonal')}</span>
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => setEditing(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={busy || !source || !match || note.trim().length < 3}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
              {t('care.outcome.save')}
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  )
}
