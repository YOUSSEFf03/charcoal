// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { ReactElement } from 'react'

// ---------------------------------------------------------------------------
// Language support for the HTML print pages. Data hooks are mocked so no
// network layer is involved. Routes + query params exercised here:
//   /orders/:id/delivery-receipt?lang=bilingual|en|ar   (absent => bilingual)
//   /invoice/:id?lang=en|ar                             (absent => en)
//   /reports/daily/:date?lang=en|ar                     (absent => en)
// ---------------------------------------------------------------------------

const order = {
  id: 'abcdef12-0000',
  displayId: 'ORD-7',
  bagTypeId: 'bt1',
  pricePerBag: '10',
  totalKgRequested: '100',
  bagLines: [{ bagTypeId: 'bt1', quantity: 3 }],
  bagType: { nominalKg: '5' },
  charcoalType: 'Restaurant Grade',
  grade: 'A',
  shipments: [],
  client: { name: 'Acme Co', nameAr: 'شركة أكمي', address: 'Beirut' },
  currency: 'USD',
  notes: null,
}

vi.mock('../hooks/useOrders', () => ({ useOrder: () => ({ data: order, isLoading: false, isError: false }) }))
vi.mock('../hooks/useBagTypes', () => ({
  useBagTypes: () => ({ data: [{ id: 'bt1', nominalKg: '5' }], isLoading: false }),
}))
vi.mock('../hooks/useProductNames', () => ({ useProductNames: () => ({ data: [], isLoading: false }) }))

const companyInfo = { name: 'farah charcoal', phone: '03454385', address: 'rachiine main road', addressAr: 'رشعين - الطريق الرئيسي', taxNo: '', email: '', footer: '' }
const mockCompany = vi.fn((): unknown => ({ data: companyInfo, isLoading: false, isError: false }))
vi.mock('../hooks/useSettings', () => ({ useCompanyInfo: () => mockCompany() }))

const invoice = {
  id: 'inv-1',
  displayId: 'INV-100',
  issuedAt: '2026-08-03T10:00:00.000Z',
  createdAt: '2026-08-03T10:00:00.000Z',
  dueDate: null,
  currency: 'USD',
  total: '30',
  paidAmount: '10',
  balanceDue: '20',
  client: { id: 'c1', name: 'Acme Co', nameAr: 'شركة أكمي' },
  lines: [{ saleUnit: 'BAG', qty: 3, bagTypeName: '5kg bag', lineTotal: '30' }],
}
vi.mock('../hooks/useInvoices', () => ({ useInvoice: () => ({ data: invoice, isLoading: false, isError: false }) }))

const report = {
  date: '2026-08-03',
  generatedAt: '2026-08-04T08:30:00.000Z',
  summary: {
    totalSales: '100', totalCashCollected: '50', totalCashHandoverExpenses: '1', totalGeneralExpenses: '2',
    totalWorkerCost: '3', totalHandedOver: '40', saleCount: 1, paymentCount: 2,
  },
  sales: [{
    id: 's1', invoiceId: null, invoiceDisplayId: null, source: 'ORDER', date: '2026-08-03', clientId: 'c1',
    client: { id: 'c1', name: 'Acme Co' }, currency: 'USD', description: 'Charcoal', saleTotal: '100',
    paidAmount: '50', remaining: '50', status: 'PARTIAL',
  }],
  payments: [],
  expenses: { cashHandoverExpenses: [], generalExpenses: [], workerCosts: [] },
  cashHandovers: [],
  orders: { created: [], delivered: [] },
  stockMovement: { in: { rawLots: [], packedFromSessions: [] }, out: [] },
  clientReceivables: [],
  employeeSummary: [],
  exceptions: [],
}
vi.mock('../hooks/useReports', () => ({ useDailyReport: () => ({ data: report, isLoading: false, isError: false }) }))

import DeliveryReceiptPrint from './DeliveryReceiptPrint'
import InvoicePrint from './InvoicePrint'
import DailyReportPrint from './DailyReportPrint'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

function renderAt(path: string, route: string, el: ReactElement) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={route} element={el} />
      </Routes>
    </MemoryRouter>,
  )
}

const RECEIPT_ROUTE = '/orders/:id/delivery-receipt'
const receipt = (qs = '') => renderAt(`/orders/o1/delivery-receipt${qs}`, RECEIPT_ROUTE, <DeliveryReceiptPrint />)
const docRoot = (c: HTMLElement) => c.querySelector('.dr-page') as HTMLElement

describe('DeliveryReceiptPrint languages', () => {
  it('no param: bilingual, byte-compatible markup (no dir/lang/data-lang)', () => {
    const { container } = receipt()
    const page = docRoot(container)
    expect(page.hasAttribute('dir')).toBe(false)
    expect(page.hasAttribute('lang')).toBe(false)
    expect(page.hasAttribute('data-lang')).toBe(false)
    expect(within(page).getByText('DELIVERY RECEIPT')).toBeTruthy()
    expect(within(page).getByText('سند تسليم')).toBeTruthy()
    expect(page.querySelector('.dr-bi-row')!.children.length).toBe(2)
    expect(within(page).getByText('شركة أكمي')).toBeTruthy()
    expect(page.querySelector('td.dr-c-unit')!.textContent).toBe('BAG / كيس')
    expect(page.querySelector('td.dr-c-type')!.textContent).toBe('5 KG')
  })

  it('lang=en: English only, LTR', () => {
    const { container } = receipt('?lang=en')
    const page = docRoot(container)
    expect(page.getAttribute('data-lang')).toBe('en')
    expect(page.hasAttribute('dir')).toBe(false)
    expect(within(page).getByText('DELIVERY RECEIPT')).toBeTruthy()
    expect(page.textContent).not.toMatch(/[؀-ۿ]/)
    expect(page.querySelector('td.dr-c-unit')!.textContent).toBe('BAG')
    expect(page.querySelector('.dr-bi-row')!.children.length).toBe(1)
  })

  it('lang=ar: Arabic only, rtl, real nameAr, isolated LTR numbers', () => {
    const { container } = receipt('?lang=ar')
    const page = docRoot(container)
    expect(page.getAttribute('dir')).toBe('rtl')
    expect(page.getAttribute('lang')).toBe('ar')
    expect(within(page).getByText('سند تسليم')).toBeTruthy()
    expect(within(page).getByText('شركة أكمي')).toBeTruthy()
    expect(within(page).getByText('اسم الصنف')).toBeTruthy()
    expect(page.textContent).not.toContain('DELIVERY RECEIPT')
    expect(page.querySelector('td.dr-c-unit')!.textContent).toBe('كيس')
    // The real product is never printed: every line says "منتجات الفحم".
    expect(page.textContent).toContain('منتجات الفحم')
    expect(page.textContent).not.toContain('Restaurant Grade')
    const bdis = page.querySelectorAll('bdi[dir="ltr"]')
    expect(bdis.length).toBeGreaterThan(5)
    expect(page.querySelector('.dr-c-qty bdi')!.textContent).toBe('3')
  })

  it('A5 is the only paper size: no width buttons, @page A5', () => {
    const { container } = receipt('?lang=ar')
    for (const mm of [80, 88, 150, 180, 210]) expect(screen.queryByRole('button', { name: `${mm}mm` })).toBeNull()
    expect(container.innerHTML).toContain('size: 150mm 210mm')
    const page = docRoot(container)
    expect(page.getAttribute('dir')).toBe('rtl')
    expect(within(page).getByText('سند تسليم')).toBeTruthy()
    expect(!!page.querySelector('.dr-c-type')).toBe(true)
  })

  it('toggle offers bilingual / EN / Arabic and switches the document', async () => {
    const user = userEvent.setup()
    const { container } = receipt()
    expect(screen.getByRole('button', { name: 'Bilingual' }).getAttribute('aria-pressed')).toBe('true')
    await user.click(screen.getByRole('button', { name: 'العربية' }))
    expect(docRoot(container).getAttribute('dir')).toBe('rtl')
    await user.click(screen.getByRole('button', { name: 'EN' }))
    expect(docRoot(container).getAttribute('data-lang')).toBe('en')
  })
})

describe('DeliveryReceiptPrint company details', () => {
  const footer = (qs = '') => receipt(qs).container.querySelector('.dr-footer') as HTMLElement

  it('prints the phone and address saved in Settings, never placeholders; blank email left out', () => {
    for (const qs of ['', '?lang=en', '?lang=ar']) {
      const text = footer(qs).textContent!
      expect(text).toContain('03454385')
      expect(text).not.toMatch(/\+961|Zgharta|زغرتا|@/)
      if (qs !== '?lang=ar') expect(text).toContain('rachiine main road')
      if (qs !== '?lang=en') expect(text).toContain('رشعين - الطريق الرئيسي')
      cleanup()
    }
  })

  it('shows an error instead of a receipt when Settings cannot be loaded', () => {
    mockCompany.mockReturnValueOnce({ data: undefined, isLoading: false, isError: true })
    const { container } = receipt()
    expect(docRoot(container)).toBeNull()
    expect(screen.getByText('Failed to load company details')).toBeTruthy()
  })
})

describe('InvoicePrint languages', () => {
  const inv = (qs = '') => renderAt(`/invoice/inv-1${qs}`, '/invoice/:id', <InvoicePrint />)

  it('no param: English 150 x 210 mm sheet, no dir/lang', () => {
    const { container } = inv()
    const card = container.querySelector('.ivp') as HTMLElement
    expect(card.hasAttribute('dir')).toBe(false)
    expect(card.hasAttribute('lang')).toBe(false)
    expect(within(card).getByText('Tax Invoice')).toBeTruthy()
    expect(within(card).getByText('FARAH CHARCOAL')).toBeTruthy()
    expect(within(card).getByText('Invoice #')).toBeTruthy()
    expect(within(card).getByText('Acme Co')).toBeTruthy()
    expect(within(card).getByText('3 Aug 2026')).toBeTruthy()
    expect(within(card).getByText('20.00 USD')).toBeTruthy()
    expect(card.querySelector('bdi[dir="ltr"]')).toBeNull()
    expect(container.innerHTML).toContain('size: 150mm 210mm')
  })

  it('lang=ar: rtl, Arabic labels, nameAr, LTR-isolated numbers', () => {
    const { container } = inv('?lang=ar')
    const card = container.querySelector('.ivp') as HTMLElement
    expect(card.getAttribute('dir')).toBe('rtl')
    expect(card.getAttribute('lang')).toBe('ar')
    expect(within(card).getByText('فاتورة ضريبية')).toBeTruthy()
    expect(within(card).getByText('الرصيد المستحق')).toBeTruthy()
    expect(within(card).getByText('توقيع العميل')).toBeTruthy()
    expect(within(card).getByText('شركة أكمي')).toBeTruthy()
    expect(within(card).getByText('03/08/2026')).toBeTruthy()
    expect(card.querySelectorAll('bdi[dir="ltr"]').length).toBeGreaterThan(4)
  })

  it('lang=ar: structured items, payment status, company address; missing phone/order/price left out', () => {
    const { container } = inv('?lang=ar')
    const card = container.querySelector('.ivp') as HTMLElement
    expect(within(card).getByText('رشعين - الطريق الرئيسي')).toBeTruthy()
    expect(within(card).getByText('البيان')).toBeTruthy()
    expect(within(card).getByText('منتجات الفحم – 5 كغ')).toBeTruthy()
    expect(card.textContent).not.toContain('5kg bag')
    expect(card.querySelector('tbody tr')!.textContent).toContain('3 كيس')
    expect(within(card).getByText('مبلغ مستحق على العميل')).toBeTruthy()
    expect(within(card).queryByText('الهاتف')).toBeNull()
    expect(within(card).queryByText('رقم الطلب')).toBeNull()
    expect(card.textContent).not.toContain('NaN')
    expect(card.textContent).not.toContain('—')
  })

  it('toggle switches to Arabic', async () => {
    const user = userEvent.setup()
    const { container } = inv()
    await user.click(screen.getByRole('button', { name: 'العربية' }))
    expect((container.querySelector('.ivp') as HTMLElement).getAttribute('dir')).toBe('rtl')
  })
})

describe('DailyReportPrint languages', () => {
  const rep = (qs = '') => renderAt(`/reports/daily/2026-08-03${qs}`, '/reports/daily/:date', <DailyReportPrint />)

  it('no param: unchanged English, no dir/lang', () => {
    const { container } = rep()
    const doc = container.querySelector('.day-report') as HTMLElement
    expect(doc.hasAttribute('dir')).toBe(false)
    expect(doc.hasAttribute('lang')).toBe(false)
    expect(within(doc).getByText('Full Day Report')).toBeTruthy()
    expect(within(doc).getByText('Total sales')).toBeTruthy()
    expect(within(doc).getByText('1 sale')).toBeTruthy()
    expect(within(doc).getByText('2 payments')).toBeTruthy()
    expect(within(doc).getAllByText('$100.00').length).toBeGreaterThan(0)
    expect(within(doc).getByText('No exceptions — nothing flagged for this day')).toBeTruthy()
    expect(doc.querySelector('bdi')).toBeNull()
  })

  it('lang=ar: dir=rtl lang=ar, Arabic labels, LTR-isolated amounts', () => {
    const { container } = rep('?lang=ar')
    const doc = container.querySelector('.day-report') as HTMLElement
    expect(doc.getAttribute('dir')).toBe('rtl')
    expect(doc.getAttribute('lang')).toBe('ar')
    expect(within(doc).getByText('تقرير اليوم الكامل')).toBeTruthy()
    expect(within(doc).getByText('إجمالي المبيعات')).toBeTruthy()
    expect(within(doc).getByText('المبيعات')).toBeTruthy()
    expect(within(doc).getByText('الاستثناءات')).toBeTruthy()
    expect(within(doc).getAllByText('100.00 $')[0].tagName).toBe('BDI')
    expect(within(doc).getByText('03/08/2026')).toBeTruthy()
    expect(doc.textContent).not.toContain('Total sales')
  })

  it('toggle switches to Arabic and keeps the route', async () => {
    const user = userEvent.setup()
    const { container } = rep()
    await user.click(screen.getByRole('button', { name: 'العربية' }))
    expect((container.querySelector('.day-report') as HTMLElement).getAttribute('dir')).toBe('rtl')
  })
})
