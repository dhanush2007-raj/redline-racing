// Unified Redline Motorsport Custom Cursor Engine
// - Compact 20px rounded stealth dart silhouette matching custom brand reference
// - Bottom live movement pill during camera orbit / slider drag (zero forward/backward arrows)
// - Never duplicates screen progress or loading readouts on the cursor
// - Win celebration aura, star, badge & confetti burst launched directly from cursor
// - Top-layer safe (popover="manual") above <dialog>, #loading, #hud, and canvases
// - Compositor-only transforms (translate3d/scale/rotate/opacity) & reduced-motion aware

const DART_SVG =
  '<svg viewBox="0 0 28 28" aria-hidden="true">' +
  '<path class="rl-dart-body" d="M 4.4 2.4 L 22.2 12.1 Q 24.4 13.3 22.0 14.2 L 13.4 15.8 Q 11.4 16.2 10.2 17.9 L 6.9 22.8 Q 5.4 24.8 4.9 22.3 L 2.5 4.4 Q 2.2 1.8 4.4 2.4 Z"/>' +
  '</svg>'

const WIN_COLORS = ['#c0ff23', '#ffd84d', '#ffffff', '#d8ff6e', '#ffcf33']
const SPARK_COLORS = ['#c0ff23', '#e4ff92', '#ffffff']

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v))
}

function detectAction(target) {
  if (!target || !(target instanceof Element)) return 'default'
  const rangeEl = target.closest('.slider-box, input[type="range"]')
  if (rangeEl) return 'slider'
  const selectEl = target.closest('select, option')
  if (selectEl) return 'select'
  const primaryEl = target.closest('#drive, .action, #explore, .back-btn')
  if (primaryEl) return 'drive'
  const interactiveEl = target.closest(
    'button, a, .card, .event, input[type="checkbox"], label, #map.interactive, [role="button"]',
  )
  if (interactiveEl) return 'button'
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

  // Top-layer cursor overlay container (renders above modals, loading screen, HUD & canvases)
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
    '<div class="rl-cursor-ring">' +
    '<span class="rl-bracket rl-b-tl"></span>' +
    '<span class="rl-bracket rl-b-br"></span>' +
    '<span class="rl-move-pill"><span class="rl-move-track"><span class="rl-move-dot"></span></span></span>' +
    '<span class="rl-win-star">★</span>' +
    '</div>' +
    '<div class="rl-cursor-badge"></div>' +
    '<div class="rl-cursor-arrow">' +
    DART_SVG +
    '</div>'

  document.body.append(root)

  const fxLayer = root.querySelector('.rl-cursor-fx')
  const ringEl = root.querySelector('.rl-cursor-ring')
  const moveDotEl = root.querySelector('.rl-move-dot')
  const badgeEl = root.querySelector('.rl-cursor-badge')
  const arrowEl = root.querySelector('.rl-cursor-arrow')

  let active = false
  let visible = false
  let driving = false
  let draggingCanvas = false
  let action = 'default'
  let winUntil = 0
  let winLabel = ''
  let pressed = false
  let rafId = 0
  let lastFrame = 0
  let lastMoveTime = performance.now()
  let lastTrailTime = 0
  let moveX = 0
  let moveTarget = 0

  let x = Math.round(window.innerWidth * 0.5)
  let y = Math.round(window.innerHeight * 0.5)
  let rx = x
  let ry = y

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
    const openPicker = !!document.querySelector('select:open')
    const mode = inWin ? 'win' : draggingCanvas ? 'drag' : action
    root.dataset.state = mode
    root.dataset.action = action
    root.classList.toggle('is-visible', visible && active)
    root.classList.toggle('is-pressed', pressed)
    root.classList.toggle('is-win', inWin)
    root.classList.toggle('is-dragging', draggingCanvas && !screenLoading)
    root.classList.toggle('in-picker', openPicker)

    // Only display the cursor badge during winning moments (never progress/loading)
    if (inWin && winLabel) {
      badgeEl.textContent = winLabel
      badgeEl.classList.add('show')
    } else {
      badgeEl.textContent = ''
      badgeEl.classList.remove('show')
    }
  }

  function enableDesktopCursor() {
    if (active) return
    if (finePointer && !finePointer.matches) return
    active = true
    document.documentElement.classList.add('custom-cursor-on')
    promoteTopLayer()
    syncStateClasses()
  }

  function disableDesktopCursor() {
    if (!active && !visible) return
    active = false
    visible = false
    document.documentElement.classList.remove('custom-cursor-on')
    root.classList.remove('is-visible')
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
      life: 0.3,
      color: accent ? '#ffd84d' : '#c0ff23',
      size: accent ? 34 : 24,
      scale0: 0.35,
      scale1: 1.4,
    })
    const count = accent ? 7 : 4
    for (let i = 0; i < count; i++) {
      const a = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.45
      const spd = (accent ? 115 : 82) + Math.random() * 75
      spawnParticle({
        kind: 'spark',
        x: cx,
        y: cy,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd - 20,
        g: 220,
        drag: 0.91,
        life: 0.28 + Math.random() * 0.14,
        color: SPARK_COLORS[i % SPARK_COLORS.length],
        size: 4 + Math.random() * 2.5,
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
      promoteTopLayer()
      if (!visible && active) {
        x = Math.round(window.innerWidth * 0.5)
        y = Math.round(window.innerHeight * 0.42)
        rx = x
        ry = y
        visible = true
      }
    }
    syncStateClasses()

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
        size: 74,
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
        size: 96,
        scale0: 0.2,
        scale1: 1.95,
      })

      const count = tier === 'evaded' ? 16 : tier === 'podium' ? 24 : 30
      for (let i = 0; i < count; i++) {
        const a = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.35
        const spd = 105 + Math.random() * 225
        const isStar = i % 5 === 0
        spawnParticle({
          kind: isStar ? 'star-shard' : 'confetti',
          x: bx,
          y: by,
          vx: Math.cos(a) * spd,
          vy: Math.sin(a) * spd - 90 - Math.random() * 55,
          g: 360 + Math.random() * 140,
          drag: 0.96,
          life: 0.95 + Math.random() * 0.62,
          color: WIN_COLORS[i % WIN_COLORS.length],
          size: isStar ? 9 : 6.5 + Math.random() * 4.5,
          scale0: 1.05,
          scale1: 0.32,
        })
      }
    }
    ensureLoop()
  }

  // Keep cursor cleanly promoted during screen loads without duplicating loading progress on cursor
  function setLoading(isLoading) {
    if (isLoading && active) promoteTopLayer()
    syncStateClasses()
  }

  function setDriving(isDriving) {
    driving = !!isDriving
    if (!driving) root.classList.remove('is-idle')
    else ensureLoop()
  }

  function renderCursorTransforms() {
    arrowEl.style.transform = 'translate3d(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px,0)'
    ringEl.style.transform = 'translate3d(' + rx.toFixed(1) + 'px,' + ry.toFixed(1) + 'px,0)'
    badgeEl.style.transform =
      'translate3d(' + (rx + 18).toFixed(1) + 'px,' + (ry + 14).toFixed(1) + 'px,0) skewX(-10deg)'
    moveDotEl.style.transform = 'translate3d(' + (moveX * 8).toFixed(2) + 'px,0,0)'
  }

  function tick(now) {
    rafId = 0
    const dt = lastFrame ? clamp((now - lastFrame) / 1000, 0.001, 0.05) : 1 / 60
    lastFrame = now

    const dist = Math.hypot(x - rx, y - ry)
    if (isReduced() || dist > 84) {
      rx = x
      ry = y
    } else {
      const follow = 1 - Math.exp(-dt * 36)
      rx += (x - rx) * follow
      ry += (y - ry) * follow
      const lag = Math.hypot(x - rx, y - ry)
      if (lag > 10) {
        const pull = 10 / lag
        rx = x - (x - rx) * pull
        ry = y - (y - ry) * pull
      }
    }

    // Smooth live motion bead inside the bottom pill, relaxing back to center on stop
    moveX += (moveTarget - moveX) * (1 - Math.exp(-dt * 18))
    moveTarget *= Math.exp(-dt * 12)
    if (Math.abs(moveX) < 0.01 && Math.abs(moveTarget) < 0.01) moveX = moveTarget = 0

    renderCursorTransforms()

    const idleMs = now - lastMoveTime
    const shouldIdle = driving && now >= winUntil && !draggingCanvas && idleMs > 2400
    root.classList.toggle('is-idle', shouldIdle)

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

    const movingRing = Math.hypot(x - rx, y - ry) > 0.3 || Math.abs(moveX) > 0.01
    const needIdleTimer = driving && !shouldIdle && now >= winUntil
    if (movingRing || particles.length > 0 || now < winUntil || needIdleTimer) {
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
        disableDesktopCursor()
        return
      }
      enableDesktopCursor()
      const firstShow = !visible
      const prevX = x,
        prevY = y
      x = e.clientX
      y = e.clientY
      const dx = x - prevX
      if (firstShow || Math.hypot(dx, y - prevY) > 84) {
        rx = x
        ry = y
      }
      if (!firstShow && Math.abs(dx) > 0.5) {
        moveTarget = clamp(dx / 14, -1, 1)
      }
      visible = true
      lastMoveTime = performance.now()
      root.classList.remove('is-idle')

      const nextAction = detectAction(e.target)
      const openPicker = !!document.querySelector('select:open')
      const wasInPicker = root.classList.contains('in-picker')
      if (wasInPicker && !openPicker) promoteTopLayer()
      if (nextAction !== action || firstShow || openPicker !== wasInPicker) {
        action = nextAction
        syncStateClasses()
      }

      if (!isReduced() && lastMoveTime < winUntil && lastMoveTime - lastTrailTime > 55) {
        lastTrailTime = lastMoveTime
        spawnParticle({
          kind: 'spark',
          x: x + 3,
          y: y + 3,
          vx: (Math.random() - 0.5) * 40,
          vy: -22 - Math.random() * 32,
          g: 160,
          drag: 0.94,
          life: 0.44,
          color: WIN_COLORS[Math.floor(Math.random() * WIN_COLORS.length)],
          size: 4.5 + Math.random() * 2,
          scale0: 0.9,
          scale1: 0.1,
        })
      }

      renderCursorTransforms()
      ensureLoop()
    },
    { passive: true },
  )

  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType === 'touch') {
        disableDesktopCursor()
        return
      }
      enableDesktopCursor()
      x = e.clientX
      y = e.clientY
      visible = true
      pressed = true
      lastMoveTime = performance.now()
      if (e.target instanceof Element && e.target.id === 'view') draggingCanvas = true
      action = detectAction(e.target)
      if (!document.querySelector('select:open')) promoteTopLayer()
      syncStateClasses()
      renderCursorTransforms()
      spawnClickBurst(x, y, performance.now() < winUntil || action === 'drive')
    },
    { passive: true },
  )

  window.addEventListener(
    'pointerup',
    () => {
      if (!pressed && !draggingCanvas && !root.classList.contains('in-picker')) return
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

  // Keep cursor promoted to the very top of the browser's page Top Layer
  // whenever any <dialog> opens or #loading visibility toggles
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

  if (!finePointer || finePointer.matches) {
    renderCursorTransforms()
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
