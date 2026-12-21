-- liquibase formatted sql

-- changeset coding-box:oidc-access
-- Existing flags have no reliable provenance. Keep them for a reviewed decision only.
ALTER TABLE public."user"
  ADD COLUMN admin_review_required boolean NOT NULL DEFAULT false,
  ADD COLUMN provider_admin_until timestamptz,
  ADD COLUMN provider_issued_at integer,
  ADD COLUMN session_version integer NOT NULL DEFAULT 0;
UPDATE public."user" SET admin_review_required = true, "isAdmin" = false WHERE "isAdmin";
CREATE UNIQUE INDEX user_oidc_binding ON public."user" (issuer, identity)
  WHERE issuer <> '' AND identity <> '';
CREATE UNIQUE INDEX user_unique_login ON public."user" (username);
-- System privileges have no workspace. Record changes independently of workspace deletion.
CREATE TABLE public.system_access_journal (
  id bigserial PRIMARY KEY,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  user_id integer NOT NULL,
  source text NOT NULL,
  result text NOT NULL,
  valid_until timestamptz
);
INSERT INTO public.system_access_journal(user_id, source, result)
  SELECT id, 'migration', 'review-required' FROM public."user" WHERE admin_review_required;
-- rollback DROP TABLE public.system_access_journal;
-- rollback DROP INDEX public.user_unique_login;
-- rollback DROP INDEX public.user_oidc_binding;
-- rollback UPDATE public."user" SET "isAdmin" = true WHERE admin_review_required;
-- rollback ALTER TABLE public."user" DROP COLUMN admin_review_required, DROP COLUMN provider_admin_until, DROP COLUMN provider_issued_at, DROP COLUMN session_version;

-- changeset coding-box:oidc-journal splitStatements:false
CREATE FUNCTION public.record_system_access() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."isAdmin" IS DISTINCT FROM coalesce(OLD."isAdmin", false)
     OR (OLD.admin_review_required AND NOT NEW.admin_review_required) THEN
    INSERT INTO public.system_access_journal(user_id, source, result)
      VALUES (NEW.id, 'local', CASE WHEN NEW."isAdmin" THEN 'granted' ELSE 'revoked' END);
  END IF;
  IF NEW.provider_admin_until IS DISTINCT FROM OLD.provider_admin_until THEN
    INSERT INTO public.system_access_journal(user_id, source, result, valid_until)
      VALUES (NEW.id, 'oidc', CASE WHEN NEW.provider_admin_until IS NULL THEN 'revoked'
        WHEN OLD.provider_admin_until > now() THEN 'renewed' ELSE 'granted' END, NEW.provider_admin_until);
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.session_version <> OLD.session_version THEN
    INSERT INTO public.system_access_journal(user_id, source, result)
      VALUES (NEW.id, 'local', 'sessions-revoked');
  END IF;
  RETURN NEW;
END $$;
-- rollback DROP FUNCTION public.record_system_access();

-- changeset coding-box:oidc-access-trigger
CREATE TRIGGER system_access_changes AFTER INSERT OR UPDATE ON public."user"
  FOR EACH ROW EXECUTE FUNCTION public.record_system_access();
-- rollback DROP TRIGGER system_access_changes ON public."user";
