import { useCallback, useState, type ReactNode } from 'react'
import { useLocale } from '../shell/LocaleContext'
import { Button } from './Button'
import { Modal } from './Modal'

interface Question {
  text: string
  /** What happens on yes, e.g. "Ekipten çıkar": title and button, so nobody has to guess what "OK" does. */
  action: string
  /** Red button for what cannot simply be undone. */
  danger?: boolean
}

/**
 * Our own question instead of the browser's pop-up.
 * `const [ask, dialog] = useConfirm()`; render `dialog`; `if (!(await ask({ ... }))) return`.
 * Cancel, Escape and the close button answer no.
 */
export function useConfirm(): [(q: Question) => Promise<boolean>, ReactNode] {
  const { t } = useLocale()
  const [open, setOpen] = useState<(Question & { answer: (yes: boolean) => void }) | null>(null)
  const ask = useCallback((q: Question) => new Promise<boolean>((answer) => setOpen({ ...q, answer })), [])
  const close = (yes: boolean) => {
    open?.answer(yes)
    setOpen(null)
  }
  const dialog = open ? (
    <Modal
      open
      onClose={() => close(false)}
      title={open.action}
      footer={
        <>
          <Button variant="secondary" size="sm" data-autofocus onClick={() => close(false)}>
            {t('common.cancel')}
          </Button>
          <Button variant={open.danger ? 'danger' : 'primary'} size="sm" onClick={() => close(true)}>
            {open.action}
          </Button>
        </>
      }
    >
      <p className="text-sm leading-relaxed text-slate-600">{open.text}</p>
    </Modal>
  ) : null
  return [ask, dialog]
}
