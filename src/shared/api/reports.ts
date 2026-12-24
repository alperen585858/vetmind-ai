import { currentActorId } from '../auth/session'
import { canonicalizeCaseId } from '../lib/caseId'
import { splitRecommendations } from '../lib/recommendations'
import type { AIAssessment, DifferentialLikelihood, ReportSections } from '../types'
import type { BackendCaseRecord, BackendDraftReport, BackendFindings, ValidationItem, VerdictLabel } from '../types'
import type { ReportFigureSpec } from '../types/report'
import { fetchWithAuth, request, throwIfNotOk } from './client'

export type PublicReportView = {
  case_id: string
  patient_name: string
  report_version: number
  technique?: string | null
  findings?: string | null
  impression?: string | null
  recommendations?: string | null
  /** The plain note the vet approved for the owner, when written from this report version. */
  owner_note?: string | null
  owner_note_disclaimer?: string | null
  note?: string
}

/** Check a report link without loading the report (does not count as a view). */
export async function checkPublicReportLink(token: string): Promise<{ valid: boolean; report_version: number; expires_at: number }> {
  // POST body, not the query string: the token must not end up in proxy / server access logs.
  return request('/public/report-link', { method: 'POST', body: JSON.stringify({ token }) })
}

/** Load the approved report behind a link. Re-usable until expiry / revoke; audited. */
export async function fetchPublicReportView(token: string): Promise<PublicReportView> {
  return request('/public/report-view', { method: 'POST', body: JSON.stringify({ token }) })
}

export async function markReportDelivered(caseId: string): Promise<BackendCaseRecord> {
  return request(`/cases/${caseId}/report/deliver`, { method: 'POST' })
}

/** Take back a "shared with the owner" mark pressed by mistake (within a day). */
export async function undoReportDelivered(caseId: string): Promise<BackendCaseRecord> {
  return request(`/cases/${caseId}/report/deliver`, { method: 'DELETE' })
}

/** Mark an approved report as training data (or take the mark back). */
export async function setReportTrainingOptIn(caseId: string, optIn: boolean): Promise<BackendCaseRecord> {
  return request(`/cases/${caseId}/report/training`, { method: 'PUT', body: JSON.stringify({ opt_in: optIn }) })
}

export async function markReportViewed(caseId: string): Promise<BackendCaseRecord> {
  return request(`/cases/${caseId}/report/viewed`, { method: 'POST' })
}

/** Radiologist marks one draft warning as wrong / useful (null clears it). */
export async function setWarningVerdict(
  caseId: string,
  warning: string,
  verdict: 'wrong' | 'useful' | null,
): Promise<BackendDraftReport> {
  return request(`/cases/${caseId}/report/warning-verdict`, {
    method: 'PUT',
    body: JSON.stringify({ warning, verdict }),
  })
}

/** Checks an admin demoted to minor warnings (GET /llm/warning-checks). */
export async function fetchWarningChecks(signal?: AbortSignal): Promise<{ checks: string[]; minor: string[] }> {
  return request('/llm/warning-checks', { signal })
}

/** Append workspace evidence overlays onto an approved report package (figures only). */
export async function appendReportFigures(
  caseId: string,
  evidenceIds: string[],
): Promise<BackendCaseRecord> {
  return request(`/cases/${caseId}/report/figures`, {
    slow: true,
    method: 'POST',
    body: JSON.stringify({ evidence_ids: evidenceIds }),
  })
}

export async function getCaseFindings(
  caseId: string,
  signal?: AbortSignal,
): Promise<BackendFindings | null> {
  return request<BackendFindings | null>(`/cases/${caseId}/findings`, { signal })
}

/** Issue #108: radiologist's wording of the "change since the prior study" section. */
export async function saveReportComparison(caseId: string, text: string): Promise<BackendDraftReport> {
  return request(`/cases/${caseId}/report/draft`, {
    method: 'PUT',
    body: JSON.stringify({ editor_id: currentActorId(), comparison: text }),
  })
}

/** Level map / A–D panel figures on the draft (replaces the list; rendered at approval). */
export async function saveReportFigureSpecs(caseId: string, specs: ReportFigureSpec[]): Promise<BackendDraftReport> {
  return request(`/cases/${caseId}/report/figures`, { method: 'PUT', body: JSON.stringify({ specs }) })
}

/** PNG of one figure exactly as the report will show it. */
export async function previewReportFigure(caseId: string, spec: ReportFigureSpec): Promise<Blob> {
  const res = await fetchWithAuth(`/cases/${caseId}/report/figures/preview`, {
    slow: true,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(spec),
  })
  await throwIfNotOk(res, 'Figure preview failed')
  return res.blob()
}

/** The report PDF as it would print with the editor's current (unsaved) text; draft-watermarked. */
export async function previewReportPdf(caseId: string, sections: ReportSections, signal?: AbortSignal): Promise<Blob> {
  const res = await fetchWithAuth(`/cases/${caseId}/report/preview.pdf`, {
    slow: true,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      technique: sections.klinikOzet ?? '',
      findings: sections.bulgular ?? '',
      impression: sections.degerlendirme ?? '',
      recommendations: sections.oneriler ?? '',
    }),
  })
  await throwIfNotOk(res, 'PDF preview failed')
  return res.blob()
}

/** Bootstrap blank radiologist draft for failed / unsupported cases (no AI draft). */
export async function initManualReport(caseId: string): Promise<BackendDraftReport> {
  return request(`/cases/${caseId}/report/manual-init`, { method: 'POST' })
}

export async function saveBackendDraftReport(
  caseId: string,
  sections: ReportSections,
  note?: string,
): Promise<BackendDraftReport> {
  return request(`/cases/${caseId}/report/draft`, {
    method: 'PUT',
    body: JSON.stringify({
      editor_id: currentActorId(),
      technique: sections.klinikOzet,
      findings: sections.bulgular,
      impression: sections.degerlendirme,
      recommendations: sections.oneriler,
      note: note || undefined,
    }),
  })
}

export async function listReportVersions(
  caseId: string,
  signal?: AbortSignal,
): Promise<import('../types').BackendReportVersionSummary[]> {
  return request(`/cases/${caseId}/report/versions`, { signal })
}

export async function getReportVersion(
  caseId: string,
  version: number,
  signal?: AbortSignal,
): Promise<import('../types').BackendReportVersionSnapshot> {
  return request(`/cases/${caseId}/report/versions/${version}`, { signal })
}

/** Expert revision request → LLM rewrites the draft as a new version (can take ~10-60 s). */
export async function regenerateBackendReport(caseId: string, note: string) {
  return request<BackendCaseRecord>(`/cases/${caseId}/report/regenerate`, {
    slow: true,
    method: 'POST',
    body: JSON.stringify({ reviewer_id: currentActorId(), note }),
  })
}

export async function submitBackendReview(caseId: string, payload: {
  action: 'approve' | 'reject' | 'request_revision'
  comment?: string
  reason_codes?: string[]
  edited_technique?: string
  edited_findings?: string
  edited_impression?: string
  edited_recommendations?: string
  critical_note?: string
  follow_up_weeks?: number
  follow_up_reason?: string
  acknowledged_notes?: { kind: FinalLookNote['kind']; section: FinalLookNote['section']; sentence: string }[]
  /** Conflict rows between models approved without a decision (keys from the Models tab). */
  acknowledged_model_conflicts?: string[]
  acknowledged_warnings?: string[]
}): Promise<BackendCaseRecord> {
  return request<BackendCaseRecord>(`/cases/${caseId}/review`, {
    slow: true,
    method: 'POST',
    body: JSON.stringify({ reviewer_id: currentActorId(), ...payload }),
  })
}

export const LIKELIHOOD_TR: Record<DifferentialLikelihood, string> = {
  high: 'Yüksek',
  moderate: 'Orta',
  low: 'Düşük',
}

export function draftToSections(report: BackendDraftReport): ReportSections {
  return {
    klinikOzet: report.technique.text,
    bulgular: report.findings.text,
    degerlendirme: report.impression.text,
    ayiriciTanilar: report.differentials?.length
      ? report.differentials
          .map((d, i) => `${i + 1}. ${d.name} — ${LIKELIHOOD_TR[d.likelihood]} olasılık${d.citations.length ? ` [${d.citations.join(', ')}]` : ''}`)
          .join('\n')
      : 'Sentetik taslak: LLM ayırıcı tanı listesi üretmedi. İzlenebilirlik için rapor bölümleri structured finding_id değerlerine atıf yapar.',
    oneriler: report.recommendations.text,
  }
}

/**
 * The model's own text, as it was before any expert edit. The backend freezes it in
 * `ai_sections` when the pipeline draft is made; a manually started report has none (null).
 */
export function aiOriginalSections(report: BackendDraftReport | undefined | null): ReportSections | null {
  const ai = report?.ai_sections
  if (!report || !ai || ![ai.technique, ai.findings, ai.impression, ai.recommendations].some((v) => v?.trim())) return null
  return {
    ...draftToSections(report),
    klinikOzet: ai.technique ?? '',
    bulgular: ai.findings ?? '',
    degerlendirme: ai.impression ?? '',
    oneriler: ai.recommendations ?? '',
  }
}

function isDisclaimerWarning(text: string): boolean {
  return /SENTETİK|klinik doğrulan|klinik doğrulama yok|eğitilmemiş genel model|tıbbi görüntü yorumu|demo çıktı|radyolog incelemesi zorunlu|sentetiktir|pikselleri analiz etmez/i.test(
    text,
  )
}

/** Normalize so IMAGE_QUALITY and IMAGE-QUALITY match the same rules. */
export function normalizeFindingCode(code: string): string {
  return (code || '').trim().toUpperCase().replace(/_/g, '-')
}

/**
 * Technique + descriptive anatomy (not a lesion claim).
 * These must never show as clinical "Yüksek" in the attention list.
 */
const NON_LESION_FINDING_CODE =
  /^(IMAGE-QUALITY|REGION-APPEARANCE|ANATOMIC-STRUCTURE|SIGNAL-UNSPECIFIED|VLM-UNSPECIFIED|VLM-FINDING|TECHNIQUE|VISIBLE-ANATOMY|VENTRICLE-VIEW|VENTRICLE-VISUAL|VENTRICLE-STRUCTURE|VENTRICLE-SHAPE|VENTRICULAR-SYSTEM|BRAIN-PARENCHYMA|BRAIN-VENTRICLE|BRAIN-VENTRICLES|BRAIN-STRUCTURE)(-|$)/i

export function isTechnicalFindingCode(code: string): boolean {
  return NON_LESION_FINDING_CODE.test(normalizeFindingCode(code))
}

/** Map epistemic status → display severity; non-lesion codes always Düşük. */
export function assessmentSeverityForFinding(
  code: string,
  status: string,
): AIAssessment['findings'][number]['severity'] {
  if (isTechnicalFindingCode(code)) return 'Düşük'
  if (status === 'suspected') return 'Yüksek'
  if (status === 'possible') return 'Orta'
  return 'Düşük'
}

const MISSING_PREFIX = 'Eksik bilgi:'
const LIMITATION_PREFIX = 'Sınırlama:'

function firstSentence(text: string, max = 110): string {
  const t = text.trim()
  const cut = t.search(/[.;](\s|$)/)
  const s = cut > 0 ? t.slice(0, cut) : t
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

/** Pipeline warning → validation box. Prefixed warnings carry their own category. */
export function warningToValidation(w: string): ValidationItem {
  const text = w.trim()
  if (text.startsWith(MISSING_PREFIX)) {
    const body = text.slice(MISSING_PREFIX.length).trim()
    return { kind: 'missing', text: firstSentence(body), detail: body }
  }
  if (text.startsWith(LIMITATION_PREFIX)) {
    const body = text.slice(LIMITATION_PREFIX.length).trim()
    return { kind: 'note', text: firstSentence(body), detail: body }
  }
  return { kind: 'note', text: firstSentence(text), detail: text }
}

const VERDICT_KIND: Record<VerdictLabel, ValidationItem['kind']> = {
  supported: 'ok',
  partially_supported: 'unsupported',
  unsupported: 'unsupported',
  contradicted: 'unsupported',
}

const VERDICT_TR: Record<VerdictLabel, string> = {
  supported: 'Kanıtla destekleniyor',
  partially_supported: 'Kısmen destekleniyor',
  unsupported: 'Kanıtla desteklenmiyor',
  contradicted: 'Kanıtla çelişiyor',
}

/** Claim verifier verdicts → validation boxes (the only source of ok/unsupported). */
export function verdictsToValidation(report: BackendDraftReport): ValidationItem[] {
  return (report.verification?.verdicts ?? []).map((v) => {
    const refs = v.citations?.length ? ` [${v.citations.join(', ')}]` : ''
    const note = v.note?.trim() ? ` ${v.note.trim()}` : ''
    const err = v.error_type && v.error_type !== 'none' ? ` (${v.error_type.replace(/_/g, ' ')})` : ''
    return {
      kind: VERDICT_KIND[v.label] ?? 'unsupported',
      text: firstSentence(v.sentence, 120),
      detail: `${VERDICT_TR[v.label] ?? v.label}${err}.${note}${refs}`,
    }
  })
}

export function pipelineToAssessment(findings: BackendFindings, report: BackendDraftReport): AIAssessment {
  const mapped = findings.findings.map((f) => {
    const code = normalizeFindingCode(f.finding_code)
    // #75: plain description; status and severity are shown as labels, internal codes not in the text.
    return {
      text: f.description,
      severity: assessmentSeverityForFinding(code, f.finding_status),
    }
  })
  const warnings = findings.warnings.filter((w) => !isDisclaimerWarning(w))
  // Missing inputs and analysis limitations are clinically actionable → validation;
  // remaining pipeline notes stay under the folded technical details (#75).
  const isCategorized = (w: string) => w.trim().startsWith(MISSING_PREFIX) || w.trim().startsWith(LIMITATION_PREFIX)
  return {
    summary: report.impression.text,
    findings: mapped.length
      ? mapped
      : [{ text: 'Görüntüleme bağdaştırıcısı bulgu döndürmedi. Bu, hastalığın yokluğu anlamına gelmez.', severity: 'Orta' }],
    differentials: (report.differentials ?? []).map((d) => ({
      name: d.name,
      probability: 0,
      pro: d.supporting,
      con: d.against,
      citations: [],
      likelihood: d.likelihood,
      aliases: d.citations,
    })),
    recommendedTests: splitRecommendations(report.recommendations.text),
    validation: [...verdictsToValidation(report), ...warnings.filter(isCategorized).map(warningToValidation)],
    technicalNotes: warnings.filter((w) => !isCategorized(w)),
    model: `${findings.source_model_id} + ${report.generation.model_id}`,
    generatedAt: report.generation.generated_at,
  }
}

export async function downloadApprovedReportPdf(caseId: string, version?: number): Promise<Blob> {
  const q = version != null ? `?version=${version}` : ''
  const id = canonicalizeCaseId(caseId)
  const res = await fetchWithAuth(`/cases/${id}/report/pdf${q}`, { slow: true })
  await throwIfNotOk(res, 'PDF download failed')
  return res.blob()
}

/** Working-store overlay PNG for an evidence id (auth required). Caller must revokeObjectURL. */
export async function fetchEvidenceOverlayObjectUrl(caseId: string, evidenceId: string): Promise<string> {
  const res = await fetchWithAuth(
    `/cases/${encodeURIComponent(caseId)}/evidence/${encodeURIComponent(evidenceId)}`,
  )
  await throwIfNotOk(res, res.status === 404 ? 'Evidence overlay not found' : `Evidence overlay failed (${res.status})`)
  const blob = await res.blob()
  return URL.createObjectURL(blob)
}

/** Immutable approved-report package overlay. Caller must revokeObjectURL. */
export async function fetchApprovedEvidenceOverlayObjectUrl(
  caseId: string,
  version: number,
  evidenceId: string,
): Promise<string> {
  const res = await fetchWithAuth(
    `/cases/${encodeURIComponent(caseId)}/reports/${version}/evidence/${encodeURIComponent(evidenceId)}`,
  )
  await throwIfNotOk(
    res,
    res.status === 404 ? 'Approved evidence overlay not found' : `Approved evidence overlay failed (${res.status})`,
  )
  const blob = await res.blob()
  return URL.createObjectURL(blob)
}

export async function reviewCaseEvidence(
  caseId: string,
  evidenceId: string,
  body: {
    action: 'accept' | 'reject' | 'set_include' | 'edit' | 'verify' | 'unverify'
    include_in_report?: boolean
    vet_note?: string
    bbox?: {
      x_min: number
      y_min: number
      x_max: number
      y_max: number
      coordinate_space?: string
      transform_chain?: { name: string; params: Record<string, number> }[]
    }
  },
) {
  return request<import('../types').BackendFindings>(`/cases/${caseId}/evidence/${evidenceId}/review`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export async function addManualCaseEvidence(
  caseId: string,
  body: {
    /** An existing finding, or omit and give new_finding_code for a finding the radiologist adds. */
    finding_id?: string
    new_finding_code?: string
    new_finding_text?: string
    bbox: {
      x_min: number
      y_min: number
      x_max: number
      y_max: number
      coordinate_space?: string
    }
    sop_instance_uid?: string
    frame_index?: number
    description?: string
    include_in_report?: boolean
  },
) {
  return request<import('../types').BackendFindings>(`/cases/${caseId}/evidence`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export type LabelCatalogEntry = { code: string; group: string; tr: string; en: string }

/** Finding types a radiologist can pick when marking an image. */
export async function fetchLabelCatalog(): Promise<LabelCatalogEntry[]> {
  return request<LabelCatalogEntry[]>('/labels/catalog')
}

/** One slip found in the text a specialist is about to approve. */
export interface FinalLookNote {
  kind: 'species' | 'sex' | 'side' | 'level' | 'size'
  section: 'technique' | 'findings' | 'impression'
  sentence: string
  said?: string | null
  expected: string
}

/** Looks over the text on the screen (saved or not); changes nothing. */
export async function lookBeforeApproval(
  caseId: string,
  sections: ReportSections,
  signal?: AbortSignal,
): Promise<FinalLookNote[]> {
  return request(`/cases/${encodeURIComponent(caseId)}/report/final-look`, {
    method: 'POST',
    signal,
    body: JSON.stringify({
      technique: sections.klinikOzet ?? '',
      findings: sections.bulgular ?? '',
      impression: sections.degerlendirme ?? '',
    }),
  })
}
