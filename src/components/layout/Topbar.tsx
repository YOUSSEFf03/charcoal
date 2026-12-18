import { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import UserMenu from '../auth/UserMenu'
import { useMobileNav } from './mobileNav'

interface TopbarProps {
  title: string
  // `to` is a route path for real navigation, or a callback for in-page
  // "back" actions (e.g. a sub-view toggle) that don't change the URL —
  // this lets every back-navigation control in the app share one visual
  // treatment (see the frontend-wide navigation consolidation) even where
  // there's no route to navigate to.
  back?: { label: string; to: string | (() => void) }
  children?: ReactNode
}

/** Pages visited before this one in this tab (React Router keeps the position in history.state). */
function hasPreviousPage() {
  return ((window.history.state as { idx?: number } | null)?.idx ?? 0) > 0
}

export default function Topbar({ title, back, children }: TopbarProps) {
  const navigate = useNavigate()
  const mobileNav = useMobileNav()

  // The Back button, same place on every page: the page you were on before.
  // Inside a sub-view (e.g. a client's statement) it closes that view first.
  // Nothing before this page (opened in a new tab): the parent list.
  function goBack() {
    if (typeof back?.to === 'function') back.to()
    else if (hasPreviousPage()) navigate(-1)
    else navigate(back?.to ?? '/dashboard')
  }

  return (
    <header className="topbar">
      <div className="topbar-left">
        {mobileNav && (
          <button
            className="mobile-nav-btn"
            aria-label={mobileNav.open ? 'Close menu' : 'Open menu'}
            aria-expanded={mobileNav.open}
            onClick={mobileNav.toggle}
          >
            <i className="ti ti-menu-2" />
          </button>
        )}
        <button className="btn topbar-back" aria-label="Go back" title="Go back to the last page" onClick={goBack}>
          <i className="ti ti-arrow-left" style={{ fontSize: 15 }} /> Back
        </button>
        {back && (
          <>
            <button className="back-link" onClick={() => typeof back.to === 'function' ? back.to() : navigate(back.to)}>
              <i className="ti ti-chevron-left" /> {back.label}
            </button>
            <span style={{ color: 'var(--text3)', margin: '0 6px' }}>·</span>
          </>
        )}
        <span className="page-title">{title}</span>
      </div>
      <div className="topbar-right">
        {children}
        <UserMenu />
      </div>
    </header>
  )
}
