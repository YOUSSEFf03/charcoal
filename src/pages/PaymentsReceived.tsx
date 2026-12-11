import { useState, type CSSProperties } from 'react'
import { useNavigate } from 'react-router-dom'
import Topbar from '../components/layout/Topbar'
import { useAllPaymentsInRange } from '../hooks/usePayments'
import { formatUsd } from '../lib/money'
import { lastDaysRange, toDateOnlyString } from '../lib/date'
import { METHOD_LABEL } from '../lib/workerLabels'
import { exportExcel, type ExcelColumn } from '../lib/excelExport'
import type { Payment, PaymentMethod } from '../lib/types'

// Payments received (Dashboard -> "Payments received", 2026-12-11). Replaces the
// mixed all-clients statement: one plain table of every client payment, grouped
// by day, with the totals per method on top.

export type Period = 'day' | 'week' | 'month' | 'custom'

/** Today / last 7 days / last 30 days, today included. */
export function periodRange(p: Exclude<Period, 'custom'>): { dateFrom: string; dateTo: string } {
  if (p === 'day') {
    const t = toDateOnlyString(new Date())
    return { dateFrom: t, dateTo: t }
  }
  return lastDaysRange(p === 'week' ? 7 : 30)
}

const PERIODS: { id: Period; label: string }[] = [
  { id: 'day', label: 'Today' },
  { id: 'week', label: 'Last 7 days' },
  { id: 'month', label: 'Last 30 days' },
  { id: 'custom', label: 'Custom' },
]

const METHOD_BADGE: Record<PaymentMethod, string> = {
  cash: 'badge-green', whish: 'badge-blue', omt: 'badge-amber', bank_transfer: 'badge-gray', cheque: 'badge-gray',
}

const mono = "'IBM Plex Mono',monospace"
const amt = (p: Payment) => parseFloat(p.amount)
const money = (v: number, currency: string = 'USD') =>
  currency === 'USD' ? formatUsd(v) : `${Math.round(v).toLocaleString('en-US')} LBP`

/** "Thu 11 Dec 2026" from a YYYY-MM-DD / ISO date (calendar day, no timezone shift). */
function dayTitle(iso: string) {
  return new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

/** $1.10, $0.134 — at least 2 decimals, up to 3 (some kg prices have 3). */
function unitPrice(v: string | undefined) {
  const n = parseFloat(v ?? '')
  if (!Number.isFinite(n)) return ''
  const d = Math.abs(n * 100 - Math.round(n * 100)) < 1e-6 ? 2 : 3
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
}

/**
 * What the payment paid for: the charcoal type, quantity and price of the
 * invoices it was applied to, e.g. "ayin white bag 1 Grade A · 500 kg × $1.10/kg".
 * Same product at the same price across invoices is added up into one line.
 * Empty list = the payment is not linked to any order (on the client's account).
 */
export function paidFor(p: Payment): string[] {
  const rows = new Map<string, { name: string; unit: 'kg' | 'bag'; qty: number; price: string }>()
  for (const a of p.allocations ?? []) {
    const charcoal = a.invoice?.order?.charcoalType
    for (const l of a.invoice?.lines ?? []) {
      const isBag = l.saleUnit === 'BAG'
      const name = isBag
        ? [l.bagTypeName ?? 'bags', charcoal && !(l.bagTypeName ?? '').toLowerCase().includes(charcoal.toLowerCase()) ? `(${charcoal})` : ''].filter(Boolean).join(' ')
        : (l.description ?? l.charcoalType ?? charcoal ?? 'charcoal')
      const price = unitPrice(isBag ? l.pricePerBag : l.pricePerKg)
      const qty = isBag ? Number(l.qty ?? 0) : parseFloat(l.kgQuantity ?? '0')
      const key = `${name}|${isBag}|${price}`
      const row = rows.get(key) ?? { name, unit: isBag ? 'bag' : 'kg', qty: 0, price }
      row.qty += Number.isFinite(qty) ? qty : 0
      rows.set(key, row)
    }
  }
  return [...rows.values()].map(r => {
    const q = r.unit === 'kg'
      ? `${r.qty.toLocaleString('en-US', { maximumFractionDigits: 1 })} kg`
      : `${r.qty} bag${r.qty === 1 ? '' : 's'}`
    return `${r.name} · ${q}${r.price ? ` × ${r.price}/${r.unit}` : ''}`
  })
}

export default function PaymentsReceived() {
  const navigate = useNavigate()
  const [period, setPeriod] = useState<Period>('week')
  const [customFrom, setCustomFrom] = useState(() => lastDaysRange(7).dateFrom)
  const [customTo, setCustomTo] = useState(() => toDateOnlyString(new Date()))
  const [method, setMethod] = useState<PaymentMethod | 'all'>('all')
  const [search, setSearch] = useState('')

  const range = period === 'custom' ? { dateFrom: customFrom, dateTo: customTo } : periodRange(period)
  const { data, isLoading, isError, refetch } = useAllPaymentsInRange(range)

  const all = [...(data ?? [])].sort((a, b) =>
    b.date.slice(0, 10).localeCompare(a.date.slice(0, 10)) || b.createdAt.localeCompare(a.createdAt))
  const q = search.trim().toLowerCase()
  const shown = all
    .filter(p => method === 'all' || p.method === method)
    .filter(p => !q
      || (p.client?.name ?? '').toLowerCase().includes(q)
      || (p.displayId ?? '').toLowerCase().includes(q)
      || paidFor(p).join(' ').toLowerCase().includes(q))

  // Totals are USD (all live payments are USD); an LBP payment, if any, is listed but kept out of the $ totals.
  const usdOnly = (list: Payment[]) => list.filter(p => p.currency === 'USD')
  const total = usdOnly(all).reduce((s, p) => s + amt(p), 0)
  const shownTotal = usdOnly(shown).reduce((s, p) => s + amt(p), 0)
  const methods = (Object.keys(METHOD_LABEL) as PaymentMethod[])
    .map(m => ({ m, list: all.filter(p => p.method === m) }))
    .filter(x => x.list.length > 0)

  // Group the shown rows by day (already newest first).
  const days: { day: string; list: Payment[] }[] = []
  for (const p of shown) {
    const d = p.date.slice(0, 10)
    if (days.length === 0 || days[days.length - 1].day !== d) days.push({ day: d, list: [] })
    days[days.length - 1].list.push(p)
  }

  async function exportXlsx() {
    const columns: ExcelColumn<Payment>[] = [
      { key: 'date', header: 'Date', type: 'date', value: p => new Date(`${p.date.slice(0, 10)}T00:00:00`) },
      { key: 'client', header: 'Client', value: p => p.client?.name ?? null },
      { key: 'amount', header: 'Amount', type: 'currency', value: p => amt(p), total: 'sum' },
      { key: 'method', header: 'Method', value: p => METHOD_LABEL[p.method] },
      { key: 'paidFor', header: 'Charcoal & price', value: p => paidFor(p).join('; ') || 'On account' },
      { key: 'ref', header: 'Receipt', value: p => p.displayId ?? null },
      { key: 'notes', header: 'Notes', value: p => p.notes ?? null },
    ]
    await exportExcel({
      filename: `payments-${range.dateFrom}-${range.dateTo}`, sheetName: 'Payments',
      title: 'Payments received', subtitle: `${dayTitle(range.dateFrom)} – ${dayTitle(range.dateTo)}`,
      columns, rows: shown,
    })
  }

  const cell: CSSProperties = { padding: '10px 14px', fontSize: 14, verticalAlign: 'middle' }

  return (
    <>
      <Topbar title="Payments received">
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }} className="no-print">
          <button className="btn" disabled={shown.length === 0} onClick={exportXlsx}>
            <i className="ti ti-file-spreadsheet" style={{ fontSize: 15 }} /> Excel
          </button>
          <button className="btn" disabled={!data} onClick={() => window.print()}>
            <i className="ti ti-printer" style={{ fontSize: 15 }} /> Print
          </button>
        </div>
      </Topbar>
      <div className="content">

        <div className="headline" style={{ gridTemplateColumns: `1fr ${methods.map(() => 'auto').join(' ')} auto` }}>
          <div className="headline-main">
            <div className="headline-lbl">total received</div>
            <div className="headline-val" style={{ color: 'var(--accent)' }}>{data ? formatUsd(total) : '—'}</div>
            <div className="headline-sub">{dayTitle(range.dateFrom)}{range.dateFrom !== range.dateTo && ` – ${dayTitle(range.dateTo)}`}</div>
          </div>
          {methods.map(({ m, list }) => (
            <div className="headline-stat" key={m}>
              <div className="v">{formatUsd(usdOnly(list).reduce((s, p) => s + amt(p), 0))}</div>
              <div className="k">{METHOD_LABEL[m].toLowerCase()} · {list.length}</div>
            </div>
          ))}
          <div className="headline-stat">
            <div className="v">{data ? all.length : '—'}</div>
            <div className="k">payments</div>
          </div>
        </div>

        <div className="controls no-print" style={{ flexWrap: 'wrap' }}>
          <div className="seg">
            {PERIODS.map(p => (
              <div key={p.id} className={`seg-opt ${period === p.id ? 'sel' : ''}`} role="button" onClick={() => setPeriod(p.id)}>{p.label}</div>
            ))}
          </div>
          {period === 'custom' && (
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12.5, color: 'var(--text2)' }}>
              <input type="date" className="input" value={customFrom} max={customTo} onChange={e => setCustomFrom(e.target.value)} />
              to
              <input type="date" className="input" value={customTo} min={customFrom} max={toDateOnlyString(new Date())} onChange={e => setCustomTo(e.target.value)} />
            </div>
          )}
          {methods.length > 1 && (
            <div className="seg">
              <div className={`seg-opt ${method === 'all' ? 'sel' : ''}`} role="button" onClick={() => setMethod('all')}>All</div>
              {methods.map(({ m }) => (
                <div key={m} className={`seg-opt ${method === m ? 'sel' : ''}`} role="button" onClick={() => setMethod(m)}>{METHOD_LABEL[m]}</div>
              ))}
            </div>
          )}
          <div className="search-wrap">
            <i className="ti ti-search" />
            <input type="text" placeholder="Search client, charcoal type, receipt…" value={search} onChange={e => setSearch(e.target.value)} />
          </div>
        </div>

        <div className="card">
          {isLoading && <div className="empty" style={{ padding: 24 }}>Loading…</div>}
          {isError && (
            <div style={{ padding: '36px 18px', textAlign: 'center', fontSize: 13, color: 'var(--text3)' }}>
              Failed to load the payments.
              <div><button className="btn" style={{ marginTop: 10, fontSize: 12 }} onClick={() => refetch()}>Retry</button></div>
            </div>
          )}
          {data && (
            <div className="table-scroll">
              {/* min-width 0: a payment that paid many invoices wraps its list instead of making the page wider than the screen */}
              <table className="data-table" style={{ minWidth: 0 }}>
                <thead>
                  <tr>
                    <th>Client</th>
                    <th style={{ textAlign: 'right' }}>Amount</th>
                    <th>Method</th>
                    <th>Charcoal &amp; price</th>
                    <th>Receipt</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.length === 0 && (
                    <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--text3)', padding: 28 }}>No payments in this period.</td></tr>
                  )}
                  {days.map(({ day, list }) => (
                    <DayGroup key={day} day={day} list={list} cell={cell} onOpen={p => navigate(`/clients/${p.clientId}`)} />
                  ))}
                </tbody>
                {shown.length > 0 && (
                  <tfoot>
                    <tr style={{ fontWeight: 700 }}>
                      <td style={cell}>Total · {shown.length} payment{shown.length === 1 ? '' : 's'}{shown.length !== all.length ? ' (filtered)' : ''}</td>
                      <td style={{ ...cell, textAlign: 'right', fontFamily: mono, color: 'var(--accent)' }}>{formatUsd(shownTotal)}</td>
                      <td colSpan={3} />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          )}
          {data && shown.length > 0 && (
            <div className="no-print" style={{ padding: '10px 16px', fontSize: 11.5, color: 'var(--text3)' }}>
              Click a payment to open the client. "On account" = not linked to an invoice (it lowers the client's balance).
            </div>
          )}
        </div>
      </div>
    </>
  )
}

function DayGroup({ day, list, cell, onOpen }: {
  day: string; list: Payment[]; cell: CSSProperties; onOpen: (p: Payment) => void
}) {
  const dayTotal = list.filter(p => p.currency === 'USD').reduce((s, p) => s + amt(p), 0)
  return (
    <>
      <tr style={{ background: 'var(--surface2)' }}>
        <td style={{ ...cell, fontWeight: 700, fontSize: 13 }}>
          {dayTitle(day)}
          <span style={{ fontWeight: 400, color: 'var(--text3)', marginLeft: 8, fontSize: 12 }}>
            {list.length} payment{list.length === 1 ? '' : 's'}
          </span>
        </td>
        <td style={{ ...cell, textAlign: 'right', fontFamily: mono, fontWeight: 700, fontSize: 13 }}>{formatUsd(dayTotal)}</td>
        <td colSpan={3} />
      </tr>
      {list.map(p => {
        const items = paidFor(p)
        return (
          <tr key={p.id} onClick={() => onOpen(p)} style={{ cursor: 'pointer' }} title={p.notes ?? undefined}>
            <td style={{ ...cell, fontWeight: 600 }}>{p.client?.name ?? '—'}</td>
            <td style={{ ...cell, textAlign: 'right', fontFamily: mono, fontWeight: 700, fontSize: 15, color: 'var(--accent)', whiteSpace: 'nowrap' }}>
              {money(amt(p), p.currency)}
            </td>
            <td style={cell}><span className={`badge ${METHOD_BADGE[p.method]}`}>{METHOD_LABEL[p.method]}</span></td>
            <td style={{ ...cell, fontSize: 13, maxWidth: 460, whiteSpace: 'normal', lineHeight: 1.55 }}>
              {items.length === 0
                ? <span style={{ color: 'var(--text3)', fontStyle: 'italic' }}>On account (not for a specific order)</span>
                : items.map(t => {
                  const [name, rest] = t.split(' · ')
                  return (
                    <div key={t}>
                      <b style={{ fontWeight: 600 }}>{name}</b>
                      {rest && <span style={{ color: 'var(--text2)', fontFamily: mono, fontSize: 12.5 }}> · {rest}</span>}
                    </div>
                  )
                })}
            </td>
            <td style={{ ...cell, fontFamily: mono, fontSize: 12.5, color: 'var(--text2)' }}>{p.displayId ?? ''}</td>
          </tr>
        )
      })}
    </>
  )
}
