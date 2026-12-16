import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Topbar from '../components/layout/Topbar'
import { useWeeklyBalances, useRunWeeklyBalances, type WeeklyBalanceClient } from '../hooks/useWeeklyBalances'
import { useMe } from '../hooks/useMe'
import { formatUsd } from '../lib/money'

export type Trend = 'up' | 'same' | 'down'

/** Debt grew (up), stayed the same, or went down. Half a cent counts as "same". */
export function trendOf(prev: string | null, cur: string | null): Trend | null {
  if (prev == null || cur == null) return null
  const diff = parseFloat(cur) - parseFloat(prev)
  if (diff > 0.005) return 'up'
  if (diff < -0.005) return 'down'
  return 'same'
}

/** Latest stored week compared with the week before it. */
export function latestTrend(c: WeeklyBalanceClient): { trend: Trend | null; change: number | null } {
  const vals = [c.before, ...c.balances]
  const last = vals.length - 1
  const t = trendOf(vals[last - 1] ?? null, vals[last] ?? null)
  return { trend: t, change: t ? parseFloat(vals[last]!) - parseFloat(vals[last - 1]!) : null }
}

function money(value: string | number | null, currency: string, signed = false) {
  if (value == null) return '—'
  const n = typeof value === 'number' ? value : parseFloat(value)
  const s = currency === 'LBP'
    ? `${formatUsd(n, { decimals: 0, symbol: false })} LBP`
    : formatUsd(n, { decimals: 0 })
  return signed && n > 0 ? `+${s}` : s
}

function weekLabel(iso: string) {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}

const TREND_STYLE: Record<Trend, { bg: string; fg: string; icon: string; label: string }> = {
  up:   { bg: 'var(--red-bg)',    fg: 'var(--red)',   icon: '▲', label: 'Growing' },
  same: { bg: 'var(--surface2)',  fg: 'var(--text2)', icon: '=', label: 'Same' },
  down: { bg: 'var(--accent-bg)', fg: 'var(--accent)', icon: '▼', label: 'Going down' },
}

const mono = "'IBM Plex Mono',monospace"

export default function WeeklyBalances() {
  const navigate = useNavigate()
  const me = useMe().data
  const [weeks, setWeeks] = useState(8)
  const [filter, setFilter] = useState<Trend | null>(null)
  const [search, setSearch] = useState('')
  const [showZero, setShowZero] = useState(false)
  const { data, isLoading, isError, refetch } = useWeeklyBalances(weeks)
  const runNow = useRunWeeklyBalances()

  const all = data?.clients ?? []
  // Clients that had a balance at some point in the shown weeks, or have one now.
  const withBalance = all.filter(c => [c.before, ...c.balances, c.now].some(b => b != null && Math.abs(parseFloat(b)) >= 0.005))
  const base = showZero ? all : withBalance
  const rows = base.map(c => {
    const lastStored = c.balances.length ? c.balances[c.balances.length - 1] : null
    const nowTrend = trendOf(lastStored, c.now)
    return { c, ...latestTrend(c), nowTrend, sinceSunday: nowTrend ? parseFloat(c.now) - parseFloat(lastStored!) : null }
  })

  const count = (t: Trend) => rows.filter(r => r.trend === t).length
  const usdRows = rows.filter(r => r.c.currency === 'USD')
  const usdTotalNow = usdRows.reduce((s, r) => s + parseFloat(r.c.now), 0)
  const usdSinceSunday = usdRows.reduce((s, r) => s + (r.sinceSunday ?? 0), 0)
  const usdChange = usdRows.reduce((s, r) => s + (r.change ?? 0), 0)
  const signedUsd = (n: number) => `${n > 0 ? '+' : ''}${formatUsd(n, { decimals: 0 })}`

  const q = search.trim().toLowerCase()
  const shown = rows
    .filter(r => !filter || r.trend === filter)
    .filter(r => !q || r.c.name.toLowerCase().includes(q) || (r.c.nameAr ?? '').toLowerCase().includes(q))
    // Biggest growth first, then the rest by name.
    .sort((a, b) => (b.change ?? 0) - (a.change ?? 0) || a.c.name.localeCompare(b.c.name))

  const weekCols = data?.weeks ?? []

  // On a phone only a couple of week columns fit next to the client name:
  // open the table scrolled to the right end (latest weeks + Now), 2026-12-16.
  const tableScrollRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = tableScrollRef.current
    if (!el || !window.matchMedia('screen and (max-width: 900px)').matches) return
    // first visible column after the frozen client name = the latest week, then Now
    const ths = el.querySelectorAll('thead th')
    const latestWeek = ths[weekCols.length] as HTMLElement | undefined
    const clientCol = ths[0] as HTMLElement | undefined
    if (latestWeek && clientCol) el.scrollLeft = latestWeek.offsetLeft - clientCol.offsetWidth
  }, [data, weeks, weekCols.length])
  const lastRun = data?.lastRunAt ? new Date(data.lastRunAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : null

  return (
    <>
      <Topbar title="Weekly balances">
        <span className="page-sub" style={{ color: 'var(--text3)' }}>end-of-week balance per client · saved every Sunday night</span>
        {me?.role === 'owner' && (
          <button className="btn" style={{ marginLeft: 'auto' }} disabled={runNow.isPending} onClick={() => runNow.mutate()}
            title="Save any week that is missing (normally automatic)">
            <i className="ti ti-refresh" style={{ fontSize: 15 }} /> {runNow.isPending ? 'Saving…' : 'Save missing weeks'}
          </button>
        )}
      </Topbar>
      <div className="content">

        <div className="headline" style={{ gridTemplateColumns: '1fr auto auto auto' }}>
          <div className="headline-main">
            <div className="headline-lbl">owed to us now (USD clients)</div>
            <div className="headline-val">{isLoading ? '—' : formatUsd(usdTotalNow, { decimals: 0 })}</div>
            <div className="headline-sub">
              {!isLoading && weekCols.length > 0 && `${signedUsd(usdSinceSunday)} since Sunday ${weekLabel(weekCols[weekCols.length - 1])} · last week ${signedUsd(usdChange)}`}
              {lastRun && ` · last saved ${lastRun}`}
            </div>
          </div>
          <div className="headline-stat">
            <div className="v red">{count('up')}</div>
            <div className="k">debt growing</div>
          </div>
          <div className="headline-stat">
            <div className="v">{count('same')}</div>
            <div className="k">still the same</div>
          </div>
          <div className="headline-stat">
            <div className="v green">{count('down')}</div>
            <div className="k">going down</div>
          </div>
        </div>

        <div className="controls" style={{ flexWrap: 'wrap' }}>
          <div className="search-wrap">
            <i className="ti ti-search" />
            <input type="text" placeholder="Search clients…" value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <div className="seg">
            <div className={`seg-opt ${filter === null ? 'sel' : ''}`} role="button" onClick={() => setFilter(null)}>All {rows.length}</div>
            {(['up', 'same', 'down'] as Trend[]).map(t => (
              <div key={t} className={`seg-opt ${filter === t ? 'sel' : ''}`} role="button" onClick={() => setFilter(f => f === t ? null : t)}>
                <span style={{ color: filter === t ? undefined : TREND_STYLE[t].fg }}>{TREND_STYLE[t].icon}</span> {TREND_STYLE[t].label} {count(t)}
              </div>
            ))}
          </div>
          <div className="seg">
            {[4, 8, 12, 26].map(n => (
              <div key={n} className={`seg-opt ${weeks === n ? 'sel' : ''}`} role="button" onClick={() => setWeeks(n)}>{n} wks</div>
            ))}
          </div>
          <label style={{ fontSize: 12.5, color: 'var(--text2)', display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
            <input type="checkbox" checked={showZero} onChange={e => setShowZero(e.target.checked)} /> show clients with no balance
          </label>
        </div>

        <div className="card">
          {isLoading && <div className="empty" style={{ padding: 24 }}>Loading…</div>}
          {isError && (
            <div style={{ padding: '36px 18px', textAlign: 'center', fontSize: 13, color: 'var(--text3)' }}>
              Failed to load weekly balances.
              <div><button className="btn" style={{ marginTop: 10, fontSize: 12 }} onClick={() => refetch()}>Retry</button></div>
            </div>
          )}
          {!isLoading && !isError && weekCols.length === 0 && (
            <div style={{ padding: '36px 18px', textAlign: 'center', fontSize: 13, color: 'var(--text3)' }}>
              No weeks saved yet. The first weeks are saved automatically shortly after the server starts.
            </div>
          )}
          {!isLoading && !isError && weekCols.length > 0 && (
            <div className="table-scroll" ref={tableScrollRef}>
              <table className="data-table wb-table">
                <thead>
                  <tr>
                    <th style={{ position: 'sticky', left: 0, background: 'var(--surface)', zIndex: 1 }}>Client</th>
                    {weekCols.map(w => <th key={w} style={{ textAlign: 'right' }} title={`week ending Sunday ${w}`}>{weekLabel(w)}</th>)}
                    <th style={{ textAlign: 'right', borderLeft: '2px solid var(--border)' }} title="live balance right now, compared with last Sunday">Now</th>
                    <th style={{ textAlign: 'right' }}>Last week change</th>
                    <th>Trend</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.length === 0 && (
                    <tr><td colSpan={weekCols.length + 4} style={{ textAlign: 'center', color: 'var(--text3)', padding: 28 }}>No clients match.</td></tr>
                  )}
                  {shown.map(({ c, trend, change, nowTrend, sinceSunday }) => (
                    <tr key={c.id} style={{ cursor: 'pointer' }}
                      onClick={() => navigate(c.type === 'fill_client' ? `/fill-clients/${c.id}` : `/clients/${c.id}`)}>
                      <td style={{ position: 'sticky', left: 0, background: 'var(--surface)', zIndex: 1 }}>
                        <div style={{ fontWeight: 600 }}>{c.name}{!c.isActive && <span className="badge badge-gray" style={{ marginLeft: 6 }}>inactive</span>}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--text3)', fontFamily: mono }}>{c.type.replace('_', ' ')} · {c.currency}</div>
                      </td>
                      {c.balances.map((b, i) => {
                        const t = trendOf(i === 0 ? c.before : c.balances[i - 1], b)
                        const st = t ? TREND_STYLE[t] : null
                        return (
                          <td key={weekCols[i]} title={st ? st.label : undefined}
                            style={{ textAlign: 'right', fontFamily: mono, fontSize: 12.5, whiteSpace: 'nowrap', background: st?.bg, color: st?.fg ?? 'var(--text3)' }}>
                            {st && <span style={{ fontSize: 9, marginRight: 4 }}>{st.icon}</span>}
                            {money(b, c.currency)}
                          </td>
                        )
                      })}
                      <td title={nowTrend ? `${TREND_STYLE[nowTrend].label} since Sunday` : 'live balance now'}
                        style={{ textAlign: 'right', fontFamily: mono, fontSize: 12.5, whiteSpace: 'nowrap', fontWeight: 600, borderLeft: '2px solid var(--border)',
                          background: nowTrend ? TREND_STYLE[nowTrend].bg : undefined, color: nowTrend ? TREND_STYLE[nowTrend].fg : 'var(--text)' }}>
                        {nowTrend && <span style={{ fontSize: 9, marginRight: 4 }}>{TREND_STYLE[nowTrend].icon}</span>}
                        {money(c.now, c.currency)}
                        {sinceSunday != null && nowTrend !== 'same' && (
                          <div style={{ fontSize: 10.5, fontWeight: 400 }}>{money(sinceSunday, c.currency, true)}</div>
                        )}
                      </td>
                      <td style={{ textAlign: 'right', fontFamily: mono, fontSize: 12.5, whiteSpace: 'nowrap', color: trend ? TREND_STYLE[trend].fg : 'var(--text3)' }}>
                        {change == null ? '—' : money(change, c.currency, true)}
                      </td>
                      <td>
                        {trend
                          ? <span className={`badge ${trend === 'up' ? 'badge-red' : trend === 'down' ? 'badge-green' : 'badge-gray'}`}>{TREND_STYLE[trend].icon} {TREND_STYLE[trend].label}</span>
                          : <span style={{ color: 'var(--text3)', fontSize: 12 }}>new</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div style={{ marginTop: 10, fontSize: 12, color: 'var(--text3)', fontFamily: mono }}>
          Each cell = what the client owed at the end of that week (Sunday); "Now" = live balance today, compared with last Sunday. Colour compares with the week before:
          <span style={{ color: 'var(--red)' }}> red ▲ debt grew</span> ·
          <span> grey = same</span> ·
          <span style={{ color: 'var(--accent)' }}> green ▼ went down</span>.
        </div>
      </div>
    </>
  )
}
