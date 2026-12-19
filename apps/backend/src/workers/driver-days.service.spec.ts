import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { Prisma } from '@prisma/client';
import { DriverDaysService } from './driver-days.service';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function fn(): any { return jest.fn(); }

describe('DriverDaysService', () => {
  const prisma = {
    worker: { findMany: fn() },
    workerDayAnswer: { findMany: fn(), create: fn() },
    workerCost: { findMany: fn(), create: fn() },
    user: { findUnique: fn() },
    $transaction: fn(),
  };
  const settings = { getDailyWageRate: fn() };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const service = new DriverDaysService(prisma as any, settings as any);
  const now = new Date('2026-12-21T08:00:00Z');
  const driver = (o = {}) => ({ id: 'w1', name: 'Ibrahim', dailyAmount: null, createdAt: new Date('2026-11-05T10:00:00Z'), ...o });

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.worker.findMany.mockResolvedValue([driver()]);
    prisma.workerDayAnswer.findMany.mockResolvedValue([]);
    prisma.workerCost.findMany.mockResolvedValue([]);
    prisma.user.findUnique.mockResolvedValue({ id: 'u1' });
    settings.getDailyWageRate.mockResolvedValue(25);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prisma.$transaction.mockImplementation((cb: any) => cb(prisma));
  });

  it('asks about today and missed days, never before the first day', async () => {
    const days = await service.pending(now);
    expect(days.map((d) => d.date)).toEqual(['2026-12-19', '2026-12-20', '2026-12-21']);
    expect(days[0].amount).toBe('25.00');
  });

  it('uses the Beirut day, not the UTC day', async () => {
    const days = await service.pending(new Date('2026-12-19T22:30:00Z'));
    expect(days.map((d) => d.date)).toEqual(['2026-12-19', '2026-12-20']);
  });

  it('skips answered days and days with a wage typed by hand', async () => {
    prisma.workerDayAnswer.findMany.mockResolvedValue([{ workerId: 'w1', date: new Date('2026-12-19') }]);
    prisma.workerCost.findMany.mockResolvedValue([{ workerId: 'w1', date: new Date('2026-12-20') }]);
    expect((await service.pending(now)).map((d) => d.date)).toEqual(['2026-12-21']);
  });

  it('uses the own amount of the driver, starts at the day they were added, one driver after the other', async () => {
    prisma.worker.findMany.mockResolvedValue([
      driver({ dailyAmount: new Prisma.Decimal('30') }),
      driver({ id: 'w2', name: 'New', createdAt: new Date('2026-12-21T07:00:00Z') }),
    ]);
    const days = await service.pending(now);
    expect(days.map((d) => `${d.date} ${d.workerName} ${d.amount}`)).toEqual([
      '2026-12-19 Ibrahim 30.00', '2026-12-20 Ibrahim 30.00', '2026-12-21 Ibrahim 30.00', '2026-12-21 New 25.00',
    ]);
  });

  it('stops asking after 30 days', async () => {
    expect((await service.pending(new Date('2027-03-01T08:00:00Z')))).toHaveLength(31);
  });

  it('Yes saves the answer and a daily wage', async () => {
    await service.answer('w1', { date: '2026-12-21', worked: true, amount: '40' }, 'c1', now);
    expect(prisma.workerDayAnswer.create).toHaveBeenCalledWith({
      data: { workerId: 'w1', date: new Date('2026-12-21'), worked: true, createdById: 'u1' },
    });
    expect(prisma.workerCost.create).toHaveBeenCalledWith({
      data: { workerId: 'w1', date: new Date('2026-12-21'), amount: '40', category: 'daily_wage', createdById: 'u1' },
    });
  });

  it('No saves only the answer', async () => {
    await service.answer('w1', { date: '2026-12-21', worked: false }, 'c1', now);
    expect(prisma.workerDayAnswer.create).toHaveBeenCalled();
    expect(prisma.workerCost.create).not.toHaveBeenCalled();
  });

  it.each([undefined, '0', '0.00'])('Yes needs an amount (%s)', async (amount) => {
    await expect(service.answer('w1', { date: '2026-12-21', worked: true, amount }, 'c1', now)).rejects
      .toMatchObject({ response: { code: 'AMOUNT_REQUIRED' } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(['2026-12-18', '2026-12-22'])('refuses a day that is not waiting (%s)', async (date) => {
    await expect(service.answer('w1', { date, worked: false }, 'c1', now)).rejects
      .toMatchObject({ response: { code: 'DAY_ALREADY_ANSWERED' } });
  });

  it('two devices at the same moment: the second creates no wage', async () => {
    prisma.workerDayAnswer.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' }),
    );
    await expect(service.answer('w1', { date: '2026-12-21', worked: true, amount: '25' }, 'c1', now)).rejects
      .toMatchObject({ response: { code: 'DAY_ALREADY_ANSWERED' } });
    expect(prisma.workerCost.create).not.toHaveBeenCalled();
  });
});
