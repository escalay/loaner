#!/bin/sh
# What every networked machine's tools read to find the way out: apt, sudo (which keeps these), and new shells.
set -e
printf 'Acquire::http::Proxy "http://127.0.0.1:3128";\nAcquire::https::Proxy "http://127.0.0.1:3128";\n' >/etc/apt/apt.conf.d/90machines-proxy 2>/dev/null || true
printf 'Defaults env_keep += "http_proxy https_proxy HTTP_PROXY HTTPS_PROXY no_proxy NO_PROXY NODE_USE_ENV_PROXY DEBIAN_FRONTEND"\n' >/etc/sudoers.d/90machines-proxy
chmod 440 /etc/sudoers.d/90machines-proxy
