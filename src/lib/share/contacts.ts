import type { ClientPhone, ContactPerson } from '../types'
import type { DocumentActionContact } from '../../components/share/DocumentActionDialog'

const PHONE_LABEL: Record<ClientPhone['label'], string> = {
  mobile: 'Mobile',
  office: 'Office',
  whatsapp: 'WhatsApp',
}

/**
 * Maps a client / fill-client's stored phones to dialog contacts, e.g.
 * { label: 'maria', phone: '03 513 684' }. The phone's label is free text on the
 * client page and is often the person's name: that name is shown as is. Only the
 * generic labels (mobile / office / whatsapp) fall back to the client's name when
 * given, else the phone type. Active numbers come first;
 * deactivated ones stay selectable but are marked "(inactive)". Blank
 * numbers are dropped and duplicates collapsed.
 */
export function clientPhoneContacts(
  phones: ReadonlyArray<Pick<ClientPhone, 'number' | 'label' | 'isActive'>> | null | undefined,
  clientName?: string | null,
): DocumentActionContact[] {
  const name = clientName?.trim()
  const seen = new Set<string>()
  const rows = (phones ?? [])
    .filter((p) => p.number?.trim())
    .filter((p) => (seen.has(p.number.trim()) ? false : (seen.add(p.number.trim()), true)))
    .map((p) => ({
      active: p.isActive !== false,
      contact: {
        label: `${phoneName(p.label, name)}${p.isActive === false ? ' (inactive)' : ''}`,
        phone: p.number.trim(),
      },
    }))
  return [...rows.filter((r) => r.active), ...rows.filter((r) => !r.active)].map((r) => r.contact)
}

/** A phone's own name (custom label), else the client name, else the phone type. */
function phoneName(label: string | null | undefined, clientName: string | undefined): string {
  const own = label?.trim() ?? ''
  const generic = own.toLowerCase() as ClientPhone['label']
  if (own && !(generic in PHONE_LABEL)) return own
  return clientName || PHONE_LABEL[generic] || 'Phone'
}

/** Maps a supplier's contact persons to dialog contacts, labelled with the person's name (and role). */
export function supplierContacts(
  people: ReadonlyArray<Pick<ContactPerson, 'name' | 'phone' | 'role'>> | null | undefined,
): DocumentActionContact[] {
  return (people ?? [])
    .filter((c) => c.phone?.trim())
    .map((c) => ({ label: [c.name, c.role].filter(Boolean).join(' · ') || 'Contact', phone: c.phone.trim() }))
}
