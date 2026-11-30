import { Module } from '@nestjs/common';
import { ClientsController } from './clients.controller';
import { ClientsService } from './clients.service';
import { ClientBalanceService } from './client-balance.service';
import { WeeklyBalancesController } from './weekly-balances.controller';
import { WeeklyBalancesService } from './weekly-balances.service';
import { WeeklyBalancesScheduler } from './weekly-balances.scheduler';

@Module({
  controllers: [ClientsController, WeeklyBalancesController],
  providers: [ClientsService, ClientBalanceService, WeeklyBalancesService, WeeklyBalancesScheduler],
  exports: [ClientsService, ClientBalanceService, WeeklyBalancesService],
})
export class ClientsModule {}
