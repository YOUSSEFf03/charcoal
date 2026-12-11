import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator';
import { MobileApiSecretGuard } from '../notifications/mobile-api-secret.guard';
import { ProspectsService } from '../prospects/prospects.service';
import { CreateProspectDto, CreateVisitDto, SetSuggestionStateDto, UpdateProspectDto } from '../prospects/dto/prospect.dto';

/**
 * Prospects for the "Farah Tracking" phone app (2026-12-11). Same auth as the
 * other mobile routes: @Public() skips the Clerk guard and MobileApiSecretGuard
 * checks the shared X-Mobile-Api-Secret. Same service as the web page, so the
 * phone and the web always show the same data. The research settings and the
 * bulk "save suggestions" route stay web/server only.
 */
@ApiExcludeController()
@Controller('mobile/prospects')
@Public()
@UseGuards(MobileApiSecretGuard)
export class MobileProspectsController {
  constructor(private readonly service: ProspectsService) {}

  @Get('suggestions')
  listSuggestions() {
    return this.service.listSuggestions();
  }

  @Patch('suggestions/:id')
  setSuggestionState(@Param('id') id: string, @Body() dto: SetSuggestionStateDto) {
    return this.service.setSuggestionState(id, dto.state);
  }

  @Post('suggestions/:id/add')
  @HttpCode(200)
  addSuggestion(@Param('id') id: string) {
    return this.service.addSuggestionAsProspect(id);
  }

  @Get()
  list() {
    return this.service.list();
  }

  @Post()
  create(@Body() dto: CreateProspectDto) {
    return this.service.create(dto);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateProspectDto) {
    return this.service.update(id, dto);
  }

  @Delete('visits/:visitId')
  removeVisit(@Param('visitId') visitId: string) {
    return this.service.removeVisit(visitId);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.service.remove(id);
  }

  @Post(':id/visits')
  addVisit(@Param('id') id: string, @Body() dto: CreateVisitDto) {
    return this.service.addVisit(id, dto);
  }
}
