# Network rules

Limit what a machine may reach, or find out why a download or API call failed.

## Steps

1. By default a machine reaches the internet but never the host's own network, loopback or cloud metadata.
2. Only some hosts: create_machine with `network: {"mode": "allowlist", "allow": ["*.github.com", "deb.debian.org"]}`,
   or set_network on a running one (it holds from the next connection). Rules are names (`github.com`), `*.` names,
   addresses or CIDRs (`10.0.0.0/8`), each with an optional `:port`. `deny` wins over `allow`.
3. No network at all: create_machine with `network: {"mode": "off"}`. It can't be turned on later; make a new machine.
4. A failure that reads "connection reset", "could not resolve" or a 403 from "machines-api egress": the command's networkDenials, or get_network, list
   each refused host with the exact change that allows it. Apply it only if the task needs that host.
