import { Check } from 'lucide-react'

export function StepIndicator({
  steps,
  current,
  onSelect,
  accent = 'teal',
}: {
  steps: string[]
  current: number
  onSelect?: (i: number) => void
  accent?: 'teal' | 'sky'
}) {
  const doneBg = accent === 'sky' ? 'bg-sky-500 text-white' : 'bg-teal-600 text-white'
  const doneText = accent === 'sky' ? 'text-sky-700' : 'text-teal-700'
  const doneLine = accent === 'sky' ? 'bg-sky-400' : 'bg-teal-500'
  return (
    <div>
      {/* relative: keeps the screen-reader-only labels inside the scroll box on narrow screens */}
      <ol className="relative flex w-full items-center overflow-x-auto pb-1">
        {steps.map((s, i) => {
          const done = i < current
          const active = i === current
          return (
            <li key={s} className={`flex items-center ${i < steps.length - 1 ? 'flex-1' : ''}`}>
              <button
                type="button"
                disabled={!done || !onSelect}
                onClick={() => onSelect?.(i)}
                className="flex shrink-0 items-center gap-2 disabled:cursor-default"
                title={s}
                aria-current={active ? 'step' : undefined}
              >
                <span
                  className={`flex h-8 w-8 items-center justify-center rounded-full text-sm font-semibold transition ${
                    done ? doneBg : active ? 'bg-navy-900 text-white ring-4 ring-navy-100' : 'bg-slate-100 text-slate-500'
                  }`}
                >
                  {done ? <Check className="h-4 w-4" /> : i + 1}
                </span>
                {/* Every label fits only on wide screens; narrower ones show the current step's name. */}
                <span
                  className={`whitespace-nowrap text-sm font-medium ${
                    active
                      ? 'sr-only text-navy-900 sm:not-sr-only sm:inline'
                      : `sr-only xl:not-sr-only xl:inline ${done ? doneText : 'text-slate-500'}`
                  }`}
                >
                  {s}
                </span>
              </button>
              {i < steps.length - 1 && (
                <span className={`mx-2 h-0.5 min-w-[0.75rem] flex-1 rounded sm:mx-3 ${done ? doneLine : 'bg-slate-200'}`} />
              )}
            </li>
          )
        })}
      </ol>
      {steps[current] ? (
        <p className="mt-2 text-sm font-medium text-navy-900 sm:hidden" aria-hidden>
          {current + 1}/{steps.length} · {steps[current]}
        </p>
      ) : null}
    </div>
  )
}
