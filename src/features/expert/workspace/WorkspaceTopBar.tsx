import { ArrowLeft, CheckCircle2, ChevronLeft, ChevronRight, Clock, Save, Send, XCircle } from 'lucide-react'
import { LocalizedLink } from '../../../shared/shell/LocalizedLink'
import { useLocale } from '../../../shared/shell/LocaleContext'
import { Button } from '../../../shared/ui/Button'
import { MoreActions } from './MoreActions'
import { PriorityBadge } from '../../../shared/ui/StatusBadge'
import { SpeciesIcon3D } from '../../../shared/ui/SpeciesIcon3D'
import { modalityLabel, regionLabel } from '../../../shared/lib/displayClean'
import { formatSlaRemaining, slaBadgeClass, slaLabelsFromT, slaTone, slaWindowHours } from '../../../shared/lib/reviewSla'
import type { VetCase } from '../../../shared/types'

/**
 * Slim bar that stays on screen while the page scrolls: who the patient is, worklist
 * navigation, save, and the decision (approve / revise / reject) — always one click away.
 */
export function WorkspaceTopBar({
  c,
  subline,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  saving,
  saveStatus = null,
  savedAt = null,
  immutable,
  approveBlocked,
  validationFailed,
  onSave,
  onApprove,
  onRevise,
  onReject,
  room = false,
}: {
  c: VetCase
  /** "Köpek · Golden · 7 yaş · Klinik" */
  subline: string
  hasPrev: boolean
  hasNext: boolean
  onPrev: () => void
  onNext: () => void
  saving: boolean
  /** Shown beside the save button: unsaved text, the last save time, or a failed autosave. */
  saveStatus?: 'unsaved' | 'saved' | 'failed' | null
  savedAt?: Date | null
  immutable: boolean
  approveBlocked: boolean
  validationFailed: boolean
  onSave: () => void
  onApprove: () => void
  onRevise: () => void
  onReject: () => void
  /** Reading room: part of the dark frame around the image. */
  room?: boolean
}) {
  const { t, intlLocale } = useLocale()
  const savedTime = savedAt ? savedAt.toLocaleTimeString(intlLocale, { hour: '2-digit', minute: '2-digit' }) : ''
  const navButton = `inline-flex h-9 w-9 items-center justify-center rounded-lg transition disabled:cursor-not-allowed disabled:opacity-30 ${
    room ? 'text-slate-300 hover:bg-white/10 hover:text-white' : 'text-slate-600 hover:bg-slate-100'
  }`
  return (
    <div
      className={
        room
          ? 'vm-room-bar relative z-30 border-b border-white/10 bg-[#0b1727] px-4 py-2'
          : 'z-10 -mx-4 mb-4 border-b border-slate-200/80 bg-white/90 px-4 py-3 backdrop-blur-md sm:-mx-6 sm:px-6 md:sticky md:top-[4.25rem] lg:-mx-8 lg:px-8'
      }
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <LocalizedLink
            to="/kuyruk"
            className={navButton}
            title={t('review.workspace.backToQueue')}
            aria-label={t('review.workspace.backToQueue')}
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
          </LocalizedLink>
          <span aria-hidden className="vm-species flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-50 ring-1 ring-slate-200/80">
            <SpeciesIcon3D species={c.patient.species} size={32} />
          </span>
          <div className="min-w-0">
            <h1 className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className={`font-display text-lg font-bold tracking-tight ${room ? 'text-white' : 'text-navy-900'}`}>{c.patient.name}</span>
              <span className="font-mono text-xs text-slate-400">{c.no}</span>
              {c.modality ? (
                <span className="vm-chip rounded-md bg-teal-600 px-1.5 py-0.5 text-[11px] font-bold text-white">{modalityLabel(t, c.modality)}</span>
              ) : null}
              {c.anatomicalRegion ? (
                <span className="vm-chip rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-700">
                  {regionLabel(t, c.anatomicalRegion)}
                </span>
              ) : null}
              {c.priority !== 'Normal' ? <PriorityBadge priority={c.priority} /> : null}
              {c.reviewDueAt && !immutable ? (
                <span
                  className={`vm-chip inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${slaBadgeClass(slaTone(c.reviewDueAt))}`}
                  title={t('review.workspace.slaTitle', { hours: slaWindowHours(c.awaitingReviewSince, c.reviewDueAt, c.priority) })}
                >
                  <Clock className="h-3 w-3" aria-hidden />
                  {formatSlaRemaining(c.reviewDueAt, Date.now(), slaLabelsFromT(t))}
                </span>
              ) : null}
            </h1>
            {subline ? <p className={`truncate text-xs ${room ? 'text-slate-300' : 'text-slate-500'}`}>{subline}</p> : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center">
            <button type="button" className={navButton} disabled={!hasPrev} onClick={onPrev} title={t('review.workspace.prevCase')} aria-label={t('review.workspace.prevCase')}>
              <ChevronLeft className="h-4 w-4" aria-hidden />
            </button>
            <button type="button" className={navButton} disabled={!hasNext} onClick={onNext} title={t('review.workspace.nextCase')} aria-label={t('review.workspace.nextCase')}>
              <ChevronRight className="h-4 w-4" aria-hidden />
            </button>
          </div>
          <span className={`h-6 w-px ${room ? 'bg-white/15' : 'bg-slate-200'}`} aria-hidden />
          {immutable ? null : (
            <Button variant={room ? 'onDark' : 'ghost'} size="sm" icon={<Save className="h-3.5 w-3.5" />} onClick={onSave} disabled={saving} title="⌘S">
              {saving ? t('review.workspace.savingDraft') : t('wsSections.save')}
            </Button>
          )}
          {immutable || saving || !saveStatus ? null : (
            <span
              role="status"
              className={`text-xs ${
                saveStatus === 'failed' ? (room ? 'font-medium text-rose-300' : 'font-medium text-rose-700') : room ? 'text-slate-400' : 'text-slate-500'
              }`}
            >
              {saveStatus === 'failed'
                ? t('review.workspace.autosaveFailed')
                : saveStatus === 'unsaved'
                  ? t('review.workspace.unsavedChanges')
                  : t('review.workspace.savedAt', { time: savedTime })}
            </span>
          )}
          {immutable ? (
            <Button variant={room ? 'onDark' : 'secondary'} size="sm" icon={<Send className="h-3.5 w-3.5" />} onClick={onRevise}>
              {t('review.workspace.reviseBtn')}
            </Button>
          ) : (
            <MoreActions
              dark={room}
              actions={[
                { label: t('review.workspace.revisionBtn'), icon: <Send className="h-4 w-4" aria-hidden />, onSelect: onRevise },
                { label: t('review.reject'), icon: <XCircle className="h-4 w-4" aria-hidden />, onSelect: onReject, danger: true },
              ]}
            />
          )}
          {immutable ? (
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-800 ring-1 ring-inset ring-emerald-200">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
              {t('wsSections.approved')}
            </span>
          ) : (
            <Button
              size="sm"
              icon={<CheckCircle2 className="h-3.5 w-3.5" />}
              disabled={approveBlocked}
              onClick={onApprove}
              title={validationFailed ? t('review.approveBlockedValidation') : undefined}
            >
              {t('review.approve')}
            </Button>
          )}
        </div>
      </div>
      {validationFailed ? <p className={`mt-2 text-xs ${room ? 'text-amber-200' : 'text-amber-800'}`}>{t('review.approveBlockedValidation')}</p> : null}
      {immutable ? <p className={`mt-2 text-xs ${room ? 'text-slate-300' : 'text-slate-500'}`}>{t('review.workspace.immutableHint')}</p> : null}
    </div>
  )
}
