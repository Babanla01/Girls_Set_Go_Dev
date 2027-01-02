/**
 * shop.module.ts
 * ---------------------------------------------------------------------------
 * The shop: catalog (products, categories, the stock ledger, "back in stock" alerts, settings), cart and checkout,
 * promo codes, payments (behind a provider-neutral plug: mock now, Stripe, later Paystack), orders, refunds,
 * shipping and the webhook.
 *
 * The payment provider is chosen from the environment (PAYMENT_PROVIDER) by payment-provider.factory.ts, which fails
 * CLOSED: the pretend provider can never run in production, and a live Stripe key needs PAYMENTS_GO_LIVE=true.
 */
import { Module, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../../config/env.validation';
import { SettingsRegistry } from '../../platform/settings/settings.registry';
import { CmsModule } from '../cms/cms.module';
import { RevalidationService } from '../cms/pages/revalidation.service';
import { AdminCategoriesController } from './admin-categories.controller';
import { AdminProductsController } from './admin-products.controller';
import { CatalogService } from './catalog.service';
import { CategoriesService } from './categories.service';
import { CartService } from './checkout/cart.service';
import { CheckoutService } from './checkout/checkout.service';
import { CheckoutTokenService } from './checkout/checkout-token.service';
import { PublicCheckoutController } from './checkout/public-checkout.controller';
import { AdminPromoController } from './promo/admin-promo.controller';
import { PromoService } from './promo/promo.service';
import { AdminFulfilmentController } from './orders/admin-fulfilment.controller';
import { AdminOrdersController } from './orders/admin-orders.controller';
import { FulfilmentService } from './orders/fulfilment.service';
import { OrdersService } from './orders/orders.service';
import { PaymentsWebhookController } from './orders/payments-webhook.controller';
import { RefundsService } from './orders/refunds.service';
import { StatsService } from './orders/stats.service';
import { WebhookService } from './orders/webhook.service';
import { DevMockPaymentsController } from './payments/dev-mock-payments.controller';
import { PaymentProvider } from './payments/payment-provider';
import { createPaymentProvider } from './payments/payment-provider.factory';
import { ProductsService } from './products.service';
import { PublicShopController } from './public-shop.controller';
import { SHOP_SETTING_DEFINITIONS } from './shop.settings';
import { ShopPreviewTokenService } from './shop-preview-token.service';
import { StockAlertsService } from './stock-alerts.service';
import { StockService } from './stock.service';

@Module({
  imports: [CmsModule], // for the media library's "used on" list
  controllers: [
    PublicShopController,
    PublicCheckoutController,
    PaymentsWebhookController,
    AdminProductsController,
    AdminCategoriesController,
    AdminOrdersController,
    AdminFulfilmentController,
    AdminPromoController,
    DevMockPaymentsController,
  ],
  providers: [
    CategoriesService,
    ProductsService,
    StockService,
    CatalogService,
    StockAlertsService,
    ShopPreviewTokenService,
    RevalidationService,
    CartService,
    CheckoutTokenService,
    CheckoutService,
    OrdersService,
    RefundsService,
    FulfilmentService,
    StatsService,
    PromoService,
    WebhookService,
    { provide: PaymentProvider, useFactory: (config: ConfigService<Env, true>) => createPaymentProvider(config), inject: [ConfigService] },
  ],
  exports: [StockService, CatalogService, CheckoutService, OrdersService],
})
export class ShopModule implements OnModuleInit {
  constructor(private readonly settings: SettingsRegistry) {}

  onModuleInit(): void {
    this.settings.register(SHOP_SETTING_DEFINITIONS);
  }
}