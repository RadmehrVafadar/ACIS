import { expect, test } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

test('a fresh Django terminal can inspect a failed assertion with workbench Python', async ({ page, request }) => {
  const created = await request.post('/api/attempts', { data: { problemId: 'blog-django', seed: 0 } })
  expect(created.ok()).toBeTruthy()
  const { id } = await created.json()
  await page.goto('/?attempt=' + id)
  const begin = page.getByRole('button', { name: 'Begin', exact: true })
  await expect(begin).toBeEnabled({ timeout: 300000 })
  await begin.click()

  const ide = page.frameLocator('iframe[title="Code editor"]')
  const readme = ide.getByRole('tab', { name: /preview.*readme|readme.*preview/i }).first()
  await readme.press('F1', { timeout: 90000 })
  await ide.locator('.quick-input-widget input').fill('>Terminal: Create New Terminal')
  await ide.locator('.quick-input-list .monaco-list-row').getByText('Terminal: Create New Terminal', { exact: true }).first().click()
  const terminal = ide.locator('.xterm-helper-textarea')
  await expect(terminal).toBeFocused()

  const nodeId = 'backend/blog/tests/test_posts.py::test_create_response_and_values'
  const pdbInput = `'p (__import__("sys").prefix, type(response.content).__name__)' q`
  await page.keyboard.type(`printf '%s\\n' ${pdbInput} | python -m pytest ${nodeId} --pdb > terminal-pytest.log 2>&1`)
  await page.keyboard.press('Enter')
  const log = path.resolve('.acis', 'browser-test', process.env.ACIS_E2E_RUN!, 'attempts', id, 'workspace', 'terminal-pytest.log')
  await expect.poll(() => existsSync(log) ? readFileSync(log, 'utf8') : '', { timeout: 30000 })
    .toContain("('/opt/acis-venv', 'bytes')")
})
