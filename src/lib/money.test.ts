import { describe, expect, it } from 'vitest'
import { formatUnitPrice, unitPriceString } from './money'

describe('unit prices', () => {
  it('are sent with every decimal, at least 2', () => {
    expect([1.1, 0.134, 2, 12000, 0.1340033].map(unitPriceString)).toEqual(['1.10', '0.134', '2.00', '12000.00', '0.134003'])
  })
  it('are shown with 2 decimals, or 3 when needed', () => {
    expect(['1.10', '0.134003', '0.14', '2.000001', 1.005].map(formatUnitPrice)).toEqual(['1.10', '0.134', '0.14', '2.00', '1.005'])
  })
})
