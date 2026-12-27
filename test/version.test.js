import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { updatePluginTexts, updateDesktopTexts, validateVersion } from '../scripts/bump-version.mjs'

const root = new URL('..', import.meta.url)

async function readRel(rel) {
  return readFile(new URL(rel, root), 'utf8')
}

test('updatePluginTexts bumps package.json and client FALLBACK_ABOUT consistently', async () => {
  const updated = updatePluginTexts(
    { 'package.json': await readRel('package.json'), 'client.js': await readRel('client.js') },
    '9.8.7',
    '2026-12-27',
  )
  assert.equal(JSON.parse(updated['package.json']).version, '9.8.7')
  assert.equal(JSON.parse(updated['package.json']).dsh.about.updatedAt, '2026-12-27')
  assert.match(updated['client.js'], /version: '9\.8\.7'/)
  assert.match(updated['client.js'], /updatedAt: '2026-12-27'/)
})

test('updateDesktopTexts bumps package, lockfiles and tauri.conf.json only', async () => {
  const files = {}
  for (const rel of [
    'desktop/package.json',
    'desktop/package-lock.json',
    'desktop/src-tauri/Cargo.toml',
    'desktop/src-tauri/Cargo.lock',
    'desktop/src-tauri/tauri.conf.json',
  ]) files[rel] = await readRel(rel)

  const updated = updateDesktopTexts(files, '1.2.3')
  assert.equal(JSON.parse(updated['desktop/package.json']).version, '1.2.3')
  assert.equal(JSON.parse(updated['desktop/package-lock.json']).packages[''].version, '1.2.3')
  assert.match(updated['desktop/src-tauri/Cargo.toml'], /name = "quick-memo"\nversion = "1\.2\.3"/)
  assert.match(updated['desktop/src-tauri/Cargo.lock'], /name = "quick-memo"\nversion = "1\.2\.3"/)
  assert.equal(JSON.parse(updated['desktop/src-tauri/tauri.conf.json']).version, '1.2.3')
})

test('bump-version CLI supports --dry-run and validates SemVer', () => {
  execFileSync(process.execPath, ['scripts/bump-version.mjs', 'plugin', '1.6.9', '--dry-run'], { cwd: root })
  execFileSync(process.execPath, ['scripts/bump-version.mjs', 'desktop', '0.8.0', '--dry-run'], { cwd: root })
  assert.throws(() => validateVersion('1.6'), /SemVer/)
  assert.throws(() => validateVersion('../1.2.3'), /SemVer/)
})
