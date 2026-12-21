import { useEffect, useState } from 'react'
import { PageHeader } from '../../shared/ui/PageHeader'
import { useLocale } from '../../shared/shell/LocaleContext'
import { listClinics } from '../../shared/api'
import type { BackendClinicSummary } from '../../shared/types'
import { BillingPricesCard } from './billing/BillingPricesCard'
import { BillingStatementCard } from './billing/BillingStatementCard'

/** Admin: the price list and each clinic's monthly statement (no money moves here). */
export default function AdminBilling() {
  const { t } = useLocale()
  const [clinics, setClinics] = useState<BackendClinicSummary[]>([])
  const [clinicId, setClinicId] = useState('')
  const [version, setVersion] = useState(0)

  useEffect(() => {
    listClinics()
      .then((rows) => {
        setClinics(rows)
        setClinicId((current) => current || rows.find((r) => !r.pending_owner)?.clinic_id || '')
      })
      .catch(() => setClinics([]))
  }, [])

  const picker = (
    <label className="text-xs text-slate-600">
      {t('billing.clinic')}
      <select
        aria-label={t('billing.clinic')}
        value={clinicId}
        onChange={(e) => setClinicId(e.target.value)}
        className="mt-1 block rounded-lg border-0 py-1.5 pl-3 pr-8 text-sm text-slate-900 ring-1 ring-slate-200 focus:ring-2 focus:ring-teal-400"
      >
        <option value="">{t('billing.pickClinic')}</option>
        {clinics.map((c) => (
          <option key={c.clinic_id} value={c.clinic_id}>
            {c.name ? `${c.name} (${c.clinic_id})` : c.clinic_id}
          </option>
        ))}
      </select>
    </label>
  )

  return (
    <>
      <PageHeader title={t('billing.pageTitle')} subtitle={t('billing.pageSubtitle')} />
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <div id="billing-prices" className="scroll-mt-24 xl:col-span-1">
          <BillingPricesCard onSaved={() => setVersion((v) => v + 1)} />
        </div>
        <div className="xl:col-span-2">
          <BillingStatementCard
            key={version}
            clinicId={clinicId}
            clinicPicker={picker}
            onShowPrices={() => document.getElementById('billing-prices')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
          />
        </div>
      </div>
    </>
  )
}
