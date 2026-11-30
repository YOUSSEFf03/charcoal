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

// Order matters: "picking ayin" is Picking, not Ayin, and "waste" wins over
// everything so waste of a product is not mistaken for the product.
const FAMILIES: Family[] = [
  { match: ['waste'], products: {}, extra: [c('#E6E6E6', '#808080')] },
  {
    match: ['picking'],
    products: {
      'picking colombia': c('#FFF0E4', '#EDA36B'),
      'picking ayin': c('#FFE5D4', '#DB7A1F'),
      'picking ayin 2': c('#FFD9BC', '#B85F0E'),
    },
    extra: [c('#FFE9DB', '#C98A52'), c('#FCDDC8', '#9C5A22'), c('#FFE6D9', '#E0712F')],
  },
  {
    match: ['ayin', 'aiyin'],
    products: {
      'ayin white bag': c('#FFF9E0', '#EBCB4A'),
      'ayin blue bag': c('#FFF1B8', '#DDB100'),
      'ayin blue bag 2': c('#FFE78A', '#B89300'),
    },
    extra: [c('#FFF5CC', '#C9A227'), c('#FBEDA3', '#8F7400'), c('#FFEE9E', '#F2C300')],
  },
  {
    match: ['bbq'],
    products: { 'bbq hardwood': c('#E1EEFC', '#3B82D6') },
    extra: [c('#E6F1FD', '#82B4E8'), c('#D2E6FB', '#2F6FBF'), c('#E0EEF9', '#5B9BD5')],
  },
  {
    match: ['acacia', 'acasia'],
    products: { acacia: c('#CCE2F9', '#1D5FAE') },
    extra: [c('#CFE2F8', '#164A88'), c('#D2E5F9', '#2A73C8')],
  },
  {
    match: ['shisha', 'chicha'],
    products: {
      'chicha charcoal hexg': c('#EDE6F9', '#8158C4'),
      'chicha charcoal hexg b': c('#E6DCF7', '#6238A6'),
    },
    extra: [c('#F0E9FA', '#A98BD9'), c('#E8DEF8', '#4E2A8C'), c('#EAE1FA', '#9466D6')],
  },
  { match: ['charcoal mix'], products: {}, extra: [c('#EDE6DF', '#8C7562')] },
  { match: ['de2'], products: {}, extra: [c('#E8DFD5', '#6B5544')] },
]

export const PAYMENT_COLOR: RowColor = c('#D5F0DF', '#1D6B4A')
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
  product?: string | null
}

export function statementRowColor(row: ColorableRow): RowColor | null {
  if (row.kind === 'payment') return PAYMENT_COLOR
  if (row.kind === 'opening_balance') return OPENING_COLOR
  if (row.kind === 'invoice') return productColor(row.product)
  return null
}

/** The colours actually used by these rows: products in order of appearance, then Payment. */
export function statementLegend(rows: ColorableRow[]): LegendEntry[] {
  const products = new Map<string, LegendEntry>()
  let hasPayment = false
  for (const row of rows) {
    if (row.kind === 'payment') hasPayment = true
    if (row.kind !== 'invoice' || !row.product) continue
    const color = productColor(row.product)
    const label = productLabel(row.product)
    if (color && !products.has(label.toLowerCase())) products.set(label.toLowerCase(), { label, kind: 'product', ...color })
  }
  const legend = [...products.values()]
  if (hasPayment) legend.push({ label: 'Payment', kind: 'payment', ...PAYMENT_COLOR })
  return legend
}
