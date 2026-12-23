import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, BookOpen, CircleCheck, Eye, PenLine, RotateCcw, ShieldCheck, Undo2 } from 'lucide-react'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { getSectionLabels } from '../../../shared/demo/clinic'
import { appendPhrase, PhraseMenu, useReportPhrases } from './ReportPhrases'
import { TemplateMenu, type StudyKind } from './ReportTemplates'
import { mergeMarks, warningMarks } from './warningMarks'
import { autoWindow, renderFrameToCanvas, type DicomFramePreview } from '../../../shared/lib/dicomPreview'
import { displayFindingDescription } from '../../../shared/lib/displayClean'
import {
  checkSummary,
  findingForAlias,
  sentenceMarks,
  splitCitations,
  VERDICT_SECTION,
  type CheckTone,
  type SentenceMark,
} from '../../../shared/lib/reportCitations'
import type {
  BackendDraftReport,
  BackendEvidenceReference,
  BackendFindings,
  ReportSections,
  SectionKey,
} from '../../../shared/types'

const KEYS: SectionKey[] = ['klinikOzet', 'bulgular', 'degerlendirme', 'ayiriciTanilar', 'oneriler']

const TONE_CLASS: Record<CheckTone, string> = {
  ok: 'rounded-sm transition hover:bg-emerald-50',
  check: 'rounded-sm bg-amber-50/70 underline decoration-amber-500 decoration-wavy decoration-1 underline-offset-[5px]',
  conflict: 'rounded-sm bg-rose-50/80 underline decoration-rose-500 decoration-wavy decoration-1 underline-offset-[5px]',
}

/**
 * Report editor for the reading room. Each section reads like the final report: [F2] markers
 * become chips (hover: what the AI saw, click: go to that slice), and sentences the claim check
 * questioned are underlined. Click the text to edit it; leave the box to go back to reading.
 */
/** Same text in every section (whitespace at the ends ignored): going back to the AI draft would change nothing. */
export function sameSections(a: ReportSections, b: ReportSections): boolean {
  return KEYS.every((k) => (a[k] ?? '').trim() === (b[k] ?? '').trim())
}

export type ReportHighlight = { key: SectionKey; start: number; end: number; nonce: number }
type EditorMark = SentenceMark & { highlight?: boolean }

export function LiveReportEditor({
  value,
  onChange,
  disabled,
  aiDraft,
  draft,
  findings,
  frames,
  onShowFinding,
  highlight,
  study,
}: {
  value: ReportSections
  onChange: (next: ReportSections) => void
  disabled: boolean
  aiDraft?: ReportSections | null
  draft?: BackendDraftReport | null
  findings?: BackendFindings | null
  frames: DicomFramePreview[]
  onShowFinding: (alias: string) => void
  /** A sentence to mark in yellow and scroll to (from a warning's "show sentence"); ``nonce`` re-triggers. */
  highlight?: ReportHighlight | null
  /** Study type, so matching report templates are offered first. */
  study?: StudyKind
}) {
  const { t } = useLocale()
  const labels = getSectionLabels(t)
  const [editing, setEditing] = useState<SectionKey | null>(null)
  const [flash, setFlash] = useState<string | null>(null)
  const phrases = useReportPhrases(!disabled)
  // "Back to AI draft" replaces every section; the text it replaced stays one click away.
  const [beforeAi, setBeforeAi] = useState<ReportSections | null>(null)
  useEffect(() => {
    if (!beforeAi) return
    const id = window.setTimeout(() => setBeforeAi(null), 20_000)
    return () => window.clearTimeout(id)
  }, [beforeAi])
  const verdicts = useMemo(() => draft?.verification?.verdicts ?? [], [draft?.verification])
  const summary = useMemo(() => checkSummary(value, verdicts), [value, verdicts])

  // Sentences the rule checks warned about, underlined where they are read (no model call).
  const wrongWarnings = useMemo(
    () => new Set((draft?.warning_verdicts ?? []).filter((v) => v.verdict === 'wrong').map((v) => v.warning)),
    [draft?.warning_verdicts],
  )
  const marksFor = (key: SectionKey): EditorMark[] => {
    const own = verdicts.filter((v) => VERDICT_SECTION[v.section] === key)
    const marks: EditorMark[] = mergeMarks(
      own.length ? sentenceMarks(value[key] ?? '', own) : [],
      warningMarks(value[key] ?? '', key, draft?.validation_warnings, wrongWarnings, t),
    )
    if (highlight?.key !== key) return marks
    const hl = { start: highlight.start, end: highlight.end }
    return [
      ...marks.filter((m) => m.end <= hl.start || hl.end <= m.start),
      { ...hl, tone: 'check' as const, label: 'unsupported' as const, highlight: true },
    ].sort((a, b) => a.start - b.start)
  }

  useEffect(() => {
    if (!highlight) return
    setEditing(null)
    const id = window.requestAnimationFrame(() =>
      document.querySelector<HTMLElement>('[data-report-highlight]')?.scrollIntoView({ behavior: 'smooth', block: 'center' }),
    )
    return () => window.cancelAnimationFrame(id)
  }, [highlight])

  /** Scroll to the first sentence with this tone and make it blink once. */
  const jumpTo = (tone: CheckTone) => {
    const el = document.querySelector<HTMLElement>(`[data-check-tone="${tone}"]`)
    if (!el) return
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    const id = el.dataset.checkId ?? null
    setFlash(id)
    window.setTimeout(() => setFlash((cur) => (cur === id ? null : cur)), 1600)
  }

  return (
    <div className="space-y-4">
      {summary.total ? <CheckBar summary={summary} onJump={jumpTo} /> : null}

      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-slate-500">{disabled ? t('readingRoom.reportLocked') : t('readingRoom.reportHint')}</p>
        {!disabled ? <TemplateMenu value={value} onChange={onChange} study={study ?? {}} /> : null}
        {beforeAi && !disabled ? (
          <button
            type="button"
            onClick={() => {
              onChange(beforeAi)
              setBeforeAi(null)
            }}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-amber-700 transition hover:bg-amber-50"
          >
            <Undo2 className="h-3.5 w-3.5" aria-hidden />
            {t('readingRoom.backToAiUndo')}
          </button>
        ) : aiDraft && !disabled && !sameSections(value, aiDraft) ? (
          <button
            type="button"
            onClick={() => {
              setBeforeAi({ ...value })
              onChange({ ...aiDraft })
            }}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-teal-700 transition hover:bg-teal-50"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden />
            {t('readingRoom.backToAi')}
          </button>
        ) : null}
      </div>

      {KEYS.map((key) => (
        <section key={key}>
          <div className="mb-1.5 flex items-center gap-2">
            <h3 className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-teal-700">
              {labels[key]}
              {!disabled && editing !== key ? <PenLine className="h-3 w-3 text-slate-300" aria-hidden /> : null}
            </h3>
            {!disabled ? (
              <PhraseMenu
                section={key}
                sectionLabel={labels[key]}
                currentText={value[key] ?? ''}
                api={phrases}
                onInsert={(text) => onChange({ ...value, [key]: appendPhrase(value[key] ?? '', text) })}
              />
            ) : null}
          </div>
          {editing === key && !disabled ? (
            <EditBox
              value={value[key] ?? ''}
              onChange={(v) => onChange({ ...value, [key]: v })}
              onDone={() => setEditing(null)}
            />
          ) : (
            <div
              role={disabled ? undefined : 'button'}
              tabIndex={disabled ? undefined : 0}
              onClick={(e) => {
                if (disabled || (e.target as HTMLElement).closest('[data-cite]')) return
                setEditing(key)
              }}
              onKeyDown={(e) => {
                if (!disabled && (e.key === 'Enter' || e.key === 'F2')) {
                  e.preventDefault()
                  setEditing(key)
                }
              }}
              className={`whitespace-pre-wrap rounded-lg px-2 py-1.5 -mx-2 [overflow-wrap:anywhere] text-[14px] leading-[1.75] text-navy-900 ${
                disabled ? '' : 'cursor-text transition hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:outline-none'
              }`}
            >
              {(value[key] ?? '').trim() ? (
                <RichText
                  text={value[key] ?? ''}
                  marks={marksFor(key)}
                  flashId={flash}
                  sectionKey={key}
                  findings={findings}
                  draft={draft}
                  frames={frames}
                  onShowFinding={onShowFinding}
                />
              ) : (
                <span className="text-slate-400">{disabled ? t('common.dash') : t('readingRoom.writeHere')}</span>
              )}
            </div>
          )}
        </section>
      ))}
    </div>
  )
}

function CheckBar({ summary, onJump }: { summary: ReturnType<typeof checkSummary>; onJump: (tone: CheckTone) => void }) {
  const { t } = useLocale()
  const clean = !summary.check && !summary.conflict
  return (
    <div
      className={`flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl px-3 py-2.5 text-xs ring-1 ring-inset ${
        clean ? 'bg-emerald-50 text-emerald-900 ring-emerald-200' : 'bg-slate-50 text-slate-700 ring-slate-200'
      }`}
    >
      <span className="inline-flex items-center gap-1.5 font-semibold">
        <ShieldCheck className={`h-4 w-4 ${clean ? 'text-emerald-600' : 'text-teal-600'}`} aria-hidden />
        {t('readingRoom.checkLine', { ok: summary.ok, total: summary.total })}
      </span>
      {summary.check ? (
        <button
          type="button"
          onClick={() => onJump('check')}
          className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-900 transition hover:bg-amber-200"
        >
          <Eye className="h-3 w-3" aria-hidden />
          {t('readingRoom.checkSoft', { n: summary.check })}
        </button>
      ) : null}
      {summary.conflict ? (
        <button
          type="button"
          onClick={() => onJump('conflict')}
          className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 font-semibold text-rose-900 transition hover:bg-rose-200"
        >
          <AlertTriangle className="h-3 w-3" aria-hidden />
          {t('readingRoom.checkConflict', { n: summary.conflict })}
        </button>
      ) : null}
      {clean ? (
        <span className="inline-flex items-center gap-1 text-emerald-800">
          <CircleCheck className="h-3.5 w-3.5" aria-hidden />
          {t('readingRoom.checkClean')}
        </span>
      ) : null}
    </div>
  )
}

function EditBox({ value, onChange, onDone }: { value: string; onChange: (v: string) => void; onDone: () => void }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = `${Math.max(88, el.scrollHeight)}px`
  }, [value])
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [])
  return (
    <textarea
      ref={ref}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onDone}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          onDone()
        }
      }}
      className="-mx-2 block w-[calc(100%+1rem)] resize-none rounded-lg border-0 bg-teal-50/40 px-2 py-1.5 text-[14px] leading-[1.75] text-navy-900 outline-none ring-1 ring-teal-300 focus:ring-2 focus:ring-teal-400"
    />
  )
}

const VERDICT_TEXT: Record<string, string> = {
  supported: 'readingRoom.verdict.supported',
  partially_supported: 'readingRoom.verdict.partial',
  unsupported: 'readingRoom.verdict.unsupported',
  contradicted: 'readingRoom.verdict.contradicted',
}

function RichText({
  text,
  marks,
  flashId,
  sectionKey,
  findings,
  draft,
  frames,
  onShowFinding,
}: {
  text: string
  marks: EditorMark[]
  flashId: string | null
  sectionKey: SectionKey
  findings?: BackendFindings | null
  draft?: BackendDraftReport | null
  frames: DicomFramePreview[]
  onShowFinding: (alias: string) => void
}) {
  const { t } = useLocale()
  const out: ReactNode[] = []
  let pos = 0
  const cites = (chunk: string, keyBase: string) =>
    splitCitations(chunk).map((part, i) =>
      part.kind === 'text' ? (
        <Fragment key={`${keyBase}-${i}`}>{part.text}</Fragment>
      ) : (
        <span key={`${keyBase}-${i}`} className="whitespace-nowrap">
          {part.aliases.map((alias) => (
            <CiteChip
              key={alias}
              alias={alias}
              findings={findings}
              draft={draft}
              frames={frames}
              onShowFinding={onShowFinding}
            />
          ))}
        </span>
      ),
    )
  marks.forEach((m, i) => {
    if (m.start > pos) out.push(...cites(text.slice(pos, m.start), `t${i}`))
    if (m.highlight) {
      out.push(
        <mark key={`m${i}`} data-report-highlight className="vm-flash rounded bg-yellow-200 px-0.5 text-inherit">
          {cites(text.slice(m.start, m.end), `m${i}`)}
        </mark>,
      )
      pos = m.end
      return
    }
    const id = `${sectionKey}-${i}`
    const label = t(VERDICT_TEXT[m.label] ?? 'readingRoom.verdict.partial')
    out.push(
      <span
        key={`m${i}`}
        data-check-tone={m.tone}
        data-check-id={id}
        title={m.tone === 'ok' ? label : [label, m.note].filter(Boolean).join(' — ')}
        className={`${TONE_CLASS[m.tone]} ${flashId === id ? 'vm-flash' : ''}`}
      >
        {cites(text.slice(m.start, m.end), `m${i}`)}
      </span>,
    )
    pos = m.end
  })
  if (pos < text.length) out.push(...cites(text.slice(pos), 'end'))
  return <>{out}</>
}

/** Small "F2" chip; hover shows what the AI saw, click opens that slice in the viewer. */
function CiteChip({
  alias,
  findings,
  draft,
  frames,
  onShowFinding,
}: {
  alias: string
  findings?: BackendFindings | null
  draft?: BackendDraftReport | null
  frames: DicomFramePreview[]
  onShowFinding: (alias: string) => void
}) {
  const { t } = useLocale()
  const ref = useRef<HTMLButtonElement>(null)
  const [at, setAt] = useState<{ x: number; y: number; above: boolean } | null>(null)
  const isSource = alias.startsWith('S')
  const finding = isSource ? null : findingForAlias(alias, findings, draft?.citation_map)
  const sourceId = isSource ? draft?.citation_map?.[alias] : undefined
  const source = sourceId ? draft?.rag_citations?.find((c) => c.source_id === sourceId) : undefined
  const ev = finding?.evidence_references?.find((e) => e.sop_instance_uid && e.review_status !== 'rejected')
  const frame = ev ? frames.find((f) => f.sopInstanceUid === ev.sop_instance_uid) : undefined

  const open = () => {
    const r = ref.current?.getBoundingClientRect()
    if (!r) return
    const above = r.bottom + 260 > window.innerHeight
    setAt({ x: Math.min(Math.max(8, r.left - 8), window.innerWidth - 296), y: above ? r.top - 8 : r.bottom + 8, above })
  }

  return (
    <>
      <button
        ref={ref}
        type="button"
        data-cite
        onMouseEnter={open}
        onMouseLeave={() => setAt(null)}
        onFocus={open}
        onBlur={() => setAt(null)}
        onClick={(e) => {
          e.stopPropagation()
          if (!isSource) onShowFinding(alias)
        }}
        className={`mx-0.5 inline-flex h-[18px] items-center rounded-full px-1.5 align-[1px] font-mono text-[10.5px] font-bold transition ${
          isSource
            ? 'cursor-help bg-violet-50 text-violet-700 ring-1 ring-inset ring-violet-200'
            : 'bg-teal-600 text-white shadow-sm hover:bg-teal-700 hover:shadow'
        }`}
        aria-label={isSource ? t('readingRoom.sourceChip', { alias }) : t('readingRoom.findingChip', { alias })}
      >
        {alias}
      </button>
      {at
        ? createPortal(
            <div
              role="tooltip"
              className="vm-pop pointer-events-none fixed z-[80] w-72 overflow-hidden rounded-xl bg-white text-left shadow-[0_16px_40px_rgba(15,23,42,0.22)] ring-1 ring-slate-200"
              style={{ left: at.x, top: at.y, transform: at.above ? 'translateY(-100%)' : undefined }}
            >
              {isSource ? (
                <div className="flex gap-2.5 p-3">
                  <BookOpen className="mt-0.5 h-4 w-4 shrink-0 text-violet-600" aria-hidden />
                  <div className="min-w-0 text-xs">
                    <p className="font-semibold text-navy-900">{source?.title || t('readingRoom.sourceUnknown')}</p>
                    <p className="mt-0.5 text-slate-500">{t('readingRoom.sourceHint')}</p>
                  </div>
                </div>
              ) : finding ? (
                <>
                  {frame && ev ? <EvidenceThumb frame={frame} bbox={ev.bbox} /> : null}
                  <div className="space-y-1 p-3 text-xs">
                    <p className="flex items-center gap-1.5">
                      <span className="rounded bg-navy-900 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">{alias}</span>
                      {typeof finding.model_confidence === 'number' ? (
                        <span className="text-slate-500">{t('readingRoom.confidence', { n: Math.round(finding.model_confidence * 100) })}</span>
                      ) : null}
                    </p>
                    <p className="leading-snug text-navy-900">{displayFindingDescription(finding.description)}</p>
                    {frame ? (
                      <p className="text-slate-500">
                        {[frame.seriesDescription, frame.instanceNumber != null ? t('readingRoom.slice', { n: frame.instanceNumber }) : '']
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    ) : null}
                    <p className="pt-1 font-medium text-teal-700">{ev ? t('readingRoom.clickToOpen') : t('readingRoom.noSlice')}</p>
                  </div>
                </>
              ) : (
                <p className="p-3 text-xs text-slate-500">{t('readingRoom.findingMissing')}</p>
              )}
            </div>,
            document.body,
          )
        : null}
    </>
  )
}

/** The evidence slice, small, with the AI box drawn on it. */
function EvidenceThumb({ frame, bbox }: { frame: DicomFramePreview; bbox?: BackendEvidenceReference['bbox'] }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const w = autoWindow(frame)
    renderFrameToCanvas(canvas, frame, { windowCenter: w.center, windowWidth: w.width })
    const ctx = canvas.getContext('2d')
    if (!ctx || !bbox) return
    ctx.strokeStyle = '#fbbf24'
    ctx.lineWidth = Math.max(2, Math.round(canvas.width / 160))
    ctx.strokeRect(bbox.x_min, bbox.y_min, bbox.x_max - bbox.x_min, bbox.y_max - bbox.y_min)
  }, [frame, bbox])
  return (
    <div className="flex h-36 items-center justify-center bg-black">
      <canvas ref={ref} className="max-h-36 max-w-full" />
    </div>
  )
}
