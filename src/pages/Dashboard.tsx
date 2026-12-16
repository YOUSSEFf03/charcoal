import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Topbar from '../components/layout/Topbar'
import { useWarehouseSummary, useStockLots } from '../hooks/useWarehouse'
import { useDeliveryQueue } from '../hooks/useOrders'
import { useOverdueClients } from '../hooks/useClients'
import { useContainers } from '../hooks/useContainers'
import { useProfitLoss, useArSummary, useActivity, useDailyRevenue } from '../hooks/useReports'
import type { ActivityItem } from '../hooks/useReports'
import { useWorkers, useLogWorkerPayment } from '../hooks/useWorkers'
import { useMe } from '../hooks/useMe'
import { formatUsd } from '../lib/money'
import { currentMonthToDateRange, toDateOnlyString } from '../lib/date'
import DailyRevenueChart from '../components/DailyRevenueChart'

function fmtKg(value?: string | null) {
  const n = value != null ? parseFloat(value) : NaN
  return Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: 0 }) : '—'
}

// The backend's response interceptor (lib/api.ts) normalizes every failed
// request to { status, error, code, details }. A query that failed because
// the signed-in role isn't allowed on that endpoint (RolesGuard) always
// carries code 'FORBIDDEN' — used to tell "you can't see this" apart from a
// real failure (network/server error), which previously both rendered as
// the same blank/empty state with no indication anything was wrong.
function isForbidden(q: { isError: boolean; error: unknown }): boolean {
  return q.isError && (q.error as { code?: string } | null)?.code === 'FORBIDDEN'
}

function RoleRestricted({ text }: { text: string }) {
  return (
    <div className="empty" style={{ padding: '20px 18px', textAlign: 'center', color: 'var(--text3)', fontSize: 13 }}>
      <i className="ti ti-lock" style={{ marginRight: 6 }} />{text}
    </div>
  )
}

function timeAgo(ts: string): string {
  const diff = Date.now() - new Date(ts).getTime()
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return 'Just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  if (days === 1) return 'Yesterday'
  if (days < 7) return `${days}d ago`
  return new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

const ACTIVITY_META: Record<string, { bg: string; icon: string; color: string }> = {
  packing:   { bg: 'var(--accent-bg)',   icon: 'ti ti-box',           color: 'var(--accent)' },
  delivery:  { bg: 'var(--blue-bg)',     icon: 'ti ti-truck',          color: 'var(--blue)' },
  payment:   { bg: 'var(--red-bg)',      icon: 'ti ti-cash',           color: 'var(--red)' },
  invoice:   { bg: 'var(--accent2-bg)', icon: 'ti ti-file-invoice',   color: 'var(--accent2)' },
  order:     { bg: 'var(--blue-bg)',     icon: 'ti ti-trending-up',    color: 'var(--blue)' },
  fill:      { bg: 'var(--accent-bg)',   icon: 'ti ti-refresh',        color: 'var(--accent)' },
  container: { bg: 'var(--accent-bg)',   icon: 'ti ti-ship',           color: 'var(--accent)' },
  exit:      { bg: 'var(--accent2-bg)', icon: 'ti ti-door-exit',      color: 'var(--accent2)' },
}

function ActivityRow({ item, padding }: { item: ActivityItem; padding?: string }) {
  const meta = ACTIVITY_META[item.type] ?? ACTIVITY_META.exit
  return (
    <div className="activity-row" style={padding ? { padding } : undefined}>
      <div className="act-icon" style={{ background: meta.bg }}>
        <i className={meta.icon} style={{ color: meta.color }} />
      </div>
      <div className="act-body">
        <div className="act-text">{item.title}</div>
        <div className="act-time">{item.subtitle && <span style={{ marginRight: 6 }}>{item.subtitle} ·</span>}{timeAgo(item.timestamp)}</div>
      </div>
    </div>
  )
}

export default function Dashboard() {
  const navigate = useNavigate()
  const me = useMe().data
  const [notifOpen, setNotifOpen] = useState(false)
  const [logsOpen, setLogsOpen] = useState(false)
  const [payOpen, setPayOpen] = useState(false)
  const [payAmt, setPayAmt] = useState('')
  const [payMethod, setPayMethod] = useState('Cash')
  const [toast, setToast] = useState('')
  const [toastError, setToastError] = useState(false)

  // Live dashboard data sources.
  const summaryQ = useWarehouseSummary()
  // "Active orders" = the delivery queue's total (draft/confirmed/
  // partially_delivered — see OrdersService.DELIVERY_QUEUE_STATUSES). Was
  // previously `useOrders({ status: 'confirmed' })`, which undercounted to
  // ~zero: `confirmed` is never actually written anywhere in the app —
  // every order sits in `draft` while awaiting delivery (that status is the
  // real everyday "active" state, not merely an unsubmitted draft). limit:1
  // since only the `.total` count is used here.
  const activeOrdersQ = useDeliveryQueue({ limit: 1 })
  const overdueQ = useOverdueClients()
  const portContainersQ = useContainers({ status: 'port' })
  const stockLotsQ = useStockLots({ limit: 5 })
  const workersQ = useWorkers()
  const logPayment = useLogWorkerPayment()

  // Profit & loss for current month-to-date — same shared helper Reports.tsx
  // uses for its own default, so the two pages always open on the same period.
  const now = new Date()
  const { dateFrom, dateTo } = currentMonthToDateRange()
  const plQ = useProfitLoss({ dateFrom, dateTo })
  // Same hook, same endpoint, same date range as the Reports P&L tab's Daily
  // revenue chart — reused here (not reimplemented) so both pages agree exactly.
  const dailyRevenueQ = useDailyRevenue({ dateFrom, dateTo })
  // Outstanding receivables — reuses the existing AR summary (Phase 4); no date range,
  // since receivables are a point-in-time balance, not a period flow like gross profit.
  const arQ = useArSummary()

  // Same statuses as the "Active orders" KPI's delivery queue (draft/
  // confirmed/partially_delivered) — was previously filtered to just
  // 'partially_delivered', which hid the common case of a draft order still
  // awaiting delivery.
  const inDeliveryQ = useDeliveryQueue({ limit: 10 })
  const inDeliveryOrders = inDeliveryQ.data?.data ?? []

  const activityQ = useActivity(30)
  const activityItems = activityQ.data ?? []

  const loading = summaryQ.isLoading || activeOrdersQ.isLoading || overdueQ.isLoading || portContainersQ.isLoading
  // FORBIDDEN failures are excluded here — retrying can never fix a role
  // restriction, so they get their own inline "not available for your role"
  // treatment per-tile instead of triggering the page-wide Retry banner.
  const anyError =
    (summaryQ.isError && !isForbidden(summaryQ)) ||
    (activeOrdersQ.isError && !isForbidden(activeOrdersQ)) ||
    (overdueQ.isError && !isForbidden(overdueQ)) ||
    (portContainersQ.isError && !isForbidden(portContainersQ))

  const summary = summaryQ.data
  const overdueClients = overdueQ.data ?? []
  const activeOrderCount = activeOrdersQ.data?.total ?? 0
  const portContainers = portContainersQ.data?.data ?? []

  // Aggregate packed bag totals from the warehouse summary's per-bag-type rollup.
  const packedSummary = summary?.packedSummary ?? []
  const totalPackedBags = packedSummary.reduce((acc, p) => acc + p.totalBags, 0)

  const firstWorker = workersQ.data?.[0]

  function refetchAll() {
    summaryQ.refetch()
    activeOrdersQ.refetch()
    overdueQ.refetch()
    portContainersQ.refetch()
    stockLotsQ.refetch()
    workersQ.refetch()
    plQ.refetch()
    dailyRevenueQ.refetch()
    inDeliveryQ.refetch()
    activityQ.refetch()
  }

  function showToast(msg: string, isError = false) {
    setToast(msg)
    setToastError(isError)
    setTimeout(() => setToast(''), 2800)
  }

  // Maps the Dashboard's display labels to the backend PaymentMethod enum —
  // same mapping convention already used in WarehouseSales.tsx/Employees.tsx.
  const PAY_METHOD_MAP: Record<string, 'cash' | 'whish' | 'omt'> = { Cash: 'cash', Whish: 'whish', OMT: 'omt' }
  const payAmtNum = parseFloat(payAmt) || 0

  function submitWorkerPayment() {
    if (!firstWorker || payAmtNum <= 0) return
    logPayment.mutate(
      {
        id: firstWorker.id,
        body: {
          amount: payAmtNum.toFixed(2),
          method: PAY_METHOD_MAP[payMethod] ?? 'cash',
          date: toDateOnlyString(new Date()),
        },
      },
      {
        onSuccess: () => {
          setPayOpen(false)
          setPayAmt('')
          setPayMethod('Cash')
          showToast(`Payment logged for ${firstWorker.name}`)
        },
        onError: (err: any) => {
          showToast(err?.error ?? 'Failed to log payment', true)
        },
      },
    )
  }

  // Profit card derived values — sign drives color (green = healthy, red = loss),
  // computed once here so gross profit and margin always agree on sign/color.
  const grossProfitNum = plQ.data ? parseFloat(plQ.data.grossProfit) : 0
  const revenueNum     = plQ.data ? parseFloat(plQ.data.revenue) : 0
  const marginText     = plQ.data && revenueNum > 0 ? `${((grossProfitNum / revenueNum) * 100).toFixed(1)}%` : '—'
  const profitSignCls  = grossProfitNum < 0 ? 'neg' : 'pos'

  return (
    <>
      <Topbar title="Dashboard">
        <span className="topbar-date" style={{ fontSize: 12, color: 'var(--text3)', fontFamily: "'IBM Plex Mono', monospace" }}>
          {new Date().toLocaleDateString('en-US', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
        </span>
        <button className="btn" onClick={() => setNotifOpen(true)}><i className="ti ti-bell" style={{ fontSize: 15 }} /></button>
        {(me?.role === 'owner' || me?.role === 'accountant') && (
          <button className="btn" onClick={() => navigate('/payments-received')}><i className="ti ti-cash" style={{ fontSize: 15 }} /> Payments received</button>
        )}
        {(me?.role === 'owner' || me?.role === 'sales_rep') && (
          <button className="btn" onClick={() => navigate('/order-activities')}><i className="ti ti-receipt" style={{ fontSize: 15 }} /> Order activities</button>
        )}
        <button className="btn" onClick={() => navigate('/orders')}><i className="ti ti-plus" style={{ fontSize: 15 }} /> New order</button>
        <button className="btn primary" onClick={() => navigate('/containers')}><i className="ti ti-ship" style={{ fontSize: 15 }} /> Add container</button>
      </Topbar>

      <div className="content">

        {anyError && (
          <div className="empty">
            Failed to load dashboard data.
            <div><button className="btn" style={{ marginTop: 10 }} onClick={refetchAll}>Retry</button></div>
          </div>
        )}

        {/* KPI ROW */}
        <div className="kpi-row">
          <div className="kpi" style={{ animationDelay: '0.05s' }}>
            <div className="kpi-header">
              <span className="kpi-label">Total stock</span>
              <div className="kpi-icon" style={{ background: '#EAF5EF' }}><i className="ti ti-building-warehouse" style={{ color: '#1D6B4A' }} /></div>
            </div>
            {loading
              ? <div className="skeleton" style={{ width: '70%', height: 24, marginBottom: 4 }} />
              : isForbidden(summaryQ)
              ? <div className="kpi-value" style={{ fontSize: 13, color: 'var(--text3)' }}><i className="ti ti-lock" /> restricted</div>
              : <div className="kpi-value">{fmtKg(summary?.totalRawKg)}<span style={{ fontSize: 14, fontWeight: 400, color: 'var(--text3)' }}> kg</span></div>}
            <div className="kpi-sub">
              <span>{isForbidden(summaryQ) ? 'not available for your role' : `${summary?.lotCount ?? 0} open lots`}</span>
            </div>
          </div>
          <div className="kpi" style={{ animationDelay: '0.10s' }}>
            <div className="kpi-header">
              <span className="kpi-label">Overdue clients</span>
              <div className="kpi-icon" style={{ background: '#FEF3C7' }}><i className="ti ti-credit-card" style={{ color: '#B45309' }} /></div>
            </div>
            {loading
              ? <div className="skeleton" style={{ width: '40%', height: 24, marginBottom: 4 }} />
              : isForbidden(overdueQ)
              ? <div className="kpi-value" style={{ fontSize: 13, color: 'var(--text3)' }}><i className="ti ti-lock" /> restricted</div>
              : <div className="kpi-value">{overdueClients.length}</div>}
            <div className="kpi-sub">
              {isForbidden(overdueQ)
                ? <span>not available for your role</span>
                : <><span className="kpi-delta delta-warn">CRM alert</span><span>past payment terms</span></>}
            </div>
          </div>
          <div className="kpi" style={{ animationDelay: '0.15s' }}>
            <div className="kpi-header">
              <span className="kpi-label">Active orders</span>
              <div className="kpi-icon" style={{ background: '#EFF6FF' }}><i className="ti ti-trending-up" style={{ color: '#1D4ED8' }} /></div>
            </div>
            {loading
              ? <div className="skeleton" style={{ width: '40%', height: 24, marginBottom: 4 }} />
              : isForbidden(activeOrdersQ)
              ? <div className="kpi-value" style={{ fontSize: 13, color: 'var(--text3)' }}><i className="ti ti-lock" /> restricted</div>
              : <div className="kpi-value">{activeOrderCount}</div>}
            <div className="kpi-sub">
              <span>{isForbidden(activeOrdersQ) ? 'not available for your role' : 'draft & awaiting delivery'}</span>
            </div>
          </div>
          <div className="kpi" style={{ animationDelay: '0.20s' }}>
            <div className="kpi-header">
              <span className="kpi-label">Containers at port</span>
              <div className="kpi-icon" style={{ background: '#EAF5EF' }}><i className="ti ti-ship" style={{ color: '#1D6B4A' }} /></div>
            </div>
            {loading
              ? <div className="skeleton" style={{ width: '40%', height: 24, marginBottom: 4 }} />
              : isForbidden(portContainersQ)
              ? <div className="kpi-value" style={{ fontSize: 13, color: 'var(--text3)' }}><i className="ti ti-lock" /> restricted</div>
              : <div className="kpi-value" style={{ color: 'var(--accent)' }}>{portContainers.length}</div>}
            <div className="kpi-sub">
              <span>{isForbidden(portContainersQ) ? 'not available for your role' : 'awaiting clearance'}</span>
            </div>
          </div>
        </div>

        {/* ROW 2 */}
        <div className="grid-3-2">
          {/* Raw stock */}
          <div className="card" style={{ animationDelay: '0.25s' }}>
            <div className="card-head">
              <div className="card-title"><i className="ti ti-package" /> Raw stock — open lots</div>
              <button className="card-action" onClick={() => navigate('/warehouse')}>View all</button>
            </div>
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Type / grade</th>
                    <th>Remaining</th>
                    <th>Cost/kg</th>
                  </tr>
                </thead>
                <tbody>
                  {stockLotsQ.isLoading && [0, 1, 2, 3, 4].map(i => (
                    <tr key={i}>
                      <td><div className="skeleton" style={{ width: '80%', height: 13 }} /></td>
                      <td><div className="skeleton" style={{ width: '60%', height: 13 }} /></td>
                      <td><div className="skeleton" style={{ width: '40%', height: 13 }} /></td>
                    </tr>
                  ))}
                  {!stockLotsQ.isLoading && (stockLotsQ.data?.data ?? []).slice(0, 5).map(lot => {
                    const remaining = parseFloat(lot.kgRemaining)
                    const received = parseFloat(lot.kgReceived)
                    const pct = received > 0 ? Math.round((remaining / received) * 100) : 0
                    const barCls = pct >= 60 ? 'bar-high' : pct >= 30 ? 'bar-mid' : 'bar-low'
                    return (
                      <tr key={lot.id}>
                        <td>
                          <div style={{ fontWeight: 500 }}>{lot.charcoalType}</div>
                          <div style={{ fontSize: 11, color: 'var(--text3)' }}>{lot.grade}</div>
                        </td>
                        <td>
                          <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontWeight: 500 }}>{fmtKg(lot.kgRemaining)} kg</span>
                          <div className="bar-track" style={{ marginTop: 5, width: 80 }}>
                            <div className={`bar-fill ${barCls}`} style={{ width: `${pct}%` }} />
                          </div>
                        </td>
                        <td style={{ fontFamily: "'IBM Plex Mono', monospace" }}>{lot.costPerKg != null ? `$${parseFloat(lot.costPerKg).toFixed(2)}` : '—'}</td>
                      </tr>
                    )
                  })}
                  {isForbidden(stockLotsQ) && (
                    <tr><td colSpan={3} style={{ textAlign: 'center', color: 'var(--text3)', padding: '14px 0' }}><i className="ti ti-lock" style={{ marginRight: 6 }} />Not available for your role</td></tr>
                  )}
                  {!stockLotsQ.isLoading && !isForbidden(stockLotsQ) && (stockLotsQ.data?.data ?? []).length === 0 && (
                    <tr><td colSpan={3} style={{ textAlign: 'center', color: 'var(--text3)', padding: '14px 0' }}>No open lots</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Orders in delivery */}
          <div className="card" style={{ animationDelay: '0.30s' }}>
            <div className="card-head">
              <div className="card-title"><i className="ti ti-truck" /> In delivery</div>
              <button className="card-action" onClick={() => navigate('/orders')}>Manage</button>
            </div>
            {inDeliveryQ.isLoading && <div className="empty">Loading…</div>}
            {isForbidden(inDeliveryQ) && (
              <RoleRestricted text="In-delivery orders are not available for your role." />
            )}
            {!inDeliveryQ.isLoading && !isForbidden(inDeliveryQ) && inDeliveryOrders.length === 0 && (
              <div className="empty" style={{ padding: '20px 18px', textAlign: 'center', color: 'var(--text3)', fontSize: 13 }}>
                No orders in delivery
              </div>
            )}
            {inDeliveryOrders.map(order => {
              const initials = order.client.name.trim().split(/\s+/).slice(0, 2).map((w: string) => w[0]).join('').toUpperCase()
              const isPartial = order.status === 'partially_delivered'
              return (
                <div className="delivery-row" key={order.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/orders/${order.id}`)}>
                  <div className="driver-avatar">{initials}</div>
                  <div className="del-info">
                    <div className="del-driver">{order.client.name}</div>
                    <div className="del-stops">{parseFloat(order.totalKgRequested).toLocaleString()} kg · {order.charcoalType}</div>
                  </div>
                  <span className={`badge ${isPartial ? 'badge-blue' : 'badge-amber'}`}>{isPartial ? 'Partially delivered' : 'Awaiting delivery'}</span>
                </div>
              )
            })}
          </div>
        </div>

        {/* ROW 3 */}
        <div className="grid-3">
          {/* Packed bags */}
          <div className="card" style={{ animationDelay: '0.35s' }}>
            <div className="card-head">
              <div className="card-title"><i className="ti ti-box" /> Packed stock</div>
              <button className="card-action" onClick={() => navigate('/warehouse')}>View all</button>
            </div>
            <div className="bags-grid">
              {loading && [0, 1, 2].map(i => (
                <div className="bag-cell" key={i}>
                  <div className="skeleton" style={{ width: '50%', height: 11, margin: '0 auto 6px' }} />
                  <div className="skeleton" style={{ width: '40%', height: 20, margin: '0 auto' }} />
                </div>
              ))}
              {!loading && packedSummary.map(b => (
                <div className="bag-cell" key={b.bagTypeId}>
                  <div className="bag-size">{b.bagTypeName}</div>
                  <div className="bag-count">{b.totalBags.toLocaleString('en-US')}</div>
                  <div className="bag-kg">{fmtKg(b.totalNominalKg)} kg</div>
                </div>
              ))}
              {!loading && (
                <div className="bag-cell" style={{ background: 'var(--surface2)' }}>
                  <div className="bag-size">total</div>
                  <div className="bag-count" style={{ color: 'var(--accent)' }}>{totalPackedBags.toLocaleString('en-US')}</div>
                  <div className="bag-kg">{fmtKg(summary?.totalPackedNominalKg)} kg</div>
                </div>
              )}
            </div>
            <div style={{ padding: '10px 18px', borderTop: '1px solid var(--border)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 12, color: 'var(--text3)' }}>Bag types</span>
                <span style={{ fontSize: 12, fontFamily: "'IBM Plex Mono', monospace", color: 'var(--text2)' }}>{packedSummary.length}</span>
              </div>
            </div>
          </div>

          {/* CRM alerts */}
          <div className="card" style={{ animationDelay: '0.40s' }}>
            <div className="card-head">
              <div className="card-title"><i className="ti ti-alert-circle" style={{ color: 'var(--accent2)' }} /> CRM alerts</div>
              <span className="badge badge-amber">{overdueClients.length} overdue</span>
            </div>
            {loading && [0, 1, 2].map(i => (
              <div className="alert-row" key={i}>
                <div className="alert-dot" style={{ background: 'var(--border)' }} />
                <div style={{ flex: 1 }}><div className="skeleton" style={{ width: '60%', height: 13, marginBottom: 4 }} /><div className="skeleton" style={{ width: '40%', height: 11 }} /></div>
              </div>
            ))}
            {!loading && overdueClients.length === 0 && (
              <div className="empty">No overdue clients</div>
            )}
            {!loading && overdueClients.map(c => (
              <div className="alert-row" key={c.id} onClick={() => navigate('/clients/' + c.id)} style={{ cursor: 'pointer' }}>
                <div className="alert-dot" style={{ background: 'var(--accent2)' }} />
                <div style={{ flex: 1 }}>
                  <div className="alert-name">{c.name}</div>
                  <div className="alert-meta">{c.type} · {formatUsd(c.balance, { decimals: 0 })} balance</div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div className="alert-days" style={{ color: 'var(--accent2)' }}>overdue</div>
                  <div style={{ fontSize: 11, color: 'var(--text3)' }}>{c.avgOrderDays ? `avg ${Math.round(parseFloat(c.avgOrderDays))}d` : ''}</div>
                </div>
              </div>
            ))}
            <div style={{ padding: '11px 18px', borderTop: '1px solid var(--border)' }}>
              <button
                onClick={() => navigate('/clients')}
                style={{ width: '100%', padding: 7, background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', fontSize: 12, cursor: 'pointer', fontFamily: "'IBM Plex Sans', sans-serif", color: 'var(--text2)' }}
              >
                View all clients →
              </button>
            </div>
          </div>

          {/* Profit */}
          <div className="card" style={{ animationDelay: '0.45s' }}>
            <div className="card-head">
              <div className="card-title"><i className="ti ti-chart-pie" /> Gross Profit — {now.toLocaleString('en-US', { month: 'long' })} {now.getFullYear()}</div>
              <button className="card-action" onClick={() => navigate('/reports')}>Full report</button>
            </div>
            <div className="profit-block">
              {/* Profit-loss/daily-revenue are owner-only server-side (ReportsController
                  @Roles('owner')) — everything below this point besides Cash Flow used to
                  silently render as '—' with no indication it wasn't actually zero. */}
              {isForbidden(plQ) ? (
                <RoleRestricted text="Profitability is only visible to Owner accounts." />
              ) : (
                <>
                  <div className="section-title">Profitability</div>

                  <div className="profit-main">
                    <div>
                      <div className="profit-period">
                        Gross Profit
                        <i
                          className="ti ti-info-circle info-icon"
                          title="Accrual basis. Revenue is recognized when invoices are issued. Cash collection is displayed separately."
                        />
                      </div>
                      <div className={`profit-value ${profitSignCls}`}>{plQ.isLoading ? '—' : formatUsd(plQ.data?.grossProfit, { decimals: 0 })}</div>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div className="profit-period" style={{ justifyContent: 'flex-end' }}>Gross Margin</div>
                      <div className={`profit-margin ${profitSignCls}`}>
                        {plQ.isLoading ? '—' : marginText}
                      </div>
                    </div>
                  </div>

                  <div className="profit-breakdown">
                    <div className="pb-item"><div className="pb-label">Revenue</div><div className="pb-value">{plQ.isLoading ? '—' : formatUsd(plQ.data?.revenue, { decimals: 0 })}</div></div>
                    <div className="pb-item">
                      <div className="pb-label">
                        COGS
                        <i className="ti ti-info-circle info-icon" title="Direct charcoal material cost of goods sold." />
                      </div>
                      <div className="pb-value red">{plQ.isLoading ? '—' : formatUsd(plQ.data?.cogs, { decimals: 0 })}</div>
                    </div>
                    <div className="pb-item"><div className="pb-label">Packaging</div><div className="pb-value red">{plQ.isLoading ? '—' : formatUsd(plQ.data?.bagCost, { decimals: 0 })}</div></div>
                    <div className="pb-item"><div className="pb-label">Variance</div><div className="pb-value red">{plQ.isLoading ? '—' : formatUsd(plQ.data?.varianceCost, { decimals: 0 })}</div></div>
                    <div className="pb-item"><div className="pb-label">Delivery</div><div className="pb-value red">{plQ.isLoading ? '—' : formatUsd(plQ.data?.deliveryCost, { decimals: 0 })}</div></div>
                    <div className="pb-item">
                      <div className="pb-label">
                        Labor
                        <i className="ti ti-info-circle info-icon" title="Worker piece-rate packing pay + other worker costs. Not part of COGS — deducted separately below in Net profit." />
                      </div>
                      <div className="pb-value red">{plQ.isLoading ? '—' : formatUsd(plQ.data?.laborCost, { decimals: 0 })}</div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                    <div className="profit-period" style={{ marginBottom: 0 }}>
                      Net Profit
                      <i
                        className="ti ti-info-circle info-icon"
                        title="Gross profit − labor cost − general expenses − cash-handover expenses."
                      />
                    </div>
                    <div className={`pb-value ${plQ.data && parseFloat(plQ.data.netProfit) < 0 ? 'red' : 'green'}`} style={{ fontSize: 16 }}>
                      {plQ.isLoading ? '—' : formatUsd(plQ.data?.netProfit, { decimals: 0 })}
                    </div>
                  </div>

                  <div className="section-divider" style={{ margin: 0 }} />
                </>
              )}

              {/* Cash Flow (ar-summary) has its own, broader role set
                  (owner/accountant/sales_rep) — kept independent of the Profitability
                  block above so a sales_rep who can't see P&L still sees this. */}
              <div>
                <div className="section-title">Cash Flow</div>
                {isForbidden(arQ) ? (
                  <RoleRestricted text="Cash Flow is not available for your role." />
                ) : (
                  <div className="profit-breakdown">
                    <div className="pb-item">
                      <div className="pb-label">
                        Cash Collected
                        <i className="ti ti-info-circle info-icon" title="Money actually received during the selected period." />
                      </div>
                      <div className="pb-value green">{isForbidden(plQ) ? '—' : plQ.isLoading ? '—' : formatUsd(plQ.data?.cashCollected, { decimals: 0 })}</div>
                    </div>
                    <div className="pb-item">
                      <div className="pb-label">
                        Outstanding Receivables
                        <i className="ti ti-info-circle info-icon" title="Total unpaid invoice balances still owed by customers." />
                      </div>
                      <div className="pb-value amber">{arQ.isLoading ? '—' : formatUsd(arQ.data?.totalOutstanding, { decimals: 0 })}</div>
                    </div>
                  </div>
                )}
              </div>

              {!isForbidden(plQ) && (
                <div>
                  <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: "'IBM Plex Mono', monospace", paddingBottom: 6 }}>daily revenue — {now.toLocaleString('en-US', { month: 'long' }).toLowerCase()}</div>
                  <DailyRevenueChart data={dailyRevenueQ.data?.data} isLoading={dailyRevenueQ.isLoading} height={70} />
                </div>
              )}
            </div>
          </div>
        </div>

        {/* ROW 4 */}
        <div className="grid-2">
          {/* Recent activity */}
          <div className="card" style={{ animationDelay: '0.50s' }}>
            <div className="card-head">
              <div className="card-title"><i className="ti ti-activity" /> Recent activity</div>
              <button className="card-action" onClick={() => setLogsOpen(true)}>All logs</button>
            </div>
            {activityQ.isLoading && (
              [0, 1, 2, 3, 4].map(i => (
                <div className="activity-row" key={i}>
                  <div className="act-icon" style={{ background: 'var(--surface2)' }} />
                  <div className="act-body">
                    <div className="skeleton" style={{ width: '70%', height: 13, marginBottom: 5 }} />
                    <div className="skeleton" style={{ width: '40%', height: 11 }} />
                  </div>
                </div>
              ))
            )}
            {isForbidden(activityQ) && (
              <RoleRestricted text="Activity log is not available for your role." />
            )}
            {!activityQ.isLoading && !isForbidden(activityQ) && activityItems.length === 0 && (
              <div className="empty" style={{ padding: '20px 18px', color: 'var(--text3)', fontSize: 13 }}>No activity yet</div>
            )}
            {!activityQ.isLoading && activityItems.slice(0, 5).map(item => (
              <ActivityRow key={item.id} item={item} />
            ))}
          </div>

          {/* Worker earnings */}
          <div className="card" style={{ animationDelay: '0.55s' }}>
            <div className="card-head">
              <div className="card-title"><i className="ti ti-tools" /> Worker — {firstWorker?.name ?? 'No worker'}</div>
              {firstWorker && <button className="card-action" onClick={() => setPayOpen(true)}>Pay now</button>}
            </div>
            {workersQ.isLoading && (
              <div style={{ padding: '16px 18px' }}>
                <div className="skeleton" style={{ width: '50%', height: 28, marginBottom: 8 }} />
                <div className="skeleton" style={{ width: '30%', height: 14 }} />
              </div>
            )}
            {isForbidden(workersQ) && (
              <RoleRestricted text="Worker payroll is only visible to Owner accounts." />
            )}
            {!workersQ.isLoading && !isForbidden(workersQ) && !firstWorker && (
              <div className="empty">No workers yet</div>
            )}
            {!workersQ.isLoading && firstWorker && (
              <>
                <div style={{ padding: '16px 18px', borderBottom: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
                    <div>
                      <div style={{ fontSize: 12, color: 'var(--text3)', marginBottom: 3 }}>total owed</div>
                      <div style={{ fontSize: 28, fontWeight: 600, letterSpacing: -1, color: 'var(--accent2)' }}>{formatUsd(firstWorker.totalOwed, { decimals: 0 })}</div>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontSize: 12, color: 'var(--text3)' }}>total earned</div>
                      <div style={{ fontSize: 16, fontWeight: 600 }}>{formatUsd(firstWorker.totalEarned, { decimals: 0 })}</div>
                    </div>
                  </div>
                </div>
                <div style={{ padding: '4px 0 2px' }}>
                  {([
                    { label: 'Bag earnings', value: firstWorker.pieceEarned },
                    { label: 'Earnings entries', value: firstWorker.costEarned },
                    { label: 'Paid out',     value: firstWorker.totalPaid },
                  ] as { label: string; value: string }[]).map(({ label, value }) => (
                    <div key={label} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 18px', fontSize: 13, borderBottom: '1px solid var(--border)' }}>
                      <span style={{ color: 'var(--text2)' }}>{label}</span>
                      <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontWeight: 500 }}>{formatUsd(value, { decimals: 0 })}</span>
                    </div>
                  ))}
                </div>
                <div style={{ padding: '10px 18px', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 12, color: 'var(--text3)' }}>Total earned all-time</span>
                  <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontWeight: 600 }}>{formatUsd(firstWorker.totalEarned, { decimals: 0 })}</span>
                </div>
              </>
            )}
          </div>
        </div>

      </div>

      {/* NOTIFICATION POPOUT */}
      {notifOpen && (
        <div className="modal-overlay open" onClick={e => e.target === e.currentTarget && setNotifOpen(false)}>
          <div className="modal" style={{ width: 420, maxHeight: '80vh', overflowY: 'auto', position: 'absolute', top: 60, right: 24, left: 'auto', transform: 'none' }}>
            <div className="modal-head" style={{ position: 'sticky', top: 0, background: 'var(--surface)', zIndex: 2 }}>
              <div className="modal-title"><i className="ti ti-bell" style={{ fontSize: 15, marginRight: 6 }} />Notifications</div>
              <button className="panel-close-btn" aria-label="Close" onClick={() => setNotifOpen(false)}>✕</button>
            </div>
            <div className="modal-body" style={{ padding: 0 }}>
              {[
                { bg: 'var(--red-bg)', ic: 'ti ti-alert-circle', icC: 'var(--red)', title: 'Al Rawda Restaurant overdue', sub: '+14 days · $840 outstanding', time: 'Just now', unread: true },
                { bg: 'var(--accent2-bg)', ic: 'ti ti-clock', icC: 'var(--accent2)', title: 'Chez Michel overdue', sub: '+6 days · $320 outstanding', time: '2h ago', unread: true },
                { bg: 'var(--accent-bg)', ic: 'ti ti-box', icC: 'var(--accent)', title: 'Packing session completed', sub: '240 bags packed · session #PS-0842', time: 'Today 09:14', unread: false },
                { bg: 'var(--accent-bg)', ic: 'ti ti-ship', icC: 'var(--accent)', title: 'Container CONT-0041 at port', sub: 'Al-Amin Trading · ETA May 28', time: 'Yesterday', unread: false },
              ].map((n, i) => (
                <div key={i} style={{ display: 'flex', gap: 12, padding: '13px 18px', borderBottom: '1px solid var(--border)', background: n.unread ? 'var(--surface2)' : 'transparent', cursor: 'pointer' }}>
                  <div style={{ width: 34, height: 34, borderRadius: 10, background: n.bg, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    <i className={n.ic} style={{ color: n.icC, fontSize: 15 }} />
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 13, fontWeight: n.unread ? 600 : 400 }}>{n.title}</div>
                    <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2 }}>{n.sub}</div>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text3)', whiteSpace: 'nowrap' }}>{n.time}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ALL LOGS MODAL */}
      {logsOpen && (
        <div className="modal-overlay open" onClick={e => e.target === e.currentTarget && setLogsOpen(false)}>
          <div className="modal" style={{ width: 600, maxHeight: '80vh', display: 'flex', flexDirection: 'column' }}>
            <div className="modal-head" style={{ position: 'sticky', top: 0, background: 'var(--surface)', zIndex: 2 }}>
              <div>
                <div className="modal-title"><i className="ti ti-activity" style={{ fontSize: 15, marginRight: 6 }} />Activity log</div>
                <div className="modal-sub">{activityItems.length} recent events · auto-refreshes every 60 s</div>
              </div>
              <button className="panel-close-btn" aria-label="Close" onClick={() => setLogsOpen(false)}>✕</button>
            </div>
            <div style={{ overflowY: 'auto', flex: 1 }}>
              {activityQ.isLoading && (
                <div className="empty">Loading activity…</div>
              )}
              {!activityQ.isLoading && activityItems.length === 0 && (
                <div className="empty">No activity recorded yet.</div>
              )}
              {activityItems.map(item => (
                <ActivityRow key={item.id} item={item} padding="12px 18px" />
              ))}
            </div>
          </div>
        </div>
      )}

      {/* PAY WORKER MODAL */}
      {payOpen && firstWorker && (
        <div className="modal-overlay open" onClick={e => e.target === e.currentTarget && setPayOpen(false)}>
          <div className="modal" style={{ width: 440 }}>
            <div className="modal-head">
              <div>
                <div className="modal-title">Pay worker — {firstWorker.name}</div>
                <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 2 }}>Total owed: <strong style={{ color: 'var(--accent2)' }}>{formatUsd(firstWorker.totalOwed, { decimals: 0 })}</strong></div>
              </div>
              <button className="panel-close-btn" aria-label="Close" onClick={() => setPayOpen(false)}>✕</button>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label className="form-label">Payment date</label>
                <input className="form-input" type="date" defaultValue={dateTo} />
              </div>
              <div className="form-group">
                <label className="form-label">Amount (USD)</label>
                <input className="form-input" type="number" placeholder="0.00" value={payAmt} onChange={e => setPayAmt(e.target.value)} />
                {payAmt && (() => {
                  const owed = parseFloat(firstWorker.totalOwed)
                  const entered = parseFloat(payAmt)
                  return (
                    <div style={{ marginTop: 6, fontSize: 12, color: entered >= owed ? 'var(--accent)' : 'var(--accent2)', fontFamily: "'IBM Plex Mono', monospace" }}>
                      {entered >= owed ? 'Fully settled ✓' : `Remaining: $${(owed - entered).toFixed(2)}`}
                    </div>
                  )
                })()}
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Method</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  {['Cash', 'Whish', 'OMT'].map(m => (
                    <div key={m} className="stop-btn" style={{ flex: 1, textAlign: 'center', cursor: 'pointer', background: payMethod === m ? 'var(--text)' : 'transparent', color: payMethod === m ? '#fff' : 'var(--text2)', borderColor: payMethod === m ? 'var(--text)' : 'var(--border)', padding: '6px 0', borderRadius: 'var(--radius)', border: '1px solid', fontSize: 13 }} onClick={() => setPayMethod(m)}>
                      {m}
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={() => setPayOpen(false)} disabled={logPayment.isPending}>Cancel</button>
              <button className="btn primary" onClick={submitWorkerPayment} disabled={logPayment.isPending || payAmtNum <= 0}>
                <i className="ti ti-check" style={{ fontSize: 14 }} /> {logPayment.isPending ? 'Saving…' : 'Confirm payment'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TOAST */}
      {toast && (
        <div style={{ position: 'fixed', bottom: 28, left: '50%', transform: 'translateX(-50%)', background: 'var(--text)', color: '#fff', padding: '10px 20px', borderRadius: 'var(--radius-lg)', fontSize: 13, fontWeight: 500, zIndex: 9999, display: 'flex', alignItems: 'center', gap: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.18)' }}>
          <i className={`ti ${toastError ? 'ti-alert-circle' : 'ti-check'}`} style={{ color: toastError ? 'var(--red)' : 'var(--accent)', fontSize: 15 }} /> {toast}
        </div>
      )}
    </>
  )
}
