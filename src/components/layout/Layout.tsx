import { useCallback, useEffect, useMemo, useState } from 'react'
import { Outlet, useLocation, useNavigationType } from 'react-router-dom'
import Sidebar from './Sidebar'
import DriverDayPopup from './DriverDayPopup'
import { MobileNavContext } from './mobileNav'
import './mobile.css'

/**
 * Every page opens at the top: any navigation (sidebar, links, buttons, or
 * pressing the current page's sidebar item again) scrolls the window up.
 * Back/forward (POP) is left alone so the browser can return you to where
 * you were in the list. 2026-11-11.
 */
function useScrollToTopOnNavigate() {
  const location = useLocation()
  const navType = useNavigationType()
  useEffect(() => {
    if (navType !== 'POP') window.scrollTo({ top: 0, left: 0 })
  }, [location.key, navType])
}

export default function Layout() {
  useScrollToTopOnNavigate()
  const location = useLocation()
  const [navOpen, setNavOpen] = useState(false)
  const toggle = useCallback(() => setNavOpen(o => !o), [])
  const nav = useMemo(() => ({ open: navOpen, toggle }), [navOpen, toggle])

  // Phone menu closes when you go to another page (or tap the same item again).
  useEffect(() => { setNavOpen(false) }, [location.key])

  // While it is open: Escape closes it, and the page behind doesn't scroll.
  useEffect(() => {
    if (!navOpen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setNavOpen(false) }
    document.addEventListener('keydown', onKey)
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
    }
  }, [navOpen])

  return (
    <MobileNavContext.Provider value={nav}>
      <div className="app-shell" style={{ display: 'flex', flex: 1 }}>
        <Sidebar open={navOpen} />
        {navOpen && <div className="mobile-nav-backdrop" onClick={() => setNavOpen(false)} />}
        <div className="main">
          <Outlet />
        </div>
      </div>
      <DriverDayPopup />
    </MobileNavContext.Provider>
  )
}
