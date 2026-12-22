import { Crosshair, Pencil, Trash2 } from 'lucide-react'
import { ApiError } from '../../api/client'
import type { LesionMask } from '../../api/lesionMasks'
import type { LesionPainter } from '../../hooks/useLesionMasks'
import { volumeText } from '../../lib/lesionMask'
import { userErrorMessage } from '../../lib/apiErrors'
import { useLocale } from '../../shell/LocaleContext'
import { useConfirm } from '../../ui/useConfirm'

/** The lesion texts load with the viewer, not with the first page, so they are not in `apiErrors`. */
function saveError(error: unknown, t: (key: string) => string): string {
  const key = `lesions.error.${error instanceof ApiError ? error.code : ''}`
  const own = t(key)
  return own && own !== key ? own : userErrorMessage(error, t)
}

/** Painted lesions under the viewer, each with its volume, or why there is none. */
export function LesionList({
  painter,
  mySubject,
  locked,
  onShow,
  flush = false,
}: {
  painter: LesionPainter
  mySubject?: string | null
  locked: boolean
  onShow: (mask: LesionMask) => void
  /** Reading room: shares the last line of the dark frame. */
  flush?: boolean
}) {
  const { t, locale } = useLocale()
  const [ask, confirmDialog] = useConfirm()
  const { masks, failure, draft, dirty } = painter
  const icon = `rounded p-1 ${flush ? 'text-slate-300 hover:bg-white/10 hover:text-white' : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'}`
  const quiet = flush ? 'text-slate-400' : 'text-slate-500'
  const edit = async (m: LesionMask) => {
    if (dirty && !(await ask({ text: t('lesions.discardAsk'), action: t('lesions.discard'), danger: true }))) return
    painter.edit(m)
    onShow(m)
  }
  const remove = async (m: LesionMask) => {
    if (!(await ask({ text: t('lesions.deleteAsk'), action: t('lesions.delete'), danger: true }))) return
    if (draft.maskId === m.mask_id) painter.discard()
    await painter.remove(m.mask_id)
  }
  return (
    <section
      className={
        flush
          ? 'min-w-0 flex-1 overflow-y-auto border-l border-white/10 px-3 py-2 text-sm'
          : 'rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm'
      }
      data-testid="lesions"
    >
      <h4
        className={`font-medium ${flush ? 'text-slate-300' : 'text-slate-700'}`}
        title={flush && masks.length === 0 ? t('lesions.empty') : undefined}
      >
        {t('lesions.title', { count: masks.length })}
      </h4>
      {failure ? (
        <p role="alert" className={`mt-2 flex flex-wrap items-center gap-2 text-xs ${flush ? 'text-rose-300' : 'text-rose-700'}`}>
          {failure.kind === 'load' ? t('lesions.loadFailed') : `${t('lesions.saveFailed')} ${saveError(failure.error, t)}`}
          <button type="button" className="font-semibold underline" onClick={painter.reload}>
            {t(failure.kind === 'load' ? 'common.retry' : 'lesions.refresh')}
          </button>
        </p>
      ) : null}
      {masks.length === 0 ? (
        // Under the image every line costs image height, so the hint is a tooltip there.
        failure || flush ? null : <p className={`mt-1 text-xs ${quiet}`}>{t('lesions.empty')}</p>
      ) : (
        <ul className={`mt-1 divide-y ${flush ? 'divide-white/10' : 'divide-slate-100'}`}>
          {masks.map((m, i) => {
            const mine = !mySubject || m.author_subject === mySubject
            return (
              <li key={m.mask_id} className="flex items-center gap-2 py-1.5" data-testid="lesion">
                <span className="min-w-0 flex-1">
                  <span className={`font-medium ${flush ? 'text-slate-100' : 'text-slate-800'}`}>
                    {m.label || t('lesions.unnamed', { n: i + 1 })}
                  </span>
                  {m.volume_mm3 != null ? (
                    <span className={`ml-2 whitespace-nowrap tabular-nums ${flush ? 'text-slate-300' : 'text-slate-600'}`}>{volumeText(m.volume_mm3, locale)}</span>
                  ) : null}
                  <span className="ml-2 text-xs text-slate-400">{mine ? t('viewerMarks.mine') : m.author_subject}</span>
                  <span className={`block text-xs ${quiet}`}>
                    {t('lesions.size3d', { voxels: m.voxel_count.toLocaleString(locale), slices: m.slices.length })}
                    {m.volume_problem ? ` · ${t(`lesions.problem.${m.volume_problem}`)}` : ''}
                  </span>
                </span>
                <button type="button" className={icon} onClick={() => onShow(m)} title={t('viewerMarks.show')} aria-label={t('viewerMarks.show')}>
                  <Crosshair className="h-4 w-4" aria-hidden />
                </button>
                {mine && !locked ? (
                  <>
                    <button type="button" className={icon} onClick={() => void edit(m)} title={t('lesions.edit')} aria-label={t('lesions.edit')}>
                      <Pencil className="h-4 w-4" aria-hidden />
                    </button>
                    <button type="button" className={icon} onClick={() => void remove(m)} title={t('lesions.delete')} aria-label={t('lesions.delete')}>
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </button>
                  </>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
      {locked && masks.length ? <p className={`mt-1 text-xs ${quiet}`}>{t('lesions.locked')}</p> : null}
      {confirmDialog}
    </section>
  )
}
