#!/bin/sh
# A machine's first process (under tini). It names the machine in /etc/hosts (sudo looks itself up there), relays
# 127.0.0.1:3128, where every proxy setting points, to the egress gateway's socket when the machine has a network,
# says it is ready, then idles while commands come in through docker exec.
# A machine started again (after its engine restarted) says it is ready only once this start is done
rm -f /run/machine/ready
grep -q "[[:space:]]$(hostname)\$" /etc/hosts 2>/dev/null || printf '127.0.1.1\t%s\n' "$(hostname)" >>/etc/hosts
if [ -d /run/egress ]; then
  (
    while [ ! -S /run/egress/egress.sock ]; do sleep 0.05; done
    exec socat TCP-LISTEN:3128,bind=127.0.0.1,fork,reuseaddr UNIX-CONNECT:/run/egress/egress.sock
  ) &
fi
touch /run/machine/ready
exec sleep infinity
