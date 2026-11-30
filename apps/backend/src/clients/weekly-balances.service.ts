import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { buildDateFilter } from '../reports/reports.service';
import { ClientBalanceService } from './client-balance.service';

const BUSINESS_TIMEZONE = 'Asia/Beirut';
/** Weeks filled in on the very first run, so the page has history right away. */
export const INITIAL_BACKFILL_WEEKS = 12;
/** Most weeks a single catch-up run will fill after a long downtime. */
export const MAX_CATCHUP_WEEKS = 12;
/** Clients whose balance is computed in parallel. */
const CLIENT_CHUNK = 10;

/** Today's calendar date in Beirut as YYYY-MM-DD. */
export function businessToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** Add whole days to a YYYY-MM-DD string. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday, for a YYYY-MM-DD string. */
export function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/**
 * The Sunday of the most recent week that has ended. Weeks run Monday–Sunday.
 * On a Sunday, `includeToday` (the Sunday-night job) counts today's week as
 * ended; otherwise the latest ended week is the previous one.
 */
export function lastWeekEnding(today: string, includeToday: boolean): string {
  const wd = weekdayOf(today);
  if (wd === 0) return includeToday ? today : addDays(today, -7);
  return addDays(today, -wd);
}

export interface WeeklyBalanceClientRow {
  id: string;
  name: string;
  nameAr: string | null;
  type: string;
  currency: string;
  isActive: boolean;
  /** Balance the week before the first shown week (to colour the first column). */
  before: string | null;
  /** One entry per `weeks` item; null = client didn't exist yet that week. */
  balances: (string | null)[];
  /** Live balance right now (same as the Balances page). */
  now: string;
}

export interface WeeklyBalancesResponse {
  /** Week-ending Sundays (YYYY-MM-DD), oldest first. */
  weeks: string[];
  /** When the newest snapshot was written (ISO), or null if none yet. */
  lastRunAt: string | null;
  /** When `now` was computed (ISO). */
  nowAt: string;
  clients: WeeklyBalanceClientRow[];
}

@Injectable()
export class WeeklyBalancesService {
  private readonly logger = new Logger(WeeklyBalancesService.name);
  private running: Promise<string[]> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly balances: ClientBalanceService,
  ) {}

  /**
   * Store every client's balance as of the end of `weekEnding` (a Sunday).
   * Uses the same formula as the live balance (ClientBalanceService with an
   * as-of bound), so a week computed late (after downtime) gets exactly the
   * same numbers it would have had on Sunday night. Re-running a week
   * replaces its rows. Clients created after that week are skipped.
   * @returns number of clients stored
   */
  async snapshotWeek(weekEnding: string): Promise<number> {
    const asOf = { ...(buildDateFilter(undefined, weekEnding) as { lte: Date; businessLt: Date }), byEntryTime: true };
    const clients = await this.prisma.client.findMany({
      where: { createdAt: { lt: asOf.businessLt } },
      select: { id: true, currency: true },
    });

    const rows: { clientId: string; weekEnding: Date; balance: string; currency: typeof clients[number]['currency'] }[] = [];
    for (let i = 0; i < clients.length; i += CLIENT_CHUNK) {
      const chunk = clients.slice(i, i + CLIENT_CHUNK);
      const results = await Promise.all(chunk.map((c) => this.balances.computeBalance(c.id, undefined, asOf)));
      chunk.forEach((c, j) =>
        rows.push({ clientId: c.id, weekEnding: asOf.lte, balance: results[j].toFixed(2), currency: c.currency }),
      );
    }

    await this.prisma.$transaction([
      this.prisma.clientWeeklyBalance.deleteMany({ where: { weekEnding: asOf.lte } }),
      this.prisma.clientWeeklyBalance.createMany({ data: rows }),
    ]);
    return rows.length;
  }

  /**
   * Recompute ONE client's already-stored weeks after one of its records moved
   * between two dates. Only weeks whose balance that move can change are
   * touched: a Sunday W is affected when the record counts by W on exactly one
   * of the two dates, i.e. earlier <= W < later. Never creates new weeks.
   * @returns number of weeks rewritten
   */
  async refreshClientWeeks(
    tx: Prisma.TransactionClient,
    clientId: string,
    dayA: string,
    dayB: string,
  ): Promise<number> {
    if (dayA === dayB) return 0;
    const [earlier, later] = dayA < dayB ? [dayA, dayB] : [dayB, dayA];
    const rows = await tx.clientWeeklyBalance.findMany({
      where: {
        clientId,
        weekEnding: { gte: new Date(`${earlier}T00:00:00Z`), lt: new Date(`${later}T00:00:00Z`) },
      },
      select: { id: true, weekEnding: true },
    });
    for (const row of rows) {
      const week = row.weekEnding.toISOString().slice(0, 10);
      const asOf = { ...(buildDateFilter(undefined, week) as { lte: Date; businessLt: Date }), byEntryTime: true };
      const balance = await this.balances.computeBalance(clientId, tx, asOf);
      await tx.clientWeeklyBalance.update({ where: { id: row.id }, data: { balance: balance.toFixed(2) } });
    }
    return rows.length;
  }

  /**
   * Fill in every ended week that has no snapshot yet (first run: the last
   * INITIAL_BACKFILL_WEEKS weeks). With `sundayNight`, today's week is
   * treated as ended and is always (re)written.
   * @returns the week-ending dates written
   */
  run(opts: { sundayNight?: boolean; now?: Date } = {}): Promise<string[]> {
    if (this.running) return this.running;
    this.running = this.doRun(opts).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async doRun({ sundayNight = false, now = new Date() }: { sundayNight?: boolean; now?: Date }): Promise<string[]> {
    const target = lastWeekEnding(businessToday(now), sundayNight);
    const latest = await this.prisma.clientWeeklyBalance.findFirst({
      orderBy: { weekEnding: 'desc' },
      select: { weekEnding: true },
    });

    const earliestAllowed = addDays(target, -7 * (MAX_CATCHUP_WEEKS - 1));
    let start = latest
      ? addDays(latest.weekEnding.toISOString().slice(0, 10), 7)
      : addDays(target, -7 * (INITIAL_BACKFILL_WEEKS - 1));
    if (start < earliestAllowed) start = earliestAllowed;
    // Sunday night always rewrites this week, even if it was already stored.
    if (sundayNight && start > target) start = target;

    const written: string[] = [];
    for (let week = start; week <= target; week = addDays(week, 7)) {
      const count = await this.snapshotWeek(week);
      written.push(week);
      this.logger.log(`Weekly balances stored for week ending ${week} (${count} clients)`);
    }
    return written;
  }

  /** The last `weeks` stored weeks, one row per client, oldest week first. */
  async list(weeks: number): Promise<WeeklyBalancesResponse> {
    // One extra week so the first shown column can be compared too.
    const weekRows = await this.prisma.clientWeeklyBalance.findMany({
      distinct: ['weekEnding'],
      orderBy: { weekEnding: 'desc' },
      take: weeks + 1,
      select: { weekEnding: true },
    });
    const allWeeks = weekRows.map((w) => w.weekEnding.toISOString().slice(0, 10)).reverse();
    const shownWeeks = allWeeks.length > weeks ? allWeeks.slice(1) : allWeeks;

    const [clientRows, rows, last] = await Promise.all([
      this.prisma.client.findMany({
        select: { id: true, name: true, nameAr: true, type: true, currency: true, isActive: true },
      }),
      this.prisma.clientWeeklyBalance.findMany({
        where: { weekEnding: { in: weekRows.map((w) => w.weekEnding) } },
        select: { clientId: true, weekEnding: true, balance: true },
      }),
      this.prisma.clientWeeklyBalance.findFirst({ orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
    ]);

    const byClient = new Map<string, WeeklyBalanceClientRow>();
    for (const c of clientRows) {
      byClient.set(c.id, { ...c, before: null, balances: shownWeeks.map(() => null), now: '0' });
    }
    for (const r of rows) {
      const row = byClient.get(r.clientId);
      if (!row) continue;
      const idx = shownWeeks.indexOf(r.weekEnding.toISOString().slice(0, 10));
      if (idx >= 0) row.balances[idx] = r.balance.toString();
      else row.before = r.balance.toString();
    }

    // Live balance right now — same formula as the Balances page.
    for (let i = 0; i < clientRows.length; i += CLIENT_CHUNK) {
      const chunk = clientRows.slice(i, i + CLIENT_CHUNK);
      const results = await Promise.all(chunk.map((c) => this.balances.computeBalance(c.id)));
      chunk.forEach((c, j) => (byClient.get(c.id)!.now = results[j].toFixed(2)));
    }

    const clients = [...byClient.values()]
      .filter((c) => c.balances.some((b) => b !== null) || c.now !== '0.00')
      .sort((a, b) => a.name.localeCompare(b.name));
    return { weeks: shownWeeks, lastRunAt: last?.createdAt.toISOString() ?? null, nowAt: new Date().toISOString(), clients };
  }
}
