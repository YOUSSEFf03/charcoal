import { useState, useRef, useEffect, useMemo, type CSSProperties } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import Topbar from '../components/layout/Topbar'
import { useClient, useUpdateClient, useSetPhones, useClientLocations, useCreateClientLocation, useUpdateClientLocation } from '../hooks/useClients'
import { clientDocumentAddress } from '../lib/clientAddress'
import { useInvoices } from '../hooks/useInvoices'
import { useClientLedger } from '../hooks/useReports'
import { useOrders, useCreateOrder } from '../hooks/useOrders'
import { useBagTypes } from '../hooks/useBagTypes'
import { useGroupedStockExits, useClientWarehouseSummary } from '../hooks/useWarehouse'
import { usePayments, usePayment, useCreatePayment } from '../hooks/usePayments'
import { useCashReceivers } from '../hooks/useUsers'
import { useRate } from '../context/RateContext'
import { roundDp, formatUsd } from '../lib/money'
import { formatDate, formatDateTime, lastDaysRange, STATEMENT_RECENT_DAYS, toDateOnlyString } from '../lib/date'
import { exportExcel, type ExcelColumn } from '../lib/excelExport'
import type { StatementPdfConfig } from '../lib/statementPdf'
import { parseStatementDescription } from '../lib/statementDescription'
import { OPENING_COLOR, statementLegend, statementRowColor } from '../lib/statementColors'
import { StatementActionDialog } from '../components/share/StatementActionDialog'
import { InvoiceActionDialog } from '../components/share/InvoiceActionDialog'
import { DeliveryReceiptActionDialogById } from '../components/share/DeliveryReceiptActionDialog'
import { clientPhoneContacts } from '../lib/share/contacts'
import { t as docT } from '../lib/i18n/docLabels'
import { toWhatsAppDigits } from '../lib/phone'
import { useExportColumnsModal } from '../components/ui/ExportColumnsModal'
import SortHeader, { toggleSort } from '../components/ui/SortHeader'
import { api } from '../lib/api'
import type { Invoice, PaginatedResponse } from '../types/api'

/* ── local edit-form view-model types ── */
interface Phone { number: string; label: string; meta: string; active: boolean; primary: boolean }

/**
 * API phones → edit view-model. The first active number is the primary one
 * (it is the number shown in lists, statements and share dialogs), so the
 * Status dropdown reflects what is actually stored.
 */
function toPhoneVMs(phones: ReadonlyArray<{ number: string; label: string; isActive: boolean }>): Phone[] {
  const primaryIdx = phones.findIndex(p => p.isActive)
  return phones.map((p, i) => ({
    number: p.number, label: p.label,
    meta: i === primaryIdx ? 'primary' : p.isActive ? 'active' : 'inactive',
    active: p.isActive, primary: i === primaryIdx,
  }))
}
interface ClientVM {
  name: string; nameAr: string; initials: string; type: string; currency: string
  address: string; terms: string; limit: number; notesAr: string; notesEn: string
  phones: Phone[]; preferred: string[]
  outstandingBal: number; openInvoices: number; daysSinceOrder: number; avgDays: number
  /** Multiple-locations audit, 2026-08-31 — see useClientLocations()'s doc comment. */
  multiLocationEnabled: boolean
}

type View = 'detail' | 'orders' | 'invoices' | 'warehouse' | 'statement' | 'payments'
// Statement of Account: opens on the last 20 days (2026-12-01). Month (navigated
// with ← / →), All time and Custom (free From/To) are opt-ins.
type StatementMode = 'last20' | 'month' | 'all-time' | 'custom'

const CHARCOAL_TYPES = ['BBQ Hardwood · A', 'BBQ Hardwood · B', 'Shisha · A', 'Shisha · B', 'Restaurant Grade · A']

const MONTH_IDX: Record<string, number> = { Jan:0,Feb:1,Mar:2,Apr:3,May:4,Jun:5,Jul:6,Aug:7,Sep:8,Oct:9,Nov:10,Dec:11 }
function parseDate(s: string) {
  const m = s.match(/(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})/)
  if (m) return new Date(+m[3], MONTH_IDX[m[2]], +m[1])
  const iso = new Date(s)
  return Number.isNaN(iso.getTime()) ? null : iso
}
function fmt(n: number) { return formatUsd(n) }
function fmtDate(iso?: string | null) { return formatDate(iso, { day: '2-digit' }) }
function fmtDateTime(iso?: string | null) { return formatDateTime(iso, { day: '2-digit' }) }
function shortDate(s: string) { return String(s).split(' ').slice(0, 2).join(' ') }

function statusBadge(s: string) {
  const map: Record<string, string> = { paid: 'badge-green', partially_paid: 'badge-amber', partial: 'badge-amber', issued: 'badge-blue', unpaid: 'badge-red', draft: 'badge-gray', cancelled: 'badge-gray', delivered: 'badge-green', returned: 'badge-red' }
  return <span className={`badge ${map[s] ?? 'badge-gray'}`}>{s.charAt(0).toUpperCase() + s.slice(1).replace('_', ' ')}</span>
}

let _olid = 100

/* ════════════ ACCOUNT ACTIVITY CHART ════════════ */
interface ChartPt { date: string; charged: number; paid: number }
function AccountChart({ pts, totalCharged, totalPaid, outstanding }: { pts: ChartPt[]; totalCharged: number; totalPaid: number; outstanding: number }) {
  const COL = { amber: '#B45309', green: '#1D6B4A', grid: '#E4E1D9', surface: '#FFFFFF' }

  if (pts.length === 0) {
    return <div className="empty" style={{ padding: '48px 18px' }}>No account activity yet</div>
  }

  const W = 760, H = 300, padL = 58, padR = 22, padT = 18, padB = 40
  const plotW = W - padL - padR, plotH = H - padT - padB
  const maxV = Math.max(totalCharged, totalPaid, 1)
  const niceMax = Math.max(Math.ceil(maxV / 300) * 300, 300)
  const n = pts.length
  const denom = Math.max(n - 1, 1)
  const X = (i: number) => padL + (n === 1 ? plotW / 2 : (i / denom) * plotW)
  const Y = (v: number) => padT + (1 - v / niceMax) * plotH
  const chargedPts = pts.map((p, i) => [X(i), Y(p.charged)] as [number, number])
  const paidPts = pts.map((p, i) => [X(i), Y(p.paid)] as [number, number])
  const line = (arr: [number, number][]) => arr.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ')
  const area = (arr: [number, number][]) => `${line(arr)} L${X(n - 1).toFixed(1)} ${Y(0).toFixed(1)} L${X(0).toFixed(1)} ${Y(0).toFixed(1)} Z`
  const ticks = [0, niceMax / 3, (niceMax * 2) / 3, niceMax]

  return (
    <>
      <div className="chart-legend">
        <div className="chart-leg"><span className="sw" style={{ background: COL.amber }} /><div><div className="lg-l">Charged</div><div className="lg-v" style={{ color: COL.amber }}>{fmt(totalCharged)}</div></div></div>
        <div className="chart-leg"><span className="sw" style={{ background: COL.green }} /><div><div className="lg-l">Paid</div><div className="lg-v" style={{ color: COL.green }}>{fmt(totalPaid)}</div></div></div>
        <div className="chart-leg out"><span className="sw" style={{ background: 'var(--text)' }} /><div><div className="lg-l">Outstanding</div><div className="lg-v">{fmt(outstanding)}</div></div></div>
      </div>
      <div className="chart-wrap">
        <svg viewBox={`0 0 ${W} ${H}`} className="acct-chart" preserveAspectRatio="xMidYMid meet">
          {ticks.map((t, i) => (
            <g key={'g' + i}>
              <line x1={padL} y1={Y(t)} x2={W - padR} y2={Y(t)} stroke={COL.grid} strokeWidth="1" />
              <text x={padL - 12} y={Y(t) + 4} textAnchor="end" className="ax">${Math.round(t).toLocaleString()}</text>
            </g>
          ))}
          <path d={area(chargedPts)} fill={COL.amber} opacity="0.09" />
          <path d={area(paidPts)} fill={COL.green} opacity="0.14" />
          <path d={line(chargedPts)} fill="none" stroke={COL.amber} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
          <path d={line(paidPts)} fill="none" stroke={COL.green} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
          {chargedPts.map((p, i) => <circle key={'c' + i} cx={p[0]} cy={p[1]} r="3.6" fill={COL.surface} stroke={COL.amber} strokeWidth="2" />)}
          {paidPts.map((p, i) => <circle key={'p' + i} cx={p[0]} cy={p[1]} r="3.6" fill={COL.surface} stroke={COL.green} strokeWidth="2" />)}
          {pts.map((p, i) => <text key={'x' + i} x={X(i)} y={H - padB + 22} textAnchor="middle" className="ax">{shortDate(p.date)}</text>)}
        </svg>
      </div>
    </>
  )
}

export default function ClientDetail() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const cid = id ?? ''

  // In-page hub navigation.
  const [view, setView] = useState<View>('detail')

  // Statement of Account: clicking a row opens what it refers to. An invoice
  // raised from an order opens the order, a warehouse-sale invoice opens the
  // invoice, and a payment (no page of its own) opens a details popup.
  const [stmtPaymentId, setStmtPaymentId] = useState<string | null>(null)
  const stmtPaymentQ = usePayment(stmtPaymentId ?? '')
  function openStmtEntry(e: { kind: string; referenceId: string; orderId: string | null }) {
    if (e.kind === 'invoice') navigate(e.orderId ? `/orders/${e.orderId}` : `/invoices/${e.referenceId}`)
    else if (e.kind === 'payment') setStmtPaymentId(e.referenceId)
  }

  // Invoice table pagination — server-side, 20/page. KPIs (totalInvoiced,
  // totalPaid, outstanding, openInvoices) do NOT depend on this — they're
  // sourced from ledgerQ, which is already fetched unbounded per client.
  const INVOICE_PAGE_SIZE = 20
  const [invoicePage, setInvoicePage] = useState(1)

  // Warehouse-sales table pagination — server-side, 20/page. KPIs (Purchases
  // count, Total kg sold, Total amount) do NOT depend on this — they're
  // sourced from warehouseSummaryQ, a dedicated unbounded-per-client
  // aggregate (see useClientWarehouseSummary / StockExitsService.
  // getClientWarehouseSummary()).
  const WAREHOUSE_PAGE_SIZE = 20
  const [warehouseSalesPage, setWarehouseSalesPage] = useState(1)

  // Payments table pagination — server-side, 20/page. KPIs (Total received,
  // Payments count, Last payment) do NOT depend on this — they're sourced
  // from ledgerQ / paymentsQ.data.total, both already unbounded per client.
  const PAYMENT_PAGE_SIZE = 20
  const [paymentPage, setPaymentPage] = useState(1)

  // Invoices/Payments are genuinely server-paginated (20/page), so their
  // sort has to be applied server-side too — sorting only the currently
  // loaded page would be misleading (e.g. "highest amount" could miss the
  // real highest if it's on another page). Declared here, before the query
  // hooks below, so they can feed straight into useInvoices()/usePayments().
  const [invoiceSort, setInvoiceSort] = useState<{ key: 'date' | 'amount' | 'paid' | 'status'; order: 'asc' | 'desc' } | null>(null)
  const [paymentSort, setPaymentSort] = useState<{ key: 'date' | 'amount'; order: 'asc' | 'desc' } | null>(null)

  // Live client + related data.
  const clientQ = useClient(cid)
  const ordersQ = useOrders({ clientId: cid, limit: 200 })
  const invoicesQ = useInvoices({
    clientId: cid, page: invoicePage, limit: INVOICE_PAGE_SIZE,
    sortBy: invoiceSort?.key, sortOrder: invoiceSort?.order,
  })
  // Unbounded per-client ledger — feeds the overview KPIs (openInvoices,
  // totalCharged/totalPaid) and the cumulative AccountChart, which are
  // deliberately whole-relationship figures, not period-scoped. The
  // Statement of Account TAB uses its own separate, date-filtered query
  // (stmtLedgerQ, declared below) so viewing a normal month never pulls the
  // client's entire lifetime history over the wire — see the Statement
  // scalability audit, 2026-09-07.
  const ledgerQ = useClientLedger(cid)

  // Statement of Account TAB — last 20 days by default (statement of account
  // presentation, monthly-statement unification 2026-09-07). "All time" and
  // "Custom" (preserving the free-text From/To range this tab used to
  // default to) remain available as de-emphasized, explicit opt-ins.
  const [statementMode, setStatementMode] = useState<StatementMode>('last20')
  const [statementMonth, setStatementMonth] = useState(() => {
    const d = new Date()
    return new Date(d.getFullYear(), d.getMonth(), 1)
  })
  const [stmtCustomFrom, setStmtCustomFrom] = useState('')
  const [stmtCustomTo, setStmtCustomTo] = useState('')
  const statementMonthYear  = statementMonth.getFullYear()
  const statementMonthIdx   = statementMonth.getMonth()
  const statementMonthLabel = statementMonth.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })
  function openStatement() {
    setStatementMode('last20')
    setView('statement')
  }
  function goToPrevStatementMonth() {
    setStatementMode('month')
    setStatementMonth(d => new Date(d.getFullYear(), d.getMonth() - 1, 1))
  }
  function goToNextStatementMonth() {
    setStatementMode('month')
    setStatementMonth(d => new Date(d.getFullYear(), d.getMonth() + 1, 1))
  }
  const { dateFrom: stmtDateFrom, dateTo: stmtDateTo } =
    statementMode === 'last20'   ? lastDaysRange(STATEMENT_RECENT_DAYS) :
    statementMode === 'all-time' ? { dateFrom: undefined, dateTo: undefined } :
    statementMode === 'custom'   ? { dateFrom: stmtCustomFrom || undefined, dateTo: stmtCustomTo || undefined } :
    {
      dateFrom: toDateOnlyString(new Date(statementMonthYear, statementMonthIdx, 1)),
      dateTo:   toDateOnlyString(new Date(statementMonthYear, statementMonthIdx + 1, 0)),
    }
  // Dedicated, server-side date-filtered ledger query (opening balance
  // computed server-side from the pre-period aggregate — see
  // ReportsService.getClientLedger()). Separate from the unbounded
  // `ledgerQ` above so a normal monthly view never fetches the client's
  // whole lifetime history.
  const stmtLedgerQ = useClientLedger(cid, { dateFrom: stmtDateFrom, dateTo: stmtDateTo })

  const warehouseExitsQ = useGroupedStockExits({ clientId: cid, page: warehouseSalesPage, limit: WAREHOUSE_PAGE_SIZE })
  const warehouseSummaryQ = useClientWarehouseSummary(cid)
  const paymentsQ = usePayments({
    clientId: cid, page: paymentPage, limit: PAYMENT_PAGE_SIZE,
    sortBy: paymentSort?.key, sortOrder: paymentSort?.order,
  })
  const { rawRate } = useRate()
  const createOrder = useCreateOrder()
  const createPaymentM = useCreatePayment()
  const updateClient = useUpdateClient()
  const setPhones = useSetPhones()
  // Multiple-locations audit, 2026-08-31 — provenance for normal Orders only,
  // never a second financial account. See ClientLocation's backend
  // schema.prisma doc comment.
  const locationsQ = useClientLocations(cid)
  const createLocation = useCreateClientLocation()
  const updateLocation = useUpdateClientLocation()
  const clientLocations = locationsQ.data ?? []
  const [locationModal, setLocationModal] = useState<{ id: string | null; name: string; address: string; phone: string; notes: string } | null>(null)
  // Required-location audit, 2026-09 — this embedded "New order" modal is a
  // second, independent order-creation entry point (alongside NewOrder.tsx)
  // and must mirror its location behavior exactly: required once the client
  // is enabled for multiple locations, optional otherwise. See saveOrder()
  // and the modal's own JSX below.
  const activeOrderLocations = clientLocations.filter(l => l.isActive)
  const [orderLocationId, setOrderLocationId] = useState('')
  const bagTypesQ = useBagTypes()
  const bagTypesList = bagTypesQ.data ?? []
  const bagTypeNames = bagTypesList.map(b => b.name)
  const defaultPriceByName: Record<string, number> = Object.fromEntries(
    bagTypesList.map(b => [b.name, b.costPerBag ? parseFloat(b.costPerBag) : 0])
  )
  const warehousePurchases = warehouseExitsQ.data?.data ?? []
  // receiverId must be a real User ID (payments_receiverId_fkey → users
  // table). useCashReceivers() now resolves a real id for every role that can
  // receive cash (owner/accountant/sales_rep/worker/receiver) — workers have
  // a linked User via Worker.userId (see the add_worker_user_link migration),
  // so they no longer stay name-only/unresolvable the way they used to.
  const receiversQ = useCashReceivers()
  const allReceivers = receiversQ.data ?? []

  // Reset the invoice table to page 1 whenever the client changes — otherwise
  // navigating from a client with many invoice pages to one with fewer could
  // land on a page past the end (empty/stale table).
  useEffect(() => { setInvoicePage(1) }, [cid])
  // Same reset for the warehouse-sales table.
  useEffect(() => { setWarehouseSalesPage(1) }, [cid])
  // Same reset for the payments table.
  useEffect(() => { setPaymentPage(1) }, [cid])

  const c = clientQ.data
  const invoiceRows = invoicesQ.data?.data ?? []
  const invoiceTotal = invoicesQ.data?.total ?? invoiceRows.length
  const invoiceTotalPages = Math.max(1, Math.ceil(invoiceTotal / INVOICE_PAGE_SIZE))
  const paymentRows = paymentsQ.data?.data ?? []
  const paymentCount = paymentsQ.data?.total ?? paymentRows.length
  const paymentTotalPages = Math.max(1, Math.ceil(paymentCount / PAYMENT_PAGE_SIZE))
  const warehouseSalesTotal = warehouseExitsQ.data?.total ?? 0
  const warehouseSalesTotalPages = Math.max(1, Math.ceil(warehouseSalesTotal / WAREHOUSE_PAGE_SIZE))

  // Derive the display view-model from the API client (graceful for missing fields).
  const initials = (c?.name ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase()
  const outstandingBal = c ? parseFloat(c.balance) : 0
  const avgDays = c?.avgOrderDays ? Math.round(parseFloat(c.avgOrderDays)) : 0
  const daysSinceOrder = c?.lastOrderDate ? Math.round((Date.now() - new Date(c.lastOrderDate).getTime()) / 86400000) : 0
  const activePhones = c?.phones ?? []
  const preferred = (c?.preferredTypes ?? []).map(p => `${p.charcoalType} · ${p.grade}`)

  // Real backend display ID keyed by order id, to resolve the related order of an
  // invoice (invoices carry only orderId).
  const orderDisplayById = new Map((ordersQ.data?.data ?? []).map(o => [o.id, o.displayId]))

  // Invoice rows mapped for the table / Excel export.
  const INVOICES = invoiceRows.map(inv => ({
    rawDate: inv.issuedAt ?? inv.createdAt ?? '',
    date: fmtDate(inv.issuedAt ?? inv.createdAt),
    id: inv.id,
    displayId: inv.displayId ?? inv.id.slice(0, 8).toUpperCase(),
    order: inv.orderId ?? null,
    orderDisplay: inv.orderId ? (orderDisplayById.get(inv.orderId) ?? inv.orderId) : '—',
    amount: parseFloat(inv.total),
    paid: parseFloat(inv.paidAmount),
    status: inv.status,
  }))
  // Payment rows from the real payments API.
  const PAYMENTS = paymentRows.map(p => ({
    rawDate: p.createdAt ?? p.date ?? '',
    date: fmtDate(p.date),
    id: p.id,
    displayId: p.displayId ?? p.id.slice(0, 8),
    method: p.method,
    invId: p.invoiceId,
    invDisplay: p.invoiceId ? (p.invoice?.displayId ?? p.invoiceId) : '—',
    // receiver (authoritative relation, same value cash attribution uses)
    // takes priority over receiverName (a denormalized display string set at
    // creation time — goes stale if the receiver's name is later edited).
    by: p.receiver?.name ?? p.receiverName ?? '—',
    ref: p.notes ?? '',
    amount: parseFloat(p.amount),
  }))
  // Order rows from the real orders API — all orders regardless of invoice status.
  const ORDERS = (ordersQ.data?.data ?? []).map(o => {
    const isBag = !!o.bagTypeId
    const totalKg = parseFloat(o.totalKgRequested)
    const pricePerUnit = parseFloat(o.pricePerBag)
    const nominalKg = o.bagType ? parseFloat(o.bagType.nominalKg) : 1
    const bagCount = isBag && nominalKg > 0 ? Math.round(totalKg / nominalKg) : 0
    const orderTotal = o.status === 'returned' ? 0 : isBag && nominalKg > 0
      ? bagCount * pricePerUnit
      : totalKg * pricePerUnit
    return {
      rawDate: o.createdAt ?? '',
      date: fmtDate(o.createdAt),
      id: o.id,
      displayId: o.displayId ?? o.id.slice(0, 8).toUpperCase(),
      char: `${o.charcoalType} · ${o.grade}`,
      bagTypeName: o.bagType?.name ?? null,
      supplier: o.supplierName ?? null,
      items: `${totalKg.toLocaleString()} kg`,
      kg: totalKg,
      total: pricePerUnit,
      bagCount,
      orderTotal,
      status: o.status,
      isBag,
    }
  })

  // Display-only USD amount for a warehouse-sale exit. StockExit.amount is
  // NULL for invoice-linked registered-client sales (the real price lives on
  // a specific line of the linked invoice instead — see StockExit.invoiceId
  // doc comment in schema.prisma) — treating that as $0 was the bug found in
  // the ClientDetail warehouse-sales audit. Exact same fallback rule as
  // WarehouseSales.tsx's exitDisplayAmountUsd() — ported, not reinvented, so
  // the two pages can never disagree. Returns null (not 0) when no price can
  // be resolved at all, so the table can still distinguish "$0" from "unknown".
  function exitDisplayAmountUsd(exit: any): number | null {
    if (exit.amount != null) {
      const amt = parseFloat(exit.amount)
      return exit.currency === 'LBP' ? (rawRate > 0 ? amt / rawRate : 0) : amt
    }
    if (exit.invoice) {
      const lines: any[] = exit.invoice.lines ?? []
      const line = exit.lotId
        ? (lines.find(l => l.saleUnit === 'KG' && exit.lot && ((l.charcoalType === exit.lot.charcoalType && l.grade === exit.lot.grade) || l.description === `${exit.lot.charcoalType} Grade ${exit.lot.grade}`))
          ?? lines.find(l => l.saleUnit === 'KG'))
        : lines.find(l => l.bagTypeId === exit.bagTypeId)
      if (!line) return null
      const qty = exit.lotId ? (parseFloat(exit.kgQuantity ?? '0') || 0) : (exit.quantity ?? 0)
      const unitPrice = parseFloat((exit.lotId ? line.pricePerKg : line.pricePerBag) ?? '0') || 0
      const amt = qty * unitPrice
      return exit.invoice.currency === 'LBP' ? (rawRate > 0 ? amt / rawRate : 0) : amt
    }
    return null
  }

  // Display-only USD amount for a GROUPED warehouse-sale row (see
  // useGroupedStockExits — one row per invoice, not per StockExit).
  // Standalone (non-invoiced) rows delegate to exitDisplayAmountUsd() via the
  // attached rawExit; an invoiced row sums every line's lineTotal — already
  // the exact figure InvoiceCalculatorService.computeLines() stored.
  function groupAmountUsd(row: any): number | null {
    if (row.rawExit) return exitDisplayAmountUsd(row.rawExit)
    const total = (row.lines ?? []).reduce((sum: number, l: any) => sum + (parseFloat(l.lineTotal ?? '0') || 0), 0)
    return row.currency === 'LBP' ? (rawRate > 0 ? total / rawRate : 0) : total
  }

  // Warehouse-sale rows derived for the sub-view table (export fetches its
  // own complete-history data separately — see exportWarehouse()). One row
  // per GROUPED sale (forensic audit, 2026-08-28) — a sale whose FIFO draw
  // spanned more than one packed-stock lot previously showed up as several
  // rows here, one per underlying StockExit.
  const WAREHOUSE = warehousePurchases.map((row: any) => {
    const lines: any[] = row.lines ?? []
    const multi = lines.length > 1
    const uniformBagType = !multi ? lines[0] : (lines.every(l => l.bagTypeId === lines[0]?.bagTypeId) ? lines[0] : null)
    const uniformCharcoal = !multi ? lines[0] : (lines.every(l => l.charcoalType === lines[0]?.charcoalType && l.grade === lines[0]?.grade) ? lines[0] : null)
    const isRaw = !multi && lines[0]?.saleUnit === 'KG'
    return {
      id: row.id,
      displayId: row.invoiceDisplayId as string | null,
      rawDate: row.date ?? '',
      date: fmtDate(row.date),
      isRaw,
      multi,
      lineCount: lines.length,
      bagTypeName: uniformBagType?.bagTypeName ?? null,
      bagNominal: uniformBagType?.nominalKgPerBag ? `${parseFloat(uniformBagType.nominalKgPerBag).toFixed(1)} kg/bag` : '',
      charcoal: uniformCharcoal?.charcoalType ? `${uniformCharcoal.charcoalType} · Grade ${uniformCharcoal.grade}` : (multi ? 'Mixed' : '—'),
      qty: row.totalQtyBags > 0 ? row.totalQtyBags : null,
      kg: parseFloat(row.totalKg ?? '0'),
      amount: groupAmountUsd(row),
      by: row.loggedBy?.name ?? '—',
    }
  })

  // Product name written on a sale line (branch name split off), for its colour.
  function lineTitle(desc: string): string | null {
    const parsed = parseStatementDescription(desc, clientLocations.map(l => l.name))
    return parsed?.kind === 'sale' ? parsed.items[0]?.product ?? null : null
  }

  // Statement ledger sourced from backend — invoices + payments only, cancelled/draft excluded.
  // Shared entry mapper — used for both the unbounded overview ledger
  // (LEDGER) and the Statement tab's period-scoped ledger (STMT_LEDGER), so
  // the two never diverge in shape or in the order-reference-resolution
  // logic below.
  function mapLedgerEntries(entries: NonNullable<typeof ledgerQ.data>['entries'] | undefined) {
    return (entries ?? []).map(e => {
      const rawDate = typeof e.date === 'string' ? e.date : new Date((e.date as any)).toISOString()
      const debit  = parseFloat(e.debit)
      const credit = parseFloat(e.credit)
      return {
        rawDate,
        date:        fmtDate(rawDate),
        // Forensic audit (2026-08-31): "Statement of Account shows the wrong ID
        // for orders". An invoice raised FROM an order is known to the client by
        // its ORDER reference (o.displayId, e.g. "SO-0168" — the same field
        // Orders.tsx/OrderDetail.tsx show, and this file's own INVOICES-tab
        // mapping above already resolves for the same relationship), not the
        // invoice's own internal number (e.g. "SI-0648") — those are genuinely
        // different sequences. e.orderDisplayId is only ever present on an
        // 'invoice' entry that actually has an orderId (getClientLedger()
        // resolves it server-side, unbounded — never a page-capped local join
        // against ordersQ). Falls back to the invoice's own displayId exactly
        // as before for a non-order (warehouse-sale) invoice or any other entry
        // kind, so nothing here is fabricated.
        ref:         e.orderDisplayId ?? e.displayId ?? e.reference.slice(0, 8).toUpperCase(),
        referenceId: e.reference,
        orderId:     e.orderId ?? null,
        desc:        e.description,
        title:       lineTitle(e.description),
        product:     e.product ?? null,
        kind:        e.type as 'invoice' | 'payment',
        debit,
        credit,
        balance:     parseFloat(e.runningBalance),
        // Present on 'invoice' entries only — see openInvoices below.
        status:      e.status,
      }
    })
  }
  const LEDGER = mapLedgerEntries(ledgerQ.data?.entries)
  // Statement of Account tab only — period-scoped, server-filtered.
  const STMT_LEDGER = mapLedgerEntries(stmtLedgerQ.data?.entries)
  const totalCharged = LEDGER.reduce((s, e) => s + e.debit, 0)
  const totalPaid    = LEDGER.reduce((s, e) => s + e.credit, 0)
  // Open-invoice count derived from the already-unbounded-per-client ledger —
  // no second, page-scoped invoice query. Same "open" definition as before
  // (not paid, not cancelled).
  const openInvoices = LEDGER.filter(e => e.kind === 'invoice' && e.status !== 'paid' && e.status !== 'cancelled').length

  // Cumulative chart points (one per distinct date, at close of day).
  const chartPts = useMemo(() => {
    const map = new Map<string, ChartPt>()
    let cumC = 0, cumP = 0
    LEDGER.forEach(e => { cumC += e.debit; cumP += e.credit; map.set(e.date, { date: e.date, charged: cumC, paid: cumP }) })
    return Array.from(map.values())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ledgerQ.data?.entries?.length ?? 0])

  // Editable client view-model (seeded from the API client).
  const [client, setClient] = useState<ClientVM>(() => ({
    name: c?.name ?? '', nameAr: c?.nameAr ?? '', initials, type: c?.type ?? 'restaurant', currency: c?.currency ?? 'USD',
    address: c?.address ?? '', terms: c?.paymentTerms ?? '', limit: c?.creditLimit ? parseFloat(c.creditLimit) : 0,
    notesAr: c?.notes ?? '', notesEn: c?.notesEn ?? '',
    phones: toPhoneVMs(activePhones),
    preferred, outstandingBal, openInvoices, daysSinceOrder, avgDays,
    multiLocationEnabled: c?.multiLocationEnabled ?? false,
  }))

  const [editOpen, setEditOpen] = useState(false)
  const [editSaving, setEditSaving] = useState(false)
  const [orderOpen, setOrderOpen] = useState(false)
  const [payModalOpen, setPayModalOpen] = useState(false)

  // Required-location audit, 2026-09 — same gating as NewOrder.tsx's
  // showLocationSelector: shown (and required) only once this client is
  // enabled for multiple locations AND has at least one active one.
  const showOrderLocationSelector = client.multiLocationEnabled && activeOrderLocations.length > 0
  const orderLocationRequiredBlocked = showOrderLocationSelector && !orderLocationId
  // A location belongs to ONE specific client (never global) — start every
  // fresh "New order" modal open with no location pre-picked, same as
  // NewOrder.tsx resetting on client switch.
  useEffect(() => { if (orderOpen) setOrderLocationId('') }, [orderOpen])

  const [editForm, setEditForm] = useState({ ...client })
  const [orderLines, setOrderLines] = useState([{ id: _olid++, bag: '', char: 'BBQ Hardwood · A', qty: 0, price: 0 }])
  const [payDate, setPayDate] = useState(toDateOnlyString(new Date()))
  const [payMethod, setPayMethod] = useState('cash')
  const [payAmt, setPayAmt] = useState('')
  const [payNote, setPayNote] = useState('')
  const [payReceiverId, setPayReceiverId] = useState('')

  // Sub-view local filters.
  const [ordStatus, setOrdStatus] = useState('all')
  const [ordQ, setOrdQ] = useState('')
  const [stmtType, setStmtType] = useState<'all' | 'debit' | 'credit'>('all')
  const [stmtQ, setStmtQ] = useState('')

  // Sort state for Orders/Statement — invoiceSort/paymentSort are declared
  // earlier (before their query hooks; see the block above ordersQ/paymentsQ)
  // since those two need to feed the backend's sortBy/sortOrder directly.
  // Orders/Statement sort the already-fully-loaded in-memory array
  // client-side instead (Orders fetches up to 200 rows in one shot;
  // Statement's LEDGER is the full unpaginated ledger) — safe and correct
  // since every matching row is already on the client.
  type OrderSortKey = 'date' | 'kg' | 'price'
  type StmtSortKey = 'date' | 'debit' | 'credit' | 'balance'
  const [orderSort, setOrderSort] = useState<{ key: OrderSortKey; order: 'asc' | 'desc' } | null>(null)
  const [stmtSort, setStmtSort] = useState<{ key: StmtSortKey; order: 'asc' | 'desc' } | null>(null)

  const [toast, setToast] = useState('')
  const toastTimer = useRef<ReturnType<typeof setTimeout>>()

  // Print / Export PDF / Share all open ONE dialog (language + action +
  // contact) — nothing is remembered between opens (owner requirement).
  const [stmtDialogOpen, setStmtDialogOpen] = useState(false)
  // Row-level document dialogs: the invoice / order whose print+share dialog is open.
  const [invoiceDialog, setInvoiceDialog] = useState<{ id: string; displayId?: string | null } | null>(null)
  const [receiptDialogOrderId, setReceiptDialogOrderId] = useState<string | null>(null)
  // The column-selection modal itself owns the in-flight/disabled UX for
  // each export now (see useExportColumnsModal below), so a per-export
  // "am I currently exporting" flag on the trigger button is no longer
  // needed — the trigger just opens the modal synchronously.
  const { openExportModal, exportColumnsModal } = useExportColumnsModal()

  // Resync the editable view-model once the API client arrives.
  useEffect(() => {
    if (!c) return
    setClient({
      name: c.name, nameAr: c.nameAr ?? '', initials, type: c.type, currency: c.currency,
      address: c.address ?? '', terms: c.paymentTerms ?? '', limit: c.creditLimit ? parseFloat(c.creditLimit) : 0,
      notesAr: c.notes ?? '', notesEn: c.notesEn ?? '',
      phones: toPhoneVMs(c.phones),
      preferred, outstandingBal, openInvoices, daysSinceOrder, avgDays,
      multiLocationEnabled: c.multiLocationEnabled,
    })
    // openInvoices is now ledger-derived (unbounded per-client), so resync on
    // ledger entry count rather than the paginated invoice page's row count.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c?.id, c?.updatedAt, ledgerQ.data?.entries?.length ?? 0])

  // Sum per-line amounts rounded to cents first, avoiding float accumulation drift.
  const orderSub = orderLines.reduce((s, l) => s + Math.round(l.qty * l.price * 100), 0) / 100
  const orderVat = roundDp(orderSub * 0.11, 2)

  function showToast(msg: string) {
    setToast(msg)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(''), 2400)
  }

  /* ── Excel export (per section) ── */
  function exportOrders() {
    if (filteredOrders.length === 0) { showToast('Nothing to export'); return }
    const columns: ExcelColumn<(typeof filteredOrders)[number]>[] = [
      { key: 'date', header: 'Date', headerAr: docT('ar', 'common.date'), type: 'date', value: o => o.rawDate ? new Date(o.rawDate) : null },
      { key: 'orderNo', header: 'Order #', headerAr: docT('ar', 'excel.col.orderNo'), value: o => o.displayId },
      { key: 'type', header: 'Type', headerAr: docT('ar', 'common.type'), value: o => o.isBag ? 'Bag' : 'KG' },
      { key: 'charcoal', header: 'Charcoal', headerAr: docT('ar', 'report.col.charcoal'), value: o => o.char },
      { key: 'weight', header: 'Weight', headerAr: docT('ar', 'excel.col.weight'), value: o => o.items },
      { key: 'price', header: 'Price/bag', headerAr: docT('ar', 'excel.col.pricePerBag'), type: 'currency', value: o => o.total },
      { key: 'status', header: 'Status', headerAr: docT('ar', 'common.status'), value: o => o.status },
    ]
    openExportModal({
      title: 'Orders', subtitle: client.name, columns,
      onExport: async (selectedColumns, lang) => {
        await exportExcel({
          filename: `${cid}-orders`, sheetName: 'Orders', title: `Orders — ${client.name}`,
          columns: selectedColumns, lang, rows: filteredOrders,
        })
        showToast(`Exported ${filteredOrders.length} rows`)
      },
    })
  }
  // The on-screen table is paginated (20/page) — export must cover the
  // client's FULL invoice history, so it fetches its own pages directly
  // (limit:100 per request) rather than reading the capped table state.
  const EXPORT_PAGE_SIZE = 100
  function exportInvoices() {
    // Column definitions never depend on the fetched rows, so the picker can
    // open immediately — the full-history page-fetch loop only runs once the
    // user actually confirms, so Cancel costs nothing.
    const columns: ExcelColumn<Invoice>[] = [
      { key: 'issued', header: 'Issued', headerAr: docT('ar', 'excel.col.issued'), type: 'date', value: inv => new Date(inv.issuedAt ?? inv.createdAt) },
      { key: 'invoiceNo', header: 'Invoice #', headerAr: docT('ar', 'excel.col.invoiceNo'), value: inv => inv.displayId ?? inv.id.slice(0, 8).toUpperCase() },
      { key: 'fromOrder', header: 'From Order', headerAr: docT('ar', 'excel.col.fromOrder'), value: inv => inv.orderId ? (orderDisplayById.get(inv.orderId) ?? inv.orderId) : null },
      { key: 'amount', header: 'Amount', headerAr: docT('ar', 'common.amount'), type: 'currency', value: inv => parseFloat(inv.total), total: 'sum' },
      { key: 'paid', header: 'Paid', headerAr: docT('ar', 'common.paid'), type: 'currency', value: inv => parseFloat(inv.paidAmount), total: 'sum' },
      { key: 'due', header: 'Due', headerAr: docT('ar', 'invoice.due'), type: 'currency', value: inv => parseFloat(inv.total) - parseFloat(inv.paidAmount), total: 'sum' },
      { key: 'status', header: 'Status', headerAr: docT('ar', 'common.status'), value: inv => inv.status },
    ]
    openExportModal({
      title: 'Invoices', subtitle: client.name, columns,
      onExport: async (selectedColumns, lang) => {
        try {
          let all: Invoice[] = []
          let fetchPage = 1
          let total = Infinity
          while (all.length < total) {
            const res = await api.get<PaginatedResponse<Invoice>>('/invoices', {
              params: { clientId: cid, page: fetchPage, limit: EXPORT_PAGE_SIZE },
            })
            const { data, total: resTotal } = res.data
            total = resTotal
            if (data.length === 0) break
            all = all.concat(data)
            if (all.length >= total) break
            fetchPage++
          }
          if (all.length === 0) { showToast('Nothing to export'); return }
          await exportExcel({
            filename: `${cid}-invoices`, sheetName: 'Invoices', title: `Invoices — ${client.name}`,
            columns: selectedColumns, lang, rows: all,
          })
          showToast(`Exported ${all.length} rows`)
        } catch (e) {
          console.error('Failed to export invoices:', e)
          showToast('Failed to export invoices')
        }
      },
    })
  }
  // The on-screen table is paginated (20/page) — export must cover the
  // client's FULL warehouse-sales history, so it fetches its own pages
  // directly (limit:100 per request) rather than reading the capped table
  // state. Mirrors exportInvoices()'s page-loop exactly.
  interface WarehouseExportRow {
    date: Date | null; bagType: string; charcoal: string
    qty: number | null; kg: number | null; amount: number; loggedBy: string
  }
  function exportWarehouse() {
    const columns: ExcelColumn<WarehouseExportRow>[] = [
      { key: 'date', header: 'Date', headerAr: docT('ar', 'common.date'), type: 'date', value: r => r.date },
      { key: 'bagType', header: 'Bag type', headerAr: docT('ar', 'excel.col.bagType'), value: r => r.bagType },
      { key: 'charcoal', header: 'Charcoal', headerAr: docT('ar', 'report.col.charcoal'), value: r => r.charcoal },
      { key: 'qty', header: 'Qty', headerAr: docT('ar', 'common.quantity'), type: 'number', value: r => r.qty },
      { key: 'kg', header: 'Kg sold', headerAr: docT('ar', 'excel.col.kgSold'), type: 'number', decimals: 2, value: r => r.kg },
      { key: 'amount', header: 'Amount', headerAr: docT('ar', 'common.amount'), type: 'currency', value: r => r.amount, total: 'sum' },
      { key: 'loggedBy', header: 'Logged by', headerAr: docT('ar', 'excel.col.loggedBy'), value: r => r.loggedBy },
    ]
    openExportModal({
      title: 'Warehouse sales', subtitle: client.name, columns,
      onExport: async (selectedColumns, lang) => {
        try {
          // One row per GROUPED sale (forensic audit, 2026-08-28) — /stock-exits
          // is raw, one row per StockExit; /stock-exits/grouped collapses a
          // multi-lot sale's rows into one, exactly like the on-screen WAREHOUSE
          // table above, so a multi-lot sale is never exported as several rows.
          let all: any[] = []
          let fetchPage = 1
          let total = Infinity
          while (all.length < total) {
            const res = await api.get<{ data: any[]; total: number }>('/stock-exits/grouped', {
              params: { clientId: cid, page: fetchPage, limit: EXPORT_PAGE_SIZE },
            })
            const { data, total: resTotal } = res.data
            total = resTotal
            if (data.length === 0) break
            all = all.concat(data)
            if (all.length >= total) break
            fetchPage++
          }
          if (all.length === 0) { showToast('Nothing to export'); return }
          const exportRows: WarehouseExportRow[] = all.map(row => {
            const lines: any[] = row.lines ?? []
            const multi = lines.length > 1
            const uniformBagType = !multi ? lines[0] : (lines.every((l: any) => l.bagTypeId === lines[0]?.bagTypeId) ? lines[0] : null)
            const uniformCharcoal = !multi ? lines[0] : (lines.every((l: any) => l.charcoalType === lines[0]?.charcoalType && l.grade === lines[0]?.grade) ? lines[0] : null)
            const isRaw = !multi && lines[0]?.saleUnit === 'KG'
            return {
              date: row.date ? new Date(row.date) : null,
              bagType: multi ? `${lines.length} items` : isRaw ? 'By kg' : (uniformBagType?.bagTypeName ?? '—'),
              charcoal: uniformCharcoal?.charcoalType ? `${uniformCharcoal.charcoalType} · Grade ${uniformCharcoal.grade}` : (multi ? 'Mixed' : '—'),
              qty: row.totalQtyBags > 0 ? row.totalQtyBags : null,
              kg: parseFloat(row.totalKg ?? '0') || null,
              amount: groupAmountUsd(row) ?? 0,
              loggedBy: row.loggedBy?.name ?? '—',
            }
          })
          await exportExcel({
            filename: `${cid}-warehouse`, sheetName: 'Warehouse', title: `Warehouse sales — ${client.name}`,
            columns: selectedColumns, lang, rows: exportRows,
          })
          showToast(`Exported ${exportRows.length} rows`)
        } catch (e) {
          console.error('Failed to export warehouse sales:', e)
          showToast('Failed to export warehouse sales')
        }
      },
    })
  }
  // The on-screen table is paginated (20/page) — export must cover the
  // client's FULL payment history, so it fetches its own pages directly
  // (limit:100 per request) rather than reading the capped table state.
  // Mirrors exportInvoices()'s / exportWarehouse()'s page-loop exactly.
  function exportPayments() {
    const columns: ExcelColumn<any>[] = [
      { key: 'receiptNo', header: 'Receipt #', headerAr: docT('ar', 'excel.col.receiptNo'), value: p => p.displayId ?? p.id.slice(0, 8) },
      { key: 'date', header: 'Date', headerAr: docT('ar', 'common.date'), type: 'date', value: p => p.date ? new Date(p.date) : null },
      { key: 'method', header: 'Method', headerAr: docT('ar', 'common.method'), value: p => p.method },
      { key: 'invoice', header: 'Invoice', headerAr: docT('ar', 'excel.col.invoice'), value: p => p.invoiceId ? (p.invoice?.displayId ?? p.invoiceId) : null },
      { key: 'receivedBy', header: 'Received by', headerAr: docT('ar', 'excel.col.receivedBy'), value: p => p.receiver?.name ?? p.receiverName ?? '—' },
      // Deselected by default — the one free-text/optional field among all 7
      // exports' columns; every transactional column stays checked.
      { key: 'notes', header: 'Notes', headerAr: docT('ar', 'common.notes'), value: p => p.notes ?? null, defaultSelected: false },
      { key: 'amount', header: 'Amount', headerAr: docT('ar', 'common.amount'), type: 'currency', value: p => parseFloat(p.amount), total: 'sum' },
    ]
    openExportModal({
      title: 'Payments', subtitle: client.name, columns,
      onExport: async (selectedColumns, lang) => {
        try {
          let all: any[] = []
          let fetchPage = 1
          let total = Infinity
          while (all.length < total) {
            const res = await api.get<PaginatedResponse<any>>('/payments', {
              params: { clientId: cid, page: fetchPage, limit: EXPORT_PAGE_SIZE },
            })
            const { data, total: resTotal } = res.data
            total = resTotal
            if (data.length === 0) break
            all = all.concat(data)
            if (all.length >= total) break
            fetchPage++
          }
          if (all.length === 0) { showToast('Nothing to export'); return }
          await exportExcel({
            filename: `${cid}-payments`, sheetName: 'Payments', title: `Payments — ${client.name}`,
            columns: selectedColumns, lang, rows: all,
          })
          showToast(`Exported ${all.length} rows`)
        } catch (e) {
          console.error('Failed to export payments:', e)
          showToast('Failed to export payments')
        }
      },
    })
  }
  function exportStatement() {
    if (stmtFiltered.length === 0) { showToast('Nothing to export'); return }
    const stmtOpeningRawDate = stmtFiltered[0].rawDate ?? (LEDGER[0]?.rawDate ?? new Date().toISOString())
    type StmtRow = { rawDate: string; ref: string; desc: string; debit: number | null; credit: number | null; balance: number; fill: string | null }
    const rows: StmtRow[] = [
      { rawDate: stmtOpeningRawDate, ref: '', desc: 'Opening balance', debit: null, credit: null, balance: stmtOpening, fill: OPENING_COLOR.tint },
      ...stmtFiltered.map(e => ({ rawDate: e.rawDate, ref: e.ref, desc: e.desc, debit: e.debit || null, credit: e.credit || null, balance: e.balance, fill: statementRowColor(e)?.tint ?? null })),
    ]
    const columns: ExcelColumn<StmtRow>[] = [
      { key: 'date', header: 'Date', headerAr: docT('ar', 'common.date'), type: 'date', value: r => new Date(r.rawDate) },
      { key: 'ref', header: 'Ref', headerAr: docT('ar', 'excel.col.ref'), value: r => r.ref || null },
      { key: 'desc', header: 'Description', headerAr: docT('ar', 'common.description'), value: r => r.desc },
      { key: 'debit', header: 'Debit', headerAr: docT('ar', 'statement.col.debit'), type: 'currency', value: r => r.debit, total: 'sum' },
      { key: 'credit', header: 'Credit', headerAr: docT('ar', 'statement.col.credit'), type: 'currency', value: r => r.credit, total: 'sum' },
      // 'last', not 'sum' — every row's balance is already the running
      // balance as of that row (from the ledger's authoritative
      // runningBalance), so the Total row should show the final row's
      // balance, not Σ(all balances).
      { key: 'balance', header: 'Balance', headerAr: docT('ar', 'statement.col.balance'), type: 'currency', value: r => r.balance, total: 'last' },
    ]
    openExportModal({
      title: 'Client Statement', subtitle: client.name, columns,
      onExport: async (selectedColumns, lang) => {
        await exportExcel({
          filename: `${cid}-statement`, sheetName: 'Statement', title: `Client Statement — ${client.name}`,
          columns: selectedColumns, lang, rows, emphasizeRowIndexes: [0], rowFill: r => r.fill,
        })
        showToast(`Exported ${stmtFiltered.length} rows`)
      },
    })
  }

  // Shared by Print, Download PDF and Share (all via StatementActionDialog) so they always render the exact same document from the exact
  // same stmtFiltered/stmtOpening/stmtDebit/stmtCredit/stmtClosing figures
  // already shown on screen and in exportStatement()'s Excel export — no
  // second accounting calculation, no drift between the three actions.
  //
  // Exception: the PDF always lists EVERY row of the selected period
  // (STMT_LEDGER), ignoring the on-screen Debit/Credit/search display
  // filters. Those filters hide rows, but the server's closing balance always
  // covers the whole period — a filtered PDF would show
  // Opening + Debit − Credit ≠ Closing on a customer-facing document.
  function statementPdfConfig(): StatementPdfConfig {
    const primaryPhone = client.phones.find(p => p.active)?.number ?? client.phones[0]?.number ?? null
    const pdfRows = STMT_LEDGER
    return {
      client: {
        name: client.name,
        nameAr: client.nameAr || null,
        // Multi-location clients: every active location's address, one per line.
        address: clientDocumentAddress(client.address, clientLocations, client.multiLocationEnabled),
        phone: primaryPhone,
        currency: client.currency,
      },
      // The selected statement period — last 20 days by default, or the
      // full range when "All time"/"Custom" is chosen (falls back to the
      // actual first/last row date so the PDF never shows a bare "—" for a
      // statement that plainly does cover real dates).
      from: stmtDateFrom ? new Date(stmtDateFrom).toISOString() : (pdfRows[0]?.rawDate ?? null),
      to: stmtDateTo ? new Date(stmtDateTo).toISOString() : (pdfRows[pdfRows.length - 1]?.rawDate ?? null),
      rows: pdfRows.map(e => ({ ref: e.ref, rawDate: e.rawDate, desc: e.desc, debit: e.debit, credit: e.credit, balance: e.balance, color: statementRowColor(e) })),
      legend: statementLegend(pdfRows),
      openingBalance: stmtOpening,
      periodDebitTotal: pdfRows.reduce((s, e) => s + e.debit, 0),
      periodCreditTotal: pdfRows.reduce((s, e) => s + e.credit, 0),
      closingBalance: stmtClosing,
      // Lets the Arabic PDF show the branch on its own line (exact name match only).
      locationNames: clientLocations.map(l => l.name),
    }
  }

  function openEditModal() {
    setEditForm({ ...client, phones: client.phones.map(p => ({ ...p })) })
    setEditOpen(true)
  }

  // ── Client Locations (forensic audit, 2026-08-31) ─────────────────────────
  // Provenance for normal Orders only — see useClientLocations()'s doc
  // comment. Toggling the switch, adding, editing, and deactivating all
  // persist immediately (no diff-on-save, unlike the phones editor above) —
  // each is its own small, independent mutation.
  function toggleMultiLocation(enabled: boolean) {
    updateClient.mutate(
      { id: cid, body: { multiLocationEnabled: enabled } },
      { onError: (err: any) => window.alert(err?.error ?? 'Failed to update') },
    )
  }
  function openAddLocation() {
    setLocationModal({ id: null, name: '', address: '', phone: '', notes: '' })
  }
  function openEditLocation(loc: { id: string; name: string; address: string | null; phone: string | null; notes: string | null }) {
    setLocationModal({ id: loc.id, name: loc.name, address: loc.address ?? '', phone: loc.phone ?? '', notes: loc.notes ?? '' })
  }
  function saveLocation() {
    if (!locationModal || !locationModal.name.trim()) return
    const body = {
      name: locationModal.name.trim(),
      address: locationModal.address.trim() || undefined,
      phone: locationModal.phone.trim() || undefined,
      notes: locationModal.notes.trim() || undefined,
    }
    const onSuccess = () => setLocationModal(null)
    const onError = (err: any) => window.alert(err?.error ?? 'Failed to save location')
    if (locationModal.id) {
      updateLocation.mutate({ id: cid, locationId: locationModal.id, body }, { onSuccess, onError })
    } else {
      createLocation.mutate({ id: cid, body }, { onSuccess, onError })
    }
  }
  function toggleLocationActive(locationId: string, isActive: boolean) {
    updateLocation.mutate(
      { id: cid, locationId, body: { isActive } },
      { onError: (err: any) => window.alert(err?.error ?? 'Failed to update location') },
    )
  }

  function addPhoneInEditor() {
    setEditForm(f => ({ ...f, phones: [...f.phones, { number: '+961 ', label: 'mobile', meta: 'new', active: true, primary: false }] }))
  }
  function removePhoneInEditor(idx: number) {
    setEditForm(f => ({ ...f, phones: f.phones.filter((_, i) => i !== idx) }))
  }
  function updatePhoneField(idx: number, field: keyof Phone, val: string | boolean) {
    setEditForm(f => ({ ...f, phones: f.phones.map((p, i) => i === idx ? { ...p, [field]: val } : p) }))
  }
  function setPhoneStatus(idx: number, status: string) {
    setEditForm(f => ({
      ...f,
      phones: f.phones.map((p, i) => {
        if (status === 'primary' && i !== idx) return { ...p, primary: false, meta: p.primary ? `added ${new Date().getFullYear()}` : p.meta }
        if (i !== idx) return p
        if (status === 'primary') return { ...p, primary: true, active: true, meta: 'primary' }
        if (status === 'active') return { ...p, primary: false, active: true }
        return { ...p, primary: false, active: false, meta: `inactive · ${new Date().getFullYear()}` }
      })
    }))
  }

  // Persists the Edit modal to the real backend. nameAr/address/creditLimit/
  // notesEn now have real Client columns (migration add_client_profile_fields)
  // — previously these were pure local view-model fields that silently reset
  // to blank on the next refetch, which is exactly the "edit doesn't save"
  // bug this fixes. name/type/currency/paymentTerms/notes go through the same
  // PATCH /clients/:id useUpdateClient() already used correctly by
  // FillClientDetail.tsx. Phones are saved as one list via PUT
  // /clients/:id/phones (CONSTRAINT 14 — a removed number is kept server-side
  // as inactive, never deleted; edits, label changes and reactivation persist).
  async function saveEdit() {
    if (!cid || !editForm.name.trim()) return
    setEditSaving(true)
    try {
      await updateClient.mutateAsync({
        id: cid,
        body: {
          name: editForm.name.trim(),
          nameAr: editForm.nameAr.trim() || null,
          type: editForm.type as any,
          currency: editForm.currency as any,
          paymentTerms: editForm.terms.trim() || undefined,
          address: editForm.address.trim() || null,
          creditLimit: editForm.limit ? editForm.limit.toFixed(2) : null,
          notes: editForm.notesAr.trim() || undefined,
          notesEn: editForm.notesEn.trim() || null,
        },
      })

      // Phones: send the whole edited list in ONE request (PUT /clients/:id/phones).
      // It used to fire "add" and "deactivate" in parallel; both rewrote the
      // same JSON column, so one change was randomly lost (2026-11-10 bug).
      // The primary number goes first — "first active" is what every screen
      // shows. A row left at just the "+961 " prefix is an unused new row.
      const rows = editForm.phones.filter(p => p.number.replace(/\D/g, '').length > 3)
      const primaryIdx = rows.findIndex(p => p.primary && p.active)
      const ordered = primaryIdx > 0 ? [rows[primaryIdx], ...rows.filter((_, i) => i !== primaryIdx)] : rows
      const saved = await setPhones.mutateAsync({
        id: cid,
        phones: ordered.map(p => ({ number: p.number.trim(), label: p.label.trim() || 'mobile', isActive: p.active })),
      })

      const ini = editForm.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w: string) => w[0]).join('').toUpperCase()
      setClient({ ...editForm, initials: ini, phones: toPhoneVMs(saved.phones) })
      setEditOpen(false)
      showToast('Client info updated')
    } catch (e: any) {
      showToast(e?.error ?? 'Failed to update client')
    } finally {
      setEditSaving(false)
    }
  }

  function addOrderLine() {
    setOrderLines(prev => [...prev, { id: _olid++, bag: '', char: 'BBQ Hardwood · A', qty: 0, price: 0 }])
  }
  function removeOrderLine(lid: number) {
    if (orderLines.length === 1) return
    setOrderLines(prev => prev.filter(l => l.id !== lid))
  }
  function updateOrderLine(lid: number, field: string, val: string | number) {
    setOrderLines(prev => prev.map(l => {
      if (l.id !== lid) return l
      const updated = { ...l, [field]: val }
      if (field === 'bag' && defaultPriceByName[val as string]) updated.price = defaultPriceByName[val as string]
      return updated
    }))
  }

  function saveOrder(kind: string) {
    if (orderSub === 0) { showToast('Add at least one item'); return }
    const firstLine = orderLines.find(l => l.qty > 0)
    if (!firstLine) { showToast('Enter a quantity'); return }
    // Required-location audit, 2026-09 — UX mirror of the backend's
    // authoritative rule (OrdersService.create()); see
    // showOrderLocationSelector's own doc comment above.
    if (orderLocationRequiredBlocked) { showToast('Select a location for this client'); return }

    const [charType, grade] = firstLine.char.split(' · ')
    const bagType = bagTypesList.find(b => b.name.toLowerCase().includes(firstLine.bag.replace(' kg', 'kg').toLowerCase()) || b.nominalKg === firstLine.bag.replace(' kg', ''))
    const totalKg = orderLines.reduce((s, l) => {
      const bt = bagTypesList.find(b => b.name === l.bag || b.name.toLowerCase().includes(l.bag.replace(' kg', 'kg').toLowerCase()))
      return s + l.qty * parseFloat(bt?.nominalKg ?? l.bag.replace(' kg', ''))
    }, 0)

    createOrder.mutate(
      {
        clientId: cid,
        charcoalType: charType?.trim() ?? 'BBQ Hardwood',
        grade: grade?.trim() ?? 'A',
        totalKgRequested: totalKg.toFixed(3),
        bagTypeId: bagType?.id,
        pricePerBag: firstLine.price.toFixed(2),
        currency: (c?.currency ?? 'USD') as any,
        ...(orderLocationId ? { locationId: orderLocationId } : {}),
      },
      {
        onSuccess: () => {
          setOrderOpen(false)
          showToast(`Order ${kind === 'draft' ? 'saved as draft' : 'created'} — ${fmt(orderSub)}`)
          setOrderLines([{ id: _olid++, bag: '', char: 'BBQ Hardwood · A', qty: 0, price: 0 }])
        },
        onError: () => showToast('Failed to create order'),
      },
    )
  }

  function savePayment() {
    const amt = parseFloat(payAmt)
    if (!amt || amt <= 0) { showToast('Enter an amount'); return }
    // Only cash/whish/omt are offered here (the 3-option select below), and
    // all three are personal-custody methods — the backend rejects them with
    // no receiverId (RECEIVER_REQUIRED) anyway; this is just an honest
    // inline message instead of a round-trip 400. Never auto-select one.
    if (!payReceiverId) { showToast('Receiver is required.'); return }
    createPaymentM.mutate(
      {
        clientId: cid,
        amount: amt.toFixed(2),
        currency: c?.currency ?? 'USD',
        method: (payMethod as any),
        date: payDate,
        notes: payNote || null,
        receiverId: payReceiverId,
      },
      {
        onSuccess: () => {
          // No manual refetch() calls here — useCreatePayment()'s onSuccess
          // (src/hooks/usePayments.ts) already invalidates the client,
          // client-ledger, invoices, and payments query keys, and React
          // Query auto-refetches active queries on invalidation.
          setPayModalOpen(false)
          showToast(`Payment ${fmt(amt)} logged`)
          setPayAmt('')
          setPayNote('')
        },
        onError: (err: any) => showToast(err?.error ?? 'Failed to log payment'),
      }
    )
  }

  /* ── derived sub-view data ── */
  // totalCharged/totalPaid (ledger-derived, unbounded per client) are the
  // KPI source — NOT INVOICES.reduce(...), which would only cover the
  // current 20-row page.

  const filteredOrders = ORDERS.filter(o => {
    if (ordStatus !== 'all' && o.status !== ordStatus) return false
    if (ordQ && !(o.displayId + ' ' + o.char + ' ' + (o.supplier ?? '')).toLowerCase().includes(ordQ.toLowerCase())) return false
    return true
  })
  const ordDelivered = ORDERS.filter(o => o.status === 'delivered').length
  const ordDraft = ORDERS.filter(o => o.status === 'draft').length
  // Sorted separately from filteredOrders — exportOrders() reads
  // filteredOrders directly and must keep exporting the natural (API) order
  // regardless of how the on-screen table is currently sorted.
  const sortedOrders = orderSort ? [...filteredOrders].sort((a, b) => {
    const dir = orderSort.order === 'asc' ? 1 : -1
    if (orderSort.key === 'date') return dir * ((a.rawDate ? new Date(a.rawDate).getTime() : 0) - (b.rawDate ? new Date(b.rawDate).getTime() : 0))
    if (orderSort.key === 'kg') return dir * (a.kg - b.kg)
    return dir * (a.total - b.total)
  }) : filteredOrders

  // Complete-history totals — NOT WAREHOUSE.reduce(...), which would only
  // cover the current 20-row page. Sourced from the dedicated per-client
  // aggregate (see useClientWarehouseSummary).
  const warehousePurchasesCount = warehouseSummaryQ.data?.totalCount ?? 0
  const warehouseKg = parseFloat(warehouseSummaryQ.data?.totalKg ?? '0')
  const warehouseTotal = parseFloat(warehouseSummaryQ.data?.totalAmount ?? '0')

  // "Total received · all time" — NOT a sum over the paginated PAYMENTS page;
  // reuses totalPaid, already computed unbounded from ledgerQ above (same
  // number the Invoices/Statement tabs already show).
  const paymentsTotal = totalPaid
  let paymentsRun = 0
  const paymentsWithRun = PAYMENTS.map(p => { paymentsRun += p.amount; return { ...p, run: paymentsRun } })
  // "Last payment" — sourced from the full, unbounded, chronologically
  // ascending-sorted LEDGER (not the paginated PAYMENTS page), so this is
  // genuinely the most recent payment ever made, not just the oldest one on
  // the current page.
  const paymentLedgerEntries = LEDGER.filter(e => e.kind === 'payment')
  const lastPayment = paymentLedgerEntries.length
    ? { amount: paymentLedgerEntries[paymentLedgerEntries.length - 1].credit, date: paymentLedgerEntries[paymentLedgerEntries.length - 1].date }
    : null

  // Statement filtering — date range is already applied server-side (see
  // stmtLedgerQ above); type/search remain display-only filters over the
  // already period-scoped STMT_LEDGER, mirroring SupplierDetail.tsx's
  // Statement tab exactly.
  const stmtFiltered = STMT_LEDGER.filter(e => {
    if (stmtType === 'debit' && !e.debit) return false
    if (stmtType === 'credit' && !e.credit) return false
    if (stmtQ && !(e.desc + ' ' + e.ref).toLowerCase().includes(stmtQ.toLowerCase())) return false
    return true
  })
  const stmtDebit = stmtFiltered.reduce((s, e) => s + e.debit, 0)
  const stmtCredit = stmtFiltered.reduce((s, e) => s + e.credit, 0)
  // Server-computed opening/closing balance for the exact selected period —
  // never derived by walking a client-side array (see ReportsService.
  // getClientLedger()'s pre-period aggregate). Correct for an empty month
  // too: with no entries, `balance` still equals the carried-forward
  // opening balance, never a fake zero.
  const stmtOpening = parseFloat(stmtLedgerQ.data?.openingBalance ?? '0')
  const stmtClosing = parseFloat(stmtLedgerQ.data?.balance ?? String(stmtOpening))
  const stmtOpeningDate = statementMode === 'month' ? fmtDate(stmtDateFrom) : (stmtDateFrom ? fmtDate(stmtDateFrom) : '')
  const stmtPeriod = statementMode === 'last20' ? `${fmtDate(stmtDateFrom)} — ${fmtDate(stmtDateTo)}`
    : statementMode === 'all-time' ? 'All time'
    : statementMode === 'custom' ? (stmtDateFrom || stmtDateTo ? `${stmtDateFrom ? fmtDate(stmtDateFrom) : 'start'} — ${stmtDateTo ? fmtDate(stmtDateTo) : 'today'}` : 'Custom range')
    : statementMonthLabel
  // Table-display-only sort — stmtFiltered itself must stay chronological
  // (exportStatement()'s Excel export relies on stmtFiltered[0]/[length-1]
  // being the chronologically first/last row).
  const sortedStmtRows = stmtSort ? [...stmtFiltered].sort((a, b) => {
    const dir = stmtSort.order === 'asc' ? 1 : -1
    if (stmtSort.key === 'date') return dir * ((a.rawDate ? new Date(a.rawDate).getTime() : 0) - (b.rawDate ? new Date(b.rawDate).getTime() : 0))
    if (stmtSort.key === 'debit') return dir * (a.debit - b.debit)
    if (stmtSort.key === 'credit') return dir * (a.credit - b.credit)
    return dir * (a.balance - b.balance)
  }) : stmtFiltered
  const stmtLegend = statementLegend(stmtFiltered)
  const stmtFilterActive = stmtType !== 'all' || stmtQ
  function resetStmt() { setStmtType('all'); setStmtQ('') }

  const overdue = daysSinceOrder > avgDays

  if (clientQ.isLoading) {
    return (
      <>
        <Topbar title="Client" back={{ label: 'All clients', to: '/clients' }} />
        <div className="content">
          <div className="skeleton" style={{ width: '40%', height: 28, marginBottom: 16 }} />
          <div className="skeleton" style={{ width: '100%', height: 120, marginBottom: 14 }} />
          <div className="skeleton" style={{ width: '100%', height: 240 }} />
        </div>
      </>
    )
  }

  if (clientQ.isError || !c) {
    return (
      <>
        <Topbar title="Client" back={{ label: 'All clients', to: '/clients' }} />
        <div className="content">
          <div className="empty">
            Failed to load client.
            <div><button className="btn" style={{ marginTop: 10 }} onClick={() => clientQ.refetch()}>Retry</button></div>
          </div>
        </div>
      </>
    )
  }

  return (
    <>
      <Topbar
        title={client.name}
        back={view === 'detail'
          ? { label: 'All clients', to: '/clients' }
          : { label: 'Back to client', to: () => setView('detail') }}
      >
        {view === 'detail' ? (
          <>
            <button className="btn" onClick={openEditModal}>
              <i className="ti ti-edit" style={{ fontSize: 15 }} /> Edit
            </button>
            <button className="btn" onClick={() => navigate(`/orders/new?clientId=${cid}`)}>
              <i className="ti ti-plus" style={{ fontSize: 15 }} /> New order
            </button>
            <button className="btn" onClick={() => { setPayDate(toDateOnlyString(new Date())); setPayModalOpen(true) }}>
              <i className="ti ti-receipt" style={{ fontSize: 15 }} /> Log payment
            </button>
          </>
        ) : null}
      </Topbar>
      <div className="content">

        {/* ════════════ DETAIL HUB ════════════ */}
        {view === 'detail' && (
          <div className="fade-up">
            {/* HERO */}
            <div className="page-header">
              <div className="client-hero">
                <div className="client-mono">{client.initials}</div>
                <div>
                  <h1 style={{ fontSize: 22, fontWeight: 600, letterSpacing: -0.5 }}>{client.name}</h1>
                  {client.nameAr && <div style={{ fontFamily: "'Noto Sans Arabic',sans-serif", fontSize: 15, color: 'var(--text2)', marginTop: 2 }}>{client.nameAr}</div>}
                  <div className="page-header-meta">
                    <span className="badge badge-green">{client.type}</span>
                    <span className="badge badge-gray">{client.currency}</span>
                    {client.address && <span className="meta-row"><i className="ti ti-map-pin" /> {client.address}</span>}
                    <span className="meta-row"><i className="ti ti-calendar" /> client since {fmtDate(c.createdAt)}</span>
                    {avgDays > 0 && <span className="meta-row"><i className="ti ti-clock" /> avg {avgDays}d between orders</span>}
                  </div>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 10 }}>
                <div className="kpi-tile amber" style={{ minWidth: 160 }}>
                  <div className="kpi-tile-label">Outstanding balance</div>
                  <div className="kpi-tile-value">{fmt(parseFloat(ledgerQ.data?.balance ?? String(outstandingBal)))}</div>
                  <div className="kpi-tile-sub">{openInvoices} open invoices</div>
                </div>
                <div className={`kpi-tile ${overdue ? 'red' : ''}`} style={{ minWidth: 160 }}>
                  <div className="kpi-tile-label">Days since last order</div>
                  <div className="kpi-tile-value">{daysSinceOrder}</div>
                  <div className="kpi-tile-sub">{overdue ? `+${daysSinceOrder - avgDays} vs avg · OVERDUE` : 'on track'}</div>
                </div>
              </div>
            </div>

            {/* QUICK ACTIONS */}
            <div className="sec-label">Quick actions</div>
            <div className="action-bar">
              <button className="action-card" onClick={() => setOrderOpen(true)}>
                <div className="action-ic green"><i className="ti ti-file-invoice" /></div>
                <div className="action-tx"><span className="t">Make invoice</span><span className="s">issue a new charge</span></div>
              </button>
              <button className="action-card" onClick={() => { setPayDate(toDateOnlyString(new Date())); setPayModalOpen(true) }}>
                <div className="action-ic dark"><i className="ti ti-receipt" /></div>
                <div className="action-tx"><span className="t">Make payment</span><span className="s">log money received</span></div>
              </button>
            </div>

            {/* RECORDS */}
            <div className="sec-label">Records</div>
            <div className="action-bar">
              <button className="action-card" onClick={openStatement}>
                <div className="action-ic amber"><i className="ti ti-table" /></div>
                <div className="action-tx"><span className="t">Statement of account</span><span className="s">debit · credit · balance</span></div>
                <i className="ti ti-chevron-right chev" />
              </button>
              <button className="action-card" onClick={() => setView('orders')}>
                <div className="action-ic amber"><i className="ti ti-file-invoice" /></div>
                <div className="action-tx"><span className="t">Order history</span><span className="s">{ORDERS.length} orders</span></div>
                <i className="ti ti-chevron-right chev" />
              </button>
              <button className="action-card" onClick={() => setView('invoices')}>
                <div className="action-ic green"><i className="ti ti-receipt-2" /></div>
                <div className="action-tx"><span className="t">Invoices</span><span className="s">{invoiceTotal} issued</span></div>
                <i className="ti ti-chevron-right chev" />
              </button>
              <button className="action-card" onClick={() => setView('warehouse')}>
                <div className="action-ic dark"><i className="ti ti-building-warehouse" /></div>
                <div className="action-tx"><span className="t">Warehouse sales</span><span className="s">{warehousePurchasesCount} purchases</span></div>
                <i className="ti ti-chevron-right chev" />
              </button>
              <button className="action-card" onClick={() => setView('payments')}>
                <div className="action-ic blue"><i className="ti ti-cash" /></div>
                <div className="action-tx"><span className="t">All payments</span><span className="s">{paymentCount} on record</span></div>
                <i className="ti ti-chevron-right chev" />
              </button>
            </div>

            <div className="stack-on-phone" style={{ display: 'grid', gridTemplateColumns: '1.6fr 1fr', gap: 14 }}>
              {/* LEFT — Account activity chart */}
              <div className="stack">
                <div className="card">
                  <div className="card-head">
                    <div className="card-title"><i className="ti ti-chart-bar" /> Account activity</div>
                    <span style={{ fontSize: 11, color: 'var(--text3)', fontFamily: "'IBM Plex Mono',monospace" }}>{client.currency} · cumulative</span>
                  </div>
                  {ledgerQ.isLoading
                    ? <div className="empty" style={{ padding: '48px 18px' }}>Loading…</div>
                    : <AccountChart pts={chartPts} totalCharged={totalCharged} totalPaid={totalPaid} outstanding={totalCharged - totalPaid} />}
                </div>
              </div>

              {/* RIGHT — phones / preferred / terms */}
              <div className="stack">
                <div className="card">
                  <div className="card-head">
                    <div className="card-title"><i className="ti ti-phone" /> Phone numbers
                      <span style={{ fontSize: 11, color: 'var(--text3)', marginLeft: 6, fontFamily: "'IBM Plex Mono',monospace" }}>{client.phones.length} numbers</span>
                    </div>
                    <button className="card-action" onClick={openEditModal}><i className="ti ti-pencil" style={{ fontSize: 13 }} /> Manage</button>
                  </div>
                  {client.phones.length === 0 && <div className="pref-empty">No phone numbers recorded</div>}
                  {client.phones.map((p, i) => (
                    <div className={`phone-row ${p.active ? '' : 'inactive'}`} key={i}>
                      <div className={`phone-dot ${p.active ? '' : 'inactive'}`} />
                      <div style={{ minWidth: 0 }}>
                        <div className="phone-number">{p.number}</div>
                        <div className="phone-label">{p.label}</div>
                      </div>
                      <div className="phone-meta">{p.meta}</div>
                      <div className="row-actions">
                        <a className="icon-btn" href={`tel:${p.number.replace(/\s/g, '')}`} title="Call"><i className="ti ti-phone" /></a>
                        <a className="icon-btn" href={`https://wa.me/${toWhatsAppDigits(p.number)}`} target="_blank" rel="noreferrer" title="WhatsApp"><i className="ti ti-brand-whatsapp" /></a>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Client Locations (forensic audit, 2026-08-31) — provenance for
                    normal Orders only. The client's balance above stays the ONE
                    total for the whole client, regardless of how many locations
                    it has — never a fake per-location balance here. */}
                <div className="card">
                  <div className="card-head">
                    <div className="card-title"><i className="ti ti-map-pin" /> Locations
                      {client.multiLocationEnabled && (
                        <span style={{ fontSize: 11, color: 'var(--text3)', marginLeft: 6, fontFamily: "'IBM Plex Mono',monospace" }}>{clientLocations.length}</span>
                      )}
                    </div>
                    {client.multiLocationEnabled && (
                      <button className="card-action" onClick={openAddLocation}><i className="ti ti-plus" style={{ fontSize: 13 }} /> Add Location</button>
                    )}
                  </div>
                  {!client.multiLocationEnabled ? (
                    <div style={{ padding: '14px 18px' }}>
                      <div className="pref-empty" style={{ marginBottom: 10 }}>
                        This client uses a single location. Enable multiple locations to track branches (e.g. Hamra, Jounieh) on orders — the client keeps ONE shared balance either way.
                      </div>
                      <button className="btn" onClick={() => toggleMultiLocation(true)} disabled={updateClient.isPending}>
                        Enable multiple locations
                      </button>
                    </div>
                  ) : (
                    <>
                      {locationsQ.isLoading && <div className="pref-empty">Loading…</div>}
                      {!locationsQ.isLoading && clientLocations.length === 0 && (
                        <div className="pref-empty">No locations yet — use "Add Location" above.</div>
                      )}
                      {clientLocations.map(loc => (
                        <div className={`phone-row ${loc.isActive ? '' : 'inactive'}`} key={loc.id}>
                          <div className={`phone-dot ${loc.isActive ? '' : 'inactive'}`} />
                          <div style={{ minWidth: 0 }}>
                            <div className="phone-number">{loc.name}</div>
                            <div className="phone-label">{loc.address || (loc.isActive ? 'active' : 'deactivated')}</div>
                          </div>
                          <div className="row-actions">
                            <button className="icon-btn" title="Edit" onClick={() => openEditLocation(loc)}><i className="ti ti-pencil" /></button>
                            {loc.isActive ? (
                              <button className="icon-btn" title="Deactivate" onClick={() => toggleLocationActive(loc.id, false)}><i className="ti ti-eye-off" /></button>
                            ) : (
                              <button className="icon-btn" title="Reactivate" onClick={() => toggleLocationActive(loc.id, true)}><i className="ti ti-eye" /></button>
                            )}
                          </div>
                        </div>
                      ))}
                      <div style={{ padding: '10px 18px' }}>
                        <button className="btn" style={{ fontSize: 12 }} onClick={() => toggleMultiLocation(false)} disabled={updateClient.isPending}>
                          Disable multiple locations
                        </button>
                      </div>
                    </>
                  )}
                </div>

                <div className="card">
                  <div className="card-head">
                    <div className="card-title"><i className="ti ti-star" /> Preferred charcoal</div>
                  </div>
                  {client.preferred.length ? (
                    <div className="pref-chips">
                      {client.preferred.map(p => {
                        const [type, grade] = p.split(' · ')
                        return <span className="pref-chip" key={p}>{type}<span className="grade">{grade}</span></span>
                      })}
                    </div>
                  ) : <div className="pref-empty">No preferences recorded</div>}
                </div>

                <div className="card">
                  <div className="card-head">
                    <div className="card-title"><i className="ti ti-clipboard-text" /> Terms &amp; notes</div>
                    <button className="card-action" onClick={openEditModal}>Edit</button>
                  </div>
                  <div style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13 }}>
                    <div>
                      <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: "'IBM Plex Mono',monospace", textTransform: 'uppercase', letterSpacing: '0.6px', marginBottom: 3 }}>Payment terms</div>
                      <div>{client.terms || <span style={{ color: 'var(--text3)' }}>Not set</span>}</div>
                    </div>
                    <div>
                      <div style={{ fontSize: 11, color: 'var(--text3)', fontFamily: "'IBM Plex Mono',monospace", textTransform: 'uppercase', letterSpacing: '0.6px', marginBottom: 3 }}>Notes</div>
                      {client.notesAr && <div style={{ fontFamily: "'Noto Sans Arabic',sans-serif", direction: 'rtl', fontSize: 13.5 }}>{client.notesAr}</div>}
                      {client.notesEn && <div style={{ color: 'var(--text3)', fontStyle: 'italic', marginTop: 4, fontSize: 12.5 }}>{client.notesEn}</div>}
                      {!client.notesAr && !client.notesEn && <div style={{ color: 'var(--text3)' }}>No notes</div>}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ════════════ ORDER HISTORY ════════════ */}
        {view === 'orders' && (
          <div className="fade-up">
            <div className="view-head">
              <div>
                <div className="view-title">Order history</div>
                <div className="view-sub">
                  <span className="meta-row"><i className="ti ti-user" /> {client.name}</span>
                  <span className="meta-row"><i className="ti ti-file-invoice" /> {ORDERS.length} orders</span>
                </div>
              </div>
              <div className="stmt-actions">
                <button className="btn" onClick={() => navigate(`/orders/new?clientId=${cid}`)}><i className="ti ti-plus" style={{ fontSize: 15 }} /> New order</button>
                <button className="btn-export" onClick={exportOrders}><i className="ti ti-table-export" /> Export Excel</button>
              </div>
            </div>

            <div className="stmt-summary" style={{ gridTemplateColumns: 'repeat(3,1fr)' }}>
              <div className="stmt-cell"><div className="l">Total orders</div><div className="v">{ORDERS.length}</div><div className="s">all time</div></div>
              <div className="stmt-cell"><div className="l">Delivered</div><div className="v green">{ordDelivered}</div><div className="s">completed</div></div>
              <div className="stmt-cell"><div className="l">Draft</div><div className="v amber">{ordDraft}</div><div className="s">not yet delivered</div></div>
            </div>

            <div className="filter-row">
              <div className="filter-search">
                <i className="ti ti-search" />
                <input placeholder="Search order or charcoal…" value={ordQ} onChange={e => setOrdQ(e.target.value)} />
              </div>
              <div className="seg">
                {[['all', 'All'], ['confirmed', 'Confirmed'], ['partially_delivered', 'In delivery'], ['delivered', 'Delivered'], ['invoiced', 'Invoiced'], ['paid', 'Paid'], ['draft', 'Draft'], ['returned', 'Returned']].map(([k, lbl]) => (
                  <div key={k} className={`seg-opt ${ordStatus === k ? 'sel' : ''}`} onClick={() => setOrdStatus(k)}>{lbl}</div>
                ))}
              </div>
            </div>

            <div className="card">
              <div className="table-scroll">
                <table className="data-table flex-cards cdo-cards">
                  <thead><tr>
                    <SortHeader label="Date" sortKey="date" sort={orderSort} onSort={k => toggleSort(orderSort, setOrderSort, k)} width={120} />
                    <th>Order</th><th style={{ width: 60 }}>Type</th>
                    <SortHeader label="Weight" sortKey="kg" sort={orderSort} onSort={k => toggleSort(orderSort, setOrderSort, k)} />
                    <SortHeader label="Price/bag" sortKey="price" sort={orderSort} onSort={k => toggleSort(orderSort, setOrderSort, k)} width={100} align="right" />
                    <th style={{ width: 90 }}>Status</th><th className="right" style={{ width: 90 }}>Actions</th>
                  </tr></thead>
                  <tbody>
                    {ordersQ.isLoading && <tr><td colSpan={7} className="empty">Loading…</td></tr>}
                    {!ordersQ.isLoading && sortedOrders.length === 0 && <tr><td colSpan={7} className="empty">No orders match this filter</td></tr>}
                    {sortedOrders.map(o => (
                      <tr key={o.id} style={{ cursor: 'pointer' }} onClick={() => navigate('/orders/' + o.id)}>
                        <td style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 12.5 }}>{o.date}</td>
                        <td>
                          <div style={{ fontWeight: 500, fontFamily: "'IBM Plex Mono',monospace", fontSize: 12 }} title={o.id}>{o.displayId}</div>
                          <div style={{ fontSize: 11, color: 'var(--text3)' }}>
                            {o.char}{o.supplier ? ` · ${o.supplier}` : ''}{o.bagTypeName ? ` · ${o.bagTypeName}` : ''}
                          </div>
                        </td>
                        <td><span className={`badge ${o.isBag ? 'badge-blue' : 'badge-amber'}`}>{o.isBag ? 'Bag' : 'KG'}</span></td>
                        <td style={{ fontSize: 12.5, color: 'var(--text2)' }}>{o.items}</td>
                        <td className="num" style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 12.5 }}>${o.total.toFixed(2)}</td>
                        <td>{statusBadge(o.status)}</td>
                        <td>
                          <div className="row-actions" onClick={e => e.stopPropagation()}>
                            <button className="icon-btn" title="View" onClick={() => navigate('/orders/' + o.id)}><i className="ti ti-arrow-up-right" /></button>
                            <button className="icon-btn" title="Print / share delivery receipt" aria-label="Print or share delivery receipt" onClick={() => setReceiptDialogOrderId(o.id)}><i className="ti ti-printer" /></button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ════════════ INVOICES ════════════ */}
        {view === 'invoices' && (
          <div className="fade-up">
            <div className="view-head">
              <div>
                <div className="view-title">Invoices</div>
                <div className="view-sub">
                  <span className="meta-row"><i className="ti ti-user" /> {client.name}</span>
                  <span className="meta-row"><i className="ti ti-receipt-2" /> {invoiceTotal} issued</span>
                </div>
              </div>
              <div className="stmt-actions">
                <button className="btn" onClick={() => setOrderOpen(true)}><i className="ti ti-plus" style={{ fontSize: 15 }} /> Make invoice</button>
                <button className="btn-export" onClick={exportInvoices}><i className="ti ti-table-export" /> Export Excel</button>
              </div>
            </div>

            <div className="stmt-summary" style={{ gridTemplateColumns: 'repeat(4,1fr)' }}>
              <div className="stmt-cell"><div className="l">Issued</div><div className="v">{invoiceTotal}</div><div className="s">invoices</div></div>
              <div className="stmt-cell"><div className="l">Total billed</div><div className="v amber">{fmt(totalCharged)}</div><div className="s">all time</div></div>
              <div className="stmt-cell"><div className="l">Total paid</div><div className="v green">{fmt(totalPaid)}</div><div className="s">collected</div></div>
              <div className="stmt-cell"><div className="l">Outstanding</div><div className="v">{openInvoices > 0 ? <span style={{ color: 'var(--accent2)' }}>{fmt(totalCharged - totalPaid)}</span> : fmt(0)}</div><div className="s">{openInvoices} open</div></div>
            </div>

            <div className="card">
              <div className="table-scroll">
                <table className="data-table flex-cards cdi-cards">
                  <thead><tr>
                    <SortHeader label="Issued" sortKey="date" sort={invoiceSort} onSort={k => toggleSort(invoiceSort, setInvoiceSort, k)} width={120} />
                    <th>Invoice</th>
                    <SortHeader label="Amount" sortKey="amount" sort={invoiceSort} onSort={k => toggleSort(invoiceSort, setInvoiceSort, k)} width={100} align="right" />
                    <SortHeader label="Paid" sortKey="paid" sort={invoiceSort} onSort={k => toggleSort(invoiceSort, setInvoiceSort, k)} width={100} align="right" />
                    <th className="right" style={{ width: 100 }}>Due</th>
                    <SortHeader label="Status" sortKey="status" sort={invoiceSort} onSort={k => toggleSort(invoiceSort, setInvoiceSort, k)} width={80} />
                    <th className="right" style={{ width: 70 }}>Actions</th>
                  </tr></thead>
                  <tbody>
                    {invoicesQ.isLoading && <tr><td colSpan={7} className="empty">Loading…</td></tr>}
                    {!invoicesQ.isLoading && INVOICES.length === 0 && <tr><td colSpan={7} className="empty">No invoices issued yet</td></tr>}
                    {INVOICES.map(inv => {
                      const due = inv.amount - inv.paid
                      return (
                        <tr key={inv.id}>
                          <td style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 12.5 }}>{inv.date}</td>
                          <td>
                            <div style={{ fontWeight: 500, fontFamily: "'IBM Plex Mono',monospace", fontSize: 12 }} title={inv.id}>{inv.displayId}</div>
                            <div style={{ fontSize: 11, color: 'var(--text3)' }}>from {inv.orderDisplay}</div>
                          </td>
                          <td className="num" style={{ fontWeight: 500 }}>{fmt(inv.amount)}</td>
                          <td className="num green">{fmt(inv.paid)}</td>
                          <td className="num" style={{ color: due > 0 ? 'var(--accent2)' : 'var(--text3)', fontWeight: due > 0 ? 600 : 400 }}>{fmt(due)}</td>
                          <td>{statusBadge(inv.status)}</td>
                          <td>
                            <div className="row-actions">
                              <button className="icon-btn" title="Print / share invoice" aria-label="Print or share invoice" onClick={() => setInvoiceDialog({ id: inv.id, displayId: inv.displayId })}><i className="ti ti-arrow-up-right" /></button>
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              {!invoicesQ.isLoading && INVOICES.length > 0 && invoiceTotalPages > 1 && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, padding: '14px 0 4px' }}>
                  <button className="btn" disabled={invoicePage <= 1} onClick={() => setInvoicePage(p => Math.max(1, p - 1))}>
                    <i className="ti ti-chevron-left" style={{ fontSize: 14 }} /> Previous
                  </button>
                  <span style={{ fontSize: 12, color: 'var(--text3)', fontFamily: "'IBM Plex Mono', monospace" }}>
                    Page {invoicePage} of {invoiceTotalPages}
                  </span>
                  <button className="btn" disabled={invoicePage >= invoiceTotalPages} onClick={() => setInvoicePage(p => Math.min(invoiceTotalPages, p + 1))}>
                    Next <i className="ti ti-chevron-right" style={{ fontSize: 14 }} />
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ════════════ WAREHOUSE SALES ════════════ */}
        {view === 'warehouse' && (
          <div className="fade-up">
            <div className="view-head">
              <div>
                <div className="view-title">Warehouse sales</div>
                <div className="view-sub">
                  <span className="meta-row"><i className="ti ti-user" /> {client.name}</span>
                  <span className="meta-row"><i className="ti ti-building-warehouse" /> {warehousePurchasesCount} purchases</span>
                </div>
              </div>
              <div className="stmt-actions">
                <button className="btn-export" onClick={exportWarehouse}><i className="ti ti-table-export" /> Export Excel</button>
              </div>
            </div>

            <div className="stmt-summary" style={{ gridTemplateColumns: 'repeat(3,1fr)' }}>
              <div className="stmt-cell"><div className="l">Purchases</div><div className="v">{warehousePurchasesCount}</div><div className="s">transactions</div></div>
              <div className="stmt-cell"><div className="l">Total kg sold</div><div className="v">{warehouseKg.toLocaleString(undefined, { maximumFractionDigits: 1 })} kg</div><div className="s">across all grades</div></div>
              <div className="stmt-cell"><div className="l">Total amount</div><div className="v amber">{fmt(warehouseTotal)}</div><div className="s">charged</div></div>
            </div>

            <div className="card">
              <div className="table-scroll">
                <table className="data-table flex-cards cdw-cards">
                  <thead><tr>
                    <th>Date</th><th>Bag type</th><th>Charcoal</th>
                    <th className="right">Qty</th><th className="right">Kg sold</th><th className="right">Amount</th><th>Logged by</th>
                  </tr></thead>
                  <tbody>
                    {warehouseExitsQ.isLoading && <tr><td colSpan={7} className="empty">Loading…</td></tr>}
                    {!warehouseExitsQ.isLoading && WAREHOUSE.length === 0 && <tr><td colSpan={7} className="empty">No warehouse sales recorded</td></tr>}
                    {WAREHOUSE.map(w => (
                      <tr key={w.id}>
                        <td style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 12 }}>{w.date}</td>
                        <td>{w.multi
                          ? <span className="badge badge-gray">{w.lineCount} items</span>
                          : w.isRaw
                            ? <span className="badge badge-amber">By kg</span>
                            : <><div style={{ fontWeight: 500 }}>{w.bagTypeName ?? '—'}</div><div style={{ fontSize: 11, color: 'var(--text3)' }}>{w.bagNominal}</div></>}</td>
                        <td style={{ fontSize: 12, color: 'var(--text2)' }}>{w.charcoal}</td>
                        <td className="num" style={{ fontWeight: 600 }}>{w.qty ?? '—'}</td>
                        <td className="num" style={{ color: 'var(--text2)' }}>{w.kg > 0 ? `${w.kg.toFixed(1)} kg` : '—'}</td>
                        <td className="num" style={{ fontWeight: 600, color: w.amount ? 'var(--accent2)' : 'var(--text3)' }}>{w.amount ? fmt(w.amount) : '—'}</td>
                        <td style={{ fontSize: 12, color: 'var(--text3)' }}>{w.by}</td>
                      </tr>
                    ))}
                  </tbody>
                  {WAREHOUSE.length > 0 && (
                    <tfoot><tr>
                      <td colSpan={5} style={{ textAlign: 'right', background: 'var(--surface2)', fontWeight: 700 }}>Total</td>
                      <td className="num amber" style={{ background: 'var(--surface2)', fontWeight: 700, borderTop: '2px solid var(--border2)' }}>{fmt(warehouseTotal)}</td>
                      <td style={{ background: 'var(--surface2)', borderTop: '2px solid var(--border2)' }}></td>
                    </tr></tfoot>
                  )}
                </table>
              </div>
              {!warehouseExitsQ.isLoading && WAREHOUSE.length > 0 && warehouseSalesTotalPages > 1 && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, padding: '14px 0 4px' }}>
                  <button className="btn" disabled={warehouseSalesPage <= 1} onClick={() => setWarehouseSalesPage(p => Math.max(1, p - 1))}>
                    <i className="ti ti-chevron-left" style={{ fontSize: 14 }} /> Previous
                  </button>
                  <span style={{ fontSize: 12, color: 'var(--text3)', fontFamily: "'IBM Plex Mono', monospace" }}>
                    Page {warehouseSalesPage} of {warehouseSalesTotalPages}
                  </span>
                  <button className="btn" disabled={warehouseSalesPage >= warehouseSalesTotalPages} onClick={() => setWarehouseSalesPage(p => Math.min(warehouseSalesTotalPages, p + 1))}>
                    Next <i className="ti ti-chevron-right" style={{ fontSize: 14 }} />
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ════════════ STATEMENT OF ACCOUNT ════════════ */}
        {view === 'statement' && (
          <div className="fade-up stmt-view">
            <div className="view-head">
              <div>
                <div className="view-title">Statement of account</div>
                <div className="view-sub">
                  <span className="meta-row"><i className="ti ti-user" /> {client.name}</span>
                  <span className="meta-row"><i className="ti ti-calendar" /> {stmtPeriod}</span>
                  <span className="meta-row"><i className="ti ti-currency-dollar" /> {client.currency}</span>
                </div>
              </div>
              <div className="stmt-actions no-print">
                <button className="btn" onClick={() => setStmtDialogOpen(true)}><i className="ti ti-printer" style={{ fontSize: 15 }} /> Print</button>
                <button className="btn-export" onClick={() => setStmtDialogOpen(true)}>
                  <i className="ti ti-download" /> Export PDF
                </button>
                <button className="btn-export" onClick={exportStatement}><i className="ti ti-table-export" /> Export Excel</button>
              </div>
            </div>

            {/* Month navigation — hidden on print (see .no-print in
                index.css); the view-head above already shows client name +
                selected period, so nothing period-identifying is lost from
                the printout. Same convention as Employees.tsx's Statement of
                Account and Expenses.tsx's month selector. */}
            <div className="filter-row no-print" style={{ justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {statementMode === 'month' && (
                  <>
                    <button className="btn" onClick={goToPrevStatementMonth} title="Previous month">
                      <i className="ti ti-chevron-left" style={{ fontSize: 14 }} />
                    </button>
                    <div style={{ fontWeight: 600, fontSize: 14, minWidth: 140, textAlign: 'center', fontFamily: "'IBM Plex Mono', monospace" }}>
                      {statementMonthLabel}
                    </div>
                    <button className="btn" onClick={goToNextStatementMonth} title="Next month">
                      <i className="ti ti-chevron-right" style={{ fontSize: 14 }} />
                    </button>
                  </>
                )}
                {statementMode === 'last20' && (
                  <div style={{ fontWeight: 600, fontSize: 14, fontFamily: "'IBM Plex Mono', monospace" }}>{stmtPeriod}</div>
                )}
                {statementMode === 'all-time' && (
                  <div style={{ fontWeight: 600, fontSize: 14, fontFamily: "'IBM Plex Mono', monospace" }}>All time</div>
                )}
                {statementMode === 'custom' && (
                  <div className="filter-dates">
                    <span className="lbl">From</span>
                    <input className="date-mini" type="date" value={stmtCustomFrom} onChange={e => setStmtCustomFrom(e.target.value)} />
                    <span className="lbl">To</span>
                    <input className="date-mini" type="date" value={stmtCustomTo} onChange={e => setStmtCustomTo(e.target.value)} />
                  </div>
                )}
              </div>
              <div className="seg">
                {([['last20', 'Last 20 days'], ['month', 'Month'], ['all-time', 'All time'], ['custom', 'Custom']] as const).map(([k, lbl]) => (
                  <div key={k} className={`seg-opt ${statementMode === k ? 'sel' : ''}`} onClick={() => setStatementMode(k)}>{lbl}</div>
                ))}
              </div>
            </div>

            <div className="filter-row no-print">
              <div className="filter-search">
                <i className="ti ti-search" />
                <input placeholder="Search description or ref…" value={stmtQ} onChange={e => setStmtQ(e.target.value)} />
              </div>
              <div className="seg">
                {([['all', 'All'], ['debit', 'Charges'], ['credit', 'Payments']] as const).map(([k, lbl]) => (
                  <div key={k} className={`seg-opt ${stmtType === k ? 'sel' : ''}`} onClick={() => setStmtType(k)}>{lbl}</div>
                ))}
              </div>
              {stmtFilterActive ? <button className="btn" onClick={resetStmt}><i className="ti ti-x" style={{ fontSize: 14 }} /> Reset</button> : null}
            </div>

            {/* Opening / closing summary */}
            <div className="stmt-summary">
              <div className="stmt-cell"><div className="l">Opening balance</div><div className="v">{fmt(stmtOpening)}</div><div className="s">{stmtOpeningDate}</div></div>
              <div className="stmt-cell"><div className="l">Total debit</div><div className="v amber">{fmt(stmtDebit)}</div><div className="s">charges &amp; invoices</div></div>
              <div className="stmt-cell"><div className="l">Total credit</div><div className="v green">{fmt(stmtCredit)}</div><div className="s">payments received</div></div>
              <div className="stmt-cell"><div className="l">Closing balance</div><div className={`v ${stmtClosing > 0 ? 'amber' : stmtClosing < 0 ? 'red' : 'green'}`}>{fmt(stmtClosing)}</div><div className="s">{stmtClosing > 0 ? 'owed by client' : stmtClosing < 0 ? 'in credit' : 'settled'}</div></div>
            </div>

            {stmtLegend.length > 0 && (
              <div className="stmt-legend" aria-label="Color legend">
                {stmtLegend.map(l => (
                  <span key={l.label} className="stmt-legend-item">
                    <span className="sw" style={{ background: l.tint, borderColor: l.bar }} />{l.label}
                  </span>
                ))}
              </div>
            )}

            <div className="card">
              <table className="data-table stmt-table stmt-cards">
                <thead><tr>
                  <SortHeader label="Date & time" sortKey="date" sort={stmtSort} onSort={k => toggleSort(stmtSort, setStmtSort, k)} width={165} />
                  <th style={{ width: 90 }}>Ref</th><th>Description</th>
                  <SortHeader label="Debit" sortKey="debit" sort={stmtSort} onSort={k => toggleSort(stmtSort, setStmtSort, k)} width={120} align="right" />
                  <SortHeader label="Credit" sortKey="credit" sort={stmtSort} onSort={k => toggleSort(stmtSort, setStmtSort, k)} width={120} align="right" />
                  <SortHeader label="Balance" sortKey="balance" sort={stmtSort} onSort={k => toggleSort(stmtSort, setStmtSort, k)} width={130} align="right" />
                </tr></thead>
                <tbody>
                  {stmtLedgerQ.isLoading && <tr><td colSpan={6} className="empty">Loading…</td></tr>}
                  {stmtLedgerQ.isError && <tr><td colSpan={6} className="empty">Failed to load statement. Please try again.</td></tr>}
                  {!stmtLedgerQ.isLoading && !stmtLedgerQ.isError && (
                    <>
                      {/* Opening balance always renders first, regardless of sort —
                          it's a summary anchor for the period, not a transaction row. */}
                      <tr className="opening">
                        <td className="mono">{stmtOpeningDate}</td>
                        <td></td>
                        <td className="desc">Opening balance</td>
                        <td className="num"></td><td className="num"></td>
                        <td className="num">{fmt(stmtOpening)}</td>
                      </tr>
                      {sortedStmtRows.map((e, i) => {
                        const color = statementRowColor(e)
                        return (
                          <tr
                            key={i}
                            className={color ? 'colored' : undefined}
                            onClick={() => openStmtEntry(e)}
                            style={{
                              cursor: e.kind === 'invoice' || e.kind === 'payment' ? 'pointer' : undefined,
                              ...(color ? { '--row-tint': color.tint, '--row-bar': color.bar } : {}),
                            } as CSSProperties}
                            title={e.kind === 'invoice' ? (e.orderId ? 'Open order' : 'Open invoice') : e.kind === 'payment' ? 'Show payment' : undefined}
                          >
                            <td className="mono">{fmtDateTime(e.rawDate)}</td>
                            <td className="mono ref-cell">
                              <span style={{ color: e.kind === 'invoice' || e.kind === 'payment' ? 'var(--accent)' : undefined }}>{e.ref}</span>
                            </td>
                            <td className="desc">{e.desc}</td>
                            <td className="num dr">{e.debit ? fmt(e.debit) : ''}</td>
                            <td className="num cr">{e.credit ? fmt(e.credit) : ''}</td>
                            <td className={`num ${e.balance < 0 ? 'bal-neg' : 'bal-pos'}`} style={{ fontWeight: 600 }}>{fmt(e.balance)}</td>
                          </tr>
                        )
                      })}
                      {stmtFiltered.length === 0 && <tr><td colSpan={6} className="empty">No entries match this filter</td></tr>}
                    </>
                  )}
                </tbody>
                <tfoot><tr>
                  <td colSpan={3} style={{ textAlign: 'right' }}>Totals</td>
                  <td className="num dr">{fmt(stmtDebit)}</td>
                  <td className="num cr">{fmt(stmtCredit)}</td>
                  <td className="num">{fmt(stmtClosing)}</td>
                </tr></tfoot>
              </table>
            </div>
          </div>
        )}

        {/* ════════════ ALL PAYMENTS ════════════ */}
        {view === 'payments' && (
          <div className="fade-up">
            <div className="view-head">
              <div>
                <div className="view-title">All payments</div>
                <div className="view-sub">
                  <span className="meta-row"><i className="ti ti-user" /> {client.name}</span>
                  <span className="meta-row"><i className="ti ti-cash" /> {paymentCount} payments on record</span>
                </div>
              </div>
              <div className="stmt-actions">
                <button className="btn" onClick={() => { setPayDate(toDateOnlyString(new Date())); setPayModalOpen(true) }}><i className="ti ti-plus" style={{ fontSize: 15 }} /> Log payment</button>
                <button className="btn-export" onClick={exportPayments}><i className="ti ti-table-export" /> Export Excel</button>
              </div>
            </div>

            <div className="stmt-summary" style={{ gridTemplateColumns: 'repeat(3,1fr)' }}>
              <div className="stmt-cell"><div className="l">Total received</div><div className="v green">{fmt(paymentsTotal)}</div><div className="s">all time</div></div>
              <div className="stmt-cell"><div className="l">Payments</div><div className="v">{paymentCount}</div><div className="s">transactions</div></div>
              <div className="stmt-cell"><div className="l">Last payment</div><div className="v">{lastPayment ? fmt(lastPayment.amount) : '—'}</div><div className="s">{lastPayment ? lastPayment.date : '—'}</div></div>
            </div>

            <div className="card">
              <div className="table-scroll">
                <table className="data-table flex-cards cdp-cards">
                  <thead><tr>
                    <th style={{ width: 90 }}>Receipt #</th>
                    <SortHeader label="Date" sortKey="date" sort={paymentSort} onSort={k => toggleSort(paymentSort, setPaymentSort, k)} width={130} />
                    <th style={{ width: 90 }}>Method</th>
                    <th>Invoice / Ref</th><th>Received by</th>
                    <SortHeader label="Amount" sortKey="amount" sort={paymentSort} onSort={k => toggleSort(paymentSort, setPaymentSort, k)} width={120} align="right" />
                    <th className="right" style={{ width: 140 }}>Running total</th>
                  </tr></thead>
                  <tbody>
                    {paymentsQ.isLoading && <tr><td colSpan={7} className="empty">Loading…</td></tr>}
                    {!paymentsQ.isLoading && PAYMENTS.length === 0 && <tr><td colSpan={7} className="empty">No payments recorded</td></tr>}
                    {paymentsWithRun.map(p => (
                      <tr key={p.id}>
                        <td><span className="mono" style={{ fontSize: 12 }} title={p.id}>{p.displayId}</span></td>
                        <td style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 12.5 }}>{p.date}</td>
                        <td><span className="badge badge-gray">{p.method}</span></td>
                        <td>
                          {p.invId
                            ? <a href={`/invoice/${p.invId}`} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)', textDecoration: 'none', fontFamily: "'IBM Plex Mono',monospace", fontSize: 12 }}>{p.invDisplay}</a>
                            : <span style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 12, color: 'var(--text3)' }}>—</span>}
                          {p.ref && <span style={{ fontSize: 11, color: 'var(--text3)', marginLeft: 6 }}>{p.ref}</span>}
                        </td>
                        <td style={{ fontSize: 12.5, color: 'var(--text2)' }}>{p.by}</td>
                        <td className="num green" style={{ fontWeight: 600 }}>+{fmt(p.amount)}</td>
                        <td className="num" style={{ color: 'var(--text2)' }}>{fmt(p.run)}</td>
                      </tr>
                    ))}
                  </tbody>
                  {PAYMENTS.length > 0 && (
                    <tfoot><tr>
                      <td colSpan={5} style={{ textAlign: 'right', background: 'var(--surface2)', fontWeight: 700 }}>Total received</td>
                      <td className="num green" style={{ background: 'var(--surface2)', fontWeight: 700, borderTop: '2px solid var(--border2)' }}>{fmt(paymentsTotal)}</td>
                      <td style={{ background: 'var(--surface2)', borderTop: '2px solid var(--border2)' }}></td>
                    </tr></tfoot>
                  )}
                </table>
              </div>
              {!paymentsQ.isLoading && PAYMENTS.length > 0 && paymentTotalPages > 1 && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, padding: '14px 0 4px' }}>
                  <button className="btn" disabled={paymentPage <= 1} onClick={() => setPaymentPage(p => Math.max(1, p - 1))}>
                    <i className="ti ti-chevron-left" style={{ fontSize: 14 }} /> Previous
                  </button>
                  <span style={{ fontSize: 12, color: 'var(--text3)', fontFamily: "'IBM Plex Mono', monospace" }}>
                    Page {paymentPage} of {paymentTotalPages}
                  </span>
                  <button className="btn" disabled={paymentPage >= paymentTotalPages} onClick={() => setPaymentPage(p => Math.min(paymentTotalPages, p + 1))}>
                    Next <i className="ti ti-chevron-right" style={{ fontSize: 14 }} />
                  </button>
                </div>
              )}
              {totalCharged > 0 && (
                <div className="pay-kpis">
                  <div className="pay-kpi"><div className="lbl">Total invoiced</div><div className="val">{fmt(totalCharged)}</div></div>
                  <div className="pay-kpi"><div className="lbl">Total paid</div><div className="val green">{fmt(totalPaid)}</div></div>
                  <div className="pay-kpi"><div className="lbl">Outstanding</div><div className="val amber">{fmt(totalCharged - totalPaid)}</div></div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* EDIT MODAL */}
      {editOpen && (
        <div className="modal-overlay open" onClick={e => e.target === e.currentTarget && setEditOpen(false)}>
          <div className="modal" style={{ maxWidth: 760, maxHeight: '90vh', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
            <div className="modal-head">
              <div className="modal-title"><i className="ti ti-edit" style={{ marginRight: 8 }} />Edit client</div>
              <button className="close-btn" aria-label="Close" onClick={() => setEditOpen(false)}>✕</button>
            </div>
            <div className="modal-body" style={{ overflowY: 'auto' }}>
              <div className="form-grid">
                <div className="field">
                  <span className="field-label">Display name</span>
                  <input className="input" value={editForm.name} onChange={e => setEditForm(f => ({ ...f, name: e.target.value }))} />
                </div>
                <div className="field">
                  <span className="field-label">Arabic name</span>
                  <input className="input" value={editForm.nameAr} onChange={e => setEditForm(f => ({ ...f, nameAr: e.target.value }))} dir="rtl" style={{ fontFamily: "'Noto Sans Arabic',sans-serif" }} />
                </div>
                <div className="field">
                  <span className="field-label">Client type</span>
                  <select className="select" value={editForm.type} onChange={e => setEditForm(f => ({ ...f, type: e.target.value }))}>
                    {/* Prisma ClientType enum values (schema.prisma) — the previous list
                        ('retail', 'shisha', 'EUR' below) didn't exist in the enum and
                        would 400 on save (@IsEnum(ClientType)/@IsEnum(Currency)). */}
                    {['restaurant', 'shop', 'wholesale', 'walk_in', 'corporate', 'export'].map(t => <option key={t}>{t}</option>)}
                  </select>
                </div>
                <div className="field">
                  <span className="field-label">Currency</span>
                  <select className="select" value={editForm.currency} onChange={e => setEditForm(f => ({ ...f, currency: e.target.value }))}>
                    {['USD', 'LBP'].map(cc => <option key={cc}>{cc}</option>)}
                  </select>
                </div>
                <div className="field full">
                  <span className="field-label">Address</span>
                  <input className="input" value={editForm.address} onChange={e => setEditForm(f => ({ ...f, address: e.target.value }))} />
                </div>
                <div className="field">
                  <span className="field-label">Payment terms</span>
                  <select className="select" value={editForm.terms} onChange={e => setEditForm(f => ({ ...f, terms: e.target.value }))}>
                    <option value="">— not set —</option>
                    {['Cash on delivery', 'Net 15 days from invoice', 'Net 30 days from invoice', 'Net 45 days from invoice', 'Prepaid'].map(t => <option key={t}>{t}</option>)}
                  </select>
                </div>
                <div className="field">
                  <span className="field-label">Credit limit (USD)</span>
                  <input className="input" type="number" value={editForm.limit} onChange={e => setEditForm(f => ({ ...f, limit: +e.target.value }))} style={{ fontFamily: "'IBM Plex Mono',monospace" }} />
                </div>
                <div className="field full">
                  <span className="field-label">Notes (Arabic)</span>
                  <textarea className="textarea" value={editForm.notesAr} onChange={e => setEditForm(f => ({ ...f, notesAr: e.target.value }))} dir="rtl" style={{ minHeight: 60, fontFamily: "'Noto Sans Arabic',sans-serif" }} />
                </div>
                <div className="field full">
                  <span className="field-label">Notes (English)</span>
                  <textarea className="textarea" value={editForm.notesEn} onChange={e => setEditForm(f => ({ ...f, notesEn: e.target.value }))} style={{ minHeight: 50 }} />
                </div>

                <div style={{ gridColumn: '1 / -1' }}>
                  <span className="field-label" style={{ display: 'block', marginBottom: 10 }}>Phone numbers</span>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {editForm.phones.map((p, idx) => (
                      <div key={idx} className="phone-edit-row">
                        <input className="input" value={p.number} placeholder="+961 ..."
                          onChange={e => updatePhoneField(idx, 'number', e.target.value)}
                          style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 12.5 }} />
                        <input className="input" value={p.label} placeholder="mobile, office…"
                          onChange={e => updatePhoneField(idx, 'label', e.target.value)} />
                        <select className="select" value={p.primary ? 'primary' : p.active ? 'active' : 'inactive'}
                          onChange={e => setPhoneStatus(idx, e.target.value)}>
                          <option value="primary">Primary</option>
                          <option value="active">Active</option>
                          <option value="inactive">Inactive</option>
                        </select>
                        <button className="icon-btn danger" title="Remove" onClick={() => removePhoneInEditor(idx)}>
                          <i className="ti ti-trash" style={{ fontSize: 14 }} />
                        </button>
                      </div>
                    ))}
                  </div>
                  <button className="btn-add-phone" onClick={addPhoneInEditor}>
                    <i className="ti ti-plus" style={{ fontSize: 14 }} /> Add phone
                  </button>
                </div>
              </div>
            </div>
            <div className="modal-footer" style={{ justifyContent: 'flex-end' }}>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn" onClick={() => setEditOpen(false)} disabled={editSaving}>Cancel</button>
                <button className="btn green" onClick={saveEdit} disabled={editSaving || !editForm.name.trim()}>
                  <i className="ti ti-check" style={{ fontSize: 15 }} /> {editSaving ? 'Saving…' : 'Save changes'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* NEW ORDER MODAL */}
      {orderOpen && (
        <div className="modal-overlay open" onClick={e => e.target === e.currentTarget && setOrderOpen(false)}>
          <div className="modal" style={{ maxWidth: 880, maxHeight: '90vh', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
            <div className="modal-head">
              <div className="modal-title"><i className="ti ti-plus" style={{ marginRight: 8 }} />New order · {client.name}</div>
              <button className="close-btn" aria-label="Close" onClick={() => setOrderOpen(false)}>✕</button>
            </div>
            <div className="modal-body" style={{ overflowY: 'auto' }}>
              <div className="form-grid" style={{ marginBottom: 16 }}>
                <div>
                  <span className="field-label">Order date</span>
                  <input className="input" type="date" defaultValue={toDateOnlyString(new Date())} />
                </div>
                <div>
                  <span className="field-label">Delivery date</span>
                  <input className="input" type="date" />
                </div>
                {/* Required-location audit, 2026-09 — mirrors NewOrder.tsx's
                    own Location selector exactly: shown (and required) only
                    once this client is enabled for multiple locations AND
                    has at least one active one. */}
                {showOrderLocationSelector && (
                  <div>
                    <span className="field-label">Location *</span>
                    <select className="select" value={orderLocationId} onChange={e => setOrderLocationId(e.target.value)}>
                      <option value="">Select a location…</option>
                      {activeOrderLocations.map(l => (
                        <option key={l.id} value={l.id}>{l.name}</option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              <div style={{ marginBottom: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                <span className="field-label">Order items</span>
                <span style={{ fontSize: 11, color: 'var(--text3)', fontFamily: "'IBM Plex Mono',monospace" }}>pick bag · grade · qty · price</span>
              </div>

              <table style={{ width: '100%', borderCollapse: 'collapse', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', overflow: 'hidden' }}>
                <thead>
                  <tr>
                    {['Bag', 'Charcoal', 'Qty', 'Unit $', 'Subtotal', ''].map((h, i) => (
                      <th key={i} style={{ background: 'var(--surface2)', padding: '8px 10px', textAlign: i >= 2 && i < 5 ? 'right' : 'left', fontSize: 10.5, fontFamily: "'IBM Plex Mono',monospace", color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '0.6px', fontWeight: 400 }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {orderLines.map(l => (
                    <tr key={l.id}>
                      <td style={{ padding: 8, borderTop: '1px solid var(--border)' }}>
                        <select style={{ width: '100%', padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 6, fontSize: 13, fontFamily: "'IBM Plex Sans',sans-serif", background: 'var(--surface)', color: 'var(--text)' }}
                          value={l.bag} onChange={e => updateOrderLine(l.id, 'bag', e.target.value)}>
                          <option value="">Select bag type…</option>
                          {bagTypeNames.map(b => <option key={b} value={b}>{b}</option>)}
                        </select>
                      </td>
                      <td style={{ padding: 8, borderTop: '1px solid var(--border)' }}>
                        <select style={{ width: '100%', padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 6, fontSize: 13, fontFamily: "'IBM Plex Sans',sans-serif", background: 'var(--surface)', color: 'var(--text)' }}
                          value={l.char} onChange={e => updateOrderLine(l.id, 'char', e.target.value)}>
                          {CHARCOAL_TYPES.map(ct => <option key={ct}>{ct}</option>)}
                        </select>
                      </td>
                      <td style={{ padding: 8, borderTop: '1px solid var(--border)' }}>
                        <input style={{ width: '100%', padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 6, fontSize: 13, fontFamily: "'IBM Plex Mono',monospace", textAlign: 'right', background: 'var(--surface)', color: 'var(--text)' }}
                          type="number" min="1" value={l.qty || ''} onChange={e => updateOrderLine(l.id, 'qty', parseFloat(e.target.value) || 0)} placeholder="0" />
                      </td>
                      <td style={{ padding: 8, borderTop: '1px solid var(--border)' }}>
                        <input style={{ width: '100%', padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 6, fontSize: 13, fontFamily: "'IBM Plex Mono',monospace", textAlign: 'right', background: 'var(--surface)', color: 'var(--text)' }}
                          type="number" step="0.01" min="0" value={l.price || ''} onChange={e => updateOrderLine(l.id, 'price', parseFloat(e.target.value) || 0)} placeholder="0.00" />
                      </td>
                      <td style={{ padding: 8, borderTop: '1px solid var(--border)', fontFamily: "'IBM Plex Mono',monospace", fontWeight: 600, textAlign: 'right', fontSize: 13 }}>
                        {fmt(roundDp(l.qty * l.price))}
                      </td>
                      <td style={{ padding: 8, borderTop: '1px solid var(--border)' }}>
                        <button aria-label="Remove line" style={{ width: 28, height: 28, borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', cursor: 'pointer', color: 'var(--text3)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                          onClick={() => removeOrderLine(l.id)} disabled={orderLines.length === 1}>
                          <i className="ti ti-x" style={{ fontSize: 12 }} />
                        </button>
                      </td>
                    </tr>
                  ))}
                  <tfoot>
                    <tr>
                      <td colSpan={4} style={{ padding: '8px 10px', background: 'var(--surface2)', textAlign: 'right', color: 'var(--text2)', fontFamily: "'IBM Plex Mono',monospace", fontSize: 13 }}>Subtotal</td>
                      <td style={{ padding: '8px 10px', background: 'var(--surface2)', fontFamily: "'IBM Plex Mono',monospace", fontWeight: 600, textAlign: 'right' }}>{fmt(orderSub)}</td>
                      <td style={{ background: 'var(--surface2)' }} />
                    </tr>
                  </tfoot>
                </tbody>
              </table>

              <button className="add-line" style={{ marginTop: 10 }} onClick={addOrderLine}>
                <i className="ti ti-plus" style={{ fontSize: 14 }} /> Add another item
              </button>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-end', marginTop: 14, fontFamily: "'IBM Plex Mono',monospace", fontSize: 13, color: 'var(--text2)' }}>
                <div>Subtotal · {fmt(orderSub)}</div>
                <div>VAT (11%) · {fmt(orderVat)}</div>
                <div style={{ marginTop: 4, paddingTop: 6, borderTop: '1px solid var(--border)', width: 240, textAlign: 'right' }}>
                  Grand total <span style={{ fontSize: 22, fontWeight: 600, color: 'var(--accent)', letterSpacing: -0.5 }}>{fmt(orderSub + orderVat)}</span>
                </div>
              </div>
            </div>
            <div className="modal-footer" style={{ justifyContent: 'flex-end' }}>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn" onClick={() => setOrderOpen(false)}>Cancel</button>
                <button className="btn" onClick={() => saveOrder('draft')} disabled={createOrder.isPending || orderLocationRequiredBlocked} title={orderLocationRequiredBlocked ? 'Select a location for this client' : undefined}>Save draft</button>
                <button className="btn green" onClick={() => saveOrder('confirm')} disabled={createOrder.isPending || orderLocationRequiredBlocked} title={orderLocationRequiredBlocked ? 'Select a location for this client' : undefined}>
                  <i className="ti ti-check" style={{ fontSize: 15 }} /> {createOrder.isPending ? 'Creating…' : 'Create order'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ADD/EDIT LOCATION MODAL (forensic audit, 2026-08-31) */}
      {locationModal && (
        <div className="modal-overlay open" onClick={e => e.target === e.currentTarget && setLocationModal(null)}>
          <div className="modal" style={{ maxWidth: 440 }}>
            <div className="modal-head">
              <div className="modal-title"><i className="ti ti-map-pin" style={{ marginRight: 8 }} />{locationModal.id ? 'Edit location' : 'Add location'}</div>
              <button className="close-btn" aria-label="Close" onClick={() => setLocationModal(null)}>✕</button>
            </div>
            <div className="modal-body">
              <span className="field-label">Location name</span>
              <input
                className="input"
                placeholder="e.g. Hamra Branch"
                autoFocus
                value={locationModal.name}
                onChange={e => setLocationModal(m => m ? { ...m, name: e.target.value } : m)}
              />
              <span className="field-label" style={{ marginTop: 10, display: 'block' }}>Address (optional)</span>
              <input
                className="input"
                value={locationModal.address}
                onChange={e => setLocationModal(m => m ? { ...m, address: e.target.value } : m)}
              />
              <span className="field-label" style={{ marginTop: 10, display: 'block' }}>Phone (optional)</span>
              <input
                className="input"
                value={locationModal.phone}
                onChange={e => setLocationModal(m => m ? { ...m, phone: e.target.value } : m)}
              />
              <span className="field-label" style={{ marginTop: 10, display: 'block' }}>Notes (optional)</span>
              <input
                className="input"
                value={locationModal.notes}
                onChange={e => setLocationModal(m => m ? { ...m, notes: e.target.value } : m)}
              />
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={() => setLocationModal(null)}>Cancel</button>
              <button
                className="btn primary"
                onClick={saveLocation}
                disabled={createLocation.isPending || updateLocation.isPending || !locationModal.name.trim()}
              >
                <i className="ti ti-check" style={{ fontSize: 14 }} /> {(createLocation.isPending || updateLocation.isPending) ? 'Saving…' : 'Save location'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* STATEMENT PAYMENT DETAILS — opened from a payment row on the Statement of Account */}
      {stmtPaymentId && (
        <div className="modal-overlay open" onClick={ev => ev.target === ev.currentTarget && setStmtPaymentId(null)}>
          <div className="modal" style={{ maxWidth: 480 }}>
            <div className="modal-head">
              <div className="modal-title"><i className="ti ti-cash" style={{ marginRight: 8 }} />Payment {stmtPaymentQ.data?.displayId ?? ''}</div>
              <button className="close-btn" aria-label="Close" onClick={() => setStmtPaymentId(null)}>✕</button>
            </div>
            <div className="modal-body">
              {stmtPaymentQ.isLoading && <div className="empty">Loading…</div>}
              {stmtPaymentQ.isError && <div className="empty">Failed to load this payment.</div>}
              {stmtPaymentQ.data && (() => {
                const p = stmtPaymentQ.data
                const row = (label: string, value: React.ReactNode) => (
                  <div className="panel-row"><span className="panel-section-label">{label}</span><span>{value}</span></div>
                )
                return (
                  <>
                    {row('Date', fmtDate(p.date))}
                    {row('Amount', <b>{fmt(parseFloat(p.amount))}</b>)}
                    {row('Method', p.method)}
                    {row('Received by', p.receiver?.name ?? p.receiverName ?? '—')}
                    {p.notes ? row('Notes', p.notes) : null}
                    <div className="panel-section-label" style={{ marginTop: 14, marginBottom: 6 }}>Paid invoices</div>
                    {(p.allocations ?? []).length === 0
                      ? <div style={{ color: 'var(--text3)', fontSize: 13 }}>Not applied to any invoice (counts against the opening balance / credit)</div>
                      : (p.allocations ?? []).map(a => (
                        <div key={a.id} className="panel-row">
                          <a
                            href={`/invoices/${a.invoiceId}`}
                            onClick={ev => { ev.preventDefault(); setStmtPaymentId(null); navigate(`/invoices/${a.invoiceId}`) }}
                            style={{ color: 'var(--accent)', textDecoration: 'none', fontFamily: "'IBM Plex Mono',monospace", fontSize: 12.5 }}
                          >{a.invoice?.displayId ?? a.invoiceId.slice(0, 8)}</a>
                          <span>{fmt(parseFloat(a.amount))}</span>
                        </div>
                      ))}
                  </>
                )
              })()}
            </div>
          </div>
        </div>
      )}

      {/* LOG PAYMENT MODAL */}
      {payModalOpen && (
        <div className="modal-overlay open" onClick={e => e.target === e.currentTarget && setPayModalOpen(false)}>
          <div className="modal" style={{ maxWidth: 560 }}>
            <div className="modal-head">
              <div className="modal-title"><i className="ti ti-receipt" style={{ marginRight: 8 }} />Log payment</div>
              <button className="close-btn" aria-label="Close" onClick={() => setPayModalOpen(false)}>✕</button>
            </div>
            <div className="modal-body">
              <div className="form-grid">
                <div>
                  <span className="field-label">Date</span>
                  <input className="input" type="date" value={payDate} onChange={e => setPayDate(e.target.value)} />
                </div>
                <div>
                  <span className="field-label">Method</span>
                  <select className="select" value={payMethod} onChange={e => setPayMethod(e.target.value)}>
                    {['cash', 'whish', 'omt'].map(m => <option key={m} value={m}>{m.charAt(0).toUpperCase() + m.slice(1)}</option>)}
                  </select>
                </div>
                <div>
                  <span className="field-label">Amount (USD)</span>
                  <input className="input num" type="number" value={payAmt} onChange={e => setPayAmt(e.target.value)} placeholder="0.00" />
                </div>
                <div>
                  <span className="field-label">Received by <span style={{ color: 'var(--red)' }}>*</span></span>
                  <select className="select" value={payReceiverId} onChange={e => setPayReceiverId(e.target.value)}>
                    <option value="">— select receiver —</option>
                    {allReceivers.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                  {!payReceiverId && (
                    <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>Receiver is required.</div>
                  )}
                </div>
                <div style={{ gridColumn: '1 / -1' }}>
                  <span className="field-label">Reference / note</span>
                  <input className="input" value={payNote} onChange={e => setPayNote(e.target.value)} placeholder="e.g. cheque #4521, whish ref" />
                </div>
              </div>
            </div>
            <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
              <span style={{ fontSize: 11.5, color: 'var(--text3)', fontFamily: "'IBM Plex Mono',monospace" }}>payment will deduct from outstanding {fmt(outstandingBal)}</span>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn" onClick={() => setPayModalOpen(false)}>Cancel</button>
                <button className="btn green" onClick={savePayment} disabled={createPaymentM.isPending}><i className="ti ti-check" style={{ fontSize: 15 }} /> {createPaymentM.isPending ? 'Saving…' : 'Log payment'}</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {exportColumnsModal}

      <StatementActionDialog
        open={stmtDialogOpen}
        onClose={() => setStmtDialogOpen(false)}
        title={`Statement of account — ${client.name}`}
        partyName={client.name}
        buildConfig={statementPdfConfig}
        contacts={clientPhoneContacts(c?.phones, client.name)}
        whatsappTarget={c ? { documentType: 'client_statement', documentId: c.id, customerId: c.id } : null}
        printPageInEnglish
      />
      <InvoiceActionDialog
        open={invoiceDialog != null}
        onClose={() => setInvoiceDialog(null)}
        invoiceId={invoiceDialog?.id ?? ''}
        displayId={invoiceDialog?.displayId}
      />
      <DeliveryReceiptActionDialogById
        open={receiptDialogOrderId != null}
        onClose={() => setReceiptDialogOrderId(null)}
        orderId={receiptDialogOrderId ?? ''}
      />

      {/* Toast */}
      <div className={`toast ${toast ? 'show' : ''}`}>
        <i className="ti ti-check-circle" />
        <span>{toast}</span>
      </div>
    </>
  )
}
