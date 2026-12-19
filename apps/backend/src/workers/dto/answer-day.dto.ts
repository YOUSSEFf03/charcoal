import { IsBoolean, IsOptional, Matches } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class AnswerDayDto {
  @ApiProperty({ description: 'The day being answered', example: '2026-12-19' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/) date: string;

  @ApiProperty({ description: 'Did this driver work that day?' })
  @IsBoolean() worked: boolean;

  @ApiProperty({ description: 'USD to add to expenses; required when worked is true', required: false, example: '25.00' })
  @IsOptional() @Matches(/^\d{1,6}(\.\d{1,2})?$/) amount?: string;
}
