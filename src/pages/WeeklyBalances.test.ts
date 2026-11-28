import { describe, it, expect } from 'vitest'
import { trendOf, latestTrend } from './WeeklyBalances'

describe('weekly balance trend', () => {
  it('compares two weeks', () => {
    expect(trendOf('100', '150')).toBe('up')
    expect(trendOf('100', '100.004')).toBe('same')
    expect(trendOf('100', '40')).toBe('down')
    expect(trendOf(null, '40')).toBeNull()
  })
  it('latest week vs the one before', () => {
    const base = { id: 'c', name: 'A', nameAr: null, type: 'shop', currency: 'USD', isActive: true, now: '0' }
    expect(latestTrend({ ...base, before: '50', balances: ['80', '60'] })).toEqual({ trend: 'down', change: -20 })
    expect(latestTrend({ ...base, before: '50', balances: ['70'] })).toEqual({ trend: 'up', change: 20 })
    expect(latestTrend({ ...base, before: null, balances: ['70'] })).toEqual({ trend: null, change: null })
  })
})
