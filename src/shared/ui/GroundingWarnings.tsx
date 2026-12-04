import { AlertOctagon, AlertTriangle, Info, ShieldCheck } from 'lucide-react'
import { Card, CardHeader } from './Card'
import { useLocale } from '../shell/LocaleContext'
import { parseWarnings, type ReviewWarning, type WarningKind } from '../lib/grounding'

export type WarningVerdict = 'wrong' | 'useful'

const STYLE: Record<WarningKind, string> = {
  overclaim: 'bg-rose-50 text-rose-900',
  unknown_ref: 'bg-rose-50 text-rose-900',
  uncited: 'bg-amber-50 text-amber-900',
  omitted: 'bg-amber-50 text-amber-900',
  system: 'bg-slate-50 text-slate-700',
}

function Item({
  w,
  verdict,
  onVerdict,
}: {
  w: ReviewWarning
  verdict?: WarningVerdict
  onVerdict?: (raw: string, verdict: WarningVerdict | null) => void
}) {
  const { t } = useLocale()
  const Icon = w.kind === 'overclaim' || w.kind === 'unknown_ref' ? AlertOctagon : AlertTriangle
  // A warning marked wrong fades: the radiologist has dealt with it.
  const style = verdict === 'wrong' ? 'bg-slate-50 text-slate-500' : STYLE[w.kind]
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
        {onVerdict && (
          <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs">
            {verdict ? (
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
}: {
  warnings?: string[] | null
  checked: boolean
  verdicts?: { warning: string; verdict: WarningVerdict }[]
  onVerdict?: (raw: string, verdict: WarningVerdict | null) => void
}) {
  const { t } = useLocale()
  const items = parseWarnings(warnings).filter((w) => !isDisclaimerNote(w))
  const issues = items.filter((w) => w.kind !== 'system')
  const system = items.filter((w) => w.kind === 'system')
  const verdictOf = new Map((verdicts ?? []).map((v) => [v.warning, v.verdict]))
  const open = issues.filter((w) => verdictOf.get(w.raw) !== 'wrong').length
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
      {issues.length > 0 && (
        <ul className="space-y-2 p-4">
          {issues.map((w) => (
            <Item key={w.raw} w={w} verdict={verdictOf.get(w.raw)} onVerdict={onVerdict} />
          ))}
        </ul>
      )}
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
