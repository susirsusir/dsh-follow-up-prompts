#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { parseTimingRecords, summarizeTimingRecords, percentile, parseArgs, formatReport, DEFAULT_FILE } from './timing-report.mjs'

const NOW = Date.parse('2026-12-28T08:00:00.000Z')
const record = (overrides = {}) => ({
  schemaVersion: 1, recordedAt: '2026-12-27T08:00:00.000Z', sessionId: 'session-a', turn: 1,
  mode: 'hybrid', source: 'agent', outcome: 'ready', items: 2,
  turnMs: 100, toolMs: 5, submitToEndMs: 20, postTurnMs: null, generationMs: null,
  attempts: 1, continuationRequests: 0, continuationInputTokens: null, continuationOutputTokens: null,
  provider: null, model: null, ...overrides,
})
const jsonl = (records) => records.map((item) => JSON.stringify(item)).join('\n')
let tests = 0
function test(name, fn) { fn(); tests += 1; console.log(`通过：${name}`) }

test('格式错误、未知 schema/enums、缺字段、非法数值和日期跳过计数', () => {
  const missing = record()
  delete missing.toolMs
  const invalid = [null, [], {}, record({ schemaVersion: 2 }), record({ source: 'unknown' }),
    record({ outcome: 'unknown' }), record({ mode: 'unknown' }), record({ turn: -1 }), record({ items: [] }),
    record({ generationMs: -1 }), record({ continuationInputTokens: 0.5 }), record({ provider: 7 }),
    record({ recordedAt: '2026-02-30T08:00:00Z' }), record({ recordedAt: '2026-12-27' }), missing]
  const parsed = parseTimingRecords(`\n${jsonl([record(), ...invalid])}\nnot json\n{\n\r\n`)
  assert.equal(parsed.records.length, 1)
  assert.equal(parsed.skipped, invalid.length + 2)
})

test('按 session + turn 最新去重，同时间后行覆盖且不依赖输入顺序', () => {
  const parsed = parseTimingRecords(jsonl([
    record({ recordedAt: '2026-12-27T10:00:00Z', turnMs: 300 }),
    record({ recordedAt: '2026-12-27T09:00:00Z', turnMs: 200 }),
    record({ recordedAt: '2026-12-27T10:00:00Z', turnMs: 400, outcome: 'suppressed' }),
    record({ sessionId: 'session-b' }), record({ turn: 2 }),
  ]))
  const report = summarizeTimingRecords(parsed, { now: NOW })
  assert.equal(report.counts.duplicates, 2)
  assert.equal(report.counts.samples, 3)
  assert.equal(report.records.find((item) => item.sessionId === 'session-a' && item.turn === 1).turnMs, 400)
  assert.equal(report.outcomeCounts.suppressed, 1)
})

test('日期边界、未来记录、会话过滤及先去重后过滤', () => {
  const parsed = parseTimingRecords(jsonl([
    record({ turn: 1, recordedAt: '2026-12-21T08:00:00Z' }),
    record({ turn: 2, recordedAt: '2026-12-21T07:59:59Z' }),
    record({ turn: 3, recordedAt: '2026-12-28T08:00:00Z' }),
    record({ turn: 4, recordedAt: '2026-12-28T08:00:01Z' }),
    record({ sessionId: 'session-b' }),
    record({ turn: 5 }), record({ turn: 5, recordedAt: '2026-12-29T08:00:00Z' }),
  ]))
  const report = summarizeTimingRecords(parsed, { now: NOW, session: 'session-a' })
  assert.deepEqual(report.records.map((item) => item.turn), [1, 3])
  assert.equal(report.counts.duplicates, 1)
  assert.equal(report.counts.filtered, 4)
  assert.equal(summarizeTimingRecords(parsed, { now: NOW, days: 1 }).counts.samples, 2)
  assert.equal(summarizeTimingRecords(parsed, { now: NOW, session: 'absent' }).counts.samples, 0)
})

test('null 不当作零，真实零保留，按 agent/model 来源分别统计', () => {
  const decimal = parseTimingRecords(`${JSON.stringify(record({ toolMs: 0.25, postTurnMs: 0 }))}\r\n`)
  assert.equal(decimal.skipped, 0)
  assert.equal(decimal.records[0].toolMs, 0.25)
  assert.equal(decimal.records[0].postTurnMs, 0)
  const parsed = parseTimingRecords(jsonl([
    record({ turn: 1, toolMs: null }), record({ turn: 2, toolMs: 0 }), record({ turn: 3, toolMs: 10 }),
    record({ turn: 4, source: 'model', mode: 'model', toolMs: 100, generationMs: 80, postTurnMs: 90 }),
    record({ turn: 5, source: 'none', outcome: 'skipped', toolMs: 999 }),
    record({ turn: 6, source: 'none', outcome: 'failed' }), record({ turn: 7, source: 'none', outcome: 'stale' }),
  ]))
  const report = summarizeTimingRecords(parsed, { now: NOW })
  assert.deepEqual(report.durationsBySource.agent.toolMs, { count: 2, median: 5, p95: 9.5 })
  assert.deepEqual(report.durationsBySource.agent.generationMs, { count: 0, median: null, p95: null })
  assert.deepEqual(report.durationsBySource.model.generationMs, { count: 1, median: 80, p95: 80 })
  assert.deepEqual(report.sourceCounts, { agent: 3, model: 1, none: 3 })
  assert.deepEqual(report.outcomeCounts, { ready: 4, suppressed: 0, failed: 1, skipped: 1, stale: 1 })
  assert.match(formatReport(report), /agent\tgenerationMs\t0\t—\t—/)
  assert.match(formatReport(report), /不证明因果/)
})

test('空样本、单样本、中位数及 p95 的 R-7 插值', () => {
  assert.equal(percentile([], 0.95), null)
  assert.equal(percentile([12], 0.95), 12)
  assert.equal(percentile([4, 1, 3, 2], 0.5), 2.5)
  assert.equal(percentile([0, 100], 0.95), 95)
  assert.ok(Math.abs(percentile(Array.from({ length: 20 }, (_, i) => i + 1), 0.95) - 19.05) < 1e-10)
  assert.throws(() => percentile([1], 2), RangeError)
  assert.deepEqual(summarizeTimingRecords({ records: [], skipped: 2 }, { now: NOW }).durationsBySource.model.toolMs,
    { count: 0, median: null, p95: null })
})

test('覆盖字段兼容旧记录，partial 保留并计数但排除耗时和用量聚合', () => {
  const parsed = parseTimingRecords(jsonl([
    record({ turn: 1, continuationInputTokens: 10 }),
    record({ turn: 2, measurementCoverage: 'full', toolMs: 15, attempts: 2, continuationInputTokens: 20 }),
    record({ turn: 3, measurementCoverage: 'partial', toolMs: 999, attempts: 99, continuationInputTokens: 999 }),
    record({ turn: 4, source: 'model', measurementCoverage: 'partial', generationMs: 888, continuationRequests: 88 }),
    record({ turn: 5, measurementCoverage: 'unknown' }), record({ turn: 6, measurementCoverage: null }),
  ]))
  assert.equal(parsed.skipped, 2)
  assert.equal(parsed.records[0].measurementCoverage, 'full')
  const report = summarizeTimingRecords(parsed, { now: NOW })
  assert.deepEqual(report.coverageCounts, { full: 2, partial: 2 })
  assert.equal(report.counts.samples, 4)
  assert.deepEqual(report.sourceCounts, { agent: 3, model: 1, none: 0 })
  assert.deepEqual(report.durationsBySource.agent.toolMs, { count: 2, median: 10, p95: 14.5 })
  assert.deepEqual(report.durationsBySource.model.generationMs, { count: 0, median: null, p95: null })
  assert.deepEqual(report.usageBySource.agent.attempts, { count: 2, total: 3 })
  assert.deepEqual(report.usageBySource.agent.continuationInputTokens, { count: 2, total: 30 })
  assert.deepEqual(report.usageBySource.agent.continuationOutputTokens, { count: 0, total: null })
  assert.deepEqual(report.usageBySource.model.continuationRequests, { count: 0, total: null })
  assert.match(formatReport(report), /partial=2/)
  assert.match(formatReport(report), /ready\tpartial\t2\t100\t999/)
  const deduped = summarizeTimingRecords(parseTimingRecords(jsonl([
    record(), record({ measurementCoverage: 'partial', recordedAt: '2026-12-28T07:00:00Z' }),
  ])), { now: NOW })
  assert.deepEqual(deduped.coverageCounts, { full: 0, partial: 1 })
  assert.equal(deduped.durationsBySource.agent.turnMs.count, 0)
})

test('CLI 默认值、参数校验、中文帮助和导入无副作用', () => {
  assert.deepEqual(parseArgs([]), { file: DEFAULT_FILE, session: null, days: 7, json: false, help: false })
  assert.deepEqual(parseArgs(['--file', '/tmp/test.jsonl', '--session=s', '--days', '3', '--json']),
    { file: '/tmp/test.jsonl', session: 's', days: 3, json: true, help: false })
  for (const args of [['--days', '0'], ['--days=-1'], ['--days=Infinity'], ['--file'], ['--session', '--json'], ['--unknown']]) {
    assert.throws(() => parseArgs(args))
  }
  assert.throws(() => summarizeTimingRecords({ records: [], skipped: 0 }, { days: 0, now: NOW }))
  const script = new URL('./timing-report.mjs', import.meta.url)
  const imported = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(script.href)})`], { encoding: 'utf8' })
  assert.equal(imported.status, 0, imported.stderr)
  assert.equal(imported.stdout, '')
  assert.equal(imported.stderr, '')
  const help = spawnSync(process.execPath, [script.pathname, '--help'], { encoding: 'utf8' })
  assert.equal(help.status, 0, help.stderr)
  assert.match(help.stdout, /用法：/)
  assert.match(help.stdout, /不联网、不上传/)
})

console.log(`耗时报表自测通过：${tests} 组固定测试`)
