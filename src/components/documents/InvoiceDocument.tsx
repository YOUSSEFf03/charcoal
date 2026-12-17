import farahLogo from '../../assets/farah-charcoal-logo.png'
import { t } from '../../lib/i18n/docLabels'
import { fmtDocDate, pickName } from '../../lib/i18n/docFormat'
import type { DocLang } from '../../lib/i18n/docLang'
import { COMPANY_NAME, type DocCompany } from '../../lib/companyInfo'
import { invoiceLineView, invoiceStatusKey } from '../../lib/invoiceView'
import { primaryPhoneForDisplay } from '../../lib/phoneDisplay'
import type { InvoiceDetail } from '../../lib/types'
import { CompanySignature } from '../receipt/CompanySignature'
import { Ltr } from '../receipt/Ltr'

/** The invoice prints on 150 x 210 mm paper (the same sheets as the delivery receipt) — see `.ivp` in index.css. */
export const INVOICE_PAPER_WIDTH_MM = 150

/**
 * The printable invoice (presentational only), one 150 x 210 mm sheet. Shared
 * by the /invoice/:id print route and the off-screen PDF render used by the
 * Print / Download / Share dialog, so both always show the same document.
 *
 * English and Arabic use the same layout; Arabic is dir="rtl" lang="ar" with
 * numbers/refs/dates LTR-isolated. Optional details (due date, order ref,
 * location, phone, company contacts) are left out when missing, never "—".
 * All amounts are the server's values; nothing is recalculated.
 * Product column: always "Charcoal products" (+ bag size), never the real
 * product (lib/genericProduct.ts). `bagKgById` gives the bag sizes.
 */
export function InvoiceDocument({ invoice, lang, company, bagKgById }: { invoice: InvoiceDetail; lang: DocLang; company: DocCompany; bagKgById?: Map<string, number> }) {
  const ar = lang === 'ar'
  const fmtDate = (iso: string) => fmtDocDate(lang, iso)
  const displayRef = invoice.displayId ?? invoice.id
  // Real Arabic client name when the API provides one; otherwise the English name. Never invented.
  const clientName = ar
    ? pickName(lang, invoice.client.name, (invoice.client as { nameAr?: string | null }).nameAr)
    : invoice.client.name
  const clientPhone = primaryPhoneForDisplay(invoice.client.phones)
  const orderRef = invoice.order?.displayId ?? null
  const location = invoice.order?.location?.name ?? null
  const status = invoiceStatusKey(invoice.balanceDue)
  const address = ar ? company.addressAr : company.address
  const money = (n: string | number) => <Ltr lang={lang}>{Number(n).toFixed(2)} {invoice.currency}</Ltr>

  return (
    <div className="ivp" dir={ar ? 'rtl' : undefined} lang={ar ? 'ar' : undefined}>
      <header className="ivp-head">
        <div className="ivp-brand">
          <img src={farahLogo} alt="" className="ivp-logo" />
          <div>
            <div className="ivp-company">{ar ? COMPANY_NAME.ar : COMPANY_NAME.en.toUpperCase()}</div>
            {address && <div className="ivp-contact">{address}</div>}
            {company.phone && <div className="ivp-contact"><Ltr lang={lang}>{company.phone}</Ltr></div>}
            {company.email && <div className="ivp-contact"><Ltr lang={lang}>{company.email}</Ltr></div>}
          </div>
        </div>
        <div className="ivp-title-block">
          <div className="ivp-title">{t(lang, 'invoice.taxInvoice')}</div>
          <dl className="ivp-meta">
            <dt>{t(lang, 'invoice.number')}</dt>
            <dd className="ivp-ref" title={invoice.id}><Ltr lang={lang}>{displayRef}</Ltr></dd>
            <dt>{t(lang, 'common.date')}</dt>
            <dd><Ltr lang={lang}>{fmtDate(invoice.issuedAt ?? invoice.createdAt)}</Ltr></dd>
            {invoice.dueDate && (<>
              <dt>{t(lang, 'invoice.due')}</dt>
              <dd><Ltr lang={lang}>{fmtDate(invoice.dueDate)}</Ltr></dd>
            </>)}
            {orderRef && (<>
              <dt>{t(lang, 'invoice.orderRef')}</dt>
              <dd className="ivp-ref"><Ltr lang={lang}>{orderRef}</Ltr></dd>
            </>)}
          </dl>
        </div>
      </header>

      <section className="ivp-client">
        <div className="ivp-client-label">{t(lang, 'common.client')}</div>
        <div className="ivp-client-name">{clientName}</div>
        {location && <div className="ivp-client-line">{t(lang, 'common.location')}: <bdi>{location}</bdi></div>}
        {clientPhone && <div className="ivp-client-line">{t(lang, 'common.phone')}: <Ltr lang={lang}>{clientPhone}</Ltr></div>}
      </section>

      <table className="ivp-table">
        <thead>
          <tr>
            <th className="ivp-c-no">#</th>
            <th>{t(lang, 'invoice.items')}</th>
            <th className="ivp-c-num">{t(lang, 'common.quantity')}</th>
            <th className="ivp-c-num">{t(lang, 'invoice.unitPrice')}</th>
            <th className="ivp-c-num">{t(lang, 'common.amount')}</th>
          </tr>
        </thead>
        <tbody>
          {invoice.lines.map((line, i) => {
            const v = invoiceLineView(lang, line, bagKgById)
            return (
              <tr key={i}>
                <td className="ivp-c-no"><Ltr lang={lang}>{i + 1}</Ltr></td>
                <td><bdi>{v.product}</bdi></td>
                <td className="ivp-c-num">{v.quantity}</td>
                <td className="ivp-c-num">{v.unitPrice && <Ltr lang={lang}>{v.unitPrice}</Ltr>}</td>
                <td className="ivp-c-num"><Ltr lang={lang}>{v.total}</Ltr></td>
              </tr>
            )
          })}
        </tbody>
      </table>

      <div className="ivp-totals">
        <div className="ivp-total-row ivp-total"><span>{t(lang, 'invoice.total')}</span><span>{money(invoice.total)}</span></div>
        <div className="ivp-total-row ivp-paid"><span>{t(lang, 'invoice.paid')}</span><span>{money(invoice.paidAmount)}</span></div>
        {/* balanceDue comes from InvoicesService.findOne() — the same value the
            Invoice Detail page shows; never recomputed here. */}
        <div className="ivp-total-row ivp-due" data-owed={status === 'owed' ? '' : undefined}>
          <span>{t(lang, 'invoice.balanceDue')}</span><span>{money(invoice.balanceDue)}</span>
        </div>
        <div className="ivp-status" data-status={status}>{t(lang, `invoice.status.${status}`)}</div>
      </div>

      <div className="ivp-sigs">
        <div className="ivp-sig">
          <div className="ivp-sig-line"><CompanySignature className="ivp-sig-img" /></div>
          <div className="ivp-sig-label">{t(lang, 'invoice.companySignature')}</div>
        </div>
        <div className="ivp-sig">
          <div className="ivp-sig-line" />
          <div className="ivp-sig-label">{t(lang, 'invoice.clientSignature')}</div>
        </div>
      </div>
    </div>
  )
}

export default InvoiceDocument
