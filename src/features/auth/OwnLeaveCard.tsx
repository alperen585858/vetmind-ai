import { useCallback, useEffect, useState } from 'react'
import { CalendarOff } from 'lucide-react'
import { getOwnLeave, saveOwnLeave, type OwnLeave } from '../../shared/api'
import { fmtDate } from '../../shared/lib/format'
import { currentLeave, localDay } from '../../shared/lib/leave'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import { Button } from '../../shared/ui/Button'
import { Card, CardHeader } from '../../shared/ui/Card'

/** A radiologist enters their own leave, so they need not ask the clinic owner. */
export function OwnLeaveCard() {
  const { t, locale } = useLocale()
  const { pushToast } = useApp()
  const [leave, setLeave] = useState<OwnLeave | null>(null)
  const [day, setDay] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  const show = (next: OwnLeave) => {
    setLeave(next)
    setDay(currentLeave(next.away_until) ?? '')
    setFailed(false)
  }
  const load = useCallback(() => {
    getOwnLeave().then(show).catch(() => setFailed(true))
  }, [])
  useEffect(load, [load])

  const save = async (next: string | null) => {
    setBusy(true)
    try {
      show(await saveOwnLeave(next))
      pushToast({ tone: 'success', title: t(next ? 'ownLeave.saved' : 'ownLeave.ended') })
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  const current = currentLeave(leave?.away_until)
  return (
    <Card>
      <CardHeader title={t('ownLeave.title')} subtitle={t('ownLeave.hint')} icon={<CalendarOff className="h-5 w-5" />} />
      <div className="space-y-3 p-5">
        {current ? (
          <p className="inline-flex rounded-full bg-sky-50 px-3 py-1 text-xs font-semibold text-sky-800 ring-1 ring-inset ring-sky-200">
            {t('ownLeave.active', { date: fmtDate(current, locale) })}
          </p>
        ) : null}
        {failed ? (
          <p role="alert" className="text-sm text-rose-700">
            {t('ownLeave.failed')}{' '}
            {leave ? null : (
              <button type="button" className="font-semibold text-teal-700 hover:underline" onClick={load}>
                {t('common.retry')}
              </button>
            )}
          </p>
        ) : null}
        {leave?.locked ? (
          <p className="text-sm text-slate-500">{t('ownLeave.locked')}</p>
        ) : leave ? (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              void save(day)
            }}
          >
            <label className="min-w-48 flex-1 text-sm font-medium text-navy-900">
              {t('ownLeave.last')}
              <input type="date" className="input mt-1" min={localDay()} value={day} onChange={(e) => setDay(e.target.value)} />
            </label>
            <Button type="submit" disabled={busy || !day || day === current}>
              {t('ownLeave.save')}
            </Button>
            {current ? (
              <Button type="button" variant="secondary" disabled={busy} onClick={() => void save(null)}>
                {t('ownLeave.end')}
              </Button>
            ) : null}
          </form>
        ) : null}
      </div>
    </Card>
  )
}
