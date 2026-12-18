import { MAX_DICOM_FILES, MAX_DICOM_FILE_BYTES, MAX_DICOM_TOTAL_BYTES, readDroppedFiles } from '../../../shared/lib/dicomFolder'
import { useId, useRef, useState, type ChangeEvent, type InputHTMLAttributes } from 'react'
import { AlertTriangle, CheckCircle2, FolderOpen, UploadCloud } from 'lucide-react'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { confidenceLabel, studyLabel } from '../../../shared/lib/displayClean'
import { vhsSpeciesFrom } from '../../../shared/lib/vhs'
import { Button } from '../../../shared/ui/Button'
import { DicomViewer } from '../../../shared/dicom/DicomViewer'
import type { DicomDemoKind, DicomUploadResponse, Patient } from '../../../shared/types'
import { countSeries, type SelectionSummary } from '../../../shared/lib/dicomIntakeSummary'
import { hasPatientWarning, type PatientCheck } from '../../../shared/lib/dicomPatientCheck'
import { DEMO_FIXTURES_ENABLED, formatFileSize } from './constants'
import type { DicomViewerState } from '../../../shared/hooks/useDicomViewerState'
import { usePageParts } from '../../../shared/shell/PageParts'

const DEMO_PREVIEWS: { kind: DicomDemoKind; label: string }[] = [
  { kind: 'brain_mri', label: 'Brain MRI' },
  { kind: 'cervical_mri', label: 'Cervical MRI' },
  { kind: 'thoracolumbar_mri', label: 'Thoracolumbar MRI' },
  { kind: 'brain_ct', label: 'Brain CT' },
  { kind: 'thorax_xr', label: 'Thorax XR' },
]

export function DicomIntake({
  species,
  dicomFiles,
  dicomPreview,
  viewer,
  submitting,
  imagingConsent,
  setImagingConsent,
  onAddFiles,
  onRemoveFile,
  onClearAll,
  onPreviewMetadata,
  uploadPct,
  selectionSummary,
  patientCheck,
  patientName,
  onEditPatient,
}: {
  species: Patient['species']
  dicomFiles: File[]
  dicomPreview: DicomUploadResponse | null
  viewer: DicomViewerState
  submitting: boolean
  imagingConsent: boolean
  setImagingConsent: (v: boolean) => void
  onAddFiles: (list: FileList | Promise<File[]> | null) => void
  onRemoveFile: (file: File) => void
  onClearAll: () => void
  onPreviewMetadata: (kind?: DicomDemoKind) => void
  uploadPct: number | null
  selectionSummary: SelectionSummary | null
  patientCheck: PatientCheck
  patientName: string
  onEditPatient: () => void
}) {
  const { SeriesExplorer } = usePageParts()
  const { t } = useLocale()
  const [drag, setDrag] = useState(false)
  const dicomInputRef = useRef<HTMLInputElement>(null)
  const dicomFolderRef = useRef<HTMLInputElement>(null)
  const handlePick = (event: ChangeEvent<HTMLInputElement>) => {
    onAddFiles(event.target.files)
    event.target.value = ''
  }
  const { frames, framesLoading } = viewer
  const isRadiograph =
    dicomPreview?.classification?.suggested_modality === 'XR' ||
    frames.some((f) => ['CR', 'DX', 'XR'].includes((f.modality ?? '').toUpperCase()))

  return (
    <>
      <div className="mb-4 rounded-xl border border-slate-200 bg-slate-50/80 p-4 text-sm text-slate-700">
        {t('newCase.dicomNote')}
      </div>
      <div
        onDragOver={(e) => {
          e.preventDefault()
          setDrag(true)
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault()
          setDrag(false)
          // Folders need their directory entries read; the plain FileList would be empty.
          onAddFiles(readDroppedFiles(e.dataTransfer))
        }}
        onClick={() => dicomInputRef.current?.click()}
        role="button"
        tabIndex={0}
        aria-label={t('dicom.dropHint')}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            dicomInputRef.current?.click()
          }
        }}
        className={`flex cursor-pointer focus-visible:ring-2 focus-visible:ring-teal-500 flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-12 text-center transition ${
          drag ? 'border-teal-500 bg-teal-50' : 'border-slate-300 bg-slate-50/50 hover:border-teal-400 hover:bg-teal-50/40'
        }`}
      >
        <UploadCloud className="h-10 w-10 text-teal-600" />
        <p className="mt-3 font-medium text-navy-900">{t('dicom.dropHint')}</p>
        <p className="mt-1 text-xs text-slate-500">{t('newCase.dicomLimits', { count: MAX_DICOM_FILES, fileMiB: MAX_DICOM_FILE_BYTES / 1048576, totalMiB: MAX_DICOM_TOTAL_BYTES / 1048576 })}</p>
        <input
          ref={dicomInputRef}
          onClick={(e) => e.stopPropagation()}
          type="file"
          multiple
          accept=".dcm,.dicom,.ima,.img,application/dicom,*/*"
          className="hidden"
          onChange={handlePick}
        />
      </div>
      <input
        ref={dicomFolderRef}
        type="file"
        multiple
        className="hidden"
        onChange={handlePick}
        {...({ webkitdirectory: '', directory: '' } as InputHTMLAttributes<HTMLInputElement>)}
      />
      {selectionSummary && (
        <SelectionSummaryCard summary={selectionSummary} files={dicomFiles} seriesCount={viewer.headersLoading ? null : countSeries(viewer.headers)} />
      )}
      {hasPatientWarning(patientCheck) && (
        <PatientCheckNotice check={patientCheck} formName={patientName} formSpecies={species} onEditPatient={onEditPatient} />
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="secondary" icon={<FolderOpen className="h-4 w-4" />} onClick={() => dicomFolderRef.current?.click()}>
          {t('dicom.selectFolder')}
        </Button>
        <Button variant="secondary" disabled={submitting || dicomFiles.length === 0} onClick={() => onPreviewMetadata()}>
          {submitting ? (uploadPct !== null ? t('newCase.uploadingPct', { pct: uploadPct }) : t('dicom.uploading')) : t('newCase.previewMetadata')}
        </Button>
        {DEMO_FIXTURES_ENABLED &&
          DEMO_PREVIEWS.map(({ kind, label }) => (
            <Button key={kind} variant="secondary" disabled={submitting} onClick={() => onPreviewMetadata(kind)}>
              {label}
            </Button>
          ))}
      </div>
      <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-3 text-sm leading-relaxed text-navy-800">
        <input
          type="checkbox"
          className="mt-0.5 h-4 w-4 rounded border-slate-300 text-teal-600 focus:ring-teal-500"
          checked={imagingConsent}
          onChange={(e) => setImagingConsent(e.target.checked)}
        />
        <span>{t('newCase.consentLabel')}</span>
      </label>
      {dicomFiles.length > 0 && (
        <div className="mt-5 grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(280px,32%)]">
          <div className="min-w-0">
            {framesLoading || frames.length > 0 ? (
              <>
              <DicomViewer
                frames={frames}
                loading={framesLoading}
                onActiveFrameChange={viewer.onActiveFrameChange}
                focusSopUid={viewer.focusSopUid}
                focusRequestId={viewer.focusRequestId}
                vhsEnabled={isRadiograph}
                vhsSpecies={vhsSpeciesFrom(species)}
              />
              {viewer.totalFiles > viewer.loadedCount && (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500" data-testid="dicom-viewer-budget">
                  <span>{t('dicom.loadedFiles', { loaded: viewer.loadedCount, total: viewer.totalFiles })} · {t('newCase.viewerPickSeriesHint')}</span>
                  <Button variant="secondary" disabled={framesLoading} onClick={viewer.loadMore}>
                    {t('dicom.loadMore')}
                  </Button>
                </div>
              )}
              </>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-4 text-sm text-slate-600">
                {t('newCase.viewerNoPixels')}
              </div>
            )}
          </div>
          <SeriesExplorer
            files={dicomFiles}
            frames={viewer.headerFrames.length ? [...frames, ...viewer.headerFrames] : frames}
            study={dicomPreview?.study}
            activeSeriesKey={viewer.activeSeriesKey}
            activeSopUid={viewer.activeSopUid}
            onRemoveFile={onRemoveFile}
            onClearAll={onClearAll}
            onSelectInstance={viewer.selectInstance}
          />
        </div>
      )}
      {dicomPreview && <DicomPreviewCard preview={dicomPreview} />}
    </>
  )
}

function DicomPreviewCard({ preview }: { preview: DicomUploadResponse }) {
  const { t } = useLocale()
  return (
    <div className={`mt-5 rounded-xl border p-4 text-sm ${preview.blocked ? 'border-rose-200 bg-rose-50 text-rose-900' : 'border-teal-200 bg-teal-50/60 text-navy-900'}`}>
      <p className="font-semibold">{preview.blocked ? t('newCase.previewBlocked') : t('newCase.previewReady')}</p>
      <p className="mt-1 text-xs opacity-80">ingest_id: {preview.ingest_id}</p>
      {preview.classification && (
        <p className="mt-2">
          {t('newCase.previewSuggestion')}{' '}
          <strong>
            {studyLabel(t, preview.classification.suggested_modality, preview.classification.suggested_anatomical_region)}
          </strong>{' '}
          · {confidenceLabel(t, preview.classification.confidence)}
          {preview.classification.needs_confirmation ? ` · ${t('newCase.previewNeedsConfirmation')}` : ''}
        </p>
      )}
      {preview.issues.length > 0 && (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-xs">
          {preview.issues.slice(0, 6).map((issue, i) => (
            <li key={`${issue.code}-${i}`}>
              [{issue.severity}] {issue.code}: {issue.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

const SKIPPED_NAMES_SHOWN = 8

function SelectionSummaryCard({
  summary,
  files,
  seriesCount,
}: {
  summary: SelectionSummary
  files: File[]
  seriesCount: number | null
}) {
  const { t } = useLocale()
  const [details, setDetails] = useState<{ summary: SelectionSummary; open: boolean } | null>(null)
  // A new rejected-only selection should explain itself immediately, even if the
  // user collapsed the previous selection. Manual expansion remains available.
  const open = details?.summary === summary ? details.open : summary.added === 0 && summary.skipped > 0
  const detailsId = useId()
  const totalBytes = files.reduce((n, f) => n + f.size, 0)
  return (
    <div className="mt-4 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm" data-testid="dicom-selection-summary" role="status" aria-live="polite">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="inline-flex items-center gap-1.5 font-medium text-navy-900">
          {summary.added > 0 ? <CheckCircle2 className="h-4 w-4 text-teal-600" /> : <AlertTriangle className="h-4 w-4 text-amber-600" />}
          {summary.added > 0 ? t('newCase.selectionAdded', { count: summary.added }) : t('newCase.selectionNothingAdded')}
        </span>
        {summary.skipped > 0 && (
          <span className="inline-flex items-center gap-1.5 text-amber-700">
            <AlertTriangle className="h-4 w-4" />
            {t('newCase.selectionSkipped', { count: summary.skipped })}
            <button type="button" className="text-xs font-medium underline underline-offset-2 hover:text-amber-900" aria-expanded={open} aria-controls={detailsId} onClick={() => setDetails({ summary, open: !open })}>
              {open ? t('newCase.selectionHideSkipped') : t('newCase.selectionShowSkipped')}
            </button>
          </span>
        )}
        <span className="text-xs text-slate-500">
          {t('newCase.selectionTotal', { files: files.length, size: formatFileSize(totalBytes) })}
          {seriesCount ? ` · ${t('newCase.selectionSeries', { count: seriesCount })}` : ''}
        </span>
      </div>
      {open && summary.skipped > 0 && (
        <ul id={detailsId} className="mt-3 space-y-2 border-t border-slate-100 pt-3">
          {summary.groups.map((g) => (
            <li key={g.reason}>
              <p className="text-xs font-semibold text-slate-700">
                {t(`newCase.skipReason.${g.reason}`)} · {g.count}
              </p>
              {g.names.length > 0 && (
                <p className="mt-0.5 break-all text-xs text-slate-500">
                  {g.names.slice(0, SKIPPED_NAMES_SHOWN).join(', ')}
                  {g.names.length > SKIPPED_NAMES_SHOWN ? ` ${t('newCase.selectionMore', { count: g.names.length - SKIPPED_NAMES_SHOWN })}` : ''}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function PatientCheckNotice({
  check,
  formName,
  formSpecies,
  onEditPatient,
}: {
  check: PatientCheck
  formName: string
  formSpecies: Patient['species']
  onEditPatient: () => void
}) {
  const { t } = useLocale()
  const speciesWord = (s: 'Köpek' | 'Kedi') => t(s === 'Köpek' ? 'newCase.patientCheck.dog' : 'newCase.patientCheck.cat')
  return (
    <div role="status" className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900" data-testid="dicom-patient-check">
      <p className="flex items-center gap-1.5 font-semibold">
        <AlertTriangle className="h-4 w-4" />
        {t('newCase.patientCheck.title')}
      </p>
      <ul className="mt-1.5 space-y-0.5">
        {check.multiplePatients ? (
          <li>{t('newCase.patientCheck.multiple', { names: check.dicomNames.join(', ') })}</li>
        ) : (
          check.nameMismatch && <li>{t('newCase.patientCheck.nameMismatch', { dicom: check.dicomNames[0] ?? '', form: formName.trim() })}</li>
        )}
        {check.mixedSpecies && <li>{t('newCase.patientCheck.mixedSpecies')}</li>}
        {check.speciesMismatch && check.dicomSpecies && (formSpecies === 'Köpek' || formSpecies === 'Kedi') && (
          <li>{t('newCase.patientCheck.speciesMismatch', { dicom: speciesWord(check.dicomSpecies), form: speciesWord(formSpecies) })}</li>
        )}
      </ul>
      <p className="mt-1.5 text-xs text-amber-800">{t('newCase.patientCheck.hint')}</p>
      <button type="button" className="mt-2 text-xs font-semibold underline underline-offset-2 hover:text-amber-950" onClick={onEditPatient}>
        {t('newCase.patientCheck.edit')}
      </button>
    </div>
  )
}
