#!/usr/bin/env bash
set -euo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
set -- test-target
source "${repo_root}/scripts/install.sh"
source "${repo_root}/scripts/migration/2.0.0.sh"

test_dir=$(mktemp -d)
trap 'rm -rf "${test_dir}"' EXIT
env_file="${test_dir}/.env.coding-box"

cat >"${env_file}" <<'EOF'
POSTGRES_USER=root
POSTGRES_PASSWORD=change_me
POSTGRES_DB=coding-box
JWT_SECRET=random_string
EOF

set_env_value "${env_file}" "$(uppercase_env_key postgres_user)" selected-user
jwt_secret=$(generate_jwt_secret)
[[ "${jwt_secret}" =~ ^[a-f0-9]{64}$ ]]
set_env_value "${env_file}" JWT_SECRET "${jwt_secret}"
grep -Fxq 'POSTGRES_USER=selected-user' "${env_file}"
grep -Fxq "JWT_SECRET=${jwt_secret}" "${env_file}"
! grep -Fq 'JWT_SECRET=random_string' "${env_file}"

migration_legacy_env="${test_dir}/.env.legacy"
printf 'JWT_SECRET=random_string\n' >"${migration_legacy_env}"
ensure_secure_jwt_secret "${migration_legacy_env}"
migrated_jwt_secret=$(sed -n 's/^JWT_SECRET=//p' "${migration_legacy_env}")
[[ "${migrated_jwt_secret}" =~ ^[a-f0-9]{64}$ ]]
! grep -Fq 'JWT_SECRET=random_string' "${migration_legacy_env}"
ensure_secure_jwt_secret "${migration_legacy_env}"
grep -Fxq "JWT_SECRET=${migrated_jwt_secret}" "${migration_legacy_env}"

quoted_legacy_env="${test_dir}/.env.quoted-legacy"
printf 'JWT_SECRET="random_string" # shipped default\n' >"${quoted_legacy_env}"
ensure_secure_jwt_secret "${quoted_legacy_env}"
quoted_migrated_jwt_secret=$(sed -n 's/^JWT_SECRET=//p' "${quoted_legacy_env}")
[[ "${quoted_migrated_jwt_secret}" =~ ^[a-f0-9]{64}$ ]]

interpolated_default_env="${test_dir}/.env.interpolated-default"
printf 'JWT_SECRET=${JWT_SECRET:-random_string}\n' >"${interpolated_default_env}"
ensure_secure_jwt_secret "${interpolated_default_env}" random_string
interpolated_default_secret=$(sed -n 's/^JWT_SECRET=//p' "${interpolated_default_env}")
[[ "${interpolated_default_secret}" =~ ^[a-f0-9]{64}$ ]]

interpolated_alias_env="${test_dir}/.env.interpolated-alias"
printf 'JWT_SECRET=${CUSTOM_SECRET}\n' >"${interpolated_alias_env}"
ensure_secure_jwt_secret "${interpolated_alias_env}" random_string
resolved_alias_secret=$(sed -n 's/^JWT_SECRET=//p' "${interpolated_alias_env}")
[[ "${resolved_alias_secret}" =~ ^[a-f0-9]{64}$ ]]

custom_env="${test_dir}/.env.custom"
printf 'JWT_SECRET=operator-configured-secret\n' >"${custom_env}"
ensure_secure_jwt_secret "${custom_env}"
grep -Fxq 'JWT_SECRET=operator-configured-secret' "${custom_env}"

custom_interpolation_env="${test_dir}/.env.custom-interpolation"
printf 'JWT_SECRET=${CUSTOM_SECRET}\n' >"${custom_interpolation_env}"
ensure_secure_jwt_secret "${custom_interpolation_env}" operator-configured-secret
grep -Fxq 'JWT_SECRET=${CUSTOM_SECRET}' "${custom_interpolation_env}"

missing_secret_env="${test_dir}/.env.missing-secret"
printf 'POSTGRES_USER=root\n' >"${missing_secret_env}"
ensure_secure_jwt_secret "${missing_secret_env}"
appended_jwt_secret=$(sed -n 's/^JWT_SECRET=//p' "${missing_secret_env}")
[[ "${appended_jwt_secret}" =~ ^[a-f0-9]{64}$ ]]

empty_secret_env="${test_dir}/.env.empty-secret"
printf 'JWT_SECRET=\n' >"${empty_secret_env}"
ensure_secure_jwt_secret "${empty_secret_env}"
replaced_empty_secret=$(sed -n 's/^JWT_SECRET=//p' "${empty_secret_env}")
[[ "${replaced_empty_secret}" =~ ^[a-f0-9]{64}$ ]]

legacy_oidc_env="${test_dir}/.env.legacy-oidc"
printf 'KEYCLOAK_URL=https://keycloak.old.example.test/\n' >"${legacy_oidc_env}"
ensure_oauth2_redirect_url "${legacy_oidc_env}" app.example.test
grep -Fxq 'OAUTH2_REDIRECT_URL=//app.example.test/api/auth/callback' "${legacy_oidc_env}"
ensure_oauth2_redirect_url "${legacy_oidc_env}" other.example.test
[[ $(grep -c '^OAUTH2_REDIRECT_URL=' "${legacy_oidc_env}") -eq 1 ]]
grep -Fxq 'OAUTH2_REDIRECT_URL=//app.example.test/api/auth/callback' "${legacy_oidc_env}"

custom_oidc_env="${test_dir}/.env.custom-oidc"
printf 'OAUTH2_REDIRECT_URL=//custom.example.test/coding/api/auth/callback\n' >"${custom_oidc_env}"
ensure_oauth2_redirect_url "${custom_oidc_env}" app.example.test
grep -Fxq 'OAUTH2_REDIRECT_URL=//custom.example.test/coding/api/auth/callback' "${custom_oidc_env}"

migration_script="${repo_root}/scripts/migration/2.0.0.sh"

# Exercise the migration entry point against files, rather than grep its source.
mkdir -p "${test_dir}/bin" "${test_dir}/external" "${test_dir}/legacy"
for command in docker curl; do
  printf '#!/usr/bin/env bash\nprintf "Unexpected external call\\n" >&2\nexit 99\n' >"${test_dir}/bin/${command}"
  chmod +x "${test_dir}/bin/${command}"
done
compose_test_path="$PATH"
export PATH="${test_dir}/bin:${PATH}"
cat >"${test_dir}/external/.env.coding-box" <<'EOF'
SERVER_NAME=operator-app.example
TRAEFIK_DIR=/operator/custom/infrastructure
TLS_CERTIFICATE_RESOLVER=custom-resolver
JWT_SECRET=operator-configured-secret
OIDC_PROVIDER_URL=https://operator-login.example
OIDC_ISSUER=https://operator-login.example/research
OIDC_AUTHORIZATION_ENDPOINT=https://operator-login.example/authorize
OIDC_TOKEN_ENDPOINT=http://private-provider:8080/token
OIDC_USERINFO_ENDPOINT=http://private-provider:8080/userinfo
OIDC_END_SESSION_ENDPOINT=http://private-provider:8080/logout
OIDC_JWKS_URI=http://private-provider:8080/jwks
OAUTH2_CLIENT_ID=operator-client
OAUTH2_CLIENT_SECRET='test-only-$literal-&-secret'
OAUTH2_REDIRECT_URL=//operator-app.example/coding/api/auth/callback
EOF
cp "${test_dir}/external/.env.coding-box" "${test_dir}/external-before"
(cd "${test_dir}/external"; bash "${migration_script}" </dev/null)
cmp "${test_dir}/external-before" "${test_dir}/external/.env.coding-box"
(cd "${test_dir}/external"; bash "${migration_script}" </dev/null)
cmp "${test_dir}/external-before" "${test_dir}/external/.env.coding-box"

cat >"${test_dir}/legacy/.env.coding-box" <<'EOF'
SERVER_NAME=operator-app.example
JWT_SECRET=operator-configured-secret
KEYCLOAK_URL=https://operator-login.example/custom/auth/
KEYCLOAK_REALM=research
KEYCLOAK_CLIENT_ID=operator-client
KEYCLOAK_CLIENT_SECRET='test-only-$literal-&-secret'
OAUTH2_REDIRECT_URL=//operator-app.example/coding/api/auth/callback
EOF
cp "${test_dir}/legacy/.env.coding-box" "${test_dir}/legacy-before"
(cd "${test_dir}/legacy"; bash "${migration_script}" </dev/null)
(
  source "${test_dir}/legacy/.env.coding-box"
  [[ "${OIDC_ISSUER}" == https://operator-login.example/custom/auth/realms/research ]]
  [[ "${OIDC_TOKEN_ENDPOINT}" == "${OIDC_ISSUER}/protocol/openid-connect/token" ]]
  [[ "${OAUTH2_CLIENT_ID}" == operator-client ]]
  [[ "${OAUTH2_CLIENT_SECRET}" == 'test-only-$literal-&-secret' ]]
  [[ "${OAUTH2_REDIRECT_URL}" == //operator-app.example/coding/api/auth/callback ]]
  [[ "${JWT_SECRET}" == operator-configured-secret ]]
)
backup_count=0
for backup_dir in "${test_dir}/legacy"/.auth-upgrade-*; do
  [[ -d "${backup_dir}" ]]
  cmp "${test_dir}/legacy-before" "${backup_dir}/.env.coding-box"
  [[ $(ls -ld "${backup_dir}" | cut -c1-10) == drwx------ ]]
  [[ $(ls -l "${backup_dir}/.env.coding-box" | cut -c1-10) == -rw------- ]]
  backup_count=$((backup_count + 1))
done
[[ "${backup_count}" -eq 1 ]]
cp "${test_dir}/legacy/.env.coding-box" "${test_dir}/legacy-after"
(cd "${test_dir}/legacy"; bash "${migration_script}" </dev/null)
cmp "${test_dir}/legacy-after" "${test_dir}/legacy/.env.coding-box"

# Partial generic OIDC and duplicate settings require operator intervention.
# In every failure case even a weak signing key must remain untouched.
for invalid_case in duplicate cycle partial invalid-endpoint missing-legacy missing-secret; do
  mkdir "${test_dir}/${invalid_case}"
  cp "${test_dir}/external-before" "${test_dir}/${invalid_case}/.env.coding-box"
  case "${invalid_case}" in
    duplicate) printf '\n export OIDC_ISSUER=https://second.example\n' >>"${test_dir}/${invalid_case}/.env.coding-box" ;;
    cycle) sed -i.bak -e 's|^OIDC_PROVIDER_URL=.*|OIDC_PROVIDER_URL=${OIDC_ISSUER}|' \
      -e 's|^OIDC_ISSUER=.*|OIDC_ISSUER=${OIDC_PROVIDER_URL}/realm|' "${test_dir}/${invalid_case}/.env.coding-box" ;;
    partial) sed -i.bak '/^OIDC_JWKS_URI=/d' "${test_dir}/${invalid_case}/.env.coding-box" ;;
    invalid-endpoint) sed -i.bak 's|^OIDC_ISSUER=.*|OIDC_ISSUER=file:///invalid|' "${test_dir}/${invalid_case}/.env.coding-box" ;;
    missing-legacy) printf 'JWT_SECRET=random_string\nSERVER_NAME=example.test\n' >"${test_dir}/${invalid_case}/.env.coding-box" ;;
    missing-secret) sed -i.bak '/^OAUTH2_CLIENT_SECRET=/d' "${test_dir}/${invalid_case}/.env.coding-box" ;;
  esac
  sed -i.bak 's|^JWT_SECRET=.*|JWT_SECRET=random_string|' "${test_dir}/${invalid_case}/.env.coding-box"
  cp "${test_dir}/${invalid_case}/.env.coding-box" "${test_dir}/${invalid_case}/before"
  if (cd "${test_dir}/${invalid_case}"; bash "${migration_script}" </dev/null); then
    printf >&2 'Expected migration failure: %s\n' "${invalid_case}"
    exit 1
  fi
  cmp "${test_dir}/${invalid_case}/before" "${test_dir}/${invalid_case}/.env.coding-box"
done

mkdir "${test_dir}/weak-key"
sed 's/^JWT_SECRET=.*/JWT_SECRET=random_string/' "${test_dir}/external-before" >"${test_dir}/weak-key/.env.coding-box"
(cd "${test_dir}/weak-key"; bash "${migration_script}" </dev/null)
rotated_key=$(sed -n 's/^JWT_SECRET=//p' "${test_dir}/weak-key/.env.coding-box")
[[ "${rotated_key}" =~ ^[a-f0-9]{64}$ ]]
cp "${test_dir}/weak-key/.env.coding-box" "${test_dir}/weak-after"
(cd "${test_dir}/weak-key"; bash "${migration_script}" </dev/null)
cmp "${test_dir}/weak-after" "${test_dir}/weak-key/.env.coding-box"

# Exported dotenv assignments must retain a valid signing key and rotate only
# the insecure placeholder, without adding a second JWT_SECRET definition.
for exported_case in strong weak; do
  mkdir "${test_dir}/exported-${exported_case}"
  if [[ "${exported_case}" == strong ]]; then value=operator-configured-secret; else value=random_string; fi
  sed "s/^JWT_SECRET=.*/export JWT_SECRET=${value}/" "${test_dir}/external-before" >"${test_dir}/exported-${exported_case}/.env.coding-box"
  cp "${test_dir}/exported-${exported_case}/.env.coding-box" "${test_dir}/exported-${exported_case}/before"
  (cd "${test_dir}/exported-${exported_case}"; bash "${migration_script}" </dev/null)
  [[ $(grep -Ec '^(export[[:space:]]+)?JWT_SECRET=' "${test_dir}/exported-${exported_case}/.env.coding-box") -eq 1 ]]
  if [[ "${exported_case}" == strong ]]; then
    cmp "${test_dir}/exported-${exported_case}/before" "${test_dir}/exported-${exported_case}/.env.coding-box"
  else
    (source "${test_dir}/exported-${exported_case}/.env.coding-box"; [[ "${JWT_SECRET}" =~ ^[a-f0-9]{64}$ ]])
  fi
  cp "${test_dir}/exported-${exported_case}/.env.coding-box" "${test_dir}/exported-${exported_case}/after"
  (cd "${test_dir}/exported-${exported_case}"; bash "${migration_script}" </dev/null)
  cmp "${test_dir}/exported-${exported_case}/after" "${test_dir}/exported-${exported_case}/.env.coding-box"
done

# Shipped legacy templates put KEYCLOAK_URL before SERVER_NAME.
mkdir "${test_dir}/forward-reference"
cat >"${test_dir}/forward-reference/.env.coding-box" <<'EOF'
JWT_SECRET=operator-configured-secret
KEYCLOAK_URL=https://keycloak.${SERVER_NAME}/custom/auth/
KEYCLOAK_REALM=research
KEYCLOAK_CLIENT_ID=operator-client
KEYCLOAK_CLIENT_SECRET=
OIDC_ISSUER=https://keycloak.${SERVER_NAME}/custom/auth/realms/research
OIDC_JWKS_URI=${OIDC_ISSUER}/protocol/openid-connect/certs
SERVER_NAME=operator.example
EOF
(cd "${test_dir}/forward-reference"; bash "${migration_script}" </dev/null)
(
  unset SERVER_NAME OIDC_ISSUER
  source "${test_dir}/forward-reference/.env.coding-box"
  [[ "${OIDC_ISSUER}" == https://keycloak.operator.example/custom/auth/realms/research ]]
  [[ "${OAUTH2_REDIRECT_URL}" == //operator.example/api/auth/callback ]]
  [[ -z "${OAUTH2_CLIENT_SECRET}" ]]
)
cp "${test_dir}/forward-reference/.env.coding-box" "${test_dir}/forward-after"
(cd "${test_dir}/forward-reference"; bash "${migration_script}" </dev/null)
cmp "${test_dir}/forward-after" "${test_dir}/forward-reference/.env.coding-box"

# Keep already-resolved defaults intact, even when another assignment later
# supplies the same name. Two aliases can legitimately default to each other.
mkdir "$test_dir/ordered-defaults"
(
  cd "$test_dir/ordered-defaults"
  sed -e '/^OIDC_ISSUER=/d' -e '/^OIDC_AUTHORIZATION_ENDPOINT=/d' "$test_dir/external-before" >.env.coding-box
  cat >>.env.coding-box <<'EOF'
OIDC_ISSUER=https://${LOGIN_HOST:-login.example}/realms/${TENANT:-research}
OIDC_AUTHORIZATION_ENDPOINT=${AUTH_ENDPOINT:-https://login.example/authorize}
AUTH_ENDPOINT=/internal/authorize
POSTGRES_DB=${TENANT:-existing_db}
TENANT=research
LOGIN_HOST=${HOST_ALIAS:-login.example}
HOST_ALIAS=${LOGIN_HOST:-login.example}
EOF
  cp .env.coding-box before
  bash "$migration_script" </dev/null
  cmp before .env.coding-box
)

# Repairing this shared alias would change the configured database. Leave
# the live file intact when the two ordering requirements are incompatible.
mkdir "$test_dir/shared-alias"
(
  cd "$test_dir/shared-alias"
  sed '/^OIDC_ISSUER=/d' "$test_dir/external-before" >.env.coding-box
  cat >>.env.coding-box <<'EOF'
OIDC_ISSUER=https://${DB_LABEL}.example/realm
DB_LABEL=${DB_PREFIX}db
POSTGRES_DB=${DB_LABEL}
DB_PREFIX=tenant_
EOF
  cp .env.coding-box before
  if bash "$migration_script" </dev/null; then exit 1; fi
  cmp before .env.coding-box
)

# A required forward reference cannot select between two later definitions.
(
  mkdir "$test_dir/ambiguous-alias"
  cd "$test_dir/ambiguous-alias"
  sed 's|^OIDC_ISSUER=.*|OIDC_ISSUER=https://login.example/realms/${TENANT}|' \
    "$test_dir/external-before" >.env.coding-box
  printf '%s\n' TENANT=first TENANT=second >>.env.coding-box
  cp .env.coding-box before
  if bash "$migration_script" </dev/null; then exit 1; fi
  cmp before .env.coding-box
)

# Verify the Docker target for every invocation in the startup recipe. This
# recorder only logs arguments and the client environment.
(
  mkdir -p "$test_dir/docker-target/bin" "$test_dir/docker-target/config/frontend"
  cd "$test_dir/docker-target"
  git init -q
  touch config/frontend/default.conf.template
  cat >.env.coding-box <<'EOF'
REGISTRY_PATH=
SERVER_NAME=prod.example
OIDC_PROVIDER_URL=https://login.${SERVER_NAME}
DOCKER_HOST=ssh://ops@${SERVER_NAME}
EOF
  cat >bin/docker <<'EOF'
#!/bin/sh
printf '%s %s\n' "${DOCKER_HOST-unset}" "$1" >> docker-calls
EOF
  chmod +x bin/docker
  export PATH="$PWD/bin:$PATH"
  for docker_host in ssh://ops@prod.example ssh://ops@override.example; do
    set --
    if [[ "$docker_host" == *override.example ]]; then set -- "DOCKER_HOST=$docker_host"; fi
    : >docker-calls
    make -s -f "$repo_root/scripts/make/prod.mk" CODING_BOX_BASE_DIR="$PWD" coding-box-up "$@"
    printf '%s\n' "$docker_host network" "$docker_host network" \
      "$docker_host compose" "$docker_host compose" >expected
    cmp expected docker-calls
  done
)

# Inspect the actual container environment for both supported production entry points.
check_compose_config() (
  export PATH="$compose_test_path"
  cd "$test_dir/forward-reference"
  git init -q
  cp "$repo_root/docker-compose.yaml" docker-compose.coding-box.yaml
  cp "$repo_root/docker-compose.coding-box.prod.yaml" .
  # Use the secret generated by migration of the operator's legacy client.
  sed -i.bak '/^OAUTH2_CLIENT_SECRET=/d' .env.coding-box
  grep '^OAUTH2_CLIENT_SECRET=' "$test_dir/legacy/.env.coding-box" >>.env.coding-box
  printf '%s\n' TAG=test POSTGRES_USER=test POSTGRES_PASSWORD=test POSTGRES_DB=test \
    BACKEND_URL=https://api.example.test/api/ FRONTEND_URL=https://app.example.test >>.env.coding-box
  docker compose -p upgrade --env-file .env.coding-box -f docker-compose.coding-box.yaml \
    -f docker-compose.coding-box.prod.yaml config --format json >direct.json
  make -s -f "$repo_root/scripts/make/prod.mk" CODING_BOX_BASE_DIR="$PWD" \
    coding-box-config SERVICE='--format json' >make.json
  python3 - <<'PYTHON'
import json
issuer = 'https://keycloak.operator.example/custom/auth/realms/research'
for filename in ('direct.json', 'make.json'):
    with open(filename) as config:
        services = json.load(config)['services']
    env = services['backend']['environment']
    assert env['OIDC_ISSUER'] == issuer
    assert env['OIDC_JWKS_URI'] == issuer + '/protocol/openid-connect/certs'
    assert env['OIDC_AUTHORIZATION_ENDPOINT'] == issuer + '/protocol/openid-connect/auth'
    assert env['OAUTH2_CLIENT_ID'] == 'operator-client'
    # Compose escapes literal dollars in the serialized configuration.
    assert env['OAUTH2_CLIENT_SECRET'].replace('$$', '$') == 'test-only-$literal-&-secret', filename
    assert env['FRONTEND_URL'] == 'https://app.example.test'
    assert services['frontend']['environment']['BACKEND_URL'] == 'https://api.example.test/api/'
PYTHON
  # A fully configured provider may use forward references independently of legacy Keycloak.
  # Check both runtime entry points after migrating such an installation.
  mkdir "$test_dir/complete-forward"
  cd "$test_dir/complete-forward"
  cp "$test_dir/forward-reference"/docker-compose*.yaml .
  git init -q
  sed -e '/^OIDC_PROVIDER_URL=/d' \
      -e 's|^OIDC_ISSUER=.*|OIDC_ISSUER=${OIDC_PROVIDER_URL}/research|' \
      "$test_dir/external-before" >.env.coding-box
  printf '%s\n' 'OIDC_PROVIDER_URL=https://${LOGIN_SERVER}' 'LOGIN_SERVER=${LOGIN_LABEL}.example.test' "LOGIN_LABEL='login'" \
    TAG=test POSTGRES_USER=test POSTGRES_PASSWORD=test POSTGRES_DB=test >>.env.coding-box
  bash "$migration_script" </dev/null
  grep -Fxq 'OIDC_ISSUER=${OIDC_PROVIDER_URL}/research' .env.coding-box
  grep -Fxq 'OIDC_PROVIDER_URL=https://${LOGIN_SERVER}' .env.coding-box
  cp .env.coding-box after-migration
  bash "$migration_script" </dev/null
  cmp after-migration .env.coding-box
  docker compose -p upgrade --env-file .env.coding-box -f docker-compose.coding-box.yaml \
    -f docker-compose.coding-box.prod.yaml config --format json >direct.json
  make -s -f "$repo_root/scripts/make/prod.mk" CODING_BOX_BASE_DIR="$PWD" \
    coding-box-config SERVICE='--format json' >make.json
  python3 - <<'PYTHON'
import json
for filename in ('direct.json', 'make.json'):
    with open(filename) as config:
        env = json.load(config)['services']['backend']['environment']
    assert env['OIDC_ISSUER'] == 'https://login.example.test/research', filename
    assert env['OIDC_TOKEN_ENDPOINT'] == 'http://private-provider:8080/token', filename
    assert env['OAUTH2_CLIENT_SECRET'].replace('$$', '$') == 'test-only-$literal-&-secret', filename
PYTHON
  cd "$test_dir/ordered-defaults"
  cp "$test_dir/forward-reference"/docker-compose*.yaml .
  git init -q
  # Also require a real forward-reference repair in the same file.
  sed -i.bak 's|^OIDC_JWKS_URI=.*|OIDC_JWKS_URI=https://login.example/keys/${TENANT}|' .env.coding-box
  printf '%s\n' TAG=test POSTGRES_PASSWORD=test POSTGRES_USER=test >>.env.coding-box
  for stage in before after; do
    if [[ "$stage" == after ]]; then bash "$migration_script" </dev/null; fi
    docker compose -p upgrade --env-file .env.coding-box -f docker-compose.coding-box.yaml \
      -f docker-compose.coding-box.prod.yaml config --format json >"$stage-direct.json"
    make -s -f "$repo_root/scripts/make/prod.mk" CODING_BOX_BASE_DIR="$PWD" \
      coding-box-config SERVICE='--format json' >"$stage-make.json"
  done
  python3 - <<'PYTHON'
import json
for entry in ('direct', 'make'):
    for stage in ('before', 'after'):
        with open(f'{stage}-{entry}.json') as config:
            services = json.load(config)['services']
        env = services['backend']['environment']
        assert env['OIDC_ISSUER'] == 'https://login.example/realms/research'
        assert env['OIDC_AUTHORIZATION_ENDPOINT'] == 'https://login.example/authorize'
        assert env['POSTGRES_DB'] == 'existing_db'
        assert '--url=jdbc:postgresql://db:5432/existing_db' in services['liquibase']['command']
        if stage == 'after':
            assert env['OIDC_JWKS_URI'] == 'https://login.example/keys/research'
PYTHON
  mkdir "$test_dir/quoted-and-repeated"
  cd "$test_dir/quoted-and-repeated"
  cp "$test_dir/forward-reference"/docker-compose*.yaml .
  git init -q
  sed '/^OIDC_ISSUER=/d' "$test_dir/external-before" >.env.coding-box
  cat >>.env.coding-box <<'EOF'
TAG=test
POSTGRES_USER=test
POSTGRES_DB=test
OIDC_ACCOUNT_ENDPOINT=https://login.example/account${ACCOUNT_PATH}/${REALM_SUFFIX}
POSTGRES_PASSWORD="fixture # ${REALM_SUFFIX:-old}" # outside the quoted value
REALM_SUFFIX=research
TENANT=first
OIDC_ACCOUNT_LABEL=${TENANT}
TENANT=second
ACCOUNT_PATH=/${TENANT}
OIDC_ISSUER=https://login.example/realms${ACCOUNT_PATH}
EOF
  for stage in before after; do
    if [[ "$stage" == after ]]; then bash "$migration_script" </dev/null; fi
    docker compose -p upgrade --env-file .env.coding-box -f docker-compose.coding-box.yaml \
      -f docker-compose.coding-box.prod.yaml config --format json >"$stage-direct.json"
    make -s -f "$repo_root/scripts/make/prod.mk" CODING_BOX_BASE_DIR="$PWD" \
      coding-box-config SERVICE='--format json' >"$stage-make.json"
  done
  python3 - <<'PYTHON'
import json
for stage in ('before', 'after'):
    for entry in ('direct', 'make'):
        with open(f'{stage}-{entry}.json') as config:
            services = json.load(config)['services']
        env = services['backend']['environment']
        assert env['POSTGRES_PASSWORD'] == 'fixture # old', (stage, entry)
        assert '--password=fixture # old' in services['liquibase']['command'], (stage, entry)
        assert env['OIDC_ISSUER'] == 'https://login.example/realms/second', (stage, entry)
        if stage == 'after':
            assert env['OIDC_ACCOUNT_ENDPOINT'] == 'https://login.example/account/second/research'
PYTHON
  (source ./.env.coding-box; [[ "$OIDC_ACCOUNT_LABEL" == first ]])
  cp .env.coding-box migrated
  bash "$migration_script" </dev/null
  cmp migrated .env.coding-box
  cd "$repo_root"
  API_PORT=3334 HTTP_PORT=4201 SERVER_NAME=dev.example.test docker compose --env-file .env.dev.template \
    -f docker-compose.yaml -f docker-compose.override.yaml config --format json >"$test_dir/dev.json"
  python3 - "$test_dir/dev.json" <<'PYTHON'
import json, sys
with open(sys.argv[1]) as config:
    services = json.load(config)['services']
realm = services['keycloak']['environment']
assert realm['CODING_BOX_CALLBACK_URL'] == 'http://dev.example.test:3334/api/auth/callback'
assert realm['CODING_BOX_CALLBACK_URL'] == 'http:' + services['backend']['environment']['OAUTH2_REDIRECT_URL']
assert realm['CODING_BOX_WEB_ORIGIN'] == 'http://dev.example.test:4201'
PYTHON
)

if PATH="$compose_test_path" docker compose version >/dev/null 2>&1; then
  check_compose_config
else
  printf 'Skipping Compose configuration checks (Docker Compose unavailable).\n'
fi

for override in issuer jwks extra; do
  mkdir "$test_dir/conflicting-$override"
  candidate="$test_dir/conflicting-$override/.env.coding-box"
  sed '/^OIDC_PROVIDER_URL=/,$d' "$test_dir/forward-reference/.env.coding-box" >"$candidate"
  case "$override" in
    issuer) sed -i.bak 's|^OIDC_ISSUER=.*|OIDC_ISSUER=https://different.test|' "$candidate" ;;
    jwks) sed -i.bak 's|^OIDC_JWKS_URI=.*|OIDC_JWKS_URI=https://different.test/keys|' "$candidate" ;;
    extra) printf '\nOIDC_PROVIDER_URL=https://different.test\n' >>"$candidate" ;;
  esac
  cp "$candidate" "$candidate.before"
  if (cd "$test_dir/conflicting-$override"; bash "$migration_script" </dev/null); then exit 1; fi
  cmp "$candidate.before" "$candidate"
done

mkdir "${test_dir}/symlink" "${test_dir}/concurrent"
ln -s "${test_dir}/legacy-before" "${test_dir}/symlink/.env.coding-box"
if (cd "${test_dir}/symlink"; bash "${migration_script}" </dev/null); then exit 1; fi
[[ -L "${test_dir}/symlink/.env.coding-box" ]]
cmp "${test_dir}/legacy-before" "${test_dir}/symlink/.env.coding-box"
cp "${test_dir}/external-before" "${test_dir}/concurrent/.env.coding-box"
(
  cd "${test_dir}/concurrent"
  source "${migration_script}"
  # Simulate an operator edit while the candidate is being prepared.
  ensure_secure_jwt_secret() {
    printf '\nOPERATOR_CHANGE=retained\n' >>.env.coding-box
    printf '\nSTAGED_CHANGE=discarded\n' >>"$1"
  }
  if update_environment_file; then exit 1; fi
  grep -Fxq 'OPERATOR_CHANGE=retained' .env.coding-box
  ! grep -q '^STAGED_CHANGE=' .env.coding-box
)

# Declining a staged replacement preserves the existing source and destination.
mkdir "$test_dir/realm-files"
printf old >"$test_dir/realm-files/live"
printf new >"$test_dir/realm-files/staged"
install_choice() {
  local selected
  selected=$(select_realm_file "$1" "$2")
  install_realm_file "$selected" "$2"
}
install_choice "$test_dir/realm-files/live" "$test_dir/realm-files/live" </dev/null
install_choice "$test_dir/realm-files/staged" "$test_dir/realm-files/live" <<<n
[[ $(cat "$test_dir/realm-files/live") == old ]]
install_choice "$test_dir/realm-files/staged" "$test_dir/realm-files/live" <<<y
cmp "$test_dir/realm-files/staged" "$test_dir/realm-files/live"

cp "$repo_root/config/keycloak/realm/coding-box-realm.config.template" "$test_dir/realm-config"
configure_realm_client "$test_dir/realm-config" custom-client 'example&secret' //api.example.test/custom/callback https://app.example.test
grep -Fxq 'CODING_BOX_CLIENT_ID=custom-client' "$test_dir/realm-config"
grep -Fxq 'CODING_BOX_CLIENT_SECRET=example&secret' "$test_dir/realm-config"
grep -Fxq 'CODING_BOX_CALLBACK_URL=https://api.example.test/custom/callback' "$test_dir/realm-config"
grep -Fxq 'CODING_BOX_WEB_ORIGIN=https://app.example.test' "$test_dir/realm-config"
if configure_realm_client "$test_dir/realm-config" client secret '//example.test/*' https://app.example.test; then exit 1; fi

# Simulate a failed offline import and inspect service restoration for each initial state.
mkdir -p "$test_dir/traefik/config/keycloak" "$test_dir/realm-input"
printf '{}\n' >"$test_dir/realm-input/coding-box-realm.json"
cp "$test_dir/realm-config" "$test_dir/realm-input/coding-box-realm.config"
printf 'image: quay.io/keycloak/keycloak:26.4.0\n' >"$test_dir/traefik/docker-compose.traefik.yaml"
printf '%s\n' ADMIN_NAME=test ADMIN_PASSWORD=test POSTGRES_DB=test POSTGRES_USER=test POSTGRES_PASSWORD=test >"$test_dir/traefik/.env.traefik"
# Reject a mixed old config/new JSON before changing either live file or contacting Docker.
(
  realm_source_dir="$test_dir/realm-input"
  TRAEFIK_DIR="$test_dir/traefik"
  live="$TRAEFIK_DIR/config/keycloak/coding-box-realm"
  printf '{}\n' >"$live.json"
  printf 'CODING_BOX_ADMIN_NAME=existing\n' >"$live.config"
  cp "$repo_root/config/keycloak/realm/coding-box-realm.json" "$realm_source_dir/coding-box-realm.json"
  for key in CODING_BOX_CALLBACK_URL CODING_BOX_WEB_ORIGIN; do
    if import_keycloak_realm <<<yn 2>"$test_dir/mixed-error"; then exit 1; fi
    grep -Fq "requires $key" "$test_dir/mixed-error"
    grep -Fxq '{}' "$live.json"
    grep -Fxq 'CODING_BOX_ADMIN_NAME=existing' "$live.config"
    grep "^$key=" "$test_dir/realm-config" >>"$live.config"
  done
)
for simulated_services in both database none; do
  export simulated_services
  if bash -e -c '
    source "$1/scripts/install.sh"
    realm_source_dir="$2/realm-input"; TRAEFIK_DIR="$2/traefik"; server_name=example.test
    docker() {
      case "$*" in
        *"ps --status running"*)
          case "$simulated_services" in both) printf "keycloak\nkeycloak-db\n";; database) echo keycloak-db;; esac ;;
        run*) return 17 ;;
        *) printf "%s\n" "$*" >>"$TRAEFIK_DIR/actions" ;;
      esac
    }
    import_keycloak_realm
  ' bash "$repo_root" "$test_dir" <<<yy; then exit 1; else [[ $? == 17 ]]; fi
  case "$simulated_services" in
    both) grep -q ' stop keycloak$' "$test_dir/traefik/actions"; grep -q ' start keycloak$' "$test_dir/traefik/actions" ;;
    database) [[ ! -s "$test_dir/traefik/actions" ]] ;;
    none) grep -q ' up --detach --wait keycloak-db$' "$test_dir/traefik/actions"; grep -q ' stop keycloak-db$' "$test_dir/traefik/actions" ;;
  esac
  rm -f "$test_dir/traefik/actions"
done

printf 'Installer and upgrade regression checks passed.\n'
