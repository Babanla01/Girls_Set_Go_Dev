-- Batch 6C-1: instructors suggest changes to the course TEMPLATE.
--
-- One row per suggestion. It records what was suggested (her version and the template's version at
-- that moment), who sent it, and how an admin answered. Written by hand because it uses rules
-- Prisma cannot express: CHECK rules, a partial unique index and triggers.
--
--   * One PENDING suggestion per item per course copy (a partial unique index).
--   * What was suggested can never change; a suggestion is never deleted (a trigger).
--   * A reviewed or withdrawn suggestion can no longer change - except that an ACCEPTED one is
--     stamped, once, with the template version that finally included it (the credit).
--   * The review fields always match the status, and a decline always has a note.

CREATE TYPE "SuggestionStatus" AS ENUM ('NEW', 'ACCEPTED', 'DECLINED', 'WITHDRAWN');

CREATE TABLE "template_suggestions" (
  "id"                    UUID               NOT NULL DEFAULT gen_random_uuid(),
  "course_id"             UUID               NOT NULL,
  "cohort_id"             UUID               NOT NULL,
  -- The cohort's course copy it came from (a plain id: copies are kept for history).
  "content_id"            UUID               NOT NULL,
  "suggested_by_id"       UUID               NOT NULL,
  "entity"                VARCHAR(12)        NOT NULL,
  -- The TEMPLATE item it is about (the item her copy was made from).
  "item_id"               UUID               NOT NULL,
  "label"                 VARCHAR(200)       NOT NULL,
  "message"               VARCHAR(500),
  "base_template_version" INTEGER            NOT NULL,
  "base"                  JSONB              NOT NULL,
  "proposed"              JSONB              NOT NULL,
  "status"                "SuggestionStatus" NOT NULL DEFAULT 'NEW',
  "reviewed_by_id"        UUID,
  "reviewed_at"           TIMESTAMPTZ(3),
  "review_note"           VARCHAR(500),
  "applied_in_version"    INTEGER,
  "created_at"            TIMESTAMPTZ(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"            TIMESTAMPTZ(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "template_suggestions_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "template_suggestions"
  ADD CONSTRAINT "template_suggestions_course_id_fkey"
    FOREIGN KEY ("course_id") REFERENCES "courses"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "template_suggestions_cohort_id_fkey"
    FOREIGN KEY ("cohort_id") REFERENCES "cohorts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "template_suggestions_suggested_by_id_fkey"
    FOREIGN KEY ("suggested_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "template_suggestions_reviewed_by_id_fkey"
    FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "template_suggestions"
  ADD CONSTRAINT "template_suggestions_entity_check" CHECK ("entity" IN ('WEEK', 'LESSON', 'BLOCK', 'ASSIGNMENT')),
  ADD CONSTRAINT "template_suggestions_text_check" CHECK (
    btrim("label") <> '' AND ("message" IS NULL OR btrim("message") <> '') AND ("review_note" IS NULL OR btrim("review_note") <> '')
  ),
  ADD CONSTRAINT "template_suggestions_version_check" CHECK (
    "base_template_version" >= 1 AND ("applied_in_version" IS NULL OR "applied_in_version" >= 1)
  ),
  ADD CONSTRAINT "template_suggestions_json_check" CHECK (jsonb_typeof("base") = 'object' AND jsonb_typeof("proposed") = 'object'),
  -- Reviewed (accepted or declined) = a reviewer and a time; new or withdrawn = neither.
  ADD CONSTRAINT "template_suggestions_review_check" CHECK (
    ("status" IN ('ACCEPTED', 'DECLINED') AND "reviewed_by_id" IS NOT NULL AND "reviewed_at" IS NOT NULL)
    OR ("status" IN ('NEW', 'WITHDRAWN') AND "reviewed_by_id" IS NULL AND "reviewed_at" IS NULL)
  ),
  ADD CONSTRAINT "template_suggestions_decline_note_check" CHECK ("status" <> 'DECLINED' OR "review_note" IS NOT NULL),
  ADD CONSTRAINT "template_suggestions_applied_check" CHECK ("applied_in_version" IS NULL OR "status" = 'ACCEPTED');

-- One pending suggestion per item per course copy.
CREATE UNIQUE INDEX "template_suggestions_one_pending_key" ON "template_suggestions" ("content_id", "item_id") WHERE "status" = 'NEW';
-- Accepted suggestions still waiting to be credited in a published template version.
CREATE INDEX "template_suggestions_uncredited_idx" ON "template_suggestions" ("course_id") WHERE "status" = 'ACCEPTED' AND "applied_in_version" IS NULL;
CREATE INDEX "template_suggestions_status_created_at_idx" ON "template_suggestions" ("status", "created_at" DESC);
CREATE INDEX "template_suggestions_course_id_status_idx" ON "template_suggestions" ("course_id", "status");
CREATE INDEX "template_suggestions_suggested_by_id_created_at_idx" ON "template_suggestions" ("suggested_by_id", "created_at" DESC);

-- ------------------------------------------------------------------ HAND-WRITTEN: the guard
CREATE FUNCTION template_suggestions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Suggestions are never deleted.';
  END IF;

  -- What was suggested never changes.
  IF NEW."course_id" IS DISTINCT FROM OLD."course_id"
     OR NEW."cohort_id" IS DISTINCT FROM OLD."cohort_id"
     OR NEW."content_id" IS DISTINCT FROM OLD."content_id"
     OR NEW."suggested_by_id" IS DISTINCT FROM OLD."suggested_by_id"
     OR NEW."entity" IS DISTINCT FROM OLD."entity"
     OR NEW."item_id" IS DISTINCT FROM OLD."item_id"
     OR NEW."label" IS DISTINCT FROM OLD."label"
     OR NEW."message" IS DISTINCT FROM OLD."message"
     OR NEW."base_template_version" IS DISTINCT FROM OLD."base_template_version"
     OR NEW."base" IS DISTINCT FROM OLD."base"
     OR NEW."proposed" IS DISTINCT FROM OLD."proposed"
     OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'What was suggested can never be changed.';
  END IF;

  -- Once reviewed or withdrawn it is final, except for the one-time credit stamp.
  IF OLD."status" <> 'NEW' THEN
    IF NEW."status" <> OLD."status"
       OR NEW."reviewed_by_id" IS DISTINCT FROM OLD."reviewed_by_id"
       OR NEW."reviewed_at" IS DISTINCT FROM OLD."reviewed_at"
       OR NEW."review_note" IS DISTINCT FROM OLD."review_note" THEN
      RAISE EXCEPTION 'A reviewed or withdrawn suggestion can no longer change.';
    END IF;
    IF OLD."applied_in_version" IS NOT NULL AND NEW."applied_in_version" IS DISTINCT FROM OLD."applied_in_version" THEN
      RAISE EXCEPTION 'The version a suggestion went into can not be changed.';
    END IF;
  END IF;

  RETURN NEW;
END
$$;

CREATE TRIGGER template_suggestions_guard_update BEFORE UPDATE ON "template_suggestions"
  FOR EACH ROW EXECUTE FUNCTION template_suggestions_guard();
CREATE TRIGGER template_suggestions_guard_delete BEFORE DELETE ON "template_suggestions"
  FOR EACH ROW EXECUTE FUNCTION template_suggestions_guard();
