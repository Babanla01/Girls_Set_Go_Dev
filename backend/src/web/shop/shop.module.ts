/**
 * shop.module.ts
 * ---------------------------------------------------------------------------
 * The shop catalog: products, categories, the stock ledger, "back in stock" alerts, and the shop's settings.
 * (Cart, checkout, payment and orders arrive in the next batches.)
 */
import { Module, OnModuleInit } from '@nestjs/common';

import { SettingsRegistry } from '../../platform/settings/settings.registry';
import { CmsModule } from '../cms/cms.module';
import { RevalidationService } from '../cms/pages/revalidation.service';
import { AdminCategoriesController } from './admin-categories.controller';
import { AdminProductsController } from './admin-products.controller';
import { CatalogService } from './catalog.service';
import { CategoriesService } from './categories.service';
import { ProductsService } from './products.service';
import { PublicShopController } from './public-shop.controller';
import { SHOP_SETTING_DEFINITIONS } from './shop.settings';
import { ShopPreviewTokenService } from './shop-preview-token.service';
import { StockAlertsService } from './stock-alerts.service';
import { StockService } from './stock.service';

@Module({
  imports: [CmsModule], // for the media library's "used on" list
  controllers: [PublicShopController, AdminProductsController, AdminCategoriesController],
  providers: [CategoriesService, ProductsService, StockService, CatalogService, StockAlertsService, ShopPreviewTokenService, RevalidationService],
  exports: [StockService, CatalogService],
})
export class ShopModule implements OnModuleInit {
  constructor(private readonly settings: SettingsRegistry) {}

  onModuleInit(): void {
    this.settings.register(SHOP_SETTING_DEFINITIONS);
  }
}