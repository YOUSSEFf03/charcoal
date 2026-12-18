import { roundDp } from './money'

/** What the Return / Replace dialog needs to know about the order. */
export interface ReturnInput {
  sold: number
  unitPrice: number
  invoiceTotal: number
  paid: number
  clientBalance: number | null
  quantity: number
  replacement: { quantity: number; price: number } | null
  /** Typed amount; null = not typed, use the suggestion. */
  moneyBack: number | null
}

/**
 * Before/after numbers of a return, the same rules as the backend's
 * OrderReturnsService (which decides; this is only the preview).
 */
export function previewReturn(i: ReturnInput) {
  const kept = roundDp(i.sold - i.quantity, 3)
  const newTotal = kept <= 0 ? 0 : roundDp(kept * i.unitPrice)
  const released = Math.max(0, roundDp(i.paid - newTotal))
  const replacementTotal = i.replacement ? roundDp(i.replacement.quantity * i.replacement.price) : 0
  const moved = Math.min(released, replacementTotal)
  const leftOver = roundDp(released - moved)
  // Plain return: give it all back. Replacement: keep it as the client's credit.
  const suggestedMoneyBack = i.replacement ? 0 : leftOver
  const moneyBack = i.moneyBack ?? suggestedMoneyBack
  return {
    kept,
    newTotal,
    replacementTotal,
    moved,
    leftOver,
    suggestedMoneyBack,
    moneyBack,
    credit: roundDp(leftOver - moneyBack),
    replacementDue: roundDp(replacementTotal - moved),
    newBalance: i.clientBalance === null ? null
      : roundDp(i.clientBalance - i.invoiceTotal + newTotal + replacementTotal + moneyBack),
  }
}
