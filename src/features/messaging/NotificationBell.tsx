import { useLiveEvents } from '../../shared/live/liveStream'
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react'
import { safeInternalPath } from '../../shared/lib/safePath'
import { useLocalizedNavigate } from '../../shared/hooks/useLocalizedNavigate'
import { Bell, CheckCheck, Loader2, Trash2 } from 'lucide-react'
import {
  clearAllNotifications,
  deleteNotification,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  type AppNotification,
} from './api'
import { useLocale } from '../../shared/shell/LocaleContext'
import { fmtDate } from '../../shared/lib/format'

/** "(3) VetMind AI": replaces an earlier count, so it never piles up. */
export function titleWithCount(title: string, unread: number): string {
  const base = title.replace(/^\(\d+\+?\) /, '')
  return unread > 0 ? `(${unread > 99 ? '99+' : unread}) ${base}` : base
}

export function NotificationBell() {
  const { t } = useLocale()
  const nav = useLocalizedNavigate()
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<AppNotification[]>([])
  const [unread, setUnread] = useState(0)
  const [loading, setLoading] = useState(false)
  // Last refresh failed: the last good list and badge stay, with a retry (#282).
  const [failed, setFailed] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const ref = useRef<HTMLDivElement>(null)

  const refresh = useCallback(() => {
    setLoading(true)
    void listNotifications()
      .then((res) => {
        setItems(res.items)
        setUnread(res.unread_count)
        setFailed(false)
      })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => {
    refresh()
    // Live stream pushes changes; the slow poll is only a safety net.
    const id = window.setInterval(refresh, 120000)
    return () => window.clearInterval(id)
  }, [refresh])

  // On the browser tab too, for who works in another tab. A number only: no name, no title of a case.
  useEffect(() => {
    document.title = titleWithCount(document.title, unread)
    return () => {
      document.title = titleWithCount(document.title, 0) // signed out
    }
  }, [unread])

  useLiveEvents((e) => {
    if (e.type === 'notification' || e.type === 'ready' || e.type === 'resync') refresh()
  })

  useEffect(() => {
    const h = (e: globalThis.MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  const onOpen = () => {
    setOpen((o) => !o)
    if (!open) refresh()
  }

  const onClickItem = async (n: AppNotification) => {
    try {
      if (!n.read_at) await markNotificationRead(n.notification_id)
    } catch {
      /* ignore */
    }
    setOpen(false)
    nav(safeInternalPath(n.link_path))
    refresh()
  }

  const onMarkAll = async () => {
    try {
      await markAllNotificationsRead()
      refresh()
    } catch {
      /* ignore */
    }
  }

  const onDelete = async (n: AppNotification, e: MouseEvent) => {
    e.stopPropagation()
    e.preventDefault()
    setBusyId(n.notification_id)
    try {
      await deleteNotification(n.notification_id)
      setItems((prev) => prev.filter((x) => x.notification_id !== n.notification_id))
      if (!n.read_at) setUnread((u) => Math.max(0, u - 1))
    } catch {
      refresh()
    } finally {
      setBusyId(null)
    }
  }

  const onClearAll = async () => {
    if (!items.length) return
    setBusyId('__all__')
    try {
      await clearAllNotifications()
      setItems([])
      setUnread(0)
    } catch {
      refresh()
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="md:relative" ref={ref}>
      <button
        type="button"
        className="relative rounded-full p-2 text-slate-500 hover:bg-slate-100"
        aria-label={
          unread ? t('notifications.ariaUnread', { count: unread }) : t('notifications.title')
        }
        aria-expanded={open}
        onClick={onOpen}
      >
        <Bell className="h-5 w-5" aria-hidden />
        {unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-bold text-white">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>
      {open && (
        <div role="region"
          aria-label={t('notifications.title')}
          className="absolute inset-x-3 top-full mt-2 rounded-xl border border-slate-200 bg-white shadow-xl md:left-auto md:right-0 md:w-96">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2">
            <p className="text-sm font-semibold text-navy-900">{t('notifications.title')}</p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:underline disabled:opacity-40"
                onClick={() => void onMarkAll()}
                disabled={!unread || busyId !== null}
              >
                <CheckCheck className="h-3.5 w-3.5" /> {t('notifications.markAll')}
              </button>
              <button
                type="button"
                className="inline-flex items-center gap-1 text-xs font-medium text-rose-600 hover:underline disabled:opacity-40"
                onClick={() => void onClearAll()}
                disabled={!items.length || busyId !== null}
              >
                <Trash2 className="h-3.5 w-3.5" /> {t('notifications.clearAll')}
              </button>
            </div>
          </div>
          <div className="max-h-80 overflow-y-auto">
            {failed && (
              <div role="alert" className="flex items-center justify-between gap-2 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <span>{t('notifications.loadFailed')}</span>
                <button type="button" className="font-semibold text-teal-700 hover:underline" onClick={refresh} disabled={loading}>
                  {t('common.retry')}
                </button>
              </div>
            )}
            {loading && !items.length ? (
              <p className="flex items-center gap-2 px-3 py-6 text-sm text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin" /> {t('common.loading')}
              </p>
            ) : items.length === 0 ? (
              failed ? null : <p className="px-3 py-6 text-center text-sm text-slate-500">{t('notifications.empty')}</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {items.map((n) => {
                  const slaHot =
                    n.kind === 'sla_warning' ||
                    n.kind === 'sla_overdue' ||
                    n.kind === 'review_reminder' ||
                    n.kind.startsWith('critical_')
                  const unreadCls = n.read_at
                    ? ''
                    : slaHot
                      ? 'bg-rose-50'
                      : 'bg-teal-50/40'
                  return (
                  <li key={n.notification_id} className={`flex items-stretch ${unreadCls}`}>
                    <button
                      type="button"
                      onClick={() => void onClickItem(n)}
                      className="min-w-0 flex-1 break-words px-3 py-2.5 text-left hover:bg-slate-50"
                    >
                      <p className={`text-sm font-medium ${slaHot ? 'text-rose-800' : 'text-navy-900'}`}>{n.title}</p>
                      <p className="mt-0.5 line-clamp-2 text-xs text-slate-600">{n.body}</p>
                      <p className="mt-1 text-[11px] text-slate-400">{fmtDate(n.created_at)}</p>
                    </button>
                    <button
                      type="button"
                      aria-label={t('notifications.deleteAria')}
                      title={t('common.delete')}
                      disabled={busyId !== null}
                      onClick={(e) => void onDelete(n, e)}
                      className="shrink-0 px-2.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                    >
                      {busyId === n.notification_id ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Trash2 className="h-4 w-4" />
                      )}
                    </button>
                  </li>
                  )
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
