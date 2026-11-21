import { useEffect, useState } from 'react'

/** Reload affordance on the post-onboarding loading strip after a 5s wait. */
export function useBootSlow(pending: boolean): { bootSlow: boolean } {
  const [bootSlow, setBootSlow] = useState(false)
  useEffect(() => {
    if (!pending) {
      setBootSlow(false)
      return
    }
    const timer = window.setTimeout(() => setBootSlow(true), 5000)
    return () => window.clearTimeout(timer)
  }, [pending])
  return { bootSlow }
}
