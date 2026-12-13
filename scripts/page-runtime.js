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
