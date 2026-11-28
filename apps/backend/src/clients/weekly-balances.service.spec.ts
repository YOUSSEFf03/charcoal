import Decimal from 'decimal.js';
import {
  WeeklyBalancesService,
  addDays,
  businessToday,
  lastWeekEnding,
  weekdayOf,
  INITIAL_BACKFILL_WEEKS,
} from './weekly-balances.service';

describe('week helpers', () => {
  it('weekdayOf / addDays', () => {
    expect(weekdayOf('2026-11-29')).toBe(0); // Sunday
    expect(weekdayOf('2026-11-30')).toBe(1);
    expect(addDays('2026-11-29', 7)).toBe('2026-12-06');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('businessToday uses Beirut time', () => {
    // 22:30 UTC on Sat 28 Nov = 00:30 Sun 29 Nov in Beirut (UTC+2)
    expect(businessToday(new Date('2026-11-28T22:30:00Z'))).toBe('2026-11-29');
  });

  it('lastWeekEnding', () => {
    expect(lastWeekEnding('2026-11-28', false)).toBe('2026-11-22'); // Saturday → previous Sunday
    expect(lastWeekEnding('2026-11-30', false)).toBe('2026-11-29'); // Monday → yesterday
    expect(lastWeekEnding('2026-11-29', false)).toBe('2026-11-22'); // Sunday daytime → week not over
    expect(lastWeekEnding('2026-11-29', true)).toBe('2026-11-29'); // Sunday night job
  });
});

describe('WeeklyBalancesService.run', () => {
  function setup(latestWeek: string | null) {
    const prisma: any = {
      client: { findMany: jest.fn().mockResolvedValue([{ id: 'c1', currency: 'USD' }]) },
      clientWeeklyBalance: {
        findFirst: jest.fn().mockResolvedValue(latestWeek ? { weekEnding: new Date(latestWeek) } : null),
        deleteMany: jest.fn().mockReturnValue('del'),
        createMany: jest.fn().mockReturnValue('create'),
      },
      $transaction: jest.fn().mockResolvedValue([]),
    };
    const balances: any = { computeBalance: jest.fn().mockResolvedValue(new Decimal('123.456')) };
    return { prisma, balances, service: new WeeklyBalancesService(prisma, balances) };
  }
  const monday = new Date('2026-11-30T08:00:00Z');
  const sundayNight = new Date('2026-11-29T21:50:00Z');

  it('backfills the first weeks on the very first run', async () => {
    const { service } = setup(null);
    const weeks = await service.run({ now: monday });
    expect(weeks).toHaveLength(INITIAL_BACKFILL_WEEKS);
    expect(weeks[weeks.length - 1]).toBe('2026-11-29');
  });

  it('fills only the missing weeks', async () => {
    const { service } = setup('2026-11-15');
    expect(await service.run({ now: monday })).toEqual(['2026-11-22', '2026-11-29']);
  });

  it('does nothing when up to date', async () => {
    const { service } = setup('2026-11-29');
    expect(await service.run({ now: monday })).toEqual([]);
  });

  it('Sunday night always (re)writes this week', async () => {
    const { service } = setup('2026-11-29');
    expect(await service.run({ now: sundayNight, sundayNight: true })).toEqual(['2026-11-29']);
  });

  it('stores the as-of balance rounded to cents', async () => {
    const { service, prisma, balances } = setup('2026-11-22');
    await service.run({ now: monday });
    const asOf = balances.computeBalance.mock.calls[0][2];
    expect(asOf.lte.toISOString()).toBe('2026-11-29T00:00:00.000Z');
    expect(asOf.businessLt.toISOString()).toBe('2026-11-29T22:00:00.000Z'); // Mon 00:00 Beirut
    expect(prisma.clientWeeklyBalance.createMany).toHaveBeenCalledWith({
      data: [{ clientId: 'c1', weekEnding: asOf.lte, balance: '123.46', currency: 'USD' }],
    });
  });
});
