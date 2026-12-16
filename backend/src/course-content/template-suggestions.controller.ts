/**
 * template-suggestions.controller.ts  (instructors)
 * ---------------------------------------------------------------------------
 * An instructor suggests changes to the course template from her cohort's copy.
 *
 *   POST /api/v1/course-content/:contentId/suggestions                           suggest one item of her copy
 *   GET  /api/v1/course-content/:contentId/suggestions                           the suggestions made from this copy, with their status
 *   POST /api/v1/course-content/:contentId/suggestions/:suggestionId/withdraw    withdraw a pending suggestion
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { Request } from 'express';

import { AuthenticatedUser, getRequestContext } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { CreateSuggestionDto } from './dto/template-suggestion.dto';
import { TemplateSuggestionsService } from './template-suggestions.service';

@Roles(Role.INSTRUCTOR)
@Controller('course-content')
export class TemplateSuggestionsController {
  constructor(private readonly suggestions: TemplateSuggestionsService) {}

  @Post(':contentId/suggestions')
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contentId', new ParseUUIDPipe()) contentId: string,
    @Body() dto: CreateSuggestionDto,
    @Req() req: Request,
  ) {
    return this.suggestions.create(user, contentId, dto, getRequestContext(req));
  }

  @Get(':contentId/suggestions')
  list(@CurrentUser() user: AuthenticatedUser, @Param('contentId', new ParseUUIDPipe()) contentId: string) {
    return this.suggestions.listMine(user, contentId);
  }

  @Post(':contentId/suggestions/:suggestionId/withdraw')
  @HttpCode(200)
  withdraw(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contentId', new ParseUUIDPipe()) contentId: string,
    @Param('suggestionId', new ParseUUIDPipe()) suggestionId: string,
    @Req() req: Request,
  ) {
    return this.suggestions.withdraw(user, contentId, suggestionId, getRequestContext(req));
  }
}
