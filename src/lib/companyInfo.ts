import { api } from './api'

/** Settings → Company, as returned by GET /settings/company-info. */
export interface CompanyInfo {
  name: string
  phone: string
  address: string
  addressAr: string
  taxNo: string
  email: string
  footer: string
}

/** Company name as printed on generated documents. */
export const COMPANY_NAME = {
  en: 'Farah Charcoal',
  ar: 'فرح للفحم',
}

/**
 * Our contact details for printed documents and PDFs. They come from Settings
 * only — there is deliberately no built-in fallback, so a made-up number can
 * never reach paper. A blank field is simply not printed.
 */
export interface DocCompany {
  phone: string
  address: string
  addressAr: string
  email: string
}

export function toDocCompany(info: Partial<CompanyInfo>): DocCompany {
  const address = info.address?.trim() ?? ''
  return {
    phone: info.phone?.trim() ?? '',
    address,
    addressAr: info.addressAr?.trim() || address,
    email: info.email?.trim() ?? '',
  }
}

/** Always asks the server, so a document built right after a Settings change is correct. */
export async function loadDocCompany(): Promise<DocCompany> {
  return toDocCompany((await api.get<CompanyInfo>('/settings/company-info')).data)
}
