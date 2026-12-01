import { useState, type ReactNode } from 'react'
import { ChevronRight, EyeOff, Loader2, Lock, MessageCircleQuestion, NotebookPen, RotateCcw, Square, History } from 'lucide-react'
import { useApp } from '../../../shared/shell/AppContext'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { toastErrorBody } from '../../../shared/lib/apiErrors'
import { Button } from '../../../shared/ui/Button'
import { appendCaseInternalNote, createCaseInfoRequest } from '../../../shared/api'
import type { ReportVersionRow } from './useWorkspaceData'

const STATUS_TONE: Record<string, string> = {
  approved: 'bg-emerald-50 text-emerald-700',
  awaiting_review: 'bg-amber-50 text-amber-700',
  rejected: 'bg-rose-50 text-rose-700',
  revision_requested: 'bg-sky-50 text-sky-700',
}

function Card({ icon, title, hint, children }: { icon: ReactNode; title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200/90 bg-white p-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-navy-900">
        <span className="text-teal-600">{icon}</span>
        {title}
      </h3>
      {hint ? <p className="mt-0.5 text-xs text-slate-500">{hint}</p> : null}
      <div className="mt-3">{children}</div>
    </section>
  )
}

/** History tab: ask the vet, a private note, report versions, and the rarely used actions folded away. */
export function TechToolsPanel({
  caseKey,
  immutable,
  saving,
  resendingAi,
  onResend,
  onStopResend,
  onDelete,
  versions,
}: {
  caseKey: string
  immutable: boolean
  saving: boolean
  resendingAi: boolean
  onResend: () => void
  onStopResend: () => void
  onDelete: () => void
  versions: ReportVersionRow[]
}) {
  const { pushToast } = useApp()
  const { t } = useLocale()
  const [internalNote, setInternalNote] = useState('')
  const [infoAsk, setInfoAsk] = useState('')
  const isBackendCase = caseKey.startsWith('case-')

  const statusLabel = (s: string) => {
    const key = `historyTab.status.${s}`
    const label = t(key)
    return label === key ? s : label
  }

  const sendAsk = () =>
    void createCaseInfoRequest(caseKey, { body: infoAsk.trim(), to_role: 'vet' })
      .then(() => {
        setInfoAsk('')
        pushToast({ tone: 'info', title: t('review.workspace.toastInfoOpened') })
      })
      .catch((e) => pushToast({ tone: 'error', title: t('review.workspace.toastRequestFailed'), body: toastErrorBody(e, t) }))

  const saveNote = () =>
    void appendCaseInternalNote(caseKey, internalNote.trim())
      .then(() => {
        setInternalNote('')
        pushToast({ tone: 'success', title: t('review.workspace.toastInternalSaved') })
      })
      .catch((e) => pushToast({ tone: 'error', title: t('review.workspace.toastInternalFailed'), body: toastErrorBody(e, t) }))

  return (
    <div className="space-y-3">
      {isBackendCase && (
        <Card icon={<MessageCircleQuestion className="h-4 w-4" />} title={t('historyTab.askTitle')} hint={t('historyTab.askHint')}>
          <div className="flex gap-2">
            <input
              className="input flex-1 text-sm"
              value={infoAsk}
              onChange={(e) => setInfoAsk(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && infoAsk.trim()) sendAsk()
              }}
              placeholder={t('historyTab.askPlaceholder')}
            />
            <Button size="sm" disabled={!infoAsk.trim()} onClick={sendAsk}>
              {t('historyTab.askSend')}
            </Button>
          </div>
        </Card>
      )}

      {isBackendCase && (
        <Card icon={<NotebookPen className="h-4 w-4" />} title={t('historyTab.noteTitle')} hint={t('historyTab.noteHint')}>
          <textarea
            className="input min-h-[64px] text-sm"
            value={internalNote}
            onChange={(e) => setInternalNote(e.target.value)}
            placeholder={t('historyTab.notePlaceholder')}
          />
          {internalNote.trim() ? (
            <div className="mt-2 flex justify-end">
              <Button size="sm" variant="secondary" disabled={saving} onClick={saveNote}>
                {t('historyTab.noteSave')}
              </Button>
            </div>
          ) : null}
        </Card>
      )}

      <Card icon={<History className="h-4 w-4" />} title={t('historyTab.versionsTitle')}>
        {versions.length === 0 ? (
          <p className="text-xs text-slate-500">{t('historyTab.versionsEmpty')}</p>
        ) : (
          <ol className="space-y-1.5">
            {versions.map((v) => (
              <li key={v.version} className="flex items-center justify-between gap-2 text-sm">
                <span className="font-medium text-navy-900">{t('historyTab.version', { n: v.version })}</span>
                <span className="flex items-center gap-1.5">
                  {v.immutable ? (
                    <span title={t('historyTab.locked')} aria-label={t('historyTab.locked')}>
                      <Lock className="h-3.5 w-3.5 text-slate-400" aria-hidden />
                    </span>
                  ) : null}
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_TONE[v.status] ?? 'bg-slate-100 text-slate-600'}`}>
                    {statusLabel(v.status)}
                  </span>
                </span>
              </li>
            ))}
          </ol>
        )}
      </Card>

      <details className="group rounded-xl border border-slate-200/90 bg-white">
        <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-semibold text-slate-600 marker:hidden">
          {t('historyTab.moreTitle')}
          <ChevronRight className="h-4 w-4 text-slate-400 transition group-open:rotate-90" aria-hidden />
        </summary>
        <div className="space-y-3 border-t border-slate-100 px-4 py-3">
          <div>
            <p className="text-xs text-slate-600">{immutable ? t('historyTab.rerunHintLocked') : t('historyTab.rerunHint')}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="secondary"
                icon={resendingAi ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
                disabled={resendingAi || !isBackendCase}
                onClick={onResend}
              >
                {resendingAi ? t('review.workspace.sending') : t('historyTab.rerun')}
              </Button>
              {resendingAi && (
                <Button size="sm" variant="ghost" icon={<Square className="h-3.5 w-3.5" />} onClick={onStopResend}>
                  {t('review.workspace.stopAnalysis')}
                </Button>
              )}
            </div>
          </div>
          <div className="border-t border-slate-100 pt-3">
            <p className="text-xs text-slate-600">{t('historyTab.hideHint')}</p>
            <Button
              size="sm"
              variant="ghost"
              className="mt-1 text-[color:var(--vm-danger)]"
              icon={<EyeOff className="h-3.5 w-3.5" />}
              onClick={onDelete}
            >
              {t('review.workspace.deleteCase')}
            </Button>
          </div>
        </div>
      </details>
    </div>
  )
}
