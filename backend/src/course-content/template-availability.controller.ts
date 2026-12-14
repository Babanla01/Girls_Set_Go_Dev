/**
 * template-availability.controller.ts
 * ---------------------------------------------------------------------------
 *   GET /api/v1/template-updates   the running cohorts that have a template update waiting
 *                                  (an instructor sees her own cohorts; an admin sees all)
 */
import { Controller, Get } from '@nestjs/common';
import { Role } from '@prisma/client';

import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { TemplateAvailabilityService } from './template-availability.service';

@Roles(Role.ADMIN, Role.INSTRUCTOR)
@Controller('template-updates')
export class TemplateAvailabilityController {
  constructor(private readonly availability: TemplateAvailabilityService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.availability.list(user);
  }
}
