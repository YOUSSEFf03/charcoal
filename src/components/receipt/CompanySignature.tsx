import { useState } from 'react'

/**
 * Our signature, printed on the delivery receipt and the invoice. The image
 * (public/company-signature.png) is deliberately NOT in git: this repository is
 * public. It lives only on the server. When the file is missing, nothing is
 * drawn and the signature line stays blank.
 */
export const COMPANY_SIGNATURE_URL = '/company-signature.png'

export function CompanySignature({ className }: { className: string }) {
  const [missing, setMissing] = useState(false)
  if (missing) return null
  return <img src={COMPANY_SIGNATURE_URL} alt="" className={className} onError={() => setMissing(true)} />
}
