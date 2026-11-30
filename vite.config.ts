import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { publishStudio } from './deploy/publish-studio'

export default defineConfig({
  root: 'web',
  plugins: [tailwindcss(), publishStudio()],
  resolve: { alias: { '@': fileURLToPath(new URL('./web/src', import.meta.url)) } },
  build: { outDir: '../dist', emptyOutDir: true },
  esbuild: { jsx: 'automatic' },
})
