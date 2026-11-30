/**
 * admin-forms.controller.ts
 * ---------------------------------------------------------------------------
 * Admin-only: the messages from the Contact, Volunteer and Partner forms
 * (class-level @Roles(ADMIN): students and instructors get 403).
 *
 *   GET    /api/v1/admin/forms             list (type, status, search, pages) with the NEW counts for the menu badge
 *   GET    /api/v1/admin/forms/:id         one message in full
 *   PATCH  /api/v1/admin/forms/:id         { "status": "READ" | "ARCHIVED" | "NEW" }
 *   DELETE /api/v1/admin/forms/:id         delete a message (a privacy request)
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Query, Req } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { Request } from 'express';

import { AuthenticatedUser, getRequestContext } from '../../auth/auth.types';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { Roles } from '../../auth/decorators/roles.decorator';
import { AdminFormsService } from './admin-forms.service';
import { ListSubmissionsQuery } from './dto/list-submissions.query';
import { UpdateSubmissionDto } from './dto/update-submission.dto';

@Roles(Role.ADMIN)
@Controller('admin/forms')
export class AdminFormsController {
  constructor(private readonly forms: AdminFormsService) {}

  @Get()
  list(@Query() query: ListSubmissionsQuery) {
    return this.forms.list(query);
  }

  @Get(':id')
  detail(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.forms.getOne(id);
  }

  @Patch(':id')
  update(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateSubmissionDto,
    @Req() req: Request,
  ) {
    return this.forms.updateStatus(admin, id, dto.status, getRequestContext(req));
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Req() req: Request): Promise<void> {
    await this.forms.remove(admin, id, getRequestContext(req));
  }
}