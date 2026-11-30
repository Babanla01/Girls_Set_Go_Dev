/**
 * admin-notify-me.controller.ts
 * ---------------------------------------------------------------------------
 * Admin-only: the "Notify me when applications open" list (class-level @Roles(ADMIN)).
 *
 *   GET    /api/v1/admin/notify-me                    the list (status, search, pages) with the counts
 *   GET    /api/v1/admin/notify-me/export             download the list as a spreadsheet (CSV)
 *   POST   /api/v1/admin/notify-me/notify-opening     email everyone that applications are open
 *   DELETE /api/v1/admin/notify-me/:id                delete an address completely (a privacy request)
 */
import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, StreamableFile } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { Request } from 'express';

import { AuthenticatedUser, getRequestContext } from '../../auth/auth.types';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { Roles } from '../../auth/decorators/roles.decorator';
import { ListSignupsQuery } from './dto/list-signups.query';
import { NotifyOpeningDto } from './dto/notify-opening.dto';
import { NotifyMeService } from './notify-me.service';

@Roles(Role.ADMIN)
@Controller('admin/notify-me')
export class AdminNotifyMeController {
  constructor(private readonly notifyMe: NotifyMeService) {}

  @Get()
  list(@Query() query: ListSignupsQuery) {
    return this.notifyMe.list(query);
  }

  // Fixed words are declared before the ":id" route so they are never mistaken for an id.
  @Get('export')
  @Header('Cache-Control', 'no-store')
  async export(@CurrentUser() admin: AuthenticatedUser, @Req() req: Request): Promise<StreamableFile> {
    const csv = await this.notifyMe.exportCsv(admin, getRequestContext(req));
    const day = new Date().toISOString().slice(0, 10);
    // The leading mark makes Excel read the file as UTF-8 (names with accents show correctly).
    return new StreamableFile(Buffer.from(`\uFEFF${csv}`, 'utf8'), {
      type: 'text/csv; charset=utf-8',
      disposition: `attachment; filename="notify-me-${day}.csv"`,
    });
  }

  @Post('notify-opening')
  @HttpCode(200)
  notifyOpening(@CurrentUser() admin: AuthenticatedUser, @Body() dto: NotifyOpeningDto, @Req() req: Request) {
    return this.notifyMe.notifyOpening(admin, dto, getRequestContext(req));
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Req() req: Request): Promise<void> {
    await this.notifyMe.remove(admin, id, getRequestContext(req));
  }
}