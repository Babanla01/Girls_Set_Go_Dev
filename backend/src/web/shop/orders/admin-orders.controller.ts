/**
 * admin-orders.controller.ts
 * ---------------------------------------------------------------------------
 * Admin-only orders and refunds (class-level @Roles(ADMIN): students and instructors get 403). MONEY IS WHOLE CENTS.
 * Customers' names, emails and addresses are personal data: only admins ever see them.
 *
 *   GET   /api/v1/admin/shop/orders                       list (q, paymentStatus, fulfilmentStatus, delivery, needsReview, pages)
 *   GET   /api/v1/admin/shop/orders/:id                   one order: customer, address, items, totals, refunds, timeline
 *   POST  /api/v1/admin/shop/orders/:id/refunds           refund (partial allowed; items to restock chosen per refund)
 *   POST  /api/v1/admin/shop/refunds/:id/retry            send a saved, still-pending refund again (same key: never twice)
 *   GET   /api/v1/admin/shop/checkouts                    attempts that did not become orders ("No order") and ones still waiting
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { Request } from 'express';

import { AuthenticatedUser, getRequestContext } from '../../../auth/auth.types';
import { CurrentUser } from '../../../auth/decorators/current-user.decorator';
import { Roles } from '../../../auth/decorators/roles.decorator';
import { ListCheckoutsQuery, ListOrdersQuery } from './dto/list-orders.query';
import { RefundDto } from './dto/refund.dto';
import { OrdersService } from './orders.service';
import { RefundsService } from './refunds.service';

@Roles(Role.ADMIN)
@Controller('admin/shop')
export class AdminOrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly refunds: RefundsService,
  ) {}

  @Get('orders')
  list(@Query() query: ListOrdersQuery) {
    return this.orders.list(query);
  }

  @Get('orders/:id')
  detail(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.orders.getOne(id);
  }

  @Post('orders/:id/refunds')
  @HttpCode(200)
  refund(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: RefundDto, @Req() req: Request) {
    return this.refunds.request(admin, id, dto, getRequestContext(req));
  }

  @Post('refunds/:id/retry')
  @HttpCode(200)
  retry(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Req() req: Request) {
    return this.refunds.retry(admin, id, getRequestContext(req));
  }

  @Get('checkouts')
  checkouts(@Query() query: ListCheckoutsQuery) {
    return this.orders.listCheckouts(query);
  }
}