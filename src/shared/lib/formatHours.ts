import type { TranslateFn } from '../../i18n'

/** 0.5 → "30 dk", 5.25 → "5 sa 15 dk", 50 → "2 gün 2 sa". */
export function formatHours(hours: number, t: TranslateFn): string {
  const totalMin = Math.max(0, Math.round(hours * 60))
  if (totalMin < 60) return t('time.minutes', { m: totalMin })
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  if (h < 24) return m ? t('time.hoursMinutes', { h, m }) : t('time.hours', { h })
  const d = Math.floor(h / 24)
  const rh = h % 24
  return rh ? t('time.daysHours', { d, h: rh }) : t('time.days', { d })
}
