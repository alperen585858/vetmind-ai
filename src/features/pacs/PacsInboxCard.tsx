import { Inbox } from 'lucide-react'
import { LocalizedLink } from '../../shared/shell/LocalizedLink'
import { useLocale } from '../../shared/shell/LocaleContext'
import { PacsInboxNotice } from './PacsInboxNotice'
import { PacsStudyList } from './PacsStudyList'
import { usePacsInbox } from '../../shared/hooks/usePacsInbox'

const SHOWN = 4

/** Dashboard: the newest studies from the PACS. Hidden when there are none. */
export function PacsInboxCard() {
  const { t } = useLocale()
  const { items, failed, reload, remove } = usePacsInbox()
  if (!failed && !items?.length) return null

  return (
    <section aria-labelledby="pacs-inbox-title" className="vm-fade-up">
      <div className="mb-2 flex items-center justify-between gap-2 px-1">
        <h2 id="pacs-inbox-title" className="flex items-center gap-2 font-display text-base font-semibold text-navy-900">
          <Inbox className="h-4 w-4 text-teal-700" aria-hidden />
          {t('pacs.inboxTitle')}
          {items && <span className="rounded-full bg-teal-600 px-2 py-0.5 text-xs font-semibold tabular-nums text-white">{items.length}</span>}
        </h2>
        {items && items.length > SHOWN ? (
          <LocalizedLink to="/pacs" className="whitespace-nowrap text-sm font-medium text-teal-700 hover:underline">
            {t('dashboard.viewAll')}
          </LocalizedLink>
        ) : null}
      </div>
      {failed && <PacsInboxNotice hasSnapshot={items !== null} onRetry={reload} />}
      {items && items.length > 0 && <PacsStudyList items={items.slice(0, SHOWN)} onRemoved={remove} />}
    </section>
  )
}
