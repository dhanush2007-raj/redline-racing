// Redline Racing Top-Layer Custom Cursor & Custom Dropdown Stack
// - Dual popover="manual" layers (#cursorRipples + #customCursor) promoted strictly above
//   every <dialog>, dialog::backdrop, open dropdown (.rl-select-menu), #loading,
//   fullscreen container, HUD, and 3D canvas in the browser Top Layer stack
// - Compact 18px simple rounded dart arrow (zero outer corner brackets)
// - Hover morph, high contrast on lime buttons, click recoil + expanding ripple,
//   text I-beam, slider resize arrows, grab aura + bottom [ ‹ › ] pill, win bursts

const ARROW_PATH =
  'M4.4 2.8 L20.6 9.8 Q22.2 10.6 20.8 11.7 L14.2 14.4 Q13.4 14.8 13.0 15.6 L10.8 21.2 Q9.9 22.8 8.9 21.1 L2.7 4.4 Q2.1 2.4 4.4 2.8 Z'

const RESIZE_X_PATH =
  'M1.8 7 L7.2 2.2 L7.2 5.1 L14.8 5.1 L14.8 2.2 L20.2 7 L14.8 11.8 L14.8 8.9 L7.2 8.9 L7.2 11.8 Z'

const INTERACTIVE_SEL =
  "button, a, summary, [role='button'], [role='option'], .card, .event, .bind, .chip, .round, .rl-select-trigger, .rl-select-option, .slider-box, input[type='range'], input[type='checkbox'], label, #map.interactive"

const ON_LIME_SEL =
  "#drive, .action, #explore, .back-btn, .tabs .active, .chip[aria-pressed='true'], .rl-select-option.active, .bind.listening, #touch [data-key='gas']"

const TEXT_SEL = "input[type='text'], input[type='password'], input[type='search'], input[type='email'], textarea"

const WIN_COLORS = ['#c0ff23', '#ffd84d', '#ffffff', '#d8ff6e', '#ffcf33']

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v))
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
      syncSelects() {},
      closeSelects() {},
      getState: () => ({ active: false, state: 'default' }),
    }
  }
  if (window.__redlineCursorInstance) return window.__redlineCursorInstance

  const supportsPopover = typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function'
  const isFinePointer = () => !window.matchMedia || window.matchMedia('(any-hover: hover) and (any-pointer: fine)').matches
  const isReduced = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)

  // 1. Create dual top-layer popover containers (#cursorRipples below #customCursor)
  const ripplesEl = document.createElement('div')
  ripplesEl.id = 'cursorRipples'
  ripplesEl.className = 'cursor-ripples'
  ripplesEl.setAttribute('aria-hidden', 'true')
  ripplesEl.dataset.rlTopCursor = '1'
  if (supportsPopover) ripplesEl.setAttribute('popover', 'manual')

  const cursorEl = document.createElement('div')
  cursorEl.id = 'customCursor'
  cursorEl.className = 'custom-cursor'
  cursorEl.setAttribute('aria-hidden', 'true')
  cursorEl.dataset.state = 'default'
  cursorEl.dataset.rlTopCursor = '1'
  if (supportsPopover) cursorEl.setAttribute('popover', 'manual')

  cursorEl.innerHTML =
    '<span class="cursor-aura"></span>' +
    '<svg class="cursor-arrow" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
    '<path class="cursor-shape" d="' +
    ARROW_PATH +
    '" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round"/>' +
    '</svg>' +
    '<svg class="cursor-resize-x" viewBox="0 0 22 14" fill="none" aria-hidden="true">' +
    '<path class="cursor-resize-shape" d="' +
    RESIZE_X_PATH +
    '" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"/>' +
    '</svg>' +
    '<span class="cursor-ibeam"></span>' +
    '<span class="cursor-drag-pill" id="cursorDragPill">‹ ›</span>' +
    '<span class="cursor-win-star">★</span>' +
    '<span class="cursor-win-badge" id="cursorWinBadge"></span>'

  document.body.append(ripplesEl, cursorEl)

  const winBadgeEl = cursorEl.querySelector('#cursorWinBadge')

  let cursorEnabled = false
  let visible = false
  let draggingCanvas = false
  let grabbingSlider = false
  let winUntil = 0
  let winLabel = ''
  let x = Math.round(window.innerWidth * 0.5)
  let y = Math.round(window.innerHeight * 0.5)
  let rafId = 0
  let lastFrame = 0
  let lastTrailTime = 0
  let topLayerSeq = 0
  let promotedSeq = -1
  let promoting = false

  const particles = []
  const MAX_PARTICLES = 52

  const NON_CONTAINER_TAGS = new Set(['CANVAS', 'VIDEO', 'IMG', 'IFRAME', 'INPUT', 'TEXTAREA', 'SELECT'])

  function ensureTopLayerHost() {
    const fsEl = document.fullscreenElement
    const desiredHost =
      fsEl && fsEl instanceof Element && !NON_CONTAINER_TAGS.has(fsEl.tagName) ? fsEl : document.body
    if (!desiredHost) return
    if (ripplesEl.parentNode !== desiredHost || cursorEl.parentNode !== desiredHost) {
      try {
        if (ripplesEl.matches(':popover-open')) ripplesEl.hidePopover()
      } catch {}
      try {
        if (cursorEl.matches(':popover-open')) cursorEl.hidePopover()
      } catch {}
      desiredHost.append(ripplesEl, cursorEl)
      promotedSeq = -1
    }
  }

  function bumpTopLayer() {
    topLayerSeq++
    if (cursorEnabled) promoteCursorToTopLayer(false)
  }

  function promoteCursorToTopLayer(force = false) {
    if (!cursorEnabled || !supportsPopover || promoting) return
    ensureTopLayerHost()
    const bothOpen = cursorEl.matches(':popover-open') && ripplesEl.matches(':popover-open')
    if (!force && bothOpen && promotedSeq === topLayerSeq) return
    promoting = true
    try {
      try {
        if (ripplesEl.matches(':popover-open')) ripplesEl.hidePopover()
        ripplesEl.showPopover()
      } catch {}
      try {
        if (cursorEl.matches(':popover-open')) cursorEl.hidePopover()
        cursorEl.showPopover()
      } catch {}
      if (cursorEl.matches(':popover-open')) {
        promotedSeq = topLayerSeq
      }
    } finally {
      promoting = false
    }
  }

  // Intercept every browser Top Layer entry globally so #customCursor always stays #1 topmost
  if (supportsPopover && !window.__redlineTopLayerHooked) {
    window.__redlineTopLayerHooked = true
    if (typeof HTMLDialogElement !== 'undefined' && typeof HTMLDialogElement.prototype.showModal === 'function') {
      const origShowModal = HTMLDialogElement.prototype.showModal
      HTMLDialogElement.prototype.showModal = function patchedShowModal(...args) {
        const res = origShowModal.apply(this, args)
        window.__redlineBumpTopLayer?.()
        return res
      }
    }
    const origShowPopover = HTMLElement.prototype.showPopover
    HTMLElement.prototype.showPopover = function patchedShowPopover(...args) {
      const res = origShowPopover.apply(this, args)
      if (!this?.dataset?.rlTopCursor) {
        window.__redlineBumpTopLayer?.()
      }
      return res
    }
  }
  window.__redlineBumpTopLayer = bumpTopLayer

  function disableCustomCursor() {
    cursorEnabled = false
    visible = false
    draggingCanvas = false
    grabbingSlider = false
    promotedSeq = -1
    document.documentElement.classList.remove('custom-cursor-ready')
    cursorEl.classList.remove(
      'visible',
      'is-clicking',
      'is-grabbing',
      'is-dragging',
      'is-slider',
      'is-slider-drag',
      'is-pointer',
      'is-on-lime',
      'is-text',
      'is-win',
    )
    if (supportsPopover) {
      try {
        if (cursorEl.matches(':popover-open')) cursorEl.hidePopover()
      } catch {}
      try {
        if (ripplesEl.matches(':popover-open')) ripplesEl.hidePopover()
      } catch {}
    }
  }

  function activateOnFirstMouse() {
    if (cursorEnabled || !supportsPopover || !isFinePointer()) return
    cursorEnabled = true
    promoteCursorToTopLayer(true)
    if (cursorEl.matches(':popover-open')) {
      document.documentElement.classList.add('custom-cursor-ready')
    } else {
      cursorEnabled = false
    }
  }

  function updatePos(nx, ny) {
    x = Math.round(nx)
    y = Math.round(ny)
    if (
      cursorEnabled &&
      supportsPopover &&
      (promotedSeq !== topLayerSeq || !cursorEl.matches(':popover-open') || !ripplesEl.matches(':popover-open'))
    ) {
      promoteCursorToTopLayer(true)
    }
    cursorEl.style.transform = `translate3d(${x}px, ${y}px, 0)`
    visible = true
    cursorEl.classList.add('visible')
  }

  function syncWinState() {
    const now = performance.now()
    const inWin = now < winUntil && !isScreenLoadingVisible()
    cursorEl.classList.toggle('is-win', inWin)
    if (inWin && winLabel) {
      winBadgeEl.textContent = winLabel
      winBadgeEl.classList.add('show')
    } else {
      winBadgeEl.textContent = ''
      winBadgeEl.classList.remove('show')
    }
    if (inWin) cursorEl.dataset.state = 'win'
    else if (grabbingSlider || cursorEl.classList.contains('is-slider')) cursorEl.dataset.state = 'slider'
    else if (draggingCanvas) cursorEl.dataset.state = 'drag'
    else if (cursorEl.classList.contains('is-pointer')) cursorEl.dataset.state = 'pointer'
    else cursorEl.dataset.state = 'default'
  }

  function spawnParticle(opts) {
    if (isReduced()) return
    while (particles.length >= MAX_PARTICLES) {
      const old = particles.shift()
      old.el.remove()
    }
    const el = document.createElement('span')
    el.className = 'rl-particle ' + (opts.kind || 'confetti')
    if (opts.color) el.style.setProperty('--p-col', opts.color)
    if (opts.size) el.style.setProperty('--p-size', opts.size + 'px')
    ripplesEl.appendChild(el)
    particles.push({
      el,
      x: opts.x,
      y: opts.y,
      vx: opts.vx || 0,
      vy: opts.vy || 0,
      g: opts.g ?? 350,
      drag: opts.drag ?? 0.95,
      rot: opts.rot ?? Math.random() * 360,
      vrot: opts.vrot ?? (Math.random() - 0.5) * 420,
      age: 0,
      life: opts.life ?? 0.9,
      kind: opts.kind || 'confetti',
      scale0: opts.scale0 ?? 1,
      scale1: opts.scale1 ?? 0.3,
    })
    ensureLoop()
  }

  function spawnClickRipple(cx, cy, accent = false) {
    if (isReduced()) return
    const ripple = document.createElement('span')
    ripple.className = 'cursor-ripple' + (accent ? ' is-accent' : '')
    ripple.style.left = `${cx}px`
    ripple.style.top = `${cy}px`
    ripplesEl.appendChild(ripple)
    setTimeout(() => ripple.remove(), 380)
  }

  function celebrate(options = {}) {
    const tier = options.tier || 'victory'
    const label = options.label || (tier === 'podium' ? 'PODIUM ★' : tier === 'evaded' ? 'ESCAPED' : 'VICTORY ★')
    const durationMs = options.durationMs ?? (tier === 'evaded' ? 2400 : 4600)
    winLabel = label
    winUntil = Math.max(winUntil, performance.now() + durationMs)

    if (supportsPopover && isFinePointer()) {
      activateOnFirstMouse()
      promoteCursorToTopLayer()
      if (!visible) updatePos(Math.round(window.innerWidth * 0.5), Math.round(window.innerHeight * 0.42))
    }
    syncWinState()

    const bx = visible ? x : Math.round(window.innerWidth * 0.5)
    const by = visible ? y : Math.round(window.innerHeight * 0.4)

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

  function tick(now) {
    rafId = 0
    const dt = lastFrame ? clamp((now - lastFrame) / 1000, 0.001, 0.05) : 1 / 60
    lastFrame = now

    if (winUntil && now >= winUntil) {
      winUntil = 0
      winLabel = ''
      syncWinState()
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
      if (p.kind === 'win-ring') {
        p.el.style.transform = `translate3d(${p.x.toFixed(1)}px,${p.y.toFixed(1)}px,0) translate(-50%,-50%) skewX(-10deg) scale(${sc.toFixed(3)})`
      } else {
        p.el.style.transform = `translate3d(${p.x.toFixed(1)}px,${p.y.toFixed(1)}px,0) rotate(${p.rot.toFixed(1)}deg) scale(${sc.toFixed(3)})`
      }
      p.el.style.opacity = op.toFixed(3)
    }

    if (particles.length > 0 || now < winUntil) ensureLoop()
    else lastFrame = 0
  }

  function ensureLoop() {
    if (!rafId) rafId = requestAnimationFrame(tick)
  }

  // 2. Custom Top-Layer Box Dropdowns (dropdown opens as top-layer popover,
  //    then promoteCursorToTopLayer() places #customCursor strictly ON TOP of the open menu)
  const selectControllers = []
  let openSelectCtrl = null

  function closeAllSelects(restoreFocus = false) {
    if (!openSelectCtrl) return
    const ctrl = openSelectCtrl
    openSelectCtrl = null
    ctrl.close(restoreFocus)
  }

  function enhanceSelect(selectEl) {
    if (!supportsPopover || selectEl.dataset.rlEnhanced === '1') return
    selectEl.dataset.rlEnhanced = '1'

    const wrap = document.createElement('div')
    wrap.className = 'rl-select'

    const trigger = document.createElement('button')
    trigger.type = 'button'
    trigger.className = 'rl-select-trigger'
    trigger.setAttribute('aria-haspopup', 'listbox')
    trigger.setAttribute('aria-expanded', 'false')
    if (selectEl.getAttribute('aria-label')) {
      trigger.setAttribute('aria-label', selectEl.getAttribute('aria-label'))
    }
    trigger.innerHTML =
      '<span class="rl-select-label"></span>' +
      '<svg class="rl-select-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>'

    const labelSpan = trigger.querySelector('.rl-select-label')

    const menu = document.createElement('div')
    menu.className = 'rl-select-menu'
    menu.setAttribute('role', 'listbox')
    menu.setAttribute('popover', 'manual')
    if (selectEl.id) menu.dataset.for = selectEl.id

    const optionButtons = []

    function rebuildOptions() {
      menu.replaceChildren()
      optionButtons.length = 0
      Array.from(selectEl.options).forEach((opt) => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'rl-select-option'
        btn.setAttribute('role', 'option')
        btn.dataset.value = opt.value
        btn.innerHTML = '<span class="rl-opt-check" aria-hidden="true">✓</span><span></span>'
        btn.lastChild.textContent = opt.textContent
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation()
          const changed = selectEl.value !== opt.value
          selectEl.value = opt.value
          syncUI()
          closeAllSelects(true)
          if (changed) {
            selectEl.dispatchEvent(new Event('input', { bubbles: true }))
            selectEl.dispatchEvent(new Event('change', { bubbles: true }))
          }
        })
        menu.appendChild(btn)
        optionButtons.push(btn)
      })
    }

    function syncUI() {
      const selected = selectEl.selectedOptions[0] || selectEl.options[0]
      labelSpan.textContent = selected ? selected.textContent : ''
      optionButtons.forEach((btn) => {
        const active = selected && btn.dataset.value === selected.value
        btn.classList.toggle('active', !!active)
        btn.setAttribute('aria-selected', String(!!active))
      })
    }

    function positionMenu() {
      const rect = trigger.getBoundingClientRect()
      const minW = Math.max(rect.width, 168)
      menu.style.minWidth = `${minW}px`
      menu.style.left = `${clamp(rect.left, 8, Math.max(8, window.innerWidth - minW - 8))}px`
      const menuH = menu.offsetHeight || Math.min(280, optionButtons.length * 40 + 12)
      const spaceBelow = window.innerHeight - rect.bottom - 10
      const spaceAbove = rect.top - 10
      const openUp = spaceBelow < menuH && spaceAbove > spaceBelow
      const top = openUp ? Math.max(8, rect.top - menuH - 6) : Math.min(window.innerHeight - menuH - 8, rect.bottom + 6)
      menu.style.top = `${top}px`
    }

    function open() {
      if (openSelectCtrl && openSelectCtrl !== ctrl) closeAllSelects(false)
      syncUI()
      try {
        if (!menu.matches(':popover-open')) menu.showPopover()
      } catch {}
      positionMenu()
      wrap.classList.add('open')
      trigger.setAttribute('aria-expanded', 'true')
      openSelectCtrl = ctrl
      // CRITICAL: Promote custom cursor ABOVE the newly opened dropdown popover!
      promoteCursorToTopLayer()
      const activeBtn = optionButtons.find((b) => b.classList.contains('active')) || optionButtons[0]
      activeBtn?.focus({ preventScroll: true })
    }

    function close(restoreFocus = false) {
      wrap.classList.remove('open')
      trigger.setAttribute('aria-expanded', 'false')
      try {
        if (menu.matches(':popover-open')) menu.hidePopover()
      } catch {}
      if (restoreFocus) trigger.focus({ preventScroll: true })
      promoteCursorToTopLayer()
    }

    trigger.addEventListener('click', (ev) => {
      ev.stopPropagation()
      if (openSelectCtrl === ctrl) closeAllSelects(true)
      else open()
    })

    // Forward hover/focus on #destination trigger so route preview stays live
    trigger.addEventListener('mouseenter', () => {
      selectEl.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
    })
    trigger.addEventListener('focus', () => {
      selectEl.dispatchEvent(new FocusEvent('focus', { bubbles: false }))
    })

    trigger.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp' || ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault()
        open()
      }
    })

    menu.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        ev.stopPropagation()
        closeAllSelects(true)
        return
      }
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault()
        const idx = optionButtons.indexOf(document.activeElement)
        const next = (idx + (ev.key === 'ArrowDown' ? 1 : -1) + optionButtons.length) % optionButtons.length
        optionButtons[next]?.focus()
      } else if (ev.key === 'Tab') {
        closeAllSelects(false)
      }
    })

    // Clicking the associated <label for="..."> opens/focuses the custom dropdown trigger
    if (selectEl.id) {
      const lbl = document.querySelector(`label[for="${selectEl.id}"]`)
      if (lbl) {
        lbl.addEventListener('click', (ev) => {
          ev.preventDefault()
          trigger.focus()
          open()
        })
      }
    }

    selectEl.parentNode.insertBefore(wrap, selectEl)
    wrap.appendChild(selectEl)
    selectEl.classList.add('rl-native-select')
    selectEl.tabIndex = -1
    wrap.appendChild(trigger)
    // Keep menu inside the same modal <dialog> subtree so showModal() never marks it inert,
    // while popover="manual" still promotes it cleanly to the top layer unclipped!
    ;(selectEl.closest('dialog') || document.body).appendChild(menu)

    rebuildOptions()
    syncUI()

    const ctrl = { selectEl, wrap, trigger, menu, open, close, syncUI }
    selectControllers.push(ctrl)
  }

  function syncSelects() {
    for (const c of selectControllers) c.syncUI()
  }

  if (supportsPopover) {
    document.querySelectorAll('select').forEach(enhanceSelect)
  }

  // Close open custom dropdown on outside pointerdown, scroll, or resize
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (openSelectCtrl) {
        const t = e.target instanceof Element ? e.target : null
        if (!t || (!openSelectCtrl.wrap.contains(t) && !openSelectCtrl.menu.contains(t))) {
          closeAllSelects(false)
        }
      }
    },
    { capture: true, passive: true },
  )
  window.addEventListener('resize', () => closeAllSelects(false))
  document.querySelectorAll('dialog').forEach((dlg) => {
    dlg.addEventListener('scroll', () => closeAllSelects(false), { passive: true })
  })

  // 3. Capture-phase pointer listeners so no inner handler/capture can block top-layer tracking
  function handlePointerMove(e) {
    if (e.pointerType === 'touch') {
      disableCustomCursor()
      return
    }
    if (e.pointerType && e.pointerType !== 'mouse') return
    activateOnFirstMouse()
    if (!cursorEnabled) return
    updatePos(e.clientX, e.clientY)
    const tgt = e.target instanceof Element ? e.target : document.elementFromPoint?.(x, y)
    const isText = !!(tgt && tgt.closest(TEXT_SEL))
    const isSlider = !isText && !!(tgt && tgt.closest(".slider-box, input[type='range']"))
    const isPtr = !isText && !!(tgt && tgt.closest(INTERACTIVE_SEL))
    const isOnLime = !isText && !!(tgt && tgt.closest(ON_LIME_SEL))

    cursorEl.classList.toggle('is-text', isText)
    cursorEl.classList.toggle('is-slider', isSlider || grabbingSlider)
    cursorEl.classList.toggle('is-slider-drag', grabbingSlider)
    cursorEl.classList.toggle('is-pointer', isPtr && !isSlider && !grabbingSlider)
    cursorEl.classList.toggle('is-on-lime', isOnLime && !isSlider && !grabbingSlider)
    cursorEl.classList.toggle('is-grabbing', draggingCanvas)
    syncWinState()

    const now = performance.now()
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
  }

  window.addEventListener('pointermove', handlePointerMove, { capture: true, passive: true })
  window.addEventListener('pointerover', handlePointerMove, { capture: true, passive: true })
  document.documentElement.addEventListener('pointerenter', handlePointerMove, { passive: true })

  window.addEventListener('touchstart', disableCustomCursor, { capture: true, passive: true })
  window.addEventListener('focus', () => {
    if (cursorEnabled) promoteCursorToTopLayer(false)
  })
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && cursorEnabled) promoteCursorToTopLayer(false)
  })
  document.addEventListener('fullscreenchange', () => {
    bumpTopLayer()
  })
  document.addEventListener(
    'toggle',
    (e) => {
      if (e.newState === 'open' && e.target !== cursorEl && e.target !== ripplesEl) {
        bumpTopLayer()
      }
    },
    true,
  )

  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType === 'touch') {
        disableCustomCursor()
        return
      }
      if (e.pointerType && e.pointerType !== 'mouse') return
      activateOnFirstMouse()
      if (!cursorEnabled) return
      updatePos(e.clientX, e.clientY)
      const tgt = e.target instanceof Element ? e.target : null
      if (tgt && tgt.id === 'view') draggingCanvas = true
      if (tgt && tgt.closest(".slider-box, input[type='range']")) grabbingSlider = true
      cursorEl.classList.add('is-clicking')
      cursorEl.classList.toggle('is-slider', grabbingSlider || cursorEl.classList.contains('is-slider'))
      cursorEl.classList.toggle('is-slider-drag', grabbingSlider)
      cursorEl.classList.toggle('is-grabbing', draggingCanvas)
      cursorEl.classList.toggle('is-dragging', draggingCanvas)
      syncWinState()
      spawnClickRipple(e.clientX, e.clientY, performance.now() < winUntil || !!(tgt && tgt.closest(ON_LIME_SEL)))
    },
    { capture: true, passive: true },
  )

  const clearPress = () => {
    cursorEl.classList.remove('is-clicking', 'is-dragging', 'is-grabbing', 'is-slider-drag')
    draggingCanvas = false
    grabbingSlider = false
    const under = document.elementFromPoint?.(x, y)
    cursorEl.classList.toggle('is-slider', !!(under && under.closest(".slider-box, input[type='range']")))
    syncWinState()
  }
  window.addEventListener('pointerup', clearPress, { capture: true, passive: true })
  window.addEventListener('pointercancel', clearPress, { capture: true, passive: true })
  document.addEventListener('mouseleave', () => {
    visible = false
    cursorEl.classList.remove('visible')
  })
  window.addEventListener('blur', () => {
    visible = false
    cursorEl.classList.remove('visible')
    clearPress()
    closeAllSelects(false)
  })

  // Keep cursor strictly above <dialog> modals and #loading whenever they open/show
  if (supportsPopover && typeof MutationObserver !== 'undefined') {
    const mo = new MutationObserver((records) => {
      if (!document.querySelector('dialog[open]')) closeAllSelects(false)
      let opened = false
      for (const r of records) {
        if (r.type === 'attributes' && r.target instanceof Element) {
          if (r.attributeName === 'open' && r.target.hasAttribute('open')) opened = true
          if (r.attributeName === 'hidden' && !r.target.hasAttribute('hidden')) opened = true
        }
      }
      if (cursorEnabled) {
        if (opened) promoteCursorToTopLayer(false)
        syncWinState()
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
    setLoading(isLoading) {
      if (isLoading) closeAllSelects(false)
      if (isLoading && cursorEnabled) promoteCursorToTopLayer(false)
      syncWinState()
    },
    celebrate,
    setDriving() {},
    promoteTopLayer: () => promoteCursorToTopLayer(false),
    syncSelects,
    closeSelects: closeAllSelects,
    getState() {
      return {
        active: cursorEnabled,
        visible,
        topLayerOpen: supportsPopover ? cursorEl.matches(':popover-open') && ripplesEl.matches(':popover-open') : false,
        state: cursorEl.dataset.state,
        celebrating: performance.now() < winUntil,
        openSelect: openSelectCtrl ? openSelectCtrl.selectEl.id : null,
        particles: particles.length,
      }
    },
  }
  window.__redlineCursorInstance = api
  return api
}
