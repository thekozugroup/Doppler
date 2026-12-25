# Workflows

## CI

[ci.yml](ci.yml) runs on pushes to `main`, `v*` tags and pull requests.

- Python 3.14 checks formatting, lint and tests with coverage. The test
  environment omits gamdl so the daemon must keep using the CLI.
- Node.js 26 checks formatting, types, the production build and tests.
- ShellCheck checks the shell scripts. Gitleaks checks the commit history
  of the tested revision, including merges. The runner verifies the archive
  checksum first and redacts detected values. [The privacy check](../../scripts/check-privacy.py)
  verifies Git ignores, public example values, Docker build contexts, service variables and
  trial isolation with sample data.
- Docker builds both images for `linux/amd64`, then runs the web health
  check, TypeScript worker and heartbeat, package checks and the
  [offline gamdl cases](../../downloader/tests/gamdl_output/README.md).

Pushes to other branches alone do not run CI. See [local tests](../../docs/ARCHITECTURE.md#testing).

## Release images

[release.yml](release.yml) runs on a `v*` tag or manual dispatch. It tests
both projects and publishes `linux/amd64` and `linux/arm64` images to
`ghcr.io/<owner>/gamdl-downloader` and `ghcr.io/<owner>/gamdl-webui`.
Stable releases get version, major.minor and latest tags. Prereleases
get only their version tag. Images include build provenance and an SBOM.

## gamdl releases

[gamdl-watch.yml](gamdl-watch.yml) runs Mondays at 06:00 UTC or on demand.
It compares the newest stable, non-yanked gamdl 5.x release on PyPI with
[the recorded version](../gamdl-version.txt). A change triggers a pinned
downloader build, CLI checks and the offline playlist tests.

The workflow reports the result on [gamdl update watch](https://github.com/thekozugroup/Gamdldocker/issues/14)
and commits the reported version. That file records the last report.
It does not pin installations. See [update settings](../../docs/CONFIGURATION.md#updates-and-optional-services).
