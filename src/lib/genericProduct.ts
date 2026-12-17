// Papers handed to clients (delivery receipt, invoice) never print the real
// product name: every line says "Charcoal products" (user's choice,
// 2026-12-17). The bag size / grade stays. Screens, statements and reports
// keep the real names.

import type { DocLang } from './i18n/docLang'
import { unitLabel } from './i18n/docFormat'

export const GENERIC_PRODUCT_EN = 'Charcoal products'
export const GENERIC_PRODUCT_AR = 'منتجات الفحم'

export const genericProduct = (lang: DocLang) => (lang === 'ar' ? GENERIC_PRODUCT_AR : GENERIC_PRODUCT_EN)

/** Bag size in kg: from the bag type list, else read from a name like "ayin mix bag 10kg"; null if unknown. */
export function bagKg(bagTypeId: string | undefined, bagTypeName: string | undefined, kgById?: Map<string, number>): number | null {
  const known = bagTypeId ? kgById?.get(bagTypeId) : undefined
  if (known !== undefined && Number.isFinite(known) && known > 0) return known
  const m = /(\d+(?:[.,]\d+)?)\s*kg/i.exec(bagTypeName ?? '')
  return m ? Number(m[1].replace(',', '.')) : null
}

/** "Charcoal products – 10 KG" / "منتجات الفحم – 10 كغ"; just the generic name when the size is unknown. */
export function genericBagProduct(lang: DocLang, kg: number | null): string {
  return kg === null ? genericProduct(lang) : `${genericProduct(lang)} – ${kg} ${unitLabel(lang, 'KG')}`
}

/** bag type id -> nominal kg, for bagKg(). */
export function bagKgMap(bagTypes: { id: string; nominalKg: string | number }[] | undefined): Map<string, number> {
  return new Map((bagTypes ?? []).map((b) => [b.id, Number(b.nominalKg)]))
}
