import { ChevronRight, X } from 'lucide-react'
import { dismissPacsStudy } from '../../shared/api'
import { useLocalizedNavigate } from '../../shared/hooks/useLocalizedNavigate'
import { presentApiError } from '../../shared/lib/apiErrors'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import type { PacsInboxItem } from '../../shared/types'
import { SpeciesIcon3D } from '../../shared/ui/SpeciesIcon3D'
import { pacsSpecies } from '../../shared/lib/pacsStudy'
import { useConfirm } from '../../shared/ui/useConfirm'

/** One row per study the PACS sent: open it as a new case, or take it off the list. */
export function PacsStudyList({
  items,
  onRemoved,
  readOnly = false,
}: {
  items: PacsInboxItem[]
  onRemoved: (ingestId: string) => void
  /** Clinic owner: sees what arrived; vets make the cases. */
  readOnly?: boolean
}) {
  const { pushToast } = useApp()
  const { t, intlLocale } = useLocale()
  const nav = useLocalizedNavigate()
  const [ask, confirmDialog] = useConfirm()

  const onDismiss = async (item: PacsInboxItem) => {
    if (!(await ask({ text: t('pacs.dismissConfirm', { name: item.patient_name }), action: t('pacs.dismiss') }))) return
    try {
      await dismissPacsStudy(item.ingest_id)
      onRemoved(item.ingest_id)
    } catch (err) {
      pushToast({
        tone: 'error',
        title: t('pacs.inboxTitle'),
        body: presentApiError(err, t).message,
      })
    }
  }

  const when = (iso: string) =>
    new Date(iso).toLocaleString(intlLocale, {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })

  return (
    <>
      {confirmDialog}
      <ul className="space-y-2">
        {items.map((item) => {
          const kind = [item.modality, item.study_description].filter(Boolean).join(' · ')
          return (
            <li
              key={item.ingest_id}
              className="flex items-center gap-3 rounded-2xl border border-slate-200/80 bg-surface-elevated px-3 py-2.5 shadow-soft"
            >
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-gradient-to-b from-slate-50 to-slate-100">
                <SpeciesIcon3D species={pacsSpecies(String(item.species))} size={34} />
              </span>
              <button
                type="button"
                disabled={readOnly}
                onClick={() => nav(`/vakalar/yeni?pacs=${encodeURIComponent(item.ingest_id)}`)}
                className="group flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-slate-900">
                    {item.patient_name}
                    {item.breed ? <span className="font-normal text-slate-500"> · {item.breed}</span> : null}
                  </span>
                  <span className="block truncate text-xs text-slate-500">
                    {kind || t('pacs.study')} · {t('pacs.imageCount', { count: item.instance_count })} ·{' '}
                    {when(item.last_received_at ?? item.created_at)}
                  </span>
                  {item.blocked ? <span className="block truncate text-xs text-rose-700">{t('pacs.blocked')}</span> : null}
                  {item.related_case_id ? (
                    <span className="block truncate text-xs text-amber-700">
                      {t('pacs.relatedCase', { caseId: item.related_case_id })}
                    </span>
                  ) : null}
                </span>
                {readOnly ? null : (
                  <span className="hidden shrink-0 rounded-full bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-700 group-hover:bg-teal-100 sm:inline">
                    {t('pacs.open')}
                  </span>
                )}
                {readOnly ? null : <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />}
              </button>
              {readOnly ? null : (
                <button
                  type="button"
                  onClick={() => void onDismiss(item)}
                  aria-label={t('pacs.dismiss')}
                  title={t('pacs.dismiss')}
                  className="rounded-full p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-600"
                >
                  <X className="h-4 w-4" aria-hidden />
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </>
  )
}
