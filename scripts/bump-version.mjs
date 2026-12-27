#!/usr/bin/env node
/**
 * Keep plugin or desktop version numbers in sync across all manifest/config files.
 *
 * Usage:
 *   node scripts/bump-version.mjs plugin 1.6.9 [--date 2026-12-27]
 *   node scripts/bump-version.mjs desktop 0.7.9
 *   --dry-run prints the files that would change without writing them.
 *
 * Desktop UI version comes from desktop/package.json via Vite define, so only
 * manifests, locks and tauri.conf.json need updates. Release notes and GitHub
 * Releases remain a separate manual step.
 */
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SEMVER = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

export function updatePluginTexts(files, version, date) {
  const pkg = JSON.parse(files['package.json'])
  pkg.version = version
  pkg.dsh = pkg.dsh || {}
  pkg.dsh.about = pkg.dsh.about || {}
  pkg.dsh.about.updatedAt = date
  const pkgText = `${JSON.stringify(pkg, null, 2)}\n`

  let client = files['client.js']
  client = client.replace(
    /(const FALLBACK_ABOUT = \{[\s\S]*?version:\s*')[^']+(')/,
    (_, p1, p2) => `${p1}${version}${p2}`,
  )
  client = client.replace(
    /(const FALLBACK_ABOUT = \{[\s\S]*?updatedAt:\s*')[^']+(')/,
    (_, p1, p2) => `${p1}${date}${p2}`,
  )
  return { 'package.json': pkgText, 'client.js': client }
}

export function updateDesktopTexts(files, version) {
  const pkg = JSON.parse(files['desktop/package.json'])
  pkg.version = version
  const out = { 'desktop/package.json': `${JSON.stringify(pkg, null, 2)}\n` }

  const lock = JSON.parse(files['desktop/package-lock.json'])
  lock.version = version
  if (lock.packages && lock.packages['']) lock.packages[''].version = version
  out['desktop/package-lock.json'] = `${JSON.stringify(lock, null, 2)}\n`

  const cargoToml = files['desktop/src-tauri/Cargo.toml'].replace(
    /(\[package\][\s\S]*?\nversion\s*=\s*")[^"]+(")/,
    (_, p1, p2) => `${p1}${version}${p2}`,
  )
  if (!cargoToml.includes(`version = "${version}"`)) throw new Error('Cargo.toml version not found')
  out['desktop/src-tauri/Cargo.toml'] = cargoToml

  const cargoLock = files['desktop/src-tauri/Cargo.lock'].replace(
    /(\[\[package\]\]\nname = "quick-memo"\nversion = ")[^"]+(")/,
    (_, p1, p2) => `${p1}${version}${p2}`,
  )
  if (!cargoLock.includes(`name = "quick-memo"\nversion = "${version}"`)) {
    throw new Error('Cargo.lock quick-memo package entry not found')
  }
  out['desktop/src-tauri/Cargo.lock'] = cargoLock

  const tauri = JSON.parse(files['desktop/src-tauri/tauri.conf.json'])
  tauri.version = version
  out['desktop/src-tauri/tauri.conf.json'] = `${JSON.stringify(tauri, null, 2)}\n`
  return out
}

export function validateVersion(value) {
  if (!SEMVER.test(value || '')) throw new Error(`Version ${JSON.stringify(value)} must be exact SemVer (e.g. 1.6.9)`)
  return value
}

const FILES_BY_KIND = {
  plugin: ['package.json', 'client.js'],
  desktop: [
    'desktop/package.json',
    'desktop/package-lock.json',
    'desktop/src-tauri/Cargo.toml',
    'desktop/src-tauri/Cargo.lock',
    'desktop/src-tauri/tauri.conf.json',
  ],
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry-run')
  const positional = args.filter((arg) => !arg.startsWith('--'))
  const kind = positional[0]
  const version = validateVersion(positional[1])
  const dateIndex = args.indexOf('--date')
  const date = dateIndex >= 0 ? args[dateIndex + 1] : new Date().toISOString().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('--date must be YYYY-MM-DD')

  if (!FILES_BY_KIND[kind]) {
    throw new Error('Usage: node scripts/bump-version.mjs <plugin|desktop> <semver> [--date YYYY-MM-DD] [--dry-run]')
  }

  const files = {}
  for (const rel of FILES_BY_KIND[kind]) {
    files[rel] = await readFile(path.join(root, rel), 'utf8')
  }
  const updated = kind === 'plugin' ? updatePluginTexts(files, version, date) : updateDesktopTexts(files, version)
  for (const [rel, content] of Object.entries(updated)) {
    if (dryRun) console.log(`[dry-run] would update ${rel}`)
    else {
      await writeFile(path.join(root, rel), content, 'utf8')
      console.log(`updated ${rel}`)
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message || error)
    process.exit(1)
  })
}
