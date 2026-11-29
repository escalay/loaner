# A machine: Debian 13 with the user "user" (passwordless sudo), the tools the API's own features lean on (bash, perl,
# procps, setsid) and socat for the egress relay. Built by the docker driver itself, from this folder.
FROM debian:trixie-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends bash ca-certificates curl less procps socat sudo tini util-linux xz-utils \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --create-home --shell /bin/bash --uid 1000 user \
  && usermod -aG sudo user \
  && printf 'user ALL=(ALL) NOPASSWD:ALL\n' >/etc/sudoers.d/90user && chmod 440 /etc/sudoers.d/90user \
  && mkdir -p /run/machine/pids && chmod 1777 /run/machine/pids
COPY machine-init.sh proxy.sh poweroff.sh /usr/local/lib/machine/
RUN sh /usr/local/lib/machine/proxy.sh && chmod 755 /usr/local/lib/machine/*.sh \
  && mkdir -p /usr/local/sbin && for name in poweroff halt reboot; do ln -sf /usr/local/lib/machine/poweroff.sh /usr/local/sbin/$name; done
ENV PATH=/home/user/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin LANG=C.UTF-8 DEBIAN_FRONTEND=noninteractive
WORKDIR /home/user
LABEL machines-api.image=guest
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/lib/machine/machine-init.sh"]
