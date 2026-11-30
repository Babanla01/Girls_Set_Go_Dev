/**
 * students-export.controller.ts  (admins only)
 * ---------------------------------------------------------------------------
 *   GET /api/v1/admin/students/export   the students list as a CSV file (10 a minute)
 *        accepts the same filters as the list: search, accountStatus, applicationStatus, trackId, cohortId
 *
 * IMPORTANT: this controller is registered BEFORE the one with "students/:id" (see AdminModule),
 * so "export" is never mistaken for a student id.
 */
import { Controller, Get, Query, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Role } from '@prisma/client';
import type { Request, Response } from 'express';

import { AuthenticatedUser, getRequestContext } from '../../auth/auth.types';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { Roles } from '../../auth/decorators/roles.decorator';
import { ListStudentsQuery } from './dto/list-students.query';
import { StudentsExportService } from './students-export.service';

@Roles(Role.ADMIN)
@Controller('admin/students')
export class StudentsExportController {
  constructor(private readonly exporter: StudentsExportService) {}

  @Get('export')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async export(
    @CurrentUser() admin: AuthenticatedUser,
    @Query() query: ListStudentsQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const csv = await this.exporter.exportCsv(admin, query, getRequestContext(req));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="students-${this.exporter.fileDate()}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    return csv;
  }
}
