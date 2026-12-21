/**
 * A second look for the app, shown only to one demo person ("Dr. Tasarım"), so the owner can try
 * it beside the current design. Demo only: the name is not an account on the server. It signs in
 * as the demo vet and sees the same synthetic cases.
 *
 * To remove the trial: delete this folder and every use of it. The `vm-*` class names it relies on
 * have no style of their own.
 */
export type Design = 'new'

export const DESIGN_PREVIEW = {
  email: 'tasarim@demo.local',
  signsInAs: 'vet@demo.local',
  name: 'Dr. Tasarım',
} as const

/** The account to ask the server for, and the design to show. Outside demo mode nothing is special. */
export function resolveDesignSignIn(email: string, demoMode: boolean): { email: string; design?: Design } {
  if (!demoMode || email.trim().toLowerCase() !== DESIGN_PREVIEW.email) return { email }
  return { email: DESIGN_PREVIEW.signsInAs, design: 'new' }
}

/**
 * True while the screen shows the trial person's own name. The settings behind it are the demo
 * vet's, so that name is never read from them and never saved to them.
 */
export function usesTrialName(design: Design | undefined, role: string | null | undefined): boolean {
  return Boolean(design) && role === 'vet'
}

/** The trial person keeps the own name in the vet role; other roles keep the demo name. */
export function designPersonName(design: Design | undefined, role: string, name: string): string {
  return usesTrialName(design, role) ? DESIGN_PREVIEW.name : name
}
