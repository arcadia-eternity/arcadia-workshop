import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isExactVersion, parseIndex } from '@arcadia-eternity/pack-loader/workshop'
import { rcompare, valid } from 'semver'

const githubRepository = /^https:\/\/github\.com\/([A-Za-z0-9-]+\/[A-Za-z0-9_.-]+)$/
const commit = /^[a-f0-9]{40}$/
// SemVer strips build metadata. Require the exact release key for lookups and revocations.
const canonicalVersion = value => isExactVersion(value) && valid(value) === value
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const maxMetadataBytes = 8 * 1024 * 1024
const maxPreviewBytes = 2 * 1024 * 1024

export function createMetadataReader(fetchMetadata = fetch) {
  const deadline = AbortSignal.timeout(45_000)
  const hosts = new Map([
    ['https://registry.npmjs.org', { remaining: 60, accept: 'application/vnd.npm.install-v1+json' }],
    ['https://api.github.com', { remaining: 40, accept: 'application/vnd.github+json' }],
  ])

  return async (url, { missing = false } = {}) => {
    const budget = hosts.get(new URL(url).origin)
    if (!budget?.remaining || deadline.aborted) throw new Error('metadata request budget exhausted')
    budget.remaining--
    const response = await fetchMetadata(url, {
      headers: { accept: budget.accept },
      redirect: 'error',
      signal: AbortSignal.any([deadline, AbortSignal.timeout(5_000)]),
    })
    if (response.status === 429 || response.status === 403 || response.headers.get('x-ratelimit-remaining') === '0') {
      budget.remaining = 0
    }
    if (response.status === 404 && missing) {
      await response.body?.cancel()
      return undefined
    }
    if (response.status !== 200 || !response.body || response.headers.has('link')) {
      await response.body?.cancel()
      throw new Error(`incomplete metadata response (HTTP ${response.status})`)
    }

    const reader = response.body.getReader()
    const chunks = []
    let size = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > maxMetadataBytes) throw new Error('metadata response exceeds 8 MiB')
        chunks.push(value)
      }
      return JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
    } catch (error) {
      await reader.cancel().catch(() => {})
      throw error
    } finally {
      reader.releaseLock()
    }
  }
}

async function newestNpm(project, eligible, readMetadata) {
  const name = encodeURIComponent(project.name)
  const data = await readMetadata(`https://registry.npmjs.org/${name}`, { missing: true })
  if (data === undefined) return undefined
  if (data?.name !== project.name || !record(data.versions)) throw new Error('invalid npm version metadata')
  const version = Object.keys(data.versions).filter(eligible).sort(rcompare)[0]
  return version && { version }
}

async function peelTag(api, object, readMetadata) {
  for (let depth = 0; ; depth++) {
    if (typeof object?.sha !== 'string' || !commit.test(object.sha)) throw new Error('invalid Git object SHA')
    if (object.type === 'commit') return object.sha
    if (object.type === 'tree' || object.type === 'blob') return undefined
    if (object.type !== 'tag' || depth === 4) throw new Error('unresolved Git tag object')
    const tag = await readMetadata(`${api}/git/tags/${object.sha}`)
    if (tag?.sha !== object.sha) throw new Error('unexpected Git tag object')
    object = tag.object
  }
}

async function newestGithub(repository, eligible, readMetadata) {
  const api = `https://api.github.com/repos/${repository}`
  const refs = await readMetadata(`${api}/git/matching-refs/tags`, { missing: true })
  if (refs === undefined) return undefined
  if (!Array.isArray(refs)) throw new Error('invalid Git tag refs')
  const tags = []
  for (const ref of refs) {
    if (typeof ref?.ref !== 'string') throw new Error('invalid Git tag ref')
    const tag = /^refs\/tags\/(v?)([^/]+)$/.exec(ref.ref)
    if (tag && eligible(tag[2])) tags.push({ version: tag[2], prefixed: tag[1] === 'v', object: ref.object })
  }
  tags.sort((a, b) => rcompare(a.version, b.version) || Number(b.prefixed) - Number(a.prefixed))
  for (const tag of tags) {
    const sha = await peelTag(api, tag.object, readMetadata)
    if (sha) return { version: tag.version, commit: sha }
  }
}

function previousRelease(previous, project, eligible) {
  const entry = Object.hasOwn(previous, project.id) ? previous[project.id] : undefined
  if (entry?.name !== project.name || !record(entry.source) || !eligible(entry.version)) return undefined
  if (entry.source.type !== project.source.type || entry.source.url !== project.source.url) return undefined
  if (Object.keys(entry.source).length !== Object.keys(project.source).length) return undefined
  if (project.source.type === 'git') {
    if (typeof entry.commit === 'string' && commit.test(entry.commit)) return { version: entry.version, commit: entry.commit }
  } else if (entry.commit === undefined) {
    return { version: entry.version }
  }
}

export async function refreshPreviews(index, previous, readMetadata, { warn = console.warn, start = 0 } = {}) {
  const oldProjects = previous?.version === 1 && record(previous.projects) ? previous.projects : {}
  const revoked = new Map()
  for (const { name, version } of index.revocations) {
    if (!revoked.has(name)) revoked.set(name, new Set())
    revoked.get(name).add(version)
  }
  const releases = new Map()
  const stats = { resolved: 0, reused: 0, failed: 0 }
  for (let offset = 0; offset < index.projects.length; offset++) {
    const project = index.projects[(start + offset) % index.projects.length]
    const denied = revoked.get(project.name)
    if (denied?.has('*')) continue
    const repository = project.source.type === 'git' && githubRepository.exec(project.source.url)?.[1]
    if (project.source.type === 'git' && !repository) continue
    const eligible = version => canonicalVersion(version) && !denied?.has(version)
    let release
    try {
      release = repository
        ? await newestGithub(repository, eligible, readMetadata)
        : await newestNpm(project, eligible, readMetadata)
      if (release) stats.resolved++
    } catch (error) {
      stats.failed++
      release = previousRelease(oldProjects, project, eligible)
      if (release) stats.reused++
      warn(`${project.id}: preview lookup failed (${error.name}); ${release ? 'reusing prior release' : 'omitting preview'}`)
    }
    if (release) releases.set(project.id, { name: project.name, source: project.source, ...release })
  }
  const projects = index.projects.filter(project => releases.has(project.id))
    .map(project => [project.id, releases.get(project.id)])
  return { previews: { version: 1, projects: Object.fromEntries(projects) }, stats }
}

export function preserveIndexBytes(current, previous) {
  if (!previous) return current
  try {
    const prior = JSON.parse(previous)
    const { generatedAt } = JSON.parse(current)
    if (previous === JSON.stringify(prior) && current === JSON.stringify({ ...prior, generatedAt })) {
      parseIndex(prior)
      return previous
    }
  } catch {
    // A missing or invalid previous artifact cannot replace the authoritative SDK output.
  }
  return current
}

export function serializePreviews(previews) {
  const json = JSON.stringify(previews)
  if (Buffer.byteLength(json) > maxPreviewBytes) throw new Error('previews.json exceeds 2 MiB')
  return json
}

async function readPrevious(directory, name) {
  if (!directory) return undefined
  try {
    const bytes = await readFile(join(directory, name), 'utf8')
    if (name === 'previews.json' && Buffer.byteLength(bytes) > maxPreviewBytes) throw new Error('cache too large')
    return bytes
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn(`Could not read prior ${name}.`)
  }
}

async function main(site, previousSite) {
  const indexPath = join(site, 'index.json')
  const current = await readFile(indexPath, 'utf8')
  const index = parseIndex(JSON.parse(current))
  const previousIndex = await readPrevious(previousSite, 'index.json')
  const indexBytes = preserveIndexBytes(current, previousIndex)
  if (indexBytes !== current) {
    const temporaryIndex = join(site, '.index.json.tmp')
    await writeFile(temporaryIndex, indexBytes)
    await rename(temporaryIndex, indexPath)
  }

  const previousBytes = await readPrevious(previousSite, 'previews.json')
  let previous
  try {
    if (previousBytes) previous = JSON.parse(previousBytes)
  } catch {
    console.warn('Could not parse prior previews.json.')
  }
  // Rotate lookup order so projects beyond a request budget get a turn on later runs.
  const start = Math.floor(Date.now() / 3_600_000)
  const { previews, stats } = await refreshPreviews(index, previous, createMetadataReader(), { start })
  const bytes = serializePreviews(previews)
  const temporaryPreviews = join(site, '.previews.json.tmp')
  await writeFile(temporaryPreviews, bytes)
  await rename(temporaryPreviews, join(site, 'previews.json'))
  console.log(`Preview cache: ${stats.resolved} resolved, ${stats.reused} reused, ${stats.failed} lookup failures.`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv[2], process.argv[3])
}
