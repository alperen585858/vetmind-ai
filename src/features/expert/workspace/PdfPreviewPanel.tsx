import { useEffect, useRef, useState } from 'react'
import { ExternalLink, FileText, Loader2, RefreshCw } from 'lucide-react'
import { previewReportPdf } from '../../../shared/api/reports'
import { useLocale } from '../../../shared/shell/LocaleContext'
import type { ReportSections } from '../../../shared/types'

/** Wait this long after the last keystroke before rendering the PDF again. */
export const PREVIEW_DEBOUNCE_MS = 1200

/** Stable key of what the PDF shows from the editor, so identical text is never re-rendered. */
export function previewKey(sections: ReportSections | undefined, figuresKey: string): string {
  if (!sections) return ''
  return JSON.stringify([sections.klinikOzet, sections.bulgular, sections.degerlendirme, sections.oneriler, figuresKey])
}

/** Live preview of the report PDF beside the editor (unsaved edits included, draft-watermarked). */
export function PdfPreviewPanel({
  caseId,
  sections,
  figuresKey,
  bare = false,
}: {
  caseId: string
  sections: ReportSections | undefined
  /** Changes when the level map / panels change, so the preview follows them too. */
  figuresKey: string
  /** Inside a workspace section: fixed height, no card frame. */
  bare?: boolean
}) {
  const { t } = useLocale()
  const [url, setUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const key = previewKey(sections, figuresKey)
  const latest = useRef(sections)
  latest.current = sections
  const urlRef = useRef<string | null>(null)

  useEffect(() => {
    if (!key || !latest.current) return
    const ctrl = new AbortController()
    const timer = window.setTimeout(() => {
      setBusy(true)
      setError(null)
      previewReportPdf(caseId, latest.current as ReportSections, ctrl.signal)
        .then((blob) => {
          if (urlRef.current) URL.revokeObjectURL(urlRef.current)
          urlRef.current = URL.createObjectURL(blob)
          setUrl(urlRef.current)
        })
        .catch((e: unknown) => {
          if (ctrl.signal.aborted) return
          setError(e instanceof Error ? e.message : String(e))
        })
        .finally(() => {
          if (!ctrl.signal.aborted) setBusy(false)
        })
    }, nonce ? 0 : PREVIEW_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      ctrl.abort()
    }
  }, [caseId, key, nonce])

  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current)
    },
    [],
  )

  return (
    <section
      className={
        bare
          ? 'flex h-[min(82vh,1100px)] min-h-[480px] flex-col overflow-hidden rounded-xl ring-1 ring-slate-200'
          : 'flex h-[calc(100dvh-9rem)] min-h-[520px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-soft xl:sticky xl:top-4'
      }
    >
      <header className="flex items-center gap-2 border-b border-slate-100 px-4 py-2.5">
        <FileText className="h-4 w-4 text-teal-600" aria-hidden />
        <div className="min-w-0 flex-1">
          {bare ? null : <h3 className="font-display text-sm font-semibold text-navy-900">{t('pdfPreview.title')}</h3>}
          <p className="truncate text-[11px] text-slate-500">
            {busy ? t('pdfPreview.updating') : error ? t('pdfPreview.failed') : t('pdfPreview.hint')}
          </p>
        </div>
        {busy ? <Loader2 className="h-4 w-4 animate-spin text-teal-600" aria-label={t('pdfPreview.updating')} /> : null}
        <button
          type="button"
          onClick={() => setNonce((n) => n + 1)}
          title={t('pdfPreview.refresh')}
          aria-label={t('pdfPreview.refresh')}
          className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-navy-900"
        >
          <RefreshCw className="h-4 w-4" aria-hidden />
        </button>
        {url ? (
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            title={t('pdfPreview.open')}
            aria-label={t('pdfPreview.open')}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-navy-900"
          >
            <ExternalLink className="h-4 w-4" aria-hidden />
          </a>
        ) : null}
      </header>
      <div className="relative min-h-0 flex-1 bg-slate-100">
        {url ? (
          <iframe
            key={url}
            src={`${url}#toolbar=0&navpanes=0&view=FitH`}
            title={t('pdfPreview.title')}
            className={`h-full w-full transition-opacity ${busy ? 'opacity-60' : 'opacity-100'}`}
          />
        ) : (
          <p className="p-6 text-center text-sm text-slate-500">
            {error ? error : t('pdfPreview.loading')}
          </p>
        )}
      </div>
    </section>
  )
}
