#!/usr/bin/env bash
# Run locally from a build directory, or use the installer produced by scripts/build.sh.
set -euo pipefail

action=install
unset ARMILORE_UPGRADE_STORE
if [[ $# -eq 1 && $1 == --upgrade ]] || [[ $# -eq 2 && $1 == --upgrade && $2 == --with-store ]]; then
    action=upgrade
    export ARMILORE_UPGRADE_STORE=1
elif [[ $# -ne 0 ]]; then
    echo '用法 / Usage: bash install.sh [--upgrade]' >&2
    exit 2
fi

case "$(uname -s)/$(uname -m)" in
    Linux/x86_64|Linux/amd64) arch=amd64 ;;
    Linux/aarch64|Linux/arm64) arch=arm64 ;;
    *) echo '需要 Linux amd64 或 arm64 / Linux amd64 or arm64 required' >&2; exit 1 ;;
esac

# Fail fast before downloading anything when invoked without root privileges.
if [[ $(id -u) -ne 0 ]]; then
    if [[ -f "$0" ]] && command -v sudo >/dev/null 2>&1; then
        echo '[Armilore] 检测到非 root 权限，正在通过 sudo 提权运行 / Re-running via sudo...'
        exec sudo -E bash "$0" "$@"
    fi
    echo '[Armilore] 需要 root 权限，请使用 sudo 运行 / Root privileges required:' >&2
    if [[ $action == upgrade ]]; then
        echo '  curl -fsSL https://github.com/rowanchen-com/armilore/releases/latest/download/install.sh | sudo bash -s -- --upgrade' >&2
    else
        echo '  curl -fsSL https://github.com/rowanchen-com/armilore/releases/latest/download/install.sh | sudo bash' >&2
    fi
    exit 1
fi

for req_cmd in curl sha256sum; do
    if ! command -v "$req_cmd" >/dev/null 2>&1; then
        echo "[Armilore] 缺少必需工具: $req_cmd / Missing required command: $req_cmd" >&2
        exit 1
    fi
done

# Release builds pin digests (and release tag) in this script. Never execute a failed download.
amd64_sha256=''
arm64_sha256=''
store_sha256=''
release_tag=''
if [[ -n $release_tag ]]; then
    download_base="https://github.com/rowanchen-com/armilore/releases/download/$release_tag"
else
    download_base='https://github.com/rowanchen-com/armilore/releases/latest/download'
fi
if [[ $arch == amd64 ]]; then
    digest=$amd64_sha256
else
    digest=$arm64_sha256
fi
file="armilore-linux-$arch"
script_dir="$(cd -- "$(dirname -- "$0")" && pwd -P)"
if [[ -z $digest ]]; then
    if [[ ! -f "$script_dir/dist/install.sh" ]]; then
        echo '请先执行 bash scripts/build.sh / Run bash scripts/build.sh first' >&2
        exit 1
    fi
    exec bash "$script_dir/dist/install.sh" "$@"
fi

work="$(mktemp -d)"
trap 'rm -f -- "$work/$file" "$work/store.tar.gz"; rmdir -- "$work"' EXIT
unset ARMILORE_STORE
printf '[Armilore] 准备安装程序 (linux/%s) ... ' "$arch"
if [[ -n $store_sha256 ]]; then
    if [[ -f "$script_dir/store.tar.gz" ]]; then
        cp -- "$script_dir/store.tar.gz" "$work/store.tar.gz"
    else
        curl --proto '=https' --proto-redir '=https' -fsSL --retry 3 --connect-timeout 15 \
            "$download_base/store.tar.gz" -o "$work/store.tar.gz"
    fi
    (cd "$work" && printf '%s  store.tar.gz\n' "$store_sha256" | sha256sum -c --status -)
    export ARMILORE_STORE="$work/store.tar.gz"
fi
if [[ -f "$script_dir/$file" ]]; then
    cp -- "$script_dir/$file" "$work/$file"
else
    curl --proto '=https' --proto-redir '=https' -fsSL --retry 3 --connect-timeout 15 \
        "$download_base/$file" -o "$work/$file"
fi
(
    cd "$work"
    printf '%s  %s\n' "$digest" "$file" | sha256sum -c --status -
)
printf 'OK (SHA-256 verified)\n'
chmod 700 "$work/$file"
if [[ -t 0 ]]; then
    "$work/$file" "$action"
elif [[ -r /dev/tty && -w /dev/tty ]] && ( : </dev/tty ) 2>/dev/null; then
    "$work/$file" "$action" </dev/tty
else
    "$work/$file" "$action"
fi
