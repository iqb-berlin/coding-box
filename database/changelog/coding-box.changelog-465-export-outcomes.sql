-- liquibase formatted sql

-- changeset iqb:465-database-export-outcomes
-- Keep terminal IDs independently of Redis snapshots and temporary download files.
CREATE TABLE public.database_export_outcome (
    job_id text PRIMARY KEY,
    workspace_id integer REFERENCES public.workspace(id) ON DELETE CASCADE,
    requested_by integer NOT NULL,
    status text NOT NULL CHECK (status IN ('completed', 'failed', 'cancelled')),
    file_name text,
    file_size bigint,
    created_at_ms bigint
);
-- rollback DROP TABLE public.database_export_outcome;
