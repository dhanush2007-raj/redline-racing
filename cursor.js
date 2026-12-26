// Unified Redline Motorsport Custom Cursor Engine
// - Hardware-layer compact 19px SVG dart cursor (cursor: url(...) — strictly on top of
//   EVERY browser layer including open <select> pickers, <dialog> modals, #loading & canvases)
// - Zero corner brackets or surrounding clutter
// - Bottom skewed [ ‹ › ] pill during 3D camera orbit & slider drag
// - Never duplicates on-screen progress or loading readouts on the cursor
// - Win celebration gold dart, star, badge & confetti burst launched directly from cursor

const WIN_COLORS = ['#c0ff23', '#ffd84d', '#ffffff', '#d8ff6e', '#ffcf33']
const SPARK_COLORS = ['#c0ff23', '#e4ff92', '#ffffff']

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v))
}

function detectAction(target) {
  if (!target || !(target instanceof Element)) return 'default'
  if (target.closest('.slider-box, input[type="range"]')) return 'slider'
  if (target.closest('select, option')) return 'select'
  if (target.closest('#drive, .action, #explore, .back-btn')) return 'drive'
  if (target.closest('button, a, .card, .event, input[type="checkbox"], label, #map.interactive, [role="button"]'))
    return 'button'
  return 'default'
}

function isScreenLoadingVisible() {
  const el = document.getElementById('loading')
  return !!(el && !el.hidden)
}

export function initCustomCursor() {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return {
      setLoading() {},
      celebrate() {},
      setDriving() {},
      promoteTopLayer() {},
      getState: () => ({ active: false, state: 'default' }),
    }
  }
  if (window.__redlineCursorInstance) return window.__redlineCursorInstance

  const finePointer = window.matchMedia?.('(hover: hover) and (pointer: fine)')
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')

  // Top-layer FX overlay ONLY for bottom [ ‹ › ] drag pill, subtle click sparks, and win celebration
  // The dart pointer itself is rendered natively by the browser's hardware cursor layer (CSS cursor: url(...))
  // so it is ALWAYS strictly on top of open <select> dropdowns, <dialog> modals, and every page element.
  const root = document.createElement('div')
  root.id = 'redlineCursor'
  root.className = 'rl-cursor'
  root.setAttribute('aria-hidden', 'true')
  root.dataset.state = 'default'
  root.dataset.action = 'default'
  const supportsPopover = typeof root.showPopover === 'function'
  if (supportsPopover) root.setAttribute('popover', 'manual')

  root.innerHTML =
    '<div class="rl-cursor-fx"></div>' +
    '<div class="rl-cursor-anchor">' +
    '<span class="rl-move-pill">‹ ›</span>' +
    '<span class="rl-win-star">★</span>' +
    '</div>' +
    '<div class="rl-cursor-badge"></div>'

  document.body.append(root)

  const fxLayer = root.querySelector('.rl-cursor-fx')
  const anchorEl = root.querySelector('.rl-cursor-anchor')
  const badgeEl = root.querySelector('.rl-cursor-badge')

  let active = false
  let visible = false
  let draggingCanvas = false
  let action = 'default'
  let winUntil = 0
  let winLabel = ''
  let pressed = false
  let rafId = 0
  let lastFrame = 0
  let lastTrailTime = 0

  let x = Math.round(window.innerWidth * 0.5)
  let y = Math.round(window.innerHeight * 0.5)

  const particles = []
  const MAX_PARTICLES = 56

  function isReduced() {
    return !!reducedMotion?.matches
  }

  function promoteTopLayer() {
    if (!supportsPopover || !root.isConnected) return
    if (document.querySelector('select:open')) return
    try {
      if (root.matches(':popover-open')) root.hidePopover()
      root.showPopover()
    } catch {}
  }

  function syncStateClasses() {
    const now = performance.now()
    const screenLoading = isScreenLoadingVisible()
    const inWin = now < winUntil && !screenLoading
    const mode = inWin ? 'win' : draggingCanvas ? 'drag' : action
    root.dataset.state = mode
    root.dataset.action = action
    root.classList.toggle('is-visible', visible && active)
    root.classList.toggle('is-pressed', pressed)
    root.classList.toggle('is-win', inWin)
    root.classList.toggle('is-dragging', draggingCanvas && !screenLoading)
    document.documentElement.classList.toggle('cursor-win', inWin)

    if (inWin && winLabel) {
      badgeEl.textContent = winLabel
      badgeEl.classList.add('show')
    } else {
      badgeEl.textContent = ''
      badgeEl.classList.remove('show')
    }
  }

  function enableDesktopFx() {
    if (active) return
    if (finePointer && !finePointer.matches) return
    active = true
    promoteTopLayer()
    syncStateClasses()
  }

  function disableDesktopFx() {
    if (!active && !visible) return
    active = false
    visible = false
    root.classList.remove('is-visible')
    document.documentElement.classList.remove('cursor-win')
  }

  function spawnParticle(opts) {
    if (isReduced()) return
    while (particles.length >= MAX_PARTICLES) {
      const old = particles.shift()
      old.el.remove()
    }
    const el = document.createElement('span')
    el.className = 'rl-particle ' + (opts.kind || 'shard')
    if (opts.color) el.style.setProperty('--p-col', opts.color)
    if (opts.size) el.style.setProperty('--p-size', opts.size + 'px')
    fxLayer.append(el)
    particles.push({
      el,
      x: opts.x,
      y: opts.y,
      vx: opts.vx || 0,
      vy: opts.vy || 0,
      g: opts.g ?? 340,
      drag: opts.drag ?? 0.94,
      rot: opts.rot ?? Math.random() * 360,
      vrot: opts.vrot ?? (Math.random() - 0.5) * 420,
      age: 0,
      life: opts.life ?? 0.7,
      kind: opts.kind || 'shard',
      scale0: opts.scale0 ?? 1,
      scale1: opts.scale1 ?? 0.2,
    })
    ensureLoop()
  }

  function spawnClickBurst(cx, cy, accent = false) {
    if (isReduced()) return
    spawnParticle({
      kind: 'pulse',
      x: cx,
      y: cy,
      vx: 0,
      vy: 0,
      g: 0,
      drag: 1,
      rot: 0,
      vrot: 0,
      life: 0.28,
      color: accent ? '#ffd84d' : '#c0ff23',
      size: accent ? 30 : 22,
      scale0: 0.35,
      scale1: 1.35,
    })
    const count = accent ? 6 : 4
    for (let i = 0; i < count; i++) {
      const a = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.45
      const spd = (accent ? 105 : 75) + Math.random() * 68
      spawnParticle({
        kind: 'spark',
        x: cx,
        y: cy,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd - 18,
        g: 220,
        drag: 0.91,
        life: 0.26 + Math.random() * 0.14,
        color: SPARK_COLORS[i % SPARK_COLORS.length],
        size: 4 + Math.random() * 2,
        scale0: 1,
        scale1: 0.1,
      })
    }
  }

  function celebrate(options = {}) {
    const tier = options.tier || 'victory'
    const label = options.label || (tier === 'podium' ? 'PODIUM ★' : tier === 'evaded' ? 'ESCAPED' : 'VICTORY ★')
    const durationMs = options.durationMs ?? (tier === 'evaded' ? 2400 : 4600)
    winLabel = label
    winUntil = Math.max(winUntil, performance.now() + durationMs)

    if (active || !finePointer || finePointer.matches) {
      enableDesktopFx()
      promoteTopLayer()
      if (!visible) {
        x = Math.round(window.innerWidth * 0.5)
        y = Math.round(window.innerHeight * 0.42)
        visible = true
      }
    }
    syncStateClasses()
    renderAnchor()

    const bx = visible ? x : Math.round(window.innerWidth * 0.5)
    const by = visible ? y : Math.round(window.innerHeight * 0.38)

    if (!isReduced()) {
      spawnParticle({
        kind: 'win-ring',
        x: bx,
        y: by,
        vx: 0,
        vy: 0,
        g: 0,
        drag: 1,
        rot: 0,
        vrot: 0,
        life: 0.65,
        color: '#c0ff23',
        size: 72,
        scale0: 0.25,
        scale1: 1.75,
      })
      spawnParticle({
        kind: 'win-ring',
        x: bx,
        y: by,
        vx: 0,
        vy: 0,
        g: 0,
        drag: 1,
        rot: 0,
        vrot: 0,
        life: 0.82,
        color: '#ffd84d',
        size: 94,
        scale0: 0.2,
        scale1: 1.95,
      })

      const count = tier === 'evaded' ? 16 : tier === 'podium' ? 24 : 30
      for (let i = 0; i < count; i++) {
        const a = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.35
        const spd = 105 + Math.random() * 220
        const isStar = i % 5 === 0
        spawnParticle({
          kind: isStar ? 'star-shard' : 'confetti',
          x: bx,
          y: by,
          vx: Math.cos(a) * spd,
          vy: Math.sin(a) * spd - 88 - Math.random() * 55,
          g: 360 + Math.random() * 140,
          drag: 0.96,
          life: 0.95 + Math.random() * 0.6,
          color: WIN_COLORS[i % WIN_COLORS.length],
          size: isStar ? 9 : 6.5 + Math.random() * 4.5,
          scale0: 1.05,
          scale1: 0.32,
        })
      }
    }
    ensureLoop()
  }

  function setLoading(isLoading) {
    if (isLoading && active) promoteTopLayer()
    syncStateClasses()
  }

  function setDriving() {}

  function renderAnchor() {
    anchorEl.style.transform = 'translate3d(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px,0)'
    badgeEl.style.transform =
      'translate3d(' + (x + 17).toFixed(1) + 'px,' + (y + 13).toFixed(1) + 'px,0) skewX(-10deg)'
  }

  function tick(now) {
    rafId = 0
    const dt = lastFrame ? clamp((now - lastFrame) / 1000, 0.001, 0.05) : 1 / 60
    lastFrame = now

    if (winUntil && now >= winUntil) {
      winUntil = 0
      winLabel = ''
      syncStateClasses()
    }

    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i]
      p.age += dt
      if (p.age >= p.life) {
        p.el.remove()
        particles.splice(i, 1)
        continue
      }
      const t = p.age / p.life
      const damp = Math.pow(p.drag, dt * 60)
      p.vx *= damp
      p.vy = p.vy * damp + p.g * dt
      p.x += p.vx * dt
      p.y += p.vy * dt
      p.rot += p.vrot * dt
      const sc = p.scale0 + (p.scale1 - p.scale0) * t
      const op = t < 0.12 ? t / 0.12 : Math.max(0, 1 - Math.pow((t - 0.12) / 0.88, 1.5))
      if (p.kind === 'pulse' || p.kind === 'win-ring') {
        p.el.style.transform =
          'translate3d(' +
          p.x.toFixed(1) +
          'px,' +
          p.y.toFixed(1) +
          'px,0) translate(-50%,-50%) skewX(-10deg) scale(' +
          sc.toFixed(3) +
          ')'
      } else {
        p.el.style.transform =
          'translate3d(' +
          p.x.toFixed(1) +
          'px,' +
          p.y.toFixed(1) +
          'px,0) rotate(' +
          p.rot.toFixed(1) +
          'deg) scale(' +
          sc.toFixed(3) +
          ')'
      }
      p.el.style.opacity = op.toFixed(3)
    }

    if (particles.length > 0 || now < winUntil) {
      ensureLoop()
    } else {
      lastFrame = 0
    }
  }

  function ensureLoop() {
    if (!rafId) rafId = requestAnimationFrame(tick)
  }

  window.addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerType === 'touch') {
        disableDesktopFx()
        return
      }
      enableDesktopFx()
      x = e.clientX
      y = e.clientY
      const firstShow = !visible
      visible = true
      const now = performance.now()

      const nextAction = detectAction(e.target)
      if (nextAction !== action || firstShow) {
        action = nextAction
        syncStateClasses()
      }

      if (!isReduced() && now < winUntil && now - lastTrailTime > 55) {
        lastTrailTime = now
        spawnParticle({
          kind: 'spark',
          x: x + 3,
          y: y + 3,
          vx: (Math.random() - 0.5) * 40,
          vy: -22 - Math.random() * 30,
          g: 160,
          drag: 0.94,
          life: 0.42,
          color: WIN_COLORS[Math.floor(Math.random() * WIN_COLORS.length)],
          size: 4.5 + Math.random() * 2,
          scale0: 0.9,
          scale1: 0.1,
        })
      }

      renderAnchor()
    },
    { passive: true },
  )

  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType === 'touch') {
        disableDesktopFx()
        return
      }
      enableDesktopFx()
      x = e.clientX
      y = e.clientY
      visible = true
      pressed = true
      if (e.target instanceof Element && e.target.id === 'view') draggingCanvas = true
      action = detectAction(e.target)
      if (!document.querySelector('select:open')) promoteTopLayer()
      syncStateClasses()
      renderAnchor()
      spawnClickBurst(x, y, performance.now() < winUntil || action === 'drive')
    },
    { passive: true },
  )

  window.addEventListener(
    'pointerup',
    () => {
      if (!pressed && !draggingCanvas) return
      pressed = false
      draggingCanvas = false
      syncStateClasses()
    },
    { passive: true },
  )

  document.addEventListener('change', () => {
    if (active) {
      promoteTopLayer()
      syncStateClasses()
    }
  })

  window.addEventListener('pointercancel', () => {
    pressed = false
    draggingCanvas = false
    syncStateClasses()
  })

  document.addEventListener('pointerleave', () => {
    visible = false
    pressed = false
    draggingCanvas = false
    syncStateClasses()
  })

  window.addEventListener('blur', () => {
    visible = false
    pressed = false
    draggingCanvas = false
    syncStateClasses()
  })

  if (supportsPopover && typeof MutationObserver !== 'undefined') {
    const mo = new MutationObserver(() => {
      if (active) {
        promoteTopLayer()
        syncStateClasses()
      }
    })
    document.querySelectorAll('dialog').forEach((dlg) => {
      mo.observe(dlg, { attributes: true, attributeFilter: ['open'] })
    })
    const loadingEl = document.getElementById('loading')
    if (loadingEl) {
      mo.observe(loadingEl, { attributes: true, attributeFilter: ['hidden'] })
    }
  }

  const api = {
    setLoading,
    celebrate,
    setDriving,
    promoteTopLayer,
    triggerClickFx(cx, cy, accent = false) {
      spawnClickBurst(cx ?? x, cy ?? y, accent)
    },
    getState() {
      return {
        active,
        visible,
        state: root.dataset.state,
        action: root.dataset.action,
        celebrating: performance.now() < winUntil,
        particles: particles.length,
      }
    },
  }
  window.__redlineCursorInstance = api
  return api
}
