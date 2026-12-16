import { useState, type FormEvent } from 'react'
import { setClinicName } from '../../shared/api'
import { toastErrorBody } from '../../shared/lib/apiErrors'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import { Button } from '../../shared/ui/Button'

/** Clinic owner: the clinic's name as it will stand on new reports. */
export function ClinicNameCard({ name, onSaved }: { name: string; onSaved: (name: string) => void }) {
  const { t } = useLocale()
  const { pushToast } = useApp()
  const [value, setValue] = useState(name)
  const [busy, setBusy] = useState(false)

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      const saved = (await setClinicName(value)).name ?? ''
      setValue(saved)
      onSaved(saved)
      pushToast({ tone: 'success', title: t('clinicName.saved') })
    } catch (err) {
      pushToast({ tone: 'error', title: t('clinicName.failed'), body: toastErrorBody(err, t) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      onSubmit={(e) => void save(e)}
      className="flex flex-col gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center"
    >
      <label className="flex-1 text-sm font-semibold text-[#102a43]">
        {t('clinicName.label')}
        <input
          className="input mt-1 font-normal"
          value={value}
          maxLength={120}
          autoComplete="organization"
          aria-describedby="clinic-name-hint"
          onChange={(e) => setValue(e.target.value)}
        />
        <span id="clinic-name-hint" className="mt-1 block text-xs font-normal text-slate-500">
          {t('clinicName.hint')}
        </span>
      </label>
      <Button type="submit" size="sm" disabled={busy || value.trim() === name}>
        {t('common.save')}
      </Button>
    </form>
  )
}
