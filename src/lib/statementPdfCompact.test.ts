import { describe, expect, it } from 'vitest'
import { buildStatementPdf, type StatementPdfConfig, type StatementPdfRow } from './statementPdf'
import { buildCompactStatementPdf } from './statementPdfCompact'

const company = { phone: '03454385', address: 'rachiine main road', addressAr: 'رشعين - الطريق الرئيسي', email: '' }

function config(count: number, over: Partial<StatementPdfConfig> = {}): StatementPdfConfig {
  const rows: StatementPdfRow[] = []
  let balance = 100
  for (let i = 0; i < count; i++) {
    const pay = i % 4 === 3
    const debit = pay ? 0 : 148.5
    const credit = pay ? 300 : 0
    balance += debit - credit
    rows.push({
      ref: pay ? 'RV-' + (1000 + i) : 'SI-' + (1000 + i),
      rawDate: new Date(Date.UTC(2026, 9, 1 + (i % 60), 10)).toISOString(),
      desc: pay ? 'Cash Payment' : 'Order Sale · 198.000 kg picking ayin Grade B - Hamra',
      debit, credit, balance,
      color: pay ? { tint: '#d9f2e0', bar: '#2e8b57' } : { tint: '#fde8c8', bar: '#d98a1f' },
    })
  }
  return {
    locationNames: ['Hamra'], client: { name: 'Acme Trading', nameAr: 'شركة أكمي', address: 'Zgharta', phone: '+961 70 111 222', currency: 'USD' },
    from: '2026-10-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z', rows,
    openingBalance: 100,
    periodDebitTotal: rows.reduce((s, r) => s + r.debit, 0),
    periodCreditTotal: rows.reduce((s, r) => s + r.credit, 0),
    closingBalance: balance,
    legend: [{ kind: 'product', label: 'picking ayin', tint: '#fde8c8', bar: '#d98a1f' }, { kind: 'payment', label: 'Payment', tint: '#d9f2e0', bar: '#2e8b57' }] as StatementPdfConfig['legend'],
    ...over,
  }
}

const finalY = (doc: unknown) => (doc as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY
async function textOf(c: StatementPdfConfig) {
  const raw = Buffer.from((await buildCompactStatementPdf(c, company)).output('arraybuffer')).toString('latin1')
  return (raw.match(/BT([\s\S]*?)ET/g) ?? []).join(' ')
}

describe('compact statement', () => {
  it('fits far more rows on a page than the normal statement', async () => {
    const compact = await buildCompactStatementPdf(config(55), company)
    const normal = await buildStatementPdf(config(55), company)
    expect(compact.getNumberOfPages()).toBe(1)
    expect(normal.getNumberOfPages()).toBeGreaterThanOrEqual(3)
  })

  it('stretches the rows a little so a nearly full page ends full', async () => {
    const doc = await buildCompactStatementPdf(config(48), company)
    expect(doc.getNumberOfPages()).toBe(1)
    expect(finalY(doc)).toBeGreaterThan(260)
  })

  it.each(['en', 'ar'] as const)('keeps every row and never draws under the footer (%s)', async (lang) => {
    for (const n of [0, 1, 20, 62, 130]) {
      const doc = await buildCompactStatementPdf(config(n, { lang }), company)
      expect(finalY(doc)).toBeLessThanOrEqual(297 - 6 - 4.4)
      expect(doc.getNumberOfPages()).toBeLessThanOrEqual(Math.ceil((n + 2) / 45))
    }
  })

  it('prints the same figures: opening, every ref, totals and closing', async () => {
    const c = config(70)
    const text = await textOf(c)
    for (const r of c.rows) expect(text).toContain(r.ref)
    expect(text).toContain('OPENING BALANCE')
    expect(text).toContain('CLOSING BALANCE')
    const usd = (n: number) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    expect(text).toContain(usd(c.periodDebitTotal))
    expect(text).toContain(usd(c.periodCreditTotal))
    expect(text).toContain(usd(Math.abs(c.closingBalance)))
  })
})

// Set COMPACT_PREVIEW=<dir> to also write sample PDFs for looking at.
if (process.env.COMPACT_PREVIEW) {
  it('writes previews', async () => {
    const { writeFileSync } = await import('node:fs')
    for (const lang of ['en', 'ar'] as const) {
      const doc = await buildCompactStatementPdf(config(58, { lang }), company)
      writeFileSync(process.env.COMPACT_PREVIEW + '/compact-' + lang + '.pdf', Buffer.from(doc.output('arraybuffer')))
    }
  })
}
