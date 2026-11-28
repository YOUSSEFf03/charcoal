import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { WeeklyBalancesService } from './weekly-balances.service';

/**
 * When weekly balances get stored.
 *
 * - Sunday 23:50 Beirut: store this week's balances. The server suspends
 *   every night at 00:30 (nightly-sleep), so this runs before it goes down.
 * - Every day 09:30 (after the 09:00 wake-up) and 30 s after the backend
 *   starts: fill in any week that was missed (server off / asleep on Sunday
 *   night). Missed weeks get the exact end-of-Sunday numbers, because the
 *   balance is computed "as of" that date, not "now".
 */
@Injectable()
export class WeeklyBalancesScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(WeeklyBalancesScheduler.name);

  constructor(private readonly service: WeeklyBalancesService) {}

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV === 'test') return;
    setTimeout(() => void this.safeRun(false), 30_000).unref();
  }

  @Cron('50 23 * * 0', { name: 'weekly-balances-sunday', timeZone: 'Asia/Beirut' })
  handleSundayNight(): Promise<void> {
    return this.safeRun(true);
  }

  @Cron('30 9 * * *', { name: 'weekly-balances-catch-up', timeZone: 'Asia/Beirut' })
  handleDailyCatchUp(): Promise<void> {
    return this.safeRun(false);
  }

  private async safeRun(sundayNight: boolean): Promise<void> {
    try {
      await this.service.run({ sundayNight });
    } catch (err) {
      this.logger.error(`Weekly balances run failed: ${(err as Error).message}`, (err as Error).stack);
    }
  }
}
