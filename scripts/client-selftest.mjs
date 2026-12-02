// 用迷你 React 跑真实组件，验证「点 ↑ → 发送 → 回填草稿/附件」的整条链路：
// 有草稿、宿主忙、草稿没落地、空草稿、草稿等于建议、附件等宿主可写再挂回。
import assert from 'node:assert/strict'

const storage = new Map()
globalThis.window = {
  localStorage: {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
  },
  addEventListener() {},
  removeEventListener() {},
  requestAnimationFrame: (fn) => setTimeout(fn, 0),
}
globalThis.document = {
  hidden: false,
  body: {},
  addEventListener() {},
  removeEventListener() {},
}
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0)
globalThis.cancelAnimationFrame = () => {}

// ---- 迷你 React ----
let hooks = []
let cursor = 0
let queued = []
const cleanups = new Map()
let scheduled = false
let tree = null

const sameDeps = (a, b) =>
  Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Object.is(v, b[i]))

const React = {
  createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children } }),
  useState(init) {
    const i = cursor++
    if (!(i in hooks)) hooks[i] = { value: typeof init === 'function' ? init() : init }
    const set = (next) => {
      const v = typeof next === 'function' ? next(hooks[i].value) : next
      if (Object.is(v, hooks[i].value)) return
      hooks[i].value = v
      scheduled = true
    }
    return [hooks[i].value, set]
  },
  useRef(init) {
    const i = cursor++
    if (!(i in hooks)) hooks[i] = { current: init }
    return hooks[i]
  },
  useCallback(fn, deps) {
    const i = cursor++
    const prev = hooks[i]
    if (prev !== undefined && sameDeps(prev.deps, deps)) return prev.fn
    hooks[i] = { fn, deps }
    return fn
  },
  useEffect(fn, deps) {
    const i = cursor++
    const prev = hooks[i]
    const changed = prev === undefined || !sameDeps(prev.deps, deps)
    hooks[i] = { deps }
    if (changed) queued.push({ index: i, fn })
  },
}

// ---- 加载插件客户端 ----
let mod = null
window.__ModuleLoader__ = {
  load: ({ factory }) => {
    mod = factory((name) => {
      if (name === 'react') return React
      throw new Error(`unexpected require: ${name}`)
    })
  },
}
await import(new URL('../client.js', import.meta.url).href + '?' + Date.now())
assert.ok(mod !== null, 'module loaded')

let Component = null
mod.apply({
  effect: (fn) => fn(),
  locale: { register: () => () => {} },
  slots: {
    inject: (_name, fn) => fn(),
    register: (_meta, Comp) => {
      Component = Comp
      return () => {}
    },
  },
})
assert.ok(typeof Component === 'function', 'component registered')

function renderOnce() {
  cursor = 0
  queued = []
  tree = Component(props)
  for (const { index, fn } of queued) {
    const cleanup = cleanups.get(index)
    if (typeof cleanup === 'function') cleanup()
    const next = fn()
    cleanups.set(index, typeof next === 'function' ? next : undefined)
  }
}
function flush() {
  let guard = 0
  while (scheduled && guard++ < 50) {
    scheduled = false
    renderOnce()
  }
}

// ---- 假宿主 ----
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function makeHost({ doc, attachments = [], phase = 'plain', occurrences = [] }) {
  const calls = []
  const state = { doc, attachmentIds: attachments, phase, occurrences, draft: doc.text }
  const host = {
    calls,
    state,
    inputActions: {
      persistDraft() {
        calls.push(['persistDraft'])
        window.localStorage.setItem('dsh.conversation.s1', JSON.stringify({ draft: state.doc }))
      },
      setDraft(value) {
        calls.push(['setDraft', value])
        state.doc = typeof value === 'string' ? { text: value, references: [] } : value
        state.draft = state.doc.text
        window.localStorage.setItem('dsh.conversation.s1', JSON.stringify({ draft: state.doc }))
        scheduled = true
        queueMicrotask(flush)
      },
      removeAttachment(id) {
        calls.push(['removeAttachment', id])
        state.attachmentIds = state.attachmentIds.filter((x) => x !== id)
        scheduled = true
        queueMicrotask(flush)
        return true
      },
      addAttachments(ids) {
        calls.push(['addAttachments', ids])
        state.attachmentIds = [...state.attachmentIds, ...ids]
        scheduled = true
        queueMicrotask(flush)
        return true
      },
      submit() {
        calls.push(['submit'])
      },
    },
  }
  return host
}

let props = null
function mount(host, projection) {
  props = {
    sessionId: 's1',
    t: (key) => key,
    inputActions: host.inputActions,
    useInput: (sel) => sel(host.state),
    useSession: (sel) => sel({ running: false }),
    useProjection: (key) => (key === 'followUpPrompts' ? projection : undefined),
  }
  hooks = []
  cleanups.clear()
  scheduled = false
  renderOnce()
  flush()
}

function findByClass(node, cls) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findByClass(child, cls)
      if (hit !== null) return hit
    }
    return null
  }
  if (node === null || typeof node !== 'object') return null
  const children = node.props?.children
  if (node.props?.className === cls) return node
  if (Array.isArray(children)) {
    for (const child of children) {
      const hit = findByClass(child, cls)
      if (hit !== null) return hit
    }
  }
  return null
}

const projection = { turn: 7, items: [{ prompt: '建议文案' }] }
const log = (name) => console.log(`\n=== ${name}`)

// A. 有草稿 + 有附件：发送后文本结构原样回填、附件挂回
log('A 有草稿 + 附件')
{
  const snapshot = {
    text: '我的草稿',
    references: [{ offset: 3, length: 2, label: '@foo.ts', source: 'file', ref: 'f1', clipboardText: '@foo.ts' }],
  }
  const host = makeHost({ doc: snapshot, attachments: ['a1'] })
  mount(host, projection)
  host.calls.length = 0
  findByClass(tree, 'nsx-send').props.onClick()
  flush()
  assert.deepEqual(host.calls[0], ['persistDraft'])
  assert.deepEqual(host.calls[1], ['removeAttachment', 'a1'])
  assert.deepEqual(host.calls[2], ['setDraft', '建议文案'])
  host.state.doc = { text: '建议文案', references: [] }
  host.state.draft = '建议文案'
  scheduled = true
  flush()
  await sleep(50)
  assert.ok(host.calls.some(([n]) => n === 'submit'), 'accepted: submit called')
  // 宿主接受后清空编辑器
  host.state.doc = { text: '', references: [] }
  host.state.draft = ''
  scheduled = true
  flush()
  const restored = host.calls.filter(([n]) => n === 'setDraft').at(-1)
  assert.deepEqual(restored[1], snapshot, 'structured draft restored as-is')
  assert.deepEqual(host.calls.filter(([n]) => n === 'addAttachments').at(-1), ['addAttachments', ['a1']])
  console.log('ok: 快照原样回填 + 附件挂回')
}

// B. 宿主忙（phase 非 plain）：只回填，不发送
log('B 宿主忙')
{
  const snapshot = { text: '别丢我', references: [] }
  const host = makeHost({ doc: snapshot, phase: 'submitting' })
  mount(host, projection)
  host.calls.length = 0
  findByClass(tree, 'nsx-send').props.onClick()
  flush()
  await sleep(700)
  flush()
  assert.ok(!host.calls.some(([n]) => n === 'submit'), 'busy: no submit')
  const last = host.calls.filter(([n]) => n === 'setDraft').at(-1)
  assert.deepEqual(last[1], snapshot, 'busy: draft restored instead of leaving suggestion')
  console.log('ok: 忙时不发送，草稿被还原')
}

// C. 草稿没落到编辑器：超时后不发，且还原
log('C 草稿未落地')
{
  const snapshot = { text: '原文', references: [] }
  const host = makeHost({ doc: snapshot })
  host.inputActions.setDraft = ((orig) => (value) => {
    host.calls.push(['setDraft-noop', value])
    // 模拟宿主忽略了写入：draft 不变
  })(null)
  mount(host, projection)
  host.calls.length = 0
  findByClass(tree, 'nsx-send').props.onClick()
  flush()
  await sleep(700)
  flush()
  assert.ok(!host.calls.some(([n]) => n === 'submit'), 'not landed: no submit')
  console.log('ok: 未落地时不发送')
}

// D. 空草稿：照发，回填也是空的
log('D 空草稿')
{
  const host = makeHost({ doc: { text: '', references: [] } })
  mount(host, projection)
  host.calls.length = 0
  findByClass(tree, 'nsx-send').props.onClick()
  flush()
  host.state.doc = { text: '建议文案', references: [] }
  host.state.draft = '建议文案'
  scheduled = true
  flush()
  await sleep(50)
  assert.ok(host.calls.some(([n]) => n === 'submit'), 'empty draft: submit called')
  host.state.doc = { text: '', references: [] }
  host.state.draft = ''
  scheduled = true
  flush()
  const last = host.calls.filter(([n]) => n === 'setDraft').at(-1)
  assert.equal(last[1].text, '', 'empty draft restored as empty')
  console.log('ok: 空草稿照发并回到空')
}

// E. 草稿正好等于这条建议：内容已就位，直接发
log('E 草稿等于建议')
{
  const host = makeHost({ doc: { text: '建议文案', references: [] } })
  mount(host, projection)
  host.calls.length = 0
  findByClass(tree, 'nsx-send').props.onClick()
  flush()
  await sleep(50)
  assert.ok(host.calls.some(([n]) => n === 'submit'), 'identical draft: still submits')
  console.log('ok: 内容已就位时照常发送')
}

// F. 发送期间摘下的附件：等宿主回到 plain 再挂回
log('F 附件等宿主可写再挂回')
{
  const snapshot = { text: '带附件的草稿', references: [] }
  const host = makeHost({ doc: snapshot, phase: 'plain', attachments: ['a1', 'a2'] })
  mount(host, projection)
  host.calls.length = 0
  findByClass(tree, 'nsx-send').props.onClick()
  flush()
  host.state.doc = { text: '建议文案', references: [] }
  host.state.draft = '建议文案'
  scheduled = true
  flush()
  await sleep(50)
  host.state.phase = 'sending'
  host.state.doc = { text: '', references: [] }
  host.state.draft = ''
  scheduled = true
  flush()
  assert.ok(!host.calls.some(([n]) => n === 'addAttachments'), 'sending phase: deferred')
  host.state.phase = 'plain'
  scheduled = true
  flush()
  const add = host.calls.filter(([n]) => n === 'addAttachments').at(-1)
  assert.deepEqual(add, ['addAttachments', ['a1', 'a2']], 'attachments restored once host is writable')
  console.log('ok: 附件在可写阶段挂回')
}

console.log('\nALL PASSED')