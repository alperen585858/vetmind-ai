import { useRef, type ChangeEvent, type InputHTMLAttributes } from 'react'
import { FileScan, FolderOpen } from 'lucide-react'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { Button } from '../../../shared/ui/Button'
import type { DicomPatientField } from '../../../shared/lib/dicomPatientFill'

const FIELD_KEYS: Record<DicomPatientField, string> = {
  name: 'newCase.patientName',
  ownerName: 'ownerContact.nameLabel',
  species: 'newCase.species',
  breed: 'newCase.breed',
  sex: 'newCase.sex',
  neutered: 'newCase.neutered',
  age: 'newCase.ageYears',
  weight: 'newCase.weightKg',
}

/**
 * On the patient step: pick the images first and let their own patient tags fill the empty
 * fields. The files stay chosen for the upload step.
 */
export function DicomFillCard({
  fileCount,
  reading,
  filled,
  onAddFiles,
}: {
  fileCount: number
  reading: boolean
  filled: DicomPatientField[]
  onAddFiles: (list: FileList | null) => void
}) {
  const { t } = useLocale()
  const filesRef = useRef<HTMLInputElement>(null)
  const folderRef = useRef<HTMLInputElement>(null)
  const pick = (e: ChangeEvent<HTMLInputElement>) => {
    onAddFiles(e.target.files)
    e.target.value = ''
  }
  return (
    <div className="mb-5 rounded-2xl border border-sky-100 bg-sky-50/60 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <FileScan className="h-5 w-5 shrink-0 text-sky-600" aria-hidden />
        <p className="vm-fill-hint min-w-[11rem] flex-1 text-sm text-slate-600">{t('newCase.fillFromDicomHint')}</p>
        <Button size="sm" variant="secondary" onClick={() => filesRef.current?.click()} icon={<FileScan className="h-4 w-4" />}>
          {t('newCase.fillFromDicom')}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => folderRef.current?.click()} icon={<FolderOpen className="h-4 w-4" />}>
          {t('newCase.fillFromDicomFolder')}
        </Button>
      </div>
      <input
        ref={filesRef}
        type="file"
        multiple
        accept=".dcm,.dicom,.ima,.img,application/dicom,*/*"
        className="hidden"
        onChange={pick}
        data-testid="dicom-fill-input"
      />
      <input
        ref={folderRef}
        type="file"
        multiple
        className="hidden"
        onChange={pick}
        {...({ webkitdirectory: '', directory: '' } as InputHTMLAttributes<HTMLInputElement>)}
      />
      {fileCount > 0 && (
        <p className="mt-3 text-sm text-slate-700" role="status">
          {reading
            ? t('newCase.dicomReading', { count: fileCount })
            : filled.length
              ? t('newCase.dicomFilled', { fields: filled.map((f) => t(FIELD_KEYS[f])).join(', ') })
              : t('newCase.dicomNothingToFill', { count: fileCount })}
        </p>
      )}
    </div>
  )
}
