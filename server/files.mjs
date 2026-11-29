import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const root = fileURLToPath(new URL('../', import.meta.url))
export const data = path.resolve(process.env.ACIS_DATA_DIR || path.join(root, '.acis'))
const ignored = new Set([
  '.git',
  'node_modules',
  '__pycache__',
  '.pytest_cache',
  '.ruff_cache',
  '.venv',
  'venv',
  '.mypy_cache',
  'dist',
  'output',
  '.coverage',
  '.vite',
])
export const mkdir = (dir) => fs.mkdirSync(dir, { recursive: true })

// Pin each Linux directory and file while copying. An editor rename must never redirect a host read.
function withSourceEntry(file, directory, visit) {
  if (process.platform !== 'linux') return visit(file)
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK, O_DIRECTORY } = fs.constants
  const fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | (directory ? O_DIRECTORY : O_NONBLOCK))
  try {
    if (!directory && !fs.fstatSync(fd).isFile()) throw fault('The source file changed during copying.', 409)
    return visit('/proc/self/fd/' + fd)
  } finally {
    fs.closeSync(fd)
  }
}

function walkSource(dir, prefix, visit) {
  withSourceEntry(dir, true, (opened) => {
    for (const entry of fs.readdirSync(opened, { withFileTypes: true })) {
      if (ignored.has(entry.name) || entry.name.endsWith('.pyc') || entry.isSymbolicLink()) continue
      const relative = prefix ? prefix + '/' + entry.name : entry.name
      const file = path.join(opened, entry.name)
      if (entry.isDirectory()) walkSource(file, relative, visit)
      else if (entry.isFile()) visit(file, relative)
    }
  })
}

export function sourceFiles(dir, prefix = '') {
  const files = []
  walkSource(path.join(dir, prefix), prefix, (_file, relative) => files.push(relative))
  return files.sort()
}

export function copySource(from, to) {
  mkdir(to)
  walkSource(from, '', (source, relative) => {
    const dest = path.join(to, relative)
    mkdir(path.dirname(dest))
    withSourceEntry(source, false, (opened) => fs.copyFileSync(opened, dest))
  })
}

// The only host paths mounted read/write are fresh copies for the workbench or grader.
export function copyWorkspace(from, to) {
  mkdir(path.dirname(to))
  fs.mkdirSync(to, { mode: 0o700 })
  try {
    copySource(from, to)
    if (process.platform !== 'linux' || process.getuid() === 1000) return
    const uid = process.getuid()
    // Directory defaults share future editor saves. X preserves executability only where required.
    const acl = `u::rwX,u:${uid}:rwX,u:1000:rwX,g::---,o::---,d:u::rwx,d:u:${uid}:rwx,d:u:1000:rwx,d:g::---,d:o::---`
    const result = spawnSync('setfacl', ['-R', '-P', '-b', '-m', acl, '--', to], { encoding: 'utf8' })
    if (result.status !== 0) {
      const reason = result.error?.message || result.stderr.trim()
      throw new Error('Workspace permissions require setfacl (the acl package) and a filesystem supporting POSIX ACLs. ' + reason)
    }
  } catch (err) {
    fs.rmSync(to, { recursive: true, force: true })
    throw err
  }
}

function withSourceFile(dir, name, read) {
  const parts = typeof name === 'string' ? name.split('/') : []
  if (!parts.length || parts.some(part => !part || part === '.' || part === '..' ||
      (process.platform === 'win32' && /[\\:]/.test(part)) || ignored.has(part) || part.endsWith('.pyc')))
    throw fault('Choose a file from the candidate workspace.')
  function descend(parent, index) {
    return withSourceEntry(parent, true, opened => {
      const child = path.join(opened, parts[index])
      if (index + 1 < parts.length) return descend(child, index + 1)
      return withSourceEntry(child, false, pinned => {
        const fd = fs.openSync(pinned, 'r')
        try { return read(fd) } finally { fs.closeSync(fd) }
      })
    })
  }
  if (process.platform !== 'linux') {
    const relative = path.relative(fs.realpathSync(dir), fs.realpathSync(path.join(dir, ...parts)))
    if (relative !== parts.join(path.sep) || !fs.statSync(path.join(dir, relative)).isFile())
      throw fault('Choose a file from the candidate workspace.')
  }
  return descend(dir, 0)
}

export function fingerprint(dir, files = sourceFiles(dir)) {
  const hash = createHash('sha256')
  const chunk = Buffer.allocUnsafe(64 * 1024)
  for (const name of files) {
    hash.update(name + '\0')
    withSourceFile(dir, name, fd => {
      const fileHash = createHash('sha256')
      let count
      while ((count = fs.readSync(fd, chunk, 0, chunk.length, null))) fileHash.update(chunk.subarray(0, count))
      hash.update(fileHash.digest())
    })
  }
  return hash.digest('hex')
}

export function writeJson(file, value) {
  mkdir(path.dirname(file))
  const temp = file + '.' + randomUUID() + '.tmp'
  fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600 })
  fs.renameSync(temp, file)
}

export function fault(message, status = 400) {
  return Object.assign(new Error(message), { status })
}

export function git(args, cwd, allowed = [0]) {
  const result = spawnSync('git', args, {
    cwd,
    windowsHide: true,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    env: {
      ...process.env,
      GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(cwd)),
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_NOSYSTEM: '1',
    },
  })
  if (result.error || !allowed.includes(result.status))
    throw result.error || new Error(result.stderr.trim() || 'Git operation failed')
  return result.stdout
}

export function changes(before, after) {
  const diff = git(
    ['-c', 'core.autocrlf=false', 'diff', '--no-index', '--no-ext-diff', '--no-color', '--', before, after],
    path.dirname(before),
    [0, 1],
  )
  return [before, after].reduce(
    (text, dir) => text.replaceAll(dir.replaceAll('\\', '/') + '/', '').replaceAll(dir + '/', ''),
    diff,
  )
}

export function readContextFile(dir, name) {
  try {
    return withSourceFile(dir, name, fd => {
      const size = fs.fstatSync(fd).size
      if (size > 64000) throw fault('Choose files smaller than 64 KB.')
      const buffer = Buffer.alloc(size)
      const count = fs.readSync(fd, buffer, 0, size, 0)
      const content = buffer.toString('utf8', 0, count)
      if (content.includes('\0')) throw fault('Attach text files only.')
      return content.slice(0, 16000)
    })
  } catch (err) {
    if (err.status) throw err
    throw fault('Choose a file from the candidate workspace.')
  }
}

export function protectedChanges(starter, workspace, names) {
  const available = new Set(sourceFiles(workspace))
  return names.filter(
    (name) => !available.has(name) || fingerprint(starter, [name]) !== fingerprint(workspace, [name]),
  )
}
