/**
 * start-checkout.dto.ts - what the website sends when the customer clicks "Pay".
 *   POST /api/v1/public/shop/checkout
 *   {
 *     "items": [ { "productId": "<id>", "quantity": 1 } ],
 *     "delivery": "SHIP",
 *     "email": "ada@example.org", "firstName": "Ada", "lastName": "Okoye", "phone": "+1 312 555 0100",
 *     "address": { "line1": "1 Main St", "city": "Chicago", "state": "IL", "zip": "60601" },
 *     "adultConfirmed": true, "marketingOptIn": false, "promoCode": "SUMMER10", "companyWebsite": ""
 *   }
 * There are NO prices and NO totals in the request: the server works them out. The address is needed only for
 * SHIP, and must be in the United States. "adultConfirmed" must be true (the buyer is 18 or over).
 * "promoCode" is optional: only the code's text is sent, never a discount amount.
 * companyWebsite is a hidden trap field for robots: leave it empty.
 */
import { Type } from 'class-transformer';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  Equals,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

import { emailText, oneLine, PHONE_MESSAGE, PHONE_PATTERN, trimOrUndefined } from '../../../forms/dto/form-fields';
import { MAX_CART_LINES, US_STATES } from '../checkout.constants';
import { CartLineDto } from './cart.dto';

export class AddressDto {
  @Transform(oneLine)
  @IsString()
  @Length(2, 100)
  line1!: string;

  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(100)
  line2?: string;

  @Transform(oneLine)
  @IsString()
  @Length(2, 60)
  city!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  @IsIn(US_STATES as readonly string[], { message: 'Please choose a United States state.' })
  state!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @Matches(/^[0-9]{5}(-[0-9]{4})?$/, { message: 'Please enter a valid ZIP code (12345 or 12345-6789).' })
  zip!: string;

  /** Only the United States for now. */
  @IsOptional()
  @IsIn(['US'], { message: 'We can only deliver within the United States right now.' })
  country?: string;
}

export class StartCheckoutDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_CART_LINES)
  @ArrayUnique((line: CartLineDto) => line.productId, { message: 'Each product can appear only once in the cart.' })
  @ValidateNested({ each: true })
  @Type(() => CartLineDto)
  items!: CartLineDto[];

  @IsOptional()
  @IsIn(['SHIP', 'COLLECT'])
  delivery?: 'SHIP' | 'COLLECT';

  @Transform(emailText)
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @Transform(oneLine)
  @IsString()
  @Length(1, 60)
  firstName!: string;

  @Transform(oneLine)
  @IsString()
  @Length(1, 60)
  lastName!: string;

  @IsOptional()
  @Transform(trimOrUndefined)
  @Matches(PHONE_PATTERN, { message: PHONE_MESSAGE })
  phone?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => AddressDto)
  address?: AddressDto;

  /** The buyer confirms she is 18 or over. */
  @Equals(true, { message: 'Please confirm that you are 18 or over.' })
  adultConfirmed!: boolean;

  @IsOptional()
  @IsBoolean()
  marketingOptIn?: boolean;

  /** A promo code, if she has one. The server works out the discount; it is never sent by the browser. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  promoCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  companyWebsite?: string;
}