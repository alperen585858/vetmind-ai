import { useState } from 'react'
import { Copy, Link2, MessageCircle, Mail } from 'lucide-react'
import { Button } from '../../shared/ui/Button'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import { toastErrorBody } from '../../shared/lib/apiErrors'
import { createCaseReportViewLink, revokeCaseReportViewLinks, type CaseReportViewLink } from '../../shared/api'
import { reportShareUrl, shareExpiryIso, shareTargets } from './lib/ownerShareLink'

/**
 * The vet makes a link to the approved report and passes it to the owner (copy, WhatsApp, mail).
 * The product sends nothing itself. Only shown for an approved report to vet / clinic owner.
 */
export function OwnerShareLinkCard({ caseKey, ownerEmail }: { caseKey: string; ownerEmail?: string }) {
  const { t, locale } = useLocale()
  const { pushToast } = useApp()
  const [link, setLink] = useState<CaseReportViewLink | null>(null)
  const [busy, setBusy] = useState(false)

  const fail = (e: unknown, title: string) =>
    pushToast({ tone: 'error', title, body: toastErrorBody(e, t) })

  const create = async () => {
    setBusy(true)
    try {
      setLink(await createCaseReportViewLink(caseKey))
    } catch (e) {
      fail(e, t('ownerContact.shareFailed'))
    } finally {
      setBusy(false)
    }
  }

  const revoke = async () => {
    setBusy(true)
    try {
      await revokeCaseReportViewLinks(caseKey)
      setLink(null)
      pushToast({ tone: 'success', title: t('ownerContact.revoked') })
    } catch (e) {
      fail(e, t('ownerContact.revokeLinks'))
    } finally {
      setBusy(false)
    }
  }

  const url = link ? reportShareUrl(window.location.origin, link.token, locale) : ''
  const targets = link ? shareTargets(url, t('ownerContact.shareMsg'), t('ownerContact.shareSubject'), ownerEmail) : null

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      pushToast({ tone: 'success', title: t('ownerContact.shareCopied') })
    } catch (e) {
      fail(e, t('ownerContact.shareCopy'))
    }
  }

  return (
    <div className="space-y-3 border-t border-slate-100 px-5 py-4" data-testid="owner-share-link">
      <div className="flex items-center gap-2 text-sm font-medium text-navy-900">
        <Link2 className="h-4 w-4" />
        {t('ownerContact.shareTitle')}
      </div>
      <p className="text-xs text-slate-500">{t('ownerContact.shareHint')}</p>
      {link && targets ? (
        <div className="space-y-2">
          <input
            readOnly
            value={url}
            aria-label={t('ownerContact.shareTitle')}
            onFocus={(e) => e.currentTarget.select()}
            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700"
          />
          <p className="text-xs text-slate-500">
            {t('ownerContact.shareExpires', { time: new Date(shareExpiryIso(link.expires_at)).toLocaleString(locale === 'en' ? 'en-GB' : 'tr-TR') })}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => void copy()}>
              <Copy className="h-4 w-4" /> {t('ownerContact.shareCopy')}
            </Button>
            <a
              href={targets.whatsapp}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <MessageCircle className="h-4 w-4" /> {t('ownerContact.shareWhatsapp')}
            </a>
            <a
              href={targets.mailto}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Mail className="h-4 w-4" /> {t('ownerContact.shareMail')}
            </a>
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={() => void create()}>
          {t('ownerContact.shareCreate')}
        </Button>
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void revoke()}>
          {t('ownerContact.revokeLinks')}
        </Button>
      </div>
    </div>
  )
}
