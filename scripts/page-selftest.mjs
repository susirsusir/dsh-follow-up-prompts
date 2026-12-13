#!/usr/bin/env node
/**
 * 自检：验证统计页的悬停 / 钉住 / 键盘交互状态机，不需要浏览器。
 *
 * page-runtime.js 是页面里内联的那段脚本，只依赖 document 上的几个查询和
 * 元素上的属性读写，所以这里用一个够用的假 DOM 把它跑起来：
 *
 * 1. 初始态：显示最新一天，准线隐藏，柱子不分亮暗；
 * 2. 悬停：预览该天，准线以虚线出现，其余柱子压暗；
 * 3. 点击：钉住该天，读数带标签、准线转实线、该柱保持高亮；
 * 4. 钉住时悬停别天：只预览别天且不带标签；指针离开回到钉住的那天；
 * 5. 再点同一天（或 Esc）：解除钉住，回到最新一天；
 * 6. 方向键逐日、Home/End 跳到首尾，并在两端夹住不越界；
 * 7. 累计图：读数换成「累计 / 当天 +」，圆点跟着走；
 * 8. 无关按键不拦截默认行为，否则会挡住页面滚动。
 *
 * 只覆盖状态机；真实浏览器里的渲染另有截图核对。
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const RUNTIME = readFileSync(path.join(HERE, 'page-runtime.js'), 'utf8')

/* ---------- 够用的假 DOM ---------- */

class El {
  constructor(tag, attrs = {}) {
    this.tag = tag
    this.attrs = { ...attrs }
    this.kids = []
    this.handlers = new Map()
    this._html = ''
  }

  get classes() {
    return String(this.attrs.class ?? '').split(/\s+/).filter(Boolean)
  }

  get dataset() {
    const out = {}
    for (const [k, v] of Object.entries(this.attrs)) {
      if (k.startsWith('data-')) out[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = String(v)
    }
    return out
  }

  getAttribute(name) {
    return name in this.attrs ? String(this.attrs[name]) : null
  }

  setAttribute(name, value) {
    this.attrs[name] = String(value)
  }

  set innerHTML(html) {
    this._html = String(html)
  }

  get innerHTML() {
    return this._html
  }

  /* the page only ever writes markup into the readout, so text is enough */
  get text() {
    return this._html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
  }

  addEventListener(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, [])
    this.handlers.get(type).push(fn)
  }

  dispatchEvent(event) {
    for (const fn of this.handlers.get(event.type) ?? []) fn(event)
    return true
  }

  matches(selector) {
    if (selector.startsWith('.')) return this.classes.includes(selector.slice(1))
    const [tag, cls] = selector.split('.')
    return this.tag === tag && (!cls || this.classes.includes(cls))
  }

  querySelectorAll(selector) {
    return this.kids.filter((kid) => kid.matches(selector))
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null
  }

  focus() {}
}

const event = (type, extra = {}) => {
  let defaultPrevented = false
  return { type, defaultPrevented: false, preventDefault() { defaultPrevented = true; this.defaultPrevented = true }, ...extra }
}

const DAYS = [
  { day: '2026-12-06', v: 10, acc: 100, ma: 10 },
  { day: '2026-12-07', v: 0, acc: 100, ma: 5 },
  { day: '2026-12-08', v: 500, acc: 600, ma: 170 },
  { day: '2026-12-09', v: 20, acc: 620, ma: 133 },
  { day: '2026-12-10', v: 30, acc: 650, ma: 112 },
  { day: '2026-12-11', v: 242, acc: 892, ma: 132 },
]

function buildChart(kind) {
  const svg = new El('svg', { class: 'chart', 'data-chart': kind })
  const cross = new El('line', { class: 'cross', opacity: '0', 'stroke-dasharray': '3 3' })
  svg.kids.push(cross)
  if (kind === 'cumulative') svg.kids.push(new El('circle', { class: 'pin', opacity: '0' }))
  DAYS.forEach((d, i) => {
    svg.kids.push(new El('rect', {
      class: 'hit',
      'data-i': String(i),
      'data-day': d.day,
      'data-v': String(d.v),
      'data-acc': String(d.acc),
      'data-ma': String(d.ma),
      'data-y': String(200 - i * 10),
      x: String(i * 40),
      width: '40',
    }))
    svg.kids.push(new El('rect', { class: 'bar', 'data-i': String(i), 'fill-opacity': '0.85' }))
  })
  return svg
}

function mount() {
  const daily = buildChart('daily')
  const cumulative = buildChart('cumulative')
  const readouts = { daily: new El('p', { class: 'readout' }), cumulative: new El('p', { class: 'readout' }) }
  const head = new El('main')
  head.kids.push(daily, cumulative)
  const document = {
    char: 'fake',
    querySelectorAll: (sel) => (sel === 'svg.chart' ? [daily, cumulative] : []),
    getElementById: (id) => readouts[id.slice(2)] ?? null,
  }
  return { document, daily, cumulative, readouts }
}

/* ---------- 断言 ---------- */

const results = []
function check(label, ok, detail) {
  results.push({ label, ok })
  console.log(`${ok ? '  ✓' : '  ✗'} ${label}${ok || detail === undefined ? '' : `\n      ${detail}`}`)
}

function equal(label, actual, expected) {
  check(label, Object.is(actual, expected), `实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`)
}

const barOpacity = (svg) => svg.querySelectorAll('.bar').map((b) => b.getAttribute('fill-opacity'))
const dimmed = (svg) => barOpacity(svg).filter((o) => o === '0.28').length
const lit = (svg) => barOpacity(svg).map((o, i) => (o === '0.95' ? i : -1)).filter((i) => i >= 0)

/* ---------- 用例 ---------- */

console.log('页面交互状态机')

const { document, daily, cumulative, readouts } = mount()
new Function('document', RUNTIME)(document)

const HELD = ' 已钉住 · pinned'
const out = readouts.daily
const cross = daily.querySelector('.cross')
const hits = daily.querySelectorAll('.hit')
const key = (k, target = daily) => {
  const e = event('keydown', { key: k })
  target.dispatchEvent(e)
  return e
}

equal('初始显示最新一天', out.text, '2026-12-11 · 当天 242 · 7 日均 132')
equal('初始准线隐藏', cross.getAttribute('opacity'), '0')
check('初始不带钉住标签', !out.innerHTML.includes('已钉住'))
check('初始柱子不分亮暗', dimmed(daily) === 0 && lit(daily).length === 0, `dim=${dimmed(daily)} lit=${lit(daily)}`)

hits[3].dispatchEvent(event('pointerenter'))
equal('悬停预览该天', out.text, '2026-12-09 · 当天 20 · 7 日均 133')
equal('悬停出现准线', cross.getAttribute('opacity'), '1')
equal('悬停准线为虚线', cross.getAttribute('stroke-dasharray'), '3 3')
equal('悬停压暗其余柱子', dimmed(daily), DAYS.length - 1)
equal('悬停高亮当前柱', lit(daily).join(','), '3')

hits[3].dispatchEvent(event('pointerdown'))
equal('点击钉住该天', out.text, '2026-12-09 · 当天 20 · 7 日均 133' + HELD)
check('钉住带标签', out.innerHTML.includes('已钉住'), out.innerHTML)
equal('钉住准线转实线', cross.getAttribute('stroke-dasharray'), 'none')

hits[0].dispatchEvent(event('pointerenter'))
equal('钉住时悬停只预览', out.text, '2026-12-06 · 当天 10 · 7 日均 10')
check('预览时不带标签', !out.innerHTML.includes('已钉住'), out.innerHTML)
equal('预览准线回到虚线', cross.getAttribute('stroke-dasharray'), '3 3')

daily.dispatchEvent(event('pointerleave'))
equal('离开回到钉住的天', out.text, '2026-12-09 · 当天 20 · 7 日均 133' + HELD)
check('回到钉住后标签还在', out.innerHTML.includes('已钉住'), out.innerHTML)

hits[3].dispatchEvent(event('pointerdown'))
equal('再点同一天解除钉住', out.text, '2026-12-11 · 当天 242 · 7 日均 132')
equal('解除后准线隐藏', cross.getAttribute('opacity'), '0')
check('解除后标签消失', !out.innerHTML.includes('已钉住'), out.innerHTML)

key('ArrowLeft')
equal('左键从最新一天往回一天', out.text, '2026-12-10 · 当天 30 · 7 日均 112' + HELD)
check('方向键钉住', out.innerHTML.includes('已钉住'), out.innerHTML)
key('ArrowLeft')
key('ArrowRight')
equal('右键再往回一步', out.text, '2026-12-10 · 当天 30 · 7 日均 112' + HELD)

key('Home')
equal('Home 跳到第一天', out.text, '2026-12-06 · 当天 10 · 7 日均 10' + HELD)
key('ArrowLeft')
equal('最左再按左不越界', out.text, '2026-12-06 · 当天 10 · 7 日均 10' + HELD)
key('End')
equal('End 跳到最后一天', out.text, '2026-12-11 · 当天 242 · 7 日均 132' + HELD)
key('ArrowRight')
equal('最右再按右不越界', out.text, '2026-12-11 · 当天 242 · 7 日均 132' + HELD)

key('Escape')
check('Esc 解除钉住', !out.innerHTML.includes('已钉住'), out.innerHTML)
equal('解除后回到最新一天', out.text, '2026-12-11 · 当天 242 · 7 日均 132')

const idle = key('a')
check('无关按键不改状态', out.text === '2026-12-11 · 当天 242 · 7 日均 132' && !out.innerHTML.includes('已钉住'), out.text)
check('无关按键不拦截默认行为', idle.defaultPrevented === false, `prevented=${idle.defaultPrevented}`)
const arrow = key('ArrowLeft')
check('方向键拦截默认行为（避免滚页面）', arrow.defaultPrevented === true, `prevented=${arrow.defaultPrevented}`)

/* 累计图：读数换成累计口径，圆点跟着走 */
const cumOut = readouts.cumulative
const cumCross = cumulative.querySelector('.cross')
const pin = cumulative.querySelector('.pin')
equal('累计图初始显示最新一天', cumOut.text, '2026-12-11 · 累计 892 · 当天 +242')
equal('累计图圆点初始隐藏', pin.getAttribute('opacity'), '0')
cumulative.querySelectorAll('.hit')[2].dispatchEvent(event('pointerenter'))
equal('累计图读数用累计口径', cumOut.text, '2026-12-08 · 累计 600 · 当天 +500')
equal('累计图准线出现', cumCross.getAttribute('opacity'), '1')
equal('累计图圆点出现', pin.getAttribute('opacity'), '1')
equal('圆点 x 落在当天格中间', pin.getAttribute('cx'), String(2 * 40 + 20))
equal('圆点 y 取当天数据点', pin.getAttribute('cy'), '180')

const failed = results.filter((r) => !r.ok).length
console.log(failed === 0 ? `\n全部 ${results.length} 项通过` : `\n${failed} / ${results.length} 项失败`)
process.exitCode = failed === 0 ? 0 : 1
