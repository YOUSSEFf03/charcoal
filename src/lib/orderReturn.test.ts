import { describe, it, expect } from 'vitest'
import { previewReturn } from './orderReturn'

const base = { sold: 100, unitPrice: 0.6, invoiceTotal: 60, paid: 60, clientBalance: 0, quantity: 85, replacement: null, moneyBack: null }

describe('previewReturn (same results as order-returns.integration-spec.ts)', () => {
  it('paid return: 51 given back, balance stays 0', () => {
    expect(previewReturn(base)).toMatchObject({ kept: 15, newTotal: 9, leftOver: 51, moneyBack: 51, credit: 0, newBalance: 0 })
  })
  it('unpaid return: client owes 9', () => {
    expect(previewReturn({ ...base, paid: 0, clientBalance: 60 })).toMatchObject({ leftOver: 0, moneyBack: 0, newBalance: 9 })
  })
  it('part paid: only what is above the new total', () => {
    expect(previewReturn({ ...base, paid: 30, clientBalance: 30 })).toMatchObject({ moneyBack: 21, newBalance: 0 })
  })
  it('typed amount: the rest is credit', () => {
    expect(previewReturn({ ...base, moneyBack: 20 })).toMatchObject({ credit: 31, newBalance: -31 })
  })
  it('everything back', () => {
    expect(previewReturn({ ...base, quantity: 100 })).toMatchObject({ kept: 0, newTotal: 0, moneyBack: 60, newBalance: 0 })
  })
  it('replacement: same price, more, cheaper', () => {
    const replace = (quantity: number, price: number) => previewReturn({ ...base, replacement: { quantity, price } })
    expect(replace(85, 0.6)).toMatchObject({ moved: 51, replacementDue: 0, newBalance: 0 })
    expect(replace(200, 0.6)).toMatchObject({ moved: 51, replacementDue: 69, newBalance: 69 })
    expect(replace(85, 0.5)).toMatchObject({ moved: 42.5, leftOver: 8.5, moneyBack: 0, credit: 8.5, newBalance: -8.5 })
  })
})
