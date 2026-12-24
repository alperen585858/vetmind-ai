import { useEffect, useState } from 'react'
import { backendAuthStatus } from '../../../shared/api'

/** True once the server says that it cannot send email. Unknown counts as "can send". */
export function useNoEmail(): boolean {
  const [noEmail, setNoEmail] = useState(false)
  useEffect(() => {
    let live = true
    void backendAuthStatus()
      .then((s) => live && setNoEmail(s.email_delivery === false))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [])
  return noEmail
}
