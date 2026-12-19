import { BadRequestException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { AnswerDayDto } from './dto/answer-day.dto';

const BUSINESS_TIMEZONE = 'Asia/Beirut';
/** The popup exists since this day: earlier days are never asked about. */
export const FIRST_DAY = '2026-12-19';
/** A day nobody answered stops being asked after this many days. */
const MAX_DAYS_BACK = 30;

export interface PendingDay {
  workerId: string;
  workerName: string;
  date: string;
  amount: string;
}

/** Calendar day in Beirut, "YYYY-MM-DD". */
function beirutDay(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TIMEZONE }).format(d);
}

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * The daily popup "did this driver work?". Yes = a normal WorkerCost
 * (daily_wage) row, so it shows up everywhere a manual daily wage does.
 * A driver = an employee whose linked account has the role `driver`.
 */
@Injectable()
export class DriverDaysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  /** Every driver-day still waiting for an answer, oldest day first. */
  async pending(now = new Date()): Promise<PendingDay[]> {
    const today = beirutDay(now);
    const oldest = [FIRST_DAY, addDays(today, -MAX_DAYS_BACK)].sort()[1];

    const drivers = await this.prisma.worker.findMany({
      where: { user: { role: 'driver', deletedAt: null } },
      select: { id: true, name: true, dailyAmount: true, createdAt: true },
      orderBy: { name: 'asc' },
    });
    if (drivers.length === 0) return [];

    const where = { workerId: { in: drivers.map((d) => d.id) }, date: { gte: new Date(oldest) } };
    const [answers, wages, rate] = await Promise.all([
      this.prisma.workerDayAnswer.findMany({ where, select: { workerId: true, date: true } }),
      // A wage already typed by hand on the Employees page answers the day too.
      this.prisma.workerCost.findMany({
        where: { ...where, category: 'daily_wage' },
        select: { workerId: true, date: true },
      }),
      this.settings.getDailyWageRate(),
    ]);
    const done = new Set([...answers, ...wages].map((r) => `${r.workerId}|${r.date.toISOString().slice(0, 10)}`));

    const result: PendingDay[] = [];
    for (let day = oldest; day <= today; day = addDays(day, 1)) {
      for (const d of drivers) {
        if (day < beirutDay(d.createdAt) || done.has(`${d.id}|${day}`)) continue;
        const amount = d.dailyAmount ?? (rate > 0 ? rate : null);
        result.push({ workerId: d.id, workerName: d.name, date: day, amount: amount === null ? '' : Number(amount).toFixed(2) });
      }
    }
    return result;
  }

  async answer(workerId: string, dto: AnswerDayDto, clerkUserId: string, now = new Date()) {
    if (dto.worked && !(Number(dto.amount) > 0)) {
      throw new BadRequestException({ error: 'Enter the amount for this day', code: 'AMOUNT_REQUIRED' });
    }
    const user = await this.prisma.user.findUnique({ where: { clerkId: clerkUserId } });
    if (!user) throw new ForbiddenException({ error: 'User not synced', code: 'NO_USER' });

    const alreadyAnswered = () =>
      new ConflictException({ error: 'This day is already answered', code: 'DAY_ALREADY_ANSWERED' });
    const open = await this.pending(now);
    if (!open.some((p) => p.workerId === workerId && p.date === dto.date)) throw alreadyAnswered();

    const date = new Date(dto.date);
    try {
      // The unique (workerId, date) answer goes first: if the phone and the
      // laptop answer at the same moment, the second one fails here and no
      // second wage is created.
      await this.prisma.$transaction(async (tx) => {
        await tx.workerDayAnswer.create({
          data: { workerId, date, worked: dto.worked, createdById: user.id },
        });
        if (dto.worked) {
          await tx.workerCost.create({
            data: { workerId, date, amount: dto.amount as string, category: 'daily_wage', createdById: user.id },
          });
        }
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw alreadyAnswered();
      throw e;
    }
    return { ok: true };
  }
}
