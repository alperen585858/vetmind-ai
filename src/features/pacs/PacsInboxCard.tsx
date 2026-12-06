import { useCallback, useEffect, useState } from 'react'
import { ChevronRight, Inbox, X } from 'lucide-react'
import { dismissPacsStudy, listPacsInbox } from '../../shared/api'
import { useLocalizedNavigate } from '../../shared/hooks/useLocalizedNavigate'
import { presentApiError } from '../../shared/lib/apiErrors'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import type { PacsInboxItem, Species } from '../../shared/types'
import { SpeciesIcon3D } from '../../shared/ui/SpeciesIcon3D'
import { pacsSpecies } from '../cases/newCase/pacsStudy'

const REFRESH_MS = 60_000

/** Studies the clinic's PACS sent on its own. Hidden when there are none. */
export function PacsInboxCard() {
  const { pushToast } = useApp()
  const { t, intlLocale } = useLocale()
  const nav = useLocalizedNavigate()
  const [items, setItems] = useState<PacsInboxItem[]>([])

  const load = useCallback(() => {
    void listPacsInbox()
      .then(setItems)
      .catch(() => setItems([]))
  }, [])
  useEffect(() => {
    load()
    const timer = window.setInterval(load, REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [load])

  if (items.length === 0) return null

  const onDismiss = async (item: PacsInboxItem) => {
    if (!window.confirm(t('pacs.dismissConfirm', { name: item.patient_name }))) return
    try {
      await dismissPacsStudy(item.ingest_id)
      setItems((list) => list.filter((i) => i.ingest_id !== item.ingest_id))
    } catch (err) {
      pushToast({ tone: 'error', title: t('pacs.inboxTitle'), body: presentApiError(err, t).message })
    }
  }

  const when = (iso: string) =>
    new Date(iso).toLocaleString(intlLocale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

  return (
    <section aria-labelledby="pacs-inbox-title" className="vm-fade-up">
      <div className="mb-2 flex items-center gap-2 px-1">
        <h2 id="pacs-inbox-title" className="flex items-center gap-2 font-display text-base font-semibold text-navy-900">
          <Inbox className="h-4 w-4 text-teal-700" aria-hidden />
          {t('pacs.inboxTitle')}
          <span className="rounded-full bg-teal-600 px-2 py-0.5 text-xs font-semibold tabular-nums text-white">{items.length}</span>
        </h2>
      </div>
      <ul className="space-y-2">
        {items.slice(0, 6).map((item) => {
          const species: Species = pacsSpecies(String(item.species))
          const kind = [item.modality, item.study_description].filter(Boolean).join(' · ')
          return (
            <li
              key={item.ingest_id}
              className="flex items-center gap-3 rounded-2xl border border-slate-200/80 bg-surface-elevated px-3 py-2.5 shadow-soft"
            >
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-gradient-to-b from-slate-50 to-slate-100">
                <SpeciesIcon3D species={species} size={34} />
              </span>
              <button
                type="button"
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
                </span>
                <span className="hidden shrink-0 rounded-full bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-700 group-hover:bg-teal-100 sm:inline">
                  {t('pacs.open')}
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
              </button>
              <button
                type="button"
                onClick={() => void onDismiss(item)}
                aria-label={t('pacs.dismiss')}
                title={t('pacs.dismiss')}
                className="rounded-full p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-600"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
