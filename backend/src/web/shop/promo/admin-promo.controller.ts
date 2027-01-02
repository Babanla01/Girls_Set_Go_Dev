/**
 * admin-promo.controller.ts
 * ---------------------------------------------------------------------------
 * Admin-only promo codes (class-level @Roles(ADMIN): students and instructors get 403). MONEY IS WHOLE CENTS.
 *
 *   GET    /api/v1/admin/shop/promo-codes          list (q, state=active|paused|scheduled|ended, pages) with usage
 *   POST   /api/v1/admin/shop/promo-codes          create a code
 *   GET    /api/v1/admin/shop/promo-codes/:id      one code: its limits, scope, usage, savings and recent uses
 *   PATCH  /api/v1/admin/shop/promo-codes/:id      change limits, pause / resume ("active"), scope (send baseRevision)
 *   DELETE /api/v1/admin/shop/promo-codes/:id      delete a code that was never used (a used one is paused instead)
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { Request } from 'express';

import { AuthenticatedUser, getRequestContext } from '../../../auth/auth.types';
import { CurrentUser } from '../../../auth/decorators/current-user.decorator';
import { Roles } from '../../../auth/decorators/roles.decorator';
import { CreatePromoDto, ListPromosQuery, UpdatePromoDto } from './dto/promo.dto';
import { PromoService } from './promo.service';

@Roles(Role.ADMIN)
@Controller('admin/shop/promo-codes')
export class AdminPromoController {
  constructor(private readonly promos: PromoService) {}

  @Get()
  list(@Query() query: ListPromosQuery) {
    return this.promos.list(query);
  }

  @Post()
  create(@CurrentUser() admin: AuthenticatedUser, @Body() dto: CreatePromoDto, @Req() req: Request) {
    return this.promos.create(admin, dto, getRequestContext(req));
  }

  @Get(':id')
  detail(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.promos.getOne(id);
  }

  @Patch(':id')
  update(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: UpdatePromoDto, @Req() req: Request) {
    return this.promos.update(admin, id, dto, getRequestContext(req));
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Req() req: Request): Promise<void> {
    await this.promos.remove(admin, id, getRequestContext(req));
  }
}