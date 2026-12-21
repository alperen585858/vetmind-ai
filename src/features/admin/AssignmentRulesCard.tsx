import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Loader2, Plus, Route, Save, Trash2 } from 'lucide-react'
import { getRadiologistAssignment, saveRadiologistAssignment } from '../../shared/api'
import { presentApiError } from '../../shared/lib/apiErrors'
import { modalityLabel, regionLabel } from '../../shared/lib/displayClean'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import type { AssignableRadiologist, RadiologistAssignmentPolicy, RadiologistAssignmentRule } from '../../shared/types'
import { Button } from '../../shared/ui/Button'
import { Card, CardHeader } from '../../shared/ui/Card'

const MODALITIES = ['MR', 'CT', 'XR']
const REGIONS = ['BRAIN', 'CERVICAL', 'THORACOLUMBAR', 'THORAX']
const selectCls =
  'w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm text-slate-800 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20'

function personLabel(r: AssignableRadiologist) {
  return r.display_name ? `${r.display_name} (${r.email})` : r.email
}

/** Rules can only name a radiologist who works for that clinic (or any, when no clinic is set). */
export function radiologistsFor(people: AssignableRadiologist[], clinicId?: string | null) {
  return clinicId ? people.filter((p) => p.clinic_id === clinicId) : people
}

/** Admin → Radiologists: who gets each case automatically once the vet sends it. */
/** `pageReady`: what stands above the card has its final height, so jumping to it lands right. */
export function AssignmentRulesCard({ pageReady }: { pageReady: boolean }) {
  const { pushToast } = useApp()
  const { t } = useLocale()
  const [policy, setPolicy] = useState<RadiologistAssignmentPolicy | null>(null)
  const [people, setPeople] = useState<AssignableRadiologist[]>([])
  const [saving, setSaving] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [params] = useSearchParams()
  const ref = useRef<HTMLDivElement>(null)
  const jumped = useRef(false)

  useEffect(() => {
    void getRadiologistAssignment()
      .then((s) => {
        setPolicy(s.policy)
        setPeople(s.radiologists)
      })
      .catch(() => setPolicy({ enabled: false, balance_rest: true, rules: [] }))
  }, [])

  const ready = pageReady && policy !== null
  useEffect(() => {
    // The admin home links here for late reports. Once: the page loads again after every payment.
    if (!ready || jumped.current || params.get('bolum') !== 'atama') return
    jumped.current = true
    ref.current?.scrollIntoView({ block: 'start' })
  }, [ready, params])

  const clinics = useMemo(
    () => [...new Set(people.map((p) => p.clinic_id).filter((c): c is string => Boolean(c)))].sort(),
    [people],
  )

  if (!policy) {
    return (
      <Card className="mt-5">
        <p className="flex items-center gap-2 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {t('assign.loading')}
        </p>
      </Card>
    )
  }

  const update = (next: RadiologistAssignmentPolicy) => {
    setPolicy(next)
    setDirty(true)
  }
  const setRule = (index: number, patch: Partial<RadiologistAssignmentRule>) =>
    update({ ...policy, rules: policy.rules.map((r, i) => (i === index ? { ...r, ...patch } : r)) })

  const addRule = () => {
    const first = people[0]
    if (!first) return
    update({ ...policy, rules: [...policy.rules, { reviewer_id: first.email, clinic_id: first.clinic_id ?? null }] })
  }

  const save = async () => {
    setSaving(true)
    try {
      const saved = await saveRadiologistAssignment(policy)
      setPolicy(saved.policy)
      setPeople(saved.radiologists)
      setDirty(false)
      pushToast({ tone: 'success', title: t('assign.saved') })
    } catch (err) {
      pushToast({ tone: 'error', title: t('assign.title'), body: presentApiError(err, t).message })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div ref={ref} className="scroll-mt-20">
    <Card className="mt-5">
      <CardHeader
        title={t('assign.title')}
        subtitle={t('assign.hint')}
        icon={<Route className="h-5 w-5" />}
        action={
          <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-700">
            <input
              type="checkbox"
              className="h-4 w-4 accent-teal-600"
              checked={policy.enabled}
              onChange={(e) => update({ ...policy, enabled: e.target.checked })}
            />
            {policy.enabled ? t('assign.on') : t('assign.off')}
          </label>
        }
      />

      <div className={`space-y-4 ${policy.enabled ? '' : 'opacity-60'}`}>
        {policy.rules.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-200 px-4 py-3 text-sm text-slate-500">{t('assign.noRules')}</p>
        ) : (
          <ol className="space-y-2">
            {policy.rules.map((rule, index) => {
              const options = radiologistsFor(people, rule.clinic_id)
              return (
                <li
                  key={rule.rule_id ?? index}
                  className="grid grid-cols-1 items-end gap-2 rounded-xl border border-slate-200 bg-slate-50/60 p-3 sm:grid-cols-2 lg:grid-cols-[2rem_1fr_1fr_1fr_auto_1.4fr_auto]"
                >
                  <span className="text-xs font-semibold text-slate-400 lg:pb-2">{index + 1}.</span>
                  <label className="text-xs text-slate-500">
                    {t('assign.clinic')}
                    <select
                      className={selectCls}
                      value={rule.clinic_id ?? ''}
                      onChange={(e) => {
                        const clinic = e.target.value || null
                        const allowed = radiologistsFor(people, clinic)
                        setRule(index, {
                          clinic_id: clinic,
                          reviewer_id: allowed.some((p) => p.email === rule.reviewer_id) ? rule.reviewer_id : (allowed[0]?.email ?? ''),
                        })
                      }}
                    >
                      <option value="">{t('assign.any')}</option>
                      {clinics.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-xs text-slate-500">
                    {t('assign.modality')}
                    <select className={selectCls} value={rule.modality ?? ''} onChange={(e) => setRule(index, { modality: e.target.value || null })}>
                      <option value="">{t('assign.any')}</option>
                      {MODALITIES.map((m) => (
                        <option key={m} value={m}>
                          {modalityLabel(t, m)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-xs text-slate-500">
                    {t('assign.region')}
                    <select
                      className={selectCls}
                      value={rule.anatomical_region ?? ''}
                      onChange={(e) => setRule(index, { anatomical_region: e.target.value || null })}
                    >
                      <option value="">{t('assign.any')}</option>
                      {REGIONS.map((r) => (
                        <option key={r} value={r}>
                          {regionLabel(t, r)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex items-center gap-2 pb-2 text-xs font-medium text-slate-600">
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-rose-600"
                      checked={Boolean(rule.urgent_only)}
                      onChange={(e) => setRule(index, { urgent_only: e.target.checked })}
                    />
                    {t('assign.urgentOnly')}
                  </label>
                  <label className="text-xs text-slate-500">
                    {t('assign.radiologist')}
                    <select className={selectCls} value={rule.reviewer_id} onChange={(e) => setRule(index, { reviewer_id: e.target.value })}>
                      {options.map((p) => (
                        <option key={p.email} value={p.email}>
                          {personLabel(p)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    onClick={() => update({ ...policy, rules: policy.rules.filter((_, i) => i !== index) })}
                    className="justify-self-end rounded-lg p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                    aria-label={t('assign.remove')}
                    title={t('assign.remove')}
                  >
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </button>
                </li>
              )
            })}
          </ol>
        )}

        <Button size="sm" variant="secondary" icon={<Plus className="h-4 w-4" />} onClick={addRule} disabled={people.length === 0}>
          {t('assign.addRule')}
        </Button>

        <label className="flex cursor-pointer items-start gap-2 rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-700">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-teal-600"
            checked={policy.balance_rest}
            onChange={(e) => update({ ...policy, balance_rest: e.target.checked })}
          />
          <span>
            <span className="font-medium">{t('assign.balance')}</span>
            <span className="block text-xs text-slate-500">{t('assign.balanceHint')}</span>
          </span>
        </label>

        {people.length ? (
          <div>
            <p className="mb-1 text-xs font-medium text-slate-500">{t('assign.load')}</p>
            <ul className="flex flex-wrap gap-2">
              {people.map((p) => (
                <li key={p.email} className="rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-700">
                  {p.display_name || p.email} · <span className="font-semibold tabular-nums">{p.open_cases}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <p className="text-xs leading-relaxed text-slate-500">{t('assign.footnote')}</p>
      </div>

      <div className="mt-4 flex justify-end">
        <Button size="sm" icon={<Save className="h-4 w-4" />} onClick={() => void save()} disabled={!dirty || saving}>
          {t('assign.save')}
        </Button>
      </div>
    </Card>
    </div>
  )
}
