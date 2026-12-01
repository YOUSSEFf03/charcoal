import { api } from './api'

/** A product (charcoal type) and the Arabic name the owner typed for it ('' = none yet). */
export interface ProductName {
  name: string
  nameAr: string
}

export const PRODUCT_NAMES_KEY = ['settings', 'product-names'] as const

export async function fetchProductNames(): Promise<ProductName[]> {
  return (await api.get<ProductName[]>('/settings/product-names')).data
}

/** Same rule as the backend: case and extra spaces don't matter. */
export const productKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase()

/**
 * Arabic name of a product, or undefined when none was typed — documents then
 * show the English name only. Settings → Products is the only source.
 */
export function productNameAr(names: ProductName[] | undefined, name: string): string | undefined {
  const key = productKey(name)
  return names?.find((p) => productKey(p.name) === key)?.nameAr || undefined
}
