import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { useParams } from 'react-router-dom'
import { useOrder } from '../hooks/useOrders'
import { useBagTypes } from '../hooks/useBagTypes'
import { useCompanyInfo } from '../hooks/useSettings'
import { toDocCompany } from '../lib/companyInfo'
import { useProductNames } from '../hooks/useProductNames'
import { buildDeliveryReceiptData } from '../components/receipt/buildDeliveryReceiptData'
import { useDocLang } from '../lib/i18n/useDocLang'
import { DocLangToggle } from '../components/ui/DocLangToggle'
import { DeliveryReceiptDocument } from '../components/receipt/DeliveryReceiptDocument'

const RECEIPT_LANG_OPTIONS = ['bilingual', 'en', 'ar'] as const

const PX_PER_MM = 96 / 25.4
/** A5 is 210mm tall; aim a hair under so rounding never spills onto a second sheet. */
const A5_FIT_HEIGHT_PX = 209 * PX_PER_MM

/**
 * Grows the receipt's text until the content is as tall as an A5 sheet, so the
 * printed page is filled instead of leaving the bottom empty (few items) and
 * shrinks it if there are many items. Re-fits when fonts/images finish loading
 * and right before printing.
 */
function FitToA5({ children, fitKey }: { children: ReactNode; fitKey: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const page = ref.current?.querySelector<HTMLElement>('.dr-page')
    if (!page) return
    const fit = () => {
      page.style.minHeight = '0'
      page.style.height = 'auto'
      const fits = () => page.scrollHeight <= A5_FIT_HEIGHT_PX && page.scrollWidth <= page.clientWidth + 1
      let lo = 6
      let hi = 22
      for (let i = 0; i < 14; i++) {
        const mid = (lo + hi) / 2
        page.style.fontSize = `${mid}px`
        if (fits()) lo = mid
        else hi = mid
      }
      page.style.fontSize = `${Math.floor(lo * 100) / 100}px`
      page.style.minHeight = ''
      page.style.height = ''
    }
    fit()
    let alive = true
    document.fonts?.ready.then(() => alive && fit())
    const imgs = Array.from(page.querySelectorAll('img'))
    imgs.forEach((img) => img.addEventListener('load', fit))
    window.addEventListener('beforeprint', fit)
    return () => {
      alive = false
      imgs.forEach((img) => img.removeEventListener('load', fit))
      window.removeEventListener('beforeprint', fit)
    }
  }, [fitKey])
  return <div ref={ref}>{children}</div>
}

/**
 * Standalone printable Delivery Receipt — opened from OrderDetail.tsx via
 * <a href="/orders/:id/delivery-receipt" target="_blank">, same convention
 * as InvoicePrint.tsx ("/invoice/:id"). Real HTML/CSS document (see
 * DeliveryReceiptDocument), printed via window.print() on 150 x 210 mm paper
 * (@page rule below) — no PDF/canvas/screenshot step.
 */
export default function DeliveryReceiptPrint() {
  const { id } = useParams<{ id: string }>()
  const orderQ = useOrder(id ?? '')
  const bagTypesQ = useBagTypes()
  const companyQ = useCompanyInfo()
  const order = orderQ.data
  // ?lang=bilingual|en|ar — absent keeps the historical bilingual layout.
  const [lang, setLang] = useDocLang({ allowBilingual: true, fallback: 'bilingual' })

  const bagTypes = bagTypesQ.data ?? []
  // Never blocks the receipt: if the names can't be loaded it prints in English.
  const productNamesQ = useProductNames()

  if (orderQ.isLoading || bagTypesQ.isLoading || companyQ.isLoading || productNamesQ.isLoading) {
    return (
      <div style={{ minHeight: '100vh', background: '#f5f5f5', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ width: 32, height: 32, border: '3px solid #ddd', borderTopColor: '#1a1a1a', borderRadius: '50%', animation: 'drprint-spin 0.8s linear infinite' }} />
        <style>{`@keyframes drprint-spin { to { transform: rotate(360deg); } }`}</style>
      </div>
    )
  }

  if (orderQ.isError || !order) {
    const status = (orderQ.error as any)?.status as number | undefined
    const msg =
      status === 401 ? 'Authentication required' :
      status === 404 ? 'Order not found' :
      'Failed to load order'
    return (
      <div style={{ minHeight: '100vh', background: '#f5f5f5', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 15, color: '#666' }}>
        {msg}
      </div>
    )
  }

  if (!companyQ.data) {
    return (
      <div style={{ minHeight: '100vh', background: '#f5f5f5', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 15, color: '#666' }}>
        Failed to load company details
      </div>
    )
  }

  const orderDisplay = order.displayId ?? `#${order.id.slice(0, 8).toUpperCase()}`
  const data = buildDeliveryReceiptData(order, bagTypes, lang, productNamesQ.data)

  return (
    <div className="dr-print-shell" style={{ minHeight: '100vh', background: '#e9e8e4', display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '28px 16px 60px' }}>
      <div className="no-print" style={{ width: '100%', maxWidth: 640, display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, gap: 12, flexWrap: 'wrap' }}>
        <div style={{ fontSize: 13, color: '#555' }}>
          Delivery Receipt&nbsp;<strong style={{ fontFamily: "'IBM Plex Mono', monospace" }} title={order.id}>{orderDisplay}</strong>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <DocLangToggle value={lang} onChange={setLang} options={RECEIPT_LANG_OPTIONS} />
          <span style={{ fontSize: 12.5, fontWeight: 600, color: '#555' }}>A5</span>
          <button
            onClick={() => window.print()}
            style={{ padding: '8px 18px', background: '#1a1a1a', color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}
          >
            <i className="ti ti-printer" style={{ fontSize: 15 }} /> Print
          </button>
        </div>
      </div>

      <FitToA5 fitKey={JSON.stringify([data, lang, companyQ.data])}>
        <DeliveryReceiptDocument data={data} company={toDocCompany(companyQ.data)} lang={lang} />
      </FitToA5>

      <style>{`
        @page { size: 150mm 210mm; margin: 0; }
        @media print {
          .no-print { display: none !important; }
          body { background: #fff; }
        }
      `}</style>
    </div>
  )
}
