# Submit a Workshop project

1. Release your project. Projects created by `arcadia-content init` include `release-pack.yml`, which commits the verified archive to the `release` branch and tags it `v<version>`. Publishing to npm is optional.
2. Generate a declaration in your project directory or write one using the example below.

   ```sh
   npx arcadia-content workshop declare . --id your-name.your-project --tag pets
   ```

   The command uses the Git repository in `package.json` as the source. Add `--npm` for a project distributed through npm.

3. Paste the declaration as plain JSON into **Declaration** in the [Workshop submission form](https://github.com/arcadia-eternity/arcadia-workshop/issues/new?template=workshop-submit.yml), or open a pull request that adds only `projects/<id>.json`.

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

   `kind` is `package` or `environment`. `name` is the package name. Use `{ "type": "git", "url": "<HTTPS repository>" }` for Git or `{ "type": "npm" }` for npm. Match the filename to `id`.

   **给审核者的备注** accepts optional public Markdown notes. Intake copies only the declaration into the pull request's file changes. Older issues with only **Declaration** still work.

4. A maintainer reviews the declaration and, for an issue submission, requests a linked pull request. The `Check` workflow verifies the latest releases on the pull request. A maintainer reviews and merges it.

Clients discover new releases from the source as soon as they are tagged or published. Publish an updated release to change its preview image. Submit only v2 declaration fields, which exclude images.

## Release rules

`arcadia-content registry check` inspects up to the three newest versions. It reports invalid versions and requires at least one valid release per project.

- The release has the declared name, version and kind. Content packages ship prebuilt effects.
- Releases omit install scripts. Git releases also omit `build`, `prepare` and `prepack`, which trigger builds during npm installation.
- Dependencies use npm ranges, `git+https://…#semver:<range>`, Git URLs pinned to a full commit, or HTTPS archives.

Hosts apply the same declaration rules at install time. Official servers and ranked play apply their own permissions for running effects.
