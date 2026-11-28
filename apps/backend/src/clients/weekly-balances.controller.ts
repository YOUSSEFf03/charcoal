import { Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/roles.decorator';
import { WeeklyBalancesService } from './weekly-balances.service';

@ApiTags('weekly-balances')
@ApiBearerAuth()
@Controller('weekly-balances')
export class WeeklyBalancesController {
  constructor(private readonly service: WeeklyBalancesService) {}

  @ApiOperation({ summary: "Each client's stored end-of-week balance for the last N weeks" })
  @Get()
  @Roles('owner', 'accountant', 'sales_rep')
  list(@Query('weeks') weeksRaw?: string) {
    const n = parseInt(weeksRaw ?? '', 10);
    const weeks = Number.isFinite(n) ? Math.min(52, Math.max(1, n)) : 8;
    return this.service.list(weeks);
  }

  @ApiOperation({ summary: 'Store any missing weekly balances now' })
  @Post('run')
  @HttpCode(200)
  @Roles('owner')
  async run() {
    const weeks = await this.service.run();
    return { weeksWritten: weeks };
  }
}
