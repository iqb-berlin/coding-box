-- liquibase formatted sql

-- changeset coding-box:uncoded-import-defaults
-- A missing coding result has no code or score. Zero is a valid explicit result.
ALTER TABLE response ALTER COLUMN code_v1 DROP DEFAULT, ALTER COLUMN score_v1 DROP DEFAULT;

-- A response written by an audited raw import in the same transaction as its
-- batch event cannot have received a later coding update. Leave ambiguous
-- historical zeros alone, including rows from a single-transaction restore.
WITH import_transactions AS (
  SELECT xmin, min(workspace_id) AS workspace_id
  FROM journal_entries
  WHERE xmin <> '2'::xid
  GROUP BY xmin
  HAVING count(*) = 1
    AND bool_and(event_type = 'TEST_RESULTS_IMPORTED' AND details->>'phase' = 'responses')
)
UPDATE response r SET code_v1 = NULL, score_v1 = NULL
FROM unit u JOIN booklet b ON b.id = u.bookletid
JOIN persons p ON p.id = b.personid
JOIN import_transactions i ON i.workspace_id = p.workspace_id
JOIN workspace w ON w.id = p.workspace_id AND w.xmin <> i.xmin
WHERE r.unitid = u.id AND r.xmin = i.xmin
  AND r.is_autocoder_generated IS NOT TRUE AND r.status_v1 IS NULL
  AND r.code_v1 = 0 AND r.score_v1 = 0;

-- Reconcile derived markers left by the former defaults and empty imports.
UPDATE coding_unit_freshness f SET state = 'PENDING', updated_at = now()
WHERE f.version = 'v1' AND f.state = 'STALE' AND f.reason = 'CODING_SCHEME_CHANGED'
  AND NOT EXISTS (SELECT FROM response r WHERE r.unitid = f.unit_id
    AND (r.status_v1 IS NOT NULL OR r.code_v1 IS NOT NULL OR r.score_v1 IS NOT NULL));

UPDATE coding_unit_freshness f SET state = 'CURRENT', coded_revision = source_revision, updated_at = now()
WHERE f.version IN ('v1','v3') AND f.state = 'PENDING' AND f.affected_response_count = 0
  AND f.reason IN ('RESULT_ADDED', 'CODING_SCHEME_CHANGED')
  AND NOT EXISTS (SELECT FROM response r WHERE r.unitid = f.unit_id AND r.is_autocoder_generated IS NOT TRUE);

DELETE FROM coding_unit_freshness f
WHERE f.version = 'v2' AND f.state = 'MANUAL_REVIEW_REQUIRED' AND f.reason = 'CODING_SCHEME_CHANGED'
  AND NOT EXISTS (SELECT FROM response r WHERE r.unitid = f.unit_id
    AND (r.status_v2 IS NOT NULL OR r.code_v2 IS NOT NULL OR r.score_v2 IS NOT NULL))
  AND NOT EXISTS (SELECT FROM coding_job_unit c JOIN response r ON r.id = c.response_id WHERE r.unitid = f.unit_id);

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
