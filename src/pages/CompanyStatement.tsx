import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Topbar from '../components/layout/Topbar'
import { useCompanyLedger, type CompanyLedgerEntry } from '../hooks/useReports'
import { formatUsd } from '../lib/money'
import { lastDaysRange, toDateOnlyString } from '../lib/date'
import { statementRowColor } from '../lib/statementColors'
import { exportExcel, type ExcelColumn } from '../lib/excelExport'

// Company Statement of Account (Dashboard -> "Statement of account", 2026-12-11):
// every client's orders/invoices and payments, plus walk-in cash sales, in one list.
// Balance column = what all clients together owe at that line.

export type Period = 'day' | 'week' | 'month' | 'custom'
type Kind = 'all' | 'sales' | 'payments' | 'walk_in'

/** Today / last 7 days / last 30 days, today included. */
export function periodRange(p: Exclude<Period, 'custom'>): { dateFrom: string; dateTo: string } {
  if (p === 'day') {
    const t = toDateOnlyString(new Date())
    return { dateFrom: t, dateTo: t }
  }
  return lastDaysRange(p === 'week' ? 7 : 30)
}

const PERIODS: { id: Period; label: string }[] = [
  { id: 'day', label: '1 day' },
  { id: 'week', label: '1 week' },
  { id: 'month', label: '1 month' },
  { id: 'custom', label: 'Custom' },
]

const TYPE_LABEL: Record<CompanyLedgerEntry['type'], string> = {
  invoice: 'Order',
  opening_balance: 'Opening',
  fill_pickup: 'Fill pickup',
  payment: 'Payment',
  walk_in: 'Walk-in',
}

const mono = "'IBM Plex Mono',monospace"
const num = (v: string) => parseFloat(v)
const usd = (v: number | string) => formatUsd(typeof v === 'string' ? num(v) : v, { decimals: 2 })

function dayLabel(iso: string) {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: '2-digit', timeZone: 'UTC' })
}

function rowColor(e: CompanyLedgerEntry) {
  if (e.type === 'walk_in') return statementRowColor({ kind: 'invoice', title: e.product, product: e.product })
  return statementRowColor({ kind: e.type, product: e.product, title: e.description })
}

export default function CompanyStatement() {
  const navigate = useNavigate()
  const [period, setPeriod] = useState<Period>('day')
  const [customFrom, setCustomFrom] = useState(() => lastDaysRange(7).dateFrom)
  const [customTo, setCustomTo] = useState(() => toDateOnlyString(new Date()))
  const [kind, setKind] = useState<Kind>('all')
  const [search, setSearch] = useState('')

  const range = period === 'custom' ? { dateFrom: customFrom, dateTo: customTo } : periodRange(period)
  const { data, isLoading, isError, refetch } = useCompanyLedger(range)

  const entries = data?.entries ?? []
  const q = search.trim().toLowerCase()
  const shown = entries
    .filter(e =>
      kind === 'all' ? true
      : kind === 'payments' ? e.type === 'payment'
      : kind === 'walk_in' ? e.type === 'walk_in'
      : e.type === 'invoice' || e.type === 'fill_pickup' || e.type === 'opening_balance')
    .filter(e => !q
      || (e.clientName ?? 'walk-in').toLowerCase().includes(q)
      || (e.displayId ?? '').toLowerCase().includes(q)
      || e.description.toLowerCase().includes(q))

  const count = (k: Kind) => entries.filter(e =>
    k === 'payments' ? e.type === 'payment' : k === 'walk_in' ? e.type === 'walk_in' : e.type !== 'payment' && e.type !== 'walk_in').length
  const filtered = kind !== 'all' || q !== ''
  const shownDebit = shown.reduce((s, e) => s + num(e.debit), 0)
  const shownCredit = shown.reduce((s, e) => s + num(e.credit), 0)

  function open(e: CompanyLedgerEntry) {
    if (e.type === 'invoice') navigate(e.orderId ? `/orders/${e.orderId}` : `/invoices/${e.reference}`)
    else if (e.clientId) navigate(`/clients/${e.clientId}`)
  }

  async function exportXlsx() {
    type Row = { date: string; client: string; ref: string; type: string; desc: string; debit: number | null; credit: number | null; balance: number | null; fill: string | null }
    const rows: Row[] = [
      ...(filtered ? [] : [{ date: range.dateFrom, client: '', ref: '', type: '', desc: 'Opening balance (all clients)', debit: null, credit: null, balance: num(data!.openingBalance), fill: null }]),
      ...shown.map(e => ({
        date: e.date, client: e.clientName ?? 'Walk-in', ref: e.displayId ?? '', type: TYPE_LABEL[e.type], desc: e.description,
        debit: num(e.debit) || null, credit: num(e.credit) || null, balance: filtered ? null : num(e.runningBalance), fill: rowColor(e)?.tint ?? null,
      })),
    ]
    const columns: ExcelColumn<Row>[] = [
      { key: 'date', header: 'Date', type: 'date', value: r => new Date(`${r.date}T00:00:00`) },
      { key: 'client', header: 'Client', value: r => r.client || null },
      { key: 'ref', header: 'Ref', value: r => r.ref || null },
      { key: 'type', header: 'Type', value: r => r.type || null },
      { key: 'desc', header: 'Description', value: r => r.desc },
      { key: 'debit', header: 'Debit', type: 'currency', value: r => r.debit, total: 'sum' },
      { key: 'credit', header: 'Credit', type: 'currency', value: r => r.credit, total: 'sum' },
      ...(filtered ? [] : [{ key: 'balance', header: 'Balance', type: 'currency' as const, value: (r: Row) => r.balance, total: 'last' as const }]),
    ]
    await exportExcel({
      filename: `statement-${range.dateFrom}-${range.dateTo}`, sheetName: 'Statement',
      title: 'Statement of Account — all clients', subtitle: `${dayLabel(range.dateFrom)} – ${dayLabel(range.dateTo)}`,
      columns, rows, emphasizeRowIndexes: filtered ? [] : [0], rowFill: r => r.fill,
    })
  }

  return (
    <>
      <Topbar title="Statement of account">
        <span className="page-sub" style={{ color: 'var(--text3)' }}>all clients · orders, payments and walk-in sales</span>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }} className="no-print">
          <button className="btn" disabled={!data || shown.length === 0} onClick={exportXlsx}>
            <i className="ti ti-file-spreadsheet" style={{ fontSize: 15 }} /> Excel
          </button>
          <button className="btn" disabled={!data} onClick={() => window.print()}>
            <i className="ti ti-printer" style={{ fontSize: 15 }} /> Print
          </button>
        </div>
      </Topbar>
      <div className="content">

        <div className="headline" style={{ gridTemplateColumns: '1fr auto auto auto auto' }}>
          <div className="headline-main">
            <div className="headline-lbl">owed by all clients at the end of the period</div>
            <div className="headline-val">{data ? usd(data.balance) : '—'}</div>
            <div className="headline-sub">
              {data && `${dayLabel(range.dateFrom)} – ${dayLabel(range.dateTo)} · at the start ${usd(data.openingBalance)}`}
            </div>
          </div>
          <div className="headline-stat">
            <div className="v">{data ? usd(data.totalSales) : '—'}</div>
            <div className="k">sales to clients</div>
          </div>
          <div className="headline-stat">
            <div className="v green">{data ? usd(data.totalPayments) : '—'}</div>
            <div className="k">payments received</div>
          </div>
          <div className="headline-stat">
            <div className="v">{data ? usd(data.walkInCash) : '—'}</div>
            <div className="k">walk-in cash</div>
          </div>
          <div className="headline-stat">
            <div className="v">{data ? entries.length : '—'}</div>
            <div className="k">lines</div>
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
          <div className="seg">
            <div className={`seg-opt ${kind === 'all' ? 'sel' : ''}`} role="button" onClick={() => setKind('all')}>All {entries.length}</div>
            <div className={`seg-opt ${kind === 'sales' ? 'sel' : ''}`} role="button" onClick={() => setKind('sales')}>Orders {count('sales')}</div>
            <div className={`seg-opt ${kind === 'payments' ? 'sel' : ''}`} role="button" onClick={() => setKind('payments')}>Payments {count('payments')}</div>
            <div className={`seg-opt ${kind === 'walk_in' ? 'sel' : ''}`} role="button" onClick={() => setKind('walk_in')}>Walk-in {count('walk_in')}</div>
          </div>
          <div className="search-wrap">
            <i className="ti ti-search" />
            <input type="text" placeholder="Search client, SO/RV number…" value={search} onChange={e => setSearch(e.target.value)} />
          </div>
        </div>

        <div className="card">
          {isLoading && <div className="empty" style={{ padding: 24 }}>Loading…</div>}
          {isError && (
            <div style={{ padding: '36px 18px', textAlign: 'center', fontSize: 13, color: 'var(--text3)' }}>
              Failed to load the statement.
              <div><button className="btn" style={{ marginTop: 10, fontSize: 12 }} onClick={() => refetch()}>Retry</button></div>
            </div>
          )}
          {data && (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Client</th>
                    <th>Ref</th>
                    <th>Description</th>
                    <th style={{ textAlign: 'right' }}>Debit</th>
                    <th style={{ textAlign: 'right' }}>Credit</th>
                    {!filtered && <th style={{ textAlign: 'right' }}>Balance</th>}
                  </tr>
                </thead>
                <tbody>
                  {!filtered && (
                    <tr style={{ background: 'var(--surface2)' }}>
                      <td style={{ fontFamily: mono, fontSize: 12.5 }}>{dayLabel(range.dateFrom)}</td>
                      <td colSpan={3} style={{ fontWeight: 600 }}>Opening balance (all clients)</td>
                      <td /><td />
                      <td style={{ textAlign: 'right', fontFamily: mono, fontWeight: 600 }}>{usd(data.openingBalance)}</td>
                    </tr>
                  )}
                  {shown.length === 0 && (
                    <tr><td colSpan={7} style={{ textAlign: 'center', color: 'var(--text3)', padding: 28 }}>Nothing in this period.</td></tr>
                  )}
                  {shown.map(e => {
                    const color = rowColor(e)
                    const clickable = e.type !== 'walk_in'
                    return (
                      <tr key={`${e.type}-${e.reference}`} onClick={clickable ? () => open(e) : undefined}
                        style={{ cursor: clickable ? 'pointer' : undefined, background: color?.tint, color: color ? '#1a1a1a' : undefined,
                          boxShadow: color ? `inset 4px 0 0 ${color.bar}` : undefined }}>
                        <td style={{ fontFamily: mono, fontSize: 12.5, whiteSpace: 'nowrap' }}
                          title={`entered ${new Date(e.enteredAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}`}>
                          {dayLabel(e.date)}
                        </td>
                        <td style={{ fontWeight: 600 }}>
                          {e.clientName ?? <span style={{ fontWeight: 400, fontStyle: 'italic' }}>Walk-in</span>}
                        </td>
                        <td style={{ fontFamily: mono, fontSize: 12.5, whiteSpace: 'nowrap' }}>
                          {e.displayId ?? ''}
                          <div style={{ fontFamily: 'inherit', fontSize: 10.5, opacity: 0.7 }}>{TYPE_LABEL[e.type]}</div>
                        </td>
                        <td style={{ fontSize: 13 }}>{e.description}</td>
                        <td style={{ textAlign: 'right', fontFamily: mono, whiteSpace: 'nowrap' }}>{num(e.debit) ? usd(e.debit) : ''}</td>
                        <td style={{ textAlign: 'right', fontFamily: mono, whiteSpace: 'nowrap' }}>{num(e.credit) ? usd(e.credit) : ''}</td>
                        {!filtered && <td style={{ textAlign: 'right', fontFamily: mono, whiteSpace: 'nowrap', fontWeight: 600 }}>{usd(e.runningBalance)}</td>}
                      </tr>
                    )
                  })}
                </tbody>
                {shown.length > 0 && (
                  <tfoot>
                    <tr style={{ fontWeight: 700 }}>
                      <td colSpan={4}>Total{filtered ? ' (shown lines)' : ''}</td>
                      <td style={{ textAlign: 'right', fontFamily: mono }}>{usd(shownDebit)}</td>
                      <td style={{ textAlign: 'right', fontFamily: mono }}>{usd(shownCredit)}</td>
                      {!filtered && <td style={{ textAlign: 'right', fontFamily: mono }}>{usd(data.balance)}</td>}
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          )}
          {data && (
            <div style={{ padding: '10px 16px', fontSize: 11.5, color: 'var(--text3)' }}>
              Balance = what all clients owe together. Walk-in sales are paid on the spot (same amount as debit and credit), so they don't change it.
              Click a line to open the order or payment.
            </div>
          )}
        </div>
      </div>
    </>
  )
}
