import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rename, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { Plugin } from 'vite'

async function publish(staging: string, dist: string, assets: string) {
  const index = join(dist, 'index.html')
  const obsolete: string[] = []

  async function install(source: string, target: string, keepOldAssets: boolean) {
    await mkdir(target, { recursive: true })
    const previous = keepOldAssets ? [] : await readdir(target, { withFileTypes: true })
    const old = new Map(previous.map(entry => [entry.name, entry]))
    for (const entry of await readdir(source, { withFileTypes: true })) {
      const from = join(source, entry.name), to = join(target, entry.name)
      const existing = old.get(entry.name)
      if (existing && (existing.isSymbolicLink() || existing.isDirectory() !== entry.isDirectory())) {
        await rename(to, join(staging, '.replaced-' + randomUUID()))
      }
      old.delete(entry.name)
      if (entry.isDirectory()) await install(from, to, keepOldAssets || to === assets)
      else if (to !== index) await rename(from, to)
    }
    for (const name of old.keys()) {
      const path = join(target, name)
      if (!name.startsWith('.') && path !== assets) obsolete.push(path)
    }
  }

  await install(staging, dist, false)
  // A tab can see the new entry only after every file it references is in place.
  await rename(join(staging, 'index.html'), index)
  for (const path of obsolete) await rm(path, { recursive: true, force: true })
}

export function publishStudio(): Plugin {
  let dist: string, staging: string, assets: string

  return {
    name: 'acis-publish-studio',
    apply: 'build',
    config({ root = '.', build }) {
      dist = resolve(root, build?.outDir ?? 'dist')
      assets = join(dist, build?.assetsDir ?? 'assets')
      staging = join(dist, '.build-' + randomUUID())
      return { build: { outDir: staging } }
    },
    writeBundle: {
      order: 'post', sequential: true,
      handler: () => publish(staging, dist, assets),
    },
    async closeBundle() {
      await rm(staging, { recursive: true, force: true })
    },
  }
}
