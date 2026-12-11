import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import Topbar from '../components/layout/Topbar'
import Modal from '../components/ui/Modal'
import { useToast } from '../context/ToastContext'
import { useMe } from '../hooks/useMe'
import { toDateOnlyString } from '../lib/date'
import {
  useAddSuggestion, useAddVisit, useDeleteProspect, useDeleteVisit, useProspectSuggestions, useProspects,
  useResearchConfig, useSaveProspect, useSaveResearchConfig, useSetSuggestionState,
  type Prospect, type ProspectInput, type ProspectStatus, type ProspectSuggestion, type SuggestionState,
} from '../hooks/useProspects'

export const STATUSES: { v: ProspectStatus; label: string; badge: string }[] = [
  { v: 'to_visit', label: 'To visit', badge: 'badge-amber' },
  { v: 'visited', label: 'Visited', badge: 'badge-blue' },
  { v: 'interested', label: 'Interested', badge: 'badge-green' },
  { v: 'not_interested', label: 'Not interested', badge: 'badge-gray' },
  { v: 'became_client', label: 'Became client', badge: 'badge-green' },
]
const ST = Object.fromEntries(STATUSES.map(s => [s.v, s])) as Record<ProspectStatus, (typeof STATUSES)[number]>
const TYPES = ['Restaurant', 'Shisha café', 'Butcher / grill', 'Supermarket', 'Shop', 'Hotel', 'Wholesaler', 'Other']
const SUG_STATES: { v: SuggestionState | 'all'; label: string }[] = [
  { v: 'new', label: 'New' }, { v: 'added', label: 'Added' }, { v: 'client', label: 'Already client' },
  { v: 'dismissed', label: 'Removed' }, { v: 'all', label: 'All' },
]

/** Still worth visiting (not finished either way). */
export const isActive = (p: { status: ProspectStatus }) => p.status !== 'not_interested' && p.status !== 'became_client'
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : '')
const fmtDay = (d: string) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '')
const https = (u: string | null) => (u && /^https:\/\//i.test(u) ? u : null)
const mono = "'IBM Plex Mono',monospace"

/** Groups for the "still to work" view: due today or late, later, no date. */
export function groupByDue<T extends { nextVisit: string | null }>(list: T[], today: string) {
  return {
    due: list.filter(p => p.nextVisit && day(p.nextVisit) <= today),
    soon: list.filter(p => p.nextVisit && day(p.nextVisit) > today),
    none: list.filter(p => !p.nextVisit),
  }
}

function DueTag({ p, today }: { p: Prospect; today: string }) {
  if (!p.nextVisit || !isActive(p)) return null
  const d = day(p.nextVisit)
  if (d < today) return <span style={{ color: 'var(--red)', fontSize: 12, fontWeight: 600 }}>Late · {fmtDay(d)}</span>
  if (d === today) return <span style={{ color: 'var(--accent)', fontSize: 12, fontWeight: 600 }}>Visit today</span>
  return <span style={{ color: 'var(--text2)', fontSize: 12 }}>Next: {fmtDay(d)}</span>
}

export default function Prospects() {
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') === 'suggestions' ? 'suggestions' : params.get('tab') === 'settings' ? 'settings' : 'list'
  const setTab = (t: string) => setParams(t === 'list' ? {} : { tab: t }, { replace: true })
  const me = useMe().data
  const isOwner = !me || me.role === 'owner'
  const sugs = useProspectSuggestions()
  const newCount = (sugs.data ?? []).filter(s => s.state === 'new').length

  return (
    <>
      <Topbar title="Prospects">
        <span className="page-sub" style={{ color: 'var(--text3)' }}>places to visit and sell to</span>
      </Topbar>
      <div className="content">
        <div className="controls">
          <div className="seg">
            <div className={`seg-opt ${tab === 'list' ? 'sel' : ''}`} role="button" onClick={() => setTab('list')}>To visit</div>
            <div className={`seg-opt ${tab === 'suggestions' ? 'sel' : ''}`} role="button" onClick={() => setTab('suggestions')}>
              Daily suggestions {newCount > 0 && <span className="badge badge-amber" style={{ marginLeft: 4 }}>{newCount}</span>}
            </div>
            {isOwner && <div className={`seg-opt ${tab === 'settings' ? 'sel' : ''}`} role="button" onClick={() => setTab('settings')}>Research settings</div>}
          </div>
        </div>
        {tab === 'list' && <ProspectList />}
        {tab === 'suggestions' && <Suggestions data={sugs.data} loading={sugs.isLoading} error={sugs.isError} />}
        {tab === 'settings' && isOwner && <ResearchSettings />}
      </div>
    </>
  )
}

// ---------------------------------------------------------------- list

function ProspectList() {
  const { data, isLoading, isError } = useProspects()
  const [status, setStatus] = useState<ProspectStatus | 'active' | 'all'>('active')
  const [who, setWho] = useState('')
  const [q, setQ] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const [editing, setEditing] = useState<Prospect | 'new' | null>(null)
  const today = toDateOnlyString(new Date())

  const all = data ?? []
  const people = useMemo(() => [...new Set(all.flatMap(p => [p.assignedTo, ...p.visits.map(v => v.by)]).filter(Boolean) as string[])].sort(), [all])
  const byWho = all.filter(p => !who || p.assignedTo === who)
  const act = all.filter(isActive)
  const count = (k: typeof status) => (k === 'active' ? byWho.filter(isActive) : k === 'all' ? byWho : byWho.filter(p => p.status === k)).length
  const needle = q.trim().toLowerCase()
  const list = byWho
    .filter(p => (status === 'all' ? true : status === 'active' ? isActive(p) : p.status === status))
    .filter(p => !needle || [p.name, p.area, p.phone, p.contact, p.type, p.notes].join(' ').toLowerCase().includes(needle))
    .sort((a, b) => (day(a.nextVisit) || '9999').localeCompare(day(b.nextVisit) || '9999') || a.name.localeCompare(b.name))
  const open = all.find(p => p.id === openId) ?? null

  const stats: [number, string, string?][] = [
    [act.filter(p => p.nextVisit && day(p.nextVisit) < today).length, 'late', 'red'],
    [act.filter(p => day(p.nextVisit) === today).length, 'to visit today', 'green'],
    [all.filter(p => p.status === 'to_visit').length, 'never visited'],
    [all.filter(p => p.status === 'interested').length, 'interested'],
    [all.filter(p => p.status === 'became_client').length, 'became clients'],
  ]

  const row = (p: Prospect) => {
    const last = p.visits[0]
    return (
      <div key={p.id} className="card" role="button" tabIndex={0} onClick={() => setOpenId(p.id)}
        onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setOpenId(p.id))}
        style={{ padding: '12px 16px', cursor: 'pointer', display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto', gap: '2px 12px' }}>
        <div style={{ fontWeight: 600, fontSize: 14.5 }}>{p.name}</div>
        <div style={{ gridRow: 'span 3', display: 'grid', gap: 4, justifyItems: 'end', alignContent: 'start' }}>
          <span className={`badge ${ST[p.status]?.badge ?? 'badge-gray'}`}>{ST[p.status]?.label ?? p.status}</span>
          <DueTag p={p} today={today} />
        </div>
        <div style={{ fontSize: 12.5, color: 'var(--text2)' }}>{[p.type, p.area, p.contact, p.phone].filter(Boolean).join(' · ') || '—'}</div>
        <div style={{ fontSize: 12, color: 'var(--text3)' }}>
          {p.assignedTo ? `For ${p.assignedTo}` : 'Nobody assigned'} · {last ? `last visit ${fmtDay(day(last.date))}` : 'never visited'}
        </div>
      </div>
    )
  }

  let body
  if (isLoading) body = <div className="card" style={{ padding: 28, textAlign: 'center', color: 'var(--text3)' }}>Loading…</div>
  else if (isError) body = <div className="card" style={{ padding: 28, textAlign: 'center', color: 'var(--red)' }}>Could not load prospects.</div>
  else if (!all.length) body = <div className="card" style={{ padding: 28, textAlign: 'center', color: 'var(--text3)' }}>No prospects yet. Add one, or add places from the daily suggestions.</div>
  else if (!list.length) body = <div className="card" style={{ padding: 28, textAlign: 'center', color: 'var(--text3)' }}>Nothing matches these filters.</div>
  else if (status === 'active') {
    const g = groupByDue(list, today)
    body = ([['Go today', g.due], ['Coming up', g.soon], ['No visit date yet', g.none]] as const)
      .filter(([, l]) => l.length)
      .map(([h, l]) => (
        <div key={h} style={{ marginBottom: 18 }}>
          <div className="form-section-label">{h} ({l.length})</div>
          <div style={{ display: 'grid', gap: 8 }}>{l.map(row)}</div>
        </div>
      ))
  } else body = <div style={{ display: 'grid', gap: 8 }}>{list.map(row)}</div>

  return (
    <>
      <div className="headline" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(110px,1fr))', marginBottom: 14 }}>
        {stats.map(([n, l, c]) => (
          <div key={l} className="headline-stat" style={{ paddingLeft: 0, borderLeft: 0 }}>
            <div className={`v ${c ?? ''}`}>{isLoading ? '—' : n}</div>
            <div className="k">{l}</div>
          </div>
        ))}
      </div>
      <div className="controls" style={{ flexWrap: 'wrap' }}>
        <div className="search-wrap">
          <i className="ti ti-search" />
          <input type="text" placeholder="Search name, area, phone…" value={q} onChange={e => setQ(e.target.value)} />
        </div>
        <select className="form-input" style={{ width: 'auto', minWidth: 150 }} value={who} onChange={e => setWho(e.target.value)} aria-label="Salesperson">
          <option value="">Everyone</option>
          {people.map(n => <option key={n}>{n}</option>)}
        </select>
        <button className="btn primary" style={{ marginLeft: 'auto' }} onClick={() => setEditing('new')}>
          <i className="ti ti-plus" style={{ fontSize: 15 }} /> Add prospect
        </button>
      </div>
      <div className="controls" style={{ overflowX: 'auto' }}>
        <div className="seg">
          {([['active', 'Still to work'], ...STATUSES.map(s => [s.v, s.label]), ['all', 'All']] as [typeof status, string][]).map(([k, l]) => (
            <div key={k} className={`seg-opt ${status === k ? 'sel' : ''}`} role="button" style={{ whiteSpace: 'nowrap' }} onClick={() => setStatus(k)}>
              {l} {count(k)}
            </div>
          ))}
        </div>
      </div>
      {body}
      {open && !editing && <ProspectDetail p={open} people={people} onClose={() => setOpenId(null)} onEdit={() => setEditing(open)} />}
      {editing && (
        <ProspectForm p={editing === 'new' ? null : editing} people={people}
          onClose={() => setEditing(null)}
          onSaved={id => { setEditing(null); setOpenId(id) }}
          onDeleted={() => { setEditing(null); setOpenId(null) }} />
      )}
    </>
  )
}

function ProspectForm({ p, people, onClose, onSaved, onDeleted }: {
  p: Prospect | null; people: string[]; onClose: () => void; onSaved: (id: string) => void; onDeleted: () => void
}) {
  const save = useSaveProspect()
  const del = useDeleteProspect()
  const { showToast } = useToast()
  const [confirmDel, setConfirmDel] = useState(false)
  const [f, setF] = useState<Required<ProspectInput>>({
    name: p?.name ?? '', type: p?.type ?? '', area: p?.area ?? '', contact: p?.contact ?? '', phone: p?.phone ?? '',
    assignedTo: p?.assignedTo ?? '', status: p?.status ?? 'to_visit',
    nextVisit: p ? day(p.nextVisit) : toDateOnlyString(new Date()), notes: p?.notes ?? '',
  })
  const set = (k: keyof ProspectInput) => (e: { target: { value: string } }) => setF(x => ({ ...x, [k]: e.target.value }))
  const submit = () => {
    if (!f.name.trim()) return
    save.mutate({ id: p?.id, data: f }, {
      onSuccess: r => { showToast(p ? 'Saved' : 'Prospect added'); onSaved(r.id) },
      onError: () => showToast('Could not save'),
    })
  }
  return (
    <Modal open onClose={onClose} title={p ? 'Edit prospect' : 'New prospect'} width={560} scrollable
      footer={<>
        {p && (confirmDel
          ? <button className="btn danger" disabled={del.isPending} onClick={() => del.mutate(p.id, { onSuccess: () => { showToast('Prospect deleted'); onDeleted() } })}>Yes, delete it and its visits</button>
          : <button className="btn danger" onClick={() => setConfirmDel(true)}>Delete</button>)}
        <button className="btn" style={{ marginLeft: 'auto' }} onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={!f.name.trim() || save.isPending} onClick={submit}>{save.isPending ? 'Saving…' : 'Save'}</button>
      </>}>
      <div className="form-group">
        <label className="form-label">Name of the place *</label>
        <input className="form-input" value={f.name} onChange={set('name')} autoFocus />
      </div>
      <div className="form-row">
        <div><label className="form-label">Type</label>
          <select className="form-input" value={f.type} onChange={set('type')}><option value="" />{TYPES.map(t => <option key={t}>{t}</option>)}</select></div>
        <div><label className="form-label">Area / town</label><input className="form-input" value={f.area} onChange={set('area')} /></div>
      </div>
      <div className="form-row">
        <div><label className="form-label">Contact person</label><input className="form-input" value={f.contact} onChange={set('contact')} /></div>
        <div><label className="form-label">Phone</label><input className="form-input" type="tel" value={f.phone} onChange={set('phone')} /></div>
      </div>
      <div className="form-row">
        <div><label className="form-label">Salesperson</label>
          <input className="form-input" list="prospect-people" value={f.assignedTo} onChange={set('assignedTo')} placeholder="Who goes there" />
          <datalist id="prospect-people">{people.map(n => <option key={n} value={n} />)}</datalist></div>
        <div><label className="form-label">Status</label>
          <select className="form-input" value={f.status} onChange={set('status')}>{STATUSES.map(s => <option key={s.v} value={s.v}>{s.label}</option>)}</select></div>
      </div>
      <div className="form-group">
        <label className="form-label">Next visit</label>
        <input className="form-input" type="date" value={f.nextVisit} onChange={set('nextVisit')} />
      </div>
      <div className="form-group">
        <label className="form-label">Notes</label>
        <textarea className="form-input" rows={3} value={f.notes} onChange={set('notes')} placeholder="What they buy now, from whom, how much a week…" />
      </div>
    </Modal>
  )
}

function ProspectDetail({ p, people, onClose, onEdit }: { p: Prospect; people: string[]; onClose: () => void; onEdit: () => void }) {
  const addVisit = useAddVisit()
  const delVisit = useDeleteVisit()
  const { showToast } = useToast()
  const today = toDateOnlyString(new Date())
  const blank = () => ({ date: today, by: p.assignedTo ?? '', status: (p.status === 'to_visit' ? 'visited' : p.status) as ProspectStatus, notes: '', nextVisit: '' })
  const [v, setV] = useState(blank)
  useEffect(() => { setV(blank()) }, [p.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: keyof ReturnType<typeof blank>) => (e: { target: { value: string } }) => setV(x => ({ ...x, [k]: e.target.value }))
  const final = v.status === 'not_interested' || v.status === 'became_client'
  const facts = ([['Type', p.type], ['Area', p.area], ['Contact', p.contact], ['Phone', p.phone], ['Salesperson', p.assignedTo],
    ['Next visit', p.nextVisit ? fmtDay(day(p.nextVisit)) : null]] as const).filter(([, x]) => x)

  return (
    <Modal open onClose={onClose} title={p.name} subtitle={ST[p.status]?.label} width={600} scrollable
      footer={<><button className="btn" onClick={onEdit}><i className="ti ti-pencil" /> Edit details</button><button className="btn" style={{ marginLeft: 'auto' }} onClick={onClose}>Close</button></>}>
      {facts.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 10, marginBottom: 12 }}>
          {facts.map(([k, x]) => (
            <div key={k}><div className="form-label" style={{ marginBottom: 2 }}>{k}</div>
              <div style={{ fontSize: 13.5 }}>{k === 'Phone' ? <a href={`tel:${String(x).replace(/[^\d+]/g, '')}`}>{x}</a> : x}</div></div>
          ))}
        </div>
      )}
      {p.notes && <div style={{ whiteSpace: 'pre-wrap', fontSize: 13, color: 'var(--text2)', marginBottom: 12 }}>{p.notes}</div>}

      <div className="card" style={{ padding: 14, marginBottom: 14 }}>
        <div className="form-section-label">Log a visit</div>
        <div className="form-row">
          <div><label className="form-label">Date</label><input className="form-input" type="date" value={v.date} onChange={set('date')} /></div>
          <div><label className="form-label">Who went</label>
            <input className="form-input" list="prospect-people-v" value={v.by} onChange={set('by')} />
            <datalist id="prospect-people-v">{people.map(n => <option key={n} value={n} />)}</datalist></div>
        </div>
        <div className="form-row">
          <div><label className="form-label">Result</label>
            <select className="form-input" value={v.status} onChange={set('status')}>
              {STATUSES.filter(s => s.v !== 'to_visit').map(s => <option key={s.v} value={s.v}>{s.label}</option>)}
            </select></div>
          <div><label className="form-label">Next visit</label>
            <input className="form-input" type="date" value={final ? '' : v.nextVisit} disabled={final} onChange={set('nextVisit')} /></div>
        </div>
        <div className="form-group">
          <label className="form-label">What happened</label>
          <textarea className="form-input" rows={3} value={v.notes} onChange={set('notes')} placeholder="Who you met, prices discussed, sample left…" />
        </div>
        <button className="btn primary" disabled={!v.date || addVisit.isPending}
          onClick={() => addVisit.mutate({ id: p.id, data: { ...v, nextVisit: final ? '' : v.nextVisit } }, {
            onSuccess: () => { showToast('Visit saved'); setV(blank()) },
            onError: () => showToast('Could not save the visit'),
          })}>
          {addVisit.isPending ? 'Saving…' : 'Save visit'}
        </button>
      </div>

      <div className="form-section-label">Visits ({p.visits.length})</div>
      {p.visits.length === 0 && <div style={{ fontSize: 13, color: 'var(--text3)' }}>Not visited yet.</div>}
      <div style={{ display: 'grid', gap: 8 }}>
        {p.visits.map(x => (
          <div key={x.id} style={{ borderLeft: '3px solid var(--accent2)', padding: '6px 12px', background: 'var(--surface2)', borderRadius: '0 8px 8px 0' }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5, color: 'var(--text2)' }}>
              <span style={{ fontFamily: mono }}>{fmtDay(day(x.date))}</span>
              {x.by && <span>· {x.by}</span>}
              <span className={`badge ${ST[x.status]?.badge ?? 'badge-gray'}`}>{ST[x.status]?.label ?? x.status}</span>
              <button className="btn" style={{ marginLeft: 'auto', padding: '2px 8px', fontSize: 12 }} title="Delete this visit"
                onClick={() => delVisit.mutate(x.id, { onSuccess: () => showToast('Visit deleted') })}><i className="ti ti-trash" /></button>
            </div>
            {x.notes && <div style={{ whiteSpace: 'pre-wrap', fontSize: 13, marginTop: 4 }}>{x.notes}</div>}
          </div>
        ))}
      </div>
    </Modal>
  )
}

// ---------------------------------------------------------- suggestions

function Suggestions({ data, loading, error }: { data?: ProspectSuggestion[]; loading: boolean; error: boolean }) {
  const [state, setState] = useState<SuggestionState | 'all'>('new')
  const setS = useSetSuggestionState()
  const add = useAddSuggestion()
  const { showToast } = useToast()
  const [busy, setBusy] = useState<string | null>(null)
  const all = data ?? []
  const list = all.filter(s => state === 'all' || s.state === state)
  const days = [...new Set(list.map(s => day(s.day)))]

  const act = (s: ProspectSuggestion, what: 'add' | SuggestionState) => {
    setBusy(s.id)
    const done = { onSettled: () => setBusy(null), onError: () => showToast('Could not save') }
    if (what === 'add') add.mutate(s.id, { ...done, onSuccess: () => showToast(`${s.name} added to prospects`) })
    else setS.mutate({ id: s.id, state: what }, { ...done, onSuccess: () => showToast(what === 'client' ? 'Marked as already a client' : what === 'dismissed' ? 'Removed' : 'Moved back to New') })
  }

  return (
    <>
      <div style={{ fontSize: 13, color: 'var(--text2)', marginBottom: 12, maxWidth: 760 }}>
        Every morning Claude (on the server) searches the web for new restaurants, shisha cafés, butchers and shops in your areas that are
        not clients, prospects or earlier suggestions. Add the good ones to your list, remove the rest. Phone numbers and places are from
        the web: check them on the visit.
      </div>
      <div className="controls" style={{ overflowX: 'auto' }}>
        <div className="seg">
          {SUG_STATES.map(o => (
            <div key={o.v} className={`seg-opt ${state === o.v ? 'sel' : ''}`} role="button" style={{ whiteSpace: 'nowrap' }} onClick={() => setState(o.v)}>
              {o.label} {o.v === 'all' ? all.length : all.filter(s => s.state === o.v).length}
            </div>
          ))}
        </div>
      </div>
      {loading && <div className="card" style={{ padding: 28, textAlign: 'center', color: 'var(--text3)' }}>Loading…</div>}
      {error && <div className="card" style={{ padding: 28, textAlign: 'center', color: 'var(--red)' }}>Could not load suggestions.</div>}
      {!loading && !error && !list.length && (
        <div className="card" style={{ padding: 28, textAlign: 'center', color: 'var(--text3)' }}>
          {all.length ? 'Nothing here.' : 'No suggestions yet. They arrive every morning.'}
        </div>
      )}
      {days.map(d => {
        const l = list.filter(s => day(s.day) === d)
        const areas = [...new Set(l.map(s => s.area).filter(Boolean))].join(', ')
        return (
          <div key={d} style={{ marginBottom: 18 }}>
            <div className="form-section-label">{fmtDay(d)}{areas && ` · ${areas}`} ({l.length})</div>
            <div style={{ display: 'grid', gap: 8 }}>
              {l.map(s => (
                <div key={s.id} className="card" style={{ padding: '12px 16px', opacity: s.state === 'new' ? 1 : 0.7 }}>
                  <div style={{ fontWeight: 600, fontSize: 14.5 }}>{s.name}</div>
                  <div style={{ fontSize: 12.5, color: 'var(--text2)' }}>{[s.type, s.area, s.address].filter(Boolean).join(' · ')}</div>
                  {s.why && <div style={{ fontSize: 13, marginTop: 4 }}>{s.why}</div>}
                  <div style={{ fontSize: 12.5, color: 'var(--text2)', marginTop: 4, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    {s.phone && <a href={`tel:${s.phone.replace(/[^\d+]/g, '')}`}>{s.phone}</a>}
                    {https(s.mapsUrl) && <a href={https(s.mapsUrl)!} target="_blank" rel="noopener noreferrer">Map</a>}
                    {https(s.source) && <a href={https(s.source)!} target="_blank" rel="noopener noreferrer">Where it was found</a>}
                  </div>
                  <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                    {s.state === 'new' ? <>
                      <button className="btn green" disabled={busy === s.id} onClick={() => act(s, 'add')}><i className="ti ti-plus" /> Add to prospects</button>
                      <button className="btn" disabled={busy === s.id} onClick={() => act(s, 'client')}>Already client</button>
                      <button className="btn" disabled={busy === s.id} onClick={() => act(s, 'dismissed')}>Remove</button>
                    </> : <>
                      <span className="badge badge-gray">{SUG_STATES.find(o => o.v === s.state)?.label ?? s.state}</span>
                      {s.state !== 'added' && <button className="btn" disabled={busy === s.id} onClick={() => act(s, 'new')}>Move back to New</button>}
                      {s.state === 'added' && <span style={{ fontSize: 12, color: 'var(--text3)' }}>delete it from the prospects list to undo</span>}
                    </>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )
      })}
    </>
  )
}

// ------------------------------------------------------------- settings

function ResearchSettings() {
  const { data, isLoading } = useResearchConfig()
  const save = useSaveResearchConfig()
  const { showToast } = useToast()
  const [areas, setAreas] = useState('')
  const [kinds, setKinds] = useState('')
  const [perDay, setPerDay] = useState('10')
  useEffect(() => {
    if (data) { setAreas(data.areas.join('\n')); setKinds(data.kinds); setPerDay(String(data.perDay)) }
  }, [data])
  if (isLoading) return <div className="card" style={{ padding: 28, color: 'var(--text3)' }}>Loading…</div>
  return (
    <div className="card" style={{ padding: 20, maxWidth: 640 }}>
      <div className="form-group">
        <label className="form-label">Areas to search</label>
        <span className="form-sub">One per line. Each morning Claude takes the area searched longest ago, and moves on to the next ones until it has enough places.</span>
        <textarea className="form-input" rows={10} value={areas} onChange={e => setAreas(e.target.value)} />
      </div>
      <div className="form-group">
        <label className="form-label">What kind of places to look for</label>
        <textarea className="form-input" rows={3} value={kinds} onChange={e => setKinds(e.target.value)} />
      </div>
      <div className="form-group" style={{ maxWidth: 200 }}>
        <label className="form-label">Places per day</label>
        <input className="form-input" type="number" min={1} max={30} value={perDay} onChange={e => setPerDay(e.target.value)} />
      </div>
      <div style={{ fontSize: 12, color: 'var(--text3)', marginBottom: 12 }}>
        Your clients are skipped automatically (the client list is read every morning), and so is every place already suggested or on the prospects list.
      </div>
      <button className="btn primary" disabled={save.isPending}
        onClick={() => save.mutate({ areas: areas.split('\n').map(s => s.trim()).filter(Boolean), kinds: kinds.trim(), perDay: Number(perDay) || 10 },
          { onSuccess: () => showToast('Settings saved'), onError: () => showToast('Could not save') })}>
        {save.isPending ? 'Saving…' : 'Save settings'}
      </button>
    </div>
  )
}
