import { useEffect, useState } from 'react'
import Modal from '../ui/Modal'
import { useMe } from '../../hooks/useMe'
import { useAnswerDriverDay, usePendingDriverDays } from '../../hooks/useDriverDays'
import { useToast } from '../../context/ToastContext'
import { toDateOnlyString } from '../../lib/date'

const LATER_KEY = 'driverDays.later'

function dayLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number)
  const now = new Date()
  const text = new Date(y, m - 1, d).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' })
  if (date === toDateOnlyString(now)) return `today, ${text}`
  if (date === toDateOnlyString(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return `yesterday, ${text}`
  return `on ${text}`
}

/**
 * First opening of the day: asks, one driver at a time, who worked. Yes adds
 * the amount to expenses. Closing it hides it on this device until tomorrow;
 * the unanswered day is then asked again.
 */
export default function DriverDayPopup() {
  const me = useMe()
  const { data: pending = [] } = usePendingDriverDays(me.data?.role === 'owner')
  const answer = useAnswerDriverDay()
  const { showToast } = useToast()
  const [later, setLater] = useState(() => localStorage.getItem(LATER_KEY))
  const [amount, setAmount] = useState('')

  const current = pending[0]
  const key = current && `${current.workerId}|${current.date}`
  useEffect(() => { setAmount(current?.amount ?? '') }, [key]) // eslint-disable-line react-hooks/exhaustive-deps

  const today = toDateOnlyString(new Date())
  if (!current || later === today) return null

  const validAmount = /^\d{1,6}(\.\d{1,2})?$/.test(amount) && Number(amount) > 0

  function askLater() {
    localStorage.setItem(LATER_KEY, today)
    setLater(today)
  }

  function send(worked: boolean) {
    const { workerId, workerName, date } = current
    answer.mutate(
      { workerId, date, worked, ...(worked ? { amount } : {}) },
      {
        onSuccess: () => { if (worked) showToast(`$${Number(amount).toFixed(2)} added to expenses for ${workerName}`) },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        onError: (err: any) => showToast(err?.error ?? 'Could not save the answer'),
      },
    )
  }

  return (
    <Modal
      open
      onClose={askLater}
      title={`Did ${current.workerName} work?`}
      subtitle={pending.length > 1 ? `${pending.length} questions left` : undefined}
      width={400}
      footer={
        <>
          <button className="btn" disabled={answer.isPending} onClick={askLater}>Ask tomorrow</button>
          <button className="btn" disabled={answer.isPending} onClick={() => send(false)}>No</button>
          <button className="btn primary" disabled={answer.isPending || !validAmount} onClick={() => send(true)}>
            {answer.isPending ? 'Saving…' : 'Yes, worked'}
          </button>
        </>
      }
    >
      <p style={{ margin: '0 0 14px', fontSize: 15 }}>
        Did <strong>{current.workerName}</strong> work {dayLabel(current.date)}?
      </p>
      <label className="form-label" htmlFor="driver-day-amount">Amount to add to expenses ($)</label>
      <input
        id="driver-day-amount"
        className="form-input"
        type="number"
        inputMode="decimal"
        min="0"
        step="0.01"
        value={amount}
        onChange={e => setAmount(e.target.value)}
      />
    </Modal>
  )
}
