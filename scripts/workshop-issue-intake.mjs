import { createHash } from 'node:crypto'
import { appendFile, readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { parseProject } from '@arcadia-eternity/pack-loader/workshop'
import { projectDirectories } from './workshop-registry.mjs'

const approvalLabel = 'workshop:create-pr'
const intakeRoles = new Set(['maintain', 'admin'])

export function readDeclaration(body) {
  const form = /^### Declaration\r?\n\r?\n/u.exec(body)
  if (!form) throw new Error('Use the Workshop submission form with a Declaration section.')

  const fields = body.slice(form[0].length)
  // The first exact notes heading ends the JSON field. Everything after it is notes.
  const notesStart = fields.search(/\r?\n### 给审核者的备注(?=\r?\n|$)/u)
  const json = notesStart === -1 ? fields : fields.slice(0, notesStart)
  let declaration
  try {
    declaration = JSON.parse(json)
  } catch {
    throw new Error('Paste one JSON declaration in Declaration without Markdown fences.')
  }
  if (!declaration || typeof declaration !== 'object' || Array.isArray(declaration)) {
    throw new Error('Declaration must be one JSON object.')
  }
  if (Object.hasOwn(declaration, 'official') || Object.hasOwn(declaration, 'featured')) {
    throw new Error('Remove official and featured from the submitted declaration.')
  }

  const { id, kind, name } = parseProject({ ...declaration, official: false, featured: false }, 'declaration')
  return { file: `projects/${projectDirectories[kind]}/${id}.json`, name, content: `${JSON.stringify(declaration, null, 2)}\n` }
}

class GitHubError extends Error {
  constructor(method, path, status, message) {
    super(`GitHub ${method} ${path} returned ${status}${message ? ` (${message})` : ''}`)
    this.status = status
  }
}

class InvalidIntake extends Error {}

function githubApi({ server, repository, token }) {
  return async (method, path, body) => {
    const response = await fetch(`${server}/repos/${repository}${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    })
    const data = await response.json()
    if (!response.ok) throw new GitHubError(method, path, response.status, data.message)
    return data
  }
}

async function getRef(api, branch) {
  const ref = `refs/heads/${branch}`
  try {
    const data = await api('GET', `/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`)
    if (data.ref !== ref || data.object.type !== 'commit') throw new Error(`Unexpected Git ref for ${ref}.`)
    return data.object.sha
  } catch (error) {
    if (error.status === 404) return undefined
    throw error
  }
}

async function assertLiveApproval(api, { issue, label, sender }, expectedApplication) {
  const { number, body, updated_at: snapshotTime } = issue
  const current = await api('GET', `/issues/${number}`)
  if (!Object.hasOwn(current, 'body') || !['open', 'closed'].includes(current.state) || !Array.isArray(current.labels)) {
    throw new Error('GitHub did not return the fields needed to verify the live issue.')
  }
  if (current.body !== body || current.state !== 'open' ||
      !current.labels.some(item => item.name === approvalLabel && item.id === label.id)) {
    throw new InvalidIntake(`The issue was edited, closed, or unlabeled. Review the current body and reapply ${approvalLabel}.`)
  }

  // GitHub can record the timeline event a second before or after the issue snapshot.
  // Include all later transitions so a withdrawal or reapplication cannot replace the candidate.
  const snapshot = Date.parse(snapshotTime)
  const earliest = snapshot - 1_000
  const latest = snapshot + 1_000
  const transitions = []
  for (let page = 1; ; page++) {
    const events = await api('GET', `/issues/${number}/events?per_page=100&page=${page}`)
    for (const event of events) {
      if (event.label?.name !== approvalLabel || !['labeled', 'unlabeled'].includes(event.event)) continue
      const time = Date.parse(event.created_at)
      if (!Number.isFinite(time)) throw new Error(`GitHub returned an invalid ${approvalLabel} event timestamp. Retry intake.`)
      if (time >= earliest) transitions.push({ event, time })
    }
    if (events.length < 100) break
  }
  if (!transitions.length) {
    throw new Error(`GitHub did not return a usable ${approvalLabel} event. Retry intake or review the issue and reapply the label.`)
  }
  const [{ event: application, time }] = transitions
  if (transitions.length !== 1 || application.event !== 'labeled' || time > latest ||
      (Number.isSafeInteger(application.actor?.id) && application.actor.id !== sender.id) ||
      (expectedApplication !== undefined && Number.isSafeInteger(application.id) && application.id !== expectedApplication)) {
    throw new InvalidIntake(`Cannot match this run to the latest ${approvalLabel} application. Review the issue, remove the label, then wait at least three seconds before reapplying it.`)
  }
  if (!Number.isSafeInteger(application.id) || !Number.isSafeInteger(application.actor?.id)) {
    throw new Error(`GitHub did not return a usable ${approvalLabel} actor or event ID. Retry intake.`)
  }
  return application.id
}

async function assertAvailable(api, commit, { file, name }, checkName) {
  const root = await api('GET', `/git/trees/${commit.tree.sha}`)
  const directory = root.tree.find(entry => entry.path === 'projects')
  if (root.truncated || directory?.type !== 'tree') throw new Error('Cannot read the baseline projects directory.')
  const filename = file.split('/').at(-1)
  const candidates = []
  async function readTree(sha, prefix) {
    const { tree, truncated } = await api('GET', `/git/trees/${sha}`)
    if (truncated) throw new Error(`${prefix}: baseline directory is too large to verify.`)
    // Flat declarations still reserve their IDs and names on pre-migration baselines.
    for (const entry of tree) {
      if (entry.path.toLowerCase() === filename) {
        throw new Error(`${prefix}/${entry.path} already exists on the baseline. Use the regular PR process for updates.`)
      }
      if (/\.json$/i.test(entry.path)) candidates.push(entry)
    }
    return tree
  }
  const tree = await readTree(directory.sha, 'projects')
  for (const kindDirectory of Object.values(projectDirectories)) {
    const entry = tree.find(item => item.path === kindDirectory)
    if (!entry) continue
    if (entry.type !== 'tree') throw new Error(`projects/${kindDirectory}: expected a baseline directory.`)
    await readTree(entry.sha, `projects/${kindDirectory}`)
  }
  if (!checkName) return
  for (const entry of candidates) {
    if (entry.type !== 'blob' || !['100644', '100755'].includes(entry.mode)) {
      throw new Error('A baseline project declaration is not a regular file.')
    }
    const blob = await api('GET', `/git/blobs/${entry.sha}`)
    const declaration = JSON.parse(Buffer.from(blob.content, 'base64').toString('utf8'))
    if (declaration.name?.toLowerCase() === name.toLowerCase()) throw new Error(`Package ${name} already has a declaration on the default branch.`)
  }
}

const addDeclarationTree = (api, parent, { file, content }) => api('POST', '/git/trees', {
  base_tree: parent.tree.sha,
  tree: [{ path: file, mode: '100644', type: 'blob', content }],
})

async function assertIntakeCommit(api, sha, base, message, declaration) {
  const commit = await api('GET', `/git/commits/${sha}`)
  if (commit.parents.length !== 1 || commit.message !== message) {
    throw new Error('The existing issue branch or PR has a different commit. Inspect it before proceeding.')
  }
  const parentSha = commit.parents[0].sha
  if (parentSha !== base) {
    const comparison = await api('GET', `/compare/${parentSha}...${base}?per_page=1`)
    if (comparison.status !== 'ahead') throw new Error('The existing issue commit is outside the default branch history.')
  }
  const parent = await api('GET', `/git/commits/${parentSha}`)
  await assertAvailable(api, parent, declaration, false)
  const expected = await addDeclarationTree(api, parent, declaration)
  if (commit.tree.sha !== expected.sha) {
    throw new Error(`The existing issue branch or PR has changes beyond the approved declaration at ${declaration.file}. For an older flat-path submission, open a manual PR with the declaration at ${declaration.file}.`)
  }
}

async function findPullRequest(api, repository, branch) {
  const owner = repository.split('/')[0]
  const query = new URLSearchParams({ state: 'all', head: `${owner}:${branch}`, per_page: '100' })
  const pulls = await api('GET', `/pulls?${query}`)
  if (pulls.length > 1) throw new Error('Multiple PRs use the issue branch. Inspect them before proceeding.')
  return pulls[0]
}

export async function runIntake(api, event, repository) {
  const { action, label, issue, sender } = event
  if (action !== 'labeled' || label?.name !== approvalLabel || !Number.isSafeInteger(label.id) ||
      !Number.isSafeInteger(issue?.number) || issue.number < 1 ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u.test(issue.updated_at) || !Number.isFinite(Date.parse(issue.updated_at))) {
    throw new Error(`Expected a ${approvalLabel} issue labeling event.`)
  }
  if (sender?.type !== 'User') throw new Error('A human maintainer must apply the approval label.')
  const access = await api('GET', `/collaborators/${encodeURIComponent(sender.login)}/permission`)
  if (access.user?.id !== sender.id || !intakeRoles.has(access.role_name)) {
    throw new Error('The label actor must have the repository Maintain or Admin role.')
  }

  const { number, body } = issue
  // The label event is the only source of bytes for the declaration.
  const declaration = readDeclaration(body)
  const digest = createHash('sha256').update(body).digest('hex')
  const application = await assertLiveApproval(api, event)

  const branch = `workshop/issue-${number}`
  const message = `Workshop submission #${number}\n\nIssue body SHA-256: ${digest}`
  const pullBody = `Closes #${number}\n\nIssue body SHA-256 at labeling: \`${digest}\``
  const { default_branch: baseBranch } = await api('GET', '')
  const base = await getRef(api, baseBranch)
  if (!base) throw new Error('Cannot resolve the default branch.')

  function assertPullRequest(pull, expectedHead) {
    if (!pull.head?.sha || !Object.hasOwn(pull.head, 'repo') || !pull.head.ref || !pull.base?.ref || !Object.hasOwn(pull, 'body')) {
      throw new Error('GitHub did not return the fields needed to verify the PR.')
    }
    if (pull.head.repo?.full_name !== repository || pull.head.ref !== branch || pull.base.ref !== baseBranch) {
      throw new InvalidIntake('The PR does not use the expected repository and branches.')
    }
    if (pull.body !== pullBody) throw new InvalidIntake(`The PR does not have the expected closing reference and snapshot digest for issue #${number}.`)
    if (expectedHead && pull.head.sha !== expectedHead) throw new InvalidIntake('The newly created PR has an unexpected head commit.')
  }

  function assertPullStatus(pull) {
    if (pull.state === 'open' || (pull.state === 'closed' && pull.merged === true)) return
    if (pull.state === 'closed' && pull.merged === false) {
      throw new Error(`PR #${pull.number} is closed without merging. Review it and reopen it manually if appropriate, or use the manual PR process.`)
    }
    throw new Error(`GitHub did not return a usable status for PR #${pull.number}. Retry intake.`)
  }

  async function verifyPriorPull(priorPull) {
    const pull = await api('GET', `/pulls/${priorPull.number}`)
    assertPullStatus(pull)
    assertPullRequest(pull)
    await assertIntakeCommit(api, pull.head.sha, base, message, declaration)
    return pull
  }

  const priorPull = await findPullRequest(api, repository, branch)
  if (priorPull) return verifyPriorPull(priorPull)

  const parent = await api('GET', `/git/commits/${base}`)
  await assertAvailable(api, parent, declaration, true)

  let head = await getRef(api, branch)
  if (!head) {
    const tree = await addDeclarationTree(api, parent, declaration)
    const commit = await api('POST', '/git/commits', { message, tree: tree.sha, parents: [base] })
    await assertLiveApproval(api, event, application)
    try {
      await api('POST', '/git/refs', { ref: `refs/heads/${branch}`, sha: commit.sha })
      head = commit.sha
    } catch (error) {
      if (![409, 422].includes(error.status)) throw error
      head = await getRef(api, branch)
      if (!head) throw error
    }
  }
  await assertIntakeCommit(api, head, base, message, declaration)

  if (await getRef(api, baseBranch) !== base || await getRef(api, branch) !== head) {
    throw new Error(`A branch advanced during intake. Rerun the workflow to recheck ${declaration.file}.`)
  }
  await assertLiveApproval(api, event, application)
  let pull
  try {
    pull = await api('POST', '/pulls', {
      title: `Add Workshop project from issue #${number}`,
      head: branch,
      base: baseBranch,
      body: pullBody,
    })
  } catch (error) {
    if (error.status === 422) {
      const concurrentPull = await findPullRequest(api, repository, branch)
      if (concurrentPull) return verifyPriorPull(concurrentPull)
    }
    throw new Error(`${error.message}. Check the repository setting “Allow GitHub Actions to create and approve pull requests”, then rerun.`)
  }
  let currentPull
  try {
    assertPullRequest(pull, head)
    await assertLiveApproval(api, event, application)
    currentPull = await api('GET', `/pulls/${pull.number}`)
    assertPullRequest(currentPull, head)
  } catch (error) {
    if (!(error instanceof InvalidIntake)) {
      throw new Error(`Could not verify new PR #${pull.number}: ${error.message}. This run left the PR unchanged. Retry intake to verify it.`)
    }
    try {
      const closed = await api('PATCH', `/pulls/${pull.number}`, { state: 'closed' })
      if (closed.state !== 'closed') throw new Error('GitHub did not confirm closure.')
    } catch (closeError) {
      throw new Error(`${error.message} Could not close new PR #${pull.number}: ${closeError.message}. Close it manually.`)
    }
    throw new Error(`${error.message} Closed new PR #${pull.number}.`)
  }
  assertPullStatus(currentPull)
  return currentPull
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { GITHUB_EVENT_PATH, GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_STEP_SUMMARY, GH_TOKEN } = process.env
    const event = JSON.parse(await readFile(GITHUB_EVENT_PATH, 'utf8'))
    const api = githubApi({ server: GITHUB_API_URL, repository: GITHUB_REPOSITORY, token: GH_TOKEN })
    const pull = await runIntake(api, event, GITHUB_REPOSITORY)
    const result = `Workshop issue #${event.issue.number} has PR ${pull.html_url} (${pull.merged ? 'merged' : pull.state}).`
    console.log(result)
    if (GITHUB_STEP_SUMMARY) await appendFile(GITHUB_STEP_SUMMARY, `${result}\n`)
  } catch (error) {
    console.error(`Workshop intake failed: ${JSON.stringify(error.message)}`)
    process.exitCode = 1
  }
}
