// Verify a completed run before reading its artifacts or requesting npm access.
// Workflow inputs are data, never shell snippets or paths.
import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import release from '../package.json' with { type: 'json' }

const repo = process.env.GITHUB_REPOSITORY
assert.equal(repo, 'miaodongli/Specelys')
assert.equal(process.env.GITHUB_REF, 'refs/heads/main')
const token = process.env.GITHUB_TOKEN
assert(token)
const sha = process.env.GITHUB_SHA
assert.match(sha, /^[0-9a-f]{40}$/)
const source = process.env.SOURCE_RUN
const phase = process.env.PHASE
async function get(path) {
  const res = await fetch('https://api.github.com/repos/' + repo + '/actions/runs/' + path, {
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' },
  })
  if (!res.ok) throw Error('Cannot verify Actions run ' + res.status)
  return res.json()
}
async function accepted(id, workflow, same = true) {
  assert.match(id, /^[1-9]\d{0,18}$/)
  const run = await get(id)
  assert.equal(run.path, '.github/workflows/' + workflow + '.yml')
  assert.equal(run.head_repository.full_name, repo)
  assert.equal(run.head_branch, 'main')
  assert.equal(run.status, 'completed')
  assert.equal(run.conclusion, 'success')
  assert(
    workflow === 'native'
      ? ['push', 'workflow_dispatch'].includes(run.event)
      : run.event === 'workflow_dispatch',
  )
  if (same) assert.equal(run.head_sha, sha)
  const jobs = (await get(id + '/jobs')).jobs
  for (const platform of ['linux-x64', 'win32-x64', 'darwin-arm64']) {
    const prefix = workflow === 'native' ? 'Clean npm install ' : 'Public npm install '
    assert(
      jobs.some((j) => j.name === prefix + platform && j.conclusion === 'success'),
      prefix + platform,
    )
  }
  return run
}
await accepted(source, 'native')
const rc = /^0\.20\.0-rc\.[1-9]\d*$/.test(release.version)
assert(rc || release.version === '0.20.0')
if (phase === 'publish') {
  if (!rc) {
    const prior = await accepted(process.env.PROOF_RUN, 'public-npm', false)
    assert.match(prior.display_title, /^Verify next 0\.20\.0-rc\.[1-9][0-9]* build [0-9]+$/)
  }
} else if (phase === 'promote') {
  assert(!rc)
  const prior = await accepted(process.env.PROOF_RUN, 'public-npm')
  assert.equal(prior.display_title, 'Verify exact ' + release.version + ' build ' + source)
} else {
  assert.equal(process.env.EXPECTED, release.version)
  assert(rc ? phase === 'next' : ['latest', 'exact'].includes(phase))
}
console.log('Accepted source', source, release.version, sha, phase)
if (process.env.GITHUB_OUTPUT)
  appendFileSync(process.env.GITHUB_OUTPUT, 'version=' + release.version + '\n')
