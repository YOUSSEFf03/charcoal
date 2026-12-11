import { ApiProperty, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsIn, IsNotEmpty, IsOptional, IsString, Matches, MaxLength, ValidateNested,
} from 'class-validator';

export const PROSPECT_STATUSES = ['to_visit', 'visited', 'interested', 'not_interested', 'became_client'] as const;
export const SUGGESTION_STATES = ['new', 'added', 'client', 'dismissed'] as const;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class CreateProspectDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(200) name: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(100) type?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(200) area?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(200) contact?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(100) phone?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(100) assignedTo?: string;
  @ApiProperty({ required: false, enum: PROSPECT_STATUSES }) @IsOptional() @IsIn(PROSPECT_STATUSES) status?: string;
  @ApiProperty({ required: false, description: 'YYYY-MM-DD, empty = none' })
  @IsOptional() @IsString() @Matches(/^(\d{4}-\d{2}-\d{2})?$/) nextVisit?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(5000) notes?: string;
}

export class UpdateProspectDto extends PartialType(CreateProspectDto) {}

export class CreateVisitDto {
  @ApiProperty({ description: 'YYYY-MM-DD' }) @IsString() @Matches(DAY) date: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(100) by?: string;
  @ApiProperty({ enum: PROSPECT_STATUSES }) @IsIn(PROSPECT_STATUSES) status: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(5000) notes?: string;
  @ApiProperty({ required: false, description: 'YYYY-MM-DD, empty = none' })
  @IsOptional() @IsString() @Matches(/^(\d{4}-\d{2}-\d{2})?$/) nextVisit?: string;
}

export class SetSuggestionStateDto {
  @ApiProperty({ enum: SUGGESTION_STATES }) @IsIn(SUGGESTION_STATES) state: string;
}

export class SuggestionItemDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(200) name: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(100) type?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(200) area?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(300) address?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(100) phone?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(1000) mapsUrl?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(1000) source?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(1000) why?: string;
  @ApiProperty({ required: false, enum: SUGGESTION_STATES }) @IsOptional() @IsIn(SUGGESTION_STATES) state?: string;
  @ApiProperty({ required: false, description: 'YYYY-MM-DD, default today (Beirut)' })
  @IsOptional() @IsString() @Matches(DAY) day?: string;
}

export class AddSuggestionsDto {
  @ApiProperty({ type: [SuggestionItemDto] })
  @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => SuggestionItemDto)
  items: SuggestionItemDto[];
}

export class ResearchConfigDto {
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) areas: string[];
  @ApiProperty() @IsString() @MaxLength(2000) kinds: string;
  @ApiProperty({ required: false, description: 'How many places per day (1-30)' })
  @IsOptional() @Type(() => Number) perDay?: number;
}
