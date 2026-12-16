import { useEffect, useState } from 'react'
import { Check, Copy, KeyRound, Loader2, Network, Trash2 } from 'lucide-react'
import { createPacsKey, getPacsConnection, revokePacsKey } from '../../shared/api'
import { presentApiError } from '../../shared/lib/apiErrors'
import { useApp } from '../../shared/shell/AppContext'
import { useLocale } from '../../shared/shell/LocaleContext'
import type { PacsConnection } from '../../shared/types'
import { Button } from '../../shared/ui/Button'
import { Card, CardHeader } from '../../shared/ui/Card'
import { useConfirm } from '../../shared/ui/useConfirm'

/** Orthanc's DicomWeb plugin "Servers" entry, for the IT person who sets up the PACS. */
export function orthancSnippet(stowUrl: string, key: string): string {
  return JSON.stringify(
    { DicomWeb: { Servers: { vetmind: { Url: `${stowUrl}/`, Username: 'vetmind', Password: key, HasDelete: false } } } },
    null,
    2,
  )
}

function CopyField({ label, value, mono = true }: { label: string; value: string; mono?: boolean }) {
  const { t } = useLocale()
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      setCopied(false)
    }
  }
  return (
    <div>
      <p className="mb-1 text-xs font-medium text-slate-500">{label}</p>
      <div className="flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
        <code className={`min-w-0 flex-1 whitespace-pre-wrap break-all text-xs text-slate-800 ${mono ? 'font-mono' : ''}`}>{value}</code>
        <button
          type="button"
          onClick={() => void copy()}
          className="shrink-0 rounded-lg p-1 text-slate-500 hover:bg-slate-200 hover:text-slate-700"
          aria-label={t('pacs.copy')}
          title={t('pacs.copy')}
        >
          {copied ? <Check className="h-4 w-4 text-emerald-600" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
        </button>
      </div>
    </div>
  )
}

/** Settings → PACS connection: one key per clinic; studies then arrive without uploading. */
export function PacsConnectionCard() {
  const { pushToast } = useApp()
  const { t, intlLocale } = useLocale()
  const [ask, confirmDialog] = useConfirm()
  const [conn, setConn] = useState<PacsConnection | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void getPacsConnection()
      .then(setConn)
      .catch(() => setConn(null))
  }, [])

  const run = async (action: () => Promise<PacsConnection>) => {
    setBusy(true)
    try {
      setConn(await action())
    } catch (err) {
      pushToast({ tone: 'error', title: t('pacs.settingsTitle'), body: presentApiError(err, t).message })
    } finally {
      setBusy(false)
    }
  }

  const onCreate = async () => {
    if (conn?.configured && !(await ask({ text: t('pacs.rotateConfirm'), action: t('pacs.rotate'), danger: true }))) return
    void run(createPacsKey)
  }
  const onRevoke = async () => {
    if (!(await ask({ text: t('pacs.revokeConfirm'), action: t('pacs.revoke'), danger: true }))) return
    void run(revokePacsKey)
  }

  const date = (iso?: string | null) => (iso ? new Date(iso).toLocaleString(intlLocale) : t('pacs.never'))

  return (
    <Card className="lg:col-span-2">
      {confirmDialog}
      <CardHeader title={t('pacs.settingsTitle')} subtitle={t('pacs.settingsHint')} icon={<Network className="h-5 w-5" />} />
      {conn === null ? (
        <p className="flex items-center gap-2 p-5 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {t('pacs.loading')}
        </p>
      ) : (
        <div className="space-y-4 p-5">
          <div className="flex flex-wrap items-center gap-3">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${
                conn.configured ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'
              }`}
            >
              <span className={`h-2 w-2 rounded-full ${conn.configured ? 'bg-emerald-500' : 'bg-slate-400'}`} aria-hidden />
              {conn.configured ? t('pacs.statusOn') : t('pacs.statusOff')}
            </span>
            {conn.configured ? (
              <span className="text-xs text-slate-500">
                {t('pacs.lastUsed', { date: date(conn.last_used_at) })} · {t('pacs.keyEnds', { hint: conn.key_hint ?? '' })}
              </span>
            ) : null}
          </div>

          {conn.token ? (
            <div className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50/60 p-4">
              <p className="text-sm font-medium text-amber-900">{t('pacs.keyOnce')}</p>
              <CopyField label={t('pacs.key')} value={conn.token} />
              <CopyField label={t('pacs.orthancConfig')} value={orthancSnippet(conn.stow_url, conn.token)} />
            </div>
          ) : null}

          <CopyField label={t('pacs.address')} value={conn.stow_url} />
          <p className="text-xs leading-relaxed text-slate-500">{t('pacs.howTo')}</p>

          <div className="flex flex-wrap gap-2">
            <Button size="sm" icon={<KeyRound className="h-4 w-4" />} onClick={() => void onCreate()} disabled={busy}>
              {conn.configured ? t('pacs.rotate') : t('pacs.create')}
            </Button>
            {conn.configured ? (
              <Button size="sm" variant="ghost" icon={<Trash2 className="h-4 w-4" />} onClick={() => void onRevoke()} disabled={busy}>
                {t('pacs.revoke')}
              </Button>
            ) : null}
          </div>
        </div>
      )}
    </Card>
  )
}
