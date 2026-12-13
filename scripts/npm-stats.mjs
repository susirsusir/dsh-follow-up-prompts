#!/usr/bin/env node
/**
 * Generates the npm download chart embedded in README.md / README.zh-CN.md.
 *
 * Pulls the daily download series from the public npm API, merges it into a
 * small JSON store so history survives, and emits light + dark SVGs plus
 * index.html, the standalone page published on GitHub Pages.
 *
 *   node scripts/npm-stats.mjs --mode=daily --out=badges
 *   node scripts/npm-stats.mjs --mode=cumulative --days=90
 *   node scripts/npm-stats.mjs --mode=both --out=site      (charts + index.html)
 *   node scripts/npm-stats.mjs --mode=page --out=site/index.html  (page only)
 *   node scripts/npm-stats.mjs --dry --out=/tmp/preview
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'

const DAY = 864e5

const args = Object.fromEntries(
  process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
    const [k, ...v] = a.replace(/^--/, '').split('=')
    return [k, v.length ? v.join('=') : true]
  }),
)

const pkg = args.package || 'dsh-follow-up-prompts'
// --out may name a directory (badges/, site/) or, in page mode, the page file
// itself (site/index.html); accept both so the flag reads naturally.
const outArg = args.out || 'badges'
const pageFile = outArg.endsWith('.html') ? path.resolve(outArg) : null
const outDir = pageFile ? path.dirname(pageFile) : outArg
const storePath = args.store || path.join(outDir, 'npm-downloads.json')
const mode = args.mode || 'cumulative'
const windowDays = args.days ? Number(args.days) : null

const iso = (d) => d.toISOString().slice(0, 10)
const utc = (s) => new Date(s + 'T00:00:00Z')
const addDays = (s, n) => iso(new Date(utc(s).getTime() + n * DAY))

async function publishDate() {
  try {
    const res = await fetch(`https://registry.npmjs.org/${pkg.replace('/', '%2f')}`)
    if (!res.ok) return null
    const body = await res.json()
    return body?.time?.created?.slice(0, 10) ?? null
  } catch {
    return null
  }
}

async function fetchRange(from, to) {
  const rows = []
  let cursor = from
  while (cursor <= to) {
    const chunkEnd = iso(new Date(Math.min(utc(cursor).getTime() + 364 * DAY, utc(to).getTime())))
    const url = `https://api.npmjs.org/downloads/range/${cursor}:${chunkEnd}/${pkg}`
    const res = await fetch(url)
    if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`)
    const body = await res.json()
    for (const row of body.downloads ?? []) rows.push([row.day, row.downloads])
    cursor = addDays(chunkEnd, 1)
  }
  return rows
}

async function loadStore() {
  if (!existsSync(storePath)) return { package: pkg, days: {} }
  const body = JSON.parse(await readFile(storePath, 'utf8'))
  return { package: pkg, days: body.days ?? {} }
}

/* ---------- chart geometry helpers ---------- */

function niceScale(max, targetTicks = 5) {
  if (max <= 0) return { step: 1, top: 1 }
  const raw = max / targetTicks
  const mag = 10 ** Math.floor(Math.log10(raw))
  const norm = raw / mag
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag
  return { step, top: Math.ceil(max / step) * step }
}

function movingAverage(values, window = 7) {
  return values.map((_, i) => {
    const from = Math.max(0, i - window + 1)
    const slice = values.slice(from, i + 1)
    return slice.reduce((a, b) => a + b, 0) / slice.length
  })
}

const THEMES = {
  light: {
    canvas: '#ffffff',
    grid: '#eaecef',
    axis: '#d0d7de',
    text: '#57606a',
    faint: '#8b949e',
    fill: '#7cb3f4',
    fillOpacity: 0.25,
    line: '#a8cbf7',
    accent: '#1f6feb',
    accentSoft: '#1f6feb',
  },
  dark: {
    canvas: '#0d1117',
    grid: '#21262d',
    axis: '#30363d',
    text: '#8b949e',
    faint: '#6e7681',
    fill: '#388bfd',
    fillOpacity: 0.22,
    line: '#2f5f9e',
    accent: '#79c0ff',
    accentSoft: '#79c0ff',
  },
  /* inline on the page, so the colors can ride the page's own theme variables */
  vars: {
    canvas: 'var(--chart-canvas)',
    grid: 'var(--chart-grid)',
    axis: 'var(--chart-axis)',
    text: 'var(--chart-text)',
    faint: 'var(--chart-faint)',
    fill: 'var(--chart-fill)',
    fillOpacity: 0.24,
    line: 'var(--chart-line)',
    accent: 'var(--chart-accent)',
    accentSoft: 'var(--chart-accent)',
  },
}

const FONT =
  "ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif"

function renderChart(series, theme, kind, opts = {}) {
  const c = THEMES[theme]
  const W = 820
  const H = 260
  const pad = { l: 52, r: 22, t: 24, b: 30 }
  const iw = W - pad.l - pad.r
  const ih = H - pad.t - pad.b

  const raw = series.map((d) => d.v)
  const values = kind === 'cumulative' ? raw.map((_, i) => raw.slice(0, i + 1).reduce((a, b) => a + b, 0)) : raw
  const { step, top } = niceScale(Math.max(...values, 1))
  const n = series.length
  const bw = kind === 'daily' ? Math.max(2, Math.min(13, (iw / Math.max(n - 1, 1)) * 0.6)) : 0
  const x0 = pad.l + bw / 2
  const x1 = W - pad.r - bw / 2
  const X = (i) => (n === 1 ? (x0 + x1) / 2 : x0 + (i * (x1 - x0)) / (n - 1))
  const Y = (v) => pad.t + ih - (v / top) * ih
  const base = pad.t + ih
  const r1 = (v) => Math.round(v * 10) / 10

  /* grid + y labels */
  const stepCount = Math.round(top / step)
  let grid = ''
  for (let i = 0; i <= stepCount; i++) {
    const val = step * i
    const y = r1(Y(val))
    grid += `<line x1="${pad.l}" y1="${y}" x2="${W - pad.r}" y2="${y}" stroke="${c.grid}" stroke-width="1"${i === 0 ? '' : ' stroke-dasharray="3 4"'}/>`
    grid += `<text x="${pad.l - 10}" y="${y + 3.5}" fill="${c.faint}" font-size="10.5" text-anchor="end" font-family="${FONT}">${Math.round(val).toLocaleString('en-US')}</text>`
  }

  /* x labels: up to 6, always including both ends */
  const labelCount = Math.min(6, n)
  const seen = new Set()
  const idxs = []
  for (let i = 0; i < labelCount; i++) {
    const idx = labelCount === 1 ? 0 : Math.round((i * (n - 1)) / (labelCount - 1))
    if (!seen.has(idx)) {
      seen.add(idx)
      idxs.push(idx)
    }
  }
  let xLabels = ''
  for (const i of idxs) {
    const [, m, d] = series[i].day.split('-')
    const anchor = i === 0 && n > 1 ? 'start' : i === n - 1 && n > 1 ? 'end' : 'middle'
    xLabels += `<text x="${r1(X(i))}" y="${base + 18}" fill="${c.faint}" font-size="10.5" text-anchor="${anchor}" font-family="${FONT}">${m}/${d}</text>`
  }
  const lastX = r1(X(n - 1))

  /* the series itself */
  const pts = values.map((v, i) => `${r1(X(i))},${r1(Y(v))}`)
  const area = `M${r1(X(0))},${r1(base)} L${pts.join(' L')} L${r1(X(n - 1))},${r1(base)} Z`
  const line = `M${pts.join(' L')}`

  const ma = kind === 'daily' ? movingAverage(values, 7) : []

  let body = ''
  if (kind === 'cumulative') {
    body += `<path d="${area}" fill="${c.fill}" fill-opacity="${c.fillOpacity}"/>`
    body += `<path d="${line}" fill="none" stroke="${c.accent}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`
  } else {
    const bw = Math.max(2, Math.min(13, (iw / Math.max(n - 1, 1)) * 0.6))
    values.forEach((v, i) => {
      if (v <= 0) return
      const y = r1(Y(v))
      body += `<rect class="bar" data-i="${i}" x="${r1(X(i) - bw / 2)}" y="${y}" width="${r1(bw)}" height="${r1(base - y)}" rx="1.5" fill="${c.fill}" fill-opacity="0.85"/>`
    })
    const maPts = ma.map((v, i) => `${r1(X(i))},${r1(Y(v))}`)
    body += `<path d="M${maPts.join(' L')}" fill="none" stroke="${c.accent}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`
  }

  const endValue = values[n - 1]
  const showEnd = kind === 'cumulative'
  if (showEnd) body += `<circle cx="${lastX}" cy="${r1(Y(endValue))}" r="3" fill="${c.accent}"/>`

  const legend =
    kind === 'cumulative'
      ? `<text x="${pad.l}" y="13" fill="${c.text}" font-size="11" font-family="${FONT}">cumulative downloads</text>`
      : `<g font-family="${FONT}" font-size="11" fill="${c.text}">
           <rect x="${pad.l}" y="4" width="9" height="9" rx="1.5" fill="${c.fill}" fill-opacity="0.85"/>
           <text x="${pad.l + 15}" y="13">daily</text>
           <line x1="${pad.l + 62}" y1="8.5" x2="${pad.l + 76}" y2="8.5" stroke="${c.accent}" stroke-width="2" stroke-linecap="round"/>
           <text x="${pad.l + 82}" y="13">7-day average</text>
         </g>`

  const endLabel = showEnd
    ? `<text x="${lastX - 4}" y="${r1(Y(endValue)) - 9}" fill="${c.faint}" font-size="10.5" text-anchor="end" font-family="${FONT}">${Math.round(endValue).toLocaleString('en-US')}</text>`
    : ''

  /* one transparent slot per day, so the whole plot area answers the pointer */
  let overlays = ''
  if (opts.interactive) {
    const slot = iw / Math.max(n - 1, 1)
    overlays += `<line class="cross" x1="0" y1="${pad.t}" x2="0" y2="${r1(base)}" stroke="${c.accent}" stroke-width="1" stroke-dasharray="3 3" opacity="0"/>`
    if (kind === 'cumulative') overlays += `<circle class="pin" cx="0" cy="0" r="3.5" fill="${c.accent}" opacity="0"/>`
    for (let i = 0; i < n; i++) {
      const cx = X(i)
      const left = i === 0 ? pad.l : cx - slot / 2
      const right = i === n - 1 ? W - pad.r : cx + slot / 2
      overlays += `<rect class="hit" pointer-events="all" x="${r1(left)}" y="${pad.t}" width="${r1(right - left)}" height="${ih}" fill="transparent" data-i="${i}" data-day="${series[i].day}" data-v="${Math.round(raw[i])}" data-acc="${Math.round(values[i])}" data-ma="${Math.round(ma[i] ?? 0)}" data-y="${r1(Y(values[i]))}"/>`
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" class="chart" data-chart="${kind}" role="img" aria-label="${pkg} npm downloads"${opts.interactive ? ' tabindex="0"' : ''}>
  <rect x="0" y="0" width="${W}" height="${H}" fill="${kind === 'daily' ? c.canvas : 'none'}"/>
  ${legend}
  ${grid}
  <line x1="${pad.l}" y1="${r1(base)}" x2="${W - pad.r}" y2="${r1(base)}" stroke="${c.axis}" stroke-width="1"/>
  ${xLabels}
  ${body}
  ${endLabel}
  ${overlays}
</svg>
`
}

function renderPage(series, total) {
  const last = series[series.length - 1]
  const week = series.slice(-7).reduce((a, b) => a + b.v, 0)
  const best = series.reduce((a, b) => (b.v > a.v ? b : a), series[0])
  const num = (n) => Math.round(n).toLocaleString('en-US')
  const ma = movingAverage(series.map((d) => d.v), 7)
  let running = 0
  const rows = series
    .map((d, i) => {
      running += d.v
      return `<tr><td>${d.day}</td><td>${num(d.v)}</td><td>${num(ma[i])}</td><td>${num(running)}</td></tr>`
    })
    .reverse()
    .join('\n')
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>dsh-follow-up-prompts · npm downloads</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #ffffff; --fg: #1f2328; --muted: #59636e;
    --line: #d1d9e0; --card: #f6f8fa;
    --chart-canvas: #ffffff; --chart-grid: #eaecef; --chart-axis: #d0d7de;
    --chart-text: #57606a; --chart-faint: #8b949e; --chart-fill: #7cb3f4;
    --chart-line: #a8cbf7; --chart-accent: #1f6feb;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0d1117; --fg: #e6edf3; --muted: #9198a1; --line: #30363d; --card: #151b23;
      --chart-canvas: #0d1117; --chart-grid: #21262d; --chart-axis: #30363d;
      --chart-text: #8b949e; --chart-faint: #6e7681; --chart-fill: #388bfd;
      --chart-line: #2f5f9e; --chart-accent: #79c0ff;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; background: var(--bg); color: var(--fg);
    font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  main { max-width: 868px; margin: 0 auto; padding: 56px 24px 72px; }
  h1 { margin: 0 0 6px; font-size: 21px; letter-spacing: -0.01em; }
  .sub { margin: 0 0 34px; color: var(--muted); font-size: 13px; }
  figure { margin: 0 0 34px; }
  .frame { border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
  .frame svg { display: block; width: 100%; height: auto; }
  .hint { margin: 26px 0 13px; color: var(--muted); font-size: 12px; line-height: 1.6; }
  .readout { margin: 0 0 9px; min-height: 17px; color: var(--muted); font-size: 12.5px; font-variant-numeric: tabular-nums; }
  .readout b { color: var(--fg); font-weight: 600; }
  .readout .tag { margin-left: 7px; padding: 0 7px; border: 1px solid var(--chart-accent); border-radius: 999px; color: var(--chart-accent); font-size: 11px; vertical-align: 1px; }
  .frame svg:focus-visible { outline: 2px solid var(--chart-accent); outline-offset: 3px; border-radius: 4px; }
  figcaption { margin-top: 10px; color: var(--muted); font-size: 12.5px; }
  details.alldays { border-top: 1px solid var(--line); padding-top: 14px; margin: 0 0 30px; }
  details.alldays summary { cursor: pointer; color: var(--muted); font-size: 12.5px; }
  details.alldays summary:hover { color: var(--fg); }
  details.alldays table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 12.5px; font-variant-numeric: tabular-nums; }
  details.alldays th, details.alldays td { padding: 5px 8px; text-align: right; border-bottom: 1px solid var(--line); }
  details.alldays th { color: var(--muted); font-weight: 500; }
  details.alldays th:first-child, details.alldays td:first-child { text-align: left; }
  details.alldays tbody tr:last-child td { border-bottom: none; }
  ul.stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin: 0 0 34px; padding: 0; list-style: none; }
  ul.stats li { padding: 14px 16px; background: var(--card); border: 1px solid var(--line); border-radius: 8px; }
  ul.stats b { display: block; font-size: 22px; font-variant-numeric: tabular-nums; }
  ul.stats span { color: var(--muted); font-size: 12px; }
  footer { margin-top: 12px; color: var(--muted); font-size: 12.5px; }
  footer a { color: inherit; }
  @media (max-width: 560px) {
    ul.stats { grid-template-columns: 1fr; }
    .frame { overflow-x: auto; -webkit-overflow-scrolling: touch; }
    .frame svg { min-width: 560px; }
  }
</style>
<main>
  <h1>dsh-follow-up-prompts</h1>
  <p class="sub">npm downloads · 数据截至 ${last.day}</p>

  <ul class="stats">
    <li><b>${num(total)}</b><span>total downloads · 累计</span></li>
    <li><b>${num(week)}</b><span>last 7 days · 近 7 天</span></li>
    <li><b>${num(best.v)}</b><span>best day · ${best.day}</span></li>
  </ul>

  <p class="hint">悬停或点按预览当天，点击钉住，方向键 ← → 逐日 · hover or tap a day, click to pin it, arrow keys step through days.</p>

  <figure>
    <p class="readout" id="r-daily"></p>
    <div class="frame">${renderChart(series, 'vars', 'daily', { interactive: true })}</div>
    <figcaption>每天的实际下载量，折线是 7 日移动平均 · Downloads per day, the line is a 7-day average.</figcaption>
  </figure>

  <figure>
    <p class="readout" id="r-cumulative"></p>
    <div class="frame">${renderChart(series, 'vars', 'cumulative', { interactive: true })}</div>
    <figcaption>同一份数据，自首次发布累加 · The same series, cumulated since the first release.</figcaption>
  </figure>

  <details class="alldays">
    <summary>全部数据 · all days</summary>
    <table>
      <thead><tr><th>date</th><th>daily</th><th>7-day avg</th><th>running total</th></tr></thead>
      <tbody>
${rows}
      </tbody>
    </table>
  </details>

  <footer>
    <a href="https://github.com/susirsusir/dsh-follow-up-prompts">Repository</a> ·
    <a href="https://github.com/susirsusir/dsh-follow-up-prompts/blob/main/CHANGELOG.md">Changelog</a> ·
    redrawn every morning by GitHub Actions
  </footer>
</main>
<script>
(() => {
  const fmt = (n) => Number(n).toLocaleString('en-US')
  for (const svg of document.querySelectorAll('svg.chart')) {
    const kind = svg.dataset.chart
    const out = document.getElementById('r-' + kind)
    const hits = [...svg.querySelectorAll('.hit')]
    const bars = [...svg.querySelectorAll('.bar')]
    const cross = svg.querySelector('.cross')
    const pin = svg.querySelector('.pin')
    if (!out || !hits.length || !cross) continue
    /* index of the day the visitor pinned, or -1. Hover previews a day without
       touching the pin; leaving the chart falls back to the pin, or the newest
       day when nothing is pinned. */
    let pinned = -1
    const paint = (h) => {
      const d = h.dataset
      const held = pinned >= 0 && Number(d.i) === pinned
      out.innerHTML = (kind === 'daily'
        ? '<b>' + d.day + '</b> · 当天 ' + fmt(d.v) + ' · 7 日均 ' + fmt(d.ma)
        : '<b>' + d.day + '</b> · 累计 ' + fmt(d.acc) + ' · 当天 +' + fmt(d.v))
        + (held ? ' <span class="tag">已钉住 · pinned</span>' : '')
      const cx = Number(h.getAttribute('x')) + Number(h.getAttribute('width')) / 2
      cross.setAttribute('x1', cx)
      cross.setAttribute('x2', cx)
      cross.setAttribute('opacity', '1')
      cross.setAttribute('stroke-dasharray', held ? 'none' : '3 3')
      if (pin) {
        pin.setAttribute('cx', cx)
        pin.setAttribute('cy', d.y)
        pin.setAttribute('opacity', '1')
      }
      for (const b of bars) b.setAttribute('fill-opacity', b.dataset.i === d.i ? '0.95' : '0.28')
    }
    const settle = () => {
      const i = pinned >= 0 ? pinned : hits.length - 1
      paint(hits[i])
      if (pinned < 0) {
        cross.setAttribute('opacity', '0')
        if (pin) pin.setAttribute('opacity', '0')
        for (const b of bars) b.setAttribute('fill-opacity', '0.85')
      }
    }
    hits.forEach((h, i) => {
      h.addEventListener('pointerenter', () => paint(h))
      h.addEventListener('pointerdown', (e) => {
        e.preventDefault()
        pinned = pinned === i ? -1 : i
        settle()
      })
    })
    svg.addEventListener('pointerleave', settle)
    svg.addEventListener('keydown', (e) => {
      const n = hits.length
      const cur = pinned >= 0 ? pinned : n - 1
      let next = null
      if (e.key === 'ArrowRight') next = Math.min(n - 1, cur + 1)
      else if (e.key === 'ArrowLeft') next = Math.max(0, cur - 1)
      else if (e.key === 'Home') next = 0
      else if (e.key === 'End') next = n - 1
      else if (e.key === 'Escape') { pinned = -1; settle(); return }
      if (next === null) return
      e.preventDefault()
      pinned = next
      settle()
    })
    settle()
  }
})()
</script>
</html>
`
}

/* ---------- main ---------- */

const published = (await publishDate()) ?? (await (async () => {
  const probe = await fetchRange(addDays(iso(new Date()), -730), iso(new Date()))
  return probe[0]?.[0] ?? addDays(iso(new Date()), -90)
})())

const today = iso(new Date())
const from = windowDays ? addDays(today, -(windowDays - 1)) : published
const start = from > published ? from : published

const fetched = await fetchRange(start, today)
const store = await loadStore()
for (const [day, n] of fetched) {
  if (day >= start) store.days[day] = n
}

/* the API lags by up to a day and today is still filling up; never draw a fake zero at the tail */
const reported = Object.keys(store.days).filter((d) => d >= start && d < today).sort()
const last = reported[reported.length - 1]
if (!last) {
  console.error(`${pkg}: no reported days yet`)
  process.exit(1)
}
const series = []
for (let d = start; d <= last; d = addDays(d, 1)) series.push({ day: d, v: store.days[d] ?? 0 })

/* npm is slow to publish the most recent *complete* day as well, so it reads 0
   until the batch lands. A trailing zero that follows real traffic is missing
   data, not a cliff — leave it out instead of drawing a plunge. */
while (series.length > 1 && series[series.length - 1].v === 0 && series[series.length - 2].v > 0) series.pop()

const total = series.reduce((a, b) => a + b.v, 0)

await mkdir(path.dirname(storePath), { recursive: true })
await mkdir(outDir, { recursive: true })
await writeFile(storePath, JSON.stringify({ package: pkg, updated: today, days: store.days }, null, 0) + '\n')

const kinds = mode === 'both' || mode === 'page' ? ['daily', 'cumulative'] : [mode]
const written = []
if (mode !== 'page') {
  for (const kind of kinds) {
    for (const theme of ['light', 'dark']) {
      const file = path.join(outDir, `npm-${kind}-${theme}.svg`)
      await writeFile(file, renderChart(series, theme, kind))
      written.push(file)
    }
  }
}

if (kinds.includes('daily') && kinds.includes('cumulative')) {
  const file = pageFile || path.join(outDir, 'index.html')
  await writeFile(file, renderPage(series, total))
  written.push(file)
}

console.log(`${pkg}: ${series.length} days ${series[0].day} → ${series[series.length - 1].day}, ${total.toLocaleString('en-US')} downloads`)
console.log(written.join('\n'))