#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Rowan Chen
# https://github.com/armilore/armilore/blob/main/LICENSE
# Armilore Pure-Linux Installer / Upgrader / Uninstaller — Rust Single-Binary Panel (v0.0.1)
#
set -Eeuo pipefail
HOST_LOCALE="${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}"
LOCALE_EXPLICIT=0
SSH_TARGET_IP=""
PUBLIC_IP=""
LOCAL_IP=""
PANEL_SYSTEM_IP=""
ADDRESSES_DETECTED=0
export LC_ALL=C

VERSION="0.0.1"
# Only stable releases are downloaded automatically.
CHANNEL="${ARMILORE_CHANNEL:-}"
REPO="${ARMILORE_REPO:-armilore/armilore}"
APPSTORE_REPO="${ARMILORE_APPSTORE_REPO:-armilore/appstore}"
MIRROR_PREFIX="${ARMILORE_MIRROR:-}"
DOCKER_MIRROR="${ARMILORE_DOCKER_MIRROR:-}"
REGISTRY_MIRROR=""

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || pwd)"
MODE="install" # install | upgrade | uninstall | docker-only
SUPPORTED_SYSTEMS="Debian 12/13, Ubuntu 22.04/24.04/26.04 LTS, Rocky Linux 9/10, AlmaLinux 9/10, OpenCloudOS 9"
NON_INTERACTIVE=0
PURGE_DATA=0

BASE_DIR="${ARMILORE_BASE_DIR:-}"
INSTALL_ROOT="${ARMILORE_ROOT:-}"
PANEL_PORT="${ARMILORE_PORT:-}"
PANEL_ENTRANCE="${ARMILORE_ENTRANCE:-}"
PANEL_LOCALE=""
INSTALL_DOCKER="${ARMILORE_DOCKER:-}"
BIN_SOURCE="${ARMILORE_BINARY:-}"
BIN_URL="${ARMILORE_BINARY_URL:-}"
BIN_SHA256="${ARMILORE_SHA256:-}"
APPSTORE_SOURCE="${ARMILORE_APPSTORE:-}"

ARCH=""
OS_ID=""
OS_VERSION=""
OS_PRETTY=""
PKG_FAMILY=""
TMP_DIR=""
INSTALL_STAGE="init"

# ---------- Terminal Styling ----------
if [[ -t 1 ]]; then
  C_RESET=$'\033[0m'
  C_BOLD=$'\033[1m'
  C_DIM=$'\033[2m'
  C_BLUE=$'\033[38;5;39m'
  C_GREEN=$'\033[32m'
  C_YELLOW=$'\033[33m'
  C_RED=$'\033[31m'
else
  C_RESET="" C_BOLD="" C_DIM="" C_BLUE="" C_GREEN="" C_YELLOW="" C_RED=""
fi

# Built-in messages keep offline installations independent of network and system locales.
declare -A msg
LOCALES="zh-CN, zh-TW, en, ja, ko, de, fr, ru, vi"

select_locale() {
  local tag="${1,,}" selected
  tag="${tag%%[.@]*}"
  tag="${tag//_/-}"
  case "$tag" in
    zh-tw|zh-hk|zh-mo|zh-hant|zh-hant-*) selected=zh-TW ;;
    zh|zh-cn|zh-sg|zh-hans|zh-hans-*) selected=zh-CN ;;
    en|ja|ko|de|fr|ru|vi|en-?*|ja-?*|ko-?*|de-?*|fr-?*|ru-?*|vi-?*) selected="${tag%%-*}" ;;
    *) return 1 ;;
  esac
  if [[ "$PANEL_LOCALE" != "$selected" ]]; then
    PANEL_LOCALE="$selected"
    load_messages
  fi
}

log_line() {
  local color="$1" label="$2" key="$3" text
  shift 3
  # Only built-in templates are formats. All paths and user input are string arguments.
  printf -v text -- "${msg[$key]}" "$@"
  printf '%s[%s]%s %s\n' "$color" "$label" "$C_RESET" "$text"
}

info() { log_line "$C_BLUE" 'Armilore' "$@"; }
ok()   { log_line "$C_GREEN" '  OK   ' "$@"; }
warn() { log_line "$C_YELLOW" ' WARN  ' "$@"; }
err()  { log_line "$C_RED" ' ERROR ' "$@" >&2; }

show_value() {
  printf '  %s  %s\n' "${msg[$1]}" "$2"
}

UPGRADE_DIR=""
UPGRADE_ACTIVE=0
UPGRADE_RECOVERY=""
PROBE_ORIGIN=""
PROBE_HOST=""
LOGIN_ORIGIN=""
CATALOG_STAGE=""
CATALOG_COMMITTED=0
DOCKER_FILE_PATHS=()
DOCKER_FILE_STAGES=()

rollback_upgrade() {
  local target="${INSTALL_ROOT}/panel/bin/armilore"
  local backup="${target}.prev"
  err rollback
  # Both names are on the bin filesystem. Relink the verified previous
  # executable so recovery still works with no room for another full copy.
  if ! systemctl stop armilore.service ||
     ! ln -T -- "${backup}" "${UPGRADE_DIR}/restore" ||
     ! mv -fT -- "${UPGRADE_DIR}/restore" "${target}"; then
    err manual_restore "$backup"
    return 1
  fi
  apply_selinux_context "${target}"
  restore_update_files || {
    err manual_data_restore "${UPGRADE_RECOVERY}.sqlite" "${UPGRADE_RECOVERY}.json"
    return 1
  }
  if systemctl start armilore.service && wait_for_panel "${PANEL_PORT}" "${ARMILORE_PREVIOUS_VERSION:-}"; then
    warn restored "$PANEL_PORT" "journalctl -u armilore -n 80"
    return 0
  fi
  err restore_failed "journalctl -u armilore -n 80"
  return 1
}

restore_update_files() {
  [[ -n "$UPGRADE_RECOVERY" ]] || return 0
  local db="$INSTALL_ROOT/panel/data/armilore.db" config="$INSTALL_ROOT/panel/conf/panel.json"
  local db_copy="$db.restore-${UPGRADE_RECOVERY##*/}" config_copy="$config.restore-${UPGRADE_RECOVERY##*/}"
  # Prepare both files before replacing either. Keep the recovery copies for inspection.
  if ! install -m 0600 -- "$UPGRADE_RECOVERY.sqlite" "$db_copy" ||
     ! install -m 0600 -- "$UPGRADE_RECOVERY.json" "$config_copy" ||
     ! verify_staged_copy "$UPGRADE_RECOVERY.sqlite" "$db_copy" ||
     ! verify_staged_copy "$UPGRADE_RECOVERY.json" "$config_copy" ||
     ! rm -f -- "$db-wal" "$db-shm" "$db-journal" ||
     ! mv -fT -- "$db_copy" "$db" ||
     ! mv -fT -- "$config_copy" "$config"; then
    rm -f -- "$db_copy" "$config_copy"
    return 1
  fi
}

cleanup() {
  local code=$? restored=0
  finish_docker_sources 0 || code=1
  if [[ "${UPGRADE_ACTIVE}" == stopping ]]; then
    # A busy task can reject the switch before anything is stopped. If the
    # offline snapshot failed, restart the unchanged executable and database.
    if ! systemctl is-active --quiet armilore.service; then
      systemctl start armilore.service && wait_for_panel "$PANEL_PORT" "${ARMILORE_PREVIOUS_VERSION:-}" || err restore_failed "journalctl -u armilore -n 80"
    fi
  elif [[ "${UPGRADE_ACTIVE}" == 1 ]]; then
    if rollback_upgrade; then restored=1; fi
  fi
  if [[ -n "${UPGRADE_DIR}" && -d "${UPGRADE_DIR}" ]]; then
    rm -f -- "${UPGRADE_DIR}/armilore" "${UPGRADE_DIR}/previous" "${UPGRADE_DIR}/restore"
    rmdir -- "${UPGRADE_DIR}" || true
  fi
  if [[ -n "$CATALOG_STAGE" && -d "$CATALOG_STAGE" ]]; then
    local previous="$CATALOG_STAGE/previous" catalog_dir="$INSTALL_ROOT/panel/appstore"
    if [[ "$CATALOG_COMMITTED" == 0 && -d "$previous" ]]; then
      if [[ -e "$catalog_dir" || -L "$catalog_dir" ]] || ! mv -T -- "$previous" "$catalog_dir"; then
        err store_restore "$previous"
        CATALOG_STAGE=""
      fi
    fi
    if [[ -n "$CATALOG_STAGE" ]]; then rm -rf -- "$CATALOG_STAGE"; fi
  fi
  [[ -n "${TMP_DIR}" && -d "${TMP_DIR}" ]] && rm -rf -- "${TMP_DIR}"
  if [[ $code -ne 0 ]]; then
    echo ""
    err aborted "$INSTALL_STAGE" "$code"
    if [[ "$MODE" != uninstall ]]; then err retained; fi
  fi
  # A web update can report a verified recovery separately from a failed one.
  if [[ -n "${ARMILORE_UPDATE_ID:-}" ]]; then
    if [[ "$restored" == 1 ]]; then exit 42; fi
    if [[ "$code" == 42 ]]; then exit 1; fi
  fi
}

usage() {
  printf 'Armilore Linux v%s\n\n%s\n  sudo bash install.sh [options]\n\n' "$VERSION" "${msg[usage]}"
  printf '  %-24s%s\n' \
    '' "${msg[help_default]}" \
    '--upgrade' "${msg[help_upgrade]}" \
    '--uninstall' "${msg[help_uninstall]}" \
    '--purge' "${msg[help_purge]}" \
    '-y, --yes' "${msg[help_yes]}" \
    '--root <dir>' "${msg[help_root]}" \
    '--port <1-65535>' "${msg[help_port]}" \
    '--locale <tag>' "${msg[help_locale]} ($LOCALES)" \
    '--entrance <slug>' "${msg[help_entrance]}" \
    '--docker-only' "${msg[help_docker_only]}" \
    '--docker' "${msg[help_docker]}" \
    '--no-docker' "${msg[help_skip_docker]}" \
    '--docker-mirror <url>' "${msg[help_docker_mirror]}" \
    '--registry-mirror <url>' "${msg[registry_mirror]}" \
    '--channel stable' "${msg[help_channel]}" \
    '--binary <path>' "${msg[help_binary]}" \
    '--url <url>' "${msg[help_url]}" \
    '--sha256 <hex>' "${msg[help_sha]}" \
    '--appstore <path>' "${msg[help_store]}" \
    '--mirror <prefix>' "${msg[help_mirror]}" \
    '-h, --help' "${msg[help]}"
}

parse_args() {
  local show_help=0 invalid_locale=""
  select_locale "$HOST_LOCALE" || select_locale zh-CN
  if [[ -n "${ARMILORE_LOCALE:-}" ]]; then
    LOCALE_EXPLICIT=1
    select_locale "$ARMILORE_LOCALE" || invalid_locale="$ARMILORE_LOCALE"
  fi
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --upgrade)     MODE="upgrade" ;;
      --uninstall)   MODE="uninstall" ;;
      --purge)       PURGE_DATA=1 ;;
      -y|--yes)      NON_INTERACTIVE=1 ;;
      --docker-only) MODE="docker-only" ;;
      --docker)      INSTALL_DOCKER="y" ;;
      --no-docker)   INSTALL_DOCKER="n" ;;
      -h|--help)     show_help=1 ;;
      --root|--port|--locale|--entrance|--channel|--binary|--url|--sha256|--appstore|--mirror|--docker-mirror|--registry-mirror)
        if [[ -z "${2:-}" || "$2" == --* ]]; then
          err missing "$1"
          exit 2
        fi
        case "$1" in
          --root)     BASE_DIR="$2" ;;
          --port)     PANEL_PORT="$2" ;;
          --locale)
            LOCALE_EXPLICIT=1
            select_locale "$2" || { err bad_locale "$2" "$LOCALES"; exit 2; }
            invalid_locale="" ;;
          --entrance) PANEL_ENTRANCE="$2" ;;
          --channel)  [[ "$2" == stable ]] || { err bad_channel "$1"; exit 2; }; CHANNEL="$2" ;;
          --binary)   BIN_SOURCE="$2" ;;
          --url)      BIN_URL="$2" ;;
          --sha256)   BIN_SHA256="$2" ;;
          --appstore) APPSTORE_SOURCE="$2" ;;
          --mirror)   MIRROR_PREFIX="$2" ;;
          --docker-mirror) DOCKER_MIRROR="$2" ;;
          --registry-mirror) REGISTRY_MIRROR="$2" ;;
        esac
        shift ;;
      *) err bad_option "$1"; exit 2 ;;
    esac
    shift
  done
  if [[ -n "$invalid_locale" ]]; then
    err bad_locale "$invalid_locale" "$LOCALES"
    exit 2
  fi
  case "$CHANNEL" in
    ''|stable) ;;
    *) err bad_channel ARMILORE_CHANNEL; exit 2 ;;
  esac
  if [[ "$show_help" == 1 ]]; then
    usage
    exit 0
  fi
  if [[ -n "$REGISTRY_MIRROR" ]]; then
    if [[ "$MODE" == docker-only ]]; then
      err registry_requires_panel
      exit 2
    fi
    if [[ "$MODE" != install || "$INSTALL_DOCKER" =~ ^[Nn]$ ]]; then
      err bad_option "--registry-mirror"
      exit 2
    fi
    INSTALL_DOCKER=y
  fi
}

print_banner() {
  cat <<EOF
${C_BLUE}${C_BOLD}
    ___                    _ __
   /   |  _________ ___   (_) /___  ________
  / /| | / ___/ __ \`__ \ / / / __ \/ ___/ _ \\
 / ___ |/ /  / / / / / // / / /_/ / /  /  __/
/_/  |_/_/  /_/ /_/ /_//_/_/\____/_/   \___/
${C_RESET}${C_DIM}  Armilore · Linux · Rust · v${VERSION}${C_RESET}

EOF
}

# A readable /dev/tty can exist even when the process has no controlling terminal.
has_tty() {
  [[ -t 0 ]] || ( : </dev/tty ) 2>/dev/null
}

# Safe prompt that works even when piped via `curl ... | bash`
prompt_read() {
  local prompt="$1" default="$2" varname="$3" value=""
  if [[ "${NON_INTERACTIVE}" -eq 1 ]]; then
    printf -v "${varname}" '%s' "${default}"
    return 0
  fi
  if [[ -t 0 ]]; then
    read -r -p "${prompt}" value || true
  elif has_tty; then
    read -r -p "${prompt}" value </dev/tty || true
  else
    value=""
  fi
  if [[ -z "${value}" ]]; then
    value="${default}"
  fi
  printf -v "${varname}" '%s' "${value}"
}

prompt_locale() {
  (( NON_INTERACTIVE == 0 && LOCALE_EXPLICIT == 0 )) || return 0
  has_tty || return 0
  local -a tags=(zh-CN zh-TW en ja ko de fr ru vi)
  local -a names=('简体中文' '繁體中文' 'English' '日本語' '한국어' 'Deutsch' 'Français' 'Русский' 'Tiếng Việt')
  local i choice default=1
  printf '%s\n' '请选择语言 / Choose a language'
  for i in "${!tags[@]}"; do
    printf '  %d. %s (%s)\n' "$((i + 1))" "${names[i]}" "${tags[i]}"
    if [[ ${tags[i]} == "$PANEL_LOCALE" ]]; then default=$((i + 1)); fi
  done
  while true; do
    prompt_read "1–9 [$default] " "$default" choice
    if [[ $choice =~ ^[1-9]$ ]]; then
      select_locale "${tags[choice - 1]}"
      return
    fi
    printf '%s\n' "${msg[locale_invalid]}" >&2
  done
}

# The terminal may be separate from stdin when the script is piped to bash.
prompt_password() {
  local value=""
  if [[ -t 0 ]]; then
    IFS= read -rs -p "${msg[$1]} " value || return 1
  else
    IFS= read -rs -p "${msg[$1]} " value </dev/tty || return 1
  fi
  printf '\n' >&2
  printf -v "$2" '%s' "$value"
}

collect_admin() {
  if [[ "$NON_INTERACTIVE" == 1 ]] || ! has_tty; then
    return 0
  fi
  local default_user confirmation="" chars
  default_user="$(random_alnum 12)"
  while true; do
    prompt_read "${msg[ask_admin]} [$default_user] " "$default_user" initial_user
    # LC_ALL=C keeps the byte limit consistent with Rust. Count UTF-8
    # leading bytes for the character minimum even on minimal installations.
    chars="$(printf '%s' "$initial_user" | tr -d '\200-\277' | wc -c)"
    if (( chars >= 3 && ${#initial_user} <= 100 )) && [[ ! "$initial_user" =~ [[:cntrl:]] ]]; then
      break
    fi
    warn invalid_admin
  done
  while true; do
    prompt_password ask_password initial_secret
    [[ -z "$initial_secret" ]] && break
    chars="$(printf '%s' "$initial_secret" | tr -d '\200-\277' | wc -c)"
    if (( chars < 12 || ${#initial_secret} > 256 )) || [[ ! "$initial_secret" =~ [^[:space:]] ]]; then
      warn invalid_password
      continue
    fi
    prompt_password confirm_password confirmation
    [[ "$confirmation" == "$initial_secret" ]] && break
    warn password_mismatch
  done
}

# ---------- Privilege & Modern Linux OS Gate ----------
require_root() {
  INSTALL_STAGE="privilege-check"
  if [[ "${EUID}" -eq 0 ]]; then
    return 0
  fi
  if command -v sudo >/dev/null 2>&1; then
    warn sudo "$(id -un)"
    # A script piped to `bash` has no reusable path in $0. In that case the
    # caller must invoke `sudo bash` from the start, otherwise sudo would run
    # an empty shell instead of the installer that was read from stdin.
    local script="${BASH_SOURCE[0]:-}"
    if [[ -f "${script}" && -r "${script}" ]]; then
      exec sudo -E bash -- "${script}" --locale "$PANEL_LOCALE" "$@"
    fi
  fi
  err root_required
  exit 1
}

armilore_package_manager() {
  [[ $2 =~ ^[0-9]+(\.[0-9]+)*$ ]] || return 1
  case "$1:$2." in
    debian:12.*|debian:13.*|ubuntu:22.04.*|ubuntu:24.04.*|ubuntu:26.04.*) echo apt ;;
    rocky:9.*|rocky:10.*|almalinux:9.*|almalinux:10.*|opencloudos:9.*) echo dnf ;;
    *) return 1 ;;
  esac
}

detect_os_and_arch() {
  INSTALL_STAGE="os-check"
  case "$(uname -m)" in
    x86_64|amd64)  ARCH="amd64" ;;
    aarch64|arm64) ARCH="arm64" ;;
    *) err cpu "$(uname -m)"; exit 1 ;;
  esac

  if [[ ! -d /run/systemd/system ]] || ! command -v systemctl >/dev/null 2>&1; then
    err systemd
    exit 1
  fi

  if [[ ! -r /etc/os-release ]]; then
    err os_release
    exit 1
  fi

  OS_ID="$(awk -F= '$1=="ID"{gsub(/"|\x27/,"",$2); print tolower($2); exit}' /etc/os-release)"
  OS_VERSION="$(awk -F= '$1=="VERSION_ID"{gsub(/"|\x27/,"",$2); print $2; exit}' /etc/os-release)"
  OS_PRETTY="$(awk -F= '$1=="PRETTY_NAME"{gsub(/"|\x27/,"",$2); print $2; exit}' /etc/os-release)"
  [[ -z "${OS_PRETTY}" ]] && OS_PRETTY="${OS_ID} ${OS_VERSION}"

  PKG_FAMILY="$(armilore_package_manager "$OS_ID" "$OS_VERSION")" || {
    err unsupported "$OS_PRETTY"
    err supported "$SUPPORTED_SYSTEMS"
    exit 1
  }

  ok system_ok "$OS_PRETTY | linux/$ARCH | $PKG_FAMILY"
}

# ---------- Base Dependencies ----------
ensure_base_deps() {
  INSTALL_STAGE="base-deps"
  local tool network=iproute2 processes=procps
  local -a missing=()
  if [[ $PKG_FAMILY == dnf ]]; then
    network=iproute
    processes=procps-ng
  fi
  for tool in curl tar gzip openssl git; do
    command -v "$tool" >/dev/null || missing+=("$tool")
  done
  { command -v ss >/dev/null && command -v ip >/dev/null; } || missing+=("$network")
  command -v ps >/dev/null || missing+=("$processes")
  if (( ${#missing[@]} == 0 )); then
    ok deps_ready "curl / tar / gzip / openssl / git / ss / ps"
    return 0
  fi

  info deps_install "$PKG_FAMILY" "${missing[*]}"
  if [[ $PKG_FAMILY == apt ]]; then
    apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends ca-certificates "${missing[@]}"
  else
    dnf install -y -q ca-certificates "${missing[@]}"
  fi
  ok deps_done
}

# ---------- Network & Utility Helpers ----------
random_alnum() {
  local len="${1:-12}"
  local result="" part
  while (( ${#result} < len )); do
    part="$(openssl rand -base64 48 | LC_ALL=C tr -dc 'A-HJ-NP-Za-km-z2-9')" || return 1
    result+="${part}"
  done
  printf '%s' "${result:0:len}"
}

port_in_use() {
  local listeners
  listeners="$(ss -Hlnt "sport = :$1")" || { err port_check; exit 1; }
  [[ -n "$listeners" ]]
}

pick_free_port() {
  # One socket snapshot, then scan from a random point across 10000–29999.
  local start=$(( RANDOM << 15 | RANDOM ))
  ss -Hlnt | awk -v start="$start" -v count=20000 '
    { sub(/^.*:/, "", $4); used[$4] = 1 }
    END {
      for (i = 0; i < count; ++i) {
        port = 10000 + (start + i) % count
        if (!(port in used)) { print port; exit 0 }
      }
      exit 1
    }'
}

# Accept only IP literals. This runs before dependency installation and the
# result is later used in a curl argument, a login URL and panel.json.
valid_ipv4() {
  local octet
  local -a octets
  [[ $1 =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || return 1
  IFS=. read -r -a octets <<< "$1"
  for octet in "${octets[@]}"; do
    [[ $octet == 0 || $octet != 0* ]] && (( 10#$octet <= 255 )) || return 1
  done
}

host_ip() {
  local ip="${1,,}" left right tail a b c d part expanded=""
  local -a words=() suffix=()
  [[ -n $ip && ${#ip} -le 45 && $ip != *[!0-9a-f:.]* ]] || return 1
  if [[ $ip == *:* ]]; then
    if [[ $ip == *.* ]]; then
      tail="${ip##*:}"
      valid_ipv4 "$tail" || return 1
      IFS=. read -r a b c d <<< "$tail"
      printf -v ip '%s:%x:%x' "${ip%:*}" "$((a * 256 + b))" "$((c * 256 + d))"
    fi
    if [[ $ip == *::* ]]; then
      left="${ip%%::*}" right="${ip#*::}"
      [[ $left != :* && $left != *: && $right != :* && $right != *: && $right != *::* ]] || return 1
      IFS=: read -r -a words <<< "$left"
      IFS=: read -r -a suffix <<< "$right"
      (( ${#words[@]} + ${#suffix[@]} < 8 )) || return 1
      while (( ${#words[@]} + ${#suffix[@]} < 8 )); do words+=(0); done
      words+=("${suffix[@]}")
    else
      [[ $ip != :* && $ip != *: ]] || return 1
      IFS=: read -r -a words <<< "$ip"
      (( ${#words[@]} == 8 )) || return 1
    fi
    for part in "${words[@]}"; do
      [[ $part =~ ^[0-9a-f]{1,4}$ ]] || return 1
      printf -v expanded '%s%04x' "$expanded" "$((16#$part))"
    done
    [[ ! $expanded =~ ^0{31}[01]$ ]] || return 1
    if [[ $expanded != 00000000000000000000ffff* ]]; then
      printf '%s\n' "$ip"
      return 0
    fi
    # Apply IPv4 rules to IPv4-mapped IPv6 literals too.
    printf -v ip '%d.%d.%d.%d' "0x${expanded:24:2}" "0x${expanded:26:2}" \
      "0x${expanded:28:2}" "0x${expanded:30:2}"
  fi
  valid_ipv4 "$ip" && [[ $ip != 127.* && $ip != 0.0.0.0 ]] || return 1
  printf '%s\n' "$ip"
}

ssh_target_ip() {
  local target
  read -r _ _ target _ <<< "${SSH_CONNECTION:-}"
  if [[ $target == \[*\] ]]; then target="${target:1:-1}"; fi
  host_ip "$target"
}

private_ip() {
  local a b
  if [[ $1 == *:* ]]; then
    [[ $1 == f[cd]??:* || $1 == fe[89ab]?:* ]]
  else
    IFS=. read -r a b _ <<< "$1"
    (( a == 10 || (a == 172 && b >= 16 && b <= 31) || (a == 192 && b == 168) ||
       (a == 100 && b >= 64 && b <= 127) || (a == 169 && b == 254) ))
  fi
}

outbound_ip() {
  local family="$1" dest source route_family
  for dest in 8.8.8.8 1.1.1.1 2001:4860:4860::8888; do
    route_family=-4
    if [[ $dest == *:* ]]; then route_family=-6; fi
    if [[ -n $family && $family != "$route_family" ]]; then continue; fi
    source="$(ip "$route_family" route get "$dest" 2>/dev/null | awk '
      / dev (docker|br-|veth|virbr|cni|flannel|cali|podman|incus|lxd|tun|tap|wg|tailscale|zt)/ {next}
      { for (i=1; i<NF; i++) if ($i=="src") {print $(i+1); exit} }
    ')" || continue
    if host_ip "$source"; then return 0; fi
  done
  while read -r source; do
    if host_ip "$source"; then return 0; fi
  done < <(ip ${family:+"$family"} -o addr show scope global 2>/dev/null | awk '
    $2 !~ /^(docker|br-|veth|virbr|cni|flannel|cali|podman|incus|lxd|tun|tap|wg|tailscale|zt)/ {
      sub(/\/.*/, "", $4); print $4
    }')
  return 1
}

probe_public_ip() {
  local family="$1" url response ip
  shift
  for url in https://api64.ipify.org https://ifconfig.me/ip; do
    response="$(curl --disable "$family" --noproxy '*' "$@" -fsSm 4 "$url" 2>/dev/null)" || continue
    ip="$(host_ip "$response")" || continue
    if [[ $family == -4 && $ip == *:* || $family == -6 && $ip != *:* ]]; then continue; fi
    if private_ip "$ip"; then continue; fi
    printf '%s\n' "$ip"
    return 0
  done
  return 1
}

detect_host_addresses() {
  if (( ADDRESSES_DETECTED )); then return 0; fi
  ADDRESSES_DETECTED=1
  local family="" target="$SSH_TARGET_IP"
  # On upgrades the existing listener determines which addresses are usable.
  case "$PROBE_ORIGIN" in
    *'://127.0.0.1:'*) family=-4 ;;
    *'://[::1]:'*) family=-6 ;;
  esac
  if [[ $family == -4 && $target == *:* || $family == -6 && $target != *:* ]]; then target=""; fi
  if [[ -n $target ]] && ! private_ip "$target"; then
    PUBLIC_IP="$target"
  else
    LOCAL_IP="${target:-$(outbound_ip "$family" || true)}"
    if [[ $LOCAL_IP == *:* ]]; then family=-6; fi
    family="${family:--4}"
    if [[ -n $LOCAL_IP ]]; then
      PUBLIC_IP="$(probe_public_ip "$family" --interface "$LOCAL_IP")" || PUBLIC_IP=""
    fi
    if [[ -z $PUBLIC_IP ]]; then
      PUBLIC_IP="$(probe_public_ip "$family")" || PUBLIC_IP=""
    fi
    if [[ -n $LOCAL_IP ]] && ! private_ip "$LOCAL_IP"; then
      PUBLIC_IP="${PUBLIC_IP:-$LOCAL_IP}"
      LOCAL_IP=""
    fi
  fi
  PANEL_SYSTEM_IP="${PUBLIC_IP:-$LOCAL_IP}"
}

show_login_addresses() {
  if [[ "$LOGIN_ORIGIN" != *'<host>'* ]]; then
    show_value login "$LOGIN_ORIGIN/$PANEL_ENTRANCE/"
    return 0
  fi
  detect_host_addresses
  local public_ip="$PUBLIC_IP" local_ip="$LOCAL_IP"
  if [[ $public_ip == *:* ]]; then public_ip="[$public_ip]"; fi
  if [[ $local_ip == *:* ]]; then local_ip="[$local_ip]"; fi
  if [[ -n "$public_ip" ]]; then
    show_value public "${LOGIN_ORIGIN/'<host>'/$public_ip}/$PANEL_ENTRANCE/"
  fi
  if [[ -n "$local_ip" && "$local_ip" != "$public_ip" ]]; then
    show_value private "${LOGIN_ORIGIN/'<host>'/$local_ip}/$PANEL_ENTRANCE/"
  elif [[ -z "$public_ip" ]]; then
    show_value login "$PROBE_ORIGIN/$PANEL_ENTRANCE/"
  fi
}

validate_install_root() {
  INSTALL_ROOT="${INSTALL_ROOT%/}"
  if [[ "$INSTALL_ROOT" != /* || "$INSTALL_ROOT" =~ ^/+$ || "$INSTALL_ROOT" =~ [[:cntrl:]] ||
        "$INSTALL_ROOT" =~ (^|/)\.{1,2}(/|$) || "$INSTALL_ROOT" == *' ' || "$INSTALL_ROOT" == *'\' ||
        ( "$MODE" == install && ! "$INSTALL_ROOT" =~ ^/[a-zA-Z0-9._/-]+$ ) ]]; then
    err invalid_root
    exit 2
  fi
}

detect_existing_root() {
  local found=""
  if [[ -f /etc/systemd/system/armilore.service ]]; then
    found="$(awk '/^WorkingDirectory=/{sub(/^WorkingDirectory=/,""); print; exit}' /etc/systemd/system/armilore.service)"
    if [[ "$found" == \"*\" ]]; then found="${found:1:-1}"; fi
    found="${found//%%/%}"
  fi
  if [[ -z "$INSTALL_ROOT" && -n "$BASE_DIR" ]]; then
    INSTALL_ROOT="${BASE_DIR%/}/armilore"
  fi
  INSTALL_ROOT="${INSTALL_ROOT:-${found:-/opt/armilore}}"
  validate_install_root
  if [[ -n "$found" && "$found" != "$INSTALL_ROOT" && ! "$found" -ef "$INSTALL_ROOT" ]]; then
    err other_root "$found"
    exit 2
  fi
}

load_panel_probe() {
  local details
  details="$("$1" internal-upgrade --root "$INSTALL_ROOT")" || return 1
  read -r PANEL_PORT PANEL_ENTRANCE PROBE_ORIGIN PROBE_HOST LOGIN_ORIGIN <<< "$details"
  [[ "$PANEL_PORT" =~ ^[0-9]{1,5}$ && "$PANEL_ENTRANCE" =~ ^[A-Za-z0-9_-]+$ && -n "$PROBE_HOST" && -n "$LOGIN_ORIGIN" ]]
}

verify_elf_binary() {
  local path="$1"
  if [[ ! -s "${path}" ]]; then
    err empty_binary "$path"
    exit 1
  fi
  local magic
  magic="$(od -An -tx1 -N4 "${path}" 2>/dev/null | tr -d ' \n')"
  if [[ "${magic}" != "7f454c46" ]]; then
    err invalid_binary "$path"
    exit 1
  fi
}

verify_binary_identity() {
  local path="$1" output="" expected="${ARMILORE_UPDATE_VERSION:-$VERSION}"
  if ! output="$(timeout -- 5s "$path" --version)" || [[ "$output" != "armilore $expected" ]]; then
    err invalid_binary "${path}"
    exit 1
  fi
  if [[ -n "${ARMILORE_UPDATE_ID:-}" ]]; then
    local build="stable #$ARMILORE_UPDATE_BUILD ${ARMILORE_UPDATE_COMMIT:0:12}"
    if ! output="$(timeout -- 5s "$path" version)" ||
       [[ "$output" != *$'\n'"$build "* ]]; then
      err invalid_binary "$path"
      exit 1
    fi
  fi
}

verify_sha256_if_available() {
  local file="$1" expected="${2:-}"
  if [[ -z "${expected}" ]]; then
    return 0
  fi
  local actual
  actual="$(sha256sum < "${file}" | awk '{print tolower($1)}')"
  expected="$(printf '%s' "${expected}" | tr '[:upper:]' '[:lower:]' | awk '{print $1}')"
  if [[ "${actual}" != "${expected}" ]]; then
    err hash_failed
    err expected "$expected"
    err actual "$actual"
    exit 1
  fi
  ok hash_ok "${actual:0:16}..."
}

apply_mirror() {
  local url="$1"
  if [[ -n "${MIRROR_PREFIX}" ]]; then
    printf '%s/%s' "${MIRROR_PREFIX%/}" "${url}"
  else
    printf '%s' "${url}"
  fi
}

# ---------- Auto-discover Sibling Offline Package Assets ----------
discover_local_assets() {
  # Piped scripts have no sibling files. Do not pick up arbitrary files in cwd.
  if [[ -z "${BASH_SOURCE[0]:-}" || ! -f "${BASH_SOURCE[0]}" ]]; then return 0; fi
  local cand
  if [[ -z "${BIN_SOURCE}" && -z "${BIN_URL}" && -z "${CHANNEL}" ]]; then
    for cand in \
      "${SCRIPT_DIR}/armilore-linux-${ARCH}" \
      "${SCRIPT_DIR}/armilore" \
      "${SCRIPT_DIR}/bin/armilore-linux-${ARCH}"; do
      if [[ -f "${cand}" ]]; then
        BIN_SOURCE="${cand}"
        break
      fi
    done
  fi

  if [[ -z "${BIN_SHA256}" && -n "${BIN_SOURCE}" ]]; then
    if [[ -f "${BIN_SOURCE}.sha256" ]]; then
      BIN_SHA256="$(awk '{print $1; exit}' "${BIN_SOURCE}.sha256")"
    elif [[ -f "${SCRIPT_DIR}/SHA256SUMS.txt" ]]; then
      local bn
      bn="$(basename "${BIN_SOURCE}")"
      BIN_SHA256="$(awk -v f="${bn}" '$2 == f || $2 == ("*" f) {print $1; exit}' "${SCRIPT_DIR}/SHA256SUMS.txt")"
    fi
  fi

  if [[ -z "${APPSTORE_SOURCE}" ]]; then
    for cand in \
      "${SCRIPT_DIR}/store.tar.gz" \
      "${SCRIPT_DIR}/appstore.tar.gz" \
      "${SCRIPT_DIR}/appstore"; do
      if [[ -e "${cand}" ]]; then
        APPSTORE_SOURCE="${cand}"
        break
      fi
    done
  fi
}

# ---------- Interactive Options ----------
require_clean_host() {
  local executable path
  local -a conflicts=()
  for executable in nginx openresty apache2 httpd caddy mysqld mariadbd postgres redis-server php-fpm; do
    if command -v "$executable" >/dev/null 2>&1; then conflicts+=("$executable"); fi
  done
  for path in /usr/sbin/php-fpm[0-9]* /usr/lib/postgresql/*/bin/postgres /usr/pgsql-*/bin/postgres /www/server/panel /usr/local/openresty/nginx/sbin/nginx /usr/local/bin/1pctl; do
    if [[ -e "$path" ]]; then conflicts+=("$path"); fi
  done
  if (( ${#conflicts[@]} )); then
    err conflict "${conflicts[*]}"
    exit 1
  fi
}

validate_docker_mirror() {
  DOCKER_MIRROR="${DOCKER_MIRROR%/}"
  [[ -z "$DOCKER_MIRROR" ]] && return 0
  if [[ ! "$DOCKER_MIRROR" =~ ^https://[[:alnum:].-]+(:[0-9]+)?(/[[:alnum:]._~%+/-]*)?$ ]]; then
    err invalid_mirror
    exit 2
  fi
  if [[ "$PKG_FAMILY" != apt && "$DOCKER_MIRROR" != *.repo ]]; then
    DOCKER_MIRROR+="/docker-ce.repo"
  fi
}

collect_port() {
  local default_port fixed=0
  if [[ -n "$PANEL_PORT" || -v ARMILORE_PORT ]]; then fixed=1; fi
  while true; do
    if (( ! fixed )); then
      default_port="$(pick_free_port)" || { err port_check; exit 1; }
      prompt_read "${msg[port]} (1–65535) [$default_port] " "$default_port" PANEL_PORT
    fi
    if ! [[ "$PANEL_PORT" =~ ^[0-9]{1,5}$ ]] || (( 10#$PANEL_PORT < 1 || 10#$PANEL_PORT > 65535 )); then
      err invalid_port "$PANEL_PORT"
    else
      PANEL_PORT=$((10#$PANEL_PORT))
      if ! port_in_use "$PANEL_PORT"; then return 0; fi
      err busy_port "$PANEL_PORT"
    fi
    if (( NON_INTERACTIVE || fixed )); then exit 1; fi
  done
}

collect_entrance() {
  # Keep new installations consistent with config::valid_entrance.
  local reserved='^(api|assets|login|apps|monitor|websites|runtimes|certificates|databases|containers|files|terminal|schedules|firewall|system|nodes|backups|tasks|logs|mcp|settings)$'
  local default_entrance fixed=0
  if [[ -n "$PANEL_ENTRANCE" || -v ARMILORE_ENTRANCE ]]; then
    fixed=1
  else
    default_entrance="$(random_alnum 12)"
  fi
  while true; do
    if (( ! fixed )); then
      prompt_read "${msg[entrance]} [$default_entrance] " "$default_entrance" PANEL_ENTRANCE
    fi
    PANEL_ENTRANCE="${PANEL_ENTRANCE#/}"
    PANEL_ENTRANCE="${PANEL_ENTRANCE%/}"
    if [[ "$PANEL_ENTRANCE" =~ ^[A-Za-z0-9_-]{6,64}$ && ! "${PANEL_ENTRANCE,,}" =~ $reserved ]]; then
      return 0
    fi
    err invalid_entrance
    if (( NON_INTERACTIVE || fixed )); then exit 1; fi
  done
}

collect_options() {
  INSTALL_STAGE="prompt"
  local default_base="${BASE_DIR:-/opt}"

  if [[ -z "${INSTALL_ROOT}" && ! -f /etc/systemd/system/armilore.service ]]; then
    prompt_read "${msg[base]} [$default_base] " "$default_base" BASE_DIR
    BASE_DIR="${BASE_DIR%/}"
    INSTALL_ROOT="${BASE_DIR}/armilore"
  fi
  detect_existing_root

  if [[ -f "${INSTALL_ROOT}/panel/conf/panel.json" && "${MODE}" == "install" ]]; then
    warn exists "$INSTALL_ROOT"
    local switch_upg=""
    prompt_read "${msg[ask_upgrade]} [Y/n] " "Y" switch_upg
    if [[ "${switch_upg}" =~ ^[Yy]$ ]]; then
      MODE="upgrade"
      return 0
    fi
    err no_changes
    exit 1
  fi

  require_clean_host
  collect_port
  collect_entrance
  collect_admin

  if [[ -z "${INSTALL_DOCKER}" ]]; then
    if command -v docker >/dev/null 2>&1 && docker compose version --short >/dev/null 2>&1; then
      INSTALL_DOCKER="n"
    else
      prompt_read "${msg[ask_docker]} [y/N] " "n" INSTALL_DOCKER
    fi
  fi
  if [[ "${INSTALL_DOCKER}" =~ ^[Yy]$ ]] && ! command -v docker >/dev/null 2>&1; then
    if [[ -z "$DOCKER_MIRROR" ]]; then
      prompt_read "${msg[help_docker_mirror]} " "" DOCKER_MIRROR
    fi
    if [[ -z "$REGISTRY_MIRROR" ]]; then
      prompt_read "${msg[registry_mirror]} " "" REGISTRY_MIRROR
    fi
  fi
  validate_docker_mirror
  if [[ -n "$REGISTRY_MIRROR" && ! "$REGISTRY_MIRROR" =~ ^https://[[:alnum:].-]+(:[0-9]{1,5})?/?$ ]]; then
    err invalid_registry
    exit 2
  fi

  echo ""
  printf '%s%s%s\n' "$C_BOLD" "${msg[review]}" "$C_RESET"
  show_value distribution "$OS_PRETTY"
  show_value architecture "linux/$ARCH ($PKG_FAMILY)"
  show_value path "$INSTALL_ROOT"
  show_value port "$PANEL_PORT (${msg[tls]})"
  show_value entrance "/$PANEL_ENTRANCE/"
  [[ -n "$initial_user" ]] && show_value admin "$initial_user"
  show_value help_locale "$PANEL_LOCALE"
  if [[ -n "${BIN_SOURCE}" ]]; then
    show_value source "${msg[local]} ($BIN_SOURCE)"
  elif [[ -n "${BIN_URL}" ]]; then
    show_value source "${msg[custom]} ($BIN_URL)"
  else
    show_value source "GitHub Release ($REPO)"
  fi
  [[ "${INSTALL_DOCKER}" =~ ^[Yy]$ && -n "${DOCKER_MIRROR}" ]] && show_value source "Docker · $DOCKER_MIRROR"
  [[ -n "$REGISTRY_MIRROR" ]] && show_value source "Docker Hub · $REGISTRY_MIRROR"
  echo ""

  local confirm=""
  prompt_read "${msg[ask_install]} [Y/n] " "Y" confirm
  if [[ ! "${confirm}" =~ ^[Yy]$ ]]; then
    info cancelled
    exit 0
  fi
}

# Stage repository files next to their destinations so installation failures
# and signals can restore the exact previous repository before a fallback.
stage_docker_source() {
  local path="$1" source="$2" stage
  [[ ! -L "$path" && ( ! -e "$path" || -f "$path" ) ]] || return 1
  stage="$(mktemp -d -- "${path%/*}/.armilore-docker.XXXXXXXX")" || return 1
  DOCKER_FILE_PATHS+=("$path")
  DOCKER_FILE_STAGES+=("$stage")
  if [[ -e "$path" || -L "$path" ]]; then
    cp -a -- "$path" "$stage/previous" || return 1
  fi
  install -m 0644 -- "$source" "$stage/new" || return 1
  touch "$stage/ready" || return 1
  mv -fT -- "$stage/new" "$path"
}

finish_docker_sources() {
  local ok="$1" i path stage failed=0
  for ((i=${#DOCKER_FILE_PATHS[@]}-1; i>=0; i--)); do
    path="${DOCKER_FILE_PATHS[i]}"
    stage="${DOCKER_FILE_STAGES[i]}"
    if [[ "$ok" == 0 && -f "$stage/ready" ]]; then
      if [[ -e "$stage/previous" || -L "$stage/previous" ]]; then
        if ! mv -fT -- "$stage/previous" "$path"; then
          err source_restore "$path" "$stage"
          failed=1
          continue
        fi
      elif ! rm -f -- "$path"; then
        failed=1
        continue
      fi
    fi
    rm -rf -- "$stage"
  done
  DOCKER_FILE_STAGES=()
  DOCKER_FILE_PATHS=()
  return "$failed"
}

docker_ce_apt() {
  local mirror="${DOCKER_MIRROR:-https://download.docker.com/linux/$OS_ID}" codename
  codename="$(awk -F= '$1=="VERSION_CODENAME"{gsub(/"|\x27/,"",$2); print $2; exit}' /etc/os-release)"
  [[ -n "$codename" ]] || return 1
  install -m 0755 -d /etc/apt/keyrings /etc/apt/sources.list.d || return 1
  curl --proto '=https' --proto-redir '=https' -fsSL --connect-timeout 15 --max-time 90 \
    "$mirror/gpg" -o "$TMP_DIR/docker.asc" || return 1
  grep -q '^-----BEGIN PGP PUBLIC KEY BLOCK-----' "$TMP_DIR/docker.asc" || return 1
  printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] %s %s stable\n' \
    "$(dpkg --print-architecture)" "$mirror" "$codename" >"$TMP_DIR/docker.list" || return 1
  stage_docker_source /etc/apt/keyrings/docker.asc "$TMP_DIR/docker.asc" &&
    stage_docker_source /etc/apt/sources.list.d/docker.list "$TMP_DIR/docker.list" &&
    apt-get update -qq &&
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-compose-plugin
}

docker_ce_rpm() {
  local url="https://download.docker.com/linux/rhel/docker-ce.repo" release="${OS_VERSION%%.*}"
  if [[ "$OS_ID" == opencloudos ]]; then
    if [[ -z "$DOCKER_MIRROR" ]] && dnf install -y -q docker-ce docker-ce-cli containerd.io docker-compose-plugin >/dev/null 2>&1; then
      return 0
    fi
    url="https://mirrors.cloud.tencent.com/docker-ce/linux/rhel/docker-ce.repo"
  fi
  local repo="$TMP_DIR/docker-ce.repo"
  curl --proto '=https' --proto-redir '=https' -fsSL --connect-timeout 15 --max-time 90 \
    "${DOCKER_MIRROR:-$url}" -o "$repo" || return 1
  grep -q '^\[docker-ce-stable\]' "$repo" || return 1
  sed -i 's/\$releasever/'"$release"'/g' "$repo" || return 1
  stage_docker_source /etc/yum.repos.d/docker-ce.repo "$repo" &&
    dnf install -y -q docker-ce docker-ce-cli containerd.io docker-compose-plugin
}

install_docker_engine() {
  info docker_install "$OS_PRETTY"
  local docker_ok=0
  if [[ -z "$TMP_DIR" ]]; then TMP_DIR="$(mktemp -d)" || return 1; fi
  if [[ "$PKG_FAMILY" == apt ]]; then
    if docker_ce_apt; then docker_ok=1; fi
  elif docker_ce_rpm; then
    docker_ok=1
  fi
  finish_docker_sources "$docker_ok" || exit 1
  if [[ "$docker_ok" == 0 ]]; then
    if [[ "$PKG_FAMILY" == apt ]]; then
      warn docker_fallback
      if apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker.io; then
        docker_ok=1
      fi
    elif [[ "$OS_ID" == opencloudos ]] && dnf install -y -q docker; then
      docker_ok=1
    fi
  fi

  [[ "$docker_ok" == 1 ]] && command -v docker >/dev/null
}

ensure_compose_plugin() {
  docker compose version --short >/dev/null 2>&1 && return 0
  if [[ "$PKG_FAMILY" == apt ]]; then
    local package candidate
    apt-get update -qq || return 1
    for package in docker-compose-plugin docker-compose-v2 docker-compose; do
      candidate="$(apt-cache policy "$package" | awk '$1 == "Candidate:" {print $2}')"
      [[ -n "$candidate" && "$candidate" != "(none)" ]] || continue
      dpkg --compare-versions "${candidate#*:}" ge 2 || continue
      DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-remove "$package" || continue
      docker compose version --short >/dev/null 2>&1 && return 0
    done
    return 1
  fi
  dnf install -y -q docker-compose-plugin && docker compose version --short >/dev/null 2>&1
}

install_docker_if_needed() {
  INSTALL_STAGE="docker"
  local new_engine=0
  if command -v docker >/dev/null 2>&1; then
    ok docker_detected "$(docker --version 2>/dev/null | awk '{print $3}' | tr -d ',')"
  else
    new_engine=1
  fi
  [[ "$INSTALL_DOCKER" =~ ^[Yy]$ ]] || return 0

  if [[ "$new_engine" == 1 ]] && ! install_docker_engine; then
    if [[ "$MODE" == docker-only ]]; then err docker_failed; return 1; fi
    warn docker_skipped
    return 0
  fi
  if [[ "$new_engine" == 1 ]] || ! docker info >/dev/null 2>&1; then
    if ! systemctl enable --now docker; then
      if [[ "$MODE" == docker-only ]]; then err docker_start; return 1; fi
      warn docker_wait
      return 0
    fi
    if ! docker info >/dev/null 2>&1; then
      if [[ "$MODE" == docker-only ]]; then err docker_unavailable; return 1; fi
      warn docker_wait
      return 0
    fi
  fi
  ok docker_ok
  if ! ensure_compose_plugin; then
    if [[ "$MODE" == docker-only ]]; then err compose; return 1; fi
    warn compose
  fi
}

# ---------- Fetch & Stage Binary ----------
stage_binary() {
  INSTALL_STAGE="binary"
  if [[ -z "$TMP_DIR" ]]; then TMP_DIR="$(mktemp -d)"; fi
  STAGED_BIN="${TMP_DIR}/armilore"
  if [[ -n "${ARMILORE_UPDATE_ID:-}" ]]; then
    STAGED_BIN="${ARMILORE_UPDATE_DOWNLOAD:?}"
  fi

  if [[ -n "${BIN_SOURCE}" ]]; then
    if [[ ! -f "${BIN_SOURCE}" ]]; then
      err empty_binary "$BIN_SOURCE"
      exit 1
    fi
    show_value local "$BIN_SOURCE"
    STAGED_BIN="$BIN_SOURCE"
  else
    local url base
    if [[ -n "${BIN_URL}" ]]; then
      url="$(apply_mirror "$BIN_URL")"
    else
      CHANNEL=stable
      base="https://github.com/${REPO}/releases/latest/download"
      info channel "$CHANNEL"
      url="$(apply_mirror "$base/armilore-linux-${ARCH}")"
    fi
    info downloading "linux/$ARCH"
    local -a progress=(--progress-bar)
    if [[ -n "${ARMILORE_UPDATE_ID:-}" ]]; then progress=(--silent); fi
    if ! curl --proto '=https' --proto-redir '=https' -fSL "${progress[@]}" --retry 3 --connect-timeout 15 --max-time 600 -o "${STAGED_BIN}" "${url}"; then
      err download_failed "$url"
      err offline "armilore-linux-${ARCH}"
      exit 1
    fi
    if [[ -z "${BIN_SHA256}" && -z "${BIN_URL}" ]]; then
      local sums_url
      sums_url="$(apply_mirror "$base/SHA256SUMS.txt")"
      if ! curl --proto '=https' --proto-redir '=https' -fsSL --retry 3 --connect-timeout 10 -o "${TMP_DIR}/SHA256SUMS.txt" "${sums_url}"; then
        err checksum_unavailable "$CHANNEL"
        exit 1
      fi
      BIN_SHA256="$(awk -v f="armilore-linux-${ARCH}" '$2 == f || $2 == ("*" f) {print $1}' "${TMP_DIR}/SHA256SUMS.txt")"
      [[ "$BIN_SHA256" =~ ^[[:xdigit:]]{64}$ ]] || { err checksum_invalid; exit 1; }
    fi
  fi

  verify_elf_binary "${STAGED_BIN}"
}

# Execute only after checksum verification, on the destination filesystem
# (the system temporary directory may be mounted noexec).
prepare_binary() {
  UPGRADE_DIR="$(mktemp -d "$INSTALL_ROOT/panel/bin/.stage.XXXXXXXX")"
  install -m 0755 -- "$STAGED_BIN" "$UPGRADE_DIR/armilore"
  # Check the exact file that will run. For releases the published digest
  # replaces hashing both the downloaded file and its copy a second time.
  if [[ -n "$BIN_SHA256" ]]; then
    verify_sha256_if_available "$UPGRADE_DIR/armilore" "$BIN_SHA256"
  else
    verify_staged_copy "$STAGED_BIN" "$UPGRADE_DIR/armilore" || { err new_failed; exit 1; }
  fi
  verify_binary_identity "$UPGRADE_DIR/armilore"
}

ensure_layout() {
  mkdir -p \
    "${INSTALL_ROOT}/panel/bin" \
    "${INSTALL_ROOT}/panel/conf" \
    "${INSTALL_ROOT}/panel/data" \
    "${INSTALL_ROOT}/panel/cert" \
    "${INSTALL_ROOT}/panel/logs" \
    "${INSTALL_ROOT}/panel/recovery" \
    "${INSTALL_ROOT}/panel/tmp" \
    "${INSTALL_ROOT}/docker/apps" \
    "${INSTALL_ROOT}/docker/run/php" \
    "${INSTALL_ROOT}/docker/sites-runtime/"{acme,auth,cache} \
    "${INSTALL_ROOT}/sites" \
    "${INSTALL_ROOT}/backup"
  chmod 0700 \
    "${INSTALL_ROOT}/panel/conf" \
    "${INSTALL_ROOT}/panel/data" \
    "${INSTALL_ROOT}/panel/cert" \
    "${INSTALL_ROOT}/panel/logs" \
    "${INSTALL_ROOT}/panel/recovery" \
    "${INSTALL_ROOT}/panel/tmp" \
    "${INSTALL_ROOT}/backup"
}

apply_selinux_context() {
  local target_bin="$1"
  if command -v getenforce >/dev/null 2>&1 && [[ "$(getenforce 2>/dev/null || true)" != "Disabled" ]]; then
    if command -v semanage >/dev/null 2>&1 && command -v restorecon >/dev/null 2>&1; then
      semanage fcontext -a -t bin_t "${target_bin}" >/dev/null 2>&1 || \
        semanage fcontext -m -t bin_t "${target_bin}" >/dev/null 2>&1 || true
      restorecon -v "${target_bin}" >/dev/null 2>&1 || true
    elif command -v chcon >/dev/null 2>&1; then
      chcon -t bin_t "${target_bin}" >/dev/null 2>&1 || true
    fi
    ok selinux
  fi
}

open_firewall_port() {
  INSTALL_STAGE="firewall"
  local port="$1"
  if [[ -z "${port}" ]]; then
    return 0
  fi
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -qi "Status: active"; then
    if ufw allow "${port}/tcp" comment 'Armilore Panel' >/dev/null 2>&1; then
      ok port_opened UFW "$port"
    fi
  elif command -v firewall-cmd >/dev/null 2>&1 && systemctl is-active --quiet firewalld; then
    if firewall-cmd --permanent --add-port="${port}/tcp" >/dev/null 2>&1 && firewall-cmd --reload >/dev/null 2>&1; then
      ok port_opened firewalld "$port"
    fi
  fi
}

sync_catalog() {
  INSTALL_STAGE="catalog"
  local catalog_dir="$INSTALL_ROOT/panel/appstore"
  if [[ -d "$catalog_dir/apps" && -z "$APPSTORE_SOURCE" ]]; then
    ok store_keep "$catalog_dir"
    return 0
  fi
  if [[ -L "$catalog_dir" || ( -e "$catalog_dir" && ! -d "$catalog_dir" ) ]]; then
    warn store_invalid
    return 0
  fi

  # Complete and validate the candidate on the same filesystem before replacing
  # anything. The exit trap restores the previous directory if activation fails.
  CATALOG_STAGE="$(mktemp -d -- "$INSTALL_ROOT/panel/.appstore.XXXXXXXX")"
  local candidate="$CATALOG_STAGE/candidate"
  if [[ -z "$APPSTORE_SOURCE" ]]; then
    info store_fetch
    local repo_url
    repo_url="$(apply_mirror "https://github.com/${APPSTORE_REPO}.git")"
    if ! git clone --depth 1 -- "$repo_url" "$candidate" >/dev/null 2>&1; then
      warn store_skipped
      return 0
    fi
  elif [[ -d "$APPSTORE_SOURCE/apps" ]]; then
    info store_import "$APPSTORE_SOURCE"
    cp -a -- "$APPSTORE_SOURCE/." "$candidate"
  elif [[ -f "$APPSTORE_SOURCE" ]]; then
    info store_extract "$APPSTORE_SOURCE"
    if [[ -f "$APPSTORE_SOURCE.sha256" ]]; then
      local digest
      digest="$(awk 'NR == 1 { print $1 }' "$APPSTORE_SOURCE.sha256")"
      [[ "$digest" =~ ^[[:xdigit:]]{64}$ ]] || { err checksum_invalid; exit 1; }
      verify_sha256_if_available "$APPSTORE_SOURCE" "$digest"
    fi
    mkdir -- "$candidate"
    tar --no-same-owner --no-same-permissions -xzf "$APPSTORE_SOURCE" -C "$candidate"
    if [[ ! -d "$candidate/apps" ]]; then
      local -a nested=("$candidate"/*/apps)
      if (( ${#nested[@]} == 1 )); then candidate="${nested[0]%/apps}"; fi
    fi
  else
    warn store_missing "$APPSTORE_SOURCE"
    return 0
  fi

  if [[ ! -d "$candidate/apps" || -L "$candidate" || -L "$candidate/apps" ]] ||
     ! "$INSTALL_ROOT/panel/bin/armilore" check-catalog "$candidate/apps" >/dev/null; then
    warn store_invalid
    return 0
  fi
  if [[ -d "$catalog_dir" ]]; then
    mv -T -- "$catalog_dir" "$CATALOG_STAGE/previous"
  fi
  mv -T -- "$candidate" "$catalog_dir"
  CATALOG_COMMITTED=1
  ok store_ready "$catalog_dir"
}

write_systemd_unit() {
  # WorkingDirectory takes the whole path. ExecStart splits quoted arguments.
  local working_dir="${INSTALL_ROOT//%/%%}" escaped
  escaped="${working_dir//\\/\\\\}"
  escaped="${escaped//\"/\\\"}"
  cat >/etc/systemd/system/armilore.service <<EOF
[Unit]
Description=Armilore Server Control Panel
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=:"${escaped}/panel/bin/armilore" serve --root "${escaped}"
WorkingDirectory=${working_dir}
Restart=always
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
}

panel_listening() {
  local port="$1" pid
  pid="$(systemctl show --property=MainPID --value armilore.service 2>/dev/null)" || return 1
  [[ "$pid" =~ ^[1-9][0-9]*$ && "/proc/$pid/exe" -ef "$INSTALL_ROOT/panel/bin/armilore" ]] || return 1
  # An unrelated listener on this port must not validate a failed upgrade.
  ss -H -lntp "sport = :$port" 2>/dev/null | grep -F "pid=$pid," >/dev/null
}

panel_healthy() {
  local expected="$1" response pin
  local -a tls=()
  if [[ "$PROBE_ORIGIN" == https://* ]]; then
    # The configured certificate may be self-signed or issued for a DNS name.
    # Require its public key when connecting directly to the local address.
    pin="$(openssl x509 -in "$INSTALL_ROOT/panel/cert/panel.crt" -pubkey -noout |
      openssl pkey -pubin -outform DER | openssl dgst -sha256 -binary | openssl base64 -A)" || return 1
    [[ -n "$pin" ]] || return 1
    tls=(--insecure --pinnedpubkey "sha256//$pin")
  fi
  # Keep the private entrance out of process arguments and the installer log.
  response="$(printf 'url = "%s/%s/api/v1/health"\n' "$PROBE_ORIGIN" "$PANEL_ENTRANCE" |
    curl --disable --config - --noproxy '*' --http1.1 --silent --fail --max-time 1 \
      --header "Host: $PROBE_HOST" "${tls[@]}")" || return 1
  [[ "$response" == *'"ok":true'* && "$response" == *'"status":"ok"'* &&
     ( -z "$expected" || "$response" == *"\"version\":\"$expected\""* ) ]]
}

wait_for_panel() {
  local port="$1" expected="${2-${ARMILORE_UPDATE_VERSION:-$VERSION}}" deadline=$((SECONDS + 15))
  while (( SECONDS < deadline )); do
    if systemctl is-active --quiet armilore.service && panel_listening "$port" && panel_healthy "$expected"; then
      return 0
    fi
    sleep 0.5
  done
  return 1
}

start_installed_service() {
  INSTALL_STAGE="service"
  if [[ ! -f /etc/systemd/system/armilore.service ]]; then
    write_systemd_unit
  fi
  if ! systemctl enable --now armilore.service >/dev/null 2>&1 || ! wait_for_panel "$PANEL_PORT"; then
    err listen_fail "$PANEL_PORT" "journalctl -u armilore -n 50"
    exit 1
  fi
  ok listening "$PANEL_PORT"
}

# ---------- Fresh Install ----------
run_install() {
  set +x
  local initial_user="" initial_secret="" custom_password=0
  export -n initial_secret
  ensure_base_deps
  collect_options
  if [[ "${MODE}" == "upgrade" ]]; then
    run_upgrade
    return 0
  fi

  install_docker_if_needed
  stage_binary
  ensure_layout

  local target_bin="${INSTALL_ROOT}/panel/bin/armilore"
  prepare_binary
  mv -fT -- "$UPGRADE_DIR/armilore" "$target_bin"
  ln -sf "${target_bin}" /usr/local/bin/armilore
  apply_selinux_context "${target_bin}"
  ok installed "$target_bin"

  if [[ -n "$REGISTRY_MIRROR" ]] && command -v docker >/dev/null 2>&1; then
    INSTALL_STAGE="docker-registry"
    if ! "$target_bin" add-docker-mirror "$REGISTRY_MIRROR"; then
      warn registry_failed
    fi
  fi
  sync_catalog
  if [[ -n "$initial_user" ]]; then
    INSTALL_STAGE="admin"
    if [[ -n "$initial_secret" ]]; then custom_password=1; fi
    printf '%s\n%s\n' "$initial_user" "$initial_secret" | "$target_bin" init-admin --root "$INSTALL_ROOT"
    unset initial_secret
  fi

  INSTALL_STAGE="service"
  local conf_file="${INSTALL_ROOT}/panel/conf/panel.json"
  if [[ ! -f "${conf_file}" ]]; then
    detect_host_addresses
    local listen="0.0.0.0:${PANEL_PORT}"
    if [[ $PANEL_SYSTEM_IP == *:* ]]; then listen="[::]:${PANEL_PORT}"; fi
    cat >"${conf_file}" <<EOF
{
  "listen": "${listen}",
  "system_ip": "${PANEL_SYSTEM_IP}",
  "entrance": "${PANEL_ENTRANCE}",
  "tls_enabled": true,
  "bind_domain_enabled": false,
  "bind_domain": "",
  "locale": "${PANEL_LOCALE}",
  "cert_mode": "self_signed"
}
EOF
    chmod 0600 "${conf_file}"
  fi

  load_panel_probe "$target_bin"
  start_installed_service
  open_firewall_port "${PANEL_PORT}"
  print_summary "${msg[finished]}" "$initial_user" "$custom_password"
}

# Use the same SHA-256 tool as release verification, including on minimal installations.
verify_staged_copy() {
  local source_hash copy_hash
  source_hash="$(sha256sum < "$1")" || return 1
  copy_hash="$(sha256sum < "$2")" || return 1
  [[ -n "${source_hash}" && "${source_hash}" == "${copy_hash}" ]]
}

# ---------- Smooth In-Place Upgrade with Automatic Rollback ----------
run_upgrade() {
  INSTALL_STAGE="upgrade"
  detect_existing_root
  local target_bin="${INSTALL_ROOT}/panel/bin/armilore"
  if [[ ! -f "$INSTALL_ROOT/panel/conf/panel.json" || ! -f "$INSTALL_ROOT/panel/data/armilore.db" ]]; then
    err no_install "$INSTALL_ROOT"
    exit 1
  fi

  ensure_base_deps
  stage_binary
  INSTALL_STAGE="upgrade-stage"
  if [[ ! -x "$target_bin" ]]; then ensure_layout; fi
  # Stage on the destination filesystem, including ext3. Inspect the current
  # configuration with the verified binary before changing the live service.
  prepare_binary
  load_panel_probe "$UPGRADE_DIR/armilore"
  info upgrade "$INSTALL_ROOT" "$PANEL_PORT"
  # A normal uninstall keeps the configuration and database. Reinstall only
  # the missing executable and service, without resetting credentials.
  if [[ ! -x "$target_bin" ]]; then
    if systemctl is-active --quiet armilore.service || port_in_use "$PANEL_PORT"; then
      err busy_port "$PANEL_PORT"
      exit 1
    fi
    mv -fT -- "$UPGRADE_DIR/armilore" "$target_bin"
    apply_selinux_context "$target_bin"
    ln -sf "$target_bin" /usr/local/bin/armilore
    sync_catalog
    start_installed_service
    print_summary "${msg[finished]}"
    return 0
  fi
  local backup_bin="${INSTALL_ROOT}/panel/bin/armilore.prev"
  cp -p -- "${target_bin}" "${UPGRADE_DIR}/previous"
  verify_staged_copy "$target_bin" "$UPGRADE_DIR/previous" || { err backup_failed; exit 1; }
  # Preserve the deployed unit, including local overrides and service limits.
  INSTALL_STAGE="upgrade-switch"
  if [[ ! -f /etc/systemd/system/armilore.service ]]; then
    write_systemd_unit
    systemctl enable armilore.service
  fi
  # Verify the same probe against the current service before stopping it.
  # A bad TLS setup or unsupported curl must leave the live panel untouched.
  INSTALL_STAGE="upgrade-health"
  if systemctl is-active --quiet armilore.service; then
    panel_healthy "${ARMILORE_PREVIOUS_VERSION:-}" || { err listen_fail "$PANEL_PORT" "journalctl -u armilore -n 50"; exit 1; }
    UPGRADE_ACTIVE=stopping
  fi
  INSTALL_STAGE="upgrade-snapshot"
  local snapshot_id
  snapshot_id="${ARMILORE_UPDATE_ID:-$(random_alnum 24)}"
  install -d -m 0700 -- "$INSTALL_ROOT/panel/recovery"
  # Both paths reserve the task ledger, stop the service and verify a database
  # snapshot before the first rename. Web updates also record progress.
  if [[ -n "${ARMILORE_UPDATE_ID:-}" ]]; then
    "$target_bin" internal-update "$snapshot_id" --snapshot
  else
    "$UPGRADE_DIR/armilore" internal-upgrade --root "$INSTALL_ROOT" --snapshot "$snapshot_id"
  fi
  UPGRADE_RECOVERY="$INSTALL_ROOT/panel/recovery/panel-update-$snapshot_id"
  INSTALL_STAGE="upgrade-switch"
  mv -fT -- "${UPGRADE_DIR}/previous" "${backup_bin}"
  ok backed_up "$backup_bin"
  UPGRADE_ACTIVE=1
  mv -fT -- "$UPGRADE_DIR/armilore" "$target_bin"
  apply_selinux_context "${target_bin}"
  systemctl start armilore.service
  INSTALL_STAGE="upgrade-health"
  wait_for_panel "${PANEL_PORT}" || exit 1
  UPGRADE_ACTIVE=0
  # Web upgrades preserve the installation and its symlink. Never print the
  # security entrance or sign-in details to the update log.
  if [[ -n "${ARMILORE_UPDATE_ID:-}" ]]; then return 0; fi
  rm -f -- "$UPGRADE_RECOVERY.sqlite" "$UPGRADE_RECOVERY.json"

  ln -sf "${target_bin}" /usr/local/bin/armilore
  if [[ -n "${APPSTORE_SOURCE}" ]]; then
    INSTALL_STAGE="upgrade-catalog"
    info sync
    sync_catalog
  fi

  print_summary "${msg[upgraded]}"
}

# ---------- Safe Uninstall ----------
run_uninstall() {
  INSTALL_STAGE="uninstall"
  detect_existing_root
  warn uninstall "$INSTALL_ROOT"
  if [[ "${PURGE_DATA}" -eq 1 ]]; then
    warn purge "$INSTALL_ROOT/panel"
  else
    info keep "$INSTALL_ROOT/sites" "$INSTALL_ROOT/backup" "$INSTALL_ROOT/panel/data"
  fi

  local confirm=""
  prompt_read "${msg[ask_uninstall]} [y/N] " "n" confirm
  if [[ ! "${confirm}" =~ ^[Yy]$ ]]; then
    info uninstall_cancelled
    exit 0
  fi

  systemctl disable --now armilore.service >/dev/null 2>&1 || true
  rm -f /etc/systemd/system/armilore.service /usr/local/bin/armilore
  systemctl daemon-reload >/dev/null 2>&1 || true

  rm -rf "${INSTALL_ROOT}/panel/bin" "${INSTALL_ROOT}/panel/tmp"
  if [[ "${PURGE_DATA}" -eq 1 ]]; then
    rm -rf "${INSTALL_ROOT}/panel"
  fi
  ok removed "$INSTALL_ROOT/sites" "$INSTALL_ROOT/backup"
}

print_summary() {
  INSTALL_STAGE="done"
  local title="$1"
  local cred_file="${INSTALL_ROOT}/panel/conf/initial-login.txt"
  local init_user="${2:-(${msg[current_account]})}"
  local init_pass="(${msg[current_password]})"
  if [[ "${3:-0}" == 1 ]]; then
    init_pass="(${msg[custom_password]})"
  elif [[ "$MODE" == install && -f "${cred_file}" && ! -L "${cred_file}" ]]; then
    init_user="$(sed -n '1p' "${cred_file}")"
    init_pass="$(sed -n '2p' "${cred_file}")"
  fi

  echo ""
  printf "%s========================================================%s\n" "${C_BLUE}" "${C_RESET}"
  printf "%s  Armilore v%s %s%s\n" "${C_BOLD}" "${VERSION}" "${title}" "${C_RESET}"
  printf "%s========================================================%s\n" "${C_BLUE}" "${C_RESET}"
  show_value distribution "$OS_PRETTY"
  show_login_addresses
  show_value admin "$init_user"
  show_value password "$init_pass"
  show_value commands "armilore status | armilore reset-password | armilore reset-entrance"
  show_value maintenance "sudo bash install.sh --upgrade | sudo bash install.sh --uninstall"
  if [[ "$OS_ID" == opencloudos ]]; then
    info cloud "$PANEL_PORT"
  fi
  printf "%s========================================================%s\n" "${C_BLUE}" "${C_RESET}"
  echo ""
}

main() {
  SSH_TARGET_IP="$(ssh_target_ip)" || SSH_TARGET_IP=""
  parse_args "$@"
  trap cleanup EXIT
  print_banner
  prompt_locale
  require_root "$@"
  if [[ "$(uname -s)" != "Linux" ]]; then
    err linux_only "$(uname -s)"
    exit 1
  fi
  # The CLI and the isolated web updater must never replace the same binary
  # or backup at the same time. The kernel releases the lock on exit.
  exec {INSTALL_LOCK_FD}>/run/armilore-installer.lock
  flock -n "$INSTALL_LOCK_FD" || { err installer_busy; exit 1; }
  if [[ "${MODE}" == "uninstall" ]]; then
    run_uninstall
    return 0
  fi
  detect_os_and_arch
  if [[ "${MODE}" == "docker-only" ]]; then
    INSTALL_DOCKER=y
    validate_docker_mirror
    if [[ -n "$REGISTRY_MIRROR" ]]; then err registry_requires_panel; return 2; fi
    if ! command -v docker >/dev/null 2>&1 && ! command -v curl >/dev/null 2>&1; then
      ensure_base_deps
    fi
    install_docker_if_needed
    return 0
  fi
  discover_local_assets
  if [[ "${MODE}" == "upgrade" ]]; then
    run_upgrade
  else
    run_install
  fi
}

# Keep the installer self-contained. Placeholders are positional strings, never shell code.
load_messages() {
  case "$PANEL_LOCALE" in
    zh-CN)
      msg=(
        [usage]='用法'
        [help_default]='默认全新安装，可按提示操作或指定参数'
        [help_upgrade]='原地升级，失败时恢复主程序、数据库和配置'
        [help_uninstall]='卸载面板，保留站点和备份'
        [help_purge]='配合 --uninstall 删除面板配置和数据库'
        [help_yes]='不再询问，使用默认值或指定参数'
        [help_root]='安装目录的上级目录，默认 /opt'
        [help_port]='HTTPS 端口，默认从 10000–29999 随机选择'
        [help_locale]='安装器语言和新面板的默认语言'
        [help_entrance]='安全入口，默认随机生成 12 位字符'
        [help_docker_only]='仅安装或启动 Docker，不修改面板'
        [help_docker]='缺少 Docker 时安装 Docker CE'
        [help_skip_docker]='跳过安装 Docker'
        [help_docker_mirror]='Docker 软件源的 HTTPS 地址，留空使用发行版默认源'
        [registry_mirror]='Docker Hub 镜像加速地址（可选，修改后重启 Docker）'
        [invalid_registry]='请输入 HTTPS 加速地址，例如 https://mirror.example.com，不含账号、路径或参数。'
        [registry_failed]='镜像加速配置失败，可稍后在容器的引擎配置中重试。'
        [registry_requires_panel]='完整面板安装后才能配置 Docker 镜像，请在容器引擎设置中完成配置。'
        [invalid_root]='请使用绝对路径，不能指向根目录或含 . 和 .. 路径段。安装路径仅支持字母、数字和 / . _ -。'
        [invalid_mirror]='请输入有效的 HTTPS 软件源地址。APT 请填写仓库目录，DNF 可填写 .repo 文件地址。'
        [ask_admin]='管理员用户名'
        [invalid_admin]='用户名至少 3 个字符，最多 100 字节，不能含控制字符。'
        [ask_password]='管理员密码（回车随机生成）'
        [invalid_password]='请设置至少 12 个字符、最多 256 字节的非空白密码。'
        [confirm_password]='再次输入密码'
        [password_mismatch]='两次输入的密码不一致，请重新设置。'
        [custom_password]='已使用自定义密码'
        [other_root]='检测到另一个安装目录 %s，请先核对安装路径。'
        [help_channel]='从 GitHub 正式版下载'
        [help_binary]='使用本地 Linux 可执行文件'
        [help_url]='指定主程序下载地址'
        [help_sha]='校验主程序的 SHA-256 摘要'
        [help_store]='本地商店目录或 .tar.gz 归档'
        [help_mirror]='下载镜像地址前缀'
        [help]='显示帮助'
        [bad_locale]='不支持语言 %s，可选 %s'
        [locale_invalid]='请输入 1–9 之间的数字。'
        [bad_channel]='%s 只支持 stable'
        [bad_option]='无法识别参数 %s，请查看 --help'
        [missing]='请为 %s 指定值'
        [rollback]='升级未通过，正在恢复原版本。'
        [manual_restore]='自动恢复失败，请手动从 %s 恢复主程序。'
        [manual_data_restore]='自动恢复失败。请用 %s 恢复数据库，用 %s 恢复面板配置。'
        [restored]='已恢复原版本，服务已重新监听 %s。请查看 %s。'
        [restore_failed]='主程序已还原，原服务启动检查未通过。请查看 %s。'
        [aborted]='操作在 [%s] 阶段中止，退出码 %s。'
        [retained]='已保留现有站点、数据库与备份目录。'
        [sudo]='当前用户为 %s，正在尝试使用 sudo。'
        [root_required]='管理系统服务需要 root 或 sudo 权限。'
        [installer_busy]='无法获取安装锁。请等其他安装操作结束，并确认已安装 flock（util-linux）。'
        [linux_only]='当前系统为 %s，Armilore 仅支持 Linux。'
        [cpu]='不支持 %s 架构，请使用 x86_64 或 arm64。'
        [systemd]='未检测到运行中的 systemd。请使用运行 systemd 的 Linux 主机。'
        [os_release]='无法读取 /etc/os-release，无法识别系统。'
        [unsupported]='不支持当前系统 %s。'
        [supported]='支持的系统 — %s'
        [system_ok]='系统检查通过 — %s'
        [deps_ready]='基础依赖已就绪 — %s'
        [deps_install]='正在通过 %s 安装缺少的依赖 %s…'
        [deps_done]='基础依赖安装完成'
        [empty_binary]='主程序不存在或为空，请检查 %s。'
        [invalid_binary]='%s 不是有效的 Linux ELF 可执行文件。'
        [hash_failed]='SHA-256 校验失败'
        [expected]='预期值 — %s'
        [actual]='实际值 — %s'
        [hash_ok]='SHA-256 校验通过 — %s'
        [conflict]='检测到已有服务或面板 %s。请使用干净的服务器，安装程序不会接管或移除已有服务。'
        [base]='安装根目录'
        [exists]='在 %s 检测到现有的 Armilore。'
        [ask_upgrade]='原地升级并保留配置、数据和端口？'
        [no_changes]='安装已取消，现有面板保持不变。'
        [port]='面板监听端口'
        [invalid_port]='端口 %s 无效，请输入 1–65535 之间的数字。'
        [busy_port]='端口 %s 已占用，请更换端口。'
        [port_check]='无法确定可用端口，请检查 ss 命令和 TCP 端口占用。'
        [entrance]='安全入口路径'
        [invalid_entrance]='入口仅允许 6–64 位英文字母、数字、横线和下划线。不能使用面板保留路径。'
        [ask_docker]='应用商店需要 Docker 和 Compose 插件，是否现在补齐？'
        [review]='确认安装配置'
        [distribution]='操作系统'
        [architecture]='系统架构'
        [path]='安装路径'
        [tls]='自签名 HTTPS'
        [source]='安装来源'
        [local]='本地文件'
        [custom]='自定义地址'
        [ask_install]='确认开始安装？'
        [cancelled]='安装已取消。'
        [docker_detected]='已检测到 Docker — %s'
        [docker_install]='正在为 %s 安装 Docker…'
        [docker_fallback]='Docker CE 官方仓库不可用，正在尝试发行版自带的 docker.io。'
        [docker_ok]='Docker 已安装并启动。'
        [docker_wait]='Docker 已安装，守护进程尚未就绪。'
        [docker_skipped]='Docker 安装失败，继续安装面板。可稍后再安装 Docker。'
        [docker_failed]='Docker 安装失败。'
        [docker_start]='Docker 服务启动失败。'
        [docker_unavailable]='Docker 守护进程不可用。'
        [compose]='请安装 Docker Compose v2 插件。'
        [channel]='更新渠道 — %s'
        [downloading]='正在下载 Armilore — %s'
        [download_failed]='下载失败 — %s'
        [offline]='离线安装请将 %s 与 install.sh 放在同一目录，或通过 --binary 指定路径。'
        [checksum_unavailable]='无法下载 %s 的校验清单，安装停止。'
        [checksum_invalid]='校验清单缺失或无效。'
        [selinux]='已设置主程序的 SELinux 上下文 (bin_t)。'
        [port_opened]='已在 %s 放行 %s/tcp。'
        [store_keep]='保留现有应用商店 — %s'
        [store_import]='正在导入本地应用商店 — %s'
        [store_extract]='正在解压本地商店归档 — %s'
        [store_missing]='未找到指定的商店来源 — %s'
        [store_ready]='应用商店已就绪 — %s'
        [store_invalid]='商店目录或清单无效，已跳过导入。'
        [store_restore]='未能自动恢复商店，原目录保留在 %s。'
        [source_restore]='未能还原 %s。备份位于 %s。'
        [store_fetch]='正在获取应用商店…'
        [store_skipped]='已跳过在线商店。可使用 --appstore 导入离线包，或稍后在面板中同步。'
        [installed]='主程序已安装至 %s。'
        [listen_fail]='Armilore 未能监听端口 %s，请查看 %s。'
        [listening]='armilore.service 已启动并监听端口 %s。'
        [finished]='安装完成'
        [no_install]='未在 %s 找到 Armilore，请执行全新安装。'
        [upgrade]='正在原地升级 %s，监听端口为 %s。'
        [new_failed]='新版本写入校验失败，原服务仍在运行。'
        [backup_failed]='原版本备份校验失败，原服务仍在运行。'
        [backed_up]='已备份当前主程序至 %s。'
        [sync]='新版已启动，开始同步应用商店。'
        [upgraded]='升级完成，健康检查通过'
        [uninstall]='即将卸载位于 %s 的 Armilore。'
        [purge]='--purge 将删除面板配置和数据库 %s，保留 sites/ 和 backup/。'
        [keep]='保留网站 %s、备份 %s 和面板数据 %s。'
        [ask_uninstall]='确认继续卸载？'
        [uninstall_cancelled]='卸载已取消。'
        [removed]='Armilore 服务已卸载，已保留 %s 和 %s。'
        [current_account]='沿用已有账户'
        [current_password]='沿用已有密码'
        [public]='公网地址'
        [login]='登录地址'
        [private]='内网地址'
        [admin]='管理员'
        [password]='初始密码'
        [commands]='常用命令'
        [maintenance]='升级和卸载'
        [cloud]='请在云服务器安全组中允许访问 TCP 端口 %s。'
      )
      ;;
    zh-TW)
      msg=(
        [usage]='用法'
        [help_default]='預設為全新安裝，可依提示操作或指定參數'
        [help_upgrade]='原地升級，失敗時還原主程式、資料庫與設定'
        [help_uninstall]='解除安裝面板，保留網站和備份'
        [help_purge]='搭配 --uninstall 刪除面板設定與資料庫'
        [help_yes]='略過確認，採用預設值或指定的參數'
        [help_root]='安裝位置的上層目錄，預設為 /opt'
        [help_port]='HTTPS 連接埠，預設從 10000–29999 隨機選擇'
        [help_locale]='安裝程式語言及新面板的預設語言'
        [help_entrance]='安全入口，預設隨機產生 12 個字元'
        [help_docker_only]='僅安裝或啟動 Docker，不變更面板'
        [help_docker]='未安裝 Docker 時自動安裝 Docker CE'
        [help_skip_docker]='略過 Docker 安裝'
        [help_docker_mirror]='Docker 套件庫 HTTPS 位址，留空使用發行版預設來源'
        [registry_mirror]='Docker Hub 映像加速位址（選填，修改後重新啟動 Docker）'
        [invalid_registry]='請輸入 HTTPS 加速位址，例如 https://mirror.example.com，不含帳號、路徑或參數。'
        [registry_failed]='映像加速設定失敗，稍後可在容器引擎設定中重試。'
        [registry_requires_panel]='完整面板安裝後才能設定 Docker 映像，請在容器引擎設定中完成設定。'
        [invalid_root]='請使用絕對路徑，不可指向根目錄或包含 . 和 .. 路徑段。安裝路徑僅支援字母、數字和 / . _ -。'
        [invalid_mirror]='請輸入有效的 HTTPS 套件庫位址。APT 請填寫套件庫目錄，DNF 可填寫 .repo 檔案位址。'
        [ask_admin]='管理員帳號'
        [invalid_admin]='帳號至少 3 個字元，最多 100 位元組，不可包含控制字元。'
        [ask_password]='管理員密碼（按 Enter 隨機產生）'
        [invalid_password]='請設定至少 12 個字元、最多 256 位元組且非全空白的密碼。'
        [confirm_password]='請再輸入一次密碼'
        [password_mismatch]='兩次輸入的密碼不一致，請重新設定。'
        [custom_password]='已使用自訂密碼'
        [other_root]='偵測到另一個安裝目錄 %s，請先確認安裝路徑。'
        [help_channel]='從 GitHub 下載穩定版本'
        [help_binary]='使用本機 Linux 執行檔'
        [help_url]='指定主程式下載網址'
        [help_sha]='驗證主程式的 SHA-256 摘要'
        [help_store]='本機應用商店目錄或 .tar.gz 壓縮檔'
        [help_mirror]='下載鏡像站的網址前綴'
        [help]='顯示說明'
        [bad_locale]='不支援語言 %s，可選擇 %s。'
        [locale_invalid]='請輸入 1–9 之間的數字。'
        [bad_channel]='%s 僅支援 stable。'
        [bad_option]='無法辨識參數 %s，請查看 --help。'
        [missing]='請為 %s 指定值。'
        [rollback]='升級失敗，正在還原舊版。'
        [manual_restore]='自動還原失敗，請手動從 %s 還原執行檔。'
        [manual_data_restore]='自動還原失敗。請使用 %s 還原資料庫，使用 %s 還原面板設定。'
        [restored]='已還原舊版，服務已重新監聽連接埠 %s。請查看 %s。'
        [restore_failed]='已還原執行檔，但原服務未通過啟動檢查。請查看 %s。'
        [aborted]='操作在 [%s] 階段中止，結束代碼為 %s。'
        [retained]='已保留現有的網站、資料庫和備份目錄。'
        [sudo]='目前使用者為 %s，正在嘗試使用 sudo。'
        [root_required]='管理系統服務需要 root 或 sudo 權限。'
        [installer_busy]='無法取得安裝鎖。請等待其他安裝作業結束，並確認已安裝 flock（util-linux）。'
        [linux_only]='目前系統為 %s，Armilore 僅支援 Linux。'
        [cpu]='不支援 %s 架構，請使用 x86_64 或 arm64。'
        [systemd]='未偵測到執行中的 systemd。請使用執行 systemd 的 Linux 主機。'
        [os_release]='無法讀取 /etc/os-release，無法辨識系統。'
        [unsupported]='不支援目前的系統 %s。'
        [supported]='支援的系統 — %s'
        [system_ok]='系統檢查通過 — %s'
        [deps_ready]='必要工具已就緒 — %s'
        [deps_install]='正在透過 %s 安裝缺少的相依套件 %s…'
        [deps_done]='相依套件已安裝'
        [empty_binary]='執行檔不存在或為空白，請檢查 %s。'
        [invalid_binary]='%s 不是有效的 Linux ELF 執行檔。'
        [hash_failed]='SHA-256 驗證失敗'
        [expected]='預期值 — %s'
        [actual]='實際值 — %s'
        [hash_ok]='SHA-256 驗證通過 — %s'
        [conflict]='偵測到現有服務或面板 %s。請使用乾淨的伺服器，安裝程式不會接管或移除現有服務。'
        [base]='安裝根目錄'
        [exists]='在 %s 偵測到已安裝的 Armilore。'
        [ask_upgrade]='要原地升級並保留設定、資料與連接埠嗎？'
        [no_changes]='已取消安裝，現有面板未變更。'
        [port]='面板監聽連接埠'
        [invalid_port]='連接埠 %s 無效，請輸入 1–65535 之間的數字。'
        [busy_port]='連接埠 %s 已占用，請更換連接埠。'
        [port_check]='無法判斷可用連接埠，請檢查 ss 指令與 TCP 連接埠使用情況。'
        [entrance]='安全入口路徑'
        [invalid_entrance]='入口僅允許 6–64 個英文字母、數字、連字號及底線。不能使用面板保留路徑。'
        [ask_docker]='應用商店需要 Docker 和 Compose 外掛程式，現在要補齊嗎？'
        [review]='確認安裝設定'
        [distribution]='作業系統'
        [architecture]='系統架構'
        [path]='安裝路徑'
        [tls]='使用自我簽署憑證的 HTTPS'
        [source]='安裝來源'
        [local]='本機檔案'
        [custom]='自訂網址'
        [ask_install]='確認開始安裝？'
        [cancelled]='已取消安裝。'
        [docker_detected]='已偵測到 Docker — %s'
        [docker_install]='正在為 %s 安裝 Docker…'
        [docker_fallback]='Docker CE 官方套件庫無法使用，正在嘗試發行版提供的 docker.io。'
        [docker_ok]='Docker 已安裝並啟動。'
        [docker_wait]='Docker 已安裝，背景服務尚未就緒。'
        [docker_skipped]='Docker 安裝失敗，將繼續安裝面板。可稍後再安裝 Docker。'
        [docker_failed]='Docker 安裝失敗。'
        [docker_start]='Docker 服務啟動失敗。'
        [docker_unavailable]='Docker 背景服務無法使用。'
        [compose]='請安裝 Docker Compose v2 外掛程式。'
        [channel]='更新通道 — %s'
        [downloading]='正在下載 Armilore — %s'
        [download_failed]='下載失敗 — %s'
        [offline]='離線安裝時請將 %s 與 install.sh 放在同一目錄，或透過 --binary 指定路徑。'
        [checksum_unavailable]='無法下載 %s 的校驗清單，安裝已停止。'
        [checksum_invalid]='校驗清單遺失或無效。'
        [selinux]='已設定主程式的 SELinux 安全性內容 (bin_t)。'
        [port_opened]='已在 %s 允許 %s/tcp。'
        [store_keep]='保留現有的應用商店 — %s'
        [store_import]='正在匯入本機應用商店 — %s'
        [store_extract]='正在解壓縮本機商店封存檔 — %s'
        [store_missing]='找不到指定的商店來源 — %s'
        [store_ready]='應用商店已就緒 — %s'
        [store_invalid]='應用商店目錄或清單無效，已略過匯入。'
        [store_restore]='無法自動還原應用商店，原目錄保留在 %s。'
        [source_restore]='無法還原 %s。備份位於 %s。'
        [store_fetch]='正在取得應用商店…'
        [store_skipped]='已略過線上商店。可使用 --appstore 匯入離線套件，或稍後在面板中同步。'
        [installed]='主程式已安裝至 %s。'
        [listen_fail]='Armilore 無法監聽連接埠 %s，請查看 %s。'
        [listening]='armilore.service 已啟動並監聽連接埠 %s。'
        [finished]='安裝完成'
        [no_install]='未在 %s 找到 Armilore，請進行全新安裝。'
        [upgrade]='正在原地升級 %s，監聽連接埠為 %s。'
        [new_failed]='新版本寫入驗證失敗，原服務未停止。'
        [backup_failed]='舊版備份驗證失敗，原服務未停止。'
        [backed_up]='已備份目前的主程式至 %s。'
        [sync]='新版已啟動，開始同步應用商店。'
        [upgraded]='升級完成，運作狀態檢查通過'
        [uninstall]='即將解除安裝位於 %s 的 Armilore。'
        [purge]='--purge 會刪除面板設定及資料庫 %s，保留 sites/ 與 backup/。'
        [keep]='保留網站 %s、備份 %s 和面板資料 %s。'
        [ask_uninstall]='確認繼續解除安裝？'
        [uninstall_cancelled]='已取消解除安裝。'
        [removed]='已解除安裝 Armilore 服務，並保留 %s 和 %s。'
        [current_account]='沿用現有帳號'
        [current_password]='沿用現有密碼'
        [public]='公用網址'
        [login]='登入網址'
        [private]='內部網址'
        [admin]='管理員'
        [password]='初始密碼'
        [commands]='常用指令'
        [maintenance]='升級與解除安裝'
        [cloud]='請在雲端伺服器安全群組中允許存取 TCP 連接埠 %s。'
      )
      ;;
    en)
      msg=(
        [usage]='Usage'
        [help_default]='Fresh installation by default, interactive or unattended'
        [help_upgrade]='Upgrade in place and restore the binary, database and configuration on failure'
        [help_uninstall]='Uninstall the panel and keep sites and backups'
        [help_purge]='Also delete panel configuration and database with --uninstall'
        [help_yes]='Skip prompts and accept defaults or supplied values'
        [help_root]='Parent directory for the installation, default /opt'
        [help_port]='HTTPS port, random in 10000–29999 by default'
        [help_locale]='Installer language and new panel default'
        [help_entrance]='Security path, 12 random characters by default'
        [help_docker_only]='Install or start Docker without changing the panel'
        [help_docker]='Install Docker CE if missing'
        [help_skip_docker]='Skip Docker installation'
        [help_docker_mirror]='Docker repository HTTPS URL, blank for the distribution default'
        [registry_mirror]='Docker Hub mirror (optional, changes restart Docker)'
        [invalid_registry]='Use an HTTPS address such as https://mirror.example.com without credentials, a path or query parameters.'
        [registry_failed]='Could not configure the mirror. Retry in the Docker engine settings.'
        [registry_requires_panel]='The Docker mirror is configured after the full panel install in Docker engine settings.'
        [invalid_root]='Use an absolute path other than / with letters, digits and / . _ - only. Do not use . or .. segments.'
        [invalid_mirror]='Enter an HTTPS repository URL. Use a directory for APT or a .repo URL for DNF.'
        [ask_admin]='Administrator username'
        [invalid_admin]='Use at least 3 characters, at most 100 bytes and no control characters.'
        [ask_password]='Administrator password (Enter to generate)'
        [invalid_password]='Use at least 12 characters and at most 256 bytes, including a non-space character.'
        [confirm_password]='Confirm password'
        [password_mismatch]='Passwords differ. Enter the password again.'
        [custom_password]='Custom password set'
        [other_root]='An installation already exists at %s. Check the installation path.'
        [help_channel]='Download from stable GitHub releases'
        [help_binary]='Use a local Linux binary'
        [help_url]='Download the panel binary from a custom URL'
        [help_sha]='Check the binary against this SHA-256 digest'
        [help_store]='Local app store directory or .tar.gz archive'
        [help_mirror]='Mirror prefix for downloads'
        [help]='Show help'
        [bad_locale]='Unsupported language %s. Choose from %s.'
        [locale_invalid]='Enter a number from 1 to 9.'
        [bad_channel]='%s only supports stable.'
        [bad_option]='Unknown option %s. See --help.'
        [missing]='A value is required for %s.'
        [rollback]='Upgrade failed. Restoring the previous version.'
        [manual_restore]='Automatic recovery failed. Restore the binary from %s.'
        [manual_data_restore]='Automatic recovery failed. Restore the database from %s and the panel configuration from %s.'
        [restored]='Previous version restored on port %s. Check %s.'
        [restore_failed]='Binary restored, but the previous service failed its startup check. See %s.'
        [aborted]='Operation stopped at [%s] with exit code %s.'
        [retained]='Existing sites, databases and backups were kept.'
        [sudo]='Running as %s. Trying sudo.'
        [root_required]='Managing services requires root or sudo.'
        [installer_busy]='Cannot acquire the installer lock. Wait for other installations to finish and check that flock (util-linux) is installed.'
        [linux_only]='Detected %s. Armilore requires Linux.'
        [cpu]='Unsupported architecture %s. Use x86_64 or arm64.'
        [systemd]='No running systemd found. Use a Linux host running systemd.'
        [os_release]='Cannot identify the distribution. Cannot read /etc/os-release.'
        [unsupported]='Unsupported system %s.'
        [supported]='Supported systems — %s'
        [system_ok]='System check passed — %s'
        [deps_ready]='Required tools are available — %s'
        [deps_install]='Installing missing dependencies with %s — %s…'
        [deps_done]='Required tools installed'
        [empty_binary]='Binary missing or empty at %s.'
        [invalid_binary]='%s is not a valid Linux ELF executable.'
        [hash_failed]='SHA-256 verification failed'
        [expected]='Expected — %s'
        [actual]='Actual — %s'
        [hash_ok]='SHA-256 verified — %s'
        [conflict]='Found existing services or panels — %s. Use a clean server. Existing services will stay untouched.'
        [base]='Installation base directory'
        [exists]='Found Armilore in %s.'
        [ask_upgrade]='Upgrade in place and keep settings, data and port?'
        [no_changes]='Installation cancelled. The existing panel is unchanged.'
        [port]='Panel port'
        [invalid_port]='Invalid port %s. Enter a number from 1 to 65535.'
        [busy_port]='Port %s is in use. Choose another port.'
        [port_check]='Could not find a free TCP port. Check the ss command and listening ports.'
        [entrance]='Security path'
        [invalid_entrance]='Use 6–64 Latin letters, digits, hyphens or underscores in the path. Avoid reserved panel paths.'
        [ask_docker]='The app store requires Docker and the Compose plugin. Install missing components now?'
        [review]='Review installation settings'
        [distribution]='Operating system'
        [architecture]='Architecture'
        [path]='Installation path'
        [tls]='HTTPS with self-signed certificate'
        [source]='Installation source'
        [local]='Local file'
        [custom]='Custom URL'
        [ask_install]='Start installation?'
        [cancelled]='Installation cancelled.'
        [docker_detected]='Docker detected — %s'
        [docker_install]='Installing Docker on %s…'
        [docker_fallback]='Docker CE repository unavailable. Trying the distribution’s docker.io package.'
        [docker_ok]='Docker installed and running.'
        [docker_wait]='Docker installed. Its daemon is not ready yet.'
        [docker_skipped]='Docker installation failed. Panel installation will continue. You can install Docker later.'
        [docker_failed]='Docker installation failed.'
        [docker_start]='Failed to start Docker.'
        [docker_unavailable]='Docker daemon unavailable.'
        [compose]='Install the Docker Compose v2 plugin.'
        [channel]='Update channel — %s'
        [downloading]='Downloading Armilore — %s'
        [download_failed]='Download failed — %s'
        [offline]='For offline installation, put %s next to install.sh or specify the path with --binary.'
        [checksum_unavailable]='Could not download the checksum list for %s. Installation stopped.'
        [checksum_invalid]='Checksum list missing or invalid.'
        [selinux]='Applied the SELinux context (bin_t) to the binary.'
        [port_opened]='Allowed in %s — %s/tcp.'
        [store_keep]='Keeping the existing app store — %s'
        [store_import]='Importing the local app store — %s'
        [store_extract]='Extracting the local catalog archive — %s'
        [store_missing]='App store source not found — %s'
        [store_ready]='App store ready — %s'
        [store_invalid]='Invalid store directory or manifest. Import skipped.'
        [store_restore]='Could not restore the store automatically. The previous directory remains at %s.'
        [source_restore]='Could not restore %s. Backup kept in %s.'
        [store_fetch]='Fetching the app store…'
        [store_skipped]='Online catalog skipped. Import with --appstore or sync from the panel later.'
        [installed]='Binary installed at %s.'
        [listen_fail]='Armilore failed to listen on port %s. See %s.'
        [listening]='armilore.service is listening on port %s.'
        [finished]='Installation complete'
        [no_install]='No Armilore installation at %s. Run a fresh installation.'
        [upgrade]='Upgrading %s in place on port %s.'
        [new_failed]='New binary verification failed. The existing service was left running.'
        [backup_failed]='Backup verification failed. The existing service was left running.'
        [backed_up]='Current binary backed up to %s.'
        [sync]='New version started. Syncing the app store.'
        [upgraded]='Upgrade complete. Health check passed'
        [uninstall]='About to uninstall Armilore from %s.'
        [purge]='--purge deletes panel settings and database in %s. It keeps sites/ and backup/.'
        [keep]='Keeping sites in %s, backups in %s and panel data in %s.'
        [ask_uninstall]='Continue uninstalling?'
        [uninstall_cancelled]='Uninstall cancelled.'
        [removed]='Armilore removed. Kept %s and %s.'
        [current_account]='Existing account'
        [current_password]='Existing password'
        [public]='Public address'
        [login]='Sign-in URL'
        [private]='Local address'
        [admin]='Administrator'
        [password]='Initial password'
        [commands]='Commands'
        [maintenance]='Upgrade and uninstall'
        [cloud]='Allow TCP port %s in your cloud security group.'
      )
      ;;
    ja)
      msg=(
        [usage]='使い方'
        [help_default]='既定では新規インストール。対話式と無人実行に対応'
        [help_upgrade]='上書き更新。失敗時は実行ファイル、データベース、設定を復元'
        [help_uninstall]='サイトとバックアップを残してパネルを削除'
        [help_purge]='--uninstall と併用してパネルの設定とデータベースも削除'
        [help_yes]='確認を省略し、指定値または既定値を使用'
        [help_root]='インストール先の親ディレクトリ。既定は /opt'
        [help_port]='HTTPS ポート。既定は 10000～29999 から自動選択'
        [help_locale]='インストーラーと新規パネルの既定言語'
        [help_entrance]='アクセスパス。既定はランダムな 12 文字'
        [help_docker_only]='パネルを変更せずに Docker のインストールまたは起動のみ実行'
        [help_docker]='Docker がない場合は Docker CE をインストール'
        [help_skip_docker]='Docker のインストールを省略'
        [help_docker_mirror]='Docker リポジトリの HTTPS URL（空欄でディストリビューションの既定値）'
        [registry_mirror]='Docker Hub ミラー（任意、変更時に Docker を再起動）'
        [invalid_registry]='認証情報、パス、パラメータを含まない HTTPS アドレスを入力してください。例 https://mirror.example.com'
        [registry_failed]='ミラーを設定できませんでした。Docker エンジン設定で再試行してください。'
        [registry_requires_panel]='Docker ミラーはパネル本体のインストール後、Docker エンジン設定で構成します。'
        [invalid_root]='ルート以外の絶対パスを指定してください。英数字と / . _ - のみ使用できます。. と .. のパス要素は使用できません。'
        [invalid_mirror]='HTTPS URL を指定してください。APT はディレクトリ、DNF は .repo ファイルを指定できます。'
        [ask_admin]='管理者ユーザー名'
        [invalid_admin]='制御文字を含まない 3 文字以上、100 バイト以内の名前を入力してください。'
        [ask_password]='管理者パスワード（Enter で自動生成）'
        [invalid_password]='空白以外の文字を含めて 12 文字以上、256 バイト以内で入力してください。'
        [confirm_password]='確認のため再入力'
        [password_mismatch]='パスワードが一致しません。もう一度設定してください。'
        [custom_password]='指定したパスワードを設定しました'
        [other_root]='%s に既存のインストールがあります。パスを確認してください。'
        [help_channel]='GitHub から安定版をダウンロード'
        [help_binary]='ローカルの Linux バイナリを使用'
        [help_url]='指定 URL からパネルのバイナリをダウンロード'
        [help_sha]='バイナリの SHA-256 チェックサムを検証'
        [help_store]='ローカルのアプリストアディレクトリまたは .tar.gz アーカイブ'
        [help_mirror]='ダウンロードミラーの URL 接頭辞'
        [help]='このヘルプを表示'
        [bad_locale]='言語 %s には対応していません。%s から選択してください。'
        [locale_invalid]='1～9 の数字を入力してください。'
        [bad_channel]='%s に指定できるのは stable のみです。'
        [bad_option]='不明なオプション %s です。--help を参照してください。'
        [missing]='%s に値を指定してください。'
        [rollback]='更新に失敗しました。以前のバージョンを復元します。'
        [manual_restore]='自動復元に失敗しました。%s から実行ファイルを手動で復元してください。'
        [manual_data_restore]='自動復元に失敗しました。データベースを %s から、パネル設定を %s から復元してください。'
        [restored]='以前のバージョンがポート %s で再開しました。%s を確認してください。'
        [restore_failed]='実行ファイルは復元しましたが、以前のサービスの起動確認に失敗しました。%s を確認してください。'
        [aborted]='処理は [%s] で停止しました。終了コードは %s です。'
        [retained]='既存のサイト、データベース、バックアップを保持しました。'
        [sudo]='現在のユーザーは %s です。sudo で続行を試みます。'
        [root_required]='サービスの管理には root または sudo 権限が必要です。'
        [installer_busy]='インストール用ロックを取得できません。他の操作が完了するまで待ち、flock（util-linux）があることを確認してください。'
        [linux_only]='%s を検出しました。Armilore には Linux が必要です。'
        [cpu]='アーキテクチャ %s には対応していません。x86_64 または arm64 を使用してください。'
        [systemd]='systemd が動作していません。systemd が稼働中の Linux ホストを使用してください。'
        [os_release]='/etc/os-release を読み取れないため、ディストリビューションを判別できません。'
        [unsupported]='システム %s には対応していません。'
        [supported]='対応システム — %s'
        [system_ok]='システム確認に合格しました — %s'
        [deps_ready]='必要なツールはすべて利用可能です — %s'
        [deps_install]='%s で不足している依存パッケージをインストールしています — %s…'
        [deps_done]='必要なパッケージをインストールしました'
        [empty_binary]='%s に実行ファイルがないか、ファイルが空です。'
        [invalid_binary]='%s は有効な Linux ELF 実行ファイルではありません。'
        [hash_failed]='SHA-256 の検証に失敗しました'
        [expected]='期待値 — %s'
        [actual]='実際の値 — %s'
        [hash_ok]='SHA-256 を検証しました — %s'
        [conflict]='既存のサービスまたはパネルを検出しました — %s。新規のサーバーを使用してください。既存のサービスは変更しません。'
        [base]='インストール先の親ディレクトリ'
        [exists]='%s に Armilore がインストールされています。'
        [ask_upgrade]='設定、データ、ポートを維持したまま更新しますか？'
        [no_changes]='インストールを中止しました。既存のパネルに変更はありません。'
        [port]='パネルの待受ポート'
        [invalid_port]='ポート %s は無効です。1～65535 の数字を入力してください。'
        [busy_port]='ポート %s は使用中です。別のポートを選択してください。'
        [port_check]='空き TCP ポートを確認できません。ss コマンドと待ち受けポートを確認してください。'
        [entrance]='アクセスパス'
        [invalid_entrance]='パスには 6～64 文字の半角英数字、ハイフン、アンダースコアを使用してください。パネルの予約済みパスは使用できません。'
        [ask_docker]='アプリストアには Docker と Compose プラグインが必要です。不足分をインストールしますか？'
        [review]='インストール設定の確認'
        [distribution]='オペレーティングシステム'
        [architecture]='アーキテクチャ'
        [path]='インストール先'
        [tls]='自己署名証明書による HTTPS'
        [source]='インストール元'
        [local]='ローカルファイル'
        [custom]='指定 URL'
        [ask_install]='インストールを開始しますか？'
        [cancelled]='インストールを中止しました。'
        [docker_detected]='Docker を検出しました — %s'
        [docker_install]='%s に Docker をインストールしています…'
        [docker_fallback]='Docker CE の公式リポジトリに接続できません。ディストリビューションの docker.io を試します。'
        [docker_ok]='Docker をインストールして起動しました。'
        [docker_wait]='Docker はインストール済みですが、デーモンの準備ができていません。'
        [docker_skipped]='Docker のインストールに失敗しました。パネルのインストールを続行します。Docker は後からインストールできます。'
        [docker_failed]='Docker のインストールに失敗しました。'
        [docker_start]='Docker サービスを起動できませんでした。'
        [docker_unavailable]='Docker デーモンを利用できません。'
        [compose]='Docker Compose v2 プラグインをインストールしてください。'
        [channel]='更新チャンネル — %s'
        [downloading]='Armilore をダウンロードしています — %s'
        [download_failed]='ダウンロードに失敗しました — %s'
        [offline]='オフラインでインストールするには %s を install.sh と同じディレクトリに置くか、--binary でパスを指定してください。'
        [checksum_unavailable]='%s のチェックサム一覧をダウンロードできません。インストールを中止します。'
        [checksum_invalid]='チェックサム一覧がないか無効です。'
        [selinux]='実行ファイルに SELinux コンテキスト (bin_t) を設定しました。'
        [port_opened]='%s で %s/tcp を許可しました。'
        [store_keep]='既存のアプリストアを保持します — %s'
        [store_import]='ローカルのアプリストアをインポートしています — %s'
        [store_extract]='ローカルのストアアーカイブを展開しています — %s'
        [store_missing]='アプリストアの取得元が見つかりません — %s'
        [store_ready]='アプリストアの準備ができました — %s'
        [store_invalid]='ストアのディレクトリまたはマニフェストが無効なため、インポートをスキップしました。'
        [store_restore]='ストアを自動復元できませんでした。元のディレクトリは %s にあります。'
        [source_restore]='%s を復元できませんでした。バックアップは %s にあります。'
        [store_fetch]='アプリストアを取得しています…'
        [store_skipped]='オンラインストアの取得を省略しました。--appstore でインポートするか、後でパネルから同期してください。'
        [installed]='実行ファイルを %s にインストールしました。'
        [listen_fail]='Armilore がポート %s で待ち受けできません。%s を確認してください。'
        [listening]='armilore.service はポート %s で待ち受けています。'
        [finished]='インストール完了'
        [no_install]='%s に Armilore が見つかりません。新規インストールを実行してください。'
        [upgrade]='%s をポート %s のまま更新しています。'
        [new_failed]='新しい実行ファイルの検証に失敗しました。既存のサービスは停止していません。'
        [backup_failed]='バックアップの検証に失敗しました。既存のサービスは停止していません。'
        [backed_up]='現在の実行ファイルを %s にバックアップしました。'
        [sync]='新しいバージョンを起動しました。アプリストアを同期します。'
        [upgraded]='更新と稼働確認が完了しました'
        [uninstall]='%s から Armilore をアンインストールします。'
        [purge]='--purge は %s のパネル設定とデータベースを削除します。sites/ と backup/ は保持されます。'
        [keep]='サイト %s、バックアップ %s、パネルデータ %s を保持します。'
        [ask_uninstall]='アンインストールを続行しますか？'
        [uninstall_cancelled]='アンインストールを中止しました。'
        [removed]='Armilore をアンインストールしました。%s と %s は保持されています。'
        [current_account]='既存のアカウント'
        [current_password]='既存のパスワード'
        [public]='公開アドレス'
        [login]='ログイン URL'
        [private]='ローカルアドレス'
        [admin]='管理者'
        [password]='初期パスワード'
        [commands]='管理コマンド'
        [maintenance]='更新とアンインストール'
        [cloud]='クラウドのセキュリティグループで TCP ポート %s を許可してください。'
      )
      ;;
    ko)
      msg=(
        [usage]='사용법'
        [help_default]='기본 동작은 새로 설치이며 대화형과 무인 설치 지원'
        [help_upgrade]='업그레이드 실패 시 실행 파일, 데이터베이스 및 설정 복원'
        [help_uninstall]='사이트와 백업을 유지하고 패널 삭제'
        [help_purge]='--uninstall과 함께 사용하여 패널 설정과 데이터베이스도 삭제'
        [help_yes]='확인 없이 기본값 또는 지정한 값 사용'
        [help_root]='설치 위치의 상위 디렉터리, 기본값 /opt'
        [help_port]='HTTPS 포트, 기본적으로 10000~29999 중 임의 선택'
        [help_locale]='설치 프로그램 언어 및 새 패널의 기본 언어'
        [help_entrance]='보안 접속 경로, 기본값은 임의의 12자'
        [help_docker_only]='패널을 변경하지 않고 Docker만 설치하거나 시작'
        [help_docker]='Docker가 없으면 Docker CE 설치'
        [help_skip_docker]='Docker 설치 건너뛰기'
        [help_docker_mirror]='Docker 저장소 HTTPS 주소 (비우면 배포판 기본값 사용)'
        [registry_mirror]='Docker Hub 미러 (선택 사항, 변경 시 Docker 재시작)'
        [invalid_registry]='인증 정보, 경로 또는 매개변수가 없는 HTTPS 주소를 입력하세요. 예시 https://mirror.example.com'
        [registry_failed]='미러를 설정하지 못했습니다. Docker 엔진 설정에서 다시 시도하세요.'
        [registry_requires_panel]='Docker 미러는 패널 설치 후 Docker 엔진 설정에서 구성합니다.'
        [invalid_root]='루트가 아닌 절대 경로를 입력하세요. 영숫자와 / . _ - 만 허용하며 . 및 .. 경로 요소는 사용할 수 없습니다.'
        [invalid_mirror]='HTTPS 저장소 주소를 입력하세요. APT는 디렉터리, DNF는 .repo 파일 주소를 사용하세요.'
        [ask_admin]='관리자 사용자 이름'
        [invalid_admin]='제어 문자 없이 3자 이상, 100바이트 이하로 입력하세요.'
        [ask_password]='관리자 비밀번호 (Enter 키로 자동 생성)'
        [invalid_password]='공백이 아닌 문자를 포함해 12자 이상, 256바이트 이하로 설정하세요.'
        [confirm_password]='비밀번호 확인'
        [password_mismatch]='비밀번호가 일치하지 않습니다. 다시 설정하세요.'
        [custom_password]='직접 지정한 비밀번호 사용'
        [other_root]='%s에 이미 설치되어 있습니다. 설치 경로를 확인하세요.'
        [help_channel]='GitHub에서 안정 버전 다운로드'
        [help_binary]='로컬 Linux 실행 파일 사용'
        [help_url]='지정한 URL에서 패널 실행 파일 다운로드'
        [help_sha]='실행 파일의 SHA-256 체크섬 확인'
        [help_store]='로컬 앱 스토어 디렉터리 또는 .tar.gz 파일'
        [help_mirror]='다운로드 미러 주소 접두사'
        [help]='도움말 표시'
        [bad_locale]='%s 언어는 지원되지 않습니다. %s 중에서 선택하세요.'
        [locale_invalid]='1부터 9까지의 숫자를 입력하세요.'
        [bad_channel]='%s 옵션은 stable만 지원합니다.'
        [bad_option]='알 수 없는 옵션 %s. --help를 확인하세요.'
        [missing]='%s 값을 입력하세요.'
        [rollback]='업그레이드에 실패했습니다. 이전 버전을 복구합니다.'
        [manual_restore]='자동 복구에 실패했습니다. %s에서 실행 파일을 직접 복구하세요.'
        [manual_data_restore]='자동 복구에 실패했습니다. %s에서 데이터베이스를 복원하고 %s에서 패널 설정을 복원하세요.'
        [restored]='이전 버전을 복구해 %s 포트에서 다시 실행 중입니다. %s 명령으로 확인하세요.'
        [restore_failed]='실행 파일은 복구했지만 이전 서비스의 시작 확인에 실패했습니다. %s 명령으로 확인하세요.'
        [aborted]='[%s] 단계에서 작업을 중단했습니다. 종료 코드는 %s입니다.'
        [retained]='기존 사이트, 데이터베이스 및 백업은 유지됩니다.'
        [sudo]='현재 사용자 %s. sudo로 다시 시도합니다.'
        [root_required]='서비스를 관리하려면 root 또는 sudo 권한이 필요합니다.'
        [installer_busy]='설치 잠금을 가져올 수 없습니다. 다른 설치가 끝날 때까지 기다리고 flock(util-linux) 설치 여부를 확인하세요.'
        [linux_only]='%s 시스템이 감지되었습니다. Armilore에는 Linux가 필요합니다.'
        [cpu]='%s 아키텍처는 지원되지 않습니다. x86_64 또는 arm64를 사용하세요.'
        [systemd]='실행 중인 systemd가 없습니다. systemd가 실행 중인 Linux 호스트를 사용하세요.'
        [os_release]='/etc/os-release를 읽을 수 없어 배포판을 확인하지 못했습니다.'
        [unsupported]='%s 시스템은 지원되지 않습니다.'
        [supported]='지원 시스템 — %s'
        [system_ok]='시스템 검사 통과 — %s'
        [deps_ready]='필수 도구 준비 완료 — %s'
        [deps_install]='%s로 누락된 패키지를 설치하는 중 — %s…'
        [deps_done]='필수 패키지 설치 완료'
        [empty_binary]='%s에 실행 파일이 없거나 비어 있습니다.'
        [invalid_binary]='%s 파일은 유효한 Linux ELF 실행 파일이 아닙니다.'
        [hash_failed]='SHA-256 검증 실패'
        [expected]='예상값 — %s'
        [actual]='실제 값 — %s'
        [hash_ok]='SHA-256 검증 완료 — %s'
        [conflict]='기존 서비스 또는 패널을 발견했습니다 — %s. 깨끗한 서버를 사용하세요. 기존 서비스는 변경하지 않습니다.'
        [base]='설치 기준 디렉터리'
        [exists]='%s에 Armilore가 설치되어 있습니다.'
        [ask_upgrade]='설정, 데이터 및 포트를 유지하고 업그레이드할까요?'
        [no_changes]='설치를 취소했습니다. 기존 패널은 변경되지 않았습니다.'
        [port]='패널 포트'
        [invalid_port]='포트 %s 값이 잘못되었습니다. 1~65535 사이의 숫자를 입력하세요.'
        [busy_port]='%s 포트는 사용 중입니다. 다른 포트를 선택하세요.'
        [port_check]='사용 가능한 TCP 포트를 찾지 못했습니다. ss 명령과 수신 대기 포트를 확인하세요.'
        [entrance]='보안 접속 경로'
        [invalid_entrance]='경로에는 영문자, 숫자, 하이픈 및 밑줄만 6~64자로 입력하세요. 패널의 예약 경로는 사용할 수 없습니다.'
        [ask_docker]='앱 스토어에는 Docker와 Compose 플러그인이 필요합니다. 누락된 구성 요소를 설치할까요?'
        [review]='설치 설정 확인'
        [distribution]='운영 체제'
        [architecture]='아키텍처'
        [path]='설치 경로'
        [tls]='자체 서명 인증서를 사용하는 HTTPS'
        [source]='설치 원본'
        [local]='로컬 파일'
        [custom]='사용자 지정 URL'
        [ask_install]='설치를 시작할까요?'
        [cancelled]='설치를 취소했습니다.'
        [docker_detected]='Docker 감지됨 — %s'
        [docker_install]='%s에 Docker를 설치하는 중…'
        [docker_fallback]='Docker CE 저장소를 사용할 수 없습니다. 배포판의 docker.io 패키지로 시도합니다.'
        [docker_ok]='Docker를 설치하고 시작했습니다.'
        [docker_wait]='Docker는 설치되었지만 데몬이 아직 준비되지 않았습니다.'
        [docker_skipped]='Docker 설치에 실패했습니다. 패널 설치는 계속됩니다. Docker는 나중에 설치할 수 있습니다.'
        [docker_failed]='Docker 설치에 실패했습니다.'
        [docker_start]='Docker 서비스를 시작하지 못했습니다.'
        [docker_unavailable]='Docker 데몬을 사용할 수 없습니다.'
        [compose]='Docker Compose v2 플러그인을 설치하세요.'
        [channel]='업데이트 채널 — %s'
        [downloading]='Armilore 다운로드 중 — %s'
        [download_failed]='다운로드 실패 — %s'
        [offline]='오프라인으로 설치하려면 %s 파일을 install.sh와 같은 디렉터리에 넣거나 --binary로 경로를 지정하세요.'
        [checksum_unavailable]='%s 체크섬 목록을 다운로드할 수 없습니다. 설치를 중단합니다.'
        [checksum_invalid]='체크섬 목록이 없거나 잘못되었습니다.'
        [selinux]='실행 파일에 SELinux 컨텍스트(bin_t)를 적용했습니다.'
        [port_opened]='%s에서 %s/tcp를 허용했습니다.'
        [store_keep]='기존 앱 스토어 유지 — %s'
        [store_import]='로컬 앱 스토어를 가져오는 중 — %s'
        [store_extract]='로컬 스토어 압축을 푸는 중 — %s'
        [store_missing]='앱 스토어 원본을 찾을 수 없음 — %s'
        [store_ready]='앱 스토어 준비 완료 — %s'
        [store_invalid]='스토어 디렉터리 또는 매니페스트가 올바르지 않아 가져오기를 건너뛰었습니다.'
        [store_restore]='스토어를 자동으로 복원하지 못했습니다. 이전 디렉터리가 %s에 보존되어 있습니다.'
        [source_restore]='%s을(를) 복원하지 못했습니다. 백업은 %s에 있습니다.'
        [store_fetch]='앱 스토어를 가져오는 중…'
        [store_skipped]='온라인 스토어를 건너뛰었습니다. --appstore로 가져오거나 나중에 패널에서 동기화하세요.'
        [installed]='%s에 실행 파일을 설치했습니다.'
        [listen_fail]='Armilore가 %s 포트에서 수신하지 못했습니다. %s 명령으로 확인하세요.'
        [listening]='armilore.service가 %s 포트에서 수신 중입니다.'
        [finished]='설치 완료'
        [no_install]='%s에서 Armilore를 찾을 수 없습니다. 새로 설치하세요.'
        [upgrade]='%s의 기존 설치를 %s 포트에서 업그레이드합니다.'
        [new_failed]='새 실행 파일 검증에 실패했습니다. 기존 서비스를 중지하지 않았습니다.'
        [backup_failed]='백업 검증에 실패했습니다. 기존 서비스를 중지하지 않았습니다.'
        [backed_up]='현재 실행 파일을 %s에 백업했습니다.'
        [sync]='새 버전을 시작했습니다. 앱 스토어를 동기화합니다.'
        [upgraded]='업그레이드 및 상태 확인 완료'
        [uninstall]='%s에서 Armilore를 삭제합니다.'
        [purge]='--purge는 %s의 패널 설정 및 데이터베이스를 삭제하며 sites/와 backup/은 유지합니다.'
        [keep]='보존할 경로는 사이트 %s, 백업 %s, 패널 데이터 %s입니다.'
        [ask_uninstall]='삭제를 계속할까요?'
        [uninstall_cancelled]='삭제를 취소했습니다.'
        [removed]='Armilore를 삭제했습니다. 보존된 경로는 %s 및 %s입니다.'
        [current_account]='기존 계정'
        [current_password]='기존 비밀번호'
        [public]='공인 주소'
        [login]='로그인 주소'
        [private]='내부 주소'
        [admin]='관리자'
        [password]='초기 비밀번호'
        [commands]='관리 명령'
        [maintenance]='업그레이드 및 삭제'
        [cloud]='클라우드 보안 그룹에서 TCP %s 포트를 허용하세요.'
      )
      ;;
    de)
      msg=(
        [usage]='Aufruf'
        [help_default]='Neue Installation mit oder ohne Rückfragen'
        [help_upgrade]='Bei fehlgeschlagenem Upgrade Programm, Datenbank und Konfiguration wiederherstellen'
        [help_uninstall]='Panel entfernen, Websites und Sicherungen behalten'
        [help_purge]='Mit --uninstall auch Panel-Einstellungen und Datenbank löschen'
        [help_yes]='Vorgaben und angegebene Werte ohne Rückfragen übernehmen'
        [help_root]='Übergeordnetes Verzeichnis, standardmäßig /opt'
        [help_port]='HTTPS-Port, standardmäßig zufällig aus 10000–29999'
        [help_locale]='Sprache für die Installation und Voreinstellung für das neue Panel'
        [help_entrance]='Zugangspfad, standardmäßig 12 zufällige Zeichen'
        [help_docker_only]='Nur Docker installieren oder starten, Panel unverändert lassen'
        [help_docker]='Docker CE bei Bedarf installieren'
        [help_skip_docker]='Docker-Installation überspringen'
        [help_docker_mirror]='HTTPS-Adresse des Docker-Repositorys, leer für die Vorgabe der Distribution'
        [registry_mirror]='Docker-Hub-Mirror (optional, Änderungen starten Docker neu)'
        [invalid_registry]='Gib eine HTTPS-Adresse ohne Zugangsdaten, Pfad oder Parameter ein, z. B. https://mirror.example.com.'
        [registry_failed]='Mirror konnte nicht eingerichtet werden. Versuche es erneut in den Docker-Einstellungen.'
        [registry_requires_panel]='Der Docker-Spiegel wird nach der vollständigen Panel-Installation in den Docker-Einstellungen eingerichtet.'
        [invalid_root]='Absoluten Pfad außer / mit Buchstaben, Ziffern und / . _ - angeben. Die Segmente . und .. sind unzulässig.'
        [invalid_mirror]='Eine HTTPS-Adresse verwenden. Für APT das Verzeichnis, für DNF die .repo-Datei angeben.'
        [ask_admin]='Benutzername des Administrators'
        [invalid_admin]='Mindestens 3 Zeichen, höchstens 100 Byte und keine Steuerzeichen verwenden.'
        [ask_password]='Administratorpasswort (Eingabe zum Generieren)'
        [invalid_password]='Mindestens 12 Zeichen, höchstens 256 Byte und mindestens ein sichtbares Zeichen verwenden.'
        [confirm_password]='Passwort bestätigen'
        [password_mismatch]='Die Passwörter stimmen nicht überein. Erneut eingeben.'
        [custom_password]='Eigenes Passwort festgelegt'
        [other_root]='Unter %s ist bereits eine Installation vorhanden. Installationspfad prüfen.'
        [help_channel]='Stabile Version von GitHub herunterladen'
        [help_binary]='Lokale Linux-Programmdatei verwenden'
        [help_url]='Programmdatei von eigener URL herunterladen'
        [help_sha]='SHA-256-Prüfsumme der Programmdatei prüfen'
        [help_store]='Lokales App-Store-Verzeichnis oder .tar.gz-Archiv'
        [help_mirror]='Spiegelserver-Präfix für Downloads'
        [help]='Hilfe anzeigen'
        [bad_locale]='Sprache %s wird nicht unterstützt. Verfügbar sind %s.'
        [locale_invalid]='Geben Sie eine Zahl von 1 bis 9 ein.'
        [bad_channel]='%s unterstützt nur stable.'
        [bad_option]='Unbekannte Option %s. Siehe --help.'
        [missing]='Für %s ist ein Wert erforderlich.'
        [rollback]='Upgrade fehlgeschlagen. Die vorherige Version wird wiederhergestellt.'
        [manual_restore]='Automatische Wiederherstellung fehlgeschlagen. Programmdatei aus %s manuell wiederherstellen.'
        [manual_data_restore]='Automatische Wiederherstellung fehlgeschlagen. Datenbank aus %s und Panelkonfiguration aus %s wiederherstellen.'
        [restored]='Vorherige Version an Port %s wieder verfügbar. Siehe %s.'
        [restore_failed]='Programmdatei wiederhergestellt, Startprüfung des alten Dienstes fehlgeschlagen. Siehe %s.'
        [aborted]='Vorgang in Phase [%s] mit Status %s abgebrochen.'
        [retained]='Websites, Datenbanken und Sicherungen bleiben erhalten.'
        [sudo]='Ausführung als %s. sudo wird versucht.'
        [root_required]='Zum Verwalten von Diensten sind root- oder sudo-Rechte erforderlich.'
        [installer_busy]='Installationssperre nicht verfügbar. Warten Sie auf andere Installationen und prüfen Sie, ob flock (util-linux) installiert ist.'
        [linux_only]='%s erkannt. Armilore benötigt Linux.'
        [cpu]='Architektur %s wird nicht unterstützt. Bitte x86_64 oder arm64 verwenden.'
        [systemd]='Kein aktives systemd gefunden. Ein Linux-Host mit laufendem systemd ist erforderlich.'
        [os_release]='Die Distribution konnte nicht ermittelt werden. /etc/os-release ist nicht lesbar.'
        [unsupported]='System %s wird nicht unterstützt.'
        [supported]='Unterstützte Systeme — %s'
        [system_ok]='Systemprüfung bestanden — %s'
        [deps_ready]='Erforderliche Werkzeuge sind vorhanden — %s'
        [deps_install]='Fehlende Abhängigkeiten werden mit %s installiert — %s…'
        [deps_done]='Abhängigkeiten installiert'
        [empty_binary]='Programmdatei unter %s fehlt oder ist leer.'
        [invalid_binary]='%s ist keine ausführbare ELF-Datei für Linux.'
        [hash_failed]='SHA-256-Prüfung fehlgeschlagen'
        [expected]='Erwartet — %s'
        [actual]='Ermittelt — %s'
        [hash_ok]='SHA-256 geprüft — %s'
        [conflict]='Vorhandene Dienste oder Panels gefunden — %s. Bitte einen sauberen Server verwenden. Vorhandene Dienste bleiben unberührt.'
        [base]='Basisverzeichnis'
        [exists]='Armilore unter %s gefunden.'
        [ask_upgrade]='Direktes Upgrade unter Beibehaltung von Einstellungen, Daten und Port?'
        [no_changes]='Installation abgebrochen. Das vorhandene Panel bleibt unverändert.'
        [port]='Panel-Port'
        [invalid_port]='Ungültiger Port %s. Bitte eine Zahl von 1 bis 65535 eingeben.'
        [busy_port]='Port %s ist belegt. Anderen Port wählen.'
        [port_check]='Kein freier TCP-Port ermittelt. Prüfen Sie den Befehl ss und die belegten Ports.'
        [entrance]='Zugangspfad'
        [invalid_entrance]='Der Pfad darf 6–64 lateinische Buchstaben, Ziffern, Binde- oder Unterstriche enthalten. Reservierte Panel-Pfade sind nicht zulässig.'
        [ask_docker]='Der App-Store benötigt Docker und das Compose-Plugin. Fehlende Komponenten jetzt installieren?'
        [review]='Installation prüfen'
        [distribution]='Betriebssystem'
        [architecture]='Architektur'
        [path]='Installationspfad'
        [tls]='HTTPS mit selbstsigniertem Zertifikat'
        [source]='Installationsquelle'
        [local]='Lokale Datei'
        [custom]='Eigene URL'
        [ask_install]='Installation starten?'
        [cancelled]='Installation abgebrochen.'
        [docker_detected]='Docker erkannt — %s'
        [docker_install]='Docker wird auf %s installiert…'
        [docker_fallback]='Docker-CE-Paketquelle nicht erreichbar. Das Paket docker.io der Distribution wird versucht.'
        [docker_ok]='Docker ist installiert und läuft.'
        [docker_wait]='Docker ist installiert. Der Dienst ist noch nicht bereit.'
        [docker_skipped]='Docker-Installation fehlgeschlagen. Die Panel-Installation wird fortgesetzt. Docker kann später installiert werden.'
        [docker_failed]='Docker-Installation fehlgeschlagen.'
        [docker_start]='Docker konnte nicht gestartet werden.'
        [docker_unavailable]='Docker-Dienst nicht erreichbar.'
        [compose]='Bitte das Plugin Docker Compose v2 installieren.'
        [channel]='Update-Kanal — %s'
        [downloading]='Armilore wird heruntergeladen — %s'
        [download_failed]='Download fehlgeschlagen — %s'
        [offline]='Für die Offlineinstallation %s neben install.sh ablegen oder den Pfad mit --binary angeben.'
        [checksum_unavailable]='Prüfsummenliste für %s konnte nicht heruntergeladen werden. Installation gestoppt.'
        [checksum_invalid]='Prüfsummenliste fehlt oder ist ungültig.'
        [selinux]='SELinux-Kontext (bin_t) für die Programmdatei gesetzt.'
        [port_opened]='In %s freigegeben — %s/tcp.'
        [store_keep]='Vorhandener App-Store bleibt erhalten — %s'
        [store_import]='Lokaler App-Store wird importiert — %s'
        [store_extract]='Lokales Katalogarchiv wird entpackt — %s'
        [store_missing]='App-Store-Quelle nicht gefunden — %s'
        [store_ready]='App-Store bereit — %s'
        [store_invalid]='Ungültiges Store-Verzeichnis oder Manifest. Import übersprungen.'
        [store_restore]='Automatische Wiederherstellung fehlgeschlagen. Das alte Store-Verzeichnis liegt unter %s.'
        [source_restore]='%s konnte nicht wiederhergestellt werden. Sicherung unter %s.'
        [store_fetch]='App-Store wird abgerufen…'
        [store_skipped]='Onlinekatalog übersprungen. Mit --appstore importieren oder später im Panel synchronisieren.'
        [installed]='Programmdatei unter %s installiert.'
        [listen_fail]='Armilore konnte Port %s nicht öffnen. Siehe %s.'
        [listening]='armilore.service lauscht an Port %s.'
        [finished]='Installation abgeschlossen'
        [no_install]='Keine Armilore-Installation unter %s gefunden. Bitte neu installieren.'
        [upgrade]='Direktes Upgrade von %s an Port %s.'
        [new_failed]='Prüfung der neuen Datei fehlgeschlagen. Der bestehende Dienst wurde nicht angehalten.'
        [backup_failed]='Sicherungsprüfung fehlgeschlagen. Der bestehende Dienst wurde nicht angehalten.'
        [backed_up]='Aktuelle Programmdatei unter %s gesichert.'
        [sync]='Neue Version gestartet. App-Store wird synchronisiert.'
        [upgraded]='Upgrade abgeschlossen und Funktionsprüfung bestanden'
        [uninstall]='Armilore soll aus %s entfernt werden.'
        [purge]='--purge löscht die Panel-Einstellungen und die Datenbank unter %s. sites/ und backup/ bleiben erhalten.'
        [keep]='Websites in %s, Sicherungen in %s und Panel-Daten in %s bleiben erhalten.'
        [ask_uninstall]='Deinstallation fortsetzen?'
        [uninstall_cancelled]='Deinstallation abgebrochen.'
        [removed]='Armilore wurde entfernt. %s und %s bleiben erhalten.'
        [current_account]='Bisheriges Konto'
        [current_password]='Bisheriges Passwort'
        [public]='Öffentliche Adresse'
        [login]='Anmelde-URL'
        [private]='Lokale Adresse'
        [admin]='Administrator'
        [password]='Anfangspasswort'
        [commands]='Befehle'
        [maintenance]='Upgrade und Deinstallation'
        [cloud]='TCP-Port %s in der Sicherheitsgruppe des Cloud-Servers freigeben.'
      )
      ;;
    fr)
      msg=(
        [usage]='Utilisation'
        [help_default]='Nouvelle installation interactive ou sans surveillance'
        [help_upgrade]='Mise à niveau avec restauration du binaire, de la base et de la configuration en cas d’échec'
        [help_uninstall]='Désinstaller le panneau en conservant les sites et les sauvegardes'
        [help_purge]='Avec --uninstall, supprimer aussi les réglages et la base du panneau'
        [help_yes]='Accepter les valeurs fournies ou par défaut sans confirmation'
        [help_root]='Répertoire parent de l’installation, /opt par défaut'
        [help_port]='Port HTTPS, choisi au hasard entre 10000 et 29999 par défaut'
        [help_locale]='Langue de l’installation et langue par défaut du nouveau panneau'
        [help_entrance]='Chemin d’accès, 12 caractères aléatoires par défaut'
        [help_docker_only]='Installer ou démarrer Docker sans modifier le panneau'
        [help_docker]='Installer Docker CE si nécessaire'
        [help_skip_docker]='Ignorer l’installation de Docker'
        [help_docker_mirror]='URL HTTPS du dépôt Docker, vide pour le choix par défaut de la distribution'
        [registry_mirror]='Miroir Docker Hub (facultatif, toute modification redémarre Docker)'
        [invalid_registry]='Indiquez une adresse HTTPS sans identifiants, chemin ni paramètres, par exemple https://mirror.example.com.'
        [registry_failed]='Échec de la configuration du miroir. Réessayez dans les paramètres du moteur Docker.'
        [registry_requires_panel]='Le miroir Docker sera configuré dans les réglages du moteur après l’installation complète du panneau.'
        [invalid_root]='Utilisez un chemin absolu autre que / avec des lettres, des chiffres et / . _ - uniquement, sans segments . ou ..'
        [invalid_mirror]='Saisissez une URL HTTPS du dépôt. Indiquez le dossier pour APT ou le fichier .repo pour DNF.'
        [ask_admin]='Identifiant administrateur'
        [invalid_admin]='Utilisez au moins 3 caractères, au plus 100 octets et aucun caractère de contrôle.'
        [ask_password]='Mot de passe administrateur (Entrée pour le générer)'
        [invalid_password]='Utilisez au moins 12 caractères, au plus 256 octets et au moins un caractère autre qu’une espace.'
        [confirm_password]='Confirmez le mot de passe'
        [password_mismatch]='Les mots de passe sont différents. Réessayez.'
        [custom_password]='Mot de passe personnalisé défini'
        [other_root]='Une installation existe déjà dans %s. Vérifiez le chemin d’installation.'
        [help_channel]='Télécharger la version stable depuis GitHub'
        [help_binary]='Utiliser un binaire Linux local'
        [help_url]='Télécharger le binaire depuis une URL personnalisée'
        [help_sha]='Vérifier l’empreinte SHA-256 du binaire'
        [help_store]='Dossier local du catalogue ou archive .tar.gz'
        [help_mirror]='Préfixe du miroir de téléchargement'
        [help]='Afficher cette aide'
        [bad_locale]='Langue %s non prise en charge. Langues disponibles — %s.'
        [locale_invalid]='Saisissez un nombre de 1 à 9.'
        [bad_channel]='%s accepte uniquement stable.'
        [bad_option]='Option inconnue %s. Consultez --help.'
        [missing]='Une valeur est requise pour %s.'
        [rollback]='Échec de la mise à niveau. Restauration de la version précédente.'
        [manual_restore]='Échec de la restauration automatique. Restaurez le binaire depuis %s.'
        [manual_data_restore]='Échec de la restauration automatique. Restaurez la base depuis %s et la configuration du panneau depuis %s.'
        [restored]='Version précédente rétablie sur le port %s. Consultez %s.'
        [restore_failed]='Binaire rétabli, mais le service précédent n’a pas passé le contrôle de démarrage. Consultez %s.'
        [aborted]='Opération interrompue à l’étape [%s] avec le code %s.'
        [retained]='Les sites, bases de données et sauvegardes existants ont été conservés.'
        [sudo]='Utilisateur actuel %s. Tentative avec sudo.'
        [root_required]='La gestion des services nécessite les droits root ou sudo.'
        [installer_busy]='Verrou indisponible. Attendez la fin des autres installations et vérifiez que flock (util-linux) est installé.'
        [linux_only]='Système détecté %s. Armilore nécessite Linux.'
        [cpu]='Architecture %s incompatible. Utilisez x86_64 ou arm64.'
        [systemd]='systemd est inactif ou absent. Utilisez un hôte Linux avec systemd actif.'
        [os_release]='Impossible d’identifier la distribution. Le fichier /etc/os-release est illisible.'
        [unsupported]='Système %s non pris en charge.'
        [supported]='Systèmes pris en charge — %s'
        [system_ok]='Vérification du système réussie — %s'
        [deps_ready]='Outils nécessaires disponibles — %s'
        [deps_install]='Installation des dépendances manquantes avec %s — %s…'
        [deps_done]='Dépendances installées'
        [empty_binary]='Binaire absent ou vide dans %s.'
        [invalid_binary]='%s n’est pas un exécutable ELF Linux valide.'
        [hash_failed]='Échec de la vérification SHA-256'
        [expected]='Valeur attendue — %s'
        [actual]='Valeur obtenue — %s'
        [hash_ok]='Empreinte SHA-256 vérifiée — %s'
        [conflict]='Services ou panneaux déjà présents — %s. Utilisez un serveur vierge. Les services existants resteront intacts.'
        [base]='Répertoire de base'
        [exists]='Armilore trouvé dans %s.'
        [ask_upgrade]='Mettre à niveau sur place en conservant les réglages, les données et le port ?'
        [no_changes]='Installation annulée. Le panneau existant reste inchangé.'
        [port]='Port du panneau'
        [invalid_port]='Port %s invalide. Saisissez un nombre de 1 à 65535.'
        [busy_port]='Le port %s est occupé. Choisissez un autre port.'
        [port_check]='Impossible de trouver un port TCP libre. Vérifiez la commande ss et les ports en écoute.'
        [entrance]='Chemin d’accès'
        [invalid_entrance]='Utilisez de 6 à 64 lettres latines, chiffres, tirets ou traits de soulignement. Évitez les chemins réservés du panneau.'
        [ask_docker]='La boutique nécessite Docker et le plugin Compose. Installer les composants manquants maintenant ?'
        [review]='Vérifier les paramètres d’installation'
        [distribution]='Système d’exploitation'
        [architecture]='Architecture'
        [path]='Chemin d’installation'
        [tls]='HTTPS avec certificat autosigné'
        [source]='Source d’installation'
        [local]='Fichier local'
        [custom]='URL personnalisée'
        [ask_install]='Lancer l’installation ?'
        [cancelled]='Installation annulée.'
        [docker_detected]='Docker détecté — %s'
        [docker_install]='Installation de Docker sur %s…'
        [docker_fallback]='Dépôt Docker CE indisponible. Tentative avec le paquet docker.io de la distribution.'
        [docker_ok]='Docker est installé et actif.'
        [docker_wait]='Docker est installé. Le démon n’est pas encore prêt.'
        [docker_skipped]='Échec de l’installation de Docker. L’installation du panneau continue. Vous pourrez installer Docker plus tard.'
        [docker_failed]='Échec de l’installation de Docker.'
        [docker_start]='Impossible de démarrer Docker.'
        [docker_unavailable]='Démon Docker indisponible.'
        [compose]='Installez le module Docker Compose v2.'
        [channel]='Canal de mise à jour — %s'
        [downloading]='Téléchargement d’Armilore — %s'
        [download_failed]='Échec du téléchargement — %s'
        [offline]='Pour une installation hors ligne, placez %s à côté de install.sh ou précisez le chemin avec --binary.'
        [checksum_unavailable]='Impossible de télécharger les empreintes pour %s. Installation arrêtée.'
        [checksum_invalid]='Liste des empreintes absente ou invalide.'
        [selinux]='Contexte SELinux (bin_t) appliqué au binaire.'
        [port_opened]='Autorisé dans %s — %s/tcp.'
        [store_keep]='Conservation du catalogue existant — %s'
        [store_import]='Importation du catalogue local — %s'
        [store_extract]='Extraction de l’archive locale du catalogue — %s'
        [store_missing]='Source du catalogue introuvable — %s'
        [store_ready]='Catalogue prêt — %s'
        [store_invalid]='Dossier de la boutique ou manifeste non valide. Importation ignorée.'
        [store_restore]='Restauration automatique impossible. L’ancien dossier de la boutique se trouve dans %s.'
        [source_restore]='Impossible de restaurer %s. Sauvegarde dans %s.'
        [store_fetch]='Récupération du catalogue…'
        [store_skipped]='Catalogue en ligne ignoré. Importez-le avec --appstore ou synchronisez-le plus tard dans le panneau.'
        [installed]='Binaire installé dans %s.'
        [listen_fail]='Armilore n’a pas pu écouter sur le port %s. Consultez %s.'
        [listening]='armilore.service écoute sur le port %s.'
        [finished]='Installation terminée'
        [no_install]='Aucune installation d’Armilore dans %s. Lancez une nouvelle installation.'
        [upgrade]='Mise à niveau sur place de %s sur le port %s.'
        [new_failed]='Échec de la vérification du nouveau binaire. Le service existant reste actif.'
        [backup_failed]='Échec de la vérification de la sauvegarde. Le service existant reste actif.'
        [backed_up]='Binaire actuel sauvegardé dans %s.'
        [sync]='Nouvelle version démarrée. Synchronisation du catalogue.'
        [upgraded]='Mise à niveau et vérification du service réussies'
        [uninstall]='Armilore va être désinstallé de %s.'
        [purge]='--purge supprime les réglages et la base du panneau dans %s. Les dossiers sites/ et backup/ sont conservés.'
        [keep]='Les sites dans %s, les sauvegardes dans %s et les données du panneau dans %s seront conservés.'
        [ask_uninstall]='Poursuivre la désinstallation ?'
        [uninstall_cancelled]='Désinstallation annulée.'
        [removed]='Armilore désinstallé. Les dossiers %s et %s ont été conservés.'
        [current_account]='Compte existant'
        [current_password]='Mot de passe existant'
        [public]='Adresse publique'
        [login]='Adresse de connexion'
        [private]='Adresse locale'
        [admin]='Administrateur'
        [password]='Mot de passe initial'
        [commands]='Commandes'
        [maintenance]='Mise à niveau et désinstallation'
        [cloud]='Autorisez le port TCP %s dans le groupe de sécurité de votre serveur cloud.'
      )
      ;;
    ru)
      msg=(
        [usage]='Использование'
        [help_default]='Новая установка с подсказками или без участия пользователя'
        [help_upgrade]='Обновить с восстановлением программы, базы данных и настроек при сбое'
        [help_uninstall]='Удалить панель, оставив сайты и резервные копии'
        [help_purge]='Вместе с --uninstall удалить настройки и базу данных панели'
        [help_yes]='Принять заданные значения или значения по умолчанию без вопросов'
        [help_root]='Родительский каталог установки, по умолчанию /opt'
        [help_port]='Порт HTTPS, по умолчанию случайный в диапазоне 10000–29999'
        [help_locale]='Язык установщика и основной язык новой панели'
        [help_entrance]='Путь входа, по умолчанию 12 случайных символов'
        [help_docker_only]='Установить или запустить Docker без изменения панели'
        [help_docker]='Установить Docker CE, если Docker отсутствует'
        [help_skip_docker]='Пропустить установку Docker'
        [help_docker_mirror]='HTTPS-адрес репозитория Docker, пусто для настроек дистрибутива'
        [registry_mirror]='Зеркало Docker Hub (необязательно, при изменении Docker перезапустится)'
        [invalid_registry]='Укажите HTTPS-адрес без учётных данных, пути и параметров, например https://mirror.example.com.'
        [registry_failed]='Не удалось настроить зеркало. Повторите попытку в настройках Docker.'
        [registry_requires_panel]='Зеркало Docker настраивается в параметрах движка после полной установки панели.'
        [invalid_root]='Укажите абсолютный путь кроме /, без сегментов . и .. Допустимы только буквы, цифры и / . _ -'
        [invalid_mirror]='Введите HTTPS-адрес репозитория. Для APT укажите каталог, для DNF — файл .repo.'
        [ask_admin]='Имя администратора'
        [invalid_admin]='Введите не менее 3 символов и не более 100 байт без управляющих символов.'
        [ask_password]='Пароль администратора (Enter для генерации)'
        [invalid_password]='Пароль должен содержать не менее 12 символов и не более 256 байт, включая хотя бы один непробельный символ.'
        [confirm_password]='Повторите пароль'
        [password_mismatch]='Пароли не совпадают. Введите пароль заново.'
        [custom_password]='Задан свой пароль'
        [other_root]='Установка уже существует в %s. Проверьте путь установки.'
        [help_channel]='Скачать стабильную версию с GitHub'
        [help_binary]='Использовать локальный исполняемый файл Linux'
        [help_url]='Скачать исполняемый файл панели с указанного URL'
        [help_sha]='Проверить контрольную сумму SHA-256 исполняемого файла'
        [help_store]='Локальный каталог магазина приложений или архив .tar.gz'
        [help_mirror]='Префикс зеркала для скачивания'
        [help]='Показать справку'
        [bad_locale]='Язык %s не поддерживается. Доступные варианты — %s.'
        [locale_invalid]='Введите число от 1 до 9.'
        [bad_channel]='Для %s допускается только stable.'
        [bad_option]='Неизвестный параметр %s. См. --help.'
        [missing]='Задайте значение для %s.'
        [rollback]='Не удалось обновить панель. Восстанавливаем предыдущую версию.'
        [manual_restore]='Автоматическое восстановление не удалось. Восстановите исполняемый файл из %s вручную.'
        [manual_data_restore]='Не удалось выполнить автоматическое восстановление. Восстановите базу данных из %s и настройки панели из %s.'
        [restored]='Восстановлена предыдущая версия на порту %s. Проверьте %s.'
        [restore_failed]='Файл восстановлен, но предыдущая служба не прошла проверку запуска. Проверьте %s.'
        [aborted]='Операция прервана на этапе [%s] с кодом %s.'
        [retained]='Прежние сайты, базы данных и резервные копии сохранены.'
        [sudo]='Текущий пользователь — %s. Пробуем запустить через sudo.'
        [root_required]='Для управления службами нужны права root или sudo.'
        [installer_busy]='Не удалось получить блокировку. Дождитесь завершения других установок и проверьте наличие flock (util-linux).'
        [linux_only]='Обнаружена система %s. Для Armilore требуется Linux.'
        [cpu]='Архитектура %s не поддерживается. Используйте x86_64 или arm64.'
        [systemd]='Не найден запущенный systemd. Используйте сервер Linux с работающим systemd.'
        [os_release]='Не удалось определить дистрибутив. Невозможно прочитать /etc/os-release.'
        [unsupported]='Система %s не поддерживается.'
        [supported]='Поддерживаемые системы — %s'
        [system_ok]='Система прошла проверку — %s'
        [deps_ready]='Необходимые инструменты доступны — %s'
        [deps_install]='Устанавливаем недостающие зависимости через %s — %s…'
        [deps_done]='Зависимости установлены'
        [empty_binary]='Файл %s отсутствует или пуст.'
        [invalid_binary]='Файл %s не является исполняемым файлом ELF для Linux.'
        [hash_failed]='Ошибка проверки SHA-256'
        [expected]='Ожидается — %s'
        [actual]='Получено — %s'
        [hash_ok]='SHA-256 проверена — %s'
        [conflict]='Найдены службы или панели — %s. Используйте чистый сервер. Действующие службы останутся без изменений.'
        [base]='Базовый каталог установки'
        [exists]='Armilore уже установлен в %s.'
        [ask_upgrade]='Обновить на месте с сохранением настроек, данных и порта?'
        [no_changes]='Установка отменена. Существующая панель не изменена.'
        [port]='Порт панели'
        [invalid_port]='Недопустимый порт %s. Укажите число от 1 до 65535.'
        [busy_port]='Порт %s занят. Выберите другой.'
        [port_check]='Не удалось найти свободный порт TCP. Проверьте команду ss и занятые порты.'
        [entrance]='Путь входа'
        [invalid_entrance]='Путь должен содержать 6–64 символа. Допустимы латинские буквы, цифры, дефисы и подчёркивания. Зарезервированные пути панели недоступны.'
        [ask_docker]='Для магазина нужны Docker и плагин Compose. Установить недостающие компоненты?'
        [review]='Проверьте параметры установки'
        [distribution]='Операционная система'
        [architecture]='Архитектура'
        [path]='Путь установки'
        [tls]='HTTPS с самоподписанным сертификатом'
        [source]='Источник установки'
        [local]='Локальный файл'
        [custom]='Свой URL'
        [ask_install]='Начать установку?'
        [cancelled]='Установка отменена.'
        [docker_detected]='Обнаружен Docker — %s'
        [docker_install]='Устанавливаем Docker на %s…'
        [docker_fallback]='Репозиторий Docker CE недоступен. Пробуем пакет docker.io из дистрибутива.'
        [docker_ok]='Docker установлен и запущен.'
        [docker_wait]='Docker установлен. Служба ещё не готова.'
        [docker_skipped]='Не удалось установить Docker. Установка панели продолжится. Docker можно установить позже.'
        [docker_failed]='Не удалось установить Docker.'
        [docker_start]='Не удалось запустить службу Docker.'
        [docker_unavailable]='Служба Docker недоступна.'
        [compose]='Установите плагин Docker Compose v2.'
        [channel]='Канал обновлений — %s'
        [downloading]='Скачиваем Armilore — %s'
        [download_failed]='Ошибка скачивания — %s'
        [offline]='Для автономной установки поместите %s рядом с install.sh или задайте путь через --binary.'
        [checksum_unavailable]='Не удалось скачать список контрольных сумм для %s. Установка остановлена.'
        [checksum_invalid]='Список контрольных сумм отсутствует или повреждён.'
        [selinux]='Для исполняемого файла установлен контекст SELinux (bin_t).'
        [port_opened]='В %s разрешён доступ к %s/tcp.'
        [store_keep]='Сохраняем существующий магазин приложений — %s'
        [store_import]='Импортируем локальный магазин приложений — %s'
        [store_extract]='Распаковываем локальный архив магазина — %s'
        [store_missing]='Источник магазина не найден — %s'
        [store_ready]='Магазин приложений готов — %s'
        [store_invalid]='Неверный каталог или манифест магазина. Импорт пропущен.'
        [store_restore]='Не удалось восстановить магазин автоматически. Прежний каталог сохранён по пути %s.'
        [source_restore]='Не удалось восстановить %s. Резервная копия находится в %s.'
        [store_fetch]='Получаем магазин приложений…'
        [store_skipped]='Онлайн-каталог пропущен. Импортируйте архив через --appstore или выполните синхронизацию в панели позже.'
        [installed]='Исполняемый файл установлен в %s.'
        [listen_fail]='Armilore не удалось открыть порт %s. Проверьте %s.'
        [listening]='armilore.service слушает порт %s.'
        [finished]='Установка завершена'
        [no_install]='В %s не найдена установка Armilore. Выполните новую установку.'
        [upgrade]='Обновляем %s на месте с сохранением порта %s.'
        [new_failed]='Новый файл не прошёл проверку. Прежняя служба не остановлена.'
        [backup_failed]='Резервная копия не прошла проверку. Прежняя служба не остановлена.'
        [backed_up]='Текущий исполняемый файл скопирован в %s.'
        [sync]='Новая версия запущена. Синхронизируем магазин приложений.'
        [upgraded]='Обновление и проверка работоспособности завершены'
        [uninstall]='Будет удалена панель Armilore из %s.'
        [purge]='--purge удалит настройки и базу данных панели из %s. Каталоги sites/ и backup/ сохранятся.'
        [keep]='Сайты в %s, резервные копии в %s и данные панели в %s сохранятся.'
        [ask_uninstall]='Продолжить удаление?'
        [uninstall_cancelled]='Удаление отменено.'
        [removed]='Armilore удалена. Каталоги %s и %s сохранены.'
        [current_account]='Текущая учётная запись'
        [current_password]='Текущий пароль'
        [public]='Внешний адрес'
        [login]='Адрес для входа'
        [private]='Локальный адрес'
        [admin]='Администратор'
        [password]='Начальный пароль'
        [commands]='Команды'
        [maintenance]='Обновление и удаление'
        [cloud]='Разрешите TCP-порт %s в группе безопасности облачного сервера.'
      )
      ;;
    vi)
      msg=(
        [usage]='Cách dùng'
        [help_default]='Mặc định cài mới, có thể tương tác hoặc cài tự động'
        [help_upgrade]='Nâng cấp tại chỗ và khôi phục chương trình, cơ sở dữ liệu và cấu hình nếu có lỗi'
        [help_uninstall]='Gỡ bảng điều khiển, giữ trang web và bản sao lưu'
        [help_purge]='Dùng với --uninstall để xóa cả cấu hình và cơ sở dữ liệu của bảng điều khiển'
        [help_yes]='Bỏ qua câu hỏi, dùng giá trị đã chỉ định hoặc mặc định'
        [help_root]='Thư mục cha của bản cài, mặc định là /opt'
        [help_port]='Cổng HTTPS, mặc định chọn ngẫu nhiên từ 10000 đến 29999'
        [help_locale]='Ngôn ngữ cài đặt và ngôn ngữ mặc định của bảng điều khiển mới'
        [help_entrance]='Đường dẫn truy cập, mặc định gồm 12 ký tự ngẫu nhiên'
        [help_docker_only]='Chỉ cài hoặc khởi động Docker, giữ nguyên bảng điều khiển'
        [help_docker]='Cài Docker CE nếu chưa có Docker'
        [help_skip_docker]='Bỏ qua cài đặt Docker'
        [help_docker_mirror]='URL HTTPS của kho Docker, để trống để dùng mặc định của bản phân phối'
        [registry_mirror]='Máy chủ nhân bản Docker Hub (không bắt buộc, thay đổi sẽ khởi động lại Docker)'
        [invalid_registry]='Nhập địa chỉ HTTPS không kèm thông tin đăng nhập, đường dẫn hoặc tham số, ví dụ https://mirror.example.com.'
        [registry_failed]='Không thể cấu hình máy chủ nhân bản. Hãy thử lại trong phần cài đặt Docker.'
        [registry_requires_panel]='Máy chủ nhân bản Docker sẽ được cấu hình trong phần cài đặt Docker sau khi cài đặt đầy đủ bảng điều khiển.'
        [invalid_root]='Dùng đường dẫn tuyệt đối khác /, chỉ gồm chữ, số và / . _ - và không có thành phần . hoặc ..'
        [invalid_mirror]='Nhập URL HTTPS của kho. Với APT hãy nhập thư mục, với DNF hãy nhập URL tệp .repo.'
        [ask_admin]='Tên quản trị viên'
        [invalid_admin]='Dùng ít nhất 3 ký tự, tối đa 100 byte và không có ký tự điều khiển.'
        [ask_password]='Mật khẩu quản trị viên (nhấn Enter để tạo tự động)'
        [invalid_password]='Dùng ít nhất 12 ký tự, tối đa 256 byte và có ký tự không phải khoảng trắng.'
        [confirm_password]='Xác nhận mật khẩu'
        [password_mismatch]='Mật khẩu không khớp. Hãy nhập lại.'
        [custom_password]='Đã đặt mật khẩu tùy chỉnh'
        [other_root]='Đã có bản cài đặt tại %s. Hãy kiểm tra lại đường dẫn.'
        [help_channel]='Tải bản ổn định từ GitHub'
        [help_binary]='Dùng tệp thực thi Linux có sẵn trên máy'
        [help_url]='Tải tệp thực thi từ URL chỉ định'
        [help_sha]='Kiểm tra mã SHA-256 của tệp thực thi'
        [help_store]='Thư mục kho ứng dụng cục bộ hoặc tệp .tar.gz'
        [help_mirror]='Tiền tố địa chỉ máy chủ tải xuống thay thế'
        [help]='Hiển thị trợ giúp'
        [bad_locale]='Không hỗ trợ ngôn ngữ %s. Hãy chọn trong số %s.'
        [locale_invalid]='Nhập một số từ 1 đến 9.'
        [bad_channel]='%s chỉ hỗ trợ stable.'
        [bad_option]='Không nhận ra tùy chọn %s. Xem --help.'
        [missing]='Cần chỉ định giá trị cho %s.'
        [rollback]='Nâng cấp thất bại. Đang khôi phục phiên bản trước.'
        [manual_restore]='Khôi phục tự động thất bại. Hãy khôi phục tệp thực thi từ %s theo cách thủ công.'
        [manual_data_restore]='Khôi phục tự động thất bại. Hãy khôi phục cơ sở dữ liệu từ %s và cấu hình bảng điều khiển từ %s.'
        [restored]='Đã khôi phục phiên bản trước trên cổng %s. Hãy kiểm tra bằng %s.'
        [restore_failed]='Đã khôi phục tệp thực thi nhưng dịch vụ cũ không vượt qua kiểm tra khởi động. Hãy xem %s.'
        [aborted]='Tác vụ dừng ở bước [%s] với mã thoát %s.'
        [retained]='Các trang web, cơ sở dữ liệu và bản sao lưu hiện có được giữ nguyên.'
        [sudo]='Người dùng hiện tại là %s. Đang thử dùng sudo.'
        [root_required]='Cần quyền root hoặc sudo để quản lý dịch vụ.'
        [installer_busy]='Không thể lấy khóa cài đặt. Hãy đợi các lần cài đặt khác hoàn tất và kiểm tra xem đã cài flock (util-linux) chưa.'
        [linux_only]='Phát hiện %s. Armilore yêu cầu Linux.'
        [cpu]='Không hỗ trợ kiến trúc %s. Hãy dùng x86_64 hoặc arm64.'
        [systemd]='Không tìm thấy systemd đang chạy. Hãy dùng máy chủ Linux có systemd đang hoạt động.'
        [os_release]='Không thể xác định bản phân phối vì không đọc được /etc/os-release.'
        [unsupported]='Không hỗ trợ hệ thống %s.'
        [supported]='Hệ thống được hỗ trợ — %s'
        [system_ok]='Đã kiểm tra hệ thống — %s'
        [deps_ready]='Đã có đủ công cụ cần thiết — %s'
        [deps_install]='Đang dùng %s để cài các gói còn thiếu — %s…'
        [deps_done]='Đã cài các gói cần thiết'
        [empty_binary]='Tệp thực thi tại %s bị thiếu hoặc trống.'
        [invalid_binary]='%s không phải tệp thực thi ELF Linux hợp lệ.'
        [hash_failed]='Xác minh SHA-256 thất bại'
        [expected]='Dự kiến — %s'
        [actual]='Thực tế — %s'
        [hash_ok]='Đã xác minh SHA-256 — %s'
        [conflict]='Phát hiện dịch vụ hoặc bảng điều khiển hiện có — %s. Hãy dùng máy chủ sạch. Các dịch vụ hiện có sẽ không bị thay đổi.'
        [base]='Thư mục gốc cài đặt'
        [exists]='Đã tìm thấy Armilore trong %s.'
        [ask_upgrade]='Nâng cấp tại chỗ và giữ cấu hình, dữ liệu cùng cổng hiện có?'
        [no_changes]='Đã hủy cài đặt. Bảng điều khiển hiện có không thay đổi.'
        [port]='Cổng bảng điều khiển'
        [invalid_port]='Cổng %s không hợp lệ. Hãy nhập số từ 1 đến 65535.'
        [busy_port]='Cổng %s đang được sử dụng. Hãy chọn cổng khác.'
        [port_check]='Không tìm thấy cổng TCP trống. Hãy kiểm tra lệnh ss và các cổng đang lắng nghe.'
        [entrance]='Đường dẫn truy cập'
        [invalid_entrance]='Đường dẫn phải gồm 6–64 chữ cái Latinh, chữ số, dấu gạch nối hoặc gạch dưới. Không dùng đường dẫn dành riêng của bảng điều khiển.'
        [ask_docker]='Kho ứng dụng cần Docker và trình bổ trợ Compose. Cài các thành phần còn thiếu ngay?'
        [review]='Xác nhận cấu hình cài đặt'
        [distribution]='Hệ điều hành'
        [architecture]='Kiến trúc'
        [path]='Đường dẫn cài đặt'
        [tls]='HTTPS với chứng chỉ tự ký'
        [source]='Nguồn cài đặt'
        [local]='Tệp cục bộ'
        [custom]='URL tùy chỉnh'
        [ask_install]='Bắt đầu cài đặt?'
        [cancelled]='Đã hủy cài đặt.'
        [docker_detected]='Đã phát hiện Docker — %s'
        [docker_install]='Đang cài Docker trên %s…'
        [docker_fallback]='Không thể truy cập kho Docker CE. Đang thử gói docker.io của bản phân phối.'
        [docker_ok]='Đã cài và khởi động Docker.'
        [docker_wait]='Đã cài Docker nhưng dịch vụ chưa sẵn sàng.'
        [docker_skipped]='Cài Docker thất bại. Tiếp tục cài bảng điều khiển. Bạn có thể cài Docker sau.'
        [docker_failed]='Cài đặt Docker thất bại.'
        [docker_start]='Không thể khởi động dịch vụ Docker.'
        [docker_unavailable]='Dịch vụ Docker không khả dụng.'
        [compose]='Hãy cài phần bổ trợ Docker Compose v2.'
        [channel]='Kênh cập nhật — %s'
        [downloading]='Đang tải Armilore — %s'
        [download_failed]='Tải xuống thất bại — %s'
        [offline]='Để cài ngoại tuyến, hãy đặt %s cùng thư mục với install.sh hoặc chỉ định đường dẫn bằng --binary.'
        [checksum_unavailable]='Không thể tải danh sách mã kiểm tra của %s. Đã dừng cài đặt.'
        [checksum_invalid]='Danh sách mã kiểm tra bị thiếu hoặc không hợp lệ.'
        [selinux]='Đã đặt ngữ cảnh SELinux (bin_t) cho tệp thực thi.'
        [port_opened]='Đã cho phép trong %s — %s/tcp.'
        [store_keep]='Giữ kho ứng dụng hiện có — %s'
        [store_import]='Đang nhập kho ứng dụng cục bộ — %s'
        [store_extract]='Đang giải nén kho ứng dụng cục bộ — %s'
        [store_missing]='Không tìm thấy nguồn kho ứng dụng — %s'
        [store_ready]='Kho ứng dụng đã sẵn sàng — %s'
        [store_invalid]='Thư mục hoặc tệp khai báo của kho ứng dụng không hợp lệ. Đã bỏ qua việc nhập.'
        [store_restore]='Không thể tự động khôi phục kho ứng dụng. Thư mục cũ được giữ tại %s.'
        [source_restore]='Không thể khôi phục %s. Bản sao lưu nằm tại %s.'
        [store_fetch]='Đang tải kho ứng dụng…'
        [store_skipped]='Đã bỏ qua kho trực tuyến. Hãy nhập bằng --appstore hoặc đồng bộ trong bảng điều khiển sau.'
        [installed]='Đã cài tệp thực thi tại %s.'
        [listen_fail]='Armilore không thể lắng nghe trên cổng %s. Xem %s.'
        [listening]='armilore.service đang lắng nghe trên cổng %s.'
        [finished]='Cài đặt hoàn tất'
        [no_install]='Không tìm thấy Armilore tại %s. Hãy cài mới.'
        [upgrade]='Đang nâng cấp tại chỗ %s trên cổng %s.'
        [new_failed]='Xác minh tệp mới thất bại. Dịch vụ cũ vẫn đang chạy.'
        [backup_failed]='Xác minh bản sao lưu thất bại. Dịch vụ cũ vẫn đang chạy.'
        [backed_up]='Đã sao lưu tệp thực thi hiện tại vào %s.'
        [sync]='Phiên bản mới đã khởi động. Đang đồng bộ kho ứng dụng.'
        [upgraded]='Đã nâng cấp và kiểm tra trạng thái thành công'
        [uninstall]='Sắp gỡ Armilore khỏi %s.'
        [purge]='--purge xóa cấu hình và cơ sở dữ liệu của bảng điều khiển tại %s. Vẫn giữ sites/ và backup/.'
        [keep]='Giữ trang web tại %s, bản sao lưu tại %s và dữ liệu bảng điều khiển tại %s.'
        [ask_uninstall]='Tiếp tục gỡ cài đặt?'
        [uninstall_cancelled]='Đã hủy gỡ cài đặt.'
        [removed]='Đã gỡ Armilore và giữ lại %s cùng %s.'
        [current_account]='Tài khoản hiện có'
        [current_password]='Mật khẩu hiện có'
        [public]='Địa chỉ công cộng'
        [login]='Địa chỉ đăng nhập'
        [private]='Địa chỉ nội bộ'
        [admin]='Quản trị viên'
        [password]='Mật khẩu ban đầu'
        [commands]='Lệnh thường dùng'
        [maintenance]='Nâng cấp và gỡ cài đặt'
        [cloud]='Hãy mở cổng TCP %s trong nhóm bảo mật của máy chủ đám mây.'
      )
      ;;
  esac
}

main "$@"
