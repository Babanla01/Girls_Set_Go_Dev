-- WEB account, batch S4: promo codes (percentage off, fixed amount off, free shipping). No gift codes: no stored money.
--
--   shop_promo_codes             a code an admin created, with its limits
--   shop_promo_code_products     the products a restricted code applies to
--   shop_promo_code_categories   the categories a restricted code applies to
--   shop_promo_redemptions       one use of a code, tied to one checkout (the database enforces the code's limits)
--   + three columns on shop_checkouts and shop_orders: which code, and the shipping it waived
--
-- New tables and nullable / defaulted columns only: no existing data is converted. MONEY IS WHOLE CENTS.
-- The CHECK rules and triggers are HAND-WRITTEN.

CREATE TYPE "ShopPromoKind"             AS ENUM ('PERCENT', 'FIXED', 'FREE_SHIPPING');
CREATE TYPE "ShopPromoRedemptionStatus" AS ENUM ('HELD', 'USED', 'RELEASED');

CREATE TABLE "shop_promo_codes" (
    "id"                 UUID            NOT NULL DEFAULT gen_random_uuid(),
    "code"               VARCHAR(30)     NOT NULL,
    "description"        VARCHAR(200)    NOT NULL DEFAULT '',
    "kind"               "ShopPromoKind" NOT NULL,
    "percent_off"        INTEGER,
    "amount_off_cents"   INTEGER,
    "min_subtotal_cents" INTEGER,
    "starts_at"          TIMESTAMPTZ(3),
    "ends_at"            TIMESTAMPTZ(3),
    "max_uses"           INTEGER,
    "once_per_email"     BOOLEAN         NOT NULL DEFAULT false,
    "active"             BOOLEAN         NOT NULL DEFAULT true,
    "restricted"         BOOLEAN         NOT NULL DEFAULT false,
    "revision"           INTEGER         NOT NULL DEFAULT 1,
    "created_by_id"      UUID,
    "created_at"         TIMESTAMPTZ(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"         TIMESTAMPTZ(3)  NOT NULL,
    CONSTRAINT "shop_promo_codes_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "shop_promo_code_products" (
    "promo_id"   UUID NOT NULL,
    "product_id" UUID NOT NULL,
    CONSTRAINT "shop_promo_code_products_pkey" PRIMARY KEY ("promo_id", "product_id")
);

CREATE TABLE "shop_promo_code_categories" (
    "promo_id"    UUID NOT NULL,
    "category_id" UUID NOT NULL,
    CONSTRAINT "shop_promo_code_categories_pkey" PRIMARY KEY ("promo_id", "category_id")
);

CREATE TABLE "shop_promo_redemptions" (
    "id"          UUID                        NOT NULL DEFAULT gen_random_uuid(),
    "promo_id"    UUID                        NOT NULL,
    "checkout_id" UUID                        NOT NULL,
    "order_id"    UUID,
    "email"       VARCHAR(254)                NOT NULL,
    "status"      "ShopPromoRedemptionStatus" NOT NULL DEFAULT 'HELD',
    "saved_cents" INTEGER                     NOT NULL,
    "created_at"  TIMESTAMPTZ(3)              NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"  TIMESTAMPTZ(3)              NOT NULL,
    CONSTRAINT "shop_promo_redemptions_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "shop_checkouts" ADD COLUMN "promo_code_id" UUID, ADD COLUMN "promo_code" VARCHAR(30), ADD COLUMN "shipping_waived_cents" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "shop_orders"    ADD COLUMN "promo_code_id" UUID, ADD COLUMN "promo_code" VARCHAR(30), ADD COLUMN "shipping_waived_cents" INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX "shop_promo_codes_code_key" ON "shop_promo_codes"("code");
CREATE INDEX "shop_promo_codes_active_ends_at_idx" ON "shop_promo_codes"("active", "ends_at");
CREATE INDEX "shop_promo_code_products_product_id_idx" ON "shop_promo_code_products"("product_id");
CREATE INDEX "shop_promo_code_categories_category_id_idx" ON "shop_promo_code_categories"("category_id");
CREATE UNIQUE INDEX "shop_promo_redemptions_checkout_id_key" ON "shop_promo_redemptions"("checkout_id");
CREATE UNIQUE INDEX "shop_promo_redemptions_order_id_key" ON "shop_promo_redemptions"("order_id");
CREATE INDEX "shop_promo_redemptions_promo_id_status_idx" ON "shop_promo_redemptions"("promo_id", "status");
CREATE INDEX "shop_promo_redemptions_promo_id_email_idx" ON "shop_promo_redemptions"("promo_id", "email");

ALTER TABLE "shop_promo_codes" ADD CONSTRAINT "shop_promo_codes_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "shop_promo_code_products" ADD CONSTRAINT "shop_promo_code_products_promo_id_fkey"
    FOREIGN KEY ("promo_id") REFERENCES "shop_promo_codes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "shop_promo_code_products" ADD CONSTRAINT "shop_promo_code_products_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "shop_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "shop_promo_code_categories" ADD CONSTRAINT "shop_promo_code_categories_promo_id_fkey"
    FOREIGN KEY ("promo_id") REFERENCES "shop_promo_codes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "shop_promo_code_categories" ADD CONSTRAINT "shop_promo_code_categories_category_id_fkey"
    FOREIGN KEY ("category_id") REFERENCES "shop_categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "shop_promo_redemptions" ADD CONSTRAINT "shop_promo_redemptions_promo_id_fkey"
    FOREIGN KEY ("promo_id") REFERENCES "shop_promo_codes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "shop_promo_redemptions" ADD CONSTRAINT "shop_promo_redemptions_checkout_id_fkey"
    FOREIGN KEY ("checkout_id") REFERENCES "shop_checkouts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "shop_checkouts" ADD CONSTRAINT "shop_checkouts_promo_code_id_fkey"
    FOREIGN KEY ("promo_code_id") REFERENCES "shop_promo_codes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "shop_orders" ADD CONSTRAINT "shop_orders_promo_code_id_fkey"
    FOREIGN KEY ("promo_code_id") REFERENCES "shop_promo_codes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ===========================================================================
-- HAND-WRITTEN: rules the database itself enforces
-- ===========================================================================

-- A code is letters, digits, dash and underscore, upper case. What it does must be complete and sensible:
-- a percentage (1 to 100), OR a fixed amount (at least $0.50), OR free shipping (no amounts at all).
ALTER TABLE "shop_promo_codes" ADD CONSTRAINT "shop_promo_codes_rules_chk"
    CHECK ("code" ~ '^[A-Z0-9][A-Z0-9_-]{2,29}$'
       AND (("kind" = 'PERCENT'       AND "percent_off" IS NOT NULL AND "percent_off" BETWEEN 1 AND 100 AND "amount_off_cents" IS NULL)
         OR ("kind" = 'FIXED'         AND "amount_off_cents" IS NOT NULL AND "amount_off_cents" BETWEEN 50 AND 2000000 AND "percent_off" IS NULL)
         OR ("kind" = 'FREE_SHIPPING' AND "percent_off" IS NULL AND "amount_off_cents" IS NULL))
       AND ("min_subtotal_cents" IS NULL OR "min_subtotal_cents" >= 50)
       AND ("max_uses" IS NULL OR "max_uses" >= 1)
       AND ("starts_at" IS NULL OR "ends_at" IS NULL OR "ends_at" > "starts_at")
       AND "revision" >= 1);

ALTER TABLE "shop_promo_redemptions" ADD CONSTRAINT "shop_promo_redemptions_basic_chk"
    CHECK ("email" = lower("email") AND "saved_cents" >= 0 AND ("order_id" IS NULL OR "status" = 'USED'));

-- The code and (once anyone has used it) what it does can never change, so every past order stays explainable.
CREATE FUNCTION "shop_promo_codes_guard"() RETURNS trigger AS $$
BEGIN
  IF NEW."code" IS DISTINCT FROM OLD."code" THEN
    RAISE EXCEPTION 'The text of a promo code cannot be changed.';
  END IF;
  IF (NEW."kind" IS DISTINCT FROM OLD."kind" OR NEW."percent_off" IS DISTINCT FROM OLD."percent_off" OR NEW."amount_off_cents" IS DISTINCT FROM OLD."amount_off_cents")
     AND EXISTS (SELECT 1 FROM "shop_promo_redemptions" WHERE "promo_id" = OLD."id") THEN
    RAISE EXCEPTION 'What a promo code does cannot be changed once it has been used.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "shop_promo_codes_guard_trg" BEFORE UPDATE ON "shop_promo_codes"
    FOR EACH ROW EXECUTE FUNCTION "shop_promo_codes_guard"();

-- Taking a use. This locks the code (so two people take turns) and refuses a use that breaks any limit:
-- paused, not started yet, ended, fully used, or already used by this email address.
-- The lock is FOR NO KEY UPDATE on purpose: it makes people take turns with each other, but - unlike FOR UPDATE -
-- it does not clash with the shared "this row is referenced" lock that saving a checkout takes on the code,
-- which would otherwise let two checkouts wait on each other forever (a deadlock).
CREATE FUNCTION "shop_promo_redemptions_take"() RETURNS trigger AS $$
DECLARE
  promo RECORD;
  used INTEGER;
BEGIN
  IF NEW."status" <> 'HELD' OR NEW."order_id" IS NOT NULL THEN
    RAISE EXCEPTION 'A promo code use always starts as held.';
  END IF;
  SELECT * INTO promo FROM "shop_promo_codes" WHERE "id" = NEW."promo_id" FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This code does not exist.'; END IF;
  IF NOT promo."active" THEN RAISE EXCEPTION 'This code is not active.'; END IF;
  IF (promo."starts_at" IS NOT NULL AND promo."starts_at" > now()) OR (promo."ends_at" IS NOT NULL AND promo."ends_at" <= now()) THEN
    RAISE EXCEPTION 'This code is not valid right now.';
  END IF;
  IF promo."max_uses" IS NOT NULL THEN
    SELECT COUNT(*) INTO used FROM "shop_promo_redemptions" WHERE "promo_id" = NEW."promo_id" AND "status" IN ('HELD', 'USED');
    IF used >= promo."max_uses" THEN RAISE EXCEPTION 'This code has been fully used.'; END IF;
  END IF;
  IF promo."once_per_email" AND EXISTS (SELECT 1 FROM "shop_promo_redemptions" WHERE "promo_id" = NEW."promo_id" AND "email" = NEW."email" AND "status" IN ('HELD', 'USED')) THEN
    RAISE EXCEPTION 'This code has already been used with this email address.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "shop_promo_redemptions_take_trg" BEFORE INSERT ON "shop_promo_redemptions"
    FOR EACH ROW EXECUTE FUNCTION "shop_promo_redemptions_take"();

-- A use moves forward only: HELD -> USED | RELEASED, and RELEASED -> USED (a payment that arrived after the hold
-- ran out is honoured: the customer did pay the discounted price). Who, which checkout and how much never change.
CREATE FUNCTION "shop_promo_redemptions_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A promo code use cannot be deleted.';
  END IF;
  IF NEW."promo_id" IS DISTINCT FROM OLD."promo_id" OR NEW."checkout_id" IS DISTINCT FROM OLD."checkout_id"
     OR NEW."email" IS DISTINCT FROM OLD."email" OR NEW."saved_cents" IS DISTINCT FROM OLD."saved_cents" THEN
    RAISE EXCEPTION 'A promo code use cannot be altered.';
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status"
     AND NOT ((OLD."status" = 'HELD' AND NEW."status" IN ('USED', 'RELEASED')) OR (OLD."status" = 'RELEASED' AND NEW."status" = 'USED')) THEN
    RAISE EXCEPTION 'A promo code use cannot move from % to %.', OLD."status", NEW."status";
  END IF;
  IF OLD."order_id" IS NOT NULL AND NEW."order_id" IS DISTINCT FROM OLD."order_id" THEN
    RAISE EXCEPTION 'The order of a promo code use cannot change.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "shop_promo_redemptions_guard_trg" BEFORE UPDATE OR DELETE ON "shop_promo_redemptions"
    FOR EACH ROW EXECUTE FUNCTION "shop_promo_redemptions_guard"();

-- The checkout and order record which code was used and what shipping it waived; both stay together, and nothing
-- is waived without a code.
ALTER TABLE "shop_checkouts" ADD CONSTRAINT "shop_checkouts_promo_chk"
    CHECK (("promo_code_id" IS NULL) = ("promo_code" IS NULL)
       AND "shipping_waived_cents" >= 0 AND ("shipping_waived_cents" = 0 OR "promo_code_id" IS NOT NULL));
ALTER TABLE "shop_orders" ADD CONSTRAINT "shop_orders_promo_chk"
    CHECK (("promo_code_id" IS NULL) = ("promo_code" IS NULL)
       AND "shipping_waived_cents" >= 0 AND ("shipping_waived_cents" = 0 OR "promo_code_id" IS NOT NULL));

-- The guards on checkouts and orders list the columns that can never change: they now include the promo columns.
CREATE OR REPLACE FUNCTION "shop_checkouts_guard"() RETURNS trigger AS $$
BEGIN
  IF NEW."status" IS DISTINCT FROM OLD."status"
     AND NOT (OLD."status" = 'OPEN' OR (OLD."status" IN ('EXPIRED', 'CANCELLED', 'FAILED') AND NEW."status" = 'PAID')) THEN
    RAISE EXCEPTION 'This checkout has already ended.';
  END IF;
  IF NEW."reference" IS DISTINCT FROM OLD."reference" OR NEW."provider" IS DISTINCT FROM OLD."provider"
     OR NEW."cart_hash" IS DISTINCT FROM OLD."cart_hash" OR NEW."customer_email" IS DISTINCT FROM OLD."customer_email"
     OR NEW."customer_first_name" IS DISTINCT FROM OLD."customer_first_name" OR NEW."customer_last_name" IS DISTINCT FROM OLD."customer_last_name"
     OR NEW."customer_phone" IS DISTINCT FROM OLD."customer_phone" OR NEW."adult_confirmed_at" IS DISTINCT FROM OLD."adult_confirmed_at"
     OR NEW."marketing_opt_in" IS DISTINCT FROM OLD."marketing_opt_in" OR NEW."delivery_method" IS DISTINCT FROM OLD."delivery_method"
     OR NEW."ship_line1" IS DISTINCT FROM OLD."ship_line1" OR NEW."ship_line2" IS DISTINCT FROM OLD."ship_line2"
     OR NEW."ship_city" IS DISTINCT FROM OLD."ship_city" OR NEW."ship_state" IS DISTINCT FROM OLD."ship_state"
     OR NEW."ship_zip" IS DISTINCT FROM OLD."ship_zip" OR NEW."ship_country" IS DISTINCT FROM OLD."ship_country"
     OR NEW."subtotal_cents" IS DISTINCT FROM OLD."subtotal_cents" OR NEW."shipping_cents" IS DISTINCT FROM OLD."shipping_cents"
     OR NEW."tax_cents" IS DISTINCT FROM OLD."tax_cents" OR NEW."discount_cents" IS DISTINCT FROM OLD."discount_cents"
     OR NEW."total_cents" IS DISTINCT FROM OLD."total_cents" OR NEW."currency" IS DISTINCT FROM OLD."currency"
     OR NEW."promo_code_id" IS DISTINCT FROM OLD."promo_code_id" OR NEW."promo_code" IS DISTINCT FROM OLD."promo_code"
     OR NEW."shipping_waived_cents" IS DISTINCT FROM OLD."shipping_waived_cents"
     OR NEW."expires_at" IS DISTINCT FROM OLD."expires_at" THEN
    RAISE EXCEPTION 'A checkout''s details and prices cannot be changed.';
  END IF;
  IF OLD."provider_session_id" IS NOT NULL AND NEW."provider_session_id" IS DISTINCT FROM OLD."provider_session_id" THEN
    RAISE EXCEPTION 'The payment page of a checkout cannot be changed.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "shop_orders_guard"() RETURNS trigger AS $$
BEGIN
  IF NEW."order_number" IS DISTINCT FROM OLD."order_number" OR NEW."checkout_id" IS DISTINCT FROM OLD."checkout_id"
     OR NEW."placed_at" IS DISTINCT FROM OLD."placed_at" OR NEW."customer_email" IS DISTINCT FROM OLD."customer_email"
     OR NEW."customer_first_name" IS DISTINCT FROM OLD."customer_first_name" OR NEW."customer_last_name" IS DISTINCT FROM OLD."customer_last_name"
     OR NEW."customer_phone" IS DISTINCT FROM OLD."customer_phone" OR NEW."adult_confirmed_at" IS DISTINCT FROM OLD."adult_confirmed_at"
     OR NEW."marketing_opt_in" IS DISTINCT FROM OLD."marketing_opt_in" OR NEW."delivery_method" IS DISTINCT FROM OLD."delivery_method"
     OR NEW."ship_line1" IS DISTINCT FROM OLD."ship_line1" OR NEW."ship_line2" IS DISTINCT FROM OLD."ship_line2"
     OR NEW."ship_city" IS DISTINCT FROM OLD."ship_city" OR NEW."ship_state" IS DISTINCT FROM OLD."ship_state"
     OR NEW."ship_zip" IS DISTINCT FROM OLD."ship_zip" OR NEW."ship_country" IS DISTINCT FROM OLD."ship_country"
     OR NEW."subtotal_cents" IS DISTINCT FROM OLD."subtotal_cents" OR NEW."shipping_cents" IS DISTINCT FROM OLD."shipping_cents"
     OR NEW."tax_cents" IS DISTINCT FROM OLD."tax_cents" OR NEW."discount_cents" IS DISTINCT FROM OLD."discount_cents"
     OR NEW."total_cents" IS DISTINCT FROM OLD."total_cents" OR NEW."currency" IS DISTINCT FROM OLD."currency"
     OR NEW."promo_code_id" IS DISTINCT FROM OLD."promo_code_id" OR NEW."promo_code" IS DISTINCT FROM OLD."promo_code"
     OR NEW."shipping_waived_cents" IS DISTINCT FROM OLD."shipping_waived_cents"
     OR NEW."payment_provider" IS DISTINCT FROM OLD."payment_provider" OR NEW."provider_session_id" IS DISTINCT FROM OLD."provider_session_id" THEN
    RAISE EXCEPTION 'An order''s customer, address, prices and payment cannot be changed.';
  END IF;
  IF OLD."provider_payment_id" IS NOT NULL AND NEW."provider_payment_id" IS DISTINCT FROM OLD."provider_payment_id" THEN
    RAISE EXCEPTION 'An order''s payment reference cannot be changed.';
  END IF;
  -- The refunded amount can only ever equal the sum of the order's SUCCEEDED refunds: it cannot be set by hand.
  IF NEW."refunded_cents" IS DISTINCT FROM OLD."refunded_cents" OR NEW."payment_status" IS DISTINCT FROM OLD."payment_status" THEN
    IF NEW."refunded_cents" <> (SELECT COALESCE(SUM("amount_cents"), 0) FROM "shop_refunds" WHERE "order_id" = NEW."id" AND "status" = 'SUCCEEDED') THEN
      RAISE EXCEPTION 'An order''s refunded amount follows its refunds and cannot be set directly.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;