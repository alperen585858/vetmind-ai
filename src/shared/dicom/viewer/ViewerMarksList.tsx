import { Crosshair, Trash2 } from 'lucide-react'
import type { ViewerMark } from '../../api/marks'
import { useLocale } from '../../shell/LocaleContext'

/**
 * #347: the reader's kept measurements under the viewer. Each one can be shown on its slice;
 * only its author deletes it, and nothing changes once the report is approved.
 */
export function ViewerMarksList({
  marks,
  mySubject,
  locked,
  error,
  onRetry,
  onShow,
  onDelete,
  flush = false,
}: {
  marks: ViewerMark[]
  mySubject?: string | null
  locked: boolean
  /** Already translated; with a retry when the list could not load. */
  error?: string | null
  onRetry?: () => void
  onShow: (mark: ViewerMark) => void
  onDelete: (mark: ViewerMark) => void
  /** Reading room: shares the last line of the dark frame with the key images. */
  flush?: boolean
}) {
  const { t } = useLocale()
  return (
    <details
      className={
        flush
          ? 'min-w-0 flex-1 overflow-y-auto px-3 py-2 text-sm'
          : 'rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm'
      }
      open={marks.length > 0}
    >
      <summary className={`cursor-pointer select-none font-medium ${flush ? 'text-slate-300' : 'text-slate-700'}`}>
        {t('viewerMarks.title', { count: marks.length })}
      </summary>
      {error ? (
        <p role="alert" className={`mt-2 flex flex-wrap items-center gap-2 text-xs ${flush ? 'text-rose-300' : 'text-rose-700'}`}>
          {error}
          {onRetry ? (
            <button type="button" className="font-semibold underline" onClick={onRetry}>
              {t('common.retry')}
            </button>
          ) : null}
        </p>
      ) : null}
      {marks.length === 0 ? (
        <p className={`mt-2 text-xs ${flush ? 'text-slate-400' : 'text-slate-500'}`}>{t('viewerMarks.empty')}</p>
      ) : (
        <ul className={`mt-2 divide-y ${flush ? 'divide-white/10' : 'divide-slate-100'}`}>
          {marks.map((m) => {
            const mine = !mySubject || m.author_subject === mySubject
            return (
              <li key={m.mark_id} className="flex items-center gap-2 py-1.5" data-testid="viewer-mark">
                <span className="min-w-0 flex-1 truncate">
                  <span className={`font-medium ${flush ? 'text-slate-100' : 'text-slate-800'}`}>{t(`viewerMarks.kind.${m.kind}`)}</span>
                  {m.label ? <span className={`ml-2 tabular-nums ${flush ? 'text-slate-300' : 'text-slate-600'}`}>{m.label}</span> : null}
                  <span className="ml-2 text-xs text-slate-400">{mine ? t('viewerMarks.mine') : m.author_subject}</span>
                </span>
                <button
                  type="button"
                  className={`rounded p-1 ${flush ? 'text-slate-300 hover:bg-white/10 hover:text-white' : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'}`}
                  onClick={() => onShow(m)}
                  title={t('viewerMarks.show')}
                  aria-label={t('viewerMarks.show')}
                >
                  <Crosshair className="h-4 w-4" aria-hidden />
                </button>
                {mine && !locked ? (
                  <button
                    type="button"
                    className={`rounded p-1 ${flush ? 'text-slate-300 hover:bg-white/10 hover:text-rose-300' : 'text-slate-500 hover:bg-rose-50 hover:text-rose-700'}`}
                    onClick={() => onDelete(m)}
                    title={t('viewerMarks.delete')}
                    aria-label={t('viewerMarks.delete')}
                  >
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </button>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
      {locked ? <p className={`mt-2 text-xs ${flush ? 'text-slate-400' : 'text-slate-500'}`}>{t('viewerMarks.locked')}</p> : null}
    </details>
  )
}
