import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { readDeclaration, runIntake } from './workshop-issue-intake.mjs'

const repository = 'arcadia-eternity/arcadia-workshop'
const branch = 'workshop/issue-42'
const label = { name: 'workshop:create-pr', id: 456 }
const appliedAt = '2026-11-30T12:00:00Z'
const project = {
  id: 'your-name.your-project',
  kind: 'package',
  name: '@your-scope/your-project',
  source: { type: 'git', url: 'https://github.com/your-name/your-project' },
  title: 'Your project',
  summary: 'One or two sentences.',
  authors: ['your-name'],
  tags: ['pets'],
}
const form = value => `### Declaration\n\n${JSON.stringify(value)}`
const withNotes = (declaration, notes) => `${declaration}\n\n### 给审核者的备注\n\n${notes}`
const httpError = status => Object.assign(new Error(`GitHub returned ${status}`), { status })

function fixture(body = form(project)) {
  const issue = { number: 42, body, labels: [label], state: 'open', updated_at: appliedAt }
  const sender = { id: 123, login: 'maintainer', type: 'User' }
  const event = { action: 'labeled', label, sender, issue: structuredClone(issue) }
  const refs = new Map([['main', 'base']])
  const commits = new Map([['base', { tree: { sha: 'baseline' } }]])
  const files = [
    { path: 'packages', type: 'tree', sha: 'packages' },
    { path: 'environments', type: 'tree', sha: 'environments' },
  ]
  const packages = [{ path: 'existing.json', type: 'blob', mode: '100644', sha: 'existing-blob' }]
  const environments = []
  const blob = { name: 'existing-package' }
  const calls = []
  const pulls = []
  const timeline = [{ id: 100, event: 'labeled', label, actor: sender, created_at: appliedAt }]
  const state = { issue, event, refs, commits, files, packages, environments, blob, calls, pulls, timeline, role: 'maintain' }

  async function api(method, path, data) {
    calls.push({ method, path, data })
    if (path === '/collaborators/maintainer/permission') return { user: sender, permission: 'write', role_name: state.role }
    if (path.startsWith('/issues/42/events?')) {
      if (pulls.length && state.missingLabelHistory) return []
      if (pulls.length && state.changedLabelHistoryId) return [{ ...timeline[0], id: 105 }]
      return timeline
    }
    if (path === '/issues/42') {
      if (pulls.length && state.verificationFailure === 'issue') throw new TypeError('fetch failed')
      if (calls.filter(call => call.path === path).length === state.editOnIssueRead) {
        issue.body = form({ ...project, title: 'Edited during intake' })
      }
      return issue
    }
    if (path === '') return { default_branch: 'main' }
    if (path.startsWith('/git/ref/heads/')) {
      const ref = path.slice('/git/ref/heads/'.length)
      if (!refs.has(ref)) throw httpError(404)
      return { ref: `refs/heads/${ref}`, object: { type: 'commit', sha: refs.get(ref) } }
    }
    if (path.startsWith('/git/commits/')) return commits.get(path.slice('/git/commits/'.length))
    if (path === '/compare/base...new-base?per_page=1') return { status: 'ahead' }
    if (path === '/git/trees/baseline' || path === '/git/trees/new-baseline') {
      return { tree: [{ path: 'projects', type: 'tree', sha: 'projects' }] }
    }
    if (path === '/git/trees/projects') return { tree: files }
    if (path === '/git/trees/packages') return { tree: packages }
    if (path === '/git/trees/environments') return { tree: environments }
    if (path === '/git/blobs/existing-blob') return { content: Buffer.from(JSON.stringify(blob)).toString('base64') }
    if (path === '/git/trees') return { sha: createHash('sha1').update(JSON.stringify(data)).digest('hex') }
    if (path === '/git/commits') {
      commits.set('intake', { ...data, tree: { sha: data.tree }, parents: data.parents.map(sha => ({ sha })) })
      return { sha: 'intake' }
    }
    if (path === '/git/refs') {
      assert.equal(data.ref, `refs/heads/${branch}`)
      assert.equal(refs.has(branch), false)
      refs.set(branch, data.sha)
      if (state.raceRefCreation) throw httpError(422)
      return {}
    }
    if (path.startsWith('/pulls?')) {
      assert.equal(new URLSearchParams(path.split('?')[1]).get('head'), `arcadia-eternity:${branch}`)
      return pulls
    }
    if (path === '/pulls') {
      if (state.blockPrCreation) throw httpError(403)
      if (state.editDuringPrCreation) issue.body = form({ ...project, title: 'Edited after the final live check' })
      if (state.reapplyDuringPrCreation) {
        timeline.push(
          { ...timeline[0], id: 101, event: 'unlabeled', created_at: '2026-11-30T12:00:01Z' },
          { ...timeline[0], id: 102, created_at: '2026-11-30T12:00:02Z' },
        )
      }
      const pull = {
        number: 123,
        head: { repo: { full_name: repository }, ref: data.head, sha: refs.get(data.head) },
        base: { ref: data.base },
        body: data.body,
        state: 'open',
        merged: false,
        html_url: `https://github.com/${repository}/pull/123`,
      }
      pulls.push(pull)
      if (state.racePrCreation) throw httpError(422)
      return pull
    }
    if (path === '/pulls/123' && method === 'GET') {
      if (state.verificationFailure === 'pull') throw httpError(503)
      if (state.changedPrHead) pulls[0].head.sha = 'unexpected'
      return pulls[0]
    }
    if (path === '/pulls/123' && method === 'PATCH') {
      if (state.blockPrClosure) throw httpError(403)
      assert.deepEqual(data, { state: 'closed' })
      pulls[0].state = data.state
      return pulls[0]
    }
    throw new Error(`Unexpected call ${method} ${path}`)
  }

  return Object.assign(state, {
    run: () => runIntake(api, event, repository),
    writes: path => calls.filter(call => call.method === 'POST' && (!path || call.path === path)),
  })
}

test('reads a legacy declaration-only issue and derives the filename from the v2 declaration', () => {
  const declaration = readDeclaration(`${form(project).replaceAll('\n', '\r\n')}\r\n`)
  assert.equal(declaration.file, 'projects/packages/your-name.your-project.json')
  assert.deepEqual(JSON.parse(declaration.content), project)
})

test('accepts an empty notes field and the GitHub no-response placeholder', () => {
  for (const notes of ['', ' \n', '_No response_']) {
    assert.deepEqual(readDeclaration(withNotes(form(project), notes)), readDeclaration(form(project)))
  }
  assert.deepEqual(readDeclaration(withNotes(form(project), '').trimEnd()), readDeclaration(form(project)))
})

test('accepts CRLF issue forms and multiline Markdown notes with headings', () => {
  const notes = 'Please check the release.\n\n### Release details\n\n- [v1.0.0](https://example.com)\n\n```json\n{}\n```'
  const body = withNotes(form(project), notes).replaceAll('\n', '\r\n')
  assert.deepEqual(readDeclaration(body), readDeclaration(form(project)))
})

test('rejects prose outside the notes field and requires the exact notes heading', () => {
  assert.throws(() => readDeclaration(`Intro\n\n${withNotes(form(project), 'Notes')}`), /submission form/)
  assert.throws(() => readDeclaration(withNotes(`${form(project)}\n\nTrailing prose`, 'Notes')), /one JSON declaration/)
  for (const heading of ['### 给审核者的备注 extra', '## 给审核者的备注', '### Reviewer notes']) {
    assert.throws(() => readDeclaration(`${form(project)}\n\n${heading}\n\nNotes`), /one JSON declaration/)
  }
})

test('never uses a second declaration from notes to replace the first', () => {
  const spoof = form({ ...project, id: 'spoof.project' })
  const notes = `### 给审核者的备注\n\n${spoof}`
  assert.deepEqual(readDeclaration(withNotes(form(project), notes)), readDeclaration(form(project)))
  assert.throws(() => readDeclaration(withNotes('### Declaration\n\n', spoof)), /one JSON declaration/)
  assert.throws(() => readDeclaration(withNotes('### Declaration\n\n{', spoof)), /one JSON declaration/)
  assert.throws(() => readDeclaration(withNotes(form({ ...project, id: '../invalid' }), spoof)), /declaration\.id/)
  assert.throws(() => readDeclaration(`### 给审核者的备注\n\n${spoof}`), /submission form/)
})

test('rejects malformed form data, invalid schema, traversal, and editorial fields', () => {
  assert.throws(() => readDeclaration(JSON.stringify(project)), /submission form/)
  assert.throws(() => readDeclaration('### Declaration\n\n```json\n{}\n```'), /without Markdown fences/)
  assert.throws(() => readDeclaration('### Declaration\n\n{} {}'), /one JSON declaration/)
  assert.throws(() => readDeclaration(form([project])), /one JSON object/)
  assert.throws(() => readDeclaration(form({ ...project, id: '../etc/passwd' })), /declaration\.id/)
  assert.throws(() => readDeclaration(form({ ...project, source: { type: 'git', url: 'file:///tmp/project' } })), /declaration\.source\.url/)
  assert.throws(() => readDeclaration(form({ ...project, featured: true })), /Remove official and featured/)
})

test('commits only the declaration and binds the commit and linked PR to the full issue body', async () => {
  const notes = `Reviewer notes stay in the issue.\n\n${form({ ...project, id: 'spoof.project' })}`
  const body = withNotes(form(project), notes)
  const state = fixture(body)
  const pull = await state.run()
  const trees = state.writes('/git/trees').map(call => call.data)
  const expectedEntry = {
    path: 'projects/packages/your-name.your-project.json',
    mode: '100644',
    type: 'blob',
    content: `${JSON.stringify(project, null, 2)}\n`,
  }
  assert.ok(trees.length > 0)
  for (const tree of trees) assert.deepEqual(tree, { base_tree: 'baseline', tree: [expectedEntry] })
  const digest = createHash('sha256').update(body).digest('hex')
  const commit = state.writes('/git/commits')[0].data
  assert.deepEqual(commit.parents, ['base'])
  assert.equal(commit.message, `Workshop submission #42\n\nIssue body SHA-256: ${digest}`)
  const pr = state.writes('/pulls')[0].data
  assert.equal(pr.base, 'main')
  assert.equal(pr.head, branch)
  assert.equal(pr.body, `Closes #42\n\nIssue body SHA-256 at labeling: \`${digest}\``)
  assert.equal(pull, state.pulls[0])
})

test('rejects edits confined to notes after approval', async () => {
  const state = fixture(withNotes(form(project), 'Original notes'))
  state.issue.body = withNotes(form(project), 'Edited notes')
  await assert.rejects(state.run(), /issue was edited/)
  assert.equal(state.writes().length, 0)
})

test('requires a maintainer and rejects edits before the workflow starts', async () => {
  const unauthorized = fixture()
  unauthorized.role = 'write'
  await assert.rejects(unauthorized.run(), /Maintain or Admin role/)
  assert.equal(unauthorized.writes().length, 0)

  const edited = fixture()
  edited.issue.body = form({ ...project, title: 'Edited after the label' })
  await assert.rejects(edited.run(), /issue was edited/)
  assert.equal(edited.writes().length, 0)
})

test('accepts a single application within one second of the issue snapshot', async () => {
  for (const timestamp of ['2026-11-30T11:59:59Z', '2026-11-30T12:00:01Z']) {
    const state = fixture()
    state.timeline[0].created_at = timestamp
    assert.equal((await state.run()).state, 'open')
  }

  const late = fixture()
  late.timeline[0].created_at = '2026-11-30T12:00:02Z'
  await assert.rejects(late.run(), /latest workshop:create-pr application/)
  assert.equal(late.writes().length, 0)
})

test('rejects reapplication by another actor and withdrawal inside the timestamp window', async () => {
  const state = fixture()
  const original = state.timeline[0]
  state.timeline.push(
    { ...original, id: 101, event: 'unlabeled', created_at: '2026-11-30T12:00:01Z' },
    { ...original, id: 102, actor: { id: 999 }, created_at: '2026-11-30T12:00:01Z' },
  )
  await assert.rejects(state.run(), /latest workshop:create-pr application/)
  assert.equal(state.writes().length, 0)

  const ambiguous = fixture()
  ambiguous.timeline.unshift({ ...original, id: 99, event: 'unlabeled', created_at: '2026-11-30T11:59:59Z' })
  await assert.rejects(ambiguous.run(), /latest workshop:create-pr application/)
  assert.equal(ambiguous.writes().length, 0)
})

test('rejects a withdrawn label, a reapplication by the same actor, and ambiguous same-second events', async () => {
  const removed = fixture()
  const original = removed.timeline[0]
  const withdrawal = { ...original, id: 101, event: 'unlabeled', created_at: '2026-11-30T12:00:01Z' }
  removed.timeline.push(withdrawal)
  await assert.rejects(removed.run(), /latest workshop:create-pr application/)
  assert.equal(removed.writes().length, 0)

  const reapplied = fixture()
  const newApplication = { ...original, id: 102, created_at: '2026-11-30T12:00:04Z' }
  reapplied.timeline.push(withdrawal, newApplication)
  await assert.rejects(reapplied.run(), /latest workshop:create-pr application/)
  assert.equal(reapplied.writes().length, 0)
  reapplied.event.issue.updated_at = newApplication.created_at
  assert.equal((await reapplied.run()).state, 'open')

  const sameSecond = fixture()
  sameSecond.timeline.push({ ...withdrawal, created_at: appliedAt }, { ...newApplication, created_at: appliedAt })
  await assert.rejects(sameSecond.run(), /latest workshop:create-pr application/)
  assert.equal(sameSecond.writes().length, 0)

  const wrongActor = fixture()
  wrongActor.timeline[0].actor = { id: 999 }
  await assert.rejects(wrongActor.run(), /latest workshop:create-pr application/)
  assert.equal(wrongActor.writes().length, 0)
})

test('reserves IDs and package names on the baseline before creating a branch', async () => {
  for (const location of ['files', 'packages', 'environments']) {
    const fileCollision = fixture()
    fileCollision[location].push({ path: 'YOUR-NAME.YOUR-PROJECT.JSON', type: 'tree' })
    await assert.rejects(fileCollision.run(), /already exists on the baseline/)
    assert.equal(fileCollision.writes().length, 0)

    const nameCollision = fixture()
    const [existing] = nameCollision.packages.splice(0)
    nameCollision[location].push(existing)
    nameCollision.blob.name = project.name.toUpperCase()
    await assert.rejects(nameCollision.run(), /already has a declaration/)
    assert.equal(nameCollision.writes().length, 0)
  }
})

test('opens an environment PR with just the declaration in projects/environments', async () => {
  const environment = { ...project, kind: 'environment' }
  const state = fixture(form(environment))
  assert.equal((await state.run()).state, 'open')
  for (const { data } of state.writes('/git/trees')) {
    assert.equal(data.tree.length, 1)
    assert.equal(data.tree[0].path, 'projects/environments/your-name.your-project.json')
    assert.deepEqual(JSON.parse(data.tree[0].content), environment)
  }
})

test('offers the manual nested-path process for an old flat-path intake branch', async () => {
  const state = fixture()
  state.blockPrCreation = true
  await assert.rejects(state.run(), /Allow GitHub Actions to create and approve pull requests/)
  state.commits.get('intake').tree.sha = 'legacy-flat-tree'
  state.blockPrCreation = false
  await assert.rejects(state.run(), /projects\/packages\/your-name\.your-project\.json.*older flat-path submission.*manual PR/)
  assert.equal(state.writes('/git/refs').length, 1)
  assert.equal(state.writes('/pulls').length, 1)
})

test('rechecks the snapshot before creating a branch', async () => {
  const state = fixture()
  state.editOnIssueRead = 2
  await assert.rejects(state.run(), /issue was edited/)
  assert.equal(state.writes('/git/refs').length, 0)
  assert.equal(state.writes('/pulls').length, 0)
})

test('rechecks the snapshot before opening the PR and leaves the original branch intact', async () => {
  const state = fixture()
  state.editOnIssueRead = 3
  await assert.rejects(state.run(), /issue was edited/)
  assert.equal(state.writes('/git/refs').length, 1)
  assert.equal(state.writes('/pulls').length, 0)

  state.event.issue.body = state.issue.body
  await assert.rejects(state.run(), /has a different commit/)
  assert.equal(state.writes('/git/refs').length, 1)
  assert.equal(state.writes('/pulls').length, 0)
})

test('an edit after the final live check cannot change the committed declaration', async () => {
  const state = fixture()
  state.editDuringPrCreation = true
  await assert.rejects(state.run(), /Closed new PR #123/)
  assert.equal(state.pulls[0].state, 'closed')
  assert.notEqual(state.issue.body, state.event.issue.body)
  const contents = state.writes('/git/trees').map(call => JSON.parse(call.data.tree[0].content))
  assert.ok(contents.length > 0)
  for (const declaration of contents) assert.deepEqual(declaration, project)
})

test('closes a newly created PR if its head changes, and reports closure errors', async () => {
  const changed = fixture()
  changed.changedPrHead = true
  await assert.rejects(changed.run(), /unexpected head commit.*Closed new PR #123/)
  assert.equal(changed.pulls[0].state, 'closed')

  const blocked = fixture()
  blocked.changedPrHead = true
  blocked.blockPrClosure = true
  await assert.rejects(blocked.run(), /Could not close new PR #123: GitHub returned 403/)
  assert.equal(blocked.pulls[0].state, 'open')
})

test('leaves a new PR open when post-creation verification is unavailable and reuses it on retry', async () => {
  for (const source of ['issue', 'pull', 'missing history']) {
    const state = fixture()
    state.verificationFailure = source
    state.missingLabelHistory = source === 'missing history'
    await assert.rejects(state.run(), /Could not verify new PR #123:.*This run left the PR unchanged/)
    assert.equal(state.pulls[0].state, 'open')
    assert.equal(state.calls.some(call => call.method === 'PATCH'), false)

    state.verificationFailure = undefined
    state.missingLabelHistory = false
    assert.equal((await state.run()).state, 'open')
    assert.equal(state.writes('/pulls').length, 1)
    assert.equal(state.writes('/git/refs').length, 1)
  }
})

test('reports an intentionally closed PR as closed and leaves reopening to a maintainer', async () => {
  const state = fixture()
  const pull = await state.run()
  pull.state = 'closed'
  state.refs.delete(branch)
  await assert.rejects(state.run(), /PR #123 is closed without merging.*reopen it manually/)
  assert.equal(pull.state, 'closed')
  assert.equal(state.calls.some(call => call.method === 'PATCH'), false)
  assert.equal(state.writes('/pulls').length, 1)
  assert.equal(state.writes('/git/refs').length, 1)
})

test('closes a newly created PR if the label is reapplied while opening it', async () => {
  const state = fixture()
  state.reapplyDuringPrCreation = true
  await assert.rejects(state.run(), /latest workshop:create-pr application.*Closed new PR #123/)
  assert.equal(state.pulls[0].state, 'closed')
})

test('closes a newly created PR if the matching timeline event ID changes during intake', async () => {
  const state = fixture()
  state.changedLabelHistoryId = true
  await assert.rejects(state.run(), /latest workshop:create-pr application.*Closed new PR #123/)
  assert.equal(state.pulls[0].state, 'closed')
})

test('rejects a reused PR with a different issue reference without closing it', async () => {
  const state = fixture()
  const pull = await state.run()
  pull.body = pull.body.replace('Closes #42', 'Closes #420')
  await assert.rejects(state.run(), /expected closing reference and snapshot digest for issue #42/)
  assert.equal(pull.state, 'open')
  assert.equal(state.writes('/pulls').length, 1)
  assert.equal(state.calls.some(call => call.method === 'PATCH'), false)
})

test('refuses to update a pre-existing branch or use a commit with extra changes', async () => {
  const branchCollision = fixture()
  branchCollision.refs.set(branch, 'base')
  branchCollision.commits.get('base').parents = []
  await assert.rejects(branchCollision.run(), /has a different commit/)
  assert.equal(branchCollision.writes().length, 0)

  const altered = fixture()
  altered.blockPrCreation = true
  await assert.rejects(altered.run(), /Allow GitHub Actions to create and approve pull requests/)
  altered.blockPrCreation = false
  altered.commits.get('intake').tree.sha = 'other-tree'
  await assert.rejects(altered.run(), /changes beyond the approved declaration/)
  assert.equal(altered.writes('/git/refs').length, 1)
  assert.equal(altered.writes('/pulls').length, 1)
})

test('resumes after PR creation is blocked, even if the baseline advances', async () => {
  const state = fixture()
  state.blockPrCreation = true
  await assert.rejects(state.run(), /Allow GitHub Actions to create and approve pull requests/)
  state.blockPrCreation = false
  state.refs.set('main', 'new-base')
  state.commits.set('new-base', { tree: { sha: 'new-baseline' } })
  const pull = await state.run()
  assert.equal(state.writes('/git/refs').length, 1)
  pull.state = 'closed'
  pull.merged = true
  state.refs.delete(branch)
  assert.equal(await state.run(), pull)
  assert.equal(state.writes('/pulls').length, 2)
})

test('recovers when the matching branch and PR already exist after creation conflicts', async () => {
  const state = fixture()
  state.raceRefCreation = true
  state.racePrCreation = true
  assert.equal(await state.run(), state.pulls[0])
  assert.equal(state.writes('/git/refs').length, 1)
  assert.equal(state.writes('/pulls').length, 1)
})
