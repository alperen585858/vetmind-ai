import { useCallback, useEffect, useRef, useState } from 'react'
import { MessageCircleQuestion, PenLine } from 'lucide-react'
import { markNotificationRead } from '../../shared/api'
import { listQuestions, type QuestionItem } from '../../shared/api/questions'
import { refreshQuestionCount } from '../../shared/hooks/useQuestionCount'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import { Button } from '../../shared/ui/Button'
import { Card } from '../../shared/ui/Card'
import { EmptyState } from '../../shared/ui/EmptyState'
import { PageHeader } from '../../shared/ui/PageHeader'
import { AskDialog } from './AskDialog'
import { QuestionCard } from './QuestionCard'
import { questionGroups } from './questionGroups'

/** Menu: the vet's questions to the radiologist and back, with their answers, over all cases. */
export default function QuestionsPage() {
  const { t } = useLocale()
  const { role } = useApp()
  const isExpert = role === 'expert'
  const [items, setItems] = useState<QuestionItem[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [asking, setAsking] = useState(false)
  const request = useRef<AbortController | null>(null)

  const load = useCallback(() => {
    request.current?.abort()
    const c = new AbortController()
    request.current = c
    listQuestions(c.signal)
      .then(async (list) => {
        if (c.signal.aborted) return
        setItems(list)
        setFailed(false)
        // On screen now, so no longer new in the menu; the mark on the card stays until the next visit.
        const notices = list.flatMap((q) => q.new_answer_notice ?? [])
        await Promise.allSettled(notices.map((id) => markNotificationRead(id)))
        refreshQuestionCount()
      })
      .catch(() => {
        if (!c.signal.aborted) setFailed(true)
      })
  }, [])

  useEffect(() => {
    load()
    return () => request.current?.abort()
  }, [load, role])

  const ask = (
    <Button icon={<PenLine className="h-4 w-4" />} onClick={() => setAsking(true)}>
      {t(isExpert ? 'questions.askVet' : 'questions.askExpert')}
    </Button>
  )

  return (
    <div className="space-y-6">
      <PageHeader
        title={t(isExpert ? 'questions.titleExpert' : 'questions.titleVet')}
        subtitle={t(isExpert ? 'questions.hintExpert' : 'questions.hintVet')}
        actions={items?.length ? ask : undefined}
      />

      {failed ? (
        <Card className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <p role="alert" className="text-sm text-rose-700">{t('questions.loadFailed')}</p>
          <Button size="sm" variant="secondary" onClick={load}>
            {t('common.retry')}
          </Button>
        </Card>
      ) : null}
      {items === null && !failed ? (
        <p role="status" className="text-sm text-slate-600">{t('common.loading')}</p>
      ) : null}
      {items?.length === 0 && !failed ? (
        <Card>
          <EmptyState
            icon={<MessageCircleQuestion className="h-5 w-5" />}
            title={t('questions.emptyTitle')}
            text={t(isExpert ? 'questions.emptyExpert' : 'questions.emptyVet')}
            action={ask}
          />
        </Card>
      ) : null}

      {questionGroups(items ?? []).map((g) => (
        <section key={g.key} aria-labelledby={`questions-${g.key}`} className="space-y-3">
          <h2 id={`questions-${g.key}`} className="font-display text-lg font-bold text-navy-900">
            {t(`questions.group.${g.key}`)} <span className="font-normal text-slate-500">({g.items.length})</span>
          </h2>
          <ul className="space-y-3">
            {g.items.map((q) => (
              <QuestionCard key={q.request_id} question={q} onAnswered={load} />
            ))}
          </ul>
        </section>
      ))}

      {asking ? (
        <AskDialog
          toRole={isExpert ? 'vet' : 'expert'}
          onClose={() => setAsking(false)}
          onSent={() => {
            setAsking(false)
            load()
          }}
        />
      ) : null}
    </div>
  )
}
