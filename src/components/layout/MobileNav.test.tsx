// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useNavigate } from 'react-router-dom'

// Phone menu (2026-12-16): the ☰ button in the Topbar opens the sidebar
// drawer; changing page, tapping the dark background or Escape closes it.

vi.mock('./DriverDayPopup', () => ({ default: () => null }))
vi.mock('./Sidebar', () => ({
  default: ({ open }: { open?: boolean }) => <aside data-testid="sidebar" data-open={String(!!open)} />,
}))
vi.mock('../auth/UserMenu', () => ({ default: () => null }))

import Layout from './Layout'
import Topbar from './Topbar'

let nav: ReturnType<typeof useNavigate>
function Page() { nav = useNavigate(); return <Topbar title="Orders" /> }

function setup() {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  render(
    <MemoryRouter initialEntries={['/orders']}>
      <Routes><Route element={<Layout />}><Route path="*" element={<Page />} /></Route></Routes>
    </MemoryRouter>,
  )
}
const isOpen = () => screen.getByTestId('sidebar').dataset.open === 'true'

describe('phone menu', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks() })

  it('opens from the menu button and closes on page change', () => {
    setup()
    expect(isOpen()).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    expect(isOpen()).toBe(true)
    expect(document.body.style.overflow).toBe('hidden')
    act(() => nav('/payment'))
    expect(isOpen()).toBe(false)
    expect(document.body.style.overflow).toBe('')
  })

  it('closes on Escape and on the background', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(isOpen()).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(document.querySelector('.mobile-nav-backdrop')!)
    expect(isOpen()).toBe(false)
  })

  it('Topbar outside the Layout has no menu button', () => {
    render(<MemoryRouter><Topbar title="X" /></MemoryRouter>)
    expect(screen.queryByRole('button', { name: /menu/i })).not.toBeInTheDocument()
  })
})
