# Release

- `ARCH-RELEASE-001` `scripts/build.ts` and `scripts/release.ts` read the files of the binary from `scripts/binary-sources.ts`, and `scripts/check-title.ts` and `scripts/release.ts` read the form of a commit title from `scripts/commit-title.ts`, so each list and each form has one source.
