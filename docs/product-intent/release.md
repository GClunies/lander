# Release

- `PROD-RELEASE-001` A push to `main` whose checks pass, and whose commits since the last release change a file of the binary, publishes a GitHub Release `v<version>` of the commit of the push.
- `PROD-RELEASE-002` A file of the binary is a file whose hash makes the build of the binary, so a change to a doc that the binary does not hold changes no file of the binary.
- `PROD-RELEASE-003` Each release has two assets: `lander-darwin-arm64`, the binary for macOS on Apple silicon, and `lander-darwin-arm64.sha256`, its SHA-256 checksum, which `shasum -a 256 -c` checks.
- `PROD-RELEASE-004` The notes of a release are the list of merged PRs that GitHub generates.
- `PROD-RELEASE-005` The version of a release is the version of the last release with the largest bump of the commits since that release: a breaking change gives a major bump, a `feat` commit gives a minor bump, and each other commit that changes a file of the binary gives a patch bump.
- `PROD-RELEASE-006` A commit that changes no file of the binary counts for no bump, also a `feat` commit or a breaking change.
- `PROD-RELEASE-007` A commit marks a breaking change with a `!` before the colon of its title, for example `feat(cli)!: <subject>`, or with a `BREAKING CHANGE:` line in its body.
- `PROD-RELEASE-008` A push whose commits since the last release change no file of the binary publishes no release.
- `PROD-RELEASE-009` The first release is `v0.1.0`.
- `PROD-RELEASE-010` A push of a commit that a release holds already publishes no second release, also when its checks run again.
- `PROD-RELEASE-011` The binary of a release prints the version of its release with `lander --version`, and each other build prints `source`.
- `PROD-RELEASE-012` The install of the README downloads the binary with `curl`, which marks no download for quarantine, so macOS shows no Gatekeeper prompt when the binary first runs.
