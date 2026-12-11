import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/roles.decorator';
import { ProspectsService } from './prospects.service';
import {
  AddSuggestionsDto, CreateProspectDto, CreateVisitDto, ResearchConfigDto, SetSuggestionStateDto, UpdateProspectDto,
} from './dto/prospect.dto';

const SALES = ['owner', 'accountant', 'sales_rep'] as const;

@ApiTags('prospects')
@ApiBearerAuth()
@Controller('prospects')
export class ProspectsController {
  constructor(private readonly service: ProspectsService) {}

  // ---- daily suggestions + research (before the :id routes) ----

  @ApiOperation({ summary: 'Places found by the daily research, newest day first' })
  @Get('suggestions')
  @Roles(...SALES)
  listSuggestions() {
    return this.service.listSuggestions();
  }

  @ApiOperation({ summary: 'Save places from the daily research (already known names are skipped)' })
  @Post('suggestions')
  @Roles('owner')
  addSuggestions(@Body() dto: AddSuggestionsDto) {
    return this.service.addSuggestions(dto);
  }

  @ApiOperation({ summary: 'Mark a suggestion new / client / dismissed' })
  @Patch('suggestions/:id')
  @Roles(...SALES)
  setSuggestionState(@Param('id') id: string, @Body() dto: SetSuggestionStateDto) {
    return this.service.setSuggestionState(id, dto.state);
  }

  @ApiOperation({ summary: 'Add a suggestion to the prospects list' })
  @Post('suggestions/:id/add')
  @HttpCode(200)
  @Roles(...SALES)
  addSuggestion(@Param('id') id: string) {
    return this.service.addSuggestionAsProspect(id);
  }

  @ApiOperation({ summary: 'Research settings: areas and what to look for' })
  @Get('research/config')
  @Roles(...SALES)
  getConfig() {
    return this.service.getConfig();
  }

  @Put('research/config')
  @Roles('owner')
  setConfig(@Body() dto: ResearchConfigDto) {
    return this.service.setConfig(dto);
  }

  @ApiOperation({ summary: 'Everything the daily research needs (areas in order, names to skip)' })
  @Get('research/context')
  @Roles('owner')
  researchContext() {
    return this.service.researchContext();
  }

  // ---- prospects ----

  @Get()
  @Roles(...SALES)
  list() {
    return this.service.list();
  }

  @Post()
  @Roles(...SALES)
  create(@Body() dto: CreateProspectDto) {
    return this.service.create(dto);
  }

  @Patch(':id')
  @Roles(...SALES)
  update(@Param('id') id: string, @Body() dto: UpdateProspectDto) {
    return this.service.update(id, dto);
  }

  @Delete('visits/:visitId')
  @Roles(...SALES)
  removeVisit(@Param('visitId') visitId: string) {
    return this.service.removeVisit(visitId);
  }

  @Delete(':id')
  @Roles(...SALES)
  remove(@Param('id') id: string) {
    return this.service.remove(id);
  }

  @ApiOperation({ summary: 'Log a visit (also updates the status and next visit date)' })
  @Post(':id/visits')
  @Roles(...SALES)
  addVisit(@Param('id') id: string, @Body() dto: CreateVisitDto) {
    return this.service.addVisit(id, dto);
  }
}
