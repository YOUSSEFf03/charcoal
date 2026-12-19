import { IsOptional, Matches } from 'class-validator';
import { ApiProperty, PartialType } from '@nestjs/swagger';
import { CreateWorkerDto } from './create-worker.dto';

export class UpdateWorkerDto extends PartialType(CreateWorkerDto) {
  @ApiProperty({ description: 'Driver amount per day worked; null = the daily wage from Settings', required: false, example: '25.00' })
  @IsOptional() @Matches(/^\d{1,6}(\.\d{1,2})?$/) dailyAmount?: string | null;
}
