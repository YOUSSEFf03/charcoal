import { describe, it, expect } from 'vitest'
import { OPENING_COLOR, PAYMENT_COLOR, productColor, productLabel, statementLegend, statementRowColor } from './statementColors'

// Every product name in use on 2026-11-30.
const ALL = ['ayin white bag', 'ayin blue bag', 'ayin blue bag 2', 'picking colombia', 'picking ayin', 'picking ayin 2',
  'BBQ Hardwood', 'acacia', 'chicha charcoal hexg', 'chicha charcoal hexg B', 'Waste charcoal', 'charcoal mix', 'de2']

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

describe('statement colours', () => {
  it('gives every product in use its own shade', () => {
    const tints = ALL.map((p) => productColor(p)?.tint)
    expect(tints).not.toContain(undefined)
    expect(new Set([...tints, PAYMENT_COLOR.tint, OPENING_COLOR.tint]).size).toBe(ALL.length + 2)
  })

  it('shares the shade across grades, case and spacing', () => {
    const base = productColor('picking ayin')
    for (const p of ['picking ayin Grade A', 'picking ayin Grade B', 'Picking  Ayin Grade C']) expect(productColor(p)).toEqual(base)
    expect(productLabel('ayin blue bag 2 Grade A')).toBe('ayin blue bag 2')
  })

  it('"picking ayin" is picking; other spellings join their family', () => {
    expect(productColor('picking ayin')?.tint).toBe('#FFE5D4')
    for (const p of ['aiyin mix bag 10kg', 'acasia', 'shisha cubes', 'new ayin', 'BBQ new']) expect(productColor(p)).not.toBeNull()
  })

  it('unknown or missing products have no colour', () => {
    for (const p of ['something else', '', null, undefined]) expect(productColor(p)).toBeNull()
  })

  it('payments share one colour; carried-forward is off-white; others none', () => {
    expect(statementRowColor({ kind: 'payment' })).toEqual(PAYMENT_COLOR)
    expect(statementRowColor({ kind: 'opening_balance' })).toEqual(OPENING_COLOR)
    expect(statementRowColor({ kind: 'fill_pickup' })).toBeNull()
  })

  it('legend lists each product once, payment last, unknown names left out', () => {
    expect(statementLegend([
      { kind: 'payment' },
      { kind: 'invoice', product: 'acacia Grade A' },
      { kind: 'invoice', product: 'Acacia Grade B' },
      { kind: 'invoice', product: 'mystery' },
      { kind: 'invoice', product: 'BBQ Hardwood' },
    ]).map((l) => l.label)).toEqual(['acacia', 'BBQ Hardwood', 'Payment'])
  })

  it('text stays readable on every shade (ink, owed red, green, blue)', () => {
    const low: string[] = []
    for (const bg of [...ALL.map((p) => productColor(p)!.tint), PAYMENT_COLOR.tint, OPENING_COLOR.tint]) {
      for (const fg of ['#1A1916', '#B03A2E', '#1D6B4A', '#1D4ED8']) {
        if (contrast(bg, fg) < 4.5) low.push(`${fg} on ${bg} ${contrast(bg, fg).toFixed(2)}`)
      }
    }
    expect(low).toEqual([])
  })
})
