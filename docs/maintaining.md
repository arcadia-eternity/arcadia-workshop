# Maintain the Workshop registry

## Repository layout

| Path | Role |
| --- | --- |
| [`projects/<id>.json`](../projects/) | One authoritative v2 declaration per project. The filename matches the project ID. |
| [`registry.json`](../registry.json) | Registry identity (`official`). |
| [`revocations.json`](../revocations.json) | Authoritative release revocations. |
| [`sdk-version`](../sdk-version) | npm version pin for the SDK and declaration parser. |
| [`scripts/`](../scripts/) | Issue intake, preview refresh and their tests. |
| [`.github/`](../.github/) | GitHub discovers workflows and the submission form here. |

The SDK builds `site/index.json` from the registry identity, declarations and revocations. The index carries no release versions or archives. Clients resolve releases from each project's source. The preview refresh generates the optional `site/previews.json`. Edit registry inputs in the default branch through pull requests. CI produces the site artifacts for publication.

## Processing issue submissions

Set up `workshop:create-pr` under **Issues → Labels**. Intake checks that the person who applied the label has **Maintain** or **Admin** access. Under **Settings → Actions → General → Workflow permissions**, enable **Allow GitHub Actions to create and approve pull requests** if your organization permits it. Intake opens a PR with the repository's `GITHUB_TOKEN` for human review.

1. Apply `workshop:create-pr` to an open issue after reviewing the entire body, including the notes. Intake validates the declaration from that label event, checks the live issue and label history, and adds exactly one declaration on `workshop/issue-<number>` from the default branch. Edits to either field require fresh approval. The commit and PR record the digest of the full approved issue body.
2. Review the exact PR diff before merging. Keep the generated PR body intact so intake can verify the digest and the `Closes #<number>` link on retries. Merging into the default branch closes the issue. If the merge box shows **Approve workflows to run**, someone with write access must select it to start `Check`. [GitHub workflow behavior for `GITHUB_TOKEN`](https://docs.github.com/en/actions/concepts/security/github_token#when-github_token-triggers-workflow-runs)

For stale or ambiguous approvals, review the current issue, remove the label, wait at least three seconds, then reapply it. GitHub's label webhook supplies the actor and an issue timestamp. Intake matches one application by that actor within one second in either direction, requires that it be the only change to that label from the start of the window onward, and pins that timeline event ID for rechecks before branch and PR creation and after creating a PR. Close the PR as well if you withdraw an approval after verification.

For an API or history lookup failure, rerun intake to verify and reuse an existing matching PR. When intake confirms a mismatch immediately after creating a PR, it attempts to close it and reports the PR number if closure fails. A closed, unmerged PR blocks intake. If closure was unintended and the diff is still valid, reopen the PR and rerun intake. Use a manual PR for a branch tied to an earlier snapshot or for an ID or package name collision.

## Revocations

Add an entry to `revocations.json` for a release that clients must stop installing. Clients also warn when an installed release is revoked. Prepared environments stay usable.

```json
[{ "name": "@scope/name", "version": "1.2.3", "reason": "…", "revokedAt": "2026-11-27T00:00:00.000Z" }]
```

Use `"version": "*"` to revoke every release of a package.

## Test and build locally

Run these commands from the repository root with Node.js 24. Both script test suites use fixtures. `registry check` also verifies live releases and accepts `--project <id>` to restrict the check.

```sh
npm install --no-save --ignore-scripts "@arcadia-eternity/content-sdk@$(cat sdk-version)" "@arcadia-eternity/pack-loader@$(cat sdk-version)" semver@7.8.6
node --test
npx --no-install arcadia-content registry build . --out site
npx --no-install arcadia-content registry check .
```

To refresh the local preview cache, run `node scripts/workshop-previews.mjs site`. Pass a directory containing the previous public artifact as the second argument to exercise cache reuse and index byte stability. The refresh queries public npm and GitHub metadata.

## Publish

`Publish` runs on pushes to `main`, hourly and on manual dispatch from the default branch. It publishes the same artifact to GitHub Pages and the `site` branch served by jsDelivr. An unchanged v2 index retains its bytes and timestamp. The mirror skips publication when the JSON artifacts are unchanged and requests a cache purge for both paths after an update. Cached responses may persist during propagation.

| Artifact | GitHub Pages | jsDelivr |
| --- | --- | --- |
| Index | [index.json](https://arcadia-eternity.github.io/arcadia-workshop/index.json) | [index.json](https://cdn.jsdelivr.net/gh/arcadia-eternity/arcadia-workshop@site/index.json) |
| Preview cache | [previews.json](https://arcadia-eternity.github.io/arcadia-workshop/previews.json) | [previews.json](https://cdn.jsdelivr.net/gh/arcadia-eternity/arcadia-workshop@site/previews.json) |

### Release preview cache

The optional cache maps project IDs to package names, exact v2 sources, release versions and, for GitHub projects, 40-character commit SHAs. Clients use the release's fixed thumbnail path and handle absent entries or images. Validate a cached entry's name, source and revocation status against the current index. Use live sources and normal installation checks for release availability and installability.

```json
{
  "version": 1,
  "projects": {
    "your-name.your-project": {
      "name": "@your-scope/your-project",
      "source": { "type": "npm" },
      "version": "1.2.3"
    }
  }
}
```

The refresh uses anonymous npm metadata and GitHub tag refs, including Git objects for annotated tags. It orders exact versions by SemVer, includes prereleases, accepts `<version>` or `v<version>` tags, and skips revoked versions and versions with `+build` metadata. Requests are capped at 60 for npm and 40 for GitHub, with a five-second request limit, a 45-second run budget and an 8 MiB limit per metadata response. Lookup priority rotates hourly.

When a lookup fails, a matching unrevoked prior entry may remain. Absent releases, unsupported sources and failures without eligible prior entries leave no entry. The publisher omits a cache over 2 MiB (2,097,152 UTF-8 bytes). Preview failures leave index publication available. Expect up to an hour between polls, plus any delay from upstream failures or CDN caching.

## Third-party registries

Use the same layout and workflows and configure clients with the HTTPS address that serves `index.json`. Serve the optional `previews.json` alongside it. The preview refresh supports public npm and GitHub sources. The v2 index also supports declarations for other Git hosts.
