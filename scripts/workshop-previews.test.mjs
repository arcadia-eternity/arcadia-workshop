import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { createMetadataReader, preserveIndexBytes, refreshPreviews, serializePreviews } from './workshop-previews.mjs'

const npm = { id: 'example.npm', name: '@example/pack', source: { type: 'npm' } }
const git = { id: 'example.git', name: '@example/environment', source: { type: 'git', url: 'https://github.com/example/environment' } }
const index = (projects, revocations = []) => ({ projects, revocations })
const prior = (project, version, extra) => ({ name: project.name, source: project.source, version, ...extra })
const sha = digit => digit.repeat(40)
const object = (type, digit) => ({ type, sha: sha(digit) })
const ref = (tag, type, digit) => ({ ref: `refs/tags/${tag}`, object: object(type, digit) })

test('selects the newest exact public npm version by SemVer rather than dist-tags', async () => {
  const { previews } = await refreshPreviews(index([npm]), undefined, async (url, options) => {
    assert.equal(url, 'https://registry.npmjs.org/%40example%2Fpack')
    assert.deepEqual(options, { missing: true })
    return {
      name: npm.name,
      'dist-tags': { latest: '1.9.0' },
      versions: Object.fromEntries(['1.9.0', '1.10.0', '2.0.0-beta.2', '2.0.0-beta.11', 'v9.0.0', '99'].map(v => [v, {}])),
    }
  })
  assert.deepEqual(previews, { version: 1, projects: { [npm.id]: prior(npm, '2.0.0-beta.11') } })
})

test('uses stable releases over same-version prereleases and ignores each exact revoked release', async () => {
  const metadata = { name: npm.name, versions: { '2.0.0': {}, '2.0.0-rc.1': {}, '1.9.0': {} } }
  const read = async () => metadata
  assert.equal((await refreshPreviews(index([npm]), undefined, read)).previews.projects[npm.id].version, '2.0.0')
  const { previews } = await refreshPreviews(index([npm], [{ name: npm.name, version: '2.0.0' }]), undefined, read)
  assert.equal(previews.projects[npm.id].version, '2.0.0-rc.1')
})

test('skips npm build metadata aliases before selecting or checking revocations', async () => {
  const read = async () => ({
    name: npm.name,
    versions: { '3.0.0+build': {}, '2.0.0+build': {}, '2.0.0': {}, '2.0.0-rc.1+build': {}, '1.9.0': {} },
  })
  const current = await refreshPreviews(index([npm]), undefined, read)
  assert.deepEqual(current.previews.projects[npm.id], prior(npm, '2.0.0'))
  const revoked = await refreshPreviews(index([npm], [{ name: npm.name, version: '2.0.0' }]), undefined, read)
  assert.deepEqual(revoked.previews.projects[npm.id], prior(npm, '1.9.0'))
})

test('peels annotated GitHub tags to a commit and excludes revoked, non-commit and non-release refs', async () => {
  const api = 'https://api.github.com/repos/example/environment/git/'
  const responses = new Map([
    [`${api}matching-refs/tags`, [
      ref('v2.0.0', 'tree', 'f'), ref('v20.0.0', 'commit', 'a'), ref('branch/30.0.0', 'commit', 'a'),
      ref('v1.10.0', 'tag', 'b'), ref('1.10.0', 'commit', 'e'), ref('v1.9.1', 'commit', 'a'),
    ]],
    [`${api}tags/${sha('b')}`, { sha: sha('b'), object: object('tag', 'c') }],
    [`${api}tags/${sha('c')}`, { sha: sha('c'), object: object('commit', 'd') }],
  ])
  const calls = []
  const { previews } = await refreshPreviews(index([git], [{ name: git.name, version: '20.0.0' }]), undefined, async url => {
    calls.push(url)
    return responses.get(url)
  })
  assert.deepEqual(calls, [...responses.keys()])
  assert.deepEqual(previews.projects[git.id], prior(git, '1.10.0', { commit: sha('d') }))
})

test('skips Git build metadata aliases without peeling them or substituting their commits', async () => {
  const refs = [
    ref('v3.0.0+build', 'tag', 'a'), ref('v2.0.0+build', 'commit', 'b'), ref('v2.0.0', 'commit', 'c'),
    ref('2.0.0-rc.1+build', 'commit', 'd'), ref('1.9.0', 'commit', 'e'),
  ]
  const calls = []
  const read = async url => {
    calls.push(url)
    return refs
  }
  const current = await refreshPreviews(index([git]), undefined, read)
  assert.deepEqual(current.previews.projects[git.id], prior(git, '2.0.0', { commit: sha('c') }))
  const revoked = await refreshPreviews(index([git], [{ name: git.name, version: '2.0.0' }]), undefined, read)
  assert.deepEqual(revoked.previews.projects[git.id], prior(git, '1.9.0', { commit: sha('e') }))
  assert.deepEqual(calls, Array(2).fill('https://api.github.com/repos/example/environment/git/matching-refs/tags'))
})

test('rejects cached build metadata aliases on outages for both npm and Git projects', async () => {
  const projects = {
    [npm.id]: prior(npm, '2.0.0+build'),
    [git.id]: prior(git, '2.0.0+build', { commit: sha('a') }),
  }
  const fail = async () => { throw new Error('upstream unavailable') }
  const revocations = [{ name: npm.name, version: '2.0.0' }]
  const result = await refreshPreviews(index([npm, git], revocations), { version: 1, projects }, fail, { warn: () => {} })
  assert.deepEqual(result.previews.projects, {})
  assert.deepEqual(result.stats, { resolved: 0, reused: 0, failed: 2 })
})

test('retains only matching unrevoked entries when upstream, parsing or lookup budgets fail', async () => {
  const old = { version: 1, projects: { [npm.id]: prior(npm, '1.0.0'), [git.id]: prior(git, '2.0.0', { commit: sha('d') }) } }
  const fail = async () => { throw new Error('upstream unavailable') }
  const quiet = { warn: () => {} }
  const cached = await refreshPreviews(index([npm, git]), old, fail, quiet)
  assert.deepEqual(cached.previews, old)
  assert.deepEqual(cached.stats, { resolved: 0, reused: 2, failed: 2 })

  const revocations = [{ name: npm.name, version: '1.0.0' }, { name: git.name, version: '*' }]
  const revoked = await refreshPreviews(index([npm, git], revocations), old, fail, quiet)
  assert.deepEqual(revoked.previews.projects, {})
  assert.deepEqual(revoked.stats, { resolved: 0, reused: 0, failed: 1 })

  const moved = { ...git, source: { ...git.source, url: 'https://github.com/example/new' } }
  const renamed = { ...npm, name: '@example/new' }
  const switched = { ...git, source: npm.source }
  for (const project of [moved, renamed, switched]) {
    assert.deepEqual((await refreshPreviews(index([project]), old, fail, quiet)).previews.projects, {})
  }
})

test('drops definitively absent releases and never reads unsupported Git sources', async () => {
  const unsupported = { ...git, source: { ...git.source, url: 'https://gitlab.com/example/environment' } }
  const old = { version: 1, projects: { [npm.id]: prior(npm, '1.0.0'), [git.id]: prior(unsupported, '2.0.0', { commit: sha('d') }) } }
  const called = []
  const reader = createMetadataReader(async (url, options) => {
    called.push(url)
    assert.equal(options.redirect, 'error')
    assert.ok(options.signal instanceof AbortSignal)
    assert.ok(!Object.keys(options.headers).includes('authorization'))
    return new Response('missing', { status: 404 })
  })
  const { previews, stats } = await refreshPreviews(index([npm, unsupported]), old, reader)
  assert.deepEqual(called, ['https://registry.npmjs.org/%40example%2Fpack'])
  assert.deepEqual(previews.projects, {})
  assert.equal(stats.failed, 0)
})

test('stops requesting from a rate-limited host and still reads the other public host', async () => {
  const called = []
  const reader = createMetadataReader(async url => {
    called.push(new URL(url).hostname)
    return url.startsWith('https://api.github.com/')
      ? new Response('slow down', { status: 429 })
      : Response.json({ name: npm.name, versions: { '2.0.0': {} } })
  })
  const other = { ...git, id: 'example.other', source: { ...git.source, url: 'https://github.com/example/other' } }
  const result = await refreshPreviews(index([git, other, npm]), undefined, reader, { warn: () => {} })
  assert.deepEqual(called, ['api.github.com', 'registry.npmjs.org'])
  assert.deepEqual(result.previews.projects, { [npm.id]: prior(npm, '2.0.0') })
  assert.equal(result.stats.failed, 2)
})

test('rotates lookup priority without changing published project order', async () => {
  const calls = []
  const read = async url => {
    calls.push(new URL(url).hostname)
    return url.startsWith('https://api.github.com/')
      ? [ref('v1.0.0', 'commit', 'a')]
      : { name: npm.name, versions: { '1.0.0': {} } }
  }
  const { previews } = await refreshPreviews(index([npm, git]), undefined, read, { start: 1 })
  assert.deepEqual(calls, ['api.github.com', 'registry.npmjs.org'])
  assert.deepEqual(Object.keys(previews.projects), [npm.id, git.id])
})

test('keeps exact prior v2 bytes only when the SDK index changed solely in generatedAt', async () => {
  const example = JSON.parse(await readFile(new URL('../projects/packages/official.base.json', import.meta.url), 'utf8'))
  const priorIndex = { type: 'index', spec: 2, registry: 'official', generatedAt: '2026-11-30T00:00:00.000Z', projects: [example], revocations: [] }
  const nextIndex = { ...priorIndex, generatedAt: '2026-11-30T01:00:00.000Z' }
  const oldBytes = JSON.stringify(priorIndex)
  assert.equal(preserveIndexBytes(JSON.stringify(nextIndex), oldBytes), oldBytes)
  const revokedBytes = JSON.stringify({ ...nextIndex, revocations: [{ name: example.name, version: '*', reason: 'Withdrawn', revokedAt: nextIndex.generatedAt }] })
  const changedBytes = JSON.stringify({ ...nextIndex, projects: [{ ...example, name: '@arcadia-eternity/new' }] })
  assert.equal(preserveIndexBytes(revokedBytes, oldBytes), revokedBytes)
  assert.equal(preserveIndexBytes(changedBytes, oldBytes), changedBytes)
  assert.equal(preserveIndexBytes(JSON.stringify(nextIndex), '{}'), JSON.stringify(nextIndex))
})

test('caps the serialized artifact at 2 MiB of UTF-8 bytes', () => {
  const limit = 2 * 1024 * 1024
  const artifact = sourceUrl => ({ version: 1, projects: { [git.id]: { ...prior(git, '2.0.0'), source: { type: 'git', url: sourceUrl } } } })
  const padding = limit - Buffer.byteLength(JSON.stringify(artifact('')))
  const atLimit = 'é'.repeat(Math.floor(padding / 2)) + 'a'.repeat(padding % 2)
  assert.equal(Buffer.byteLength(serializePreviews(artifact(atLimit))), limit)
  assert.throws(() => serializePreviews(artifact(`${atLimit}a`)), /previews\.json exceeds 2 MiB/)
})
