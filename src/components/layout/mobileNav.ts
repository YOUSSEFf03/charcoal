import { createContext, useContext } from 'react'

/**
 * Phone menu (2026-12-16): below 900px the sidebar is hidden and opens as a
 * drawer from the ☰ button in the Topbar. Layout owns the open/closed state;
 * the Topbar only needs a way to open it. null = rendered outside Layout
 * (tests, standalone pages), so the Topbar shows no menu button.
 */
export interface MobileNav {
  open: boolean
  toggle: () => void
}

export const MobileNavContext = createContext<MobileNav | null>(null)

export function useMobileNav() {
  return useContext(MobileNavContext)
}
