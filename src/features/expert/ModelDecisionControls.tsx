import { useState } from 'react'
import type { BackendModelDecision, BackendModelRun, DecisionVerdict, ModelDecisionInput } from '../../shared/types'
import type { TranslateFn } from '../../i18n'
import { useLocale } from '../../shared/shell/LocaleContext'
import { Button } from '../../shared/ui/Button'
import { conflictRequest, currentDecisions, pressedConflictButton, type ConflictButton } from './lib/modelDecisions'

export type SaveDecision = (input: Omit<ModelDecisionInput, 'job_id'>) => Promise<boolean>

const VERDICTS: { id: DecisionVerdict; on: string }[] = [
  { id: 'correct', on: 'bg-emerald-600 text-white' },
  { id: 'partially_correct', on: 'bg-amber-500 text-navy-950' },
  { id: 'incorrect', on: 'bg-rose-600 text-white' },
  { id: 'not_assessable', on: 'bg-slate-600 text-white' },
]

/** "a is right" / "Neither is right" / "Cannot tell" for a conflict decision. */
export function conflictChoiceText(d: Pick<BackendModelDecision, 'conflict_choice' | 'right_model_id'>, t: TranslateFn): string {
  if (d.conflict_choice === 'model') return t('modelDecisions.conflict.modelRight', { model: d.right_model_id ?? '' })
  return d.conflict_choice ? t(`modelDecisions.conflict.${d.conflict_choice}`) : ''
}

function History({ items }: { items: BackendModelDecision[] }) {
  const { t, locale } = useLocale()
  if (items.length < 2) return null
  return (
    <details className="text-[11px] text-slate-500">
      <summary className="cursor-pointer hover:text-navy-900">{t('modelDecisions.history', { n: items.length })}</summary>
      <ol className="mt-1 space-y-0.5 pl-3">
        {items.map((d) => (
          <li key={d.decision_id}>
            {new Date(d.created_at).toLocaleString(locale === 'en' ? 'en-GB' : 'tr-TR')} · {d.reviewer_id} ·{' '}
            {d.withdrawn
              ? t('modelDecisions.withdrawn')
              : d.kind === 'conflict'
                ? conflictChoiceText(d, t)
                : d.verdict
                  ? t(`modelDecisions.verdict.${d.verdict}`)
                  : d.missed?.description}
            {d.note ? ` · ${d.note}` : ''}
          </li>
        ))}
      </ol>
    </details>
  )
}

/** The radiologist's decision on one finding of one model. */
export function FindingDecision({
  run,
  index,
  history,
  save,
}: {
  run: BackendModelRun
  index: number
  /** Decisions on this finding, oldest first, from every reviewer. */
  history: BackendModelDecision[]
  save: SaveDecision
}) {
  const { t } = useLocale()
  const current = currentDecisions(history)
  const mine = current.find((d) => d.mine)
  const others = current.filter((d) => !d.mine)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const target = { kind: 'finding' as const, run_id: run.run_id, finding_index: index }

  async function send(input: Omit<ModelDecisionInput, 'job_id'>) {
    setBusy(true)
    const ok = await save(input)
    setBusy(false)
    if (ok) setNote(null)
  }

  return (
    <div className="mt-1.5 space-y-1">
      <div role="group" aria-label={t('modelDecisions.group', { model: run.model_id })} className="flex flex-wrap gap-1">
        {VERDICTS.map((v) => {
          const on = mine?.verdict === v.id
          return (
            <button
              key={v.id}
              type="button"
              disabled={busy}
              aria-pressed={on}
              onClick={() =>
                void send(on ? { ...target, withdraw: true } : { ...target, verdict: v.id, note: note ?? mine?.note ?? '' })
              }
              className={`rounded-md px-2 py-1 text-[11px] font-medium ring-1 ring-inset ring-slate-300 disabled:opacity-50 ${on ? v.on : 'bg-white text-slate-700 hover:bg-slate-100'}`}
            >
              {t(`modelDecisions.verdict.${v.id}`)}
            </button>
          )
        })}
        {mine && note === null ? (
          <button type="button" className="px-1 text-[11px] text-teal-700 underline" onClick={() => setNote(mine.note)}>
            {mine.note ? t('modelDecisions.editNote') : t('modelDecisions.addNote')}
          </button>
        ) : null}
      </div>
      {mine && note !== null ? (
        <div className="space-y-1">
          <textarea
            className="input min-h-[56px] w-full text-xs"
            maxLength={2000}
            value={note}
            aria-label={t('modelDecisions.note')}
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="flex gap-2">
            <Button size="sm" disabled={busy} onClick={() => void send({ ...target, verdict: mine.verdict!, note })}>
              {t('modelDecisions.save')}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setNote(null)}>
              {t('modelDecisions.cancel')}
            </Button>
          </div>
        </div>
      ) : mine?.note ? (
        <p className="text-[11px] text-slate-600">{mine.note}</p>
      ) : null}
      {others.map((d) => (
        <p key={d.decision_id} className="text-[11px] text-slate-500">
          {d.reviewer_id}: {d.verdict ? t(`modelDecisions.verdict.${d.verdict}`) : ''}
          {d.note ? ` · ${d.note}` : ''}
        </p>
      ))}
      <History items={history} />
    </div>
  )
}

/** Findings the radiologist saw and one or more models did not report. */
export function MissedFindings({
  runs,
  history,
  save,
}: {
  /** Models that gave an answer: only these can miss something. */
  runs: BackendModelRun[]
  history: BackendModelDecision[]
  save: SaveDecision
}) {
  const { t } = useLocale()
  const [form, setForm] = useState<{ thread?: string; text: string; place: string; note: string; by: string[] } | null>(null)
  const [busy, setBusy] = useState(false)
  if (!runs.length) return null
  const current = currentDecisions(history)
  const valid = form && form.text.trim().length >= 3 && form.by.length > 0

  async function submit() {
    if (!form || !valid) return
    setBusy(true)
    const ok = await save({
      kind: 'missed',
      thread_id: form.thread,
      missed: { description: form.text.trim(), anatomical_location: form.place.trim() },
      missed_by_run_ids: form.by,
      note: form.note.trim(),
    })
    setBusy(false)
    if (ok) setForm(null)
  }

  return (
    <section className="space-y-2" aria-labelledby="missed-title">
      <h3 id="missed-title" className="text-sm font-semibold text-navy-900">
        {t('modelDecisions.missedTitle')}
      </h3>
      <ul className="space-y-1.5">
        {current.map((d) => (
          <li key={d.decision_id} className="rounded-lg bg-slate-50 px-2.5 py-2 text-sm text-navy-900">
            <p>{d.missed?.description}</p>
            <p className="break-words text-[11px] text-slate-500">
              {d.missed?.anatomical_location ? `${d.missed.anatomical_location} · ` : ''}
              {t('modelDecisions.missedBy', { models: d.runs.map((r) => r.model_id).join(', ') })} · {d.reviewer_id}
              {d.note ? ` · ${d.note}` : ''}
            </p>
            {d.mine ? (
              <p className="mt-1 flex gap-3 text-[11px]">
                <button
                  type="button"
                  className="text-teal-700 underline"
                  onClick={() =>
                    setForm({
                      thread: d.thread_id,
                      text: d.missed?.description ?? '',
                      place: d.missed?.anatomical_location ?? '',
                      note: d.note,
                      by: d.runs.map((r) => r.run_id),
                    })
                  }
                >
                  {t('modelDecisions.edit')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  className="text-rose-700 underline"
                  onClick={() => void save({ kind: 'missed', thread_id: d.thread_id, withdraw: true })}
                >
                  {t('modelDecisions.withdraw')}
                </button>
              </p>
            ) : null}
            <History items={history.filter((h) => h.thread_id === d.thread_id)} />
          </li>
        ))}
      </ul>
      {form ? (
        <div className="space-y-2 rounded-xl p-3 ring-1 ring-slate-200">
          <label className="block text-xs text-slate-600">
            {t('modelDecisions.missedWhat')}
            <textarea className="input mt-1 min-h-[56px] w-full text-sm" maxLength={1000} value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} />
          </label>
          <label className="block text-xs text-slate-600">
            {t('modelDecisions.missedWhere')}
            <input className="input mt-1 w-full text-sm" maxLength={200} value={form.place} onChange={(e) => setForm({ ...form, place: e.target.value })} />
          </label>
          <label className="block text-xs text-slate-600">
            {t('modelDecisions.note')}
            <input className="input mt-1 w-full text-sm" maxLength={2000} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
          </label>
          <fieldset className="text-xs text-slate-600">
            <legend>{t('modelDecisions.missedWho')}</legend>
            {runs.map((r) => (
              <label key={r.run_id} className="mt-1 flex items-center gap-2 font-mono">
                <input
                  type="checkbox"
                  checked={form.by.includes(r.run_id)}
                  onChange={(e) =>
                    setForm({ ...form, by: e.target.checked ? [...form.by, r.run_id] : form.by.filter((x) => x !== r.run_id) })
                  }
                />
                {r.model_id}
              </label>
            ))}
          </fieldset>
          <div className="flex gap-2">
            <Button size="sm" disabled={!valid || busy} onClick={() => void submit()}>
              {t('modelDecisions.save')}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setForm(null)}>
              {t('modelDecisions.cancel')}
            </Button>
          </div>
        </div>
      ) : (
        <Button size="sm" variant="secondary" onClick={() => setForm({ text: '', place: '', note: '', by: runs.map((r) => r.run_id) })}>
          {t('modelDecisions.missedAdd')}
        </Button>
      )}
    </section>
  )
}

/** The radiologist's decision on one conflict row: which model's reading holds, if any. */
export function ConflictDecision({
  models,
  conflictKey,
  history,
  save,
}: {
  /** Models in the conflict, in column order. */
  models: string[]
  conflictKey: string
  /** Decisions on this row, oldest first, from every reviewer. */
  history: BackendModelDecision[]
  save: SaveDecision
}) {
  const { t } = useLocale()
  const current = currentDecisions(history)
  const mine = current.find((d) => d.mine)
  const others = current.filter((d) => !d.mine)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const choices: { id: ConflictButton; label: string }[] = [
    ...models.map((m) => ({ id: `model:${m}` as const, label: t('modelDecisions.conflict.modelRight', { model: m }) })),
    { id: 'none', label: t('modelDecisions.conflict.none') },
    { id: 'cannot_tell', label: t('modelDecisions.conflict.cannot_tell') },
  ]
  const chosen = pressedConflictButton(mine)

  async function send(input: Omit<ModelDecisionInput, 'job_id'>) {
    setBusy(true)
    const ok = await save(input)
    setBusy(false)
    if (ok) setNote(null)
  }

  return (
    <div className="mt-2 space-y-1 rounded-lg bg-white px-2.5 py-2 ring-1 ring-inset ring-rose-200" data-conflict-key={conflictKey}>
      <p className="flex flex-wrap items-center gap-2 text-[11px]">
        <span className="font-semibold text-navy-900">{t('modelDecisions.conflict.title')}</span>
        <span className={current.length ? 'text-emerald-700' : 'text-rose-700'}>
          {current.length ? t('modelDecisions.conflict.decided') : t('modelDecisions.conflict.open')}
        </span>
      </p>
      <div role="group" aria-label={t('modelDecisions.conflict.title')} className="flex flex-wrap gap-1">
        {choices.map((c) => {
          const on = chosen === c.id
          return (
            <button
              key={c.id}
              type="button"
              disabled={busy}
              aria-pressed={on}
              onClick={() => void send(conflictRequest(conflictKey, c.id, chosen, note ?? mine?.note ?? ''))}
              className={`rounded-md px-2 py-1 text-[11px] font-medium ring-1 ring-inset ring-slate-300 disabled:opacity-50 ${on ? 'bg-navy-900 text-white' : 'bg-white text-slate-700 hover:bg-slate-100'}`}
            >
              {c.label}
            </button>
          )
        })}
        {mine && note === null ? (
          <button type="button" className="px-1 text-[11px] text-teal-700 underline" onClick={() => setNote(mine.note)}>
            {mine.note ? t('modelDecisions.editNote') : t('modelDecisions.addNote')}
          </button>
        ) : null}
      </div>
      {mine && note !== null ? (
        <div className="space-y-1">
          <textarea
            className="input min-h-[56px] w-full text-xs"
            maxLength={2000}
            value={note}
            aria-label={t('modelDecisions.note')}
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={busy}
              onClick={() => {
                // Same choice with a new note: a new record, not a withdrawal.
                if (chosen) void send(conflictRequest(conflictKey, chosen, null, note))
              }}
            >
              {t('modelDecisions.save')}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setNote(null)}>
              {t('modelDecisions.cancel')}
            </Button>
          </div>
        </div>
      ) : mine?.note ? (
        <p className="text-[11px] text-slate-600">{mine.note}</p>
      ) : null}
      {others.map((d) => (
        <p key={d.decision_id} className="text-[11px] text-slate-500">
          {t('modelDecisions.conflict.byOther', { who: d.reviewer_id, choice: conflictChoiceText(d, t) })}
          {d.note ? ` · ${d.note}` : ''}
        </p>
      ))}
      <p className="text-[10px] text-slate-500">{t('modelDecisions.conflict.help')}</p>
      <History items={history} />
    </div>
  )
}
