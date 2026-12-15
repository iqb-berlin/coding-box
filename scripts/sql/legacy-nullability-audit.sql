-- Read-only inventory for #1163. One scan per table, including empty tables.
-- Counts SQL NULL only. JSON null, empty strings and empty arrays are distinct.
WITH counts AS (
  SELECT 'workspace' AS table_name, count(*) AS total_rows, jsonb_build_object(
    'settings', count(*) FILTER (WHERE "settings" IS NULL)
  ) AS missing
  FROM public."workspace"
  UNION ALL
  SELECT 'persons' AS table_name, count(*) AS total_rows, jsonb_build_object(
    'workspace_id', count(*) FILTER (WHERE "workspace_id" IS NULL),
    'uploaded_at', count(*) FILTER (WHERE "uploaded_at" IS NULL),
    'booklets', count(*) FILTER (WHERE "booklets" IS NULL),
    'consider', count(*) FILTER (WHERE "consider" IS NULL)
  ) AS missing
  FROM public."persons"
  UNION ALL
  SELECT 'coding_job_unit' AS table_name, count(*) AS total_rows, jsonb_build_object(
    'is_open', count(*) FILTER (WHERE "is_open" IS NULL)
  ) AS missing
  FROM public."coding_job_unit"
  UNION ALL
  SELECT 'user' AS table_name, count(*) AS total_rows, jsonb_build_object(
    'isAdmin', count(*) FILTER (WHERE "isAdmin" IS NULL)
  ) AS missing
  FROM public."user"
  UNION ALL
  SELECT 'file_upload' AS table_name, count(*) AS total_rows, jsonb_build_object(
    'filename', count(*) FILTER (WHERE "filename" IS NULL),
    'file_size', count(*) FILTER (WHERE "file_size" IS NULL),
    'file_type', count(*) FILTER (WHERE "file_type" IS NULL),
    'file_id', count(*) FILTER (WHERE "file_id" IS NULL),
    'created_at', count(*) FILTER (WHERE "created_at" IS NULL),
    'data', count(*) FILTER (WHERE "data" IS NULL)
  ) AS missing
  FROM public."file_upload"
  UNION ALL
  SELECT 'replay_statistics' AS table_name, count(*) AS total_rows, jsonb_build_object(
    'timestamp', count(*) FILTER (WHERE "timestamp" IS NULL)
  ) AS missing
  FROM public."replay_statistics"
  UNION ALL
  SELECT 'resource_package' AS table_name, count(*) AS total_rows, jsonb_build_object(
    'name', count(*) FILTER (WHERE "name" IS NULL),
    'elements', count(*) FILTER (WHERE "elements" IS NULL),
    'created_at', count(*) FILTER (WHERE "created_at" IS NULL)
  ) AS missing
  FROM public."resource_package"
  UNION ALL
  SELECT 'workspace_user' AS table_name, count(*) AS total_rows, jsonb_build_object(
    'access_level', count(*) FILTER (WHERE "access_level" IS NULL)
  ) AS missing
  FROM public."workspace_user"
)
SELECT table_name, entry.key AS column_name, total_rows, entry.value::bigint AS null_rows,
       (table_name, entry.key) NOT IN (
         ('workspace', 'settings'), ('persons', 'booklets'), ('workspace_user', 'access_level')
       ) AS required
FROM counts
CROSS JOIN LATERAL jsonb_each_text(missing) AS entry
ORDER BY table_name, column_name;
