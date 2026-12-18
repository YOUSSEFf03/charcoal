// Pure display helpers for the printable invoice (InvoiceDocument). They only
// reformat values already on the invoice — nothing is calculated or invented,
// so the printed totals are exactly the server's total / paidAmount / balanceDue.

import type { DocLang } from './i18n/docLang'
import { unitLabel } from './i18n/docFormat'
import { formatUnitPrice } from './money'
import { trimQuantity } from './statementDescription'
import { bagKg, genericBagProduct, genericProduct } from './genericProduct'
import type { InvoiceLineItem } from './types'

export interface InvoiceLineView {
  /** Always the generic "Charcoal products" (+ bag size) — never the real product. */
  product: string
  /** Quantity with its unit, e.g. "500 كغ" / "14 كيس". */
  quantity: string
  /** Unit price, 2 or 3 decimals (no currency); null when the line has none (left out, never "NaN"). */
  unitPrice: string | null
  /** Line total, 2 decimals (no currency). */
  total: string
}

const money2 = (n: string | number) => Number(n).toFixed(2)
const optPrice = (n: string | number | null | undefined) =>
  n === null || n === undefined || n === '' || !Number.isFinite(Number(n)) ? null : formatUnitPrice(n)

/** One invoice line split into labelled parts for the structured Arabic layout. */
/**
 * The product column never shows the real product (lib/genericProduct.ts):
 * KG lines say "Charcoal products", bag lines "Charcoal products – 10 KG".
 * @param bagKgById bag type id -> nominal kg (from the bag type list); without
 *   it the size is read from the bag type name when it has one.
 */
export function invoiceLineView(lang: DocLang, line: InvoiceLineItem, bagKgById?: Map<string, number>): InvoiceLineView {
  if (line.saleUnit === 'KG') {
    return {
      product: genericProduct(lang),
      quantity: `${trimQuantity(line.kgQuantity)} ${unitLabel(lang, 'KG')}`,
      unitPrice: optPrice(line.pricePerKg),
      total: money2(line.lineTotal),
    }
  }
  return {
    product: genericBagProduct(lang, bagKg(line.bagTypeId, line.bagTypeName, bagKgById)),
    quantity: `${line.qty} ${unitLabel(lang, 'BAG')}`,
    unitPrice: optPrice(line.pricePerBag),
    total: money2(line.lineTotal),
  }
}

export type InvoiceStatusKey = 'owed' | 'paid' | 'overpaid'

/** Payment status from the server's balanceDue (total − paidAmount). */
export function invoiceStatusKey(balanceDue: string | number): InvoiceStatusKey {
  const b = Number(balanceDue)
  if (b > 0.004) return 'owed'
  if (b < -0.004) return 'overpaid'
  return 'paid'
}
