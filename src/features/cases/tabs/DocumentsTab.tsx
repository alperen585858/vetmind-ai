import { useRef, useState } from 'react'
import { ChevronRight, FilePlus2, FileText, Paperclip } from 'lucide-react'
import { useApp } from '../../../shared/shell/AppContext'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { Card, CardHeader } from '../../../shared/ui/Card'
import { Button } from '../../../shared/ui/Button'
import { EmptyState } from '../../../shared/ui/EmptyState'
import { toastErrorBody } from '../../../shared/lib/apiErrors'
import { attachCaseDocument, uploadDocuments } from '../../../shared/api'
import type { VetCase } from '../../../shared/types'

/** Add supporting documents (PDF, image, text) to an existing case; never creates a new case (#70). */
function AddDocumentButton({ c }: { c: VetCase }) {
  const { pushToast, hydrateBackendCase } = useApp()
  const { t } = useLocale()
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const caseKey = c.backendCaseId || c.id

  const onFiles = async (list: FileList | null) => {
    if (!list?.length) return
    setBusy(true)
    try {
      const up = await uploadDocuments({
        files: Array.from(list),
        patientName: c.patient.name,
        species: c.patient.species,
        breed: c.patient.breed,
        clinicalHistory: c.clinical.history || c.clinical.complaint,
      })
      await attachCaseDocument(caseKey, up.ingest_id)
      await hydrateBackendCase(caseKey)
      pushToast({ tone: 'success', title: t('cases.detail.toastDocAttached'), body: t('cases.detail.toastDocAttachedBody') })
      if (up.rejected_files?.length) {
        pushToast({ tone: 'info', title: t('cases.detail.toastDocRejected'), body: up.rejected_files.join(', ') })
      }
    } catch (e) {
      pushToast({ tone: 'error', title: t('cases.detail.toastDocFailed'), body: toastErrorBody(e, t) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        icon={<FilePlus2 className="h-4 w-4" />}
        disabled={busy}
        data-testid="add-document"
        onClick={() => inputRef.current?.click()}
      >
        {busy ? t('common.loading') : t('cases.detail.addDocument')}
      </Button>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept=".pdf,.png,.jpg,.jpeg,.txt,application/pdf,image/*"
        className="hidden"
        data-testid="add-document-input"
        onChange={(e) => {
          void onFiles(e.target.files)
          e.target.value = ''
        }}
      />
    </>
  )
}

export function Documents({ c }: { c: VetCase }) {
  const { t } = useLocale()
  const { role } = useApp()
  // The study itself is listed under Images; here only files the clinic attached.
  const docs = c.documents.filter((d) => !d.id.endsWith('-dicom'))
  const caseKey = c.backendCaseId || c.id
  const canAdd =
    (role === 'vet' || role === 'clinic_owner' || role === 'expert') && c.fromBackend === true && caseKey.startsWith('case-')
  const addButton = canAdd ? <AddDocumentButton c={c} /> : null

  if (!docs.length) {
    return (
      <Card>
        <EmptyState
          icon={<FileText className="h-6 w-6" />}
          title={t('cases.detail.noDocuments')}
          text={canAdd ? t('cases.detail.documentsHint') : t('cases.detail.caseIsDraft')}
          action={addButton ?? undefined}
        />
      </Card>
    )
  }
  return (
    <Card>
      <CardHeader
        title={t('docsTab.title', { count: docs.length })}
        subtitle={t('docsTab.hint')}
        icon={<Paperclip className="h-5 w-5" />}
        action={addButton ?? undefined}
      />
      <ul className="divide-y divide-slate-100">
        {docs.map((d, i) => (
          <li key={d.id}>
            {/* The first document starts open so its text is one glance away. */}
            <details className="group" open={i === 0}>
              <summary className="flex cursor-pointer list-none items-center gap-3 px-5 py-3 marker:hidden hover:bg-slate-50">
                <FileText className="h-5 w-5 shrink-0 text-teal-600" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-navy-900">{d.name}</span>
                  <span className="block text-xs text-slate-500">{d.type}</span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-slate-400 transition group-open:rotate-90" aria-hidden />
              </summary>
              <div className="space-y-3 px-5 pb-4 sm:pl-[3.25rem]">
                {d.extracted.length > 0 && (
                  <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
                    {d.extracted.map((e, i) => (
                      <div key={i} className="contents" title={e.source}>
                        <dt className="text-slate-500">{e.field}</dt>
                        <dd className="text-navy-900">{e.value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {d.rawText ? (
                  <div className="max-h-80 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-[13px] leading-relaxed text-navy-800">
                    {d.rawText}
                  </div>
                ) : (
                  <p className="text-sm text-slate-500">{t('docsTab.noText')}</p>
                )}
              </div>
            </details>
          </li>
        ))}
      </ul>
    </Card>
  )
}
