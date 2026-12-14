/**
 * template-push.controller.ts  (admins only)
 * ---------------------------------------------------------------------------
 *   GET  /api/v1/admin/courses/:courseId/template-push   preview: each running cohort, its update status and conflicts
 *   POST /api/v1/admin/courses/:courseId/template-push   push the update to the chosen cohorts (notify, or also apply clean changes to drafts)
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { Request } from 'express';

import { AuthenticatedUser, getRequestContext } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { PushTemplateDto } from './dto/template-push.dto';
import { TemplatePushService } from './template-push.service';

@Roles(Role.ADMIN)
@Controller('admin/courses')
export class TemplatePushController {
  constructor(private readonly pushes: TemplatePushService) {}

  @Get(':courseId/template-push')
  preview(@CurrentUser() admin: AuthenticatedUser, @Param('courseId', new ParseUUIDPipe()) courseId: string) {
    return this.pushes.preview(admin, courseId);
  }

  @Post(':courseId/template-push')
  @HttpCode(200)
  push(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('courseId', new ParseUUIDPipe()) courseId: string,
    @Body() dto: PushTemplateDto,
    @Req() req: Request,
  ) {
    return this.pushes.push(admin, courseId, dto, getRequestContext(req));
  }
}
