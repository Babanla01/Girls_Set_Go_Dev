/**
 * template-suggestions-admin.controller.ts  (admins only)
 * ---------------------------------------------------------------------------
 *   GET  /api/v1/admin/template-suggestions                the review queue (?status=NEW|ACCEPTED|DECLINED|WITHDRAWN|ALL, ?courseId, paging)
 *   GET  /api/v1/admin/template-suggestions/:id            one suggestion: the template then, hers, and the template now
 *   POST /api/v1/admin/template-suggestions/:id/accept     apply it to the template's DRAFT (never published by this)
 *   POST /api/v1/admin/template-suggestions/:id/decline    decline, with a note for the instructor
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { Request } from 'express';

import { AuthenticatedUser, getRequestContext } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { AcceptSuggestionDto, DeclineSuggestionDto, ListSuggestionsQuery } from './dto/template-suggestion.dto';
import { TemplateSuggestionsService } from './template-suggestions.service';

@Roles(Role.ADMIN)
@Controller('admin/template-suggestions')
export class TemplateSuggestionsAdminController {
  constructor(private readonly suggestions: TemplateSuggestionsService) {}

  @Get()
  list(@CurrentUser() admin: AuthenticatedUser, @Query() query: ListSuggestionsQuery) {
    return this.suggestions.listAdmin(admin, query);
  }

  @Get(':id')
  detail(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.suggestions.detail(admin, id);
  }

  @Post(':id/accept')
  @HttpCode(200)
  accept(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AcceptSuggestionDto,
    @Req() req: Request,
  ) {
    return this.suggestions.accept(admin, id, dto, getRequestContext(req));
  }

  @Post(':id/decline')
  @HttpCode(200)
  decline(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: DeclineSuggestionDto,
    @Req() req: Request,
  ) {
    return this.suggestions.decline(admin, id, dto, getRequestContext(req));
  }
}
