/**
 * Helpers for the existing print-to-PDF report view (ApprovedReport + window.print).
 * Does not introduce a PDF library — keeps browser print as the export path.
 */
import { approverDisplay } from '../../../shared/lib/reviewer'
import { SECTION_LABELS } from '../../../shared/demo/clinic'
import { stripCitations } from '../../../shared/lib/patientLib'
import { translate } from '../../../i18n'
import { isLocale } from '../../../i18n/types'
import type { BackendDraftReport, SectionKey, VetCase } from '../../../shared/types'

export type PrintSection = {
  key: string
  label: string
  text: string
}

function documentLocale() {
  if (typeof document === 'undefined') return 'tr' as const
  const lang = document.documentElement.lang
  return isLocale(lang) ? lang : 'tr'
}

function sectionLabel(key: SectionKey): string {
  return translate(documentLocale(), `sections.${key}`)
}

const SECTION_KEYS = Object.keys(SECTION_LABELS) as SectionKey[]

/** The whole recorded history, then complaint / onset / course it does not already say (same as the PDF). */
function clinicalInformation(c: VetCase): string {
  const history = c.clinical?.history?.trim() ?? ''
  const extra = [c.clinical?.complaint, c.clinical?.onset, c.clinical?.course]
    .map((v) => v?.trim() ?? '')
    .filter((v) => v && !history.includes(v))
  return [history, ...extra].filter(Boolean).join('\n')
}

/** Sections to render/print. Backend drafts use only persisted 4 sections (no fabricated ayırıcı tanı). */
export function printSectionsForCase(c: VetCase): PrintSection[] {
  if (c.fromBackend && c.backendDraft) {
    const d = c.backendDraft
    const body = [
      { key: 'technique', label: sectionLabel('klinikOzet'), text: d.technique?.text ?? '' },
      { key: 'findings', label: sectionLabel('bulgular'), text: d.findings?.text ?? '' },
      // Issue #108: change since the prior study (only when the case has a patient record).
      { key: 'comparison', label: translate(documentLocale(), 'patients.comparisonTitle'), text: d.comparison?.text ?? '' },
      { key: 'impression', label: sectionLabel('degerlendirme'), text: d.impression?.text ?? '' },
      { key: 'recommendations', label: sectionLabel('oneriler'), text: d.recommendations?.text ?? '' },
    ]
      // Source tags are for the checker; the finished report has no legend for them (same as the PDF).
      .map((s) => ({ ...s, text: stripCitations(s.text) }))
      .filter((s) => s.text.length > 0)
    const clinical = clinicalInformation(c)
    // Without a report body there is nothing to print: clinical information alone is not a report.
    if (!body.length || !clinical) return body
    return [{ key: 'clinical', label: translate(documentLocale(), 'sections.klinikBilgi'), text: clinical }, ...body]
  }

  const report = c.report
  if (!report) return []

  return SECTION_KEYS.map((k) => ({ key: k, label: sectionLabel(k), text: report[k] ?? '' })).filter(
    (s) => s.text.trim().length > 0,
  )
}

/** True when print/export can proceed with persisted or local approved report body. */
export function canExportApprovedReport(c: VetCase | undefined): boolean {
  if (!c || c.status !== 'onaylandi') return false
  if (c.fromBackend) return Boolean(c.backendDraft || c.report)
  return Boolean(c.report)
}

/** Bind a historical draft onto a case view for print-to-PDF. */
export function caseWithDraftVersion(
  c: VetCase,
  draft: BackendDraftReport,
): VetCase {
  return {
    ...c,
    backendDraft: draft,
    report: {
      klinikOzet: draft.technique.text,
      bulgular: draft.findings.text,
      degerlendirme: draft.impression.text,
      ayiriciTanilar: '',
      oneriler: draft.recommendations.text,
    },
    currentReportVersion: draft.version,
    approvedBy: approverDisplay(c, draft.reviewed_by || c.approvedBy) || undefined,
    status: draft.status === 'approved' ? 'onaylandi' : c.status,
  }
}

/** The urgent flag that stood when this report version was approved, for the end of the report. Same
 * rule as the PDF (urgent_note_for in care_alerts.py): a later version without its own flag carries it,
 * and a withdrawn flag stays only on the reports approved with it. */
export function urgentNoteFor(c: VetCase, version: number) {
  const flags = [...(c.earlierCriticalFindings ?? []), ...(c.criticalFinding ? [c.criticalFinding] : [])]
  const known = flags.filter((f) => f.report_version != null && f.report_version <= version)
  const last = known[known.length - 1]
  if (!last || (last.withdrawn_at && version > (last.withdrawn_after_version ?? 0))) return null
  return last
}
