#!/usr/bin/env bash
# Host-only safety net shared by every installer; never run inside the app image.
set -euo pipefail

if [ "${LESSWATCH_SKIP_SWAP:-0}" = 1 ]; then
  echo 'Automatic swap setup disabled (LESSWATCH_SKIP_SWAP=1).'
  exit 0
fi
if [ "$(id -u)" -ne 0 ]; then
  echo 'Host swap setup needs root; run sudo bash scripts/ensure-memory.sh if needed.'
  exit 0
fi
if [ -f /.dockerenv ] || [ "${CLOUD_SHELL:-false}" = true ] ||
   { command -v systemd-detect-virt >/dev/null 2>&1 && systemd-detect-virt --container --quiet; }; then
  echo 'Managed/container environment: leaving host swap unchanged.'
  exit 0
fi

ram_mb=$(free -m | awk '/^Mem:/{print $2}')
swap_mb=$(free -m | awk '/^Swap:/{print $2}')
if [ -z "$ram_mb" ] || [ -z "$swap_mb" ]; then
  echo 'Cannot determine host memory; leaving swap unchanged.'
  exit 0
fi
if [ "$ram_mb" -ge 8192 ]; then
  echo "Host memory verified (${ram_mb} MiB RAM); no swap added."
  exit 0
fi

swapfile=/var/lib/lesswatch/swapfile
if [ "$swap_mb" -eq 0 ]; then
  available_kb=$(df -Pk /var/lib | awk 'NR==2{print $4}')
  if [ "${available_kb:-0}" -lt 3145728 ]; then
    echo 'WARNING: Not enough free disk for 2 GiB swap plus 1 GiB headroom; swap unchanged.'
    exit 0
  fi
  if [ -e "$swapfile" ]; then
    echo "WARNING: Inactive $swapfile already exists; inspect it before enabling swap."
    exit 0
  fi
  install -d -m 0700 /var/lib/lesswatch
  # noclobber prevents truncating a file created concurrently by another installer.
  (set -C; umask 077; : > "$swapfile")
  if ! fallocate -l 2G "$swapfile" || ! mkswap "$swapfile" || ! swapon "$swapfile"; then
    echo "WARNING: Host rejected swap setup; inspect $swapfile. No existing swap was changed."
    exit 0
  fi
  echo 'Enabled 2 GiB emergency swap. Swap helps avoid OOM; it does not replace RAM.'
else
  echo "Preserving existing swap (${swap_mb} MiB)."
fi

if swapon --show=NAME --noheadings | grep -qx "$swapfile"; then
  if ! grep -qE '^/var/lib/lesswatch/swapfile[[:space:]]' /etc/fstab; then
    printf '%s none swap sw 0 0\n' "$swapfile" >> /etc/fstab
  fi
fi
printf 'vm.swappiness=10\n' > /etc/sysctl.d/90-lesswatch-memory.conf
sysctl -p /etc/sysctl.d/90-lesswatch-memory.conf
