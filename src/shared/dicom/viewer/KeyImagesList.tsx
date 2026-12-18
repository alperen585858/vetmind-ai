import { Crosshair, FilePlus2, Star, Trash2 } from 'lucide-react'
import type { ViewerMark } from '../../api/marks'
import { useLocale } from '../../shell/LocaleContext'

const ICON = 'rounded p-1 disabled:opacity-40'

/**
 * #411: slices the readers marked as key images. Each can be shown and put into the report as a
 * figure; only its author removes it, and nothing changes once the report is approved.
 */
export function KeyImagesList({
  images,
  mySubject,
  locked,
  current,
  onToggle,
  inReport,
  onAddToReport,
  onShow,
  onDelete,
  flush = false,
}: {
  images: ViewerMark[]
  mySubject?: string | null
  locked: boolean
  /** The reader's own key image of the slice on screen. */
  current: ViewerMark | null
  /** Marks or unmarks the slice on screen; absent while no slice is shown. */
  onToggle?: () => void
  inReport: (image: ViewerMark) => boolean
  /** Absent when the case has no draft to add to. */
  onAddToReport?: (image: ViewerMark) => void
  onShow: (image: ViewerMark) => void
  onDelete: (image: ViewerMark) => void
  /** Reading room: a line of the dark frame under the image; the hint is the button's tooltip. */
  flush?: boolean
}) {
  const { t } = useLocale()
  const icon = `${ICON} ${flush ? 'text-slate-300 hover:bg-white/10 hover:text-white' : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'}`
  return (
    <section
      className={
        flush
          ? 'max-h-[22%] shrink-0 overflow-y-auto border-t border-white/10 bg-[#0b1727] px-3 py-1.5 text-sm'
          : 'rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm'
      }
      data-testid="key-images"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className={`font-medium ${flush ? 'text-slate-300' : 'text-slate-700'}`}>{t('keyImages.title', { count: images.length })}</h4>
        {locked || !onToggle ? null : (
          <button
            type="button"
            aria-pressed={Boolean(current)}
            onClick={onToggle}
            title={flush ? t('keyImages.empty') : undefined}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold ${
              flush ? 'border-white/20 text-slate-100 hover:bg-white/10' : 'border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Star className={`h-3.5 w-3.5 ${current ? 'fill-amber-400 text-amber-500' : ''}`} aria-hidden />
            {t(current ? 'keyImages.unmark' : 'keyImages.mark')}
          </button>
        )}
      </div>
      {images.length === 0 ? flush ? null : (
        <p className="mt-1 text-xs text-slate-500">{t('keyImages.empty')}</p>
      ) : (
        <ul className={`mt-1 divide-y ${flush ? 'divide-white/10' : 'divide-slate-100'}`}>
          {images.map((m) => {
            const mine = !mySubject || m.author_subject === mySubject
            const added = inReport(m)
            return (
              <li key={m.mark_id} className="flex items-center gap-2 py-1.5" data-testid="key-image">
                <span className="min-w-0 flex-1 truncate">
                  <span className={`font-medium ${flush ? 'text-slate-100' : 'text-slate-800'}`}>{m.label || t('viewerMarks.kind.key')}</span>
                  <span className="ml-2 text-xs text-slate-400">{mine ? t('viewerMarks.mine') : m.author_subject}</span>
                </span>
                {added ? <span className={`text-xs font-semibold ${flush ? 'text-teal-300' : 'text-teal-700'}`}>{t('keyImages.inReport')}</span> : null}
                {!added && !locked && onAddToReport ? (
                  <button type="button" className={icon} onClick={() => onAddToReport(m)} title={t('keyImages.addToReport')} aria-label={t('keyImages.addToReport')}>
                    <FilePlus2 className="h-4 w-4" aria-hidden />
                  </button>
                ) : null}
                <button type="button" className={icon} onClick={() => onShow(m)} title={t('viewerMarks.show')} aria-label={t('viewerMarks.show')}>
                  <Crosshair className="h-4 w-4" aria-hidden />
                </button>
                {mine && !locked ? (
                  <button type="button" className={icon} onClick={() => onDelete(m)} title={t('keyImages.remove')} aria-label={t('keyImages.remove')}>
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </button>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
