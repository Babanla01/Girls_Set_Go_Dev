/**
 * admin-dashboard.controller.ts  (admins only)
 * ---------------------------------------------------------------------------
 *   GET /api/v1/admin/dashboard   the admin's home screen in one call
 */
import { Controller, Get } from '@nestjs/common';
import { Role } from '@prisma/client';

import type { AuthenticatedUser } from '../../auth/auth.types';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { Roles } from '../../auth/decorators/roles.decorator';
import { AdminDashboardService } from './admin-dashboard.service';

@Roles(Role.ADMIN)
@Controller('admin')
export class AdminDashboardController {
  constructor(private readonly dashboard: AdminDashboardService) {}

  @Get('dashboard')
  get(@CurrentUser() admin: AuthenticatedUser) {
    return this.dashboard.get(admin);
  }
}
