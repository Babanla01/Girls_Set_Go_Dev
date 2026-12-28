-- WEB account, batch S3: packing and shipping.
--
--   shop_shipments   one parcel sent for an order: carrier and tracking number (never deleted)
--   + rules on an order's fulfilment status: which moves are allowed, and which delivery method each fits
--
-- A new table and new rules only: no existing data is converted (every existing order already satisfies the rules).
-- The CHECK rules and triggers are HAND-WRITTEN.

CREATE TABLE "shop_shipments" (
    "id"              UUID           NOT NULL DEFAULT gen_random_uuid(),
    "order_id"        UUID           NOT NULL,
    "carrier"         VARCHAR(40)    NOT NULL,
    "tracking_number" VARCHAR(40)    NOT NULL,
    "note"            VARCHAR(300)   NOT NULL DEFAULT '',
    "shipped_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "emailed_at"      TIMESTAMPTZ(3),
    "actor_id"        UUID,
    "created_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"      TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "shop_shipments_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "shop_shipments_order_id_shipped_at_idx" ON "shop_shipments"("order_id", "shipped_at" DESC);

ALTER TABLE "shop_shipments" ADD CONSTRAINT "shop_shipments_order_id_fkey"
    FOREIGN KEY ("order_id") REFERENCES "shop_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "shop_shipments" ADD CONSTRAINT "shop_shipments_actor_id_fkey"
    FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ===========================================================================
-- HAND-WRITTEN: rules the database itself enforces
-- ===========================================================================

-- A carrier is a name; a tracking number is letters, digits and dashes only (it ends up in a link in an email).
ALTER TABLE "shop_shipments" ADD CONSTRAINT "shop_shipments_basic_chk"
    CHECK (length(btrim("carrier")) >= 2
       AND "tracking_number" ~ '^[A-Za-z0-9-]{6,40}$');

-- Shipments are history: never deleted, and only a typing mistake (carrier, tracking number, note, "emailed")
-- can be corrected. Which order, when and by whom can never change.
CREATE FUNCTION "shop_shipments_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A shipment cannot be deleted.';
  END IF;
  IF NEW."order_id" IS DISTINCT FROM OLD."order_id" OR NEW."shipped_at" IS DISTINCT FROM OLD."shipped_at"
     OR NEW."actor_id" IS DISTINCT FROM OLD."actor_id" OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'A shipment''s order, time and sender cannot be changed.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "shop_shipments_guard_trg" BEFORE UPDATE OR DELETE ON "shop_shipments"
    FOR EACH ROW EXECUTE FUNCTION "shop_shipments_guard"();

-- Each fulfilment status only fits certain delivery methods: posted orders are SHIPPED, collected ones COLLECTED,
-- a sponsorship (nothing to deliver) is NOT_REQUIRED and nothing else.
ALTER TABLE "shop_orders" ADD CONSTRAINT "shop_orders_fulfilment_chk"
    CHECK (("fulfilment_status" = 'NOT_REQUIRED') = ("delivery_method" = 'NONE')
       AND ("fulfilment_status" <> 'SHIPPED'   OR "delivery_method" = 'SHIP')
       AND ("fulfilment_status" <> 'COLLECTED' OR "delivery_method" = 'COLLECT'));

-- The allowed moves:  PENDING -> SHIPPED | COLLECTED;  SHIPPED -> RETURNED;  COLLECTED -> RETURNED;
-- RETURNED -> SHIPPED (sent again).  NOT_REQUIRED never changes.  Nothing goes back to PENDING.
CREATE FUNCTION "shop_orders_fulfilment_guard"() RETURNS trigger AS $$
BEGIN
  IF NEW."fulfilment_status" IS DISTINCT FROM OLD."fulfilment_status" THEN
    IF NOT ((OLD."fulfilment_status" = 'PENDING'   AND NEW."fulfilment_status" IN ('SHIPPED', 'COLLECTED'))
         OR (OLD."fulfilment_status" IN ('SHIPPED', 'COLLECTED') AND NEW."fulfilment_status" = 'RETURNED')
         OR (OLD."fulfilment_status" = 'RETURNED'  AND NEW."fulfilment_status" = 'SHIPPED')) THEN
      RAISE EXCEPTION 'An order cannot move from % to %.', OLD."fulfilment_status", NEW."fulfilment_status";
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "shop_orders_fulfilment_guard_trg" BEFORE UPDATE ON "shop_orders"
    FOR EACH ROW EXECUTE FUNCTION "shop_orders_fulfilment_guard"();