#!/usr/bin/env node
// Builds the student frontend for the native shells and copies it in with `cap sync`.
//
//   UNITRACK_API_URL=https://api.example.edu npm run sync     (release)
//   UNITRACK_API_URL=http://10.0.2.2:8000 UNITRACK_ALLOW_HTTP=1 npm run sync   (Android emulator, debug only)
//
// Refuses to run without UNITRACK_API_URL, because a native build without it would call https://localhost.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const mobileDir = path.resolve(here, '..')
const frontendDir = path.resolve(mobileDir, '..', 'frontend')

const apiUrl = (process.env.UNITRACK_API_URL ?? '').trim().replace(/\/+$/, '')
if (!apiUrl) {
  console.error('UNITRACK_API_URL is required, for example https://api.example.edu')
  process.exit(1)
}

let parsed
try {
  parsed = new URL(apiUrl)
} catch {
  console.error(`UNITRACK_API_URL is not a valid URL: ${apiUrl}`)
  process.exit(1)
}

const isLocalHttp = parsed.protocol === 'http:' && process.env.UNITRACK_ALLOW_HTTP === '1'
if (parsed.protocol !== 'https:' && !isLocalHttp) {
  console.error('Release builds need an https:// API URL. Set UNITRACK_ALLOW_HTTP=1 only for local debug builds.')
  process.exit(1)
}

function run(command, args, options) {
  const result = spawnSync(command, args, { stdio: 'inherit', shell: process.platform === 'win32', ...options })
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

console.log(`Building the web app for ${apiUrl}`)
run('npm', ['run', 'build'], {
  cwd: frontendDir,
  env: { ...process.env, VITE_API_BASE_URL: apiUrl },
})

console.log('Copying the web build into the native projects')
run('npx', ['cap', 'sync'], { cwd: mobileDir })
