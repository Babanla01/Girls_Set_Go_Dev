/**
 * admin-products.controller.ts
 * ---------------------------------------------------------------------------
 * Admin-only product management (class-level @Roles(ADMIN): students and instructors get 403).
 * MONEY IS WHOLE CENTS everywhere.
 *
 *   GET    /api/v1/admin/shop/products                       list (q, status, categoryId, stock=low|sold_out, pages)
 *   POST   /api/v1/admin/shop/products                       new product (draft)
 *   GET    /api/v1/admin/shop/products/:id                   one product in full, with what is missing to put it on sale
 *   PATCH  /api/v1/admin/shop/products/:id                   change it (send "baseRevision")
 *   DELETE /api/v1/admin/shop/products/:id                   delete a draft that never had stock
 *   POST   /api/v1/admin/shop/products/:id/status            DRAFT | ACTIVE (on sale) | ARCHIVED
 *   PUT    /api/v1/admin/shop/products/:id/images            the whole picture list, in order (max 6)
 *   PUT    /api/v1/admin/shop/products/:id/related           the "goes well with" add-ons (max 6)
 *   POST   /api/v1/admin/shop/products/:id/stock             add or remove units (written to the stock ledger)
 *   GET    /api/v1/admin/shop/products/:id/stock-movements   the stock ledger of this product
 *   POST   /api/v1/admin/shop/products/:id/preview-link      a one-hour link to see it on the shop before it is on sale
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { Request } from 'express';

import { AuthenticatedUser, getRequestContext } from '../../auth/auth.types';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { Roles } from '../../auth/decorators/roles.decorator';
import { PaginationQueryDto } from '../../common/pagination/pagination';
import { AdjustStockDto } from './dto/adjust-stock.dto';
import { CreateProductDto } from './dto/create-product.dto';
import { ListProductsQuery } from './dto/list-products.query';
import { SetProductImagesDto } from './dto/set-images.dto';
import { SetRelatedDto } from './dto/set-related.dto';
import { SetProductStatusDto } from './dto/set-status.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { ProductsService } from './products.service';
import { StockService } from './stock.service';

@Roles(Role.ADMIN)
@Controller('admin/shop/products')
export class AdminProductsController {
  constructor(
    private readonly products: ProductsService,
    private readonly stock: StockService,
  ) {}

  @Get()
  list(@Query() query: ListProductsQuery) {
    return this.products.list(query);
  }

  @Post()
  create(@CurrentUser() admin: AuthenticatedUser, @Body() dto: CreateProductDto, @Req() req: Request) {
    return this.products.create(admin, dto, getRequestContext(req));
  }

  @Get(':id')
  detail(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.products.getOne(id);
  }

  @Patch(':id')
  update(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: UpdateProductDto, @Req() req: Request) {
    return this.products.update(admin, id, dto, getRequestContext(req));
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Req() req: Request): Promise<void> {
    await this.products.remove(admin, id, getRequestContext(req));
  }

  @Post(':id/status')
  @HttpCode(200)
  status(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: SetProductStatusDto, @Req() req: Request) {
    return this.products.setStatus(admin, id, dto, getRequestContext(req));
  }

  @Put(':id/images')
  images(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: SetProductImagesDto, @Req() req: Request) {
    return this.products.setImages(admin, id, dto, getRequestContext(req));
  }

  @Put(':id/related')
  related(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: SetRelatedDto, @Req() req: Request) {
    return this.products.setRelated(admin, id, dto, getRequestContext(req));
  }

  @Post(':id/stock')
  @HttpCode(200)
  adjustStock(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: AdjustStockDto, @Req() req: Request) {
    return this.stock.adjust(admin, id, dto, getRequestContext(req));
  }

  @Get(':id/stock-movements')
  movements(@Param('id', new ParseUUIDPipe()) id: string, @Query() query: PaginationQueryDto) {
    return this.stock.movements(id, query);
  }

  @Post(':id/preview-link')
  @HttpCode(200)
  preview(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.products.previewLink(id);
  }
}