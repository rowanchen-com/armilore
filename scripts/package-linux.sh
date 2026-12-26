#!/usr/bin/env bash
# Builds a self-contained offline Linux deployment bundle for Armilore (no GitHub required):
#   dist/armilore-v<version>-linux-<arch>.tar.gz
# Contains:
#   - install.sh
#   - armilore-linux-<arch>
#   - SHA256SUMS.txt
#   - armilore-appstore.tar.gz
set -Eeuo pipefail
export LC_ALL=C

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
APPSTORE_DIR="${ARMILORE_APPSTORE_DIR:-${ROOT_DIR}/../armilore-appstore}"
VERSION="${ARMILORE_VERSION:-0.0.1}"

case "$(uname -m)" in
  x86_64|amd64)  ARCH="amd64" ;;
  aarch64|arm64) ARCH="arm64" ;;
  *) echo "Unsupported build architecture: $(uname -m)" >&2; exit 1 ;;
esac

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "Run this packager on a Linux host or inside WSL2 to produce a Linux ELF binary." >&2
  exit 1
fi

OUT_DIR="${ROOT_DIR}/dist"
STAGE_DIR="$(mktemp -d)"
trap 'rm -rf -- "${STAGE_DIR}"' EXIT

echo "[1/4] Building embedded Web UI (web/dist)..."
pnpm --dir "${ROOT_DIR}/web" install --frozen-lockfile
pnpm --dir "${ROOT_DIR}/web" build

echo "[2/4] Building Rust release binary (linux/${ARCH})..."
touch "${ROOT_DIR}/src/http/spa.rs"
(cd "${ROOT_DIR}" && cargo build --locked --release)

BIN_PATH="${ROOT_DIR}/target/release/armilore"
if [[ ! -x "${BIN_PATH}" ]]; then
  echo "Release binary missing: ${BIN_PATH}" >&2
  exit 1
fi

BUNDLE_NAME="armilore-v${VERSION}-linux-${ARCH}"
BUNDLE_DIR="${STAGE_DIR}/${BUNDLE_NAME}"
mkdir -p "${BUNDLE_DIR}" "${OUT_DIR}"

echo "[3/4] Assembling offline bundle..."
install -m 0755 "${BIN_PATH}" "${BUNDLE_DIR}/armilore-linux-${ARCH}"
install -m 0755 "${ROOT_DIR}/install.sh" "${BUNDLE_DIR}/install.sh"

if [[ -d "${APPSTORE_DIR}/apps" ]]; then
  tar -czf "${BUNDLE_DIR}/armilore-appstore.tar.gz" -C "${APPSTORE_DIR}" apps
else
  echo "Warning: ${APPSTORE_DIR}/apps not found; bundle will not include offline appstore." >&2
fi

(cd "${BUNDLE_DIR}" && sha256sum "armilore-linux-${ARCH}" > SHA256SUMS.txt)

echo "[4/4] Creating archive ${OUT_DIR}/${BUNDLE_NAME}.tar.gz..."
tar -czf "${OUT_DIR}/${BUNDLE_NAME}.tar.gz" -C "${STAGE_DIR}" "${BUNDLE_NAME}"
(cd "${OUT_DIR}" && sha256sum "${BUNDLE_NAME}.tar.gz" > "${BUNDLE_NAME}.tar.gz.sha256")

echo ""
echo "Offline Linux bundle ready:"
echo "  Archive : ${OUT_DIR}/${BUNDLE_NAME}.tar.gz"
echo "  SHA256  : ${OUT_DIR}/${BUNDLE_NAME}.tar.gz.sha256"
echo ""
echo "Deploy on any supported Linux server (Debian 11+, Ubuntu 22.04+, OpenCloudOS 9+, Alibaba Cloud Linux 3+, Rocky/Alma 9+):"
echo "  scp ${OUT_DIR}/${BUNDLE_NAME}.tar.gz root@<SERVER_IP>:/tmp/"
echo "  ssh root@<SERVER_IP> 'tar -xzf /tmp/${BUNDLE_NAME}.tar.gz -C /tmp && cd /tmp/${BUNDLE_NAME} && sudo bash install.sh'"
