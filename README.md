# Arcadia Workshop Registry

The official index of Arcadia Eternity content packages and environments.

Site: <https://arcadia-eternity.github.io/arcadia-workshop/index.json> (mirror: <https://cdn.jsdelivr.net/gh/arcadia-eternity/arcadia-workshop@site/index.json>)

The index lists reviewed project declarations and revocations. It holds no versions or archives. Clients read versions live from each project's source, and npm installs and locks them.

## Submitting a project

1. Release your project. Projects created by `arcadia-content init` include `release-pack.yml`, which commits the verified archive to the `release` branch and tags it `v<version>`. Publishing to npm is optional.
2. Generate the declaration in your project directory:

   ```sh
   npx arcadia-content workshop declare . --id your-name.your-project --tag pets
   ```

   It uses the Git repository in `package.json` as the source. Add `--npm` for a project distributed through npm.

3. Open a pull request that adds only `projects/<id>.json`:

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

4. The `Check` workflow verifies your latest releases. A maintainer reviews the declaration and merges it.

New releases appear in clients as soon as they are tagged or published. You don't need another pull request.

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

## Third-party registries

Anyone can run a registry with the same layout and workflows. Clients add it by the HTTPS address that serves its `index.json`.
