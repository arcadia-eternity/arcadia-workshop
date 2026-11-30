import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { preserveIndexBytes } from './workshop-previews.mjs'
import { stageRegistry } from './workshop-registry.mjs'

const declaration = (id, kind, name = `@example/${id}`) => JSON.stringify({
  id, kind, name, source: { type: 'npm' }, title: 'Test project', summary: 'Test declaration', authors: ['example'], tags: [],
}) + '\n'

async function fixture(t) {
  const temp = await mkdtemp(join(tmpdir(), 'workshop-registry-test-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const source = join(temp, 'source')
  const staged = join(temp, 'staged')
  await mkdir(join(source, 'projects/packages'), { recursive: true })
  await mkdir(join(source, 'projects/environments'))
  await mkdir(staged)
  const write = (file, bytes) => writeFile(join(source, file), bytes)
  const config = {
    'registry.json': '{"registry":"official"}\n',
    'revocations.json': '[{"name":"@example/test.package","version":"1.0.0","reason":"Test","revokedAt":"2026-11-30T00:00:00.000Z"}]\n',
    'sdk-version': await readFile(new URL('../sdk-version', import.meta.url), 'utf8'),
  }
  for (const [file, bytes] of Object.entries(config)) await write(file, bytes)
  return { temp, source, staged, write, config }
}

test('stages original declaration bytes and preserves the four-project flat SDK index', async t => {
  const { temp, source, staged, write, config } = await fixture(t)
  const prior = join(temp, 'prior')
  await mkdir(join(prior, 'projects'), { recursive: true })
  for (const [file, bytes] of Object.entries(config)) await writeFile(join(prior, file), bytes)
  const entries = [
    ['test.package', 'package', 'packages'],
    ['test.alpha', 'environment', 'environments'],
    ['test.delta', 'package', 'packages'],
    ['test.zeta', 'environment', 'environments'],
  ]
  for (const [id, kind, directory] of entries) {
    const bytes = declaration(id, kind)
    await write(`projects/${directory}/${id}.json`, bytes)
    await writeFile(join(prior, 'projects', `${id}.json`), bytes)
  }
  await stageRegistry(source, staged)
  assert.deepEqual((await readdir(staged)).sort(), [...Object.keys(config), 'projects'].sort())
  for (const [id, kind] of entries) {
    assert.equal(await readFile(join(staged, 'projects', `${id}.json`), 'utf8'), declaration(id, kind))
  }
  const build = async directory => {
    const cli = fileURLToPath(new URL('../node_modules/@arcadia-eternity/content-sdk/bin/arcadia-content.mjs', import.meta.url))
    const output = join(directory, 'site')
    execFileSync(process.execPath, [cli, 'registry', 'build', directory, '--out', output])
    return readFile(join(output, 'index.json'), 'utf8')
  }
  const priorIndex = await build(prior)
  const stagedIndex = await build(staged)
  assert.deepEqual(JSON.parse(stagedIndex).projects.map(project => project.id), entries.map(([id]) => id).sort())
  assert.equal(preserveIndexBytes(stagedIndex, priorIndex), priorIndex)
})

test('rejects unmigrated, unexpected, misplaced, and nonregular project paths', async t => {
  for (const [file, contents, error] of [
    ['test.project.json', declaration('test.project', 'package'), /move this flat declaration/],
    ['other.jsonc', '{}', /expected only packages\/ and environments\//],
    ['packages/readme.md', '', /expected a lower-case <id>.json/],
    ['packages/TEST.PROJECT.JSON', '{}', /expected a lower-case <id>.json/],
    ['packages/test.project.json', declaration('test.project', 'environment'), /move this environment declaration to projects\/environments/],
    ['environments/test.project.json', declaration('test.other', 'environment'), /filename must equal project ID test.other/],
    ['environments/test.project.json', declaration('test.project', 'unknown'), /\.kind/],
  ]) {
    await t.test(file, async subtest => {
      const { source, staged, write } = await fixture(subtest)
      await write(`projects/${file}`, contents)
      await assert.rejects(stageRegistry(source, staged), error)
    })
  }
  for (const kind of ['directory', 'symlink']) {
    await t.test(kind, async subtest => {
      const { source, staged } = await fixture(subtest)
      const path = join(source, 'projects/packages/test.project.json')
      if (kind === 'directory') await mkdir(path)
      else await symlink(join(source, 'registry.json'), path)
      await assert.rejects(stageRegistry(source, staged), /expected a regular file/)
    })
  }
})

test('rejects duplicate IDs and package names across kind directories', async t => {
  for (const [filename, id, name, error] of [
    ['test.project.json', 'test.project', '@example/environment', /filenames must be unique/],
    ['TEST.PROJECT.JSON', 'test.project', '@example/environment', /filenames must be unique.*ignoring case/],
    ['test.other.json', 'test.other', '@example/package', /package name @example\/package must be unique/],
  ]) {
    await t.test(filename, async subtest => {
      const { source, staged, write } = await fixture(subtest)
      await write('projects/packages/test.project.json', declaration('test.project', 'package', '@example/package'))
      await write(`projects/environments/${filename}`, declaration(id, 'environment', name))
      await assert.rejects(stageRegistry(source, staged), error)
    })
  }
})
