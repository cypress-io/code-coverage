import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { expect, it } from 'vitest'
import { includeAllFiles } from '../../lib/task-utils'

it('matches covered paths case-insensitively only on Windows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'include-all-'))
  try {
    const filename = join(dir, 'out.json')
    const path = resolve('test-apps/ALL-FILES/main.js')
    const entry = { path, s: { 0: 1 } }
    writeFileSync(filename, JSON.stringify({ [path]: entry }))

    includeAllFiles(filename, {
      all: true,
      extension: ['.js'],
      include: ['test-apps/all-files/main.js', 'test-apps/all-files/second.js']
    })

    const result = JSON.parse(readFileSync(filename, 'utf8'))
    expect(result[path]).toEqual(entry)
    expect(Object.keys(result)).toHaveLength(
      process.platform === 'win32' ? 2 : 3
    )
    expect(Object.keys(result).some((key) => key.endsWith('/second.js'))).toBe(
      true
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
