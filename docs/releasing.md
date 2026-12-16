# Releasing and CI

## Releases

`pnpm release` publishes to the server for `origin` using its `/api/v1/repos` release API. Configure the server
once per clone. Store only the name of the token environment variable in Git, never its value:

```bash
git config --local release.url https://git.example.org
git config --local release.tokenEnv RELEASE_TOKEN
```

Use the server's base URL, without `/api/v1`. `release.tokenEnv` defaults to `RELEASE_TOKEN`. To override the
destination for one run, supply both `RELEASE_URL` and `RELEASE_TOKEN`; the override ignores the local token
variable setting. `pnpm release --dry-run` checks the working tree, version, tag and notes without credentials,
pushes or uploads.

Release in this order:

1. Bump `version` in `package.json` and write its `## <version>` section in `CHANGELOG.md` (`### Minor Changes` or
   `### Patch Changes`, one bullet per change, written for the user). Commit.
2. Run `pnpm release` (`scripts/release/publish/publish.ts`) with the token in the configured environment variable.
   It pushes the branch and the tag `v<version>` to `origin`, builds the plugin and creates or updates the release
   with that CHANGELOG section and `dist/index.js` attached as `opencode-plugin-antigravity-acp-<version>.js`
   (the npm scope left out). The attached file is the whole server part; the TUI part, `dist/tui.js`, ships with
   the npm package only.
3. `git push github main v<version>`. The tag runs `publish.yml` on GitHub, which publishes
   `@josegalre/opencode-plugin-antigravity-acp` with npm trusted publishing (OIDC: no npm token anywhere, provenance
   added; a version already on npm is skipped) and creates the GitHub release with the same notes and asset name.

The GitHub repository has immutable releases on (since 0.15.1, 2026-12-14): once published, a release takes no new
file, keeps its tag, and a deleted one's tag cannot be reused; only its title and notes can change. `publish.yml`
therefore creates the release as a draft with its file and publishes it last. 0.15.1 was published before its file
and has none on GitHub; it is still available on npm.

Publishing to npm happens in CI only. The package's trusted publisher on npmjs.com names this repository
and `publish.yml` and must allow `npm publish` (newer configurations allow only `npm stage publish` by default).
`repository.url` in `package.json` must stay the GitHub repository: npm checks it against the provenance.

## CI

CI runs per tag, never per commit: pushes to `main` run nothing.

- A `v*` tag runs `.github/workflows/publish.yml`. GitHub runs `publish` and `release`. Other hosts run only
  `ready` (`pnpm ready` and `pnpm build`).
- Node runs the TypeScript scripts directly, without installed dependencies. `scripts/ci/check-publish/check-publish.ts` checks
  `GITHUB_REF_NAME` against the package version and writes `exists` to `GITHUB_OUTPUT`. Only an HTTP 404 from the
  public npm registry allows a new publish. Other lookup failures stop the job.
- `scripts/ci/github-release/github-release.ts` uses `gh` with `GH_TOKEN` to attach the publish job's `artifact/index.js` before
  publishing the draft. A rerun can finish a draft or update a published release's notes. If a published release
  lacks its immutable asset, ship a new version.
- `.github/workflows/ci.yml` runs the same gate for pull requests and manual runs.
- Actions are pinned to commit SHAs with the version in a comment; update both together. `node-version` matches
  `engines.runtime` in `package.json`.
