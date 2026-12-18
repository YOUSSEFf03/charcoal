import { useState, type CSSProperties } from 'react'
import { useNavigate } from 'react-router-dom'
import Topbar from '../components/layout/Topbar'
import { useAllOrdersInRange, type OrderWithInvoices } from '../hooks/useOrders'
import { formatUsd } from '../lib/money'
import { lastDaysRange, toDateOnlyString } from '../lib/date'
import { exportExcel, type ExcelColumn } from '../lib/excelExport'
import { summarizeInvoiceLines, lineQuantities, unitPrice } from '../lib/invoiceLineSummary'
import { periodRange, type Period } from './PaymentsReceived'

// Order activities (Dashboard -> "Order activities", 2026-12-12): same layout as
// Payments received, but one row per order: client, amount, charcoal & price,
// paid or not. Grouped by order day (the date "Change date" sets).

const PERIODS: { id: Period; label: string }[] = [
  { id: 'day', label: 'Today' },
  { id: 'week', label: 'Last 7 days' },
  { id: 'month', label: 'Last 30 days' },
  { id: 'custom', label: 'Custom' },
]

type PayState = 'paid' | 'partly' | 'unpaid' | 'no_invoice' | 'returned'
type PayFilter = 'all' | 'unpaid' | 'paid'

const PAY_LABEL: Record<PayState, string> = { paid: 'Paid', partly: 'Partly paid', unpaid: 'Unpaid', no_invoice: 'Not delivered', returned: 'Returned' }
const PAY_BADGE: Record<PayState, string> = { paid: 'badge-green', partly: 'badge-amber', unpaid: 'badge-red', no_invoice: 'badge-gray', returned: 'badge-red' }

const mono = "'IBM Plex Mono',monospace"

/** Local calendar day of the order (the browser is in Lebanon, like the server). */
function orderDay(o: OrderWithInvoices) {
  return toDateOnlyString(new Date(o.createdAt))
}

function dayTitle(iso: string) {
  return new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

/** Invoice total; an order with no invoice yet (not delivered) = its own kg/bags × price estimate. */
function orderAmount(o: OrderWithInvoices) {
  if (o.status === 'returned') return 0
  if (o.invoices.length > 0) return o.invoices.reduce((s, i) => s + parseFloat(i.total), 0)
  return parseFloat(String(o.totalKgRequested)) * parseFloat(String(o.pricePerBag)) / (o.bagType ? parseFloat(o.bagType.nominalKg) || 1 : 1)
}

function orderPaid(o: OrderWithInvoices) {
  return o.invoices.reduce((s, i) => s + parseFloat(i.paidAmount), 0)
}

function payState(o: OrderWithInvoices): PayState {
  if (o.status === 'returned') return 'returned'
  if (o.invoices.length === 0) return 'no_invoice'
  const total = orderAmount(o)
  const paid = orderPaid(o)
  if (paid >= total - 0.005) return 'paid'
  return paid > 0.005 ? 'partly' : 'unpaid'
}

/** "ayin white bag 1 Grade A · 500 kg × $1.10/kg" lines; falls back to the order itself before it has an invoice. */
export function orderItems(o: OrderWithInvoices): string[] {
  const fromInvoices = summarizeInvoiceLines(o.invoices.map(i => ({ lines: i.lines, charcoal: o.charcoalType })))
  if (fromInvoices.length > 0) return fromInvoices
  const name = [o.charcoalType, o.grade ? `Grade ${o.grade}` : ''].filter(Boolean).join(' ')
  const kg = parseFloat(String(o.totalKgRequested))
  const price = unitPrice(String(o.pricePerBag))
  if (o.bagType) {
    const bags = Math.round(kg / (parseFloat(o.bagType.nominalKg) || 1))
    return [`${o.bagType.name} (${name}) · ${bags} bag${bags === 1 ? '' : 's'} × ${price}/bag`]
  }
  return [`${name} · ${kg.toLocaleString('en-US', { maximumFractionDigits: 1 })} kg × ${price}/kg`]
}

export default function OrderActivities() {
  const navigate = useNavigate()
  const [period, setPeriod] = useState<Period>('week')
  const [customFrom, setCustomFrom] = useState(() => lastDaysRange(7).dateFrom)
  const [customTo, setCustomTo] = useState(() => toDateOnlyString(new Date()))
  const [pay, setPay] = useState<PayFilter>('all')
  const [search, setSearch] = useState('')

  const range = period === 'custom' ? { dateFrom: customFrom, dateTo: customTo } : periodRange(period)
  const { data, isLoading, isError, refetch } = useAllOrdersInRange(range)

  const all = [...(data ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const q = search.trim().toLowerCase()
  const shown = all
    .filter(o => pay === 'all' ? true : pay === 'paid' ? payState(o) === 'paid' : payState(o) === 'unpaid' || payState(o) === 'partly')
    .filter(o => !q
      || (o.client?.name ?? '').toLowerCase().includes(q)
      || (o.displayId ?? '').toLowerCase().includes(q)
      || orderItems(o).join(' ').toLowerCase().includes(q))

  const sum = (list: OrderWithInvoices[], f: (o: OrderWithInvoices) => number) => list.reduce((s, o) => s + f(o), 0)
  const totalSales = sum(all, orderAmount)
  const totalPaid = sum(all, orderPaid)
  const qty = all.reduce((acc, o) => {
    for (const i of o.invoices) { const x = lineQuantities(i.lines); acc.kg += x.kg; acc.bags += x.bags }
    return acc
  }, { kg: 0, bags: 0 })
  const unpaidCount = all.filter(o => payState(o) === 'unpaid' || payState(o) === 'partly').length
  const shownTotal = sum(shown, orderAmount)

  const days: { day: string; list: OrderWithInvoices[] }[] = []
  for (const o of shown) {
    const d = orderDay(o)
    if (days.length === 0 || days[days.length - 1].day !== d) days.push({ day: d, list: [] })
    days[days.length - 1].list.push(o)
  }

  async function exportXlsx() {
    const columns: ExcelColumn<OrderWithInvoices>[] = [
      { key: 'date', header: 'Date', type: 'date', value: o => new Date(`${orderDay(o)}T00:00:00`) },
      { key: 'client', header: 'Client', value: o => o.client?.name ?? null },
      { key: 'amount', header: 'Amount', type: 'currency', value: o => orderAmount(o), total: 'sum' },
      { key: 'items', header: 'Charcoal & price', value: o => orderItems(o).join('; ') },
      { key: 'paid', header: 'Paid', type: 'currency', value: o => orderPaid(o), total: 'sum' },
      { key: 'status', header: 'Status', value: o => PAY_LABEL[payState(o)] },
      { key: 'ref', header: 'Order', value: o => o.displayId ?? null },
    ]
    await exportExcel({
      filename: `orders-${range.dateFrom}-${range.dateTo}`, sheetName: 'Orders',
      title: 'Order activities', subtitle: `${dayTitle(range.dateFrom)} – ${dayTitle(range.dateTo)}`,
      columns, rows: shown,
    })
  }

  const cell: CSSProperties = { padding: '10px 14px', fontSize: 14, verticalAlign: 'middle' }

  return (
    <>
      <Topbar title="Order activities">
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }} className="no-print">
          <button className="btn" onClick={() => navigate('/payments-received')}>
            <i className="ti ti-cash" style={{ fontSize: 15 }} /> Payments received
          </button>
          <button className="btn" disabled={shown.length === 0} onClick={exportXlsx}>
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
            <div className="headline-lbl">total sold</div>
            <div className="headline-val">{data ? formatUsd(totalSales) : '—'}</div>
            <div className="headline-sub">{dayTitle(range.dateFrom)}{range.dateFrom !== range.dateTo && ` – ${dayTitle(range.dateTo)}`}</div>
          </div>
          <div className="headline-stat">
            <div className="v green">{data ? formatUsd(totalPaid) : '—'}</div>
            <div className="k">already paid</div>
          </div>
          <div className="headline-stat">
            <div className="v">{data ? formatUsd(totalSales - totalPaid) : '—'}</div>
            <div className="k">still unpaid · {unpaidCount}</div>
          </div>
          <div className="headline-stat">
            <div className="v">{data ? `${qty.kg.toLocaleString('en-US', { maximumFractionDigits: 0 })} kg` : '—'}</div>
            <div className="k">{qty.bags > 0 ? `+ ${qty.bags} bags` : 'sold by kg'}</div>
          </div>
          <div className="headline-stat">
            <div className="v">{data ? all.length : '—'}</div>
            <div className="k">orders</div>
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
            <div className={`seg-opt ${pay === 'all' ? 'sel' : ''}`} role="button" onClick={() => setPay('all')}>All</div>
            <div className={`seg-opt ${pay === 'unpaid' ? 'sel' : ''}`} role="button" onClick={() => setPay('unpaid')}>Unpaid</div>
            <div className={`seg-opt ${pay === 'paid' ? 'sel' : ''}`} role="button" onClick={() => setPay('paid')}>Paid</div>
          </div>
          <div className="search-wrap">
            <i className="ti ti-search" />
            <input type="text" placeholder="Search client, charcoal type, order…" value={search} onChange={e => setSearch(e.target.value)} />
          </div>
        </div>

        <div className="card">
          {isLoading && <div className="empty" style={{ padding: 24 }}>Loading…</div>}
          {isError && (
            <div style={{ padding: '36px 18px', textAlign: 'center', fontSize: 13, color: 'var(--text3)' }}>
              Failed to load the orders.
              <div><button className="btn" style={{ marginTop: 10, fontSize: 12 }} onClick={() => refetch()}>Retry</button></div>
            </div>
          )}
          {data && (
            <div className="table-scroll">
              {/* min-width 0: long rows wrap instead of making the page wider than the screen */}
              <table className="data-table card-rows oa-rows" style={{ minWidth: 0 }}>
                <thead>
                  <tr>
                    <th>Client</th>
                    <th style={{ textAlign: 'right' }}>Amount</th>
                    <th>Charcoal &amp; price</th>
                    <th>Paid</th>
                    <th>Order</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.length === 0 && (
                    <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--text3)', padding: 28 }}>No orders in this period.</td></tr>
                  )}
                  {days.map(({ day, list }) => (
                    <DayGroup key={day} day={day} list={list} cell={cell} onOpen={o => navigate(`/orders/${o.id}`)} />
                  ))}
                </tbody>
                {shown.length > 0 && (
                  <tfoot>
                    <tr style={{ fontWeight: 700 }}>
                      <td style={cell}>Total · {shown.length} order{shown.length === 1 ? '' : 's'}{shown.length !== all.length ? ' (filtered)' : ''}</td>
                      <td style={{ ...cell, textAlign: 'right', fontFamily: mono }}>{formatUsd(shownTotal)}</td>
                      <td colSpan={3} />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          )}
          {data && shown.length > 0 && (
            <div className="no-print" style={{ padding: '10px 16px', fontSize: 11.5, color: 'var(--text3)' }}>
              Click an order to open it. Amount = the order's invoice.
            </div>
          )}
        </div>
      </div>
    </>
  )
}

function DayGroup({ day, list, cell, onOpen }: {
  day: string; list: OrderWithInvoices[]; cell: CSSProperties; onOpen: (o: OrderWithInvoices) => void
}) {
  const dayTotal = list.reduce((s, o) => s + orderAmount(o), 0)
  return (
    <>
      <tr style={{ background: 'var(--surface2)' }}>
        <td style={{ ...cell, fontWeight: 700, fontSize: 13 }}>
          {dayTitle(day)}
          <span style={{ fontWeight: 400, color: 'var(--text3)', marginLeft: 8, fontSize: 12 }}>
            {list.length} order{list.length === 1 ? '' : 's'}
          </span>
        </td>
        <td style={{ ...cell, textAlign: 'right', fontFamily: mono, fontWeight: 700, fontSize: 13 }}>{formatUsd(dayTotal)}</td>
        <td colSpan={3} />
      </tr>
      {list.map(o => {
        const state = payState(o)
        const total = orderAmount(o)
        const paid = orderPaid(o)
        return (
          <tr key={o.id} onClick={() => onOpen(o)} style={{ cursor: 'pointer' }} title={o.notes ?? undefined}>
            <td style={{ ...cell, fontWeight: 600 }}>{o.client?.name ?? '—'}</td>
            <td style={{ ...cell, textAlign: 'right', fontFamily: mono, fontWeight: 700, fontSize: 15, whiteSpace: 'nowrap' }}>
              {formatUsd(total)}
            </td>
            <td style={{ ...cell, fontSize: 13, maxWidth: 460, whiteSpace: 'normal', lineHeight: 1.55 }}>
              {orderItems(o).map(t => {
                const [name, rest] = t.split(' · ')
                return (
                  <div key={t}>
                    <b style={{ fontWeight: 600 }}>{name}</b>
                    {rest && <span style={{ color: 'var(--text2)', fontFamily: mono, fontSize: 12.5 }}> · {rest}</span>}
                  </div>
                )
              })}
            </td>
            <td style={cell}>
              <span className={`badge ${PAY_BADGE[state]}`}>{PAY_LABEL[state]}</span>
              {state !== 'returned' && !!o._count?.returns && <div style={{ fontSize: 11.5, color: 'var(--red)', marginTop: 3 }}>part returned</div>}
              {state === 'partly' && (
                <div style={{ fontSize: 11.5, color: 'var(--text3)', marginTop: 3, fontFamily: mono }}>{formatUsd(total - paid)} left</div>
              )}
            </td>
            <td style={{ ...cell, fontFamily: mono, fontSize: 12.5, color: 'var(--text2)' }}>{o.displayId ?? ''}</td>
          </tr>
        )
      })}
    </>
  )
}
