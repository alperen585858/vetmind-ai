import { useEffect, useState } from 'react'
import { Clock } from 'lucide-react'
import { getAnalysisQuota, type AnalysisQuota } from '../api'
import { useLocale } from '../shell/LocaleContext'

function timeOf(iso: string | null, locale: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString(locale === 'en' ? 'en-GB' : 'tr-TR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** Says up front when image analysis cannot run (quota spent) or runs on the fallback model. */
export function AiQuotaNotice({ className = '' }: { className?: string }) {
  const { t, locale } = useLocale()
  const [quota, setQuota] = useState<AnalysisQuota | null>(null)

  useEffect(() => {
    const ctrl = new AbortController()
    getAnalysisQuota(ctrl.signal)
      .then(setQuota)
      .catch(() => setQuota(null)) // a missing notice must never block the page
    return () => ctrl.abort()
  }, [])

  if (!quota || quota.state === 'ok') return null
  const blocked = quota.state === 'blocked'
  const until = timeOf(quota.blocked_until, locale)
  return (
    <div
      role="status"
      className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
        blocked ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-sky-200 bg-sky-50 text-sky-900'
      } ${className}`}
    >
      <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div>
        <p className="font-semibold">{blocked ? t('quota.blockedTitle') : t('quota.fallbackTitle')}</p>
        <p>
          {blocked
            ? t('quota.blockedBody', { until: until || '—' })
            : t('quota.fallbackBody', { model: quota.fallback_model ?? '', until: until || '—' })}
        </p>
      </div>
    </div>
  )
}
