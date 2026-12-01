-- liquibase formatted sql

-- changeset coding-box:uncoded-import-defaults
-- A missing coding result has no code or score. Zero is a valid explicit result.
ALTER TABLE response ALTER COLUMN code_v1 DROP DEFAULT, ALTER COLUMN score_v1 DROP DEFAULT;
-- Historical zero values have no durable provenance. Preserve them and their review state.
-- rollback ALTER TABLE response ALTER COLUMN code_v1 SET DEFAULT 0, ALTER COLUMN score_v1 SET DEFAULT 0;

-- changeset coding-box:preserve-outstanding-result-changes splitStatements:false
-- A second import or a scheme upload can touch the same unit before recoding.
-- Preserve the outstanding source warning atomically, while updating its counts and revision.
CREATE FUNCTION preserve_changed_coding_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.state := OLD.state;
  NEW.reason := OLD.reason;
  RETURN NEW;
END;
$$;
CREATE TRIGGER preserve_changed_coding_state BEFORE UPDATE ON coding_unit_freshness
FOR EACH ROW WHEN (
  OLD.reason IN ('RESULT_UPDATED', 'RESULT_DELETED') AND OLD.state IN ('STALE', 'MANUAL_REVIEW_REQUIRED')
  AND NEW.reason IN ('RESULT_ADDED', 'RESULT_UPDATED', 'RESULT_DELETED', 'CODING_SCHEME_CHANGED')
  AND NEW.state IN ('PENDING', 'STALE', 'MANUAL_REVIEW_REQUIRED')
)
EXECUTE FUNCTION preserve_changed_coding_state();
-- rollback DROP TRIGGER preserve_changed_coding_state ON coding_unit_freshness; DROP FUNCTION preserve_changed_coding_state();
