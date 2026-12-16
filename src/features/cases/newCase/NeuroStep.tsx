import type { Dispatch, SetStateAction } from 'react'
import { Lightbulb } from 'lucide-react'
import { Button } from '../../../shared/ui/Button'
import { NORMAL_NEURO, NOT_EVALUATED } from '../../../shared/lib/neuroExam'
import { neuroValueText } from '../../../shared/lib/neuroValueText'
import { useLocale } from '../../../shared/shell/LocaleContext'
import type { LocalizationHint } from '../../../shared/lib/neuroLocalization'
import type { NeuroExam } from '../../../shared/types'
import { CN, EMPTY_NEURO, LIMBS } from './constants'
import { Checks, Field, Pills } from './fields'

export function NeuroStep({
  neuro,
  setNeuro,
  hint,
}: {
  neuro: NeuroExam
  setNeuro: Dispatch<SetStateAction<NeuroExam>>
  hint: LocalizationHint | null
}) {
  const { t, locale } = useLocale()
  const v = (value: string) => neuroValueText(value, locale)
  const N = <K extends keyof NeuroExam>(k: K, v: NeuroExam[K]) => setNeuro((n) => ({ ...n, [k]: v }))
  return (
    <div className="grid animate-fade-up gap-6 xl:grid-cols-3">
      <div className="space-y-6 xl:col-span-2">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <h2 className="text-lg font-semibold text-navy-900">{t('newCase.neuroTitle')}</h2>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => setNeuro(NORMAL_NEURO)}>
              {t('newCase.neuroAllNormal')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setNeuro(EMPTY_NEURO)}>
              {t('common.clear')}
            </Button>
          </div>
        </div>
        <Field label={t('newCase.neuroConsciousness')}><Pills options={['Uyanık', 'Depresif', 'Stupor', 'Koma', NOT_EVALUATED] as const} value={neuro.consciousness} onChange={(x) => N('consciousness', x)} label={v} /></Field>
        <div className="grid gap-6 md:grid-cols-2">
          <Field label={t('newCase.neuroGait')}><Pills options={['Normal', 'Ataksi', 'Parezi', 'Pleji', NOT_EVALUATED] as const} value={neuro.gait} onChange={(x) => N('gait', x)} label={v} /></Field>
          <Field label={t('newCase.neuroLimbs')}><Checks options={LIMBS} value={neuro.limbs} onChange={(x) => N('limbs', x)} label={v} /></Field>
        </div>
        <div className="grid gap-6 md:grid-cols-2">
          <Field label={t('newCase.neuroPosturalFore')}><Pills options={['Normal', 'Azalmış', 'Yok', NOT_EVALUATED] as const} value={neuro.posturalThoracic} onChange={(x) => N('posturalThoracic', x)} label={v} /></Field>
          <Field label={t('newCase.neuroPosturalHind')}><Pills options={['Normal', 'Azalmış', 'Yok', NOT_EVALUATED] as const} value={neuro.posturalPelvic} onChange={(x) => N('posturalPelvic', x)} label={v} /></Field>
          <Field label={t('newCase.neuroReflexThoracic')}><Pills options={['Normal', 'Azalmış', 'Artmış', NOT_EVALUATED] as const} value={neuro.reflexThoracic} onChange={(x) => N('reflexThoracic', x)} label={v} /></Field>
          <Field label={t('newCase.neuroReflexPelvic')}><Pills options={['Normal', 'Azalmış', 'Artmış', NOT_EVALUATED] as const} value={neuro.reflexPelvic} onChange={(x) => N('reflexPelvic', x)} label={v} /></Field>
        </div>
        <Field label={t('newCase.neuroCranial')}>
          <div className="space-y-2">
            <Pills
              options={['Normal', 'Bulgu var', NOT_EVALUATED] as const}
              value={neuro.cranialNervesStatus}
              onChange={(x) => setNeuro((n) => ({ ...n, cranialNervesStatus: x, cranialNerves: x === 'Bulgu var' ? n.cranialNerves : [] }))}
              label={v}
            />
            {neuro.cranialNervesStatus === 'Bulgu var' && (
              <Checks options={CN} value={neuro.cranialNerves} onChange={(x) => N('cranialNerves', x)} label={v} />
            )}
          </div>
        </Field>
        <div className="grid gap-6 md:grid-cols-2">
          <Field label={t('newCase.neuroDeepPain')}><Pills options={['Var', 'Yok', NOT_EVALUATED] as const} value={neuro.deepPain} onChange={(x) => N('deepPain', x)} label={v} /></Field>
          <Field label={t('newCase.neuroHyperesthesia')}><Pills options={['Yok', 'Servikal', 'Torakolomber', 'Lumbosakral', NOT_EVALUATED] as const} value={neuro.hyperesthesia} onChange={(x) => N('hyperesthesia', x)} label={v} /></Field>
        </div>
      </div>
      <div>
        <div className="sticky top-24 rounded-xl border border-teal-200 bg-gradient-to-b from-teal-50 to-white p-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-teal-800">
            <Lightbulb className="h-4 w-4" /> {t('newCase.neuroHintTitle')}
          </div>
          {hint ? (
            <>
              <p className="mt-3 text-2xl font-bold text-navy-900">{hint.region}</p>
              <p className="mt-2 text-sm text-navy-700">{hint.text}</p>
            </>
          ) : (
            <p className="mt-3 text-sm text-slate-500">{t('newCase.neuroHintEmpty')}</p>
          )}
          {neuro.deepPain === 'Değerlendirilmedi' && (
            <p className="mt-4 rounded-lg bg-amber-50 p-3 text-xs text-amber-900 ring-1 ring-inset ring-amber-200">{t('newCase.neuroDeepPainWarning')}</p>
          )}
        </div>
      </div>
    </div>
  )
}
