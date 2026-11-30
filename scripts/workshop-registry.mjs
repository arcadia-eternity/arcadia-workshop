import { spawnSync } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseProject, projectIdPattern } from '@arcadia-eternity/pack-loader/workshop'

export const projectDirectories = { package: 'packages', environment: 'environments' }

async function readRegistryFile(root, file) {
  const path = join(root, file)
  const info = await lstat(path)
  if (!info.isFile() || info.size > 1024 * 1024) throw new Error(`${file}: expected a regular file up to 1 MiB.`)
  return readFile(path)
}

export async function stageRegistry(source, staged) {
  const projects = join(source, 'projects')
  if (!(await lstat(projects)).isDirectory()) throw new Error('projects: expected a regular directory.')
  const directories = await readdir(projects)
  for (const entry of directories) {
    if (Object.values(projectDirectories).includes(entry)) continue
    if (/\.json$/i.test(entry)) {
      throw new Error(`projects/${entry}: move this flat declaration into projects/packages/ or projects/environments/ according to its kind.`)
    }
    throw new Error(`projects/${entry}: expected only packages/ and environments/ under projects/.`)
  }

  const files = new Map()
  for (const [kind, directory] of Object.entries(projectDirectories)) {
    // Git omits a kind directory when it has no declarations.
    if (!directories.includes(directory)) continue
    const prefix = `projects/${directory}`
    const path = join(source, prefix)
    if (!(await lstat(path)).isDirectory()) throw new Error(`${prefix}: expected a regular directory.`)
    for (const filename of await readdir(path)) {
      const file = `${prefix}/${filename}`
      const key = filename.toLowerCase()
      const previous = files.get(key)
      if (previous) throw new Error(`${file} and ${previous.file}: project filenames must be unique across both kinds, ignoring case.`)
      files.set(key, { file, filename, kind })
    }
  }

  const names = new Map()
  await mkdir(join(staged, 'projects'))
  for (const { file, filename, kind } of files.values()) {
    const id = filename.slice(0, -'.json'.length)
    if (!filename.endsWith('.json') || !projectIdPattern.test(id)) {
      throw new Error(`${file}: expected a lower-case <id>.json declaration directly inside the kind directory.`)
    }
    const bytes = await readRegistryFile(source, file)
    let declaration
    try {
      declaration = JSON.parse(bytes)
    } catch (error) {
      throw new Error(`${file}: invalid JSON (${error.message}).`)
    }
    const project = parseProject({ official: false, featured: false, ...declaration }, file)
    if (project.id !== id) throw new Error(`${file}: filename must equal project ID ${project.id}.`)
    if (project.kind !== kind) throw new Error(`${file}: move this ${project.kind} declaration to projects/${projectDirectories[project.kind]}/.`)
    const key = project.name.toLowerCase()
    const previous = names.get(key)
    if (previous) throw new Error(`${file} and ${previous}: package name ${project.name} must be unique across both kinds.`)
    names.set(key, file)
    await writeFile(join(staged, 'projects', filename), bytes)
  }
  for (const file of ['registry.json', 'revocations.json', 'sdk-version']) {
    await writeFile(join(staged, file), await readRegistryFile(source, file))
  }
}

async function runRegistry(operation, args) {
  if (operation !== 'check' && (operation !== 'build' || args.length)) {
    throw new Error('Usage: node scripts/workshop-registry.mjs build | check [--project <id>]...')
  }
  const source = await realpath(process.cwd())
  const temp = await realpath(tmpdir())
  const subpath = relative(source, temp)
  if (!subpath || (!isAbsolute(subpath) && subpath !== '..' && !subpath.startsWith(`..${sep}`))) {
    throw new Error('Set the system temporary directory outside the registry checkout.')
  }
  const staged = await mkdtemp(join(temp, 'arcadia-workshop-registry-'))
  try {
    await stageRegistry(source, staged)
    const cli = join(source, 'node_modules', '@arcadia-eternity', 'content-sdk', 'bin', 'arcadia-content.mjs')
    // Only the fixed, generated site/ directory is passed to the SDK's output writer.
    const options = operation === 'build' ? ['--out', join(source, 'site')] : args
    const result = spawnSync(process.execPath, [cli, 'registry', operation, staged, ...options], { stdio: 'inherit' })
    if (result.error) throw result.error
    return result.status ?? 1
  } finally {
    await rm(staged, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await runRegistry(process.argv[2], process.argv.slice(3))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
