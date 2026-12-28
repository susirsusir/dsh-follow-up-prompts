#!/usr/bin/env node
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const testDir = mkdtempSync(join(tmpdir(), 'fup-hybrid-test-'))
process.env.DSH_FOLLOW_UP_PROMPTS_LOG_FILE = join(testDir, 'debug.log')
process.env.DSH_FOLLOW_UP_PROMPTS_METRICS_FILE = join(testDir, 'metrics.jsonl')
const { apply } = await import('../index.js')

const TOOL = 'set_follow_up_prompts'
const KIND = 'dsh-follow-up-prompts/agent-v1'
const wait = () => new Promise((resolve) => setTimeout(resolve, 30))

function harness({ mode = 'hybrid', tools = true, writes = true, origin } = {}) {
  const handlers = []
  const specs = new Map()
  const definitions = new Map()
  const states = new Map()
  const events = []
  const calls = []
  const cleanups = []
  let seq = 0
  const ctx = {
    effect(fn) { const cleanup = fn(); cleanups.push(cleanup); return { dispose() { cleanup?.() } } },
    on(name, fn) { if (name === 'session/event') handlers.push(fn) },
    logger: { warn() {} },
    sessionProjections: { async register(spec) { specs.set(spec.key, spec); return {
      stateOf(session) { return states.get(session) ?? spec.init(session.header) }, dispose() {},
    } } },
    llm: {
      async listModels() { return [{ id: 'test' }] },
      async prepareCall(config) {
        calls.push(config)
        return { config, stream: async function* () {
          yield { type: 'text-delta', text: '{"suggestions":[{"prompt":"模型兜底"}]}' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        } }
      },
    },
    inject(deps, fn) {
      if (deps.includes('tools') && tools) fn({ effect: ctx.effect, tools: {
        register(tool) { definitions.set(tool.name, tool); return () => definitions.delete(tool.name) },
      } })
      if (deps.includes('connection')) fn({ effect: ctx.effect, connection: { fetch: { register() { return () => {} } } } })
    },
  }
  apply(ctx, { suggestionMode: mode })
  const makeSession = (id, sessionOrigin = origin) => {
    const session = { id, header: { id, origin: sessionOrigin }, seq: 0,
      requestHeader: () => ({ config: { provider: 'test', model: 'test' } }),
    }
    if (writes) {
      session.publicationEntry = () => ({})
      session.commit = (event) => fire(event, session)
    }
    return session
  }
  const session = makeSession('hybrid-selftest')
  function fire(event, target = session) {
    event = { time: Date.now(), seq: seq++, ...event }
    target.seq = seq
    events.push({ event, target })
    const spec = specs.get('followUpPrompts')
    const prev = states.get(target) ?? spec.init(target.header)
    states.set(target, spec.apply(prev, event))
    for (const fn of handlers) fn(target, event)
  }
  function start(target = session, turn = 1) {
    fire({ type: 'turn/start', data: { turn } }, target)
    fire({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '完成任务' }] } }, target)
  }
  function end(target = session, turn = 1, kind = 'completed') {
    fire({ type: 'assistant/message', data: { turn, message: { content: [{ type: 'text', text: '已完成' }] } } }, target)
    fire({ type: 'turn/end', data: { turn, reason: { kind, error: { message: 'upstream failure' } } } }, target)
  }
  async function submit(suggestions, { target = session, turn = 1, id = 'suggestions-1', fail = false } = {}) {
    const tool = definitions.get(TOOL)
    const args = { suggestions }
    fire({ type: 'tool/call', data: { turn, callId: id, name: TOOL, arguments: JSON.stringify(args) } }, target)
    const value = await tool.execute(args, { agent: { session: target }, signal: new AbortController().signal })
    fire({ type: 'tool/result', data: { turn, message: {
      toolCallId: id, content: tool.output.render(args, value), isError: fail,
    } } }, target)
    return value
  }
  const prompts = (target = session) => (states.get(target)?.items ?? []).map((item) => item.prompt)
  return { definitions, states, events, calls, specs, session, makeSession, fire, start, end, submit, prompts, cleanups }
}

const next = [{ prompt: '补充测试' }, { prompt: '更新文档' }]
const tests = []
async function test(name, fn) { await fn(); tests.push(name); console.log(`ok: ${name}`) }

await test('schema、输入校验与工具清理', async () => {
  const h = harness()
  const tool = h.definitions.get(TOOL)
  assert.equal(tool.parameters.type, 'object')
  assert.equal(tool.parameters.additionalProperties, false)
  assert.equal(tool.parameters.properties.suggestions.type, 'array')
  const keywords = new Set(['type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'description', 'title', 'default', 'examples'])
  function supported(schema) {
    for (const key of Object.keys(schema)) assert.ok(keywords.has(key), `unsupported DSH schema keyword: ${key}`)
    for (const child of Object.values(schema.properties ?? {})) supported(child)
    if (schema.items) supported(schema.items)
    for (const child of schema.oneOf ?? []) supported(child)
  }
  supported(tool.parameters); supported(tool.output.schema)
  assert.equal(tool.host, 'independent')
  h.start()
  const exec = { agent: { session: h.session }, signal: new AbortController().signal }
  for (const suggestions of [[{ prompt: '单条' }], [...next, ...next], [{ prompt: '' }, next[0]],
    [{ prompt: 'x'.repeat(81) }, next[0]], [{ prompt: 'a\nb' }, next[0]],
    [{ prompt: 'Same  text' }, { prompt: ' same text ' }], [{ prompt: 'a', extra: true }, next[0]]]) {
    await assert.rejects(tool.execute({ suggestions }, exec))
  }
  await assert.rejects(tool.execute({ suggestions: next, extra: true }, exec))
  await assert.rejects(tool.execute({ suggestions: next }, { signal: exec.signal }))
  const aborted = new AbortController(); aborted.abort()
  await assert.rejects(tool.execute({ suggestions: next }, { ...exec, signal: aborted.signal }))
  assert.equal((await tool.execute({ suggestions: [...next, { prompt: ' 检查兼容性 ' }] }, exec)).suggestions[2].prompt, '检查兼容性')
  for (const cleanup of h.cleanups) if (typeof cleanup === 'function') cleanup()
  assert.equal(h.definitions.size, 0)
})

await test('主 Agent 优先，完成前隐藏，标准日志可重放', async () => {
  const h = harness(); h.start(); await h.submit(next)
  assert.deepEqual(h.prompts(), [])
  h.end(); await wait()
  assert.deepEqual(h.prompts(), next.map((item) => item.prompt))
  assert.equal(h.calls.length, 0)
  const spec = h.specs.get('followUpPrompts')
  const replay = h.events.reduce((state, { event }) => spec.apply(state, event), spec.init(h.session.header))
  assert.deepEqual(replay.items, next)
  assert.equal(replay.source, 'agent')
})

await test('明确空列表抑制兜底', async () => {
  const h = harness(); h.start(); await h.submit([]); h.end(); await wait()
  assert.deepEqual(h.prompts(), []); assert.equal(h.calls.length, 0)
})

await test('漏提交、工具服务缺失时模型兜底', async () => {
  for (const tools of [true, false]) {
    const h = harness({ tools }); h.start(); h.end(); await wait()
    assert.deepEqual(h.prompts(), ['模型兜底']); assert.equal(h.calls.length, 1)
  }
})

await test('失败、非法或被重写的结果不采纳', async () => {
  for (const content of ['invalid JSON', JSON.stringify({ kind: KIND, turn: 9, suggestions: next }),
    JSON.stringify({ kind: KIND, turn: 1, suggestions: [{ prompt: '单条' }] })]) {
    const h = harness(); h.start()
    h.fire({ type: 'tool/call', data: { turn: 1, name: TOOL, callId: 'bad' } })
    h.fire({ type: 'tool/result', data: { turn: 1, message: { toolCallId: 'bad', content: [{ type: 'text', text: content }] } } })
    h.end(); await wait(); assert.deepEqual(h.prompts(), ['模型兜底'])
  }
  const h = harness(); h.start(); await h.submit(next, { fail: true }); h.end(); await wait()
  assert.deepEqual(h.prompts(), ['模型兜底'])
})

await test('提交后的业务调用、结果和真人消息使候选失效', async () => {
  for (const event of [
    { type: 'tool/call', data: { turn: 1, name: 'bash', callId: 'work' } },
    { type: 'tool/result', data: { turn: 1, message: { toolCallId: 'work', content: [] } } },
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '再修改' }] } },
  ]) {
    const h = harness(); h.start(); await h.submit(next); h.fire(event); h.end(); await wait()
    assert.deepEqual(h.prompts(), ['模型兜底'])
  }
})

await test('重复提交采用最后成功候选', async () => {
  const h = harness(); h.start(); await h.submit(next)
  await h.submit([{ prompt: '查看改动' }, { prompt: '完善验收' }], { id: 'suggestions-2' })
  h.end(); await wait(); assert.deepEqual(h.prompts(), ['查看改动', '完善验收'])
})

await test('error 用模型恢复，aborted 不展示', async () => {
  for (const kind of ['error', 'aborted']) {
    const h = harness(); h.start(); await h.submit(next); h.end(h.session, 1, kind); await wait()
    assert.deepEqual(h.prompts(), kind === 'error' ? ['模型兜底'] : [])
    assert.equal(h.calls.length, kind === 'error' ? 1 : 0)
  }
})

await test('新轮清空，旧结果不回写，回合外拒绝提交', async () => {
  const h = harness(); h.start(); await h.submit(next); h.end(); await wait()
  await assert.rejects(h.definitions.get(TOOL).execute({ suggestions: next }, { agent: { session: h.session } }))
  h.start(h.session, 2); assert.deepEqual(h.prompts(), [])
  h.fire({ type: 'tool/result', data: { turn: 1, message: { toolCallId: 'suggestions-1', content: [{ type: 'text', text: JSON.stringify({ kind: KIND, turn: 1, suggestions: next }) }] } } })
  h.end(h.session, 2); await wait(); assert.deepEqual(h.prompts(), ['模型兜底'])
})

await test('会话隔离与子 Agent 拒绝', async () => {
  const h = harness(); const other = h.makeSession('other'); const child = h.makeSession('child', 'subagent')
  h.start(); h.start(other); await h.submit(next); h.end(); h.end(other); await wait()
  assert.deepEqual(h.prompts(), ['补充测试', '更新文档']); assert.deepEqual(h.prompts(other), ['模型兜底'])
  h.start(child)
  await assert.rejects(h.submit(next, { target: child }))
  h.end(child); await wait(); assert.deepEqual(h.prompts(child), [])
})

await test('主 Agent 路径在内部写入面缺失时仍可展示', async () => {
  const h = harness({ writes: false }); h.start(); await h.submit(next); h.end(); await wait()
  const state = h.states.get(h.session)
  assert.deepEqual(h.specs.get('followUpPrompts').wire.view(state).items, next)
  assert.equal(h.specs.get('followUpPrompts').wire.view(state).unavailable, null)
  assert.equal(h.calls.length, 0)
})

await test('PTC 嵌套提交可重放，外层成功保留，后续工作或外层失败使其失效', async () => {
  for (const variant of ['success', 'later-work', 'root-error']) {
    const h = harness(); h.start()
    h.fire({ type: 'tool/call', data: { turn: 1, callId: 'program', name: 'run_code' } })
    h.fire({ type: 'tool/ptc-dispatch-start', data: { rootCallId: 'program', subCallId: 'nested', name: TOOL } })
    const value = await h.definitions.get(TOOL).execute({ suggestions: next }, { agent: { session: h.session } })
    h.fire({ type: 'tool/ptc-dispatch', data: { rootCallId: 'program', subCallId: 'nested', name: TOOL,
      isError: false, content: [{ type: 'text', text: JSON.stringify(value) }] } })
    if (variant === 'later-work') {
      h.fire({ type: 'tool/ptc-dispatch-start', data: { rootCallId: 'program', subCallId: 'later', name: 'bash' } })
    }
    h.fire({ type: 'tool/result', data: { turn: 1, message: { toolCallId: 'program', isError: variant === 'root-error', content: [] } } })
    h.end(); await wait()
    assert.deepEqual(h.prompts(), variant === 'success' ? ['补充测试', '更新文档'] : ['模型兜底'])
    const spec = h.specs.get('followUpPrompts')
    const replay = h.events.reduce((state, { event }) => spec.apply(state, event), spec.init(h.session.header))
    assert.deepEqual(replay.items.map((item) => item.prompt), h.prompts())
  }
})

await test('默认 model 模式保持原行为', async () => {
  const h = harness({ mode: 'model' }); assert.equal(h.definitions.size, 0)
  h.start(); h.end(); await wait(); assert.deepEqual(h.prompts(), ['模型兜底'])
})

await test('回合中加载时从投影恢复轮次与工具状态', async () => {
  const h = harness(); await wait()
  const spec = h.specs.get('followUpPrompts')
  let restored = spec.init(h.session.header)
  restored = spec.apply(restored, { type: 'turn/start', data: { turn: 7 } })
  h.states.set(h.session, restored)
  await h.submit(next, { turn: 7 })
  h.end(h.session, 7); await wait()
  assert.deepEqual(h.prompts(), ['补充测试', '更新文档'])
  assert.equal(h.calls.length, 0)
})

await test('计时带会话轮次、续答用量，未测量保留 null', async () => {
  const h = harness(); h.start()
  h.fire({ type: 'tool/call', time: 1000, data: { turn: 1, name: TOOL, callId: 'timed' } })
  h.fire({ type: 'tool/result', time: 1007, data: { turn: 1, message: { toolCallId: 'timed', content: [{ type: 'text',
    text: JSON.stringify({ kind: KIND, turn: 1, suggestions: next }) }] } } })
  h.fire({ type: 'assistant/message', time: 1200, data: { turn: 1, usage: { inputTokens: 123, outputTokens: 45 },
    message: { content: [{ type: 'text', text: '完成' }] } } })
  h.fire({ type: 'turn/end', time: 1250, data: { turn: 1, reason: { kind: 'completed' } } })
  const rows = readFileSync(process.env.DSH_FOLLOW_UP_PROMPTS_METRICS_FILE, 'utf8').trim().split('\n').map(JSON.parse)
  const last = rows.at(-1)
  assert.equal(last.sessionId, h.session.id); assert.equal(last.turn, 1)
  assert.equal(last.toolMs, 7); assert.equal(last.submitToEndMs, 243)
  assert.equal(last.generationMs, null); assert.equal(last.postTurnMs, 0)
  assert.equal(last.continuationRequests, 1)
  assert.equal(last.continuationInputTokens, 123); assert.equal(last.continuationOutputTokens, 45)
  assert.equal(last.turnMs, null) // Synthetic timestamps precede start; no fabricated negative duration.
  assert.ok(rows.some((row) => row.source === 'model' && row.attempts === 1 && Number.isFinite(row.generationMs)))
  assert.ok(rows.some((row) => row.outcome === 'suppressed' && row.items === 0))
})

await test('部分用量不冒充完整合计，加载覆盖可识别', async () => {
  const h = harness(); h.start(); await h.submit(next)
  h.fire({ type: 'assistant/message', data: { turn: 1, message: { content: [] } } })
  h.fire({ type: 'assistant/message', data: { turn: 1, usage: { inputTokens: 10, outputTokens: 20 }, message: { content: [] } } })
  h.end()
  const rows = readFileSync(process.env.DSH_FOLLOW_UP_PROMPTS_METRICS_FILE, 'utf8').trim().split('\n').map(JSON.parse)
  assert.equal(rows.at(-1).continuationInputTokens, null)
  assert.equal(rows.at(-1).continuationOutputTokens, null)
  assert.equal(rows.at(-1).measurementCoverage, 'full')
  assert.ok(rows.some((row) => row.measurementCoverage === 'partial'))
})

console.log(`\nALL PASSED (${tests.length} groups)`)
