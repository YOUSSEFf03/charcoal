import { describe, expect, it } from 'vitest'
import { groupByDue, isActive } from './Prospects'

describe('Prospects page helpers', () => {
  it('puts late and today in "Go today", later in "Coming up", no date last', () => {
    const g = groupByDue([
      { id: 'late', nextVisit: '2026-12-01T00:00:00.000Z' },
      { id: 'today', nextVisit: '2026-12-11T00:00:00.000Z' },
      { id: 'later', nextVisit: '2026-12-20T00:00:00.000Z' },
      { id: 'none', nextVisit: null },
    ], '2026-12-11')
    expect(g.due.map(p => p.id)).toEqual(['late', 'today'])
    expect(g.soon.map(p => p.id)).toEqual(['later'])
    expect(g.none.map(p => p.id)).toEqual(['none'])
  })

  it('treats not interested and became client as finished', () => {
    expect(isActive({ status: 'interested' })).toBe(true)
    expect(isActive({ status: 'not_interested' })).toBe(false)
    expect(isActive({ status: 'became_client' })).toBe(false)
  })
})
