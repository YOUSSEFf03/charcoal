import { roundDp } from './money'
import type { InvoicePaidLine } from './types'

// Plain-text "what was sold" lines for the Dashboard Payments received and
// Order activities tables, e.g. "ayin white bag 1 Grade A · 500 kg × $1.10/kg".

/** $1.10, $0.134 — at least 2 decimals, up to 3 (some kg prices have 3). */
export function unitPrice(v: string | number | undefined | null) {
  const n = roundDp(typeof v === 'number' ? v : parseFloat(v ?? ''), 3)
  if (!Number.isFinite(n)) return ''
  const d = Math.abs(n * 100 - Math.round(n * 100)) < 1e-6 ? 2 : 3
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
}

/**
 * One text line per product: name · quantity × unit price. Each group is one
 * invoice (its stored lines + the order's charcoal type, which a BAG line does
 * not name itself). The same product at the same price across invoices is
 * added up into one line.
 */
export function summarizeInvoiceLines(groups: { lines?: InvoicePaidLine[] | null; charcoal?: string | null }[]): string[] {
  const rows = new Map<string, { name: string; unit: 'kg' | 'bag'; qty: number; price: string }>()
  for (const g of groups) {
    const charcoal = g.charcoal ?? undefined
    for (const l of g.lines ?? []) {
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

/** Total kg and bags across invoice lines (for the page totals). */
export function lineQuantities(lines: InvoicePaidLine[] | null | undefined) {
  let kg = 0
  let bags = 0
  for (const l of lines ?? []) {
    if (l.saleUnit === 'BAG') bags += Number(l.qty ?? 0) || 0
    else kg += parseFloat(l.kgQuantity ?? '0') || 0
  }
  return { kg, bags }
}
