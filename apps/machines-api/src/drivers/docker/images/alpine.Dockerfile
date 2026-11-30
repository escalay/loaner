# A machine: Alpine with the user "user" (passwordless sudo) and the same base tools as the Debian one.
FROM alpine:3.24
RUN apk add --no-cache bash ca-certificates curl perl procps socat sudo tini util-linux-misc \
  && adduser -D -s /bin/bash -u 1000 user \
  && mkdir -p /etc/sudoers.d && printf 'user ALL=(ALL) NOPASSWD:ALL\n' >/etc/sudoers.d/90user && chmod 440 /etc/sudoers.d/90user \
  && mkdir -p /run/machine/pids && chmod 1777 /run/machine/pids
COPY machine-init.sh proxy.sh poweroff.sh /usr/local/lib/machine/
RUN sh /usr/local/lib/machine/proxy.sh && chmod 755 /usr/local/lib/machine/*.sh \
  && mkdir -p /usr/local/sbin && for name in poweroff halt reboot; do ln -sf /usr/local/lib/machine/poweroff.sh /usr/local/sbin/$name; done
ENV PATH=/home/user/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin LANG=C.UTF-8
WORKDIR /home/user
LABEL machines-api.image=guest
ENTRYPOINT ["/sbin/tini", "--", "/usr/local/lib/machine/machine-init.sh"]
