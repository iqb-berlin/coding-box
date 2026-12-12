#!/usr/bin/env bash
set -euo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
test_dir=$(mktemp -d)
trap 'find "${test_dir}" -depth -delete' EXIT
mkdir "${test_dir}/bin"
export PATH="${test_dir}/bin:${PATH}"
export FIXTURES="${test_dir}"
printf 'server { listen 8080; }\n' >"${test_dir}/original"
cp "${repo_root}/config/frontend/default.conf.http-template" "${test_dir}/new"

# Run the target release updater as invoked by the installed version, entirely offline.
cat >"${test_dir}/bin/curl" <<'EOF'
#!/usr/bin/env bash
set -eu
case "${!#}" in
  */releases/tags/*) echo 200; exit 0 ;;
esac
while [[ $# -gt 1 ]]; do
  if [[ "$1" == --output ]]; then
    shift
    exec >"$1"
  fi
  shift
done
case "$1" in
  */1.0.0/config/frontend/*) cat "$FIXTURES/original" ;;
  */2.0.0/config/frontend/*) cat "$FIXTURES/new" ;;
  */2.0.0/*) printf 'unchanged\n' ;;
  *) exit 99 ;;
esac
EOF
cat >"${test_dir}/bin/docker" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>docker.log
EOF
chmod +x "${test_dir}/bin/curl" "${test_dir}/bin/docker"

active=config/frontend/default.conf.template
template=config/frontend/default.conf.http-template
setup_installation() {
  mkdir "${test_dir}/$1"
  cd "${test_dir}/$1"
  mkdir -p config/frontend config/keycloak
  printf 'TAG=1.0.0\n' >.env.coding-box
  printf 'unchanged\n' >.env.coding-box.template
  printf 'unchanged\n' >config/keycloak/coding-box-realm.json
  printf 'unchanged\n' >config/keycloak/coding-box-realm.config.template
  cp "${test_dir}/original" "${active}"
  cp "${test_dir}/original" "${template}"
}

update() {
  bash "${repo_root}/scripts/update.sh" -s 1.0.0 -t 2.0.0 <<<n >update.log
}

setup_installation standard
update
cmp "${active}" "${test_dir}/new"
cmp "${template}" "${test_dir}/new"
cmp "${active}.old" "${test_dir}/original"
grep -q 'No further action needed' update.log
[[ ! -e docker.log ]]
update
cmp "${active}.old" "${test_dir}/original"

setup_installation keycloak
printf 'older\n' >config/keycloak/coding-box-realm.json
update
cmp "${active}" "${test_dir}/new"
cmp "${active}.old" "${test_dir}/original"
grep -q 'PLEASE CHECK YOUR CONFIGURATION' update.log

setup_installation customized
printf 'server { listen 8443 ssl; }\n' >"${active}"
cp "${active}" "${template}"
cp "${active}" before
update
cmp "${active}" before
cmp "${template}.old" before
cmp "${template}" "${test_dir}/new"
grep -q 'PLEASE CHECK YOUR CONFIGURATION' update.log

setup_installation linked
ln -sf default.conf.http-template "${active}"
update
[[ -L "${active}" ]]
cmp "${active}" "${test_dir}/original"

setup_installation missing
rm "${active}"
update
[[ ! -e "${active}" ]]
grep -q 'PLEASE CHECK YOUR CONFIGURATION' update.log

setup_installation interrupted
cp "${test_dir}/new" "${template}"
update
cmp "${active}" "${test_dir}/new"

setup_installation unverified
mv "${test_dir}/original" before
update 2>error.log
cmp "${active}" before
grep -q 'PLEASE CHECK YOUR CONFIGURATION' update.log
mv before "${test_dir}/original"

# Simulate a local edit after the original has matched and staging is in progress.
setup_installation concurrent
cat >"${test_dir}/bin/cp" <<'EOF'
#!/usr/bin/env bash
set -eu
/bin/cp "$@"
if [[ "${!#}" == */candidate ]]; then
  printf '# edited during update\n' >>config/frontend/default.conf.template
fi
EOF
chmod +x "${test_dir}/bin/cp"
if update 2>error.log; then exit 1; fi
rm "${test_dir}/bin/cp"
grep -q 'edited during update' "${active}"
cmp "${template}" "${test_dir}/original"

setup_installation failed
mv "${test_dir}/new" expected
if update 2>error.log; then exit 1; fi
cmp "${active}" "${test_dir}/original"
cmp "${template}" "${test_dir}/original"
[[ ! -e "${active}.old" ]]

printf 'Nginx update regression checks passed.\n'
