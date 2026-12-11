-- liquibase formatted sql

-- changeset iqb:bookletlog-connection-lost-index runInTransaction:false
-- preconditions onFail:MARK_RAN onError:HALT
-- precondition-sql-check expectedResult:0 SELECT count(*) FROM pg_catalog.pg_index WHERE indexrelid = to_regclass('public.idx_bookletlog_connection_lost') AND indisvalid AND indisready AND pg_get_indexdef(indexrelid) = 'CREATE INDEX idx_bookletlog_connection_lost ON public.bookletlog USING btree (bookletid) WHERE ((key = ''CONNECTION''::text) AND (parameter = ''LOST''::text))';
CREATE INDEX CONCURRENTLY idx_bookletlog_connection_lost
  ON public.bookletlog (bookletid)
  WHERE key = 'CONNECTION' AND parameter = 'LOST';
-- rollback DROP INDEX CONCURRENTLY IF EXISTS public.idx_bookletlog_connection_lost;

-- changeset iqb:bookletlog-zero-timestamp-index runInTransaction:false
-- preconditions onFail:MARK_RAN onError:HALT
-- precondition-sql-check expectedResult:0 SELECT count(*) FROM pg_catalog.pg_index WHERE indexrelid = to_regclass('public.idx_bookletlog_zero_timestamp') AND indisvalid AND indisready AND pg_get_indexdef(indexrelid) = 'CREATE INDEX idx_bookletlog_zero_timestamp ON public.bookletlog USING btree (bookletid) WHERE (COALESCE(ts, (0)::bigint) = 0)';
CREATE INDEX CONCURRENTLY idx_bookletlog_zero_timestamp
  ON public.bookletlog (bookletid)
  WHERE COALESCE(ts, 0) = 0;
-- rollback DROP INDEX CONCURRENTLY IF EXISTS public.idx_bookletlog_zero_timestamp;

-- changeset iqb:unitlog-zero-timestamp-index runInTransaction:false
-- preconditions onFail:MARK_RAN onError:HALT
-- precondition-sql-check expectedResult:0 SELECT count(*) FROM pg_catalog.pg_index WHERE indexrelid = to_regclass('public.idx_unitlog_zero_timestamp') AND indisvalid AND indisready AND pg_get_indexdef(indexrelid) = 'CREATE INDEX idx_unitlog_zero_timestamp ON public.unitlog USING btree (unitid) WHERE (COALESCE(ts, (0)::bigint) = 0)';
CREATE INDEX CONCURRENTLY idx_unitlog_zero_timestamp
  ON public.unitlog (unitid)
  WHERE COALESCE(ts, 0) = 0;
-- rollback DROP INDEX CONCURRENTLY IF EXISTS public.idx_unitlog_zero_timestamp;
