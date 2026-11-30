#!/bin/sh
# Turns a Debian, Ubuntu or Alpine image into a machine, as root at build time: the user "user" (passwordless sudo),
# the tools the API's features lean on, the init, the proxy settings, and a note of which distro it is.
set -e
if command -v apt-get >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y --no-install-recommends bash ca-certificates curl perl-base procps socat sudo tini util-linux
  rm -rf /var/lib/apt/lists/*
  distro=debian
elif command -v apk >/dev/null 2>&1; then
  apk add --no-cache bash ca-certificates curl perl procps socat sudo tini util-linux-misc
  distro=alpine
else
  echo "machines-api: this image has neither apt nor apk, so it can't become a machine: start from a Debian, Ubuntu or Alpine image" >&2
  exit 1
fi
# The base's own users stay as they are (node, ubuntu…): "user" is added beside them
if ! id user >/dev/null 2>&1; then
  if command -v useradd >/dev/null 2>&1; then useradd --create-home --shell /bin/bash user; else adduser -D -s /bin/bash user; fi
fi
mkdir -p /etc/sudoers.d
printf 'user ALL=(ALL) NOPASSWD:ALL\n' >/etc/sudoers.d/90user && chmod 440 /etc/sudoers.d/90user
mkdir -p /run/machine/pids && chmod 1777 /run/machine/pids
chmod 755 /usr/local/lib/machine/*.sh
sh /usr/local/lib/machine/proxy.sh
mkdir -p /usr/local/sbin
for name in poweroff halt reboot; do ln -sf /usr/local/lib/machine/poweroff.sh "/usr/local/sbin/$name"; done
ln -sf "$(command -v tini)" /usr/local/lib/machine/tini
echo "$distro" >/usr/local/lib/machine/distro
