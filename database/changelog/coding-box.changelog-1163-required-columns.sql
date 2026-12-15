-- liquibase formatted sql

-- changeset iqb:1163-required-columns splitStatements:false
-- comment: Validate existing values under the same locks that enforce future writes. Never infer missing values.
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';

  ALTER TABLE public.persons
    ALTER COLUMN workspace_id SET NOT NULL,
    ALTER COLUMN uploaded_at SET NOT NULL,
    ALTER COLUMN consider SET NOT NULL;

  -- Older installations still have orphan cleanup ahead of them.
  IF EXISTS (SELECT 1 FROM public.persons p
             WHERE NOT EXISTS (SELECT 1 FROM public.workspace w WHERE w.id = p.workspace_id)) THEN
    RAISE EXCEPTION 'persons.workspace_id references a missing workspace. Verify ownership before retrying.'
      USING ERRCODE = '23503';
  END IF;

  ALTER TABLE public."user" ALTER COLUMN "isAdmin" SET NOT NULL;
  ALTER TABLE public.coding_job_unit ALTER COLUMN is_open SET NOT NULL;
  ALTER TABLE public.replay_statistics ALTER COLUMN "timestamp" SET NOT NULL;
  ALTER TABLE public.file_upload
    ALTER COLUMN filename SET NOT NULL,
    ALTER COLUMN file_size SET NOT NULL,
    ALTER COLUMN file_type SET NOT NULL,
    ALTER COLUMN file_id SET NOT NULL,
    ALTER COLUMN created_at SET NOT NULL,
    ALTER COLUMN data SET NOT NULL;
  ALTER TABLE public.resource_package
    ALTER COLUMN name SET NOT NULL,
    ALTER COLUMN elements SET NOT NULL,
    ALTER COLUMN created_at SET NOT NULL;
EXCEPTION WHEN not_null_violation THEN
  RAISE EXCEPTION '% Perform the checks in docs/database-nullability.md before retrying.', SQLERRM
    USING ERRCODE = '23502';
END $$;

-- rollback ALTER TABLE public.resource_package ALTER COLUMN name DROP NOT NULL, ALTER COLUMN elements DROP NOT NULL, ALTER COLUMN created_at DROP NOT NULL;
-- rollback ALTER TABLE public.file_upload ALTER COLUMN filename DROP NOT NULL, ALTER COLUMN file_size DROP NOT NULL, ALTER COLUMN file_type DROP NOT NULL, ALTER COLUMN file_id DROP NOT NULL, ALTER COLUMN created_at DROP NOT NULL, ALTER COLUMN data DROP NOT NULL;
-- rollback ALTER TABLE public.replay_statistics ALTER COLUMN "timestamp" DROP NOT NULL;
-- rollback ALTER TABLE public.coding_job_unit ALTER COLUMN is_open DROP NOT NULL;
-- rollback ALTER TABLE public."user" ALTER COLUMN "isAdmin" DROP NOT NULL;
-- rollback ALTER TABLE public.persons ALTER COLUMN workspace_id DROP NOT NULL, ALTER COLUMN uploaded_at DROP NOT NULL, ALTER COLUMN consider DROP NOT NULL;
