/**
 * public-checkout.controller.ts
 * ---------------------------------------------------------------------------
 * The cart and checkout as visitors use them (no account). MONEY IS WHOLE CENTS. There are NO prices anywhere in a
 * request: the server prices everything.
 *
 *   POST /api/v1/public/shop/cart/quote                  price a cart (lines, shipping, total, anything that needs fixing)
 *   POST /api/v1/public/shop/cart/promo                  the same, with a promo code applied (limited to 20 a minute)
 *   POST /api/v1/public/shop/checkout                    "Pay": holds the stock and returns the payment page address
 *   GET  /api/v1/public/shop/checkout/:reference?t=...   follow a checkout: pending / paid (order number) / expired ...
 *   POST /api/v1/public/shop/checkout/:reference/cancel?t=...   she came back from the payment page: close it, release the stock
 *
 * "t" is the signed token returned when the checkout started (it is also in the return links given to the provider).
 */
import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsString, Length, Matches } from 'class-validator';

import { Public } from '../../../auth/decorators/public.decorator';
import { CartService } from './cart.service';
import { CART_RATE_LIMIT, PROMO_RATE_LIMIT, START_CHECKOUT_RATE_LIMIT, STATUS_RATE_LIMIT } from './checkout.constants';
import { CheckoutService } from './checkout.service';
import { PromoQuoteDto, QuoteDto } from './dto/cart.dto';
import { StartCheckoutDto } from './dto/start-checkout.dto';

class ReferenceParam {
  @IsString()
  @Matches(/^CHK-[A-Z0-9]{10}$/, { message: 'Checkout not found.' })
  reference!: string;
}

class TokenQuery {
  @IsString()
  @Length(20, 100)
  t!: string;
}

@Public()
@Controller('public/shop')
export class PublicCheckoutController {
  constructor(
    private readonly cart: CartService,
    private readonly checkout: CheckoutService,
  ) {}

  @Post('cart/quote')
  @HttpCode(200)
  @Throttle({ default: CART_RATE_LIMIT })
  quote(@Body() dto: QuoteDto) {
    return this.cart.quote({ items: dto.items, delivery: dto.delivery });
  }

  @Post('cart/promo')
  @HttpCode(200)
  @Throttle({ default: PROMO_RATE_LIMIT })
  promo(@Body() dto: PromoQuoteDto) {
    return this.cart.quote({ items: dto.items, delivery: dto.delivery }, dto.code);
  }

  @Post('checkout')
  @Throttle({ default: START_CHECKOUT_RATE_LIMIT })
  start(@Body() dto: StartCheckoutDto) {
    return this.checkout.start(dto);
  }

  @Get('checkout/:reference')
  @Throttle({ default: STATUS_RATE_LIMIT })
  status(@Param() params: ReferenceParam, @Query() query: TokenQuery) {
    return this.checkout.status(params.reference, query.t);
  }

  @Post('checkout/:reference/cancel')
  @HttpCode(200)
  @Throttle({ default: START_CHECKOUT_RATE_LIMIT })
  cancel(@Param() params: ReferenceParam, @Query() query: TokenQuery) {
    return this.checkout.cancel(params.reference, query.t);
  }
}