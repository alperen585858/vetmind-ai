import { useLocale } from '../../shared/shell/LocaleContext'

export function PacsInboxNotice({ hasSnapshot, onRetry }: { hasSnapshot: boolean; onRetry: () => void }) {
  const { t } = useLocale()
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <p role="status">{t(hasSnapshot ? 'pacs.inboxStale' : 'pacs.inboxUnavailable')}</p>
      <button type="button" onClick={onRetry} className="font-semibold underline">
        {t('common.retry')}
      </button>
    </div>
  )
}
