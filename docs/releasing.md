# Releasing and CI

## Releases

Every version ships as a Gitea release and on npm, in this order:

1. Bump `version` in `package.json` and write its `## <version>` section in `CHANGELOG.md` (`### Minor Changes` or
   `### Patch Changes`, one bullet per change, written for the user). Commit.
2. `GITEA_TOKEN=… pnpm release` (`scripts/release.ts`; `--dry-run` only checks): it pushes the branch and the tag
   `v<version>` and creates the Gitea release with that CHANGELOG section and `dist/index.js` attached as
   `opencode-plugin-antigravity-acp-<version>.js` (the npm scope left out). The attached file is the whole server
   part; the TUI part, `dist/tui.js`, ships with the npm package only.
3. `git push github main v<version>`. The tag runs `publish.yml` on GitHub, which publishes
   `@josegalre/opencode-plugin-antigravity-acp` with npm trusted publishing (OIDC: no npm token anywhere, provenance
   added; a version already on npm is skipped) and creates the GitHub release like the Gitea one.

The GitHub repository has immutable releases on (since 0.15.1, 2026-12-14): once published, a release takes no new
file, keeps its tag, and a deleted one's tag cannot be reused; only its title and notes can change. `publish.yml`
therefore creates the release as a draft with its file and publishes it last. 0.15.1 was published before its file
and has none on GitHub; it is on npm and on the Gitea release.

Publishing happens in CI only, never from a laptop. The package's trusted publisher on npmjs.com names this repository
and `publish.yml` and must allow `npm publish` (newer configurations allow only `npm stage publish` by default).
`repository.url` in `package.json` must stay the GitHub repository: npm checks it against the provenance.

## CI

CI runs per tag, never per commit: pushes to `main` run nothing.

- A `v*` tag runs `.github/workflows/publish.yml` on both hosts: on GitHub its `publish` and `release` jobs (each runs
  `pnpm ready` first), on the Gitea mirror its `ready` job only (`pnpm ready` and `pnpm build`, on the self-hosted
  runner labelled `linux`, in host mode). Each tag leaves one run per host and no skipped run.
- `.github/workflows/ci.yml` runs the same gate for pull requests and manual runs.
- Gitea reads `.github/workflows` because the repository has no `.gitea/workflows`; adding one would make Gitea ignore
  `.github/workflows`. Publishing runs on GitHub only (npm trusts GitHub's OIDC, not Gitea's).
- Actions are pinned to commit SHAs with the version in a comment; update both together. `node-version` matches
  `engines.runtime` in `package.json`.
