import { useQuery, useQueryClient } from '@tanstack/react-query'
import { DocumentActionDialog } from './DocumentActionDialog'
import { invoiceQuery } from './documentQueries'
import { InvoiceDocument, INVOICE_PAPER_WIDTH_MM } from '../documents/InvoiceDocument'
import { loadDocCompany } from '../../lib/companyInfo'
import { clientPhoneContacts } from '../../lib/share/contacts'
import { openPrintRoute } from '../../lib/share/printRoute'
import { renderElementToPdfFile } from '../../lib/share/renderDocument'
import { downloadFile } from '../../lib/share'
import { t } from '../../lib/i18n/docLabels'
import type { DocLang, ReceiptLang } from '../../lib/i18n/docLang'

export interface InvoiceActionDialogProps {
  open: boolean
  onClose: () => void
  invoiceId: string
  /** Human-readable reference (e.g. INV-0042); falls back to the id. */
  displayId?: string | null
}

const toDocLang = (l: ReceiptLang): DocLang => (l === 'ar' ? 'ar' : 'en')

/**
 * Print / Download PDF / Share dialog for an invoice. Print opens the
 * existing /invoice/:id route with ?lang=; Download and Share render the same
 * InvoiceDocument off-screen into a PDF. Contacts come from the invoice's client.
 */
export function InvoiceActionDialog(props: InvoiceActionDialogProps) {
  if (!props.open) return null
  return <Body {...props} />
}

function Body({ open, onClose, invoiceId, displayId }: InvoiceActionDialogProps) {
  const qc = useQueryClient()
  const { data } = useQuery(invoiceQuery(invoiceId))
  const ref = displayId ?? data?.displayId ?? invoiceId

  const buildFile = async (l: ReceiptLang) => {
    const lang = toDocLang(l)
    const [invoice, company] = await Promise.all([
      qc.fetchQuery({ ...invoiceQuery(invoiceId), staleTime: 30_000 }),
      loadDocCompany(),
    ])
    return renderElementToPdfFile(
      <div className="ivp-pdf"><InvoiceDocument invoice={invoice} lang={lang} company={company} /></div>,
      `Invoice ${invoice.displayId ?? invoice.id}${lang === 'ar' ? ' (AR)' : ''}.pdf`,
      // 150mm = 567px: one 150 x 210 mm page, the same as the printed sheet.
      { widthPx: 567, paperWidthMm: INVOICE_PAPER_WIDTH_MM },
    )
  }

  return (
    <DocumentActionDialog
      open={open}
      onClose={onClose}
      title={`Invoice ${ref}`}
      languages={['en', 'ar']}
      defaultLang="en"
      contacts={clientPhoneContacts(data?.client.phones, data?.client.name)}
      whatsappTarget={data?.client.id ? { documentType: 'invoice', documentId: invoiceId, customerId: data.client.id } : null}
      shareMessage={(l) => t(toDocLang(l), 'msg.invoice', { ref, company: t(toDocLang(l), 'common.company') })}
      actions={{
        print: (l) => openPrintRoute(`/invoice/${invoiceId}`, toDocLang(l)),
        download: async (l) => downloadFile(await buildFile(l)),
        buildFile,
      }}
    />
  )
}

export default InvoiceActionDialog
