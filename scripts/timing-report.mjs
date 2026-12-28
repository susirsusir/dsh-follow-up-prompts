#!/usr/bin/env node
/** Local-only timing report. Importing this module never reads files or runs the CLI. */
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const DAY_MS = 86400000
const SOURCES = ['agent', 'model', 'none']
const OUTCOMES = ['ready', 'suppressed', 'failed', 'skipped', 'stale']
export const DURATION_FIELDS = ['turnMs', 'toolMs', 'submitToEndMs', 'postTurnMs', 'generationMs']
export const USAGE_FIELDS = ['attempts', 'continuationRequests', 'continuationInputTokens', 'continuationOutputTokens']
export const DEFAULT_FILE = path.join(os.tmpdir(), 'dsh-follow-up-prompts.metrics.jsonl')
const NOTICE = '仅汇总本地观测；来源分组不证明因果节省。null 表示未测量，不按 0 计算，也不表示没有生成耗时。postTurnMs 是后端发布耗时，不是界面展示耗时。partial 为部分测量，仅逐行显示，不参与耗时及用量聚合；旧记录缺省为 full。'
const integer = (value) => Number.isSafeInteger(value) && value >= 0
const nullableNumber = (value) => value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0)
const nullableString = (value) => value === null || typeof value === 'string'

function isoTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return NaN
  const [year, month, day] = value.slice(0, 10).split('-').map(Number)
  const calendar = new Date(0)
  calendar.setUTCFullYear(year, month - 1, day)
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) return NaN
  return Date.parse(value)
}

function validRecord(record) {
  return record !== null && typeof record === 'object' && !Array.isArray(record)
    && record.schemaVersion === 1 && Number.isFinite(isoTime(record.recordedAt))
    && typeof record.sessionId === 'string' && record.sessionId.trim().length > 0
    && integer(record.turn) && ['model', 'hybrid'].includes(record.mode)
    && SOURCES.includes(record.source) && OUTCOMES.includes(record.outcome)
    && (record.measurementCoverage === undefined || ['full', 'partial'].includes(record.measurementCoverage))
    && integer(record.items) && DURATION_FIELDS.every((field) => nullableNumber(record[field]))
    && integer(record.attempts) && integer(record.continuationRequests)
    && ['continuationInputTokens', 'continuationOutputTokens'].every((field) => record[field] === null || integer(record[field]))
    && nullableString(record.provider) && nullableString(record.model)
}

/** Parse JSONL without IO; blank lines are ignored, invalid/unknown schemas counted. */
export function parseTimingRecords(text) {
  const records = []
  let skipped = 0
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const record = JSON.parse(line)
      if (validRecord(record)) records.push({ ...record, measurementCoverage: record.measurementCoverage ?? 'full' })
      else skipped += 1
    } catch {
      skipped += 1
    }
  }
  return { records, skipped }
}

/** Linear interpolation at (n - 1) * p (R-7); no samples returns null. */
export function percentile(values, p) {
  if (!Number.isFinite(p) || p < 0 || p > 1) throw new RangeError('分位数必须在 0 到 1 之间')
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const position = (sorted.length - 1) * p
  const lower = Math.floor(position)
  const fraction = position - lower
  return sorted[lower] * (1 - fraction) + sorted[Math.ceil(position)] * fraction
}

/** Dedupe globally, then filter using recordedAt in [now - days * 24h, now]. */
export function summarizeTimingRecords(parsed, { days = 7, session = null, now = Date.now() } = {}) {
  if (!Number.isFinite(days) || days <= 0) throw new RangeError('天数必须是大于 0 的数字')
  const nowMs = now instanceof Date ? now.getTime() : now
  if (!Number.isFinite(nowMs)) throw new RangeError('当前时间无效')
  const latest = new Map()
  for (const record of parsed.records) {
    const key = JSON.stringify([record.sessionId, record.turn])
    const previous = latest.get(key)
    if (!previous || isoTime(record.recordedAt) >= isoTime(previous.recordedAt)) latest.set(key, record)
  }
  const fromMs = nowMs - days * DAY_MS
  if (!Number.isFinite(fromMs) || Math.abs(fromMs) > 8640000000000000) throw new RangeError('天数超出有效日期范围')
  const records = [...latest.values()].filter((record) => {
    const time = isoTime(record.recordedAt)
    return time >= fromMs && time <= nowMs && (session === null || record.sessionId === session)
  }).sort((a, b) => isoTime(a.recordedAt) - isoTime(b.recordedAt)
    || a.sessionId.localeCompare(b.sessionId) || a.turn - b.turn)
  const sourceCounts = Object.fromEntries(SOURCES.map((source) => [source, 0]))
  const outcomeCounts = Object.fromEntries(OUTCOMES.map((outcome) => [outcome, 0]))
  const coverageCounts = { full: 0, partial: 0 }
  for (const record of records) {
    sourceCounts[record.source] += 1
    outcomeCounts[record.outcome] += 1
    coverageCounts[record.measurementCoverage ?? 'full'] += 1
  }
  const fullRecords = records.filter((record) => record.measurementCoverage !== 'partial')
  const durationsBySource = Object.fromEntries(['agent', 'model'].map((source) => [source,
    Object.fromEntries(DURATION_FIELDS.map((field) => {
      const samples = fullRecords.filter((record) => record.source === source && record[field] !== null).map((record) => record[field])
      return [field, { count: samples.length, median: percentile(samples, 0.5), p95: percentile(samples, 0.95) }]
    })),
  ]))
  const usageBySource = Object.fromEntries(SOURCES.map((source) => [source,
    Object.fromEntries(USAGE_FIELDS.map((field) => {
      const samples = fullRecords.filter((record) => record.source === source && record[field] !== null).map((record) => record[field])
      return [field, { count: samples.length, total: samples.length ? samples.reduce((sum, value) => sum + value, 0) : null }]
    })),
  ]))
  return {
    schemaVersion: 1,
    window: { days, from: new Date(fromMs).toISOString(), to: new Date(nowMs).toISOString(), session },
    counts: { parsed: parsed.records.length, skipped: parsed.skipped, duplicates: parsed.records.length - latest.size,
      filtered: latest.size - records.length, samples: records.length },
    sourceCounts, outcomeCounts, coverageCounts, durationsBySource, usageBySource, records,
    percentileMethod: 'R-7：排序后在 (n - 1) × p 位置线性插值',
    notice: NOTICE,
  }
}

export function parseArgs(argv) {
  const options = { file: DEFAULT_FILE, session: null, days: 7, json: false, help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const argument = argv[i]
    if (argument === '--json') { options.json = true; continue }
    if (argument === '--help' || argument === '-h') { options.help = true; continue }
    const equal = argument.indexOf('=')
    const flag = equal < 0 ? argument : argument.slice(0, equal)
    if (!['--file', '--session', '--days'].includes(flag)) throw new Error(`未知参数：${argument}`)
    const value = equal < 0 ? argv[++i] : argument.slice(equal + 1)
    if (!value || value.startsWith('--')) throw new Error(`${flag} 缺少参数值`)
    if (flag === '--days') {
      const days = Number(value)
      if (!Number.isFinite(days) || days <= 0) throw new Error('--days 必须是大于 0 的数字')
      options.days = days
    } else options[flag.slice(2)] = value
  }
  return options
}

const HELP = `用法：node scripts/timing-report.mjs [--file PATH] [--session ID] [--days N] [--json]

只读取本地 JSONL，不连接服务器、不联网、不上传数据。
  --file PATH   数据路径（默认：${DEFAULT_FILE}）
  --session ID  只显示指定会话
  --days N      最近 N × 24 小时（默认 7，按 recordedAt 过滤）
  --json        输出结构化 JSON
  --help, -h    显示帮助

每个 sessionId + turn 保留 recordedAt 最新记录；同时间保留文件中后出现的记录。
空行忽略；格式错误、缺字段或不认识的 schema/enums 跳过并计数。
耗时单位为毫秒；中位数及 p95 使用 R-7 线性插值，仅统计非 null 样本。
${NOTICE}`

const cell = (value) => value === null ? '—' : String(value).replace(/[\t\r\n]/g, ' ')
const ms = (value) => value === null ? '—' : Number(value.toFixed(2)).toString()
export function formatReport(report) {
  const { counts, window } = report
  const lines = [
    '后续提示本地耗时报表',
    `范围：${window.from} 至 ${window.to}；会话：${window.session ?? '全部'}`,
    `样本：${counts.samples}；有效行：${counts.parsed}；跳过无效行：${counts.skipped}；重复行：${counts.duplicates}；筛除：${counts.filtered}`,
    `来源：${Object.entries(report.sourceCounts).map(([key, value]) => `${key}=${value}`).join('，')}`,
    `结果：${Object.entries(report.outcomeCounts).map(([key, value]) => `${key}=${value}`).join('，')}`,
    `测量覆盖：full=${report.coverageCounts.full}；partial=${report.coverageCounts.partial}（排除耗时及用量聚合）`,
    '', '逐行记录（耗时：毫秒；—：未测量）',
    ['记录时间', '会话', '轮次', '模式', '来源', '结果', '测量覆盖', '条目数', ...DURATION_FIELDS, '尝试数', '已提交续答消息数', '续输入令牌', '续输出令牌', '提供方', '模型'].join('\t'),
    ...report.records.map((record) => [record.recordedAt, record.sessionId, record.turn, record.mode, record.source,
      record.outcome, record.measurementCoverage ?? 'full', record.items, ...DURATION_FIELDS.map((field) => record[field]), record.attempts,
      record.continuationRequests, record.continuationInputTokens, record.continuationOutputTokens,
      record.provider, record.model].map(cell).join('\t')),
    '', '按来源汇总（毫秒）', '来源\t耗时字段\t样本数\t中位数\tp95',
  ]
  for (const [source, fields] of Object.entries(report.durationsBySource)) {
    for (const [field, stats] of Object.entries(fields)) lines.push([source, field, stats.count, ms(stats.median), ms(stats.p95)].join('\t'))
  }
  lines.push('', '按来源汇总用量（仅 full）', '来源\t用量字段\t样本数\t合计')
  for (const [source, fields] of Object.entries(report.usageBySource)) {
    for (const [field, stats] of Object.entries(fields)) lines.push([source, field, stats.count, cell(stats.total)].join('\t'))
  }
  lines.push('', `分位数：${report.percentileMethod}`, report.notice)
  return lines.join('\n')
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const options = parseArgs(argv)
    if (options.help) { console.log(HELP); return }
    const parsed = parseTimingRecords(await readFile(options.file, 'utf8'))
    const report = summarizeTimingRecords(parsed, options)
    report.file = path.resolve(options.file)
    console.log(options.json ? JSON.stringify(report, null, 2) : formatReport(report))
  } catch (error) {
    console.error(`耗时报表失败：${error.code === 'ENOENT' ? '本地数据文件不存在；请用 --file 指定已有 JSONL 文件。' : error.message}`)
    process.exitCode = 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main()
