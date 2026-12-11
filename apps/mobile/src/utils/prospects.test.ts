import { addDays, dayOf, fmtDay, groupByDue, isActive, isDay, telUrl } from './prospects';

describe('prospect helpers', () => {
  it('groups late/today, later and no date', () => {
    const g = groupByDue([
      { id: 'late', nextVisit: '2026-12-01T00:00:00.000Z' },
      { id: 'today', nextVisit: '2026-12-11T00:00:00.000Z' },
      { id: 'later', nextVisit: '2026-12-20T00:00:00.000Z' },
      { id: 'none', nextVisit: null },
    ], '2026-12-11');
    expect(g.due.map((p) => p.id)).toEqual(['late', 'today']);
    expect(g.soon.map((p) => p.id)).toEqual(['later']);
    expect(g.none.map((p) => p.id)).toEqual(['none']);
  });

  it('handles dates without UTC shifts', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(dayOf('2026-12-11T00:00:00.000Z')).toBe('2026-12-11');
    expect(fmtDay('2026-12-11')).toBe('11 Dec 2026');
    expect(isDay('2026-12-11')).toBe(true);
    expect(isDay('11/12/2026')).toBe(false);
  });

  it('knows finished places and builds phone links', () => {
    expect(isActive({ status: 'interested' })).toBe(true);
    expect(isActive({ status: 'became_client' })).toBe(false);
    expect(telUrl('+961 3 660 919')).toBe('tel:+9613660919');
  });
});
