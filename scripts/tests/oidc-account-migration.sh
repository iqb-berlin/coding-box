#!/usr/bin/env bash
# PostgreSQL client and server binaries must be in PATH. No application database is used.
set -euo pipefail
cd "$(dirname "$0")/../.."
work=$(mktemp -d "${TMPDIR:-/tmp}/oidc.XXXXXX")
export PGHOST="$work" PGUSER=access_test PGDATABASE=postgres
unset PGHOSTADDR PGSERVICE
initdb --no-locale -E UTF8 -A trust -U "$PGUSER" -D "$work/pg" >/dev/null
pg_ctl -D "$work/pg" -o "-h '' -k $work" -l "$work/log" -w start
cleanup() {
  pg_ctl -D "$work/pg" -m fast -w stop && rm -r -- "$work"
}
trap cleanup EXIT
query() { psql -X -v ON_ERROR_STOP=1 -At "$@"; }
query <<'SQL'
CREATE TABLE public."user" (
 id serial PRIMARY KEY, username varchar(50) NOT NULL, issuer text NOT NULL,
 identity text NOT NULL, "isAdmin" boolean NOT NULL DEFAULT false
);
INSERT INTO public."user"(username, issuer, identity, "isAdmin")
 VALUES ('first', 'old', 'a', true), ('second','current','b',false);
\i database/changelog/coding-box.changelog-oidc-access.sql
SQL
mapping() {
  query -v account_id=1 -v new_issuer="$1" -v new_subject="$2" -v decision="$3" "${@:4}" -f scripts/migration/oidc-account.sql
}
state() {
  query -c 'SELECT id,issuer,identity,"isAdmin",admin_review_required,session_version FROM public."user" WHERE id=1'
}
mapping current a local
[[ $(state) == '1|old|a|f|t|0' ]]
mapping current b local -v confirm=first -v old_issuer=old -v old_subject=a -v expected_version=0 && exit 1
[[ $(state) == '1|old|a|f|t|0' ]]
mapping current a local -v confirm=first -v old_issuer=old -v old_subject=a -v expected_version=0
[[ $(state) == '1|current|a|t|f|1' ]]
mapping old a provider -v confirm=first -v old_issuer=current -v old_subject=a -v expected_version=0 && exit 1
[[ $(state) == '1|current|a|t|f|1' ]]
mapping old a provider -v confirm=first -v old_issuer=current -v old_subject=a -v expected_version=1
[[ $(state) == '1|old|a|f|f|2' ]]
query <<'SQL'
UPDATE public."user" SET provider_admin_until=now()+interval '5 minutes' WHERE id=1;
UPDATE public."user" SET provider_admin_until=NULL WHERE id=1;
SQL
[[ $(query -c "SELECT string_agg(result, ',' ORDER BY id) FROM system_access_journal WHERE source='oidc'") == 'granted,revoked' ]]
check_legacy_rollback() {
  local issuer=$1 subject=$2 partial=$3
  query -v issuer="$issuer" -v subject="$subject" <<'SQL'
UPDATE public."user" SET issuer=:'issuer', identity=:'subject', session_version=0 WHERE id=1;
SQL
  local initial="1|$issuer|$subject|f|f|0"
  local -a approval=(-v confirm=first -v old_issuer=current -v old_subject=a -v expected_version=1)
  [[ $(mapping current a local) == *"|$partial|f|f|current|a|local|f"* ]]
  [[ $(state) == "$initial" ]]
  mapping current a local -v confirm=first -v old_issuer="$issuer" -v old_subject="$subject" -v expected_version=0
  [[ $(state) == '1|current|a|t|f|1' ]]
  if [[ $partial == t ]]; then
    mapping "$issuer" "$subject" none "${approval[@]}" && exit 1
    approval+=(-v restore_partial=true)
    mapping "$issuer" "$subject" local "${approval[@]}" && exit 1
    mapping "$issuer" "$subject" none "${approval[@]}" -v expected_version=0 && exit 1
    [[ $(state) == '1|current|a|t|f|1' ]]
  fi
  mapping "$issuer" "$subject" none "${approval[@]}"
  [[ $(state) == "1|$issuer|$subject|f|f|2" ]]
}
check_legacy_rollback '' '' f
check_legacy_rollback '' legacy-subject t
check_legacy_rollback legacy-issuer '' t
[[ $(query -c "SELECT count(*) FROM system_access_journal WHERE result='partial-binding-restored'") == 2 ]]
echo "OIDC migration, conflict, remapping, legacy rollback and role journal passed"
