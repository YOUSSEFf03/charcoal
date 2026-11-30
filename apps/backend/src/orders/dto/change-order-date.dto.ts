import { Matches } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class ChangeOrderDateDto {
  @ApiProperty({ description: 'Corrected order date (YYYY-MM-DD, Beirut calendar day)', example: '2026-11-26' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date must be YYYY-MM-DD' })
  date: string;
}
