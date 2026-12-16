import { useEffect, useState } from 'react'
import { Inbox, RefreshCw, Settings } from 'lucide-react'
import { useApp } from '../../shared/shell/AppContext'
import { useLocalizedNavigate } from '../../shared/hooks/useLocalizedNavigate'
import { getPacsStatus } from '../../shared/api'
import { useLocale } from '../../shared/shell/LocaleContext'
import type { PacsStatus } from '../../shared/types'
import { Button } from '../../shared/ui/Button'
import { Card } from '../../shared/ui/Card'
import { EmptyState } from '../../shared/ui/EmptyState'
import { PageHeader } from '../../shared/ui/PageHeader'
import { PacsInboxNotice } from './PacsInboxNotice'
import { silentDays } from './pacsSilence'
import { PacsStudyList } from './PacsStudyList'
import { usePacsInbox } from '../../shared/hooks/usePacsInbox'

/** Menu → "Gelen Tetkikler": every study the clinic's PACS sent that no case was made from yet. */
export default function PacsInbox() {
  const { t, intlLocale } = useLocale()
  const { role } = useApp()
  const nav = useLocalizedNavigate()
  const isOwner = role === 'clinic_owner'
  const { items, failed, reload, remove } = usePacsInbox()
  const [status, setStatus] = useState<PacsStatus | null>(null)

  useEffect(() => {
    void getPacsStatus()
      .then(setStatus)
      .catch(() => setStatus(null))
  }, [items])

  const last = status?.last_used_at
    ? new Date(status.last_used_at).toLocaleString(intlLocale, {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : null
  const silent = status?.configured ? silentDays(status.last_used_at) : null

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('pacs.pageTitle')}
        subtitle={t('pacs.pageHint')}
        actions={
          <Button size="sm" variant="secondary" icon={<RefreshCw className="h-4 w-4" />} onClick={reload}>
            {t('pacs.refresh')}
          </Button>
        }
      />

      {status ? (
        <Card className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${
              silent ? 'bg-amber-50 text-amber-800' : status.configured ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${silent ? 'bg-amber-500' : status.configured ? 'bg-emerald-500' : 'bg-slate-400'}`}
              aria-hidden
            />
            {silent ? t('pacs.statusSilent', { days: silent }) : status.configured ? t('pacs.statusOn') : t('pacs.statusOff')}
          </span>
          <span className="text-slate-600">
            {status.configured
              ? last
                ? `${t('pacs.lastUsed', { date: last })}${silent ? ` · ${t('pacs.silentHint')}` : ''}`
                : t('pacs.noSendYet')
              : isOwner
                ? t('pacs.notConnectedOwnerHint')
                : t('pacs.notConnectedHint')}
          </span>
          {isOwner ? (
            <Button
              size="sm"
              variant="secondary"
              className="ml-auto"
              icon={<Settings className="h-4 w-4" />}
              onClick={() => nav('/ayarlar')}
            >
              {t('pacs.manage')}
            </Button>
          ) : null}
        </Card>
      ) : null}

      {failed && <PacsInboxNotice hasSnapshot={items !== null} onRetry={reload} />}
      {items === null && !failed && (
        <p role="status" className="px-4 py-3 text-sm text-slate-600">{t('common.loading')}</p>
      )}
      {items?.length === 0 && !failed && (
        <Card>
          <EmptyState icon={<Inbox className="h-5 w-5" />} title={t('pacs.emptyTitle')} text={t('pacs.emptyHint')} />
        </Card>
      )}
      {items && items.length > 0 && (
        <>
          {isOwner ? <p className="px-1 text-xs text-slate-500">{t('pacs.ownerReadOnly')}</p> : null}
          <PacsStudyList items={items} onRemoved={remove} readOnly={isOwner} />
        </>
      )}
    </div>
  )
}
