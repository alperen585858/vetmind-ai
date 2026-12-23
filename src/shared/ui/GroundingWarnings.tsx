import { AlertOctagon, AlertTriangle, Info, ShieldCheck, Wand2 } from 'lucide-react'
import { Card, CardHeader } from './Card'
import { useLocale } from '../shell/LocaleContext'
import { parseWarnings, warningCheck, type ReviewWarning, type WarningKind } from '../lib/grounding'

export type WarningVerdict = 'wrong' | 'useful'

const STYLE: Record<WarningKind, string> = {
  overclaim: 'bg-rose-50 text-rose-900',
  unknown_ref: 'bg-rose-50 text-rose-900',
  uncited: 'bg-amber-50 text-amber-900',
  omitted: 'bg-amber-50 text-amber-900',
  system: 'bg-slate-50 text-slate-700',
}

/** The (first) draft sentence a warning quotes (“…” or "…"), without the "…" a long quote is cut with. */
export function quotedSentence(w: ReviewWarning): string | null {
  const m = w.detail.match(/“(.+?)”/s) ?? w.detail.match(/"(.+?)"/s)
  if (!m) return null
  return m[1].replace(/…$/, '').replace(/\s*\[[^\]]*\]\s*/g, ' ').replace(/[.\s]+$/, '').trim() || null
}

function Item({
  w,
  verdict,
  onVerdict,
  onJump,
  onFix,
  onShowFinding,
}: {
  w: ReviewWarning
  verdict?: WarningVerdict
  onVerdict?: (raw: string, verdict: WarningVerdict | null) => void
  onJump?: (sentence: string, raw?: string) => void
  onFix?: (raw: string) => void
  onShowFinding?: (alias: string) => void
}) {
  const { t } = useLocale()
  const Icon = w.kind === 'overclaim' || w.kind === 'unknown_ref' ? AlertOctagon : AlertTriangle
  // A warning marked wrong fades: the radiologist has dealt with it.
  const style = verdict === 'wrong' ? 'bg-slate-50 text-slate-500' : STYLE[w.kind]
  const quote = quotedSentence(w)
  // Image-check warnings name a finding, not a sentence: open its slice instead.
  const findingAlias = w.raw.match(/^Image check: finding (F\d+) /)?.[1]
  return (
    <li className={`flex gap-2 rounded-lg p-3 text-sm ${style}`}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">
          {w.title}
          {w.section && <span className="ml-1.5 font-normal opacity-75">· {w.section}</span>}
        </p>
        <p className={`mt-0.5 break-words text-[13px] leading-relaxed ${verdict === 'wrong' ? 'line-through' : ''}`}>
          {w.detail}
        </p>
        {(onVerdict || onFix || (onJump && quote) || (onShowFinding && findingAlias)) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs">
            {onFix && verdict !== 'wrong' && (
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-0.5 font-semibold shadow-sm ring-1 ring-inset ring-current/20 hover:bg-white/70"
                onClick={() => onFix(w.raw)}
              >
                <Wand2 className="h-3 w-3" aria-hidden />
                {t('kb.groundingFix')}
              </button>
            )}
            {onShowFinding && findingAlias && (
              <button
                type="button"
                className="font-semibold underline opacity-90 hover:opacity-100"
                onClick={() => onShowFinding(findingAlias)}
              >
                {t('kb.groundingShowOnImage')}
              </button>
            )}
            {onJump && quote && (
              <button type="button" className="font-semibold underline opacity-90 hover:opacity-100" onClick={() => onJump(quote, w.raw)}>
                {t('kb.groundingShowSentence')}
              </button>
            )}
            {!onVerdict ? null : verdict ? (
              <>
                <span className="font-medium">
                  {verdict === 'wrong' ? t('kb.groundingMarkedWrong') : t('kb.groundingMarkedUseful')}
                </span>
                <button type="button" className="underline opacity-80 hover:opacity-100" onClick={() => onVerdict(w.raw, null)}>
                  {t('kb.groundingUndo')}
                </button>
              </>
            ) : (
              <>
                <button type="button" className="underline opacity-80 hover:opacity-100" onClick={() => onVerdict(w.raw, 'useful')}>
                  {t('kb.groundingUseful')}
                </button>
                <button type="button" className="underline opacity-80 hover:opacity-100" onClick={() => onVerdict(w.raw, 'wrong')}>
                  {t('kb.groundingWrong')}
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </li>
  )
}

const SERIOUS = new Set<WarningKind>(['overclaim', 'unknown_ref'])

/** Serious unless an admin demoted its check to minor (it misfired too often). */
function isSerious(w: ReviewWarning, minorChecks?: Set<string>): boolean {
  if (!SERIOUS.has(w.kind)) return false
  const check = minorChecks?.size ? warningCheck(w.raw) : null
  return !(check && minorChecks?.has(check))
}

/** Serious warnings on a draft the radiologist has not marked wrong: approval needs them acknowledged. */
export function openSeriousWarnings(
  warnings: string[] | null | undefined,
  verdicts?: { warning: string; verdict: WarningVerdict }[],
  minorChecks?: Set<string>,
): string[] {
  const wrong = new Set((verdicts ?? []).filter((v) => v.verdict === 'wrong').map((v) => v.warning))
  return parseWarnings(warnings)
    .filter((w) => isSerious(w, minorChecks) && !isDisclaimerNote(w) && !wrong.has(w.raw))
    .map((w) => w.raw)
}

export function openSeriousCount(
  warnings: string[] | null | undefined,
  verdicts?: { warning: string; verdict: WarningVerdict }[],
  minorChecks?: Set<string>,
): number {
  return openSeriousWarnings(warnings, verdicts, minorChecks).length
}

function isDisclaimerNote(w: { detail: string; raw: string }): boolean {
  return /SENTETİK|klinik doğrulan|tıbbi görüntü|sentetiktir|demo \/ karma|radyolog incelemesi|SYNTHETIC|not clinical/i.test(
    `${w.detail} ${w.raw}`,
  )
}

/** Validation-layer card: grounding issues first, structural/system notes collapsed.
 *  With ``onVerdict`` the radiologist can mark a warning useful or wrong (how often each check misfires). */
export function GroundingWarnings({
  warnings,
  checked,
  verdicts,
  onVerdict,
  onJump,
  canFix,
  onFix,
  onShowFinding,
  minorChecks,
}: {
  warnings?: string[] | null
  checked: boolean
  verdicts?: { warning: string; verdict: WarningVerdict }[]
  onVerdict?: (raw: string, verdict: WarningVerdict | null) => void
  /** Show the quoted sentence in the report (scroll / select it). */
  onJump?: (sentence: string, raw?: string) => void
  /** Whether a warning has a safe one-click fix in the current text (side / level / sex mix-ups). */
  canFix?: (raw: string) => boolean
  onFix?: (raw: string) => void
  /** Open a finding's slice in the viewer (image-check warnings). */
  onShowFinding?: (alias: string) => void
  /** Checks an admin demoted to minor warnings (useMinorChecks). */
  minorChecks?: Set<string>
}) {
  const { t } = useLocale()
  const items = parseWarnings(warnings, t).filter((w) => !isDisclaimerNote(w))
  const issues = items.filter((w) => w.kind !== 'system')
  const system = items.filter((w) => w.kind === 'system')
  const verdictOf = new Map((verdicts ?? []).map((v) => [v.warning, v.verdict]))
  const open = issues.filter((w) => verdictOf.get(w.raw) !== 'wrong').length
  // Statements a radiologist could act on wrongly come first; missing citations and the like
  // fold into one line when there is something more serious to read.
  const serious = issues.filter((w) => isSerious(w, minorChecks))
  const minor = issues.filter((w) => !isSerious(w, minorChecks))
  const item = (w: ReviewWarning) => (
    <Item
      key={w.raw}
      w={w}
      verdict={verdictOf.get(w.raw)}
      onVerdict={onVerdict}
      onJump={onJump}
      onFix={onFix && canFix?.(w.raw) ? onFix : undefined}
      onShowFinding={onShowFinding}
    />
  )
  if (!items.length) return null
  return (
    <Card className={open ? 'border-amber-200' : ''}>
      <CardHeader
        title={t('kb.groundingTitle')}
        subtitle={
          issues.length
            ? open
              ? t('kb.groundingIssues', { count: open })
              : t('kb.groundingAllJudged')
            : checked
              ? t('kb.groundingPassed')
              : t('kb.groundingStructural')
        }
        icon={open ? <AlertTriangle className="h-5 w-5 text-amber-600" /> : <ShieldCheck className="h-5 w-5 text-emerald-600" />}
      />
      {serious.length > 0 && <ul className="space-y-2 p-4">{serious.map(item)}</ul>}
      {minor.length > 0 &&
        (serious.length ? (
          <details className="border-t border-slate-100 px-4 py-3">
            <summary className="cursor-pointer text-sm font-medium text-slate-700">
              {t('kb.groundingMinor', { count: minor.length })}
            </summary>
            <ul className="mt-2 space-y-2">{minor.map(item)}</ul>
          </details>
        ) : (
          <ul className="space-y-2 p-4">{minor.map(item)}</ul>
        ))}
      {system.length > 0 && (
        <details className="border-t border-slate-100 px-5 py-3 text-xs text-slate-600">
          <summary className="flex cursor-pointer items-center gap-1.5 font-medium">
            <Info className="h-3.5 w-3.5" /> {t('kb.groundingSystemNotes', { count: system.length })}
          </summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {system.map((w) => <li key={w.raw}>{w.detail}</li>)}
          </ul>
        </details>
      )}
    </Card>
  )
}
