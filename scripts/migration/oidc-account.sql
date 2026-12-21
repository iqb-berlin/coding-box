\set ON_ERROR_STOP on
-- Run as the migration owner while logins and imports are paused.
-- Default is a read-only inventory. One explicit, reviewed mapping per transaction.
\if :{?restore_partial}
\else
\set restore_partial false
\endif
\if :{?account_id}
\else
SELECT id, username, issuer, identity, session_version,
  (issuer = '') <> (identity = '') AS partial_binding,
  CASE WHEN admin_review_required THEN 'review-required'
       WHEN "isAdmin" THEN 'local'
       ELSE 'none' END AS local_grant,
  provider_admin_until, provider_admin_until > now() AS oidc_active
FROM public."user" ORDER BY id;
\quit
\endif

BEGIN;
SELECT id, username, issuer, identity, session_version,
  (issuer = '') <> (identity = '') AS partial_binding, "isAdmin", admin_review_required,
  :'new_issuer' AS proposed_issuer, :'new_subject' AS proposed_subject,
  :'decision' AS proposed_grant, :'restore_partial'::boolean AS restore_partial
FROM public."user" WHERE id = :'account_id'::integer FOR UPDATE;
\if :{?confirm}
\else
ROLLBACK;
\quit
\endif

-- Reject stale previews and require a decision even for a change of issuer.
SELECT count(*) = 1 AS approved FROM public."user"
WHERE id = :'account_id'::integer AND username = :'confirm' AND issuer = :'old_issuer' AND identity = :'old_subject'
  AND session_version = :'expected_version'::integer
  AND :'decision' IN ('local', 'provider', 'none')
  AND CASE WHEN :'restore_partial'::boolean THEN
        -- Only a separately confirmed rollback may restore an incomplete legacy pair.
        issuer <> '' AND identity <> '' AND :'decision' = 'none'
        AND ((:'new_issuer' = '') <> (:'new_subject' = ''))
      ELSE
        (:'new_issuer' <> '' AND :'new_subject' <> '')
        OR (:'decision' = 'none' AND :'new_issuer' = '' AND :'new_subject' = '')
      END
  AND btrim(:'new_issuer') = :'new_issuer' AND btrim(:'new_subject') = :'new_subject'
  AND NOT EXISTS (SELECT 1 FROM public."user" WHERE id <> :'account_id'::integer
    AND issuer = :'new_issuer' AND identity = :'new_subject' AND issuer <> '' AND identity <> '')
\gset
\if :approved
UPDATE public."user"
SET issuer = :'new_issuer', identity = :'new_subject', "isAdmin" = (:'decision' = 'local'),
    admin_review_required = false, provider_admin_until = NULL, provider_issued_at = NULL,
    session_version = session_version + 1
WHERE id = :'account_id'::integer;
INSERT INTO public.system_access_journal(user_id, source, result)
VALUES (:'account_id'::integer, 'migration',
  CASE WHEN :'restore_partial'::boolean THEN 'partial-binding-restored' ELSE :'decision' END);
COMMIT;
\else
ROLLBACK;
\echo 'Invalid, stale or conflicting mapping. No changes applied.'
DO $$ BEGIN RAISE EXCEPTION 'Invalid or stale mapping'; END $$;
\endif
