import { useState } from 'react'
import { useProductNames, useSaveProductNames } from '../../hooks/useProductNames'

/**
 * Settings → Products: one Arabic-name box per product. The product list is
 * built by the backend from the names used on stock, orders and containers, so
 * a new product appears here by itself. A blank box = English only on receipts.
 */
export function ProductNamesForm({ onToast }: { onToast: (msg: string) => void }) {
  const namesQ = useProductNames()
  const save = useSaveProductNames()
  // Only the boxes the user touched, keyed by product name.
  const [edits, setEdits] = useState<Record<string, string>>({})

  const names = namesQ.data ?? []
  const changed = names
    .filter((p) => edits[p.name] !== undefined && edits[p.name].trim() !== p.nameAr)
    .map((p) => ({ name: p.name, nameAr: edits[p.name].trim() }))
  const missing = names.filter((p) => !p.nameAr).length

  function submit(e: React.FormEvent) {
    e.preventDefault()
    if (changed.length === 0 || save.isPending) return
    save.mutate(changed, {
      onSuccess: () => {
        setEdits({})
        onToast('Arabic names saved')
      },
      onError: (err: any) => onToast(err?.error ?? 'Failed to save Arabic names'),
    })
  }

  if (namesQ.isLoading) return <div role="status" style={{ padding: 20, fontSize: 13, color: 'var(--text3)' }}>Loading…</div>
  if (namesQ.isError) return <div role="alert" style={{ padding: 20, fontSize: 13, color: 'var(--red)' }}>Failed to load products.</div>
  if (names.length === 0) return <div style={{ padding: 20, fontSize: 13, color: 'var(--text3)' }}>No products yet.</div>

  return (
    <form onSubmit={submit}>
      <div style={{ padding: '8px 20px 14px' }}>
        {names.map((p, i) => (
          <div key={p.name} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, alignItems: 'center', padding: '8px 0', borderTop: i ? '1px solid var(--border)' : undefined }}>
            <label htmlFor={`product-ar-${i}`} style={{ fontSize: 13, color: 'var(--text)', overflowWrap: 'anywhere' }}>{p.name}</label>
            <input
              id={`product-ar-${i}`}
              dir="rtl"
              lang="ar"
              maxLength={200}
              placeholder="الاسم بالعربية"
              value={edits[p.name] ?? p.nameAr}
              onChange={(e) => setEdits((s) => ({ ...s, [p.name]: e.target.value }))}
              style={{ width: '100%', padding: '8px 12px', border: '1px solid var(--border)', borderRadius: 'var(--radius)', fontSize: 14, color: 'var(--text)', background: 'var(--surface)' }}
            />
          </div>
        ))}
      </div>
      <div style={{ padding: '14px 20px', borderTop: '1px solid var(--border)', background: 'var(--surface2)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <span style={{ fontSize: 12, color: 'var(--text3)' }}>{missing ? `${missing} without an Arabic name` : 'All products have an Arabic name'}</span>
        <button
          type="submit"
          disabled={changed.length === 0 || save.isPending}
          style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '8px 16px', background: 'var(--text)', color: '#fff', border: 'none', borderRadius: 'var(--radius)', fontSize: 13, fontWeight: 500, cursor: changed.length ? 'pointer' : 'default', opacity: changed.length && !save.isPending ? 1 : 0.5 }}
        >
          <i className="ti ti-check" style={{ fontSize: 14 }} /> {save.isPending ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  )
}
