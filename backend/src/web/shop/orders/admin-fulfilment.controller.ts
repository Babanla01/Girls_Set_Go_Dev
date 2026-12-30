/**
 * admin-fulfilment.controller.ts
 * ---------------------------------------------------------------------------
 * Admin-only packing, shipping and the dashboard (class-level @Roles(ADMIN): students and instructors get 403).
 *
 *   POST   /api/v1/admin/shop/orders/:id/ship          carrier + tracking number (+ email the customer)
 *   POST   /api/v1/admin/shop/orders/:id/collected     handed over at an event
 *   POST   /api/v1/admin/shop/orders/:id/returned      the order came back
 *   PATCH  /api/v1/admin/shop/shipments/:id            fix a typing mistake (and optionally email it again)
 *   PATCH  /api/v1/admin/shop/orders/:id/note          the internal staff note ("" clears it)
 *   GET    /api/v1/admin/shop/orders/:id/packing-slip  what goes in the box (no prices)
 *   GET    /api/v1/admin/shop/stats                    the dashboard figures
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { Request } from 'express';

import { AuthenticatedUser, getRequestContext } from '../../../auth/auth.types';
import { CurrentUser } from '../../../auth/decorators/current-user.decorator';
import { Roles } from '../../../auth/decorators/roles.decorator';
import { OrderNoteDto, ShipOrderDto, UpdateShipmentDto } from './dto/fulfilment.dto';
import { FulfilmentService } from './fulfilment.service';
import { StatsService } from './stats.service';

@Roles(Role.ADMIN)
@Controller('admin/shop')
export class AdminFulfilmentController {
  constructor(
    private readonly fulfilment: FulfilmentService,
    private readonly stats: StatsService,
  ) {}

  @Post('orders/:id/ship')
  ship(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: ShipOrderDto, @Req() req: Request) {
    return this.fulfilment.ship(admin, id, dto, getRequestContext(req));
  }

  @Post('orders/:id/collected')
  @HttpCode(200)
  collected(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Req() req: Request) {
    return this.fulfilment.markCollected(admin, id, getRequestContext(req));
  }

  @Post('orders/:id/returned')
  @HttpCode(200)
  returned(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Req() req: Request) {
    return this.fulfilment.markReturned(admin, id, getRequestContext(req));
  }

  @Patch('shipments/:id')
  correct(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: UpdateShipmentDto, @Req() req: Request) {
    return this.fulfilment.correctShipment(admin, id, dto, getRequestContext(req));
  }

  @Patch('orders/:id/note')
  note(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: OrderNoteDto, @Req() req: Request) {
    return this.fulfilment.updateNote(admin, id, dto, getRequestContext(req));
  }

  @Get('orders/:id/packing-slip')
  packingSlip(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Req() req: Request) {
    return this.fulfilment.packingSlip(admin, id, getRequestContext(req));
  }

  @Get('stats')
  dashboard() {
    return this.stats.dashboard();
  }
}