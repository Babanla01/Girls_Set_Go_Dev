/**
 * public-shop.controller.ts
 * ---------------------------------------------------------------------------
 * The shop as visitors see it (no sign-in). Nothing is visible until the setting shop.enabled is on.
 * MONEY IS WHOLE CENTS. The pages are cacheable for 30 seconds, so a busy shop costs the server very little.
 *
 *   GET  /api/v1/public/shop/config                       display rules (shipping, collection, WhatsApp, whether the shop is open)
 *   GET  /api/v1/public/shop/categories                   categories with how many products each has
 *   GET  /api/v1/public/shop/products                     the shop page: filters, search, sort, paging, filter counts
 *   GET  /api/v1/public/shop/products/:slug               one product
 *   POST /api/v1/public/shop/products/:slug/notify-me     "tell me when it is back in stock" (8 a visitor an hour)
 *   GET  /api/v1/public/shop/preview/:token               an admin's one-hour preview of a product that is not on sale yet
 */
import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { IsString, Matches, MaxLength } from 'class-validator';

import { Public } from '../../auth/decorators/public.decorator';
import { FORM_RATE_LIMIT } from '../forms/form.constants';
import { CatalogService } from './catalog.service';
import { PublicProductsQuery } from './dto/public-products.query';
import { StockAlertDto } from './dto/stock-alert.dto';
import { StockAlertsService } from './stock-alerts.service';

class SlugParam {
  @IsString()
  @MaxLength(100)
  @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/, { message: 'Product not found.' })
  slug!: string;
}

class TokenParam {
  @IsString()
  @MaxLength(200)
  token!: string;
}

const CACHE = 'public, max-age=30, stale-while-revalidate=120';

@Public()
@SkipThrottle()
@Controller('public/shop')
export class PublicShopController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly alerts: StockAlertsService,
  ) {}

  @Get('config')
  @Header('Cache-Control', CACHE)
  config() {
    return this.catalog.config();
  }

  @Get('categories')
  @Header('Cache-Control', CACHE)
  categories() {
    return this.catalog.categories();
  }

  @Get('products')
  @Header('Cache-Control', CACHE)
  list(@Query() query: PublicProductsQuery) {
    return this.catalog.list(query);
  }

  @Get('products/:slug')
  @Header('Cache-Control', CACHE)
  detail(@Param() params: SlugParam) {
    return this.catalog.detail(params.slug);
  }

  @Post('products/:slug/notify-me')
  @HttpCode(200)
  @Throttle({ default: FORM_RATE_LIMIT })
  notify(@Param() params: SlugParam, @Body() dto: StockAlertDto) {
    return this.alerts.subscribe(params.slug, dto);
  }

  @Get('preview/:token')
  @Header('Cache-Control', 'no-store')
  preview(@Param() params: TokenParam) {
    return this.catalog.preview(params.token);
  }
}