// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BrowserRouter, MemoryRouter, Routes, Route, useNavigate } from 'react-router-dom'

// ---------------------------------------------------------------------------
// Topbar.back is the shared primitive every page's back-navigation control is
// being consolidated onto (frontend-wide navigation audit). It supports two
// modes: `to` as a route string (real navigation, via useNavigate) or `to` as
// a callback (an in-page view toggle that never changes the URL — e.g. a
// detail page's Statement sub-view returning to its own detail hub). Both
// must keep working, and neither must accidentally trigger the other.
// ---------------------------------------------------------------------------

vi.mock('../auth/UserMenu', () => ({ default: () => <div>UserMenu</div> }))

import Topbar from './Topbar'

describe('Topbar', () => {
  it('renders the title and, with no `back` prop, only the Back button', () => {
    render(
      <MemoryRouter>
        <Topbar title="Orders" />
      </MemoryRouter>,
    )
    expect(screen.getByText('Orders')).toBeInTheDocument()
    expect(screen.getAllByRole('button')).toEqual([screen.getByRole('button', { name: 'Go back' })])
  })

  describe('Back button', () => {
    function Page({ name, next }: { name: string; next?: string }) {
      const navigate = useNavigate()
      return <><Topbar title={name} back={name === 'Order' ? { label: 'Orders', to: '/orders' } : undefined} />{next && <button onClick={() => navigate(next)}>next</button>}</>
    }
    function renderApp(url: string) {
      window.history.replaceState(null, '', url)
      render(
        <BrowserRouter>
          <Routes>
            <Route path="/clients/1" element={<Page name="Client" next="/orders/o1" />} />
            <Route path="/orders/o1" element={<Page name="Order" />} />
            <Route path="/orders" element={<Page name="Order list" />} />
            <Route path="/dashboard" element={<Page name="Dashboard" />} />
          </Routes>
        </BrowserRouter>,
      )
      return userEvent.setup()
    }

    it('goes to the page you came from, not the parent list', async () => {
      const user = renderApp('/clients/1')
      await user.click(screen.getByText('next'))
      expect(screen.getByText('Order')).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Go back' }))
      expect(await screen.findByText('Client')).toBeInTheDocument()
    })

    it('opened in a new tab: goes to the parent list, or the dashboard', async () => {
      const user = renderApp('/orders/o1')
      await user.click(screen.getByRole('button', { name: 'Go back' }))
      expect(await screen.findByText('Order list')).toBeInTheDocument()
    })

    it('inside a sub-view it closes that view', async () => {
      const close = vi.fn()
      render(<MemoryRouter><Topbar title="Statement" back={{ label: 'Back to client', to: close }} /></MemoryRouter>)
      await userEvent.setup().click(screen.getByRole('button', { name: 'Go back' }))
      expect(close).toHaveBeenCalledTimes(1)
    })
  })

  it('back.to as a string navigates to that route (does not call it as a function)', async () => {
    const user = userEvent.setup()
    render(
      <MemoryRouter initialEntries={['/orders/o1']}>
        <Routes>
          <Route path="/orders/o1" element={<Topbar title="Order" back={{ label: 'Orders', to: '/orders' }} />} />
          <Route path="/orders" element={<div>Orders list page</div>} />
        </Routes>
      </MemoryRouter>,
    )
    await user.click(screen.getByText('Orders'))
    expect(screen.getByText('Orders list page')).toBeInTheDocument()
  })

  it('back.to as a callback invokes it directly and never touches the URL/route', async () => {
    const user = userEvent.setup()
    const onBack = vi.fn()
    render(
      <MemoryRouter initialEntries={['/suppliers/s1']}>
        <Routes>
          <Route path="/suppliers/s1" element={<Topbar title="Supplier" back={{ label: 'Back to supplier', to: onBack }} />} />
          {/* No /suppliers route registered — if the callback were mistakenly
              treated as a route path, this render would go blank instead of
              staying on the Supplier topbar. */}
        </Routes>
      </MemoryRouter>,
    )
    await user.click(screen.getByText('Back to supplier'))
    expect(onBack).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Supplier')).toBeInTheDocument()
  })

  it('renders children (page actions) alongside a back link', () => {
    render(
      <MemoryRouter>
        <Topbar title="Client" back={{ label: 'All clients', to: '/clients' }}>
          <button>Edit</button>
        </Topbar>
      </MemoryRouter>,
    )
    expect(screen.getByText('All clients')).toBeInTheDocument()
    expect(screen.getByText('Edit')).toBeInTheDocument()
  })
})
