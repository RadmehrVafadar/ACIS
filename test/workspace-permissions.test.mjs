import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { copyWorkspace } from '../server/files.mjs'

function temporaryDirectory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acis-permissions-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('workspace copies include candidate source and require a fresh destination', (t) => {
  const dir = temporaryDirectory(t)
  const starter = path.join(dir, 'starter')
  const workspace = path.join(dir, 'runs', 'workspace')
  fs.mkdirSync(path.join(starter, '.git'), { recursive: true })
  fs.writeFileSync(path.join(starter, '.git', 'private'), 'history')
  fs.writeFileSync(path.join(starter, 'main.py'), 'print(1)\n')
  if (process.platform !== 'win32') fs.symlinkSync(dir, path.join(starter, 'outside'))

  copyWorkspace(starter, workspace)
  assert.deepEqual(fs.readdirSync(workspace), ['main.py'])
  assert.equal(fs.readFileSync(path.join(workspace, 'main.py'), 'utf8'), 'print(1)\n')
  assert.throws(() => copyWorkspace(starter, workspace), { code: 'EEXIST' })
})

test('Linux workspace copies require a source directory, not a symbolic link', {
  skip: process.platform !== 'linux',
}, (t) => {
  const dir = temporaryDirectory(t)
  const source = path.join(dir, 'source')
  const link = path.join(dir, 'link')
  const workspace = path.join(dir, 'workspace')
  fs.mkdirSync(source)
  fs.symlinkSync(source, link)

  assert.throws(() => copyWorkspace(link, workspace), (err) => ['ELOOP', 'ENOTDIR'].includes(err.code))
  assert.equal(fs.existsSync(workspace), false)
})

test('a Linux controller and a workbench with different UIDs can both edit and grade private copies', {
  skip: process.platform !== 'linux' || process.getuid() !== 0,
}, (t) => {
  const dir = temporaryDirectory(t)
  const controller = 22001
  const coder = 1000
  fs.chownSync(dir, controller, controller)
  // The workbench normally enters through a bind mount of the workspace itself.
  fs.chmodSync(dir, 0o711)
  const files = new URL('../server/files.mjs', import.meta.url).href
  function runAs(uid, program) {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import fs from 'node:fs'
      import assert from 'node:assert/strict'
      import { execFileSync } from 'node:child_process'
      import { copyWorkspace } from ${JSON.stringify(files)}
      process.umask(0o077)
      ${program}
    `], { cwd: dir, uid, gid: uid, encoding: 'utf8' })
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr)
  }

  runAs(controller, `
    fs.mkdirSync('starter/backend', { recursive: true })
    fs.writeFileSync('starter/backend/main.py', 'starter')
    fs.writeFileSync('starter/test.sh', '#!/bin/sh', { mode: 0o700 })
    copyWorkspace('starter', 'workspace')
  `)
  runAs(coder, `
    fs.appendFileSync('workspace/backend/main.py', ' edit')
    fs.accessSync('workspace/test.sh', fs.constants.X_OK)
    assert.throws(() => fs.accessSync('workspace/backend/main.py', fs.constants.X_OK), { code: 'EACCES' })
    execFileSync('git', ['init', '--quiet', 'workspace'])
    fs.mkdirSync('workspace/backend/notes')
    fs.writeFileSync('workspace/backend/notes/check.txt', 'saved')
  `)
  runAs(controller, `
    fs.appendFileSync('workspace/backend/notes/check.txt', ' by coder')
    copyWorkspace('workspace', 'grading')
  `)
  runAs(coder, `
    assert.equal(fs.readFileSync('grading/backend/notes/check.txt', 'utf8'), 'saved by coder')
    fs.writeFileSync('grading/backend/main.py', 'test edits')
    assert.equal(fs.readFileSync('workspace/backend/main.py', 'utf8'), 'starter edit')
    assert.throws(() => fs.readFileSync('starter/backend/main.py'), { code: 'EACCES' })
  `)
  runAs(22002, `
    assert.throws(() => fs.readFileSync('workspace/backend/main.py'), { code: 'EACCES' })
    assert.throws(() => fs.writeFileSync('grading/notes', 'unrelated user'), { code: 'EACCES' })
  `)
})
