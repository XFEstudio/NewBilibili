import { createContext, useContext } from 'react'
import type { Profile } from './types'
import type { Prefs } from './utils'

type Session = {
  profile: Profile
  prefs: Prefs
  save: (values: Partial<Prefs>) => void
  login: () => void
  open: (url: string, external?: boolean) => void
  notify: (text: string) => void
  later: Set<string>
  setLater: (bvid: string, add: boolean) => Promise<boolean>
}
export const SessionContext = createContext<Session | null>(null)

export function useSession() {
  const session = useContext(SessionContext)
  if (!session) throw new Error('Missing session')
  return session
}
