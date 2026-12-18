import { Type } from 'class-transformer';
import { IsBoolean, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, MaxLength, ValidateNested } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

const QUANTITY = /^\d{1,7}(\.\d{1,3})?$/;
const MONEY = /^\d{1,8}(\.\d{1,2})?$/;

/** What the client takes instead of the returned goods. */
export class ReplacementDto {
  @ApiProperty({ example: 'ayin white bag 1' })
  @IsString()
  @IsNotEmpty()
  charcoalType: string;

  @ApiProperty({ example: 'A' })
  @IsString()
  @IsNotEmpty()
  grade: string;

  @ApiProperty({ description: 'Bag type UUID; omitted = sold by kg', required: false })
  @IsOptional()
  @IsUUID('all')
  bagTypeId?: string;

  @ApiProperty({ description: 'Bags when bagTypeId is set, otherwise kg', example: '200' })
  @Matches(QUANTITY, { message: 'replacement quantity must be a positive number' })
  quantity: string;

  @ApiProperty({ description: 'Price per bag or per kg', example: '0.60' })
  @Matches(MONEY, { message: 'replacement price must be a number with at most 2 decimals' })
  price: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  supplierName?: string;
}

export class CreateOrderReturnDto {
  @ApiProperty({ description: 'One UUID per dialog: a repeated request is recorded once' })
  @IsUUID('all')
  idempotencyKey: string;

  @ApiProperty({ description: 'Quantity that came back: bags for a bag order, kg otherwise', example: '85' })
  @Matches(QUANTITY, { message: 'quantity must be a positive number' })
  quantity: string;

  @ApiProperty({ description: 'true = to the waste pool instead of good stock', required: false })
  @IsOptional()
  @IsBoolean()
  damaged?: boolean;

  @ApiProperty({
    description: 'Already-paid money given back by hand; the client payments go down by this much. ' +
      'Omitted = everything left over for a plain return, 0 (kept as client credit) with a replacement.',
    required: false,
    example: '51.00',
  })
  @IsOptional()
  @Matches(MONEY, { message: 'moneyBack must be a number with at most 2 decimals' })
  moneyBack?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @ApiProperty({ required: false, type: ReplacementDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ReplacementDto)
  replacement?: ReplacementDto;
}
