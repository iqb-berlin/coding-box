#!/usr/bin/env bash

declare TARGET_VERSION="2.0.0"
declare APP_NAME='coding-box'

is_weak_jwt_secret() {
  local value="$1"

  # Normalize whitespace and dotenv quoting to recognize the shipped placeholder.
  value="${value%%[[:space:]]#*}"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  case "${value}" in
    \"*\") value="${value:1:${#value}-2}" ;;
    \'*\') value="${value:1:${#value}-2}" ;;
  esac
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"

  if [[ "${value}" == *'${'*'random_string'*'}'* ]]; then
    return 0
  fi
  [[ -z "${value}" || "${value}" == 'random_string' ]]
}

ensure_secure_jwt_secret() {
  local env_file="$1"
  local has_jwt_secret=false
  local rotate_jwt_secret=false
  local current_secret

  if [[ $# -ge 2 ]] && is_weak_jwt_secret "$2"; then
    rotate_jwt_secret=true
  fi

  while IFS= read -r current_secret; do
    has_jwt_secret=true
    if is_weak_jwt_secret "${current_secret}"; then
      rotate_jwt_secret=true
    fi
  done < <(sed -nE 's/^[[:space:]]*(export[[:space:]]+)?JWT_SECRET[[:space:]]*=[[:space:]]*//p' "${env_file}")

  if [[ "${has_jwt_secret}" == true && "${rotate_jwt_secret}" == false ]]; then
    return 0
  fi

  local jwt_secret
  jwt_secret=$(openssl rand -hex 32) || return 1
  if [[ ! "${jwt_secret}" =~ ^[a-f0-9]{64}$ ]]; then
    printf >&2 "Failed to generate a secure JWT secret for '%s'.\n" "${env_file}"
    return 1
  fi

  if [[ "${has_jwt_secret}" == true ]]; then
    sed -E -i.bak "s|^([[:space:]]*(export[[:space:]]+)?)JWT_SECRET[[:space:]]*=.*|\1JWT_SECRET=${jwt_secret}|" "${env_file}" || return 1
    rm -f "${env_file}.bak"
    printf "    Replaced an insecure JWT_SECRET; reissue any workspace tokens signed with the old key.\n"
  else
    printf '\nJWT_SECRET=%s\n' "${jwt_secret}" >>"${env_file}" || return 1
    printf "    Generated a missing JWT_SECRET.\n"
  fi
  JWT_SECRET="${jwt_secret}"
  export JWT_SECRET
}

has_env_key() {
  grep -Eq "^[[:space:]]*(export[[:space:]]+)?${2}[[:space:]]*=" "$1"
}

validate_unique_auth_keys() {
  awk '
    /^[[:space:]]*(export[[:space:]]+)?(JWT_SECRET|OIDC_[A-Z0-9_]+|OAUTH2_[A-Z0-9_]+|KEYCLOAK_[A-Z0-9_]+)[[:space:]]*=/ {
      key=$0; sub(/=.*/, "", key); sub(/^[[:space:]]*export[[:space:]]+/, "", key)
      gsub(/[[:space:]]/, "", key)
      if (++seen[key] > 1) { printf "Duplicate Auth setting: %s. Correct it before upgrading.\n", key > "/dev/stderr"; failed=1 }
    }
    END { exit failed }
  ' "$1"
}

validate_oidc_settings() {
  local env_file="$1" key
  for key in OIDC_ISSUER OIDC_JWKS_URI OIDC_AUTHORIZATION_ENDPOINT OIDC_TOKEN_ENDPOINT \
    OIDC_USERINFO_ENDPOINT OIDC_END_SESSION_ENDPOINT OAUTH2_CLIENT_ID OAUTH2_REDIRECT_URL; do
    if ! has_env_key "${env_file}" "${key}" || [[ -z "${!key-}" ]]; then
      printf >&2 'Missing %s; complete the existing provider configuration before upgrading.\n' "${key}"
      return 1
    fi
  done
  for key in OIDC_ISSUER OIDC_JWKS_URI OIDC_AUTHORIZATION_ENDPOINT OIDC_TOKEN_ENDPOINT \
    OIDC_USERINFO_ENDPOINT OIDC_END_SESSION_ENDPOINT; do
    if [[ ! "${!key}" =~ ^https?://[^/[:space:]]+ ]]; then
      printf >&2 'Invalid HTTP(S) endpoint: %s.\n' "${key}"
      return 1
    fi
  done
  if ! has_env_key "${env_file}" OAUTH2_CLIENT_SECRET; then
    printf >&2 'Configure OAUTH2_CLIENT_SECRET (explicitly empty for a public client).\n'
    return 1
  fi
}

update_environment_file() (
  # Stage in the same filesystem. Failed validation never changes the live file.
  umask 077
  local env_file=".env.${APP_NAME}" backup_dir candidate original
  if [[ ! -f "${env_file}" || -L "${env_file}" ]]; then
    printf >&2 'Expected a regular .env.%s file; resolve symlinks explicitly before upgrading.\n' "${APP_NAME}"
    return 1
  fi
  validate_unique_auth_keys "${env_file}" || return 1
  backup_dir=$(mktemp -d "./.auth-upgrade-${TARGET_VERSION}.XXXXXX") || return 1
  candidate="${backup_dir}/candidate"
  original="${backup_dir}/original"
  trap 'rm -f "${candidate}" "${candidate}.bak" "${original}"; rmdir "${backup_dir}" 2>/dev/null || true' EXIT
  cp "${env_file}" "${original}" || return 1
  cp "${original}" "${candidate}" || return 1
  source "${candidate}" || return 1
  # Keep resolving forward references in existing operator files as before.
  source "${candidate}" || return 1
  if ! validate_oidc_settings "${candidate}"; then
    printf >&2 'Complete .env.coding-box manually before retrying. See https://github.com/iqb-berlin/coding-box/blob/develop/docs/auth-upgrade-and-restore.md\n'
    return 1
  fi
  ensure_secure_jwt_secret "${candidate}" "${JWT_SECRET-}" || return 1

  if cmp -s "${env_file}" "${candidate}"; then
    printf '    Auth settings checked. No changes.\n'
    return 0
  fi
  if ! cmp -s "${env_file}" "${original}"; then
    printf >&2 'Environment changed during migration; leaving it untouched. Retry after coordinating the change.\n'
    return 1
  fi
  # Retain the exact pre-upgrade file, with credentials restricted to its owner.
  cp "${original}" "${backup_dir}/.env.${APP_NAME}" || return 1
  mv "${candidate}" "${env_file}" || return 1
  printf '    Workspace signing key updated. Private backup: %s/.env.%s\n' "${backup_dir}" "${APP_NAME}"
)

main() {
  printf '    Checking auth configuration for %s ...\n' "${TARGET_VERSION}"
  update_environment_file || return 1
  printf '    Existing Realm, clients, users and sessions were not imported or changed.\n'
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
