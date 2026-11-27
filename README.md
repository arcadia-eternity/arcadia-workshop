# Arcadia Workshop Registry

The official index of Arcadia Eternity content packages and environments.

Site: <https://arcadia-eternity.github.io/arcadia-workshop/>

## Submitting a project

1. Publish your project to npm from GitHub Actions with provenance. Projects created by `arcadia-content init` already include `release-pack.yml`.
2. Open a pull request that adds `projects/<id>.json`:

   ```json
   {
     "id": "your-name.your-project",
     "kind": "package",
     "npm": "@your-scope/your-project",
     "title": "Your project",
     "summary": "One or two sentences.",
     "authors": ["your-github-name"],
     "license": "MIT",
     "repository": "your-github-name/your-project",
     "tags": ["pets"]
   }
   ```

   `kind` is `package` or `environment`. The file name must equal `id`.

3. The `Check` workflow verifies your latest npm releases. A maintainer reviews the declaration and merges it.

After the first merge, new npm versions are picked up within an hour. You don't need to open another pull request.

## Release rules

A version enters the index only when:

- npm's registry signature is valid.
- Its npm provenance was built by GitHub Actions from the declared `repository`, and the Sigstore certificate matches that repository and commit.
- The archive matches its integrity hash.
- `package.json` has the same name, version and repository, declares no install scripts, uses only npm version ranges for dependencies, and matches `kind`. Content packages ship prebuilt effects.

Being listed does not grant permission to run effects on official servers or in ranked play.

## Revocations

Maintainers add entries to `revocations.json` for releases that must no longer be installed. Clients warn when an installed release is revoked.

```json
[{ "npm": "@scope/name", "version": "1.2.3", "reason": "…", "revokedAt": "2026-11-27T00:00:00.000Z" }]
```

`version` may be `*` to revoke every release.

## Keys

- **Root keys** sign `root/<N>.json`. They are held offline. A new root must be signed by the threshold of both the previous root and itself.
- **Snapshot key** signs `snapshot.json` in the `Publish` workflow. It is stored in the `registry-signing` environment secret `WORKSHOP_SNAPSHOT_KEY`.

To rotate keys, generate keys with `arcadia-content registry keygen`, write the next root with `arcadia-content registry root`, and sign it with `arcadia-content registry sign` using both old and new root keys.

## Third-party registries

Anyone can run a registry with the same layout and workflows. Clients add it by its root metadata, which acts as the trust anchor.
