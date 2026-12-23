import type { BackendDifferential } from './findings'
import type { BackendRagCitation } from './rag'

export type SectionKey = 'klinikOzet' | 'bulgular' | 'degerlendirme' | 'ayiriciTanilar' | 'oneriler'
export type ReportSections = Record<SectionKey, string>

export type CorrectionCategory = 'Klinik hata' | 'Eksik bilgi' | 'Üslup' | 'Kaynak hatası'

export interface Correction {
  section: SectionKey
  before: string
  after: string
  category: CorrectionCategory
}

export type FigureMark = { x: number; y: number; label: string; lesion: boolean }
export type FigureCrop = { x_min: number; y_min: number; x_max: number; y_max: number }
export type FigureArrowColor = 'yellow' | 'cyan' | 'red'
/** Arrow on a slice; (x, y) is the tip in native pixels. */
export type FigureArrow = { x: number; y: number; color: FigureArrowColor }
export type FigureItem = {
  sop_instance_uid: string
  frame_index?: number | null
  label?: string
  /** What this image shows, for the legend ("olağan omurilik ve BOS halkası"). */
  note?: string
  crop?: FigureCrop | null
  marks?: FigureMark[]
  arrows?: FigureArrow[]
}
export type ReportFigureSpec = {
  figure_id: string
  kind: 'level_map' | 'panel'
  /** Legend heading, e.g. "T2A transvers görüntüler". */
  title?: string
  caption?: string
  items: FigureItem[]
  /** Level map only: limits of the imaged field, printed in the PDF. */
  field_cranial?: string
  field_caudal?: string
}

export interface BackendDraftReport {
  report_id: string
  case_id: string
  status: string
  synthetic: boolean
  clinically_validated: boolean
  generation: {
    provider_id: string
    model_id: string
    model_version: string
    generated_at: string
    source_kind?: string
    synthetic?: boolean
    /** Set when drafted by a real prompt-based LLM; enables grounding warnings. */
    prompt_version?: string | null
    /** Hash of the prompt text that wrote this draft (the name above was kept across edits). */
    prompt_fingerprint?: string | null
    /** True: the reference book was in the knowledge base but the search could not read it
     *  (model server down), or the whole search failed. Missing or null on older drafts: not recorded. */
    rag_search_limited?: boolean | null
    /** Expert revision lessons that were in this draft's prompt. */
    applied_lesson_ids?: string[]
    /** Automatic self-check revision round (backend app/llm/self_check.py). */
    auto_revision?: {
      issues_before: string[]
      issues_after: string[]
      kept: 'revised' | 'original'
      error?: string
    } | null
  }
  technique: { text: string; cited_finding_ids: string[] }
  findings: { text: string; cited_finding_ids: string[] }
  impression: { text: string; cited_finding_ids: string[] }
  recommendations: { text: string; cited_finding_ids: string[] }
  validation_warnings: string[]
  /** Radiologist verdicts on single warnings (never change the report text). */
  warning_verdicts?: { warning: string; verdict: 'wrong' | 'useful'; by?: string; at?: string }[]
  expert_review_status?: string
  reviewer_comment?: string | null
  rag_citations?: BackendRagCitation[]
  /** When set, only these source_ids are "cited" (ISS-RAG-04). Empty/missing = legacy. */
  used_passage_ids?: string[]
  /** Inline citation alias → id, e.g. { F1: finding_id, S1: rag source_id }. */
  citation_map?: Record<string, string>
  /** Issue #108: change since the prior study (null = case has no patient record). */
  comparison?: import('./patient').BackendReportComparison | null
  /** Radiologist-composed level map / A–D panel figures (rendered into the PDF at approval). */
  figure_specs?: ReportFigureSpec[]
  differentials?: BackendDifferential[]
  /** Claim-by-claim judge pass over cited sentences (null when the verifier did not run). */
  verification?: BackendReportVerification | null
  /** Model text per section at generation time; unchanged by expert edits. */
  ai_sections?: Record<string, string>
  rag_note?: string
  version?: number
  created_at?: string
  updated_at?: string
  immutable?: boolean
  revision_notes?: string | null
  reviewed_by?: string | null
  /** Frozen at approve: selected overlays embedded in the approved PDF package. */
  evidence_figures?: BackendReportEvidenceFigure[]
}

export interface BackendReportEvidenceFigure {
  finding_id: string
  evidence_id: string
  origin?: 'ai_proposed' | 'vet_manual'
  overlay_ref: string
  overlay_content_sha256?: string
  caption?: string
  disclaimer?: string
  sop_instance_uid?: string | null
  frame_index?: number | null
}

export interface BackendReportVersionSummary {
  version: number
  report_id: string
  case_id: string
  created_at: string
  updated_at: string
  author_or_source: string
  status: string
  expert_review_status: string
  immutable: boolean
  revision_notes?: string | null
  reviewed_by?: string | null
  source_kind: string
  model_id: string
  model_version: string
  synthetic: boolean
  is_current: boolean
}

export interface BackendReportVersionSnapshot extends BackendReportVersionSummary {
  content: BackendDraftReport
}

export type VerdictLabel = 'supported' | 'partially_supported' | 'unsupported' | 'contradicted'

export interface BackendSentenceVerdict {
  section: string
  sentence: string
  citations: string[]
  label: VerdictLabel
  error_type?: string
  note?: string
}

export interface BackendReportVerification {
  verifier_model: string
  verdicts: BackendSentenceVerdict[]
}
