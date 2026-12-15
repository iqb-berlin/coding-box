# Upgrading and Restoring Existing Auth Configuration

[Deutsch](auth-upgrade-and-restore.md)

Related to #565; foundation for #571. Acceptance is separate from implementation,
CI and deployment. This is the English counterpart of the operator procedure.

## Supported Scope

Before upgrading to 2.0.0, back up the installation as described below.
Configure login manually in `.env.coding-box`. If all settings are already
present, proceed to verification.

`scripts/migration/2.0.0.sh` checks required local settings and replaces a missing
or unsafe `JWT_SECRET` when needed. It leaves OIDC values unchanged. Use only
trusted operator files because the script reads them as Bash. Duplicate auth keys,
missing required values and symlinks stop the check. The existing realm, clients,
users and sessions remain unchanged.

## Preconditions and Backup

1. Establish a maintenance window, owner and sufficient free storage. Resolve
   running/paused jobs before a separate application/queue upgrade according to
   [backend-hardening.md](backend-hardening.md).
2. Record exact image digests, Compose files, effective configuration, realm/client,
   public/internal endpoints and callback allowlist. Keep secrets/tokens only in
   access-restricted files.
3. Quiesce writing API/workers and Keycloak for one consistent backup point.
   Back up the databases actually used, assets and, if applicable, Redis; the
   realm JSON template alone is insufficient. Retain existing backups.
4. Use PostgreSQL `pg_dump --format=custom` separately for application and Keycloak
   DBs, with each verified Compose service and configured database/user. Account
   separately for roles/extensions and external provider configuration. Validate
   dumps with `pg_restore --list` and an actual isolated restore. A directory tar
   does not back up an external realm.
5. Protect copies of `.env.coding-box`, Compose/proxy/realm configuration, themes
   and signing keys. Archive assets consistently with the DB snapshot. Use
   `umask 077`, hashes and a new unique backup target; never overwrite an existing
   backup.

Before an actual file change, migration also privately copies the original into
`.auth-upgrade-2.0.0.XXXXXX/.env.coding-box`. This does not replace DB/realm/asset
backup. This copy already includes manual edits. Restore the file saved in step 5
to undo those edits. Unchanged configuration produces no additional backup. These directories
are Git-ignored and are not removed automatically.

## Configure login manually before updating

1. After the backup, edit the existing `.env.coding-box`. The 1.17.4 template
   already defines `OIDC_ISSUER` and `OIDC_JWKS_URI`. Update or consolidate
   existing entries. Define each auth key once and place OIDC variables before their uses.
2. Check values against the existing provider. For Keycloak consult
   `<issuer>/.well-known/openid-configuration`. Preserve custom realm names,
   context paths and internal endpoints. Use provider-specific endpoints for
   other providers. The account endpoint is used for profile management.
3. Carry over `KEYCLOAK_CLIENT_ID`. For a confidential client, retain the actual
   client secret from the previous configuration. Leave `OAUTH2_CLIENT_SECRET=`
   empty only for a public client. Existing `KEYCLOAK_*` entries may stay for rollback.
4. Enter the callback starting with `//`. Allow the full HTTPS URL including
   the correct port and path in the existing client.

### Public Keycloak client example

```dotenv
OIDC_PROVIDER_URL=https://keycloak.example.org
OIDC_ISSUER=https://keycloak.example.org/realms/coding-box
OIDC_ACCOUNT_ENDPOINT=${OIDC_ISSUER}/account
OIDC_AUTHORIZATION_ENDPOINT=${OIDC_ISSUER}/protocol/openid-connect/auth
OIDC_TOKEN_ENDPOINT=${OIDC_ISSUER}/protocol/openid-connect/token
OIDC_USERINFO_ENDPOINT=${OIDC_ISSUER}/protocol/openid-connect/userinfo
OIDC_END_SESSION_ENDPOINT=${OIDC_ISSUER}/protocol/openid-connect/logout
OIDC_JWKS_URI=${OIDC_ISSUER}/protocol/openid-connect/certs
OAUTH2_CLIENT_ID=coding-box
OAUTH2_CLIENT_SECRET=
OAUTH2_REDIRECT_URL=//box.example.org/api/auth/callback
```

## Execution and Failure Handling

Privately record the current `make coding-box-config` output before updating.
It contains secrets. Only the 2.0.0 Compose files show all new OIDC settings.

Run the migration check when prompted by the updater. If the 2.0.0 script is
already available, you can also run it separately from the installation directory.

```bash
bash scripts/migration/2.0.0.sh
```

After updating and before starting the application, run `make coding-box-config` again.
Check the database, issuer, endpoints, client, secret and callback. Make and Compose
may interpret quoting and variables differently. Stop if values differ. Never print
secrets in tickets or CI logs.
Then start only the affected application services and check health and complete
login, including protected API access. A second migration must produce the same
file. A customized existing realm does not need a new JSON import. In particular,
do not run `kc.sh import --override` against an existing realm.

A failed migration does not replace the active file. `scripts/update.sh` stops by
default after migration failure; only an explicitly entered `y` overrides that.
Resolve the cause before continuing. After login failure, do not repeatedly import
a realm; compare exact endpoints/client/callback with the backup. With several
migration scripts, earlier successful steps may already have changed files;
retain and account for their backups.

## Concrete Restore Procedure

1. Stop affected API/workers and Keycloak. Before rollback, separately preserve
   existing data and any changes since the backup. Restrict every action to
   verified project names, container IDs and target DBs.
2. For configuration-only rollback, restore the private `.env.coding-box` copy from
   before the manual edits and the previous image/Compose versions. Realm data untouched by migration needs no
   import. Check health, complete login and workspace assignments.
3. If DB/realm restore is also required, restore verified dumps to the explicitly
   selected DBs while clients are stopped; for example,
   `pg_restore --clean --if-exists --no-owner --exit-on-error --dbname=...`.
   This overwrites target data: first exercise it in a separate isolated DB and
   never use an unverified default service/project. Restore assets consistently
   to the same backup point.
4. Redis contains temporary Auth state. Do not overlay new sessions with an old
   Auth cache. For full restore, use a new empty Redis instance owned exclusively
   by the selected project; in-progress logins must restart. Production queues
   need a separately checked queue restore, not a blanket flush or deletion of
   a shared volume.
5. Start provider, API/workers and frontend on the backed-up versions. Check health,
   new login, protected API, identity, workspace assignments and retained
   client/realm configuration. Keep backups.

## Token Effects

- An existing secure `JWT_SECRET` is retained, including `export JWT_SECRET=...`.
  Correctly issued workspace tokens remain usable until expiration, subject to
  their remaining permissions. This key is independent of the provider's RSA key.
- A missing, empty or known placeholder `JWT_SECRET` is replaced by a random key.
  Workspace tokens signed with the old key need reissuance. Do not restore an
  unsafe production key just to regain old tokens.
- Configuration-only upgrade does not change OIDC signing keys or provider
  sessions. Existing access tokens still undergo issuer/client/signature/expiry
  checks.
- Keycloak restart or DB restore may lose refresh/browser sessions. Access tokens
  are self-contained signed data and can remain valid until expiration if keys
  and verification configuration are retained. Restore is not reliable global
  token revocation; plan explicit key/session revocation and reauthentication
  if needed.
- A full DB restore can lose users, permissions or changes created since the
  snapshot. It is a maintenance/restore operation requiring its own backup,
  not ordinary repeatable configuration migration.

## Verification Evidence

[install-migration-regression.sh](../scripts/tests/install-migration-regression.sh)
checks rejection of incomplete legacy files, manual completion, custom endpoints,
key rotation, backup and repeat execution. It does not contact Docker or the provider.
Verify login separately after the manual change. The following evidence covers the
previous procedure.

[#565 acceptance](https://github.com/iqb-berlin/coding-box/issues/565#issuecomment-6395469691),
[live protocol](qa/auth-upgrade-565-2026-10-25.md) and
[sanitized evidence](qa/auth-upgrade-565-evidence-2026-10-25.json) record the tested
scope and exact boundaries. Local checks are not remote CI or separate acceptance.
