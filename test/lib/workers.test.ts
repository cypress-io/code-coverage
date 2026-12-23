import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import partialCoverage from './__fixtures__/partial-coverage.json'

type Register = (
  on: Cypress.PluginEvents,
  config: Cypress.PluginConfigOptions
) => Cypress.PluginConfigOptions

describe('cypress run --workers', () => {
  const originalCwd = process.cwd()
  let projectRoot: string

  beforeEach(() => {
    // realpath, since process.cwd() resolves the macOS /var -> /private/var link
    projectRoot = realpathSync(
      mkdtempSync(join(tmpdir(), 'code-coverage-workers-'))
    )
    // task.ts reads nyc options and the output folder from the cwd when it loads
    process.chdir(projectRoot)
  })

  afterEach(() => {
    process.chdir(originalCwd)
    rmSync(projectRoot, { recursive: true, force: true })
  })

  const register = async (config: Record<string, unknown>) => {
    // each worker is its own process, with its own copy of the module
    vi.resetModules()
    const { default: registerCodeCoverageTasks } = (await import(
      '../../lib/task'
    )) as unknown as { default: Register }
    const events: Record<string, any> = {}
    const on = ((event: string, handler: unknown) => {
      events[event] = handler
    }) as Cypress.PluginEvents

    registerCodeCoverageTasks(on, {
      expose: {},
      ...config
    } as unknown as Cypress.PluginConfigOptions)

    return events
  }

  const outputFolder = () => join(projectRoot, '.nyc_output')
  const readJson = (...path: string[]) =>
    JSON.parse(readFileSync(join(projectRoot, ...path), 'utf8'))

  const writeSource = (name: string): string => {
    const path = join(projectRoot, name)
    writeFileSync(path, 'one()\ntwo()\n')
    return path
  }

  // two statements, on lines 1 and 2
  const fileCoverage = (path: string, hits: [number, number]) => ({
    [path]: {
      path,
      statementMap: {
        0: { start: { line: 1, column: 0 }, end: { line: 1, column: 5 } },
        1: { start: { line: 2, column: 0 }, end: { line: 2, column: 5 } }
      },
      fnMap: {},
      branchMap: {},
      s: { 0: hits[0], 1: hits[1] },
      f: {},
      b: {}
    }
  })

  const runSpec = async (events: Record<string, any>, coverage: unknown) => {
    events.task.combineCoverage(JSON.stringify(coverage))
    return events.task.coverageReport()
  }

  it('saves each worker coverage to its own file and leaves the report to worker 0', async () => {
    const events = await register({ workerIndex: 1 })

    await expect(runSpec(events, partialCoverage)).resolves.toBeNull()
    expect(readdirSync(outputFolder())).toEqual(['out-1.json'])
    expect(existsSync(join(projectRoot, 'coverage'))).toBe(false)
    expect(events['after:run']).toBeUndefined()
  })

  it('combines every worker coverage into out.json and one report after the run', async () => {
    const shared = writeSource('shared.js')
    const only0 = writeSource('only-0.js')
    const only1 = writeSource('only-1.js')
    const worker0 = await register({ workerIndex: 0 })
    const worker1 = await register({ workerIndex: 1 })

    await runSpec(worker0, {
      ...fileCoverage(shared, [1, 0]),
      ...fileCoverage(only0, [1, 1])
    })
    await runSpec(worker1, {
      ...fileCoverage(shared, [1, 1]),
      ...fileCoverage(only1, [1, 1])
    })
    await worker0['after:run']()

    expect(readdirSync(outputFolder())).toEqual(['out.json'])
    const combined = readJson('.nyc_output', 'out.json')
    expect(Object.keys(combined).sort()).toEqual([only0, only1, shared].sort())
    expect(combined[shared].s).toEqual({ 0: 2, 1: 1 })
    expect(existsSync(join(projectRoot, 'coverage', 'lcov.info'))).toBe(true)
  })

  it('reports the other workers coverage when worker 0 ran no specs', async () => {
    const source = writeSource('source.js')
    const worker0 = await register({ workerIndex: 0 })
    const worker1 = await register({ workerIndex: 1 })

    await runSpec(worker1, fileCoverage(source, [1, 1]))
    await worker0['after:run']()

    expect(readJson('.nyc_output', 'out.json')[source].s).toEqual({
      0: 1,
      1: 1
    })
  })

  it('does not report when no worker saved coverage', async () => {
    const worker0 = await register({ workerIndex: 0 })

    await worker0['after:run']()

    expect(existsSync(outputFolder())).toBe(false)
    expect(existsSync(join(projectRoot, 'coverage'))).toBe(false)
  })

  it('adds "all: true" placeholders only for files no worker covered', async () => {
    writeFileSync(
      join(projectRoot, '.nycrc.json'),
      JSON.stringify({ all: true, include: ['*.js'] })
    )
    const only0 = writeSource('only-0.js')
    const only1 = writeSource('only-1.js')
    const uncovered = writeSource('uncovered.js')
    const worker0 = await register({ workerIndex: 0 })
    const worker1 = await register({ workerIndex: 1 })

    await runSpec(worker0, fileCoverage(only0, [1, 1]))
    await runSpec(worker1, fileCoverage(only1, [1, 1]))
    expect(Object.keys(readJson('.nyc_output', 'out-0.json'))).toEqual([only0])

    await worker0['after:run']()

    const combined = readJson('.nyc_output', 'out.json')
    expect(combined[only0].s).toEqual({ 0: 1, 1: 1 })
    expect(combined[only1].s).toEqual({ 0: 1, 1: 1 })
    expect(
      Object.values<any>(combined).filter(({ s }) => !Object.keys(s).length)
    ).toEqual([
      expect.objectContaining({ path: uncovered.replace(/\\/g, '/') })
    ])
  })

  it('removes worker files left by an interrupted run', async () => {
    const source = writeSource('source.js')
    const stale = writeSource('stale.js')
    mkdirSync(outputFolder())
    writeFileSync(
      join(outputFolder(), 'out-3.json'),
      JSON.stringify(fileCoverage(stale, [1, 1]))
    )
    writeFileSync(join(outputFolder(), 'out-3.json.123.tmp'), '{"half')
    writeFileSync(join(outputFolder(), 'unit-tests.json'), '{}')

    const worker0 = await register({ workerIndex: 0 })
    expect(readdirSync(outputFolder())).toEqual(['unit-tests.json'])

    await runSpec(worker0, fileCoverage(source, [1, 1]))
    await worker0['after:run']()

    expect(Object.keys(readJson('.nyc_output', 'out.json'))).toEqual([source])
  })

  it.each([
    { lines: 100, passes: true },
    { lines: 101, passes: false }
  ])(
    'checks a $lines% threshold against the combined coverage',
    async ({ lines, passes }) => {
      writeFileSync(join(projectRoot, '.nycrc.json'), JSON.stringify({ lines }))
      const source = writeSource('source.js')
      const expose = () => ({ codeCoverage: { checkCoverage: true } })
      const worker0 = await register({ workerIndex: 0, expose: expose() })
      const worker1 = await register({ workerIndex: 1, expose: expose() })

      // each worker alone covers 50%
      await runSpec(worker0, fileCoverage(source, [1, 0]))
      await runSpec(worker1, fileCoverage(source, [0, 1]))

      const afterRun = worker0['after:run']()
      if (passes) {
        await expect(afterRun).resolves.toBeUndefined()
      } else {
        await expect(afterRun).rejects.toThrow(
          'Coverage for lines (100%) does not meet global threshold (101%)'
        )
      }
    }
  )

  it('saves to out.json and reports after each spec without --workers', async () => {
    const events = await register({ workerIndex: null })

    await expect(runSpec(events, partialCoverage)).resolves.toBe(
      join(projectRoot, 'coverage')
    )
    expect(readdirSync(outputFolder())).toEqual(['out.json'])
    expect(events['after:run']).toBeUndefined()
  })
})
