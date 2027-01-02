# Security

Loaner runs other people's and agents' code, so a flaw in it can reach the machine it runs on. The README's
[Security](README.md#security) section says what is walled off from what.

## Reporting a vulnerability

Report it privately on GitHub: this repository's Security tab, then "Report a vulnerability". Please don't open an
issue or a pull request for it. If the Security tab has no such button, open an issue that asks for a private way to
report a flaw and leaves out what it is; the reply gives you one. The fix ships as a release, and its advisory says
which versions to leave.

## Supported versions

The latest release. `GET /api/v1/updates` says whether a newer one is out, and the updater installs it.

## Checking the image

Every image is signed with cosign, keyless, by this repository's release workflow on `main`, and carries build
provenance and an SBOM. Check one before you run it, with cosign 3 or newer (cosign 2 can't read these signatures
and says "no signatures found"):

<!-- x-release-please-start-version -->
```sh
cosign verify ghcr.io/escalay/loaner:0.10.0 \
  --certificate-identity https://github.com/escalay/loaner/.github/workflows/release.yml@refs/heads/main \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
gh attestation verify oci://ghcr.io/escalay/loaner:0.10.0 --repo escalay/loaner
```
<!-- x-release-please-end -->

The SDK on npm (`loaner`) is published by the same workflow with provenance: `npm audit signatures` checks it.

## What runs where

- The Loaner container is privileged: it runs its own Docker engine, and every container machine is a container of
  that engine, never of the host's. `DOCKER_RUNTIME=runsc` runs each of them under gVisor, a user-space kernel, for
  code you don't trust.
- A container machine has no network device. It reaches out only through the egress gateway, which applies the
  machine's policy (`open` never reaches private, loopback or cloud metadata addresses).
- The updater is the one container with the host's Docker socket. It installs only a release whose `release.json`
  and image are signed by this repository's workflow.
