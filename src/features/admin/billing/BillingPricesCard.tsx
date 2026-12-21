import { useEffect, useState } from 'react'
import { Loader2, Tags } from 'lucide-react'
import { getBillingPrices, saveBillingPrices, type BillingPriceList } from '../../../shared/api'
import { toastErrorBody } from '../../../shared/lib/apiErrors'
import { useApp } from '../../../shared/shell/AppContext'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { Button } from '../../../shared/ui/Button'
import { Card, CardHeader } from '../../../shared/ui/Card'

const MODALITIES = ['MR', 'CT', 'XR', 'OTHER'] as const
const SURCHARGES = [
  ['high', 'Yüksek'],
  ['urgent', 'Acil'],
  ['stat', 'STAT'],
] as const

/** Admin: base price per modality and surcharge per urgency; statements use the saved list. */
export function BillingPricesCard({ onSaved }: { onSaved?: () => void }) {
  const { t } = useLocale()
  const { pushToast } = useApp()
  const [prices, setPrices] = useState<BillingPriceList | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    getBillingPrices()
      .then(setPrices)
      .catch((err) => pushToast({ tone: 'error', title: t('billing.loadFailed'), body: toastErrorBody(err, t) }))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once
  }, [])

  const setNumber = (group: 'base' | 'surcharge', key: string, raw: string) => {
    if (!prices) return
    const value = raw === '' ? undefined : Number(raw)
    setPrices({ ...prices, [group]: { ...prices[group], [key]: Number.isFinite(value) ? value : undefined } })
  }

  const save = async () => {
    if (!prices) return
    setSaving(true)
    try {
      setPrices(await saveBillingPrices(prices))
      pushToast({ tone: 'success', title: t('billing.saved') })
      onSaved?.()
    } catch (err) {
      pushToast({ tone: 'error', title: t('billing.saveFailed'), body: toastErrorBody(err, t) })
    } finally {
      setSaving(false)
    }
  }

  const input = (group: 'base' | 'surcharge', key: string, label: string) => (
    <label key={`${group}-${key}`} className="text-xs text-slate-600">
      {label}
      <input
        type="number"
        min={0}
        step="0.01"
        inputMode="decimal"
        className="input mt-1"
        value={(prices?.[group] as Record<string, number | undefined> | undefined)?.[key] ?? ''}
        onChange={(e) => setNumber(group, key, e.target.value)}
      />
    </label>
  )

  return (
    <Card>
      <CardHeader title={t('billing.pricesTitle')} subtitle={t('billing.pricesHint')} icon={<Tags className="h-5 w-5" />} />
      {!prices ? (
        <p className="flex items-center gap-2 px-5 pb-5 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {t('common.loading')}
        </p>
      ) : (
        <div className="space-y-4 px-5 pb-5">
          <label className="block text-xs text-slate-600">
            {t('billing.currency')}
            <input
              className="input mt-1 block w-28 uppercase"
              maxLength={3}
              value={prices.currency}
              onChange={(e) => setPrices({ ...prices, currency: e.target.value.toUpperCase() })}
            />
          </label>
          <fieldset>
            <legend className="text-xs font-semibold text-navy-900">{t('billing.basePrices')}</legend>
            <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {MODALITIES.map((m) => input('base', m, m))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="text-xs font-semibold text-navy-900">{t('billing.surcharges')}</legend>
            <div className="mt-2 grid grid-cols-3 gap-3">
              {SURCHARGES.map(([key, label]) => input('surcharge', key, t(`priority.${label}`)))}
            </div>
          </fieldset>
          <Button onClick={() => void save()} disabled={saving || prices.currency.length !== 3}>
            {saving ? t('admin.saving') : t('billing.save')}
          </Button>
        </div>
      )}
    </Card>
  )
}
