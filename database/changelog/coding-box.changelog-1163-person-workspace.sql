-- liquibase formatted sql

-- changeset iqb:1163-person-workspace
-- comment: Stop on unassigned persons before workspace orphan cleanup. Never infer ownership.
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.persons ALTER COLUMN workspace_id SET NOT NULL;
-- rollback ALTER TABLE public.persons ALTER COLUMN workspace_id DROP NOT NULL;
