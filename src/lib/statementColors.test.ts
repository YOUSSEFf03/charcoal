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
    expect(productColor('picking ayin')?.tint).toBe('#FF9D59')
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

  it('dark text stays readable on every shade', () => {
    for (const bg of shades()) expect(contrast(bg, '#1A1916'), bg).toBeGreaterThan(5.5)
  })

  it('reads the name on the line first, then the order product', () => {
    const yellow = productColor('ayin x')!.tint
    expect(statementRowColor({ kind: 'invoice', title: 'aiyin mix bag 10kg', product: 'BBQ Hardwood' })).toEqual(productColor('aiyin mix bag 10kg'))
    expect(distance(productColor('aiyin mix bag 10kg')!.tint, yellow)).toBeLessThan(13)
    expect(statementRowColor({ kind: 'invoice', title: '1.8kg type B', product: 'BBQ Hardwood' })).toEqual(productColor('BBQ Hardwood'))
    expect(statementRowColor({ kind: 'invoice', title: 'Picking ayin new', product: null })).toEqual(productColor('picking ayin new'))
  })

  it('same word = near colours, different word = far colours (new names too)', () => {
    const groups = [
      ['ayin white bag', 'ayin blue bag', 'ayin blue bag 2', 'ayin red', 'aiyin mix bag 10kg', 'new ayin 7'],
      ['picking colombia', 'picking ayin', 'picking ayin 2', 'picking x', 'picking ayin 9'],
      ['BBQ Hardwood', 'bbq a', 'bbq bb', 'bbq ccc'], ['acacia', 'acacia a', 'acacia bb'],
      ['chicha charcoal hexg', 'chicha charcoal hexg B', 'shisha a', 'chicha bb'],
      ['Waste charcoal', 'waste ayin', 'waste x'], ['charcoal mix'], ['de2'],
    ].map((g) => g.map((n) => productColor(n)!.tint)).concat([[PAYMENT_COLOR.tint], [OPENING_COLOR.tint]])
    const bad: string[] = []
    groups.forEach((g, i) => {
      for (const x of g) for (const y of g) if (distance(x, y) > 13) bad.push(`same family far: ${x} ${y} ${distance(x, y).toFixed(1)}`)
      for (const h of groups.slice(i + 1)) for (const x of g) for (const y of h) if (distance(x, y) < 8) bad.push(`families close: ${x} ${y} ${distance(x, y).toFixed(1)}`)
    })
    expect(bad).toEqual([])
    const waste = productColor('Waste charcoal')!.tint
    for (const other of shades()) if (other !== waste) expect(distance(waste, other), other).toBeGreaterThan(13)
  })
})

const shades = () => [...ALL.map((p) => productColor(p)!.tint), PAYMENT_COLOR.tint, OPENING_COLOR.tint]

/** Perceived distance (OKLab × 100): about 2 is barely visible. */
function distance(x: string, y: string): number {
  const lab = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const v = parseInt(hex.slice(i, i + 2), 16) / 255
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    })
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s]
  }
  const [p, q] = [lab(x), lab(y)]
  return Math.hypot(...p.map((v, i) => v - q[i])) * 100
}
