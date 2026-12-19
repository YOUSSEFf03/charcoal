// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import DriverDayPopup from './DriverDayPopup'
import { toDateOnlyString } from '../../lib/date'

const state = vi.hoisted(() => ({ role: 'owner', pending: [] as unknown[], enabled: false, mutate: vi.fn() }))
vi.mock('../../hooks/useMe', () => ({ useMe: () => ({ data: { role: state.role } }) }))
vi.mock('../../context/ToastContext', () => ({ useToast: () => ({ showToast: vi.fn() }) }))
vi.mock('../../hooks/useDriverDays', () => ({
  usePendingDriverDays: (enabled: boolean) => { state.enabled = enabled; return { data: enabled ? state.pending : undefined } },
  useAnswerDriverDay: () => ({ mutate: state.mutate, isPending: false }),
}))

const today = toDateOnlyString(new Date())
const ask = (o = {}) => ({ workerId: 'w1', workerName: 'Ibrahim', date: today, amount: '25.00', ...o })

afterEach(cleanup)
beforeEach(() => {
  localStorage.clear()
  state.role = 'owner'
  state.pending = [ask()]
  state.mutate.mockReset()
})

describe('DriverDayPopup', () => {
  it('Yes sends the pre-filled amount', async () => {
    render(<DriverDayPopup />)
    expect(screen.getByText(/work today,/)).toBeTruthy()
    await userEvent.click(screen.getByText('Yes, worked'))
    expect(state.mutate.mock.calls[0][0]).toEqual({ workerId: 'w1', date: today, worked: true, amount: '25.00' })
  })

  it('the amount can be changed, and Yes is off without one', async () => {
    render(<DriverDayPopup />)
    const box = screen.getByLabelText(/Amount/)
    await userEvent.clear(box)
    expect((screen.getByText('Yes, worked') as HTMLButtonElement).disabled).toBe(true)
    await userEvent.type(box, '40')
    await userEvent.click(screen.getByText('Yes, worked'))
    expect(state.mutate.mock.calls[0][0].amount).toBe('40')
  })

  it('No sends no amount', async () => {
    render(<DriverDayPopup />)
    await userEvent.click(screen.getByText('No'))
    expect(state.mutate.mock.calls[0][0]).toEqual({ workerId: 'w1', date: today, worked: false })
  })

  it('goes on to the next driver with their own amount', () => {
    const { rerender } = render(<DriverDayPopup />)
    state.pending = [ask({ workerId: 'w2', workerName: 'Samir', amount: '30.00' })]
    rerender(<DriverDayPopup />)
    expect(screen.getByText('Did Samir work?')).toBeTruthy()
    expect((screen.getByLabelText(/Amount/) as HTMLInputElement).value).toBe('30.00')
  })

  it('"Ask tomorrow" hides it for today only', async () => {
    const { unmount } = render(<DriverDayPopup />)
    await userEvent.click(screen.getByText('Ask tomorrow'))
    expect(screen.queryByRole('dialog')).toBeNull()
    unmount()
    render(<DriverDayPopup />)
    expect(screen.queryByRole('dialog')).toBeNull()
    cleanup()
    localStorage.setItem('driverDays.later', '2026-01-01')
    render(<DriverDayPopup />)
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('only the owner is asked', () => {
    state.role = 'sales_rep'
    render(<DriverDayPopup />)
    expect(state.enabled).toBe(false)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
