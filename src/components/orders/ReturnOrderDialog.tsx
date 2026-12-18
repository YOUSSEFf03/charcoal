import { useState, type CSSProperties } from 'react'
import { useClient } from '../../hooks/useClients'
import { useBagTypes } from '../../hooks/useBagTypes'
import { useAvailableStockLots, usePackedStockSummary } from '../../hooks/useWarehouse'
import { useCreateOrderReturn } from '../../hooks/useOrders'
import { previewReturn } from '../../lib/orderReturn'
import { formatUsd } from '../../lib/money'
import { randomUUID } from '../../lib/uuid'
import type { ClientOrderDetail } from '../../types/api'

const mono = "'IBM Plex Mono',monospace"
const two: CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }
const cell: CSSProperties = { padding: '8px 12px', textAlign: 'right' }
const num = (s: string) => { const v = parseFloat(s); return Number.isFinite(v) && v > 0 ? v : 0 }
const qtyText = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 3 })

/**
 * Return all or part of a delivered order, or replace it with something else
 * (Order page -> "Return / Replace"). Everything is typed by the user; the
 * preview shows the result before saving. Mount it only while open.
 */
export function ReturnOrderDialog({ order, onClose, onDone }: {
  order: ClientOrderDetail
  onClose: () => void
  onDone: (message: string, replacementOrderId: string | null) => void
}) {
  const save = useCreateOrderReturn()
  const balance = useClient(order.clientId).data?.balance
  const bagTypes = useBagTypes().data ?? []
  const packed = usePackedStockSummary().data ?? []
  const lots = useAvailableStockLots().data ?? []

  const invoice = order.invoices.find(i => i.status !== 'cancelled')
  const isBag = !!order.bagTypeId
  const unit = isBag ? 'bags' : 'kg'
  const totalKg = parseFloat(order.totalKgRequested)
  const sold = isBag && order.bagType ? Math.round(totalKg / parseFloat(order.bagType.nominalKg)) : totalKg
  const price = parseFloat(order.pricePerBag)

  const [key] = useState(randomUUID)
  const [mode, setMode] = useState<'return' | 'replace'>('return')
  const [quantity, setQuantity] = useState('')
  const [damaged, setDamaged] = useState(false)
  const [reason, setReason] = useState('')
  const [moneyBack, setMoneyBack] = useState<string | null>(null)
  // Replacement product: "bag:<bagTypeId>" or "kg:<type>|<grade>"
  const [product, setProduct] = useState('')
  const [newQuantity, setNewQuantity] = useState('')
  const [newPrice, setNewPrice] = useState(price.toFixed(2))
  const [error, setError] = useState('')

  // Kg stock is taken oldest lot first per type + grade, so that is the choice here.
  const kgProducts = new Map<string, { type: string; grade: string; kg: number; suppliers: Set<string> }>()
  for (const l of lots) {
    const k = `kg:${l.charcoalType}|${l.grade}`
    const p = kgProducts.get(k) ?? { type: l.charcoalType, grade: l.grade, kg: 0, suppliers: new Set<string>() }
    p.kg += parseFloat(l.kgRemaining)
    if (l.supplier?.name) p.suppliers.add(l.supplier.name)
    kgProducts.set(k, p)
  }
  const kgChoice = kgProducts.get(product)
  const bagChoice = product.startsWith('bag:') ? product.slice(4) : null

  const back = num(quantity)
  const replacing = mode === 'replace'
  const p = previewReturn({
    sold,
    unitPrice: price,
    invoiceTotal: invoice ? parseFloat(invoice.total) : 0,
    paid: invoice ? parseFloat(invoice.paidAmount) : 0,
    clientBalance: balance != null ? parseFloat(balance) : null,
    quantity: Math.min(back, sold),
    replacement: replacing ? { quantity: num(newQuantity), price: num(newPrice) } : null,
    moneyBack: moneyBack === null ? null : num(moneyBack),
  })

  function submit() {
    if (save.isPending) return
    if (!back) return setError(`Enter how many ${unit} came back`)
    if (back > sold) return setError(`Only ${qtyText(sold)} ${unit} are left on this order`)
    if (isBag && !Number.isInteger(back)) return setError('Bags must be a whole number')
    if (replacing) {
      if (!kgChoice && !bagChoice) return setError('Choose the replacement product')
      if (!num(newQuantity)) return setError('Enter the quantity of the replacement')
      if (bagChoice && !Number.isInteger(num(newQuantity))) return setError('Bags must be a whole number')
      if (newPrice.trim() === '') return setError('Enter the price of the replacement')
    }
    if (p.moneyBack > p.leftOver) return setError(`The money given back cannot be more than ${formatUsd(p.leftOver)}`)
    setError('')
    const sameBag = bagChoice !== null && bagChoice === order.bagTypeId
    save.mutate({
      id: order.id,
      body: {
        idempotencyKey: key,
        quantity: String(back),
        damaged,
        moneyBack: p.moneyBack.toFixed(2),
        ...(reason.trim() ? { reason: reason.trim() } : {}),
        ...(replacing ? {
          replacement: {
            // A bag order gets the same product label as on New Order, unless it is the same bag as before.
            charcoalType: kgChoice?.type ?? (sameBag ? order.charcoalType : 'BBQ Hardwood'),
            grade: kgChoice?.grade ?? (sameBag ? order.grade : 'A'),
            ...(bagChoice ? { bagTypeId: bagChoice } : {}),
            quantity: String(num(newQuantity)),
            price: num(newPrice).toFixed(2),
            ...(kgChoice?.suppliers.size === 1 ? { supplierName: [...kgChoice.suppliers][0] } : {}),
          },
        } : {}),
      },
    }, {
      onSuccess: r => onDone(replacing ? 'Replacement saved' : 'Return saved', r.replacementOrderId),
      onError: (err: any) => setError(err?.error ?? 'Failed to save the return'),
    })
  }

  const rows: [string, string, string][] = [
    ['This order', `${qtyText(sold)} ${unit}`, p.kept > 0 ? `${qtyText(p.kept)} ${unit}` : 'Returned'],
    ['Invoice', formatUsd(invoice?.total), p.kept > 0 ? formatUsd(p.newTotal) : 'Cancelled'],
  ]
  if (replacing) rows.push(['New order', '—', formatUsd(p.replacementTotal)])
  if (p.newBalance !== null) rows.push(['Client balance', formatUsd(balance), formatUsd(p.newBalance)])

  return (
    <div className="modal-overlay open">
      <div className="modal" style={{ width: 520, maxHeight: 'calc(100dvh - 24px)', display: 'flex', flexDirection: 'column' }} role="dialog" aria-modal="true" aria-label="Return or replace">
        <div className="modal-head">
          <div>
            <div className="modal-title">Return / Replace — {order.displayId ?? 'order'}</div>
            <div className="modal-sub">{order.client.name} · {order.bagType?.name ?? `${order.charcoalType} ${order.grade}`} · {qtyText(sold)} {unit} at {formatUsd(price)}</div>
          </div>
          <button className="close-btn" aria-label="Close" disabled={save.isPending} onClick={onClose}>✕</button>
        </div>
        <div className="modal-body" style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="seg" style={{ alignSelf: 'flex-start', flexShrink: 0 }}>
            {(['return', 'replace'] as const).map(m => (
              <div key={m} role="button" tabIndex={0} aria-pressed={mode === m} className={`seg-opt ${mode === m ? 'sel' : ''}`}
                onClick={() => { setMode(m); setMoneyBack(null); setError('') }}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setMode(m); setMoneyBack(null); setError('') } }}>
                {m === 'return' ? 'Return' : 'Replace'}
              </div>
            ))}
          </div>

          <div style={two}>
            <div className="field">
              <label className="field-label" htmlFor="ret-qty">Came back ({unit})</label>
              <input id="ret-qty" className="input num" type="number" min="0" max={sold} step={isBag ? 1 : 'any'} inputMode="decimal" autoFocus
                value={quantity} onChange={e => { setQuantity(e.target.value); setError('') }} />
              <button type="button" className="card-action" style={{ alignSelf: 'flex-start' }} onClick={() => { setQuantity(String(sold)); setError('') }}>All {qtyText(sold)} {unit}</button>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="ret-state">Goes to</label>
              <select id="ret-state" className="select" value={damaged ? 'waste' : 'stock'} onChange={e => setDamaged(e.target.value === 'waste')}>
                <option value="stock">Stock (good)</option>
                <option value="waste">Waste (damaged)</option>
              </select>
            </div>
          </div>

          {replacing && (
            <>
              <div className="field">
                <label className="field-label" htmlFor="ret-product">Replacement</label>
                <select id="ret-product" className="select" value={product} onChange={e => { setProduct(e.target.value); setError('') }}>
                  <option value="">Choose a product…</option>
                  <optgroup label="By kg">
                    {[...kgProducts].map(([k, v]) => <option key={k} value={k}>{v.type} {v.grade} ({qtyText(Math.round(v.kg))} kg in stock)</option>)}
                  </optgroup>
                  <optgroup label="Bags">
                    {bagTypes.map(b => <option key={b.id} value={`bag:${b.id}`}>{b.name} ({packed.find(s => s.bagTypeId === b.id)?.availableBags ?? 0} bags in stock)</option>)}
                  </optgroup>
                </select>
              </div>
              <div style={two}>
                <div className="field">
                  <label className="field-label" htmlFor="ret-new-qty">Quantity ({bagChoice ? 'bags' : 'kg'})</label>
                  <input id="ret-new-qty" className="input num" type="number" min="0" step={bagChoice ? 1 : 'any'} inputMode="decimal"
                    value={newQuantity} onChange={e => { setNewQuantity(e.target.value); setError('') }} />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="ret-new-price">Price / {bagChoice ? 'bag' : 'kg'}</label>
                  <input id="ret-new-price" className="input num" type="number" min="0" step="0.01" inputMode="decimal"
                    value={newPrice} onChange={e => { setNewPrice(e.target.value); setError('') }} />
                </div>
              </div>
            </>
          )}

          {back > 0 && p.leftOver > 0 && (
            <div className="field">
              <label className="field-label" htmlFor="ret-money">Money you gave back by hand</label>
              <input id="ret-money" className="input num" type="number" min="0" max={p.leftOver} step="0.01" inputMode="decimal"
                value={moneyBack ?? p.suggestedMoneyBack.toFixed(2)} onChange={e => { setMoneyBack(e.target.value); setError('') }} />
              <div style={{ fontSize: 12, color: 'var(--text2)', lineHeight: 1.5 }}>
                The client already paid {formatUsd(p.leftOver)} more than needed. What you give back comes off the payment
                {p.credit > 0 ? `, and ${formatUsd(p.credit)} stays as the client's credit` : ''}. The receiver's account does not change.
              </div>
            </div>
          )}

          <div className="field">
            <label className="field-label" htmlFor="ret-reason">Reason (optional)</label>
            <input id="ret-reason" className="input" maxLength={500} value={reason} onChange={e => setReason(e.target.value)} />
          </div>

          {back > 0 && back <= sold && (
            <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse', background: 'var(--surface2)' }}>
              <thead>
                <tr style={{ color: 'var(--text3)', fontSize: 11.5 }}>
                  <th />
                  <th style={{ ...cell, fontWeight: 500 }}>Before</th>
                  <th style={{ ...cell, fontWeight: 500 }}>After</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(([label, was, now]) => (
                  <tr key={label} style={{ borderTop: '1px solid var(--border)' }}>
                    <td style={{ ...cell, textAlign: 'left' }}>{label}</td>
                    <td style={{ ...cell, fontFamily: mono, color: 'var(--text2)' }}>{was}</td>
                    <td style={{ ...cell, fontFamily: mono, fontWeight: 600 }}>{now}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {replacing && back > 0 && p.moved > 0 && (
            <div style={{ fontSize: 12, color: 'var(--text2)' }}>
              {formatUsd(p.moved)} already paid moves to the new invoice{p.replacementDue > 0 ? `; ${formatUsd(p.replacementDue)} is left to pay on it.` : ', which is then fully paid.'}
            </div>
          )}
          {error && <div role="alert" style={{ color: 'var(--red)', fontSize: 13 }}>{error}</div>}
        </div>
        <div className="modal-footer">
          <button className="btn" disabled={save.isPending} onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={save.isPending} onClick={submit}>
            {save.isPending ? 'Saving…' : replacing ? 'Save replacement' : 'Save return'}
          </button>
        </div>
      </div>
    </div>
  )
}
