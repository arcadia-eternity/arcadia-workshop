# Arcadia Workshop Registry

The official index of Arcadia Eternity content packages and environments.

Site: <https://arcadia-eternity.github.io/arcadia-workshop/index.json> (mirror: <https://cdn.jsdelivr.net/gh/arcadia-eternity/arcadia-workshop@site/index.json>)

The index lists reviewed project declarations and revocations. It holds no versions or archives. Clients read versions live from each project's source, and npm installs and locks them.

## Submitting a project

1. Release your project. Projects created by `arcadia-content init` include `release-pack.yml`, which commits the verified archive to the `release` branch and tags it `v<version>`. Publishing to npm is optional.
2. Write a declaration using the example below, or generate it in your project directory.

   ```sh
   npx arcadia-content workshop declare . --id your-name.your-project --tag pets
   ```

   It uses the Git repository in `package.json` as the source. Add `--npm` for a project distributed through npm.

3. Paste the declaration as plain JSON in the [Workshop submission form](https://github.com/arcadia-eternity/arcadia-workshop/issues/new?template=workshop-submit.yml). You can also open a pull request that adds only `projects/<id>.json`.

   ```json
   {
     "id": "your-name.your-project",
     "kind": "package",
     "name": "@your-scope/your-project",
     "source": { "type": "git", "url": "https://github.com/your-name/your-project" },
     "title": "Your project",
     "summary": "One or two sentences.",
     "authors": ["your-name"],
     "license": "MIT",
     "tags": ["pets"]
   }
   ```

   `kind` is `package` or `environment`. `name` is the package name. `source` is `{ "type": "git", "url": "<HTTPS repository>" }` or `{ "type": "npm" }`. The file name must equal `id`.

   Use **给审核者的备注** for optional Markdown notes. The notes are public on the issue. Intake copies only the declaration into the pull request's file changes, and the Workshop index is built from that declaration. Older issues with only **Declaration** still work.

4. For an issue submission, a maintainer reviews the declaration and requests a linked pull request. The `Check` workflow verifies your latest releases on the pull request. A maintainer reviews and merges it.

New releases appear in clients as soon as they are tagged or published. You don't need another pull request.

### Processing issue submissions

Set up the `workshop:create-pr` label under **Issues → Labels**. The workflow verifies that the person who applied the label has the repository **Maintain** or **Admin** role. Under **Settings → Actions → General → Workflow permissions**, enable **Allow GitHub Actions to create and approve pull requests** if your organization permits it. The workflow uses the repository's `GITHUB_TOKEN` to open the PR. The PR still needs human review.

1. Apply `workshop:create-pr` to the open issue to request a PR. Intake validates and commits the declaration from that label event, checking the live issue and label history before creating a branch or PR and after opening a new PR. Approval covers the full issue body, including reviewer notes. Edits to either field require a fresh label application. The commit and PR record the workflow-generated digest of the full body.
2. Review the exact diff in the linked PR before merging. Its `Closes #<number>` line closes the issue when the PR merges into the default branch. Keep the generated PR body intact so intake can verify the link and digest on retry. If GitHub shows **Approve workflows to run** in the PR merge box, a user with write access must select it to start `Check`. [GitHub's `GITHUB_TOKEN` workflow behavior](https://docs.github.com/en/actions/concepts/security/github_token#when-github_token-triggers-workflow-runs)

GitHub’s label webhook provides an issue snapshot timestamp and the actor, with no timeline event ID. Intake accepts one application by that actor within one second of the snapshot in either direction, requires that it be the only change to that label from the start of the window onward, and pins the timeline event ID across checks in the run. This correlation depends on GitHub’s timestamp precision and visible issue history. If history is temporarily unavailable, retry. For stale or ambiguous applications, review the current issue, remove the label, wait at least three seconds, then reapply it. The label requests a PR for human review. GitHub’s issue and PR APIs are separate calls, so withdrawing a request after verification also requires closing its PR.

Intake creates `workshop/issue-<number>` from the default branch and adds exactly one declaration. Release validation runs independently in `Check`. If a network or GitHub API failure interrupts verification, rerun intake to verify and reuse the existing PR. When intake confirms a mismatch or invalid approval just after creating a PR, it attempts to close that PR and reports its number if closure fails.

An unmerged closed PR blocks intake. Review it and reopen it manually if the closure was unintended and the diff is still valid, then rerun intake. Use the manual PR process if the branch belongs to an earlier snapshot or the submission has an ID or package name collision.

## Release rules

`arcadia-content registry check` applies these rules to the three newest versions:

- The release has the declared name, version and kind. Content packages ship prebuilt effects.
- It declares no install scripts. Git releases also declare no `build`, `prepare` or `prepack` script, because npm would build them on install.
- Dependencies use npm ranges, `git+https://…#semver:<range>` or a full commit, or HTTPS archives.

Hosts apply the same declaration rules again when they install. Being listed does not grant permission to run effects on official servers or in ranked play.

## Revocations

Maintainers add entries to `revocations.json` for releases that must no longer be installed. Clients refuse to install them and warn when an installed release is revoked. Prepared environments stay usable.

```json
[{ "name": "@scope/name", "version": "1.2.3", "reason": "…", "revokedAt": "2026-11-27T00:00:00.000Z" }]
```

`version` may be `*` to revoke every release.

## Tooling

The workflows install the npm version of `@arcadia-eternity/content-sdk` pinned in `sdk-version` with dependency lifecycle scripts disabled. They run the installed `arcadia-content` CLI to build and check the v2 index. `Publish` runs on every push to `main` and deploys `index.json` to Pages and the `site` branch.

Run the issue intake tests with Node.js 24.

```sh
npm install --no-save --ignore-scripts "@arcadia-eternity/pack-loader@$(cat sdk-version)"
node --test .github/scripts/workshop-issue-intake.test.mjs
```

## Third-party registries

Anyone can run a registry with the same layout and workflows. Clients add it by the HTTPS address that serves its `index.json`.
