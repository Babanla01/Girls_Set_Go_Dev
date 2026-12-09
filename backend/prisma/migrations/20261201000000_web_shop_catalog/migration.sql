-- WEB account, batch S1: the shop catalog.
--
--   shop_categories        product groups (six are created below)
--   shop_products          what is for sale: price in WHOLE CENTS, stock, content, flags
--   shop_product_images    up to 6 pictures per product (from the media library)
--   shop_product_links     "goes well with" add-ons
--   shop_stock_movements   the stock ledger: append-only, and it updates the balance itself
--   shop_stock_alerts      "tell me when it is back in stock"
--
-- New tables only: no existing data is converted and no LMS table is changed.
-- The CHECK rules, the triggers and the starting categories are HAND-WRITTEN.

-- ---------------------------------------------------------------- enums
CREATE TYPE "ShopProductStatus"     AS ENUM ('DRAFT', 'ACTIVE', 'ARCHIVED');
CREATE TYPE "ShopProductKind"       AS ENUM ('PHYSICAL', 'SPONSOR');
CREATE TYPE "ShopAgeGuidance"       AS ENUM ('AGE_8_11', 'AGE_12_14', 'AGE_15_18', 'ADULTS');
CREATE TYPE "ShopSkillLevel"        AS ENUM ('BEGINNER', 'INTERMEDIATE', 'ADVANCED');
CREATE TYPE "ShopStockMovementType" AS ENUM ('INITIAL', 'RESTOCK', 'ADJUSTMENT', 'SALE', 'RETURN');

-- ------------------------------------------------------------------ tables
CREATE TABLE "shop_categories" (
    "id"            UUID           NOT NULL DEFAULT gen_random_uuid(),
    "name"          VARCHAR(60)    NOT NULL,
    "slug"          VARCHAR(60)    NOT NULL,
    "display_order" INTEGER        NOT NULL DEFAULT 0,
    "created_at"    TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"    TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "shop_categories_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "shop_products" (
    "id"                 UUID                NOT NULL DEFAULT gen_random_uuid(),
    "slug"               VARCHAR(100)        NOT NULL,
    "sku"                VARCHAR(40)         NOT NULL,
    "name"               VARCHAR(120)        NOT NULL,
    "short_description"  VARCHAR(200)        NOT NULL,
    "description"        VARCHAR(5000)       NOT NULL DEFAULT '',
    "kind"               "ShopProductKind"   NOT NULL DEFAULT 'PHYSICAL',
    "status"             "ShopProductStatus" NOT NULL DEFAULT 'DRAFT',
    "category_id"        UUID                NOT NULL,
    "linked_track_id"    UUID,
    "labels"             TEXT[]              NOT NULL DEFAULT ARRAY[]::TEXT[],
    "age_guidance"       "ShopAgeGuidance",
    "skill_level"        "ShopSkillLevel",
    "show_enrolled_note" BOOLEAN             NOT NULL DEFAULT false,
    "price_cents"        INTEGER             NOT NULL,
    "compare_at_cents"   INTEGER,
    "stripe_tax_code"    VARCHAR(40),
    "ships_by_post"      BOOLEAN             NOT NULL DEFAULT true,
    "collectable"        BOOLEAN             NOT NULL DEFAULT false,
    "weight_grams"       INTEGER,
    "track_stock"        BOOLEAN             NOT NULL DEFAULT true,
    "stock_on_hand"      INTEGER             NOT NULL DEFAULT 0,
    "stock_reserved"     INTEGER             NOT NULL DEFAULT 0,
    "stock_available"    INTEGER             NOT NULL DEFAULT 0,
    "low_stock_at"       INTEGER,
    "allow_notify_me"    BOOLEAN             NOT NULL DEFAULT true,
    "box_contents"       TEXT[]              NOT NULL DEFAULT ARRAY[]::TEXT[],
    "small_parts_warning" BOOLEAN            NOT NULL DEFAULT false,
    "safety_text"        VARCHAR(600)        NOT NULL DEFAULT '',
    "teaching_notes"     VARCHAR(1500)       NOT NULL DEFAULT '',
    "is_featured"        BOOLEAN             NOT NULL DEFAULT false,
    "display_order"      INTEGER             NOT NULL DEFAULT 0,
    "search_text"        TEXT                NOT NULL DEFAULT '',
    "revision"           INTEGER             NOT NULL DEFAULT 1,
    "published_at"       TIMESTAMPTZ(3),
    "created_at"         TIMESTAMPTZ(3)      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"         TIMESTAMPTZ(3)      NOT NULL,
    CONSTRAINT "shop_products_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "shop_product_images" (
    "product_id" UUID        NOT NULL,
    "position"   INTEGER     NOT NULL,
    "asset_id"   UUID        NOT NULL,
    "caption"    VARCHAR(40) NOT NULL DEFAULT '',
    CONSTRAINT "shop_product_images_pkey" PRIMARY KEY ("product_id", "position")
);

CREATE TABLE "shop_product_links" (
    "product_id" UUID    NOT NULL,
    "related_id" UUID    NOT NULL,
    "position"   INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "shop_product_links_pkey" PRIMARY KEY ("product_id", "related_id")
);

CREATE TABLE "shop_stock_movements" (
    "id"            UUID                    NOT NULL DEFAULT gen_random_uuid(),
    "product_id"    UUID                    NOT NULL,
    "type"          "ShopStockMovementType" NOT NULL,
    "delta"         INTEGER                 NOT NULL,
    "balance_after" INTEGER                 NOT NULL DEFAULT 0,
    "reason"        VARCHAR(200),
    "order_id"      UUID,
    "actor_id"      UUID,
    "created_at"    TIMESTAMPTZ(3)          NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "shop_stock_movements_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "shop_stock_alerts" (
    "id"          UUID           NOT NULL DEFAULT gen_random_uuid(),
    "product_id"  UUID           NOT NULL,
    "email"       VARCHAR(254)   NOT NULL,
    "created_at"  TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notified_at" TIMESTAMPTZ(3),
    CONSTRAINT "shop_stock_alerts_pkey" PRIMARY KEY ("id")
);

-- ------------------------------------------------------------------ indexes
CREATE UNIQUE INDEX "shop_categories_slug_key" ON "shop_categories"("slug");
CREATE UNIQUE INDEX "shop_products_slug_key" ON "shop_products"("slug");
CREATE UNIQUE INDEX "shop_products_sku_key" ON "shop_products"("sku");
CREATE INDEX "shop_products_status_category_id_idx" ON "shop_products"("status", "category_id");
CREATE INDEX "shop_products_status_is_featured_display_order_idx" ON "shop_products"("status", "is_featured", "display_order");
CREATE INDEX "shop_products_status_price_cents_idx" ON "shop_products"("status", "price_cents");
CREATE INDEX "shop_products_linked_track_id_idx" ON "shop_products"("linked_track_id");
CREATE INDEX "shop_product_images_asset_id_idx" ON "shop_product_images"("asset_id");
CREATE INDEX "shop_stock_movements_product_id_created_at_idx" ON "shop_stock_movements"("product_id", "created_at" DESC);
CREATE UNIQUE INDEX "shop_stock_alerts_product_id_email_key" ON "shop_stock_alerts"("product_id", "email");
CREATE INDEX "shop_stock_alerts_product_id_notified_at_idx" ON "shop_stock_alerts"("product_id", "notified_at");
CREATE INDEX "shop_stock_alerts_email_notified_at_idx" ON "shop_stock_alerts"("email", "notified_at");

-- ------------------------------------------------------------- foreign keys
ALTER TABLE "shop_products" ADD CONSTRAINT "shop_products_category_id_fkey"
    FOREIGN KEY ("category_id") REFERENCES "shop_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "shop_product_images" ADD CONSTRAINT "shop_product_images_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "shop_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "shop_product_images" ADD CONSTRAINT "shop_product_images_asset_id_fkey"
    FOREIGN KEY ("asset_id") REFERENCES "cms_media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "shop_product_links" ADD CONSTRAINT "shop_product_links_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "shop_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "shop_product_links" ADD CONSTRAINT "shop_product_links_related_id_fkey"
    FOREIGN KEY ("related_id") REFERENCES "shop_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "shop_stock_movements" ADD CONSTRAINT "shop_stock_movements_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "shop_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "shop_stock_movements" ADD CONSTRAINT "shop_stock_movements_actor_id_fkey"
    FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "shop_stock_alerts" ADD CONSTRAINT "shop_stock_alerts_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "shop_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ===========================================================================
-- HAND-WRITTEN: rules the database itself enforces
-- ===========================================================================

ALTER TABLE "shop_categories" ADD CONSTRAINT "shop_categories_basic_chk"
    CHECK (length(btrim("name")) > 0 AND "slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$');

-- Products ------------------------------------------------------------------
ALTER TABLE "shop_products" ADD CONSTRAINT "shop_products_identity_chk"
    CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
       AND "sku" ~ '^[A-Z0-9][A-Z0-9._-]{1,39}$'
       AND length(btrim("name")) > 0
       AND length(btrim("short_description")) > 0
       AND "revision" >= 1);

-- Money is whole cents: at least 50 cents (the smallest card payment), at most $20,000.
-- The "was" price, when shown, is higher than the price.
ALTER TABLE "shop_products" ADD CONSTRAINT "shop_products_money_chk"
    CHECK ("price_cents" BETWEEN 50 AND 2000000
       AND ("compare_at_cents" IS NULL OR "compare_at_cents" > "price_cents"));

ALTER TABLE "shop_products" ADD CONSTRAINT "shop_products_limits_chk"
    CHECK (cardinality("labels") <= 5
       AND cardinality("box_contents") <= 20
       AND ("weight_grams" IS NULL OR "weight_grams" BETWEEN 1 AND 50000)
       AND ("low_stock_at" IS NULL OR "low_stock_at" >= 0)
       AND "display_order" >= 0);

-- Stock can never be negative, and what is held for people who are paying can never exceed what exists.
-- "available" is always on hand minus held.
ALTER TABLE "shop_products" ADD CONSTRAINT "shop_products_stock_chk"
    CHECK ("stock_on_hand" >= 0
       AND "stock_reserved" >= 0
       AND "stock_reserved" <= "stock_on_hand"
       AND "stock_available" = "stock_on_hand" - "stock_reserved");

-- A sponsor-a-kit is paid for but never shipped or handed over, and has no stock. A product that does
-- not track stock holds none.
ALTER TABLE "shop_products" ADD CONSTRAINT "shop_products_kind_chk"
    CHECK (("kind" <> 'SPONSOR' OR ("track_stock" = false AND "ships_by_post" = false AND "collectable" = false))
       AND ("track_stock" OR ("stock_on_hand" = 0 AND "stock_reserved" = 0)));

-- An ACTIVE product has a publish time and a way to reach the customer (posted or collected), unless it is a sponsorship.
ALTER TABLE "shop_products" ADD CONSTRAINT "shop_products_active_chk"
    CHECK ("status" <> 'ACTIVE'
       OR ("published_at" IS NOT NULL AND ("kind" = 'SPONSOR' OR "ships_by_post" OR "collectable")));

-- "available" is computed by the database on every insert and update, so it can never be wrong.
CREATE FUNCTION "shop_products_set_available"() RETURNS trigger AS $$
BEGIN
  NEW."stock_available" := NEW."stock_on_hand" - NEW."stock_reserved";
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "shop_products_set_available_trg"
    BEFORE INSERT OR UPDATE ON "shop_products"
    FOR EACH ROW EXECUTE FUNCTION "shop_products_set_available"();

-- Images and links -------------------------------------------------------------
ALTER TABLE "shop_product_images" ADD CONSTRAINT "shop_product_images_position_chk"
    CHECK ("position" BETWEEN 0 AND 5);
ALTER TABLE "shop_product_links" ADD CONSTRAINT "shop_product_links_basic_chk"
    CHECK ("product_id" <> "related_id" AND "position" BETWEEN 0 AND 5);

-- The stock ledger ---------------------------------------------------------------
ALTER TABLE "shop_stock_movements" ADD CONSTRAINT "shop_stock_movements_basic_chk"
    CHECK ("delta" <> 0
       AND (("type" IN ('INITIAL', 'RESTOCK', 'RETURN') AND "delta" > 0)
         OR ("type" = 'SALE' AND "delta" < 0)
         OR "type" = 'ADJUSTMENT')
       AND ("type" <> 'ADJUSTMENT' OR ("reason" IS NOT NULL AND length(btrim("reason")) > 0)));

-- Inserting a movement UPDATES the product's balance, in the same instant. The update locks the product
-- row, so two people changing the same product's stock take turns; a change that would take the stock
-- below zero (or below what is held for people paying) is refused by the rule above.
CREATE FUNCTION "shop_stock_movements_apply"() RETURNS trigger AS $$
DECLARE
  balance INTEGER;
BEGIN
  UPDATE "shop_products"
     SET "stock_on_hand" = "stock_on_hand" + NEW."delta", "updated_at" = CURRENT_TIMESTAMP
   WHERE "id" = NEW."product_id" AND "track_stock"
  RETURNING "stock_on_hand" INTO balance;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'This product does not exist or does not track stock.';
  END IF;
  NEW."balance_after" := balance;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "shop_stock_movements_apply_trg"
    BEFORE INSERT ON "shop_stock_movements"
    FOR EACH ROW EXECUTE FUNCTION "shop_stock_movements_apply"();

-- The ledger is history: a row can never be edited or deleted.
CREATE FUNCTION "shop_stock_movements_forbid_change"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Stock movements cannot be changed or deleted.';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "shop_stock_movements_immutable"
    BEFORE UPDATE OR DELETE ON "shop_stock_movements"
    FOR EACH ROW EXECUTE FUNCTION "shop_stock_movements_forbid_change"();

-- Back-in-stock requests ------------------------------------------------------------
ALTER TABLE "shop_stock_alerts" ADD CONSTRAINT "shop_stock_alerts_basic_chk"
    CHECK ("email" = lower("email") AND length("email") > 3);

-- The starting categories (admins can rename, reorder and add more) -------------------
INSERT INTO "shop_categories" ("name", "slug", "display_order", "updated_at") VALUES
    ('Course kits',       'course-kits',       0, CURRENT_TIMESTAMP),
    ('Robotics kits',     'robotics-kits',     1, CURRENT_TIMESTAMP),
    ('Components',        'components',        2, CURRENT_TIMESTAMP),
    ('Design and making', 'design-and-making', 3, CURRENT_TIMESTAMP),
    ('Tools',             'tools',             4, CURRENT_TIMESTAMP),
    ('Books and gifts',   'books-and-gifts',   5, CURRENT_TIMESTAMP);