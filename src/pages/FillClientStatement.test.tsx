// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import type { ReactNode } from 'react'

// ---------------------------------------------------------------------------
// Fill Client Statement — dedicated route regression coverage.
//
// Highest-risk items (break/prove):
//   1. Monthly-statement unification (2026-09-07): defaults to the CURRENT
//      calendar month (never "All time"), navigates with ←/→, and "All
//      time"/"Custom" remain available as explicit opt-ins — driving
//      useClientLedger's dateFrom/dateTo params server-side, never a
//      client-side re-filter of an unbounded fetch.
//   2. Print PDF passes exactly what's on screen to the SAME
//      exportStatementPdf() the normal Client Statement uses — no separate
//      accounting calculation, no invented address, no PID/Financial Number.
// ---------------------------------------------------------------------------

vi.mock('../components/layout/Topbar', () => ({
  default: ({ title, back, children }: { title: string; back?: { label: string; to: string }; children?: ReactNode }) => (
    <div><span>{title}</span>{back && <a href={back.to}>{back.label}</a>}{children}</div>
  ),
}))

const mockUseClient = vi.fn()
vi.mock('../hooks/useClients', () => ({
  useClient: (id: string) => mockUseClient(id),
}))

const mockUseClientLedger = vi.fn()
vi.mock('../hooks/useReports', () => ({
  useClientLedger: (clientId: string, params: unknown) => mockUseClientLedger(clientId, params),
}))

const mockExportStatementPdf = vi.fn().mockResolvedValue(undefined)
vi.mock('../lib/statementPdf', () => ({
  exportStatementPdf: (config: unknown) => mockExportStatementPdf(config),
  buildStatementPdfFile: async () => new File(['pdf'], 'Statement.pdf', { type: 'application/pdf' }),
}))

import FillClientStatement from './FillClientStatement'

function renderAt(id: string) {
  return render(
    <MemoryRouter initialEntries={[`/fill-clients/${id}/statement`]}>
      <Routes><Route path="/fill-clients/:id/statement" element={<FillClientStatement />} /></Routes>
    </MemoryRouter>,
  )
}

function baseLedger() {
  return {
    clientId: 'fc-1',
    currency: 'USD',
    openingBalance: '100.00',
    balance: '250.00',
    entries: [
      { date: '2026-08-05', type: 'fill_pickup', reference: 'r1', displayId: null, description: 'Fill pickup', debit: '200.00', credit: '0.00', runningBalance: '300.00' },
      { date: '2026-08-10', type: 'payment', reference: 'r2', displayId: 'RV-01', description: 'Payment', debit: '0.00', credit: '50.00', runningBalance: '250.00' },
    ],
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockUseClient.mockReturnValue({
    data: { id: 'fc-1', name: 'Cedar Fill Co', currency: 'USD', phones: [{ number: '+961-1-234567', isActive: true }] },
    isLoading: false,
  })
  mockUseClientLedger.mockReturnValue({ data: baseLedger(), isLoading: false, isError: false })
})

function toDateOnlyString(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Last 20 days including today — computed here independently of the app's helper. */
function last20() {
  const n = new Date()
  return { dateFrom: toDateOnlyString(new Date(n.getFullYear(), n.getMonth(), n.getDate() - 19)), dateTo: toDateOnlyString(n) }
}

describe('FillClientStatement', () => {
  it('opens on the last 20 days, listed and selected first', () => {
    renderAt('fc-1')
    expect(mockUseClientLedger).toHaveBeenLastCalledWith('fc-1', last20())
    const first = screen.getByText('Last 20 days')
    expect(first.className).toMatch(/sel/)
    expect(first.parentElement!.firstElementChild).toBe(first)
  })

  it('renders the backend-computed opening/closing balance and totals — no client-side recompute', () => {
    renderAt('fc-1')
    expect(screen.getAllByText('$100.00').length).toBeGreaterThan(0) // opening
    expect(screen.getAllByText('$250.00').length).toBeGreaterThan(0) // closing
  })

  it('Previous/Next month move the requested range by one calendar month', async () => {
    const user = userEvent.setup({ delay: null })
    renderAt('fc-1')
    const now = new Date()
    await user.click(screen.getByText('Month'))

    await user.click(screen.getByTitle('Previous month'))
    let lastCall = mockUseClientLedger.mock.calls[mockUseClientLedger.mock.calls.length - 1]
    expect(lastCall![1]).toEqual({
      dateFrom: toDateOnlyString(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
      dateTo:   toDateOnlyString(new Date(now.getFullYear(), now.getMonth(), 0)),
    })

    await user.click(screen.getByTitle('Next month'))
    lastCall = mockUseClientLedger.mock.calls[mockUseClientLedger.mock.calls.length - 1]
    expect(lastCall![1]).toEqual({
      dateFrom: toDateOnlyString(new Date(now.getFullYear(), now.getMonth(), 1)),
      dateTo:   toDateOnlyString(new Date(now.getFullYear(), now.getMonth() + 1, 0)),
    })
  })

  it('"All time" switches to an unbounded request (dateFrom/dateTo undefined)', async () => {
    const user = userEvent.setup({ delay: null })
    renderAt('fc-1')
    await user.click(screen.getByText('All time'))

    const lastCall = mockUseClientLedger.mock.calls[mockUseClientLedger.mock.calls.length - 1]
    expect(lastCall![1]).toEqual({ dateFrom: undefined, dateTo: undefined })
  })

  it('Print PDF opens the language/action dialog first; Download PDF then calls the SAME exportStatementPdf used by the normal Client Statement, with the on-screen figures, no invented address, and the client\'s active phone', async () => {
    const user = userEvent.setup({ delay: null })
    renderAt('fc-1')
    await user.click(screen.getByRole('button', { name: /Print PDF/ }))

    // Nothing is exported until the user picks a language and an action.
    expect(mockExportStatementPdf).not.toHaveBeenCalled()
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByRole('radio', { name: 'English' })).toBeChecked()
    await user.click(within(dialog).getByRole('button', { name: 'Download PDF' }))

    await waitFor(() => expect(mockExportStatementPdf).toHaveBeenCalledTimes(1))
    const config = mockExportStatementPdf.mock.calls[0][0]
    expect(config.lang).toBe('en')
    expect(config.client).toEqual({ name: 'Cedar Fill Co', nameAr: null, address: null, phone: '+961-1-234567', currency: 'USD' })
    expect(config.openingBalance).toBe(100)
    expect(config.closingBalance).toBe(250)
    expect(config.rows).toHaveLength(2)
  })

  it('choosing العربية passes lang "ar" with the same on-screen figures', async () => {
    const user = userEvent.setup({ delay: null })
    renderAt('fc-1')
    await user.click(screen.getByRole('button', { name: /Print PDF/ }))
    const dialog = screen.getByRole('dialog')
    await user.click(within(dialog).getByRole('radio', { name: 'العربية' }))
    await user.click(within(dialog).getByRole('button', { name: 'Download PDF' }))

    await waitFor(() => expect(mockExportStatementPdf).toHaveBeenCalledTimes(1))
    const config = mockExportStatementPdf.mock.calls[0][0]
    expect(config.lang).toBe('ar')
    expect(config.openingBalance).toBe(100)
    expect(config.closingBalance).toBe(250)
  })

  it('empty state when the ledger has no entries', () => {
    mockUseClientLedger.mockReturnValue({ data: { ...baseLedger(), entries: [] }, isLoading: false, isError: false })
    renderAt('fc-1')
    expect(screen.getByText(/No fill pickups or payments/)).toBeInTheDocument()
  })

  it('error state when the ledger request fails', () => {
    mockUseClientLedger.mockReturnValue({ data: undefined, isLoading: false, isError: true })
    renderAt('fc-1')
    expect(screen.getByText(/Failed to load statement/)).toBeInTheDocument()
  })
})
