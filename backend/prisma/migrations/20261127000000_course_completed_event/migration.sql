-- Batch 5D: a student who finishes the whole course gets a line in her activity feed.
--
-- One new kind of activity event. (It is only ever USED after this migration has finished, so
-- adding the value inside the migration's own transaction is fine.)

ALTER TYPE "ActivityType" ADD VALUE 'COURSE_COMPLETED';
