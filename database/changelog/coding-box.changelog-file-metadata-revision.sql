-- liquibase formatted sql

-- changeset iqb:workspace-file-metadata-revision splitStatements:false
-- comment: Invalidate metadata on every committed Unit or coding scheme change, including partial imports.
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.workspace ADD COLUMN file_metadata_revision bigint NOT NULL DEFAULT 0;

CREATE FUNCTION public.bump_file_metadata_revision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  previous_id integer;
  current_id integer;
BEGIN
  IF TG_OP <> 'INSERT' AND (OLD.file_type = 'Unit' OR (OLD.file_type = 'Resource' AND OLD.file_id LIKE '%.VOCS')) THEN
    previous_id := OLD.workspace_id;
  END IF;
  IF TG_OP <> 'DELETE' AND (NEW.file_type = 'Unit' OR (NEW.file_type = 'Resource' AND NEW.file_id LIKE '%.VOCS')) THEN
    current_id := NEW.workspace_id;
  END IF;
  IF previous_id IS NOT NULL OR current_id IS NOT NULL THEN
    UPDATE public.workspace SET file_metadata_revision = file_metadata_revision + 1
      WHERE id IN (previous_id, current_id);
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER file_metadata_revision
AFTER INSERT OR DELETE OR UPDATE OF workspace_id, file_type, file_id, data ON public.file_upload
FOR EACH ROW EXECUTE FUNCTION public.bump_file_metadata_revision();

-- rollback DROP TRIGGER file_metadata_revision ON public.file_upload;
-- rollback DROP FUNCTION public.bump_file_metadata_revision();
-- rollback ALTER TABLE public.workspace DROP COLUMN file_metadata_revision;
