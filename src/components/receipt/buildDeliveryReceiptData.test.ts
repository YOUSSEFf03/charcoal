import { describe, expect, it } from 'vitest'
import type { ClientOrderDetail } from '../../lib/types'
import { buildDeliveryReceiptData } from './buildDeliveryReceiptData'

const order = (over: Partial<ClientOrderDetail> = {}) => ({
  id: 'abcdef12-0000-0000-0000-000000000000',
  displayId: 'ORD-0042',
  bagTypeId: null,
  bagType: null,
  bagLines: [],
  pricePerBag: '2',
  totalKgRequested: '100',
  charcoalType: 'Oak',
  grade: 'A',
  currency: 'USD',
  notes: null,
  shipments: [],
  client: { id: 'c1', name: 'Ahmad', nameAr: null, type: 'RESTAURANT', currency: 'USD', address: 'Zgharta' },
  location: null,
  ...over,
}) as unknown as ClientOrderDetail

describe('buildDeliveryReceiptData — Arabic product name', () => {
  const names = [{ name: 'Oak', nameAr: 'سنديان' }, { name: 'de2', nameAr: '' }]

  it('uses the name from Settings, ignoring case and extra spaces', () => {
    const data = buildDeliveryReceiptData(order({ charcoalType: ' oak ' }), [], 'bilingual', names)
    expect(data.items[0].descriptionAr).toBe('سنديان')
  })

  it('shows English only when the product has no Arabic name or the names are unavailable', () => {
    expect(buildDeliveryReceiptData(order({ charcoalType: 'de2' }), [], 'ar', names).items[0].descriptionAr).toBeUndefined()
    expect(buildDeliveryReceiptData(order(), [], 'ar').items[0].descriptionAr).toBeUndefined()
  })
})

describe('buildDeliveryReceiptData — location', () => {
  it('has no location for a single-location client', () => {
    expect(buildDeliveryReceiptData(order(), [], 'en').location).toBeNull()
  })

  it("shows the order's branch name and uses its address", () => {
    const data = buildDeliveryReceiptData(order({ location: { id: 'l1', name: 'Hamra Branch', address: 'Bliss St' } }), [], 'en')
    expect(data.location).toBe('Hamra Branch')
    expect(data.address).toBe('Bliss St')
  })

  it('keeps the client address when the branch has no address', () => {
    const data = buildDeliveryReceiptData(order({ location: { id: 'l1', name: 'Jounieh', address: null } }), [], 'en')
    expect(data.location).toBe('Jounieh')
    expect(data.address).toBe('Zgharta')
  })
})
