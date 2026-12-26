#!/usr/bin/env bash
# Armilore Pure-Linux Installer / Upgrader / Uninstaller — Rust Single-Binary Panel (v0.0.1)
#
# Supported Modern Linux Distributions (systemd, amd64 / arm64):
#   Recommended : Debian 12/13+, Ubuntu 22.04/24.04 LTS+, OpenCloudOS 9+ (Tencent Cloud),
#                 Alibaba Cloud Linux 3+ (Alibaba Cloud), Rocky Linux 9+, AlmaLinux 9+
#   Compatible  : Debian 11, openEuler 22.03 LTS+, Anolis OS 23+, RHEL 9+, Oracle Linux 9+, Fedora 40+
#   Unsupported : CentOS (all versions / EOL), Debian <= 10, Ubuntu <= 20.04, Rocky/Alma <= 8,
#                 Windows, Alpine / non-systemd
set -Eeuo pipefail
export LC_ALL=C

VERSION="0.0.1"
# The Dev workflow changes the default in its own installer only.
CHANNEL="${ARMILORE_CHANNEL:-}"
REPO="${ARMILORE_REPO:-rowanchen-com/armilore}"
APPSTORE_REPO="${ARMILORE_APPSTORE_REPO:-rowanchen-com/armilore-appstore}"
MIRROR_PREFIX="${ARMILORE_MIRROR:-}"
DOCKER_MIRROR="${ARMILORE_DOCKER_MIRROR:-}"

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || pwd)"
MODE="install" # install | upgrade | uninstall | docker-only
NON_INTERACTIVE=0
PURGE_DATA=0

BASE_DIR="${ARMILORE_BASE_DIR:-}"
INSTALL_ROOT="${ARMILORE_ROOT:-}"
PANEL_PORT="${ARMILORE_PORT:-}"
PANEL_ENTRANCE="${ARMILORE_ENTRANCE:-}"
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
FW_KIND=""
SUPPORT_TIER=""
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

info()  { printf "%s[Armilore]%s %s\n" "${C_BLUE}" "${C_RESET}" "$*"; }
ok()    { printf "%s[  OK   ]%s %s\n" "${C_GREEN}" "${C_RESET}" "$*"; }
warn()  { printf "%s[ WARN  ]%s %s\n" "${C_YELLOW}" "${C_RESET}" "$*"; }
err()   { printf "%s[ ERROR ]%s %s\n" "${C_RED}" "${C_RESET}" "$*" >&2; }

UPGRADE_DIR=""
UPGRADE_ACTIVE=0
rollback_upgrade() {
  local target="${INSTALL_ROOT}/panel/bin/armilore"
  local backup="${target}.prev"
  err "升级未通过，尝试恢复原版本。"
  if ! systemctl stop armilore.service ||
     ! cp -p -- "${backup}" "${UPGRADE_DIR}/restore" ||
     ! mv -fT -- "${UPGRADE_DIR}/restore" "${target}"; then
    err "无法自动恢复二进制，请从 ${backup} 手动恢复。"
    return 1
  fi
  apply_selinux_context "${target}"
  if systemctl start armilore.service && wait_for_port "${PANEL_PORT}"; then
    warn "已恢复原二进制，服务已重新监听 ${PANEL_PORT}。请查看 journalctl -u armilore -n 80。"
    return 0
  fi
  err "已还原二进制，但原服务未通过启动检查。请查看 journalctl -u armilore -n 80。"
  return 1
}

cleanup() {
  local code=$?
  if [[ "${UPGRADE_ACTIVE}" == 1 ]]; then
    rollback_upgrade || true
  fi
  if [[ -n "${UPGRADE_DIR}" && -d "${UPGRADE_DIR}" ]]; then
    rm -f -- "${UPGRADE_DIR}/new" "${UPGRADE_DIR}/previous" "${UPGRADE_DIR}/restore"
    rmdir -- "${UPGRADE_DIR}" || true
  fi
  [[ -n "${TMP_DIR}" && -d "${TMP_DIR}" ]] && rm -rf -- "${TMP_DIR}"
  if [[ $code -ne 0 ]]; then
    echo ""
    err "操作在第 [${INSTALL_STAGE}] 阶段中止（退出码 ${code}）。"
    err "已保留现有站点、数据库与备份目录，未做破坏性清理。"
  fi
}
trap cleanup EXIT

usage() {
  cat <<EOF
Armilore Linux Panel Installer v${VERSION}

Usage:
  sudo bash install.sh [options]

Modes:
  (default)             Interactive or unattended fresh installation
  --upgrade             In-place upgrade with automatic binary backup & rollback
  --uninstall           Stop service and uninstall panel (preserves sites/ and backup/ by default)
  --purge               With --uninstall, also remove panel data/config (still prompts unless --yes)

Options:
  -y, --yes             Non-interactive mode (accept defaults / provided flags)
  --root <dir>          Install base directory (default: /opt -> /opt/armilore)
  --port <1-65535>      Panel HTTPS listen port (default: random free port 13000-65535)
  --entrance <slug>     Panel security entrance slug (default: random 12-char alphanumeric)
  --docker-only         Install or start Docker without changing the panel
  --docker              Install Docker CE automatically if missing
  --no-docker           Skip Docker installation
  --channel <name>      Use stable GitHub Releases (--channel stable)
  --binary <path>       Install from local Linux binary file (offline / self-built)
  --url <http-url>      Download binary from custom direct URL
  --sha256 <hex>        Expected SHA-256 checksum for the binary
  --appstore <path>     Local appstore archive (.tar.gz) or directory (offline / self-hosted)
  --mirror <prefix>     Optional HTTP mirror prefix for remote downloads
  -h, --help            Show this help message
EOF
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --upgrade)     MODE="upgrade"; shift ;;
      --uninstall)   MODE="uninstall"; shift ;;
      --purge)       PURGE_DATA=1; shift ;;
      -y|--yes)      NON_INTERACTIVE=1; shift ;;
      --root)        BASE_DIR="${2:?missing --root value}"; shift 2 ;;
      --port)        PANEL_PORT="${2:?missing --port value}"; shift 2 ;;
      --entrance)    PANEL_ENTRANCE="${2:?missing --entrance value}"; shift 2 ;;
      --docker-only) MODE="docker-only"; shift ;;
      --docker)      INSTALL_DOCKER="y"; shift ;;
      --no-docker)   INSTALL_DOCKER="n"; shift ;;
      --channel)
        case "${2:-}" in
          stable) CHANNEL="$2" ;;
          *) err "--channel 仅支持 stable"; exit 2 ;;
        esac
        shift 2 ;;
      --binary)      BIN_SOURCE="${2:?missing --binary value}"; shift 2 ;;
      --url)         BIN_URL="${2:?missing --url value}"; shift 2 ;;
      --sha256)      BIN_SHA256="${2:?missing --sha256 value}"; shift 2 ;;
      --appstore)    APPSTORE_SOURCE="${2:?missing --appstore value}"; shift 2 ;;
      --mirror)      MIRROR_PREFIX="${2:?missing --mirror value}"; shift 2 ;;
      -h|--help)     usage; exit 0 ;;
      *) err "未知参数: $1（使用 --help 查看用法）"; exit 2 ;;
    esac
  done
  case "$CHANNEL" in
    ''|stable) ;;
    *) err "ARMILORE_CHANNEL 仅支持 stable"; exit 2 ;;
  esac
}

print_banner() {
  cat <<EOF
${C_BLUE}${C_BOLD}
    ___                    _ __
   /   |  _________ ___   (_) /___  ________
  / /| | / ___/ __ \`__ \ / / / __ \/ ___/ _ \\
 / ___ |/ /  / / / / / // / / /_/ / /  /  __/
/_/  |_/_/  /_/ /_/ /_//_/_/\____/_/   \___/
${C_RESET}${C_DIM}  Pure-Linux Rust Single-Binary Panel · v${VERSION}${C_RESET}

EOF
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
  elif [[ -r /dev/tty ]]; then
    read -r -p "${prompt}" value </dev/tty || true
  else
    value=""
  fi
  if [[ -z "${value}" ]]; then
    value="${default}"
  fi
  printf -v "${varname}" '%s' "${value}"
}

# ---------- Privilege & Modern Linux OS Gate ----------
require_root() {
  INSTALL_STAGE="privilege-check"
  if [[ "${EUID}" -eq 0 ]]; then
    return 0
  fi
  if command -v sudo >/dev/null 2>&1; then
    warn "当前为普通用户 ($(id -un))，尝试通过 sudo 提权继续..."
    exec sudo -E bash "$0" "$@"
  fi
  err "需要 root 或 sudo 权限才能管理系统服务，请使用 root 运行。"
  exit 1
}

ver_ge() {
  local raw="$1" min_maj="$2" min_min="${3:-0}"
  local maj min
  raw="${raw#v}"
  maj="$(printf '%s' "${raw}" | awk -F'[^0-9]+' '{print ($1==""?0:$1)}')"
  min="$(printf '%s' "${raw}" | awk -F'[^0-9]+' '{print ($2==""?0:$2)}')"
  if (( 10#${maj} > 10#${min_maj} )) || { (( 10#${maj} == 10#${min_maj} )) && (( 10#${min} >= 10#${min_min} )); }; then
    return 0
  fi
  return 1
}

detect_os_and_arch() {
  INSTALL_STAGE="os-check"
  if [[ "$(uname -s)" != "Linux" ]]; then
    err "Armilore 仅支持 Linux 服务器，不支持 $(uname -s)。"
    exit 1
  fi

  case "$(uname -m)" in
    x86_64|amd64)  ARCH="amd64" ;;
    aarch64|arm64) ARCH="arm64" ;;
    *) err "暂不支持的 CPU 架构: $(uname -m)（仅支持 x86_64 / arm64）。"; exit 1 ;;
  esac

  if [[ ! -d /run/systemd/system ]] || ! command -v systemctl >/dev/null 2>&1; then
    err "未检测到运行中的 systemd。Armilore 仅支持现代 systemd Linux 发行版（不支持 Alpine/OpenRC 或无 systemd 容器）。"
    exit 1
  fi

  if [[ ! -r /etc/os-release ]]; then
    err "无法读取 /etc/os-release，无法识别 Linux 发行版。"
    exit 1
  fi

  OS_ID="$(awk -F= '$1=="ID"{gsub(/"|\x27/,"",$2); print tolower($2); exit}' /etc/os-release)"
  OS_VERSION="$(awk -F= '$1=="VERSION_ID"{gsub(/"|\x27/,"",$2); print $2; exit}' /etc/os-release)"
  OS_PRETTY="$(awk -F= '$1=="PRETTY_NAME"{gsub(/"|\x27/,"",$2); print $2; exit}' /etc/os-release)"
  [[ -z "${OS_PRETTY}" ]] && OS_PRETTY="${OS_ID} ${OS_VERSION}"

  case "${OS_ID}" in
    centos)
      err "不支持 CentOS（${OS_PRETTY}）。CentOS 已停止维护，请使用 Debian 11+、Ubuntu 22.04+、OpenCloudOS 9+、Alibaba Cloud Linux 3+ 或 Rocky/AlmaLinux 9+。"
      exit 1
      ;;
    debian)
      PKG_FAMILY="apt"; FW_KIND="ufw"
      if ver_ge "${OS_VERSION}" 12 0; then
        SUPPORT_TIER="一级推荐"
      elif ver_ge "${OS_VERSION}" 11 0; then
        SUPPORT_TIER="二级兼容"
      else
        err "Debian ${OS_VERSION} 版本过老（已停止支持）。最低要求 Debian 11，推荐 Debian 12 / 13。"
        exit 1
      fi
      ;;
    ubuntu)
      PKG_FAMILY="apt"; FW_KIND="ufw"
      if ver_ge "${OS_VERSION}" 22 4; then
        SUPPORT_TIER="一级推荐"
      else
        err "Ubuntu ${OS_VERSION} 已停止标准 LTS 支持。最低要求 Ubuntu 22.04 LTS（推荐 22.04 / 24.04 LTS）。"
        exit 1
      fi
      ;;
    opencloudos)
      PKG_FAMILY="dnf"; FW_KIND="firewalld"
      if ver_ge "${OS_VERSION}" 9 0; then
        SUPPORT_TIER="一级推荐 (腾讯云)"
      else
        err "OpenCloudOS ${OS_VERSION} 版本过老。最低要求 OpenCloudOS 9+。"
        exit 1
      fi
      ;;
    alinux)
      PKG_FAMILY="dnf"; FW_KIND="firewalld"
      if ver_ge "${OS_VERSION}" 3 0; then
        SUPPORT_TIER="一级推荐 (阿里云)"
      else
        err "Alibaba Cloud Linux ${OS_VERSION} 版本过老。最低要求 Alibaba Cloud Linux 3+。"
        exit 1
      fi
      ;;
    rocky|almalinux)
      PKG_FAMILY="dnf"; FW_KIND="firewalld"
      if ver_ge "${OS_VERSION}" 9 0; then
        SUPPORT_TIER="一级推荐"
      else
        err "${OS_PRETTY} 版本过老。最低要求 9+。"
        exit 1
      fi
      ;;
    rhel|ol)
      PKG_FAMILY="dnf"; FW_KIND="firewalld"
      if ver_ge "${OS_VERSION}" 9 0; then
        SUPPORT_TIER="二级兼容"
      else
        err "${OS_PRETTY} 版本过老。最低要求 9+。"
        exit 1
      fi
      ;;
    openeuler)
      PKG_FAMILY="dnf"; FW_KIND="firewalld"
      if ver_ge "${OS_VERSION}" 22 3; then
        SUPPORT_TIER="二级兼容"
      else
        err "openEuler ${OS_VERSION} 版本过老。最低要求 openEuler 22.03 LTS+。"
        exit 1
      fi
      ;;
    anolis)
      PKG_FAMILY="dnf"; FW_KIND="firewalld"
      if ver_ge "${OS_VERSION}" 23 0; then
        SUPPORT_TIER="二级兼容"
      else
        err "Anolis OS ${OS_VERSION} 版本过老。最低要求 Anolis OS 23+。"
        exit 1
      fi
      ;;
    fedora)
      PKG_FAMILY="dnf"; FW_KIND="firewalld"
      if ver_ge "${OS_VERSION}" 40 0; then
        SUPPORT_TIER="二级兼容"
      else
        err "Fedora ${OS_VERSION} 已停止支持。最低要求 Fedora 40+。"
        exit 1
      fi
      ;;
    *)
      err "不受支持的发行版: ${OS_PRETTY} (${OS_ID})。"
      err "支持列表: Debian 11+ / Ubuntu 22.04+ / OpenCloudOS 9+ / Alibaba Cloud Linux 3+ / Rocky 9+ / AlmaLinux 9+ / openEuler 22.03+ / Anolis 23+"
      exit 1
      ;;
  esac

  ok "系统检查通过: ${OS_PRETTY} | linux/${ARCH} | ${PKG_FAMILY} | ${SUPPORT_TIER}"
}

# ---------- Base Dependencies ----------
ensure_base_deps() {
  INSTALL_STAGE="base-deps"
  local missing=()
  command -v curl >/dev/null 2>&1 || missing+=(curl)
  command -v tar >/dev/null 2>&1 || missing+=(tar)
  command -v gzip >/dev/null 2>&1 || missing+=(gzip)
  command -v openssl >/dev/null 2>&1 || missing+=(openssl)
  command -v git >/dev/null 2>&1 || missing+=(git)
  command -v ss >/dev/null 2>&1 || missing+=(ss)

  if (( ${#missing[@]} == 0 )); then
    ok "基础依赖已就绪 (curl / tar / gzip / openssl / git / ss)"
    return 0
  fi

  info "正在通过 ${PKG_FAMILY} 自动安装缺失的基础依赖: ${missing[*]} ..."
  if [[ "${PKG_FAMILY}" == "apt" ]]; then
    local pkgs=(ca-certificates curl tar gzip openssl git iproute2 procps)
    apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "${pkgs[@]}"
  else
    local pkgs=(ca-certificates curl tar gzip openssl git iproute procps-ng)
    dnf install -y -q "${pkgs[@]}"
  fi
  ok "基础依赖安装完成"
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
  local p="$1"
  if command -v ss >/dev/null 2>&1; then
    ss -tlnH 2>/dev/null | awk '{print $4}' | grep -Eq "(:|\])${p}$"
  elif command -v netstat >/dev/null 2>&1; then
    netstat -tln 2>/dev/null | awk '{print $4}' | grep -Eq ":${p}$"
  else
    return 1
  fi
}

pick_free_port() {
  local p
  for _ in $(seq 1 40); do
    p=$((13000 + RANDOM % 52535))
    if ! port_in_use "${p}"; then
      printf "%s" "${p}"
      return 0
    fi
  done
  printf "18080"
}

detect_ips() {
  LOCAL_IP="$(hostname -I 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/ && $i !~ /^127\./){print $i; exit}}')"
  [[ -z "${LOCAL_IP}" ]] && LOCAL_IP="127.0.0.1"
  PUBLIC_IP="$(curl -fsSLm 4 https://api.ipify.org 2>/dev/null || curl -fsSLm 4 https://ifconfig.me 2>/dev/null || true)"
}

detect_existing_root() {
  if [[ -n "${INSTALL_ROOT}" ]]; then
    return 0
  fi
  if [[ -f /etc/systemd/system/armilore.service ]]; then
    local found
    found="$(awk '/^WorkingDirectory=/{sub(/^WorkingDirectory=/,""); print; exit}' /etc/systemd/system/armilore.service)"
    if [[ -n "${found}" && -d "${found}" ]]; then
      INSTALL_ROOT="${found%/}"
      return 0
    fi
  fi
  if [[ -n "${BASE_DIR}" ]]; then
    INSTALL_ROOT="${BASE_DIR%/}/armilore"
  else
    INSTALL_ROOT="/opt/armilore"
  fi
}

read_existing_port() {
  local conf="${INSTALL_ROOT}/panel/conf/panel.json"
  if [[ -f "${conf}" ]]; then
    local listen
    listen="$(awk -F'"' '/"listen"/{print $4; exit}' "${conf}")"
    printf '%s' "${listen##*:}"
  fi
}

read_existing_entrance() {
  local conf="${INSTALL_ROOT}/panel/conf/panel.json"
  if [[ -f "${conf}" ]]; then
    awk -F'"' '/"entrance"/{print $4; exit}' "${conf}"
  fi
}

verify_elf_binary() {
  local path="$1"
  if [[ ! -s "${path}" ]]; then
    err "二进制文件不存在或为空: ${path}"
    exit 1
  fi
  local magic
  magic="$(od -An -tx1 -N4 "${path}" 2>/dev/null | tr -d ' \n')"
  if [[ "${magic}" != "7f454c46" ]]; then
    err "文件不是有效的 Linux ELF 可执行程序: ${path}"
    exit 1
  fi
}

verify_sha256_if_available() {
  local file="$1" expected="${2:-}"
  if [[ -z "${expected}" ]]; then
    return 0
  fi
  local actual
  actual="$(sha256sum "${file}" | awk '{print tolower($1)}')"
  expected="$(printf '%s' "${expected}" | tr '[:upper:]' '[:lower:]' | awk '{print $1}')"
  if [[ "${actual}" != "${expected}" ]]; then
    err "SHA-256 校验失败！"
    err "  期望: ${expected}"
    err "  实际: ${actual}"
    exit 1
  fi
  ok "SHA-256 完整性校验通过 (${actual:0:16}...)"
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
      "${SCRIPT_DIR}/armilore-appstore.tar.gz" \
      "${SCRIPT_DIR}/armilore-appstore"; do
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
    err "检测到已有服务或面板：${conflicts[*]}。请使用干净的服务器安装 Armilore，现有服务不会被接管或移除。"
    exit 1
  fi
}

collect_options() {
  INSTALL_STAGE="prompt"
  local default_base="${BASE_DIR:-/opt}"
  local default_port="${PANEL_PORT:-$(pick_free_port)}"
  local default_entrance="${PANEL_ENTRANCE:-$(random_alnum 12)}"

  if [[ -z "${INSTALL_ROOT}" ]]; then
    prompt_read "安装根目录 [默认 ${default_base}]: " "${default_base}" BASE_DIR
    BASE_DIR="${BASE_DIR%/}"
    INSTALL_ROOT="${BASE_DIR}/armilore"
  fi

  if [[ -f "${INSTALL_ROOT}/panel/conf/panel.json" && "${MODE}" == "install" ]]; then
    warn "检测到 ${INSTALL_ROOT} 已存在 Armilore 安装。"
    local switch_upg=""
    prompt_read "是否切换为原地平滑升级模式（保留现有配置、数据与端口）？ [Y/n]: " "Y" switch_upg
    if [[ "${switch_upg}" =~ ^[Yy]$ ]]; then
      MODE="upgrade"
      return 0
    fi
    err "已取消安装，现有面板保持不变。"
    exit 1
  fi

  require_clean_host
  prompt_read "面板监听端口 (13000-65535) [默认 ${default_port}]: " "${default_port}" PANEL_PORT
  if ! [[ "${PANEL_PORT}" =~ ^[0-9]+$ ]] || (( PANEL_PORT < 1 || PANEL_PORT > 65535 )); then
    err "无效端口: ${PANEL_PORT}"
    exit 1
  fi
  if port_in_use "${PANEL_PORT}"; then
    err "端口 ${PANEL_PORT} 已被占用，请更换端口。"
    exit 1
  fi

  prompt_read "安全入口路径 [默认 ${default_entrance}]: " "${default_entrance}" PANEL_ENTRANCE
  PANEL_ENTRANCE="${PANEL_ENTRANCE#/}"
  PANEL_ENTRANCE="${PANEL_ENTRANCE%/}"
  if [[ -z "${PANEL_ENTRANCE}" || ! "${PANEL_ENTRANCE}" =~ ^[A-Za-z0-9._-]{2,64}$ ]]; then
    err "安全入口仅允许 2-64 位字母、数字、点、横线或下划线。"
    exit 1
  fi

  if [[ -z "${INSTALL_DOCKER}" ]]; then
    if command -v docker >/dev/null 2>&1; then
      INSTALL_DOCKER="n"
    else
      prompt_read "未检测到 Docker，是否按当前发行版自动安装 Docker？ [y/N]: " "n" INSTALL_DOCKER
    fi
  fi

  echo ""
  printf "%s安装配置确认%s\n" "${C_BOLD}" "${C_RESET}"
  printf "  发行版     : %s (%s)\n" "${OS_PRETTY}" "${SUPPORT_TIER}"
  printf "  系统架构   : linux/%s (%s)\n" "${ARCH}" "${PKG_FAMILY}"
  printf "  安装路径   : %s\n" "${INSTALL_ROOT}"
  printf "  监听端口   : %s (默认启用自签 HTTPS)\n" "${PANEL_PORT}"
  printf "  安全入口   : /%s/\n" "${PANEL_ENTRANCE}"
  if [[ -n "${BIN_SOURCE}" ]]; then
    printf "  安装来源   : 本地离线二进制 (%s)\n" "${BIN_SOURCE}"
  elif [[ -n "${BIN_URL}" ]]; then
    printf "  安装来源   : 自定义地址 (%s)\n" "${BIN_URL}"
  else
    printf "  安装来源   : GitHub Release (%s)\n" "${REPO}"
  fi
  echo ""

  local confirm=""
  prompt_read "确认开始安装？ [Y/n]: " "Y" confirm
  if [[ ! "${confirm}" =~ ^[Yy]$ ]]; then
    info "已取消安装。"
    exit 0
  fi
}

# ---------- Cloud-Aware Docker Installation (Alinux 3 / OpenCloudOS 9 / Rocky / Debian / Ubuntu) ----------
install_docker_if_needed() {
  INSTALL_STAGE="docker"
  if command -v docker >/dev/null 2>&1; then
    ok "已检测到 Docker ($(docker --version 2>/dev/null | awk '{print $3}' | tr -d ','))"
    return 0
  fi
  if [[ ! "${INSTALL_DOCKER}" =~ ^[Yy]$ ]]; then
    return 0
  fi

  info "正在为 ${OS_PRETTY} 安装 Docker..."
  local docker_ok=0

  if [[ "${PKG_FAMILY}" == "apt" ]]; then
    local d_mirror="${DOCKER_MIRROR:-https://download.docker.com/linux/${OS_ID}}"
    local codename
    codename="$(awk -F= '$1=="VERSION_CODENAME"{gsub(/"|\x27/,"",$2); print $2; exit}' /etc/os-release)"
    if [[ -n "${codename}" ]]; then
      install -m 0755 -d /etc/apt/keyrings
      if curl -fsSL "${d_mirror}/gpg" -o /etc/apt/keyrings/docker.asc; then
        chmod a+r /etc/apt/keyrings/docker.asc
        printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] %s %s stable\n' \
          "$(dpkg --print-architecture)" "${d_mirror}" "${codename}" \
          >/etc/apt/sources.list.d/docker.list
        if apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-compose-plugin; then
          docker_ok=1
        fi
      fi
    fi
    if [[ "${docker_ok}" -eq 0 ]]; then
      warn "Docker CE 官方仓库不可用，尝试安装发行版自带 docker.io..."
      if apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker.io; then
        docker_ok=1
      fi
    fi
  elif [[ "${OS_ID}" == "alinux" ]]; then
    # Alibaba Cloud Linux 3: use Alibaba Cloud mirror + releasever adapter (never get.docker.com)
    dnf install -y -q dnf-plugins-core || true
    dnf install -y -q dnf-plugin-releasever-adapter --repo alinux3-plus >/dev/null 2>&1 || true
    local repo_url="${DOCKER_MIRROR:-https://mirrors.aliyun.com/docker-ce/linux/centos/docker-ce.repo}"
    if dnf config-manager --add-repo "${repo_url}" >/dev/null 2>&1; then
      # If releasever-adapter is unavailable, pin $releasever to 8 (Alinux 3 ABI)
      if ! rpm -q dnf-plugin-releasever-adapter >/dev/null 2>&1 && [[ -f /etc/yum.repos.d/docker-ce.repo ]]; then
        sed -i 's/\$releasever/8/g' /etc/yum.repos.d/docker-ce.repo
      fi
      if dnf install -y -q docker-ce docker-ce-cli containerd.io docker-compose-plugin; then
        docker_ok=1
      fi
    fi
  elif [[ "${OS_ID}" == "opencloudos" ]]; then
    # Tencent Cloud OpenCloudOS 9: prefer native repo or Tencent mirror RHEL 9 Docker CE repo
    if dnf install -y -q docker-ce docker-ce-cli containerd.io docker-compose-plugin >/dev/null 2>&1; then
      docker_ok=1
    else
      dnf install -y -q dnf-plugins-core || true
      local repo_url="${DOCKER_MIRROR:-https://mirrors.cloud.tencent.com/docker-ce/linux/rhel/docker-ce.repo}"
      if dnf config-manager --add-repo "${repo_url}" >/dev/null 2>&1; then
        [[ -f /etc/yum.repos.d/docker-ce.repo ]] && sed -i 's/\$releasever/9/g' /etc/yum.repos.d/docker-ce.repo
        if dnf install -y -q docker-ce docker-ce-cli containerd.io docker-compose-plugin; then
          docker_ok=1
        fi
      fi
    fi
    if [[ "${docker_ok}" -eq 0 ]]; then
      if dnf install -y -q docker; then
        docker_ok=1
      fi
    fi
  else
    # Rocky / AlmaLinux / RHEL / Oracle Linux / openEuler / Anolis / Fedora
    dnf install -y -q dnf-plugins-core || true
    local repo_url
    if [[ "${OS_ID}" == "fedora" ]]; then
      repo_url="${DOCKER_MIRROR:-https://download.docker.com/linux/fedora/docker-ce.repo}"
    else
      repo_url="${DOCKER_MIRROR:-https://download.docker.com/linux/rhel/docker-ce.repo}"
    fi
    if dnf config-manager --add-repo "${repo_url}" >/dev/null 2>&1; then
      if [[ "${OS_ID}" == "openeuler" || "${OS_ID}" == "anolis" ]] && [[ -f /etc/yum.repos.d/docker-ce.repo ]]; then
        sed -i 's/\$releasever/9/g' /etc/yum.repos.d/docker-ce.repo
      fi
      if dnf install -y -q docker-ce docker-ce-cli containerd.io docker-compose-plugin; then
        docker_ok=1
      fi
    fi
  fi

  if [[ "${docker_ok}" -eq 1 ]]; then
    systemctl enable --now docker >/dev/null 2>&1 || true
    if docker info >/dev/null 2>&1; then
      ok "Docker 安装并启动完成"
    else
      warn "Docker 已安装但守护进程尚未就绪，面板安装将继续。"
    fi
  else
    warn "Docker 安装失败，已跳过（不影响 Armilore 面板安装，可稍后通过面板或手动安装）。"
  fi
}

# ---------- Fetch & Stage Binary ----------
stage_binary() {
  INSTALL_STAGE="binary"
  TMP_DIR="$(mktemp -d)"
  STAGED_BIN="${TMP_DIR}/armilore"

  if [[ -n "${BIN_SOURCE}" ]]; then
    if [[ ! -f "${BIN_SOURCE}" ]]; then
      err "指定的本地二进制不存在: ${BIN_SOURCE}"
      exit 1
    fi
    info "使用本地离线二进制: ${BIN_SOURCE}"
    cp -f "${BIN_SOURCE}" "${STAGED_BIN}"
  else
    local url base
    if [[ -n "${BIN_URL}" ]]; then
      url="${BIN_URL}"
    else
      CHANNEL=stable
      base="https://github.com/${REPO}/releases/latest/download"
      info "更新渠道: $CHANNEL"
      url="$(apply_mirror "$base/armilore-linux-${ARCH}")"
    fi
    info "正在下载 Armilore 二进制 (linux/${ARCH})..."
    if ! curl --proto '=https' --proto-redir '=https' -fSL --retry 3 --connect-timeout 15 -o "${STAGED_BIN}" "${url}"; then
      err "下载失败: ${url}"
      err "无 GitHub 访问或离线部署时，请将 armilore-linux-${ARCH} 与 install.sh 放在同目录，或通过 --binary /path/to/armilore 指定。"
      exit 1
    fi
    if [[ -z "${BIN_SHA256}" && -z "${BIN_URL}" ]]; then
      local sums_url
      sums_url="$(apply_mirror "$base/SHA256SUMS.txt")"
      if ! curl --proto '=https' --proto-redir '=https' -fsSL --retry 3 --connect-timeout 10 -o "${TMP_DIR}/SHA256SUMS.txt" "${sums_url}"; then
        err "无法下载 $CHANNEL 校验清单，安装已停止。"
        exit 1
      fi
      BIN_SHA256="$(awk -v f="armilore-linux-${ARCH}" '$2 == f || $2 == ("*" f) {print $1}' "${TMP_DIR}/SHA256SUMS.txt")"
      [[ "$BIN_SHA256" =~ ^[[:xdigit:]]{64}$ ]] || { err "校验清单缺失或无效。"; exit 1; }
    fi
  fi

  verify_elf_binary "${STAGED_BIN}"
  verify_sha256_if_available "${STAGED_BIN}" "${BIN_SHA256}"
  chmod 0755 "${STAGED_BIN}"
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
    "${INSTALL_ROOT}/server" \
    "${INSTALL_ROOT}/docker" \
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
    ok "已为 SELinux 标记面板二进制上下文 (bin_t)"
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
      ok "已在 UFW 放行端口 ${port}/tcp"
    fi
  elif command -v firewall-cmd >/dev/null 2>&1 && systemctl is-active --quiet firewalld; then
    if firewall-cmd --permanent --add-port="${port}/tcp" >/dev/null 2>&1 && firewall-cmd --reload >/dev/null 2>&1; then
      ok "已在 firewalld 放行端口 ${port}/tcp"
    fi
  fi
}

sync_catalog() {
  INSTALL_STAGE="catalog"
  local catalog_dir="${INSTALL_ROOT}/panel/appstore"
  if [[ -d "${catalog_dir}/apps" && -z "${APPSTORE_SOURCE}" ]]; then
    ok "保留现有应用商店目录: ${catalog_dir}"
    return 0
  fi

  if [[ -n "${APPSTORE_SOURCE}" ]]; then
    local stage_dir="${TMP_DIR}/appstore"
    mkdir -p "${stage_dir}"
    if [[ -d "${APPSTORE_SOURCE}/apps" ]]; then
      info "正在导入本地离线应用商店目录: ${APPSTORE_SOURCE}"
      cp -a "${APPSTORE_SOURCE}/." "${stage_dir}/"
    elif [[ -f "${APPSTORE_SOURCE}" ]]; then
      info "正在解压本地离线应用商店包: ${APPSTORE_SOURCE}"
      tar -xzf "${APPSTORE_SOURCE}" -C "${stage_dir}"
      # Handle archive with single top-level directory (e.g., armilore-appstore/apps)
      if [[ ! -d "${stage_dir}/apps" ]]; then
        local inner
        inner="$(find "${stage_dir}" -mindepth 1 -maxdepth 2 -type d -name apps | head -n 1 || true)"
        if [[ -n "${inner}" ]]; then
          local parent
          parent="$(dirname "${inner}")"
          mv "${parent}" "${TMP_DIR}/appstore-flat"
          rm -rf "${stage_dir}"
          mv "${TMP_DIR}/appstore-flat" "${stage_dir}"
        fi
      fi
    else
      warn "未找到指定的应用商店来源: ${APPSTORE_SOURCE}"
      return 0
    fi
    if [[ -d "${stage_dir}/apps" ]]; then
      rm -rf "${catalog_dir}.new"
      mv "${stage_dir}" "${catalog_dir}.new"
      rm -rf "${catalog_dir}.old"
      [[ -d "${catalog_dir}" ]] && mv "${catalog_dir}" "${catalog_dir}.old"
      mv "${catalog_dir}.new" "${catalog_dir}"
      rm -rf "${catalog_dir}.old"
      ok "离线应用商店已部署至 ${catalog_dir}"
      return 0
    fi
    warn "离线商店包缺少 apps/ 目录，跳过导入。"
    return 0
  fi

  if command -v git >/dev/null 2>&1; then
    info "正在拉取在线应用商店目录..."
    local stage_dir="${TMP_DIR}/appstore"
    local repo_url
    repo_url="$(apply_mirror "https://github.com/${APPSTORE_REPO}.git")"
    if git clone --depth 1 "${repo_url}" "${stage_dir}" >/dev/null 2>&1 && [[ -d "${stage_dir}/apps" ]]; then
      mv "${stage_dir}" "${catalog_dir}"
      ok "应用商店已就绪: ${catalog_dir}"
      return 0
    fi
  fi
  warn "跳过在线应用商店拉取（可通过 --appstore armilore-appstore.tar.gz 离线导入或在面板中同步）。"
}

write_systemd_unit() {
  cat >/etc/systemd/system/armilore.service <<EOF
[Unit]
Description=Armilore Server Control Panel
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=${INSTALL_ROOT}/panel/bin/armilore serve --root ${INSTALL_ROOT}
WorkingDirectory=${INSTALL_ROOT}
Restart=always
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
}

wait_for_port() {
  local port="$1"
  for _ in $(seq 1 24); do
    if systemctl is-active --quiet armilore.service && port_in_use "${port}"; then
      return 0
    fi
    sleep 0.5
  done
  return 1
}

# ---------- Fresh Install ----------
run_install() {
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
  install -m 0755 "${STAGED_BIN}" "${target_bin}"
  ln -sf "${target_bin}" /usr/local/bin/armilore
  apply_selinux_context "${target_bin}"
  ok "二进制已安装至 ${target_bin}"

  sync_catalog

  INSTALL_STAGE="service"
  local conf_file="${INSTALL_ROOT}/panel/conf/panel.json"
  if [[ ! -f "${conf_file}" ]]; then
    cat >"${conf_file}" <<EOF
{
  "listen": "0.0.0.0:${PANEL_PORT}",
  "entrance": "${PANEL_ENTRANCE}",
  "tls_enabled": true,
  "bind_domain_enabled": false,
  "bind_domain": "",
  "locale": "zh-CN",
  "cert_mode": "self_signed"
}
EOF
    chmod 0600 "${conf_file}"
  fi

  write_systemd_unit
  systemctl enable --now armilore.service >/dev/null 2>&1

  if ! wait_for_port "${PANEL_PORT}"; then
    err "Armilore 服务未能监听端口 ${PANEL_PORT}，请执行 journalctl -u armilore -n 50 排查。"
    exit 1
  fi
  ok "armilore.service 已启动并监听端口 ${PANEL_PORT}"

  open_firewall_port "${PANEL_PORT}"
  print_summary "安装完成"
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
  if [[ ! -x "${target_bin}" ]]; then
    err "未在 ${target_bin} 找到已安装的 Armilore，请直接执行全新安装。"
    exit 1
  fi

  local existing_port
  existing_port="$(read_existing_port)"
  PANEL_PORT="${existing_port:-18080}"
  PANEL_ENTRANCE="$(read_existing_entrance)"

  info "准备原地升级 ${INSTALL_ROOT}（监听端口 ${PANEL_PORT}）..."
  ensure_base_deps
  stage_binary

  local backup_bin="${INSTALL_ROOT}/panel/bin/armilore.prev"
  INSTALL_STAGE="upgrade-stage"
  # Stage on the destination filesystem, including ext3. No preallocation or cross-device rename.
  UPGRADE_DIR="$(mktemp -d "${INSTALL_ROOT}/panel/bin/.upgrade.XXXXXXXX")"
  install -m 0755 -- "${STAGED_BIN}" "${UPGRADE_DIR}/new"
  verify_staged_copy "${STAGED_BIN}" "${UPGRADE_DIR}/new" || { err "新版本写入校验失败，原服务未停止。"; exit 1; }
  cp -p -- "${target_bin}" "${UPGRADE_DIR}/previous"
  verify_staged_copy "${target_bin}" "${UPGRADE_DIR}/previous" || { err "旧版本备份校验失败，原服务未停止。"; exit 1; }
  mv -fT -- "${UPGRADE_DIR}/previous" "${backup_bin}"
  ok "已备份当前二进制至 ${backup_bin}"

  # Preserve the deployed unit, including local overrides and service limits.
  INSTALL_STAGE="upgrade-switch"
  UPGRADE_ACTIVE=1
  systemctl stop armilore.service
  mv -fT -- "${UPGRADE_DIR}/new" "${target_bin}"
  apply_selinux_context "${target_bin}"
  systemctl start armilore.service
  wait_for_port "${PANEL_PORT}" || exit 1
  UPGRADE_ACTIVE=0

  ln -sf "${target_bin}" /usr/local/bin/armilore
  if [[ -n "${APPSTORE_SOURCE}" ]]; then
    INSTALL_STAGE="upgrade-catalog"
    info "新版已启动，开始单独同步应用商店。"
    sync_catalog
  fi

  ok "Armilore 原地升级并健康验证通过！"
  print_summary "升级完成"
}

# ---------- Safe Uninstall ----------
run_uninstall() {
  INSTALL_STAGE="uninstall"
  detect_existing_root
  warn "即将卸载 Armilore 面板 (${INSTALL_ROOT})。"
  if [[ "${PURGE_DATA}" -eq 1 ]]; then
    warn "已启用 --purge：将删除面板自身配置与数据库（${INSTALL_ROOT}/panel），但仍默认保留 sites/ 与 backup/！"
  else
    info "默认保留网站目录 (${INSTALL_ROOT}/sites)、备份 (${INSTALL_ROOT}/backup) 及面板数据 (${INSTALL_ROOT}/panel/data)。"
  fi

  local confirm=""
  prompt_read "确认继续卸载？ [y/N]: " "n" confirm
  if [[ ! "${confirm}" =~ ^[Yy]$ ]]; then
    info "已取消卸载。"
    exit 0
  fi

  systemctl disable --now armilore.service >/dev/null 2>&1 || true
  rm -f /etc/systemd/system/armilore.service /usr/local/bin/armilore
  systemctl daemon-reload >/dev/null 2>&1 || true

  rm -rf "${INSTALL_ROOT}/panel/bin" "${INSTALL_ROOT}/panel/tmp"
  if [[ "${PURGE_DATA}" -eq 1 ]]; then
    rm -rf "${INSTALL_ROOT}/panel"
  fi
  ok "Armilore 服务已卸载。业务目录 (${INSTALL_ROOT}/sites、${INSTALL_ROOT}/backup) 已保留。"
}

print_summary() {
  INSTALL_STAGE="done"
  local title="$1"
  detect_ips
  local cred_file="${INSTALL_ROOT}/panel/conf/initial-login.txt"
  local init_user="(沿用已有账户)"
  local init_pass="(沿用已有密码)"
  if [[ -f "${cred_file}" ]]; then
    init_user="$(sed -n '1p' "${cred_file}")"
    init_pass="$(sed -n '2p' "${cred_file}")"
  fi

  echo ""
  printf "%s========================================================%s\n" "${C_BLUE}" "${C_RESET}"
  printf "%s  Armilore v%s %s%s\n" "${C_BOLD}" "${VERSION}" "${title}" "${C_RESET}"
  printf "%s========================================================%s\n" "${C_BLUE}" "${C_RESET}"
  printf "  宿主机系统 : %s (%s)\n" "${OS_PRETTY}" "${SUPPORT_TIER}"
  [[ -n "${PUBLIC_IP}" ]] && printf "  公网地址   : https://%s:%s/%s/\n" "${PUBLIC_IP}" "${PANEL_PORT}" "${PANEL_ENTRANCE}"
  printf "  内网地址   : https://%s:%s/%s/\n" "${LOCAL_IP}" "${PANEL_PORT}" "${PANEL_ENTRANCE}"
  printf "  管理员     : %s\n" "${init_user}"
  printf "  初始密码   : %s\n" "${init_pass}"
  printf "  常用命令   : armilore status | armilore reset-password | armilore reset-entrance\n"
  printf "  升级/卸载  : sudo bash install.sh --upgrade | sudo bash install.sh --uninstall\n"
  if [[ "${OS_ID}" == "alinux" || "${OS_ID}" == "opencloudos" ]]; then
    printf "  云安全组   : 请确保已在云服务器控制台安全组放行 TCP %s 端口\n" "${PANEL_PORT}"
  fi
  printf "%s========================================================%s\n" "${C_BLUE}" "${C_RESET}"
  echo ""
}

main() {
  parse_args "$@"
  print_banner
  require_root "$@"
  if [[ "${MODE}" == "uninstall" ]]; then
    run_uninstall
    return 0
  fi
  detect_os_and_arch
  if [[ "${MODE}" == "docker-only" ]]; then
    INSTALL_DOCKER=y
    install_docker_if_needed
    command -v docker >/dev/null || { err "Docker 安装失败"; return 1; }
    if ! docker info >/dev/null 2>&1; then
      systemctl start docker || { err "Docker 服务启动失败"; return 1; }
      docker info >/dev/null || { err "Docker 守护进程不可用"; return 1; }
    fi
    if ! docker compose version >/dev/null 2>&1; then
      if [[ "${PKG_FAMILY}" == apt ]]; then
        DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-compose-plugin ||
          DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-compose-v2 ||
          DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-compose
      else
        dnf install -y -q docker-compose-plugin
      fi
    fi
    docker compose version || { err "请安装 Docker Compose v2 插件"; return 1; }
    return 0
  fi
  discover_local_assets
  if [[ "${MODE}" == "upgrade" ]]; then
    run_upgrade
  else
    run_install
  fi
}

main "$@"
