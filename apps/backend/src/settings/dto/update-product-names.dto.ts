import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsNotEmpty, IsString, MaxLength, ValidateNested } from 'class-validator';

export class ProductNameDto {
  @ApiProperty({ description: 'Product (charcoal type) name as used on stock and orders', example: 'ayin white bag' })
  @IsString() @IsNotEmpty() @MaxLength(200) name: string;

  @ApiProperty({ description: 'Arabic name; blank removes it' })
  @IsString() @MaxLength(200) nameAr: string;
}

export class UpdateProductNamesDto {
  @ApiProperty({ type: [ProductNameDto] })
  @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => ProductNameDto)
  items: ProductNameDto[];
}
