/**
 * student-password.controller.ts  (admins only)
 * ---------------------------------------------------------------------------
 *   POST /api/v1/admin/students/:id/reset-password   email the student a password reset link (10 a minute)
 */
import { Controller, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Role } from '@prisma/client';
import type { Request } from 'express';

import { AuthenticatedUser, getRequestContext } from '../../auth/auth.types';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { Roles } from '../../auth/decorators/roles.decorator';
import { StudentPasswordResetService } from './student-password-reset.service';

@Roles(Role.ADMIN)
@Controller('admin/students')
export class StudentPasswordController {
  constructor(private readonly passwordReset: StudentPasswordResetService) {}

  @Post(':id/reset-password')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  send(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Req() req: Request) {
    return this.passwordReset.send(admin, id, getRequestContext(req));
  }
}
