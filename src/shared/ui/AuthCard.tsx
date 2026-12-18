import type { ReactNode } from 'react'
import { AuthPageShell, authLightButtonClass, authLightCardClass } from './AuthPageShell'

/** Card for the small public pages (forgot / reset password, email check, report link) on the light sign-in look. */
export function AuthCard({
  icon,
  title,
  subtitle,
  children,
}: {
  icon: ReactNode
  title: string
  subtitle?: string
  children: ReactNode
}) {
  return (
    <AuthPageShell>
      <section className={`vm-page-enter ${authLightCardClass}`}>
        <div className="flex items-center gap-3 text-sky-600">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-sky-50 ring-1 ring-inset ring-sky-100">
            {icon}
          </span>
          <h1 className="font-display text-xl font-bold tracking-tight text-navy-900">{title}</h1>
        </div>
        {subtitle && <p className="mt-2 text-sm leading-relaxed text-navy-600">{subtitle}</p>}
        <div className="mt-6">{children}</div>
      </section>
    </AuthPageShell>
  )
}

/** Main button on these pages, the same sky blue as the sign-in button. */
export const authButtonClass = authLightButtonClass

export const authInputClass = 'input w-full border-sky-100 bg-sky-50/50 focus:border-sky-500 focus:ring-sky-500/20'

export function AuthError({ message }: { message: string | null }) {
  if (!message) return null
  return (
    <p role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
      {message}
    </p>
  )
}
