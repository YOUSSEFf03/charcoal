// Row colours for the client Statement of Account (screen, PDF, Excel). Pure.
//
// The ONE place that links a product to a colour. Display only — nothing here
// reads or changes an amount. Each family has its own colour; each product in
// it has its own shade. Grades share their product's shade.

export interface RowColor {
  /** Row background, "#RRGGBB". */
  tint: string
  /** Darker strip at the start edge of the row, "#RRGGBB". */
  bar: string
}

export interface LegendEntry extends RowColor {
  label: string
  kind: 'product' | 'payment'
}

interface Family {
  /** Any of these in the product name puts it in this family. */
  match: string[]
  /** Products already in use, each with a fixed shade. */
  products: Record<string, RowColor>
  /** Shades for products added later. */
  extra: RowColor[]
}

const c = (tint: string, bar: string): RowColor => ({ tint, bar })

// The word found in the line's name picks the family. Shades inside a family
// are near each other; families are far apart (statementColors.test.ts measures
// this). Rows print in dark ink only — no red/green text on them.
//
// Order matters: "picking ayin" is Picking, not Ayin, and "waste" wins over
// everything so waste of a product is not mistaken for the product.
const FAMILIES: Family[] = [
  { match: ['waste'], products: {}, extra: [c('#FF70B8', '#B0126B')] },
  {
    match: ['picking'],
    products: {
      'picking colombia': c('#FFB380', '#E08A4A'),
      'picking ayin': c('#FF9D59', '#C2600F'),
      'picking ayin 2': c('#FA8537', '#8F3A0B'),
    },
    extra: [c('#FFA86B', '#A8501A'), c('#FD9148', '#7A2E0A')],
  },
  {
    match: ['ayin', 'aiyin'],
    products: {
      'ayin white bag': c('#FFF59A', '#D9C22E'),
      'ayin blue bag': c('#FFE95E', '#B89600'),
      'ayin blue bag 2': c('#FFDA2B', '#7A6400'),
    },
    extra: [c('#FFEF7C', '#A08A14'), c('#FFE144', '#665400')],
  },
  {
    match: ['bbq'],
    products: { 'bbq hardwood': c('#A8DAFF', '#2E86D1') },
    extra: [c('#B8E2FF', '#5BA3DB'), c('#98D2FC', '#1F6FB2')],
  },
  {
    match: ['acacia', 'acasia'],
    products: { acacia: c('#5EA9F2', '#12488A') },
    extra: [c('#6FB2F4', '#0F3B70'), c('#519DE8', '#0B2E5C')],
  },
  {
    match: ['shisha', 'chicha'],
    products: {
      'chicha charcoal hexg': c('#CFA9FF', '#8158C4'),
      'chicha charcoal hexg b': c('#BA90F5', '#4E2A8C'),
    },
    extra: [c('#C59DFA', '#6238A6'), c('#B387F0', '#9466D6')],
  },
  { match: ['charcoal mix'], products: {}, extra: [c('#BF9B7A', '#6B4A2B')] },
  { match: ['de2'], products: {}, extra: [c('#AEB4BA', '#50575E')] },
]

export const PAYMENT_COLOR: RowColor = c('#9BE3AE', '#1D6B4A')
export const OPENING_COLOR: RowColor = c('#F7F6F3', '#BDB8AB')

/** "ayin blue bag 2 Grade A" → "ayin blue bag 2". */
export function productLabel(product: string): string {
  return product.replace(/\s+grade\s+\S+\s*$/i, '').replace(/\s+/g, ' ').trim()
}

/** Same name → same number, always (so a new product keeps its shade everywhere). */
function stableIndex(name: string, length: number): number {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return h % length
}

/** Colour of a product, or null (no colour) when its name is in no family. */
export function productColor(product: string | null | undefined): RowColor | null {
  const name = productLabel(product ?? '').toLowerCase()
  if (!name) return null
  const family = FAMILIES.find((f) => f.match.some((m) => name.includes(m)))
  if (!family) return null
  return family.products[name] ?? family.extra[stableIndex(name, family.extra.length)]
}

export interface ColorableRow {
  kind: string
  /** Product name written on the line itself — read first. */
  title?: string | null
  /** The order's product — used when the line's name says nothing (e.g. "1.8kg type B"). */
  product?: string | null
}

/** The name that decides the row's colour. */
function colorName(row: ColorableRow): string | null {
  return productColor(row.title) ? row.title! : row.product ?? null
}

export function statementRowColor(row: ColorableRow): RowColor | null {
  if (row.kind === 'payment') return PAYMENT_COLOR
  if (row.kind === 'opening_balance') return OPENING_COLOR
  if (row.kind === 'invoice') return productColor(colorName(row))
  return null
}

/** The colours actually used by these rows: products in order of appearance, then Payment. */
export function statementLegend(rows: ColorableRow[]): LegendEntry[] {
  const products = new Map<string, LegendEntry>()
  let hasPayment = false
  for (const row of rows) {
    if (row.kind === 'payment') hasPayment = true
    const name = row.kind === 'invoice' ? colorName(row) : null
    if (!name) continue
    const color = productColor(name)
    const label = productLabel(name)
    if (color && !products.has(label.toLowerCase())) products.set(label.toLowerCase(), { label, kind: 'product', ...color })
  }
  const legend = [...products.values()]
  if (hasPayment) legend.push({ label: 'Payment', kind: 'payment', ...PAYMENT_COLOR })
  return legend
}
