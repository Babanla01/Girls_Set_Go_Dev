/**
 * template-update.controller.ts
 * ---------------------------------------------------------------------------
 * Pulling an update from the course template into a cohort's copy. Instructors of the cohort and
 * admins (the exact permission is checked on every request, as for editing the copy).
 *
 *   GET  /api/v1/course-content/:contentId/template-update         preview: what would change (clean / needs a decision)
 *   POST /api/v1/course-content/:contentId/template-update/apply   apply it to the DRAFT (never live by itself)
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Role } from '@prisma/client';

import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { ApplyTemplateUpdateDto } from './dto/template-update.dto';
import { TemplateUpdateService } from './template-update.service';

@Roles(Role.ADMIN, Role.INSTRUCTOR)
@Controller('course-content')
export class TemplateUpdateController {
  constructor(private readonly updates: TemplateUpdateService) {}

  @Get(':contentId/template-update')
  preview(@CurrentUser() user: AuthenticatedUser, @Param('contentId', new ParseUUIDPipe()) contentId: string) {
    return this.updates.preview(user, contentId);
  }

  @Post(':contentId/template-update/apply')
  @HttpCode(200)
  apply(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contentId', new ParseUUIDPipe()) contentId: string,
    @Body() dto: ApplyTemplateUpdateDto,
  ) {
    return this.updates.apply(user, contentId, dto);
  }
}
