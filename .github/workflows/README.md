# Workflows

**`ci.yml`** runs on pushes to `main`, `v*` tags and pull requests.

- Python 3.14 checks formatting, lint and tests with coverage, without gamdl installed.
- Node.js 26 checks formatting, types, tests and the production build.
- ShellCheck checks both entrypoints. `scripts/check-privacy.py` checks Git
  ignores, Docker build contexts and Compose environments with sample data.
- Docker builds and runs both images for `linux/amd64`, including the TypeScript watcher.

**`release.yml`** — runs on a `v*` tag push or manual dispatch. Builds and
publishes both images for `linux/amd64,linux/arm64` to
`ghcr.io/<owner>/gamdl-downloader` and `ghcr.io/<owner>/gamdl-webui`, tagged
with the version, its `major.minor`, and `latest`, with build provenance and
an SBOM attached to each image.

**`gamdl-watch.yml`** — runs weekly (Monday 06:00 UTC) or on demand. Checks
PyPI for the newest `gamdl` release from 3.8 up to 4 against the version last recorded in
`.github/gamdl-version.txt`; if it's newer, rebuilds the downloader image with
that version, checks that gamdl has every option a download needs, and opens (or comments on) a single reused
tracking issue titled "gamdl update watch" — it never edits the Dockerfile's
pinned version itself, that's a deliberate human step.
