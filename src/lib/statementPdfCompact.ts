// Compact Statement of Account — the paper-saving print layout: one slim
// header, small single-line rows across the whole sheet, thin margins, and the
// totals as the table's last rows. Same figures as the normal statement
// (statementPdf.ts); this file only lays them out.
import type { jsPDF as JsPDFDoc } from 'jspdf'
import type { CellInput, RowInput } from 'jspdf-autotable'
import { COMPANY_NAME, type DocCompany } from './companyInfo'
import type { DocLang } from './i18n/docLang'
import { t } from './i18n/docLabels'
import { wrapRtl } from './pdfRtl'
import { cleanPhoneForDisplay } from './phoneDisplay'
import {
  balanceColor, createStatementDoc, describeRowLines, displayName, fmtAmountFor, fmtRowDate, hexRgb,
  periodLine, statementColumnOrder, statusKey, COLUMN_HEAD_KEYS, type ColKey, type StatementPdfConfig, type StatementPdfRow,
} from './statementPdf'

type Rgb = [number, number, number]
const INK: Rgb = [26, 25, 22]
const SOFT: Rgb = [90, 87, 79]
const LINE: Rgb = [200, 196, 186]
const PANEL: Rgb = [240, 238, 232]

// Thin margins, but inside what office printers can physically print.
const MARGIN = 6
const FOOTER_H = 4.5
const WIDTHS: Record<Exclude<ColKey, 'desc'>, number> = { ref: 17, date: 17.5, debit: 21, credit: 21, balance: 24 }
/** Amiri's digits are wider. */
const WIDTHS_AR: typeof WIDTHS = { ref: 19, date: 21, debit: 22, credit: 22, balance: 25 }
const PAD_X = 1.2
/**
 * Row padding range (mm): 4-7mm rows (the normal statement uses about 10mm). The largest one that doesn't need another
 * sheet is used, so the last page fills up instead of ending early.
 */
const PAD_MIN = 0.4
const PAD_STEP = 0.04
const PAD_STEPS = 40

export async function buildCompactStatementPdf(config: StatementPdfConfig, company: DocCompany): Promise<JsPDFDoc> {
  let best = await build(config, company, PAD_MIN)
  const pages = best.getNumberOfPages()
  let low = 0
  let high = PAD_STEPS
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    const next = await build(config, company, PAD_MIN + mid * PAD_STEP)
    if (next.getNumberOfPages() > pages) high = mid - 1
    else {
      low = mid
      best = next
    }
  }
  return best
}

async function build(config: StatementPdfConfig, company: DocCompany, padY: number): Promise<JsPDFDoc> {
  const { autoTable } = await import('jspdf-autotable')
  const { FARAH_LOGO_PNG_BASE64, FARAH_LOGO_ASPECT_RATIO } = await import('./farahLogoBase64')
  const lang: DocLang = config.lang ?? 'en'
  const rtl = lang === 'ar'
  const { doc, font } = await createStatementDoc(lang)
  if (rtl) doc.setLineHeightFactor(1.15)
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const right = pageW - MARGIN
  const contentW = right - MARGIN
  const currency = config.client.currency
  const supplier = config.partyLabel === 'Supplier'
  const money = (n: number) => fmtAmountFor(lang, n, currency)

  const text = (s: string, side: 'start' | 'end', offset: number, y: number, size: number, bold = false, color: Rgb = INK) => {
    doc.setFont(font, bold ? 'bold' : 'normal')
    doc.setFontSize(rtl ? size + 0.8 : size)
    doc.setTextColor(...color)
    const atRight = (side === 'end') !== rtl
    doc.text(s, atRight ? right - offset : MARGIN + offset, y, { align: atRight ? 'right' : 'left' })
  }

  // ── Header: logo + company on one side, title + period on the other ──
  const logoH = 10
  const logoW = logoH * FARAH_LOGO_ASPECT_RATIO
  doc.addImage(FARAH_LOGO_PNG_BASE64, 'PNG', rtl ? right - logoW : MARGIN, MARGIN, logoW, logoH, 'logo', 'FAST')
  text(rtl ? COMPANY_NAME.ar : COMPANY_NAME.en, 'start', logoW + 3, MARGIN + 4.2, 11, true)
  const contact = [rtl ? company.addressAr : company.address, company.phone].filter(Boolean).join('  -  ')
  if (contact) text(contact, 'start', logoW + 3, MARGIN + 8.6, 7.5, false, SOFT)
  text(t(lang, 'statement.title'), 'end', 0, MARGIN + 4.2, 12, true)
  text(periodLine(lang, config.from, config.to), 'end', 0, MARGIN + 8.6, 8, false, SOFT)
  let y = MARGIN + logoH + 1.5
  doc.setDrawColor(...INK)
  doc.setLineWidth(0.4)
  doc.line(MARGIN, y, right, y)

  // ── Party: name on one side, currency on the other, then address / phone ──
  y += rtl ? 4.6 : 4
  text(t(lang, supplier ? 'statement.supplierLine' : 'statement.clientLine', { name: displayName(config) }), 'start', 0, y, 9, true)
  text(t(lang, 'statement.currencyLine', { currency }), 'end', 0, y, 8, false, SOFT)
  const details = [
    (config.client.address ?? '').split('\n').map((s) => s.trim()).filter(Boolean).join(', '),
    cleanPhoneForDisplay(config.client.phone),
  ].filter(Boolean).join('  -  ')
  if (details) {
    doc.setFont(font, 'normal')
    doc.setFontSize(rtl ? 8.3 : 7.5)
    for (const line of doc.splitTextToSize(details, contentW) as string[]) {
      y += rtl ? 4.2 : 3.4
      text(line, 'start', 0, y, 7.5, false, SOFT)
    }
  }
  y += 1.6

  // ── Colour legend on one slim line (wraps only if it must) ──
  if (config.legend?.length) {
    doc.setFont(font, 'normal')
    doc.setFontSize(rtl ? 7.8 : 7)
    y += 0.6
    let x = 0
    for (const entry of config.legend) {
      const label = entry.kind === 'payment' ? t(lang, 'statement.desc.pay.other') : entry.label
      const w = 2.6 + 1 + doc.getTextWidth(label) + 3.2
      if (x > 0 && x + w > contentW) { x = 0; y += 3.6 }
      const sx = rtl ? right - x - 2.6 : MARGIN + x
      doc.setFillColor(...hexRgb(entry.tint))
      doc.setDrawColor(...hexRgb(entry.bar))
      doc.setLineWidth(0.25)
      doc.rect(sx, y, 2.6, 2.6, 'FD')
      text(label, 'start', x + 3.6, y + 2.15, 7, false, SOFT)
      x += w
    }
    y += 3.8
  }

  // ── Table ──
  const order = statementColumnOrder(lang)
  const fontSize = rtl ? 8.6 : 8
  const widths = rtl ? WIDTHS_AR : WIDTHS
  const descW = contentW - Object.values(widths).reduce((a, b) => a + b, 0) - PAD_X * 2
  doc.setFont(font, 'normal')
  doc.setFontSize(fontSize)
  const description = (r: StatementPdfRow) => {
    if (!rtl) return r.desc
    const lines = describeRowLines(lang, r.desc, config.locationNames)
    if (!lines) return wrapRtl(doc, r.desc, descW)
    // Each quantity before its product, so an English product name and the
    // number don't merge into one left-to-right run; then drop the field labels
    // so the row stays on one line.
    const product = `${t(lang, 'statement.desc.product')}: `
    for (let i = 0; i + 1 < lines.length; i++) {
      if (lines[i].startsWith(product)) {
        ;[lines[i], lines[i + 1]] = [lines[i + 1], lines[i]]
        i++
      }
    }
    return wrapRtl(doc, lines.map((s) => s.slice(s.indexOf(': ') + 2)).join(' - '), descW)
  }
  const cellFor = (key: ColKey, r: StatementPdfRow): string => {
    switch (key) {
      case 'ref': return r.ref
      case 'date': return fmtRowDate(lang, r.rawDate)
      case 'desc': return description(r)
      case 'debit': return r.debit ? money(r.debit) : ''
      case 'credit': return r.credit ? money(r.credit) : ''
      case 'balance': return money(r.balance)
    }
  }
  const mirror = (cells: CellInput[]) => (rtl ? [...cells].reverse() : cells)
  // A label across Trans#/Date/Description, then the three amount columns.
  const wideRow = (label: string, debit: string, credit: string, balance: number, fillColor: Rgb, size = fontSize): RowInput => {
    const styles = { fontStyle: 'bold' as const, fillColor, fontSize: size, textColor: INK }
    return mirror([
      { content: label, colSpan: 3, styles: { ...styles, halign: rtl ? 'right' : 'left' } },
      { content: debit, styles: { ...styles, halign: 'right' } },
      { content: credit, styles: { ...styles, halign: 'right' } },
      { content: money(balance), styles: { ...styles, halign: 'right', textColor: balanceColor(balance) as unknown as Rgb } },
    ])
  }
  const body: RowInput[] = [
    wideRow(t(lang, 'statement.openingBalance'), '', '', config.openingBalance, PANEL),
    ...config.rows.map((r): CellInput[] => order.map((key) => ({
      content: cellFor(key, r),
      styles: {
        ...(r.color ? { fillColor: hexRgb(r.color.tint) } : {}),
        ...(key === 'balance' && !r.color ? { textColor: balanceColor(r.balance) as unknown as Rgb } : {}),
      },
    }))),
  ]
  const closing = t(lang, 'statement.closingBalance') + (supplier ? '' : ` - ${t(lang, statusKey(config.closingBalance))}`)
  const closingRow = wideRow(closing, money(config.periodDebitTotal), money(config.periodCreditTotal), config.closingBalance, PANEL, fontSize + 0.7)
  const numeric = (key: ColKey) => key === 'debit' || key === 'credit' || key === 'balance'

  autoTable(doc, {
    startY: y,
    margin: { left: MARGIN, right: MARGIN, top: MARGIN, bottom: MARGIN + FOOTER_H },
    rowPageBreak: 'avoid',
    head: [order.map((key) => ({ content: t(lang, COLUMN_HEAD_KEYS[key]), styles: { halign: numeric(key) || rtl ? 'right' as const : 'left' as const } }))],
    body: [...body, closingRow],
    theme: 'grid',
    styles: {
      font, fontSize, valign: 'middle', textColor: INK, lineColor: LINE, lineWidth: 0.1,
      cellPadding: { top: padY, bottom: padY, left: PAD_X, right: PAD_X },
    },
    headStyles: { fillColor: INK, textColor: [255, 255, 255], fontStyle: 'bold', fontSize },
    columnStyles: Object.fromEntries(order.map((key, i) => [i, {
      ...(key === 'desc' ? { cellWidth: 'auto' as const } : { cellWidth: widths[key] }),
      halign: numeric(key) || rtl ? 'right' as const : 'left' as const,
      ...(key === 'balance' ? { fontStyle: 'bold' as const } : {}),
    }])),
    // Darker strip at the row's start edge (body row 0 is the opening balance).
    didDrawCell: ({ section, row, column, cell }) => {
      if (section !== 'body' || order[column.index] !== 'ref' || row.index === 0) return
      const color = config.rows[row.index - 1]?.color
      if (!color) return
      doc.setFillColor(...hexRgb(color.bar))
      doc.rect(rtl ? cell.x + cell.width - 0.8 : cell.x, cell.y, 0.8, cell.height, 'F')
    },
  })

  const pages = doc.getNumberOfPages()
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p)
    text(`${t(lang, 'statement.title')} - ${displayName(config)}`, 'start', 0, pageH - MARGIN, 7, false, SOFT)
    text(t(lang, 'statement.pageFooter', { page: p, total: pages }), 'end', 0, pageH - MARGIN, 7, false, SOFT)
  }
  return doc
}
