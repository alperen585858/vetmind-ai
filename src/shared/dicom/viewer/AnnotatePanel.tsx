import { useEffect, useState } from 'react'
import { useLocale } from '../../shell/LocaleContext'
import type { AnnotateLabelChoice, AnnotateLabelOption } from './viewerParts'

/**
 * Small panel under a drawn box: for a new box the radiologist picks which finding it is
 * (one of this case's findings, or a new finding type), then saves. Each saved box is a
 * training label once the report is approved.
 */
export function AnnotatePanel({
  mode,
  error,
  busy,
  options,
  onSave,
  onCancel,
}: {
  mode: 'create' | 'edit' | null
  error: string | null
  busy: boolean
  options: AnnotateLabelOption[]
  onSave: (label?: AnnotateLabelChoice) => void
  onCancel: () => void
}) {
  const { t } = useLocale()
  const [value, setValue] = useState('')
  const [text, setText] = useState('')
  const picking = mode === 'create' && options.length > 0
  const selected = options.find((o) => o.value === value)

  // A fresh box starts with nothing picked, so a label is always a conscious choice.
  useEffect(() => {
    if (mode === 'create') {
      setValue('')
      setText('')
    }
  }, [mode])

  const canSave = !busy && (!picking || (selected && (!selected.needsText || text.trim())))
  const save = () => {
    if (!picking) return onSave()
    if (!selected) return
    const choice = selected.choice
    onSave('code' in choice ? { code: choice.code, text: text.trim() || undefined } : choice)
  }
  const caseOptions = options.filter((o) => o.group === 'case')
  const newOptions = options.filter((o) => o.group === 'new')

  return (
    // The panel sits inside the image stage: without stopping these, pressing Save/Cancel or
    // opening the list starts a new (empty) box under the box tool and the drawn one is lost.
    <div
      className="absolute bottom-3 right-3 z-10 flex w-[min(100%-1.5rem,300px)] cursor-default flex-col gap-2 rounded-xl border border-white/15 bg-[#0b1727]/95 p-3 text-xs text-slate-100 shadow-lg backdrop-blur"
      onPointerDown={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      {error ? <p className="text-amber-300">{error}</p> : null}
      {mode ? (
        <>
          <p className="font-semibold text-white">{mode === 'edit' ? t('dicom.viewer.annotateEditBox') : t('dicom.viewer.annotateNewBox')}</p>
          {picking ? (
            <>
              <label className="flex flex-col gap-1">
                <span className="text-slate-400">{t('dicom.viewer.annotateWhich')}</span>
                <select
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  className="rounded-lg border border-white/15 bg-[#132238] px-2 py-1.5 text-xs text-white focus:outline-none focus:ring-2 focus:ring-teal-400"
                  autoFocus
                >
                  <option value="" disabled>
                    {t('dicom.viewer.annotatePick')}
                  </option>
                  {caseOptions.length ? (
                    <optgroup label={t('dicom.viewer.annotateCaseFindings')}>
                      {caseOptions.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </optgroup>
                  ) : null}
                  {newOptions.length ? (
                    <optgroup label={t('dicom.viewer.annotateNewFinding')}>
                      {newOptions.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </optgroup>
                  ) : null}
                </select>
              </label>
              {selected?.needsText ? (
                <input
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  maxLength={200}
                  placeholder={t('dicom.viewer.annotateDescribe')}
                  className="rounded-lg border border-white/15 bg-[#132238] px-2 py-1.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-teal-400"
                />
              ) : null}
            </>
          ) : null}
          <div className="flex items-center justify-end gap-1.5">
            <button type="button" className="rounded-lg bg-white/10 px-3 py-1 text-slate-200 hover:bg-white/15" disabled={busy} onClick={onCancel}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="rounded-lg bg-[#0D827B] px-3 py-1 font-semibold text-white hover:bg-[#0b6f69] disabled:opacity-50"
              disabled={!canSave}
              onClick={save}
            >
              {busy ? '…' : t('common.save')}
            </button>
          </div>
        </>
      ) : null}
    </div>
  )
}
