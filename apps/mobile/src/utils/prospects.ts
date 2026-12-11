import type { ProspectStatus } from '../api/prospects';

export const STATUSES: { v: ProspectStatus; label: string; bg: string; fg: string }[] = [
  { v: 'to_visit', label: 'To visit', bg: '#FBF0DF', fg: '#8A5410' },
  { v: 'visited', label: 'Visited', bg: '#E3EEF9', fg: '#1D4E89' },
  { v: 'interested', label: 'Interested', bg: '#DDF3E6', fg: '#17663A' },
  { v: 'not_interested', label: 'Not interested', bg: '#ECEFEE', fg: '#4A6070' },
  { v: 'became_client', label: 'Became client', bg: '#17663A', fg: '#FFFFFF' },
];

export const statusOf = (s: string) => STATUSES.find((x) => x.v === s) ?? STATUSES[0];

export const TYPES = ['Restaurant', 'Shisha café', 'Butcher / grill', 'Supermarket', 'Shop', 'Hotel', 'Wholesaler', 'Other'];

/** Still worth visiting (not finished either way). */
export const isActive = (p: { status: ProspectStatus }) => p.status !== 'not_interested' && p.status !== 'became_client';

/** Final results: no next visit needed. */
export const isFinal = (s: ProspectStatus) => s === 'not_interested' || s === 'became_client';

const pad = (n: number) => String(n).padStart(2, '0');

/** Local calendar date as YYYY-MM-DD (never toISOString, which is UTC). */
export function localDay(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return localDay(new Date(y, m - 1, d + n));
}

/** "2026-12-11T00:00:00.000Z" -> "2026-12-11" */
export const dayOf = (iso: string | null) => (iso ? iso.slice(0, 10) : '');

export function fmtDay(day: string): string {
  if (!day) return '';
  const [y, m, d] = day.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d} ${months[m - 1]} ${y}`;
}

export const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);

/** Due today or late / later / no date, for the "To visit" list. */
export function groupByDue<T extends { nextVisit: string | null }>(list: T[], today: string) {
  return {
    due: list.filter((p) => p.nextVisit && dayOf(p.nextVisit) <= today),
    soon: list.filter((p) => p.nextVisit && dayOf(p.nextVisit) > today),
    none: list.filter((p) => !p.nextVisit),
  };
}

export const httpsOnly = (u: string | null) => (u && /^https:\/\//i.test(u) ? u : null);
export const telUrl = (phone: string) => `tel:${phone.replace(/[^\d+]/g, '')}`;
