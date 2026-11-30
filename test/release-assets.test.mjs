import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

test('a failed release, retry and rollback keep published assets readable', async t => {
  const root = await mkdtemp(join(tmpdir(), 'acis-release-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dist = join(root, 'dist'), index = join(dist, 'index.html'), assets = join(dist, 'assets')
  const config = { root, build: { outDir: dist, emptyOutDir: true }, logLevel: 'silent' }
  const configFile = fileURLToPath(new URL('../vite.config.ts', import.meta.url))
  const source = join(root, 'main.js'), retired = join(root, 'public', 'retired.txt')
  const guide = join(root, 'public', 'guide')
  await mkdir(join(root, 'public'))
  await writeFile(join(root, 'index.html'), '<script type="module" src="/main.js"></script>')
  await writeFile(retired, 'previous public file')
  await writeFile(guide, 'original guide')
  await writeFile(source, 'document.title = "first"')
  await build({ ...config, configFile: false }) // Existing installations have a plain Vite build.
  const firstIndex = await readFile(index, 'utf8')
  const [firstAsset] = await readdir(assets)
  const original = await readFile(join(assets, firstAsset))

  await writeFile(source, 'document.title = "second"')
  await rm(retired)
  await rm(guide)
  await mkdir(guide)
  await writeFile(join(guide, 'index.txt'), 'updated guide')
  await assert.rejects(build({ ...config, configFile, plugins: [{
    name: 'interrupt-release',
    async writeBundle() {
      assert.equal(await readFile(index, 'utf8'), firstIndex)
      throw new Error('interrupted release')
    },
  }] }), /interrupted release/)
  assert.equal(await readFile(index, 'utf8'), firstIndex)
  assert.deepEqual(await readFile(join(assets, firstAsset)), original)
  assert.equal(await readFile(join(dist, 'retired.txt'), 'utf8'), 'previous public file')

  await build({ ...config, configFile })
  assert.notEqual(await readFile(index, 'utf8'), firstIndex)
  const published = await readdir(assets)
  assert.equal(published.length, 2)
  assert.deepEqual(await readFile(join(assets, firstAsset)), original)
  assert.equal(await readFile(join(dist, 'guide', 'index.txt'), 'utf8'), 'updated guide')
  assert.deepEqual((await readdir(dist)).sort(), ['assets', 'guide', 'index.html'])

  await writeFile(source, 'document.title = "first"')
  await build({ ...config, configFile })
  assert.equal(await readFile(index, 'utf8'), firstIndex)
  assert.deepEqual((await readdir(assets)).sort(), published.sort())
})
