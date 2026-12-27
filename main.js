import { Lite } from './lite.js'
import { scoreText, medals } from './challenges.js'
import { PowertrainAudio } from './audio.js'
import { initCustomCursor } from './cursor.js'
const audio = new PowertrainAudio()
const cursor = initCustomCursor()
import {
  tracks,
  Simulation,
  LAPS,
  clamp,
  angle,
  DEFAULT_SENSITIVITY,
  DEFAULT_STEER_ANGLE,
  AUTO_STEER_ANGLE,
  DEFAULT_WHEEL_DEG,
  DEFAULT_STEER_ASSIST,
  DEFAULT_RIVAL_STRENGTH,
  DEFAULT_RIVAL_COMP,
  DEFAULT_SMART_RIVAL,
} from './simulation.js'
const $ = (id) => document.getElementById(id)
const paths = {
  trophy: 'M6 3h12v5c0 4-3 7-6 7s-6-3-6-7z M6 5H2q0 7 5 7 M18 5h4q0 7-5 7 M12 15v5 M7 21h10',
  gear: 'M9 4 10 2h4l1 2 2 1 2-.3 2.3 3.7-1.5 2V14l1.5 1.7-2.3 3.6-2-.3-2 1-1 2h-4l-1-2-2-1-2 .3-2.3-3.6L4 14v-3.6l-1.3-2L5 4.7 7 5Z M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
  sound: 'M11 4 5.5 9H2v6h3.5l5.5 5z M15 8q4 4 0 8 M18 4q8 8 0 16',
  mute: 'M11 4 5.5 9H2v6h3.5l5.5 5z M16 9l6 6m0-6-6 6',
  pin: 'M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0 M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  car: 'M3 10 6 5h12l3 5 1 2v6h-2v-1H4v1H2v-6l1-2h18M5 14h2m10 0h2',
  left: 'M15 6l-6 6 6 6',
  right: 'M9 6l6 6-6 6',
  check: 'm4 12 5 5 11-11',
  fast: 'M3 5l7 7-7 7m10-14 7 7-7 7',
  reset: 'M3 11a9 9 0 1 1 2 7 M3 4v7h7',
  camera: 'M2 7h5l2-3h6l2 3h5v13H2z M16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  pause: 'M8 5v14m8 0V5',
  close: 'M6 6l12 12M6 18 18 6',
}
const icon = (name) =>
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="' +
  (name === 'pause' ? 3.3 : 2) +
  '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
  paths[name] +
  '"/></svg>'
document.querySelectorAll('[data-icon]').forEach((el) => (el.innerHTML = icon(el.dataset.icon)))
const defaults = {
  gas: 'KeyW',
  brake: 'KeyS',
  left: 'KeyA',
  right: 'KeyD',
  hand: 'Space',
  up: 'KeyE',
  down: 'KeyQ',
  camera: 'KeyC',
  recover: 'KeyR',
  pause: 'Escape',
  events: 'KeyH',
}
const names = [
  'Accelerate',
  'Brake / reverse',
  'Steer left',
  'Steer right',
  'Handbrake',
  'Shift up',
  'Shift down',
  'Change camera',
  'Repair car',
  'Pause',
  'City challenges',
]
let settings = {
  trans: 'auto',
  quality: 'auto',
  sens: DEFAULT_SENSITIVITY,
  steerAngle: DEFAULT_STEER_ANGLE,
  wheelDeg: DEFAULT_WHEEL_DEG,
  steerAssist: DEFAULT_STEER_ASSIST,
  rivalStrength: DEFAULT_RIVAL_STRENGTH,
  rivalComp: DEFAULT_RIVAL_COMP,
  smartRival: DEFAULT_SMART_RIVAL,
  roadMotion: 100,
  daytime: 'auto',
  weather: 'auto',
  haptic: true,
  audio: true,
  keys: { ...defaults },
}
try {
  const saved = JSON.parse(localStorage.redline1 || '{}')
  if (!saved.steeringVersion && saved.sens === 50) delete saved.sens
  if ((saved.steeringVersion || 0) < 3 && saved.steerAngle === 33) delete saved.steerAngle
  Object.assign(settings, saved)
} catch {}
settings.steeringVersion = 3
if (
  settings.steerAngle === 'auto' ||
  settings.steerAngle == null ||
  settings.steerAngle === '' ||
  +settings.steerAngle === 0
) {
  settings.steerAngle = 'auto'
} else {
  const parsedSteer = Number(settings.steerAngle)
  settings.steerAngle = Number.isFinite(parsedSteer) ? Math.round(clamp(parsedSteer, 16, 42)) : 'auto'
}
const allowedWheelDegs = new Set(['auto', '270', '360', '540', '720', '900', '1080'])
settings.wheelDeg = allowedWheelDegs.has(String(settings.wheelDeg)) ? String(settings.wheelDeg) : 'auto'
if (!settings.keys.events) {
  const used = Object.values(settings.keys)
  settings.keys.events = [
    'KeyH',
    'KeyJ',
    'KeyG',
    'KeyV',
    'KeyM',
    'KeyB',
    'KeyY',
    'KeyK',
    'KeyI',
    'KeyN',
    'KeyT',
  ].find((code) => !used.includes(code))
}
settings.keys = { ...defaults, ...settings.keys }
let selected = 0,
  sim,
  view,
  playing = false,
  binding = null,
  input = {},
  heldCodes = Object.fromEntries(Object.keys(defaults).map((k) => [k, new Set()])),
  prevPadButtons = [],
  gpSteerActive = false,
  deviceGyro = { gamma: 0, beta: 0, alpha: null, active: false },
  pads = {},
  busy = false
const panel = $('panel'),
  keyName = (code) => code.replace(/^Key|^Digit/, '').replace('Arrow', '')
function syncSimSettings() {
  if (!sim) return
  sim.rivalStrength = clamp(settings.rivalStrength ?? DEFAULT_RIVAL_STRENGTH, 50, 125)
  sim.rivalComp = clamp(settings.rivalComp ?? DEFAULT_RIVAL_COMP, 0, 100)
  sim.smartRival = settings.smartRival ?? DEFAULT_SMART_RIVAL
  sim.syncSteering(settings)
}
function syncSlider(el) {
  if (!el) return
  const min = Number(el.min || 0)
  const max = Number(el.max || 100)
  const val = Number(el.value || 0)
  const pct = max > min ? clamp((val - min) / (max - min), 0, 1) : 0
  el.style.setProperty('--attr-min', String(min))
  el.style.setProperty('--attr-max', String(max))
  el.style.setProperty('--control-value', String(val))
  el.style.setProperty('--slider-progress', (pct * 100).toFixed(2) + '%')
  el.closest('.slider-box')?.style.setProperty('--pct', pct.toFixed(4))
}
function syncAllSliders() {
  for (const id of ['sens', 'steerAngle', 'rivalStrength', 'rivalComp', 'roadMotion']) {
    syncSlider($(id))
  }
}
function updateSteerAngleOutput() {
  const activeRace = sim ? sim.race : tracks[selected].race
  const autoDeg = activeRace ? AUTO_STEER_ANGLE.race : AUTO_STEER_ANGLE.street
  const isAuto = settings.steerAngle === 'auto'
  const activeDeg = isAuto ? autoDeg : settings.steerAngle
  $('steerAngle').value = activeDeg
  $('steerAngleOut').value = activeDeg + '°'
  $('steerAngleAuto').setAttribute('aria-pressed', String(isAuto))
  $('steerAngle').setAttribute(
    'aria-valuetext',
    isAuto
      ? 'Auto (' + autoDeg + ' degrees for current vehicle)'
      : activeDeg + ' degrees',
  )
  syncSlider($('steerAngle'))
}
function save() {
  try {
    localStorage.redline1 = JSON.stringify(settings)
  } catch {}
  $('sound').innerHTML = icon(settings.audio ? 'sound' : 'mute')
  $('sound').setAttribute('aria-label', settings.audio ? 'Mute audio' : 'Enable audio')
  $('sens').value = settings.sens
  $('percent').value = settings.sens + '%'
  updateSteerAngleOutput()
  $('rivalStrength').value = settings.rivalStrength
  $('rivalStrengthOut').value = settings.rivalStrength + '%'
  $('rivalComp').value = settings.rivalComp
  $('rivalCompOut').value = settings.rivalComp + '%'
  $('roadMotion').value = settings.roadMotion
  $('motionPercent').value = settings.roadMotion + '%'
  syncAllSliders()
  syncSimSettings()
  if (view) view.roadMotion = settings.roadMotion / 100
  $('touch').children[1].hidden = settings.trans !== 'manual'
  view?.quality(settings.quality)
}
save()
$('sound').onclick = () => {
  settings.audio = !settings.audio
  save()
}
tracks.forEach((t, i) => {
  const card = document.createElement('button')
  card.className = 'card'
  card.style.setProperty('--pos', (i % 2) * 100 + '% ' + (i > 1 ? 100 : 0) + '%')
  card.innerHTML = '<span>' + icon('check') + '</span><b>' + t.name + '</b><small>' + t.mode + '</small>'
  card.onclick = () => select(i)
  $('cards').append(card)
})
function select(index) {
  selected = (index + 4) % 4
  const t = tracks[selected]
  $('hero').style.backgroundImage = 'url(art/' + t.id + '.webp)'
  $('hero').animate([{ opacity: 0.54 }, { opacity: 1 }], { duration: 310 })
  $('mode').textContent = t.mode
  $('title').innerHTML = t.name.replace(' ', ' <br>')
  $('location').textContent = t.location
  $('model').textContent = t.model
  Array.from($('cards').children).forEach((c, i) => c.setAttribute('aria-pressed', i === selected))
  updateSteerAngleOutput()
}
if (typeof window !== 'undefined' && 'DeviceOrientationEvent' in window) {
  window.addEventListener(
    'deviceorientation',
    (e) => {
      if (typeof e.gamma === 'number' && Number.isFinite(e.gamma)) {
        deviceGyro.gamma = clamp(e.gamma, -45, 45)
        deviceGyro.active = true
      }
      if (typeof e.beta === 'number' && Number.isFinite(e.beta)) deviceGyro.beta = clamp(e.beta, -45, 45)
      if (typeof e.alpha === 'number' && Number.isFinite(e.alpha)) deviceGyro.alpha = e.alpha
    },
    { passive: true },
  )
}
select(0)
$('prev').onclick = () => select(selected - 1)
$('next').onclick = () => select(selected + 1)
function tab(keys) {
  binding = null
  $('driving').hidden = keys
  $('bindings').hidden = !keys
  $('general').classList.toggle('active', !keys)
  $('controls').classList.toggle('active', keys)
}
$('general').onclick = () => tab(false)
$('controls').onclick = () => tab(true)
function bindings() {
  $('bindings').replaceChildren()
  Object.keys(defaults).forEach((action, i) => {
    const label = document.createElement('label'),
      btn = document.createElement('button')
    label.textContent = names[i]
    btn.className = 'bind' + (binding === action ? ' listening' : '')
    btn.textContent = binding === action ? 'Press a key…' : keyName(settings.keys[action])
    btn.onclick = () => {
      binding = action
      bindings()
    }
    label.append(btn)
    $('bindings').append(label)
  })
  const reset = document.createElement('button')
  reset.className = 'bind full'
  reset.textContent = 'Restore default keys'
  reset.onclick = () => {
    settings.keys = { ...defaults }
    binding = null
    save()
    bindings()
  }
  $('bindings').append(reset)
}
function dialog(title, options) {
  cursor.closeSelects?.(false)
  $('board').hidden = true
  panel.querySelector('h2').textContent = title
  $('options').hidden = !options
  $('paused').hidden = options
  if (!panel.open) panel.showModal()
  cursor.promoteTopLayer?.()
  panel.scrollTop = 0
}
document.querySelectorAll('.settings').forEach(
  (el) =>
    (el.onclick = () => {
      dialog('Settings', true)
      bindings()
      tab(false)
      for (const k of [
        'sens',
        'steerAngle',
        'wheelDeg',
        'steerAssist',
        'rivalStrength',
        'rivalComp',
        'smartRival',
        'roadMotion',
        'trans',
        'quality',
        'daytime',
        'weather',
        'audio',
        'haptic',
      ]) {
        const c = $(k),
          check = c.type === 'checkbox'
        if (k !== 'steerAngle') c[check ? 'checked' : 'value'] = settings[k]
        c.oninput = () => {
          if (k === 'steerAngle') {
            settings.steerAngle = clamp(+c.value, 16, 42)
          } else {
            settings[k] = check ? c.checked : c.type === 'range' ? +c.value : c.value
          }
          save()
          if (k === 'haptic') buzz(50)
        }
      }
      $('steerAngleAuto').onclick = () => {
        const activeRace = sim ? sim.race : tracks[selected].race
        const autoDeg = activeRace ? AUTO_STEER_ANGLE.race : AUTO_STEER_ANGLE.street
        settings.steerAngle = settings.steerAngle === 'auto' ? autoDeg : 'auto'
        save()
      }
      updateSteerAngleOutput()
      syncAllSliders()
      cursor.syncSelects?.()
      cursor.promoteTopLayer?.()
      $('hapticNote').textContent =
        navigator.vibrate || actuator()
          ? 'Vibration on bumps, impacts, curbs, gear changes and skids.'
          : 'No vibration device detected. Try a compatible gamepad or phone.'
    }),
)
function close() {
  binding = null
  if (sim && !$('options').hidden) pause()
  else if (sim && !sim.finished) resume()
  else if (!sim) panel.close()
}
panel.oncancel = (e) => {
  e.preventDefault()
  close()
}
$('close').onclick = $('done').onclick = close
function clear() {
  pads = {}
  prevPadButtons = []
  gpSteerActive = false
  for (const s of Object.values(heldCodes)) s.clear()
  input = Object.fromEntries(Object.keys(defaults).map((k) => [k, false]))
  document.querySelectorAll('#touch .active').forEach((el) => el.classList.remove('active'))
}
function pause() {
  if (!sim) return
  playing = false
  cursor.setDriving(false)
  clear()
  audio.mute()
  dialog(sim.finished ? (sim.timedOut ? 'Time up' : 'Race complete') : 'Paused', false)
  $('result').textContent =
    tracks[selected].name +
    '  ·  ' +
    (sim.finished
      ? sim.timedOut
        ? 'Time limit reached  ·  P' + sim.position + ' / 6'
        : 'P' + sim.position + ' / 6  ·  ' + clock(sim.time)
      : tracks[selected].model)
  $('resume').hidden = $('close').hidden = !!sim.finished
  if (sim.finished && !sim.timedOut && sim.position <= 3) {
    cursor.celebrate({
      tier: sim.position === 1 ? 'victory' : 'podium',
      label: sim.position === 1 ? 'P1 VICTORY ★' : 'P' + sim.position + ' PODIUM ★',
    })
  }
}
function resume() {
  panel.close()
  clear()
  refreshHint()
  last = performance.now()
  playing = true
  cursor.setDriving(true)
  audio.unlock()
}
$('pause').onclick = pause
$('resume').onclick = resume
$('exit').onclick = () => {
  panel.close()
  sim = null
  cursor.setDriving(false)
  view.clear()
  $('game').hidden = true
  $('home').hidden = false
  $('close').hidden = false
}
$('restart').onclick = () => {
  panel.close()
  launch()
}
$('drive').onclick = launch
function actuator() {
  try {
    return Array.from(navigator.getGamepads?.() || []).find((p) => p?.vibrationActuator?.playEffect)
      ?.vibrationActuator
  } catch {
    return null
  }
}
function buzz(n) {
  if (!settings.haptic) return
  const pad = actuator()
  if (pad) {
    const strength = clamp(n / 140, 0.14, 1)
    pad
      .playEffect('dual-rumble', { duration: n, strongMagnitude: strength, weakMagnitude: 0.42 })
      .catch(() => {})
  } else navigator.vibrate?.(n)
}
function action(k, pressed) {
  if (!playing) return
  input[k] = pressed
  if (!pressed) return
  if (k === 'pause') pause()
  if (k === 'events' && sim.challenges) showEvents()
  if (k === 'camera')
    view.cameraMode = (view.player?.cabin || view.supportsCabin ? [3, 2, 0, 1] : [1, 2, 0])[
      view.cameraMode
    ]
  if (k === 'recover') {
    sim.repair()
    view.kick = 0
  }
  if (settings.trans === 'manual' && !sim.countdown && (k === 'up' || k === 'down'))
    sim.gear(k === 'up' ? 1 : -1)
}
for (const k of ['camera', 'recover', 'events']) $(k).onclick = () => action(k, true)
const arrow = { ArrowUp: 'gas', ArrowDown: 'brake', ArrowLeft: 'left', ArrowRight: 'right' }
const heldDuringLoad = new Set()
function key(e) {
  const pressed = e.type === 'keydown'
  if (pressed && (e.metaKey || e.ctrlKey || e.altKey)) return
  if (binding && pressed) {
    if (e.repeat) return
    e.preventDefault()
    const prev = Object.keys(settings.keys).find((k) => settings.keys[k] === e.code)
    if (prev) settings.keys[prev] = settings.keys[binding]
    settings.keys[binding] = e.code
    binding = null
    save()
    bindings()
    return
  }
  if (panel.open) return
  const k = Object.keys(settings.keys).find((k) => settings.keys[k] === e.code) || arrow[e.code]
  if (busy) {
    if (['gas', 'brake', 'left', 'right', 'hand'].includes(k)) {
      e.preventDefault()
      if (pressed) heldDuringLoad.add(k)
      else heldDuringLoad.delete(k)
    }
    return
  }
  if (!sim) {
    if (pressed && ['ArrowRight', 'ArrowLeft'].includes(e.code)) {
      e.preventDefault()
      select(selected + (e.code === 'ArrowRight' ? 1 : -1))
    }
    if (pressed && e.code === 'Enter' && document.activeElement === document.body) launch()
    return
  }
  if (k) {
    e.preventDefault()
    if (pressed && (k === 'left' || k === 'right')) gpSteerActive = false
    const bucket = heldCodes[k]
    if (pressed) {
      const wasDown = bucket.size > 0
      bucket.add(e.code)
      if (!e.repeat && !wasDown) action(k, true)
    } else {
      bucket.delete(e.code)
      if (bucket.size === 0) action(k, false)
    }
  }
}
window.addEventListener('keydown', key)
window.addEventListener('keyup', key)
window.addEventListener('blur', () => {
  heldDuringLoad.clear()
  if (playing) pause()
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden && playing) pause()
})
document.querySelectorAll('[data-key]').forEach((el) => {
  const release = (e) => {
    delete pads[e.pointerId]
    if (!Object.values(pads).includes(el.dataset.key)) {
      el.classList.remove('active')
      action(el.dataset.key, false)
    }
  }
  el.onpointerdown = (e) => {
    e.preventDefault()
    el.setPointerCapture(e.pointerId)
    pads[e.pointerId] = el.dataset.key
    el.classList.add('active')
    action(el.dataset.key, true)
  }
  el.onlostpointercapture = release
  el.onpointercancel = release
})
// Poll connected standard gamepads for smooth analog steering, throttle and braking.
function readGamepad() {
  const list = navigator.getGamepads?.()
  if (!list) return null
  let gp = null
  for (let i = 0; i < list.length; i++) {
    if (list[i] && list[i].connected) {
      gp = list[i]
      break
    }
  }
  if (!gp) {
    prevPadButtons = []
    gpSteerActive = false
    return null
  }
  const deadzone = 0.08
  const rawX = gp.axes[0] || 0
  let steer = 0
  if (Math.abs(rawX) > deadzone) {
    steer = Math.sign(rawX) * clamp((Math.abs(rawX) - deadzone) / (1 - deadzone), 0, 1)
    gpSteerActive = true
  }
  const btn = (idx) => gp.buttons[idx]?.value || 0
  const pressed = (idx) => !!(gp.buttons[idx]?.pressed || btn(idx) > 0.5)
  const dpadSteer = (pressed(15) ? 1 : 0) - (pressed(14) ? 1 : 0)
  if (dpadSteer) {
    steer = dpadSteer
    gpSteerActive = true
  }
  const edge = (idx) => pressed(idx) && !prevPadButtons[idx]
  if (edge(9)) action('pause', true)
  if (edge(3)) action('camera', true)
  if (edge(8)) action('recover', true)
  if (edge(5)) action('up', true)
  if (edge(4)) action('down', true)
  prevPadButtons = gp.buttons.map((b) => !!(b && (b.pressed || b.value > 0.5)))
  return {
    steer,
    useSteer: gpSteerActive,
    gas: Math.max(btn(7), pressed(1) ? 1 : 0),
    brake: btn(6),
    hand: pressed(0) || pressed(2) ? 1 : 0,
  }
}
let last = 0,
  acc = 0,
  prevGear,
  lastBuzz = 0,
  loadPeak = 0
function setLoadProgress(pct, status) {
  const val = Math.round(clamp(pct, 0, 100))
  loadPeak = Math.max(loadPeak, val)
  const loadingEl = $('loading')
  $('loadPct').textContent = loadPeak + '%'
  loadingEl.dataset.progress = String(loadPeak)
  loadingEl.setAttribute('aria-valuenow', String(loadPeak))
  loadingEl.style.setProperty('--load-pct', loadPeak + '%')
  if (status) $('loadStatus').textContent = status
  cursor.setLoading(true, loadPeak)
}
async function launch() {
  if (busy) return
  heldDuringLoad.clear()
  busy = true
  loadPeak = 0
  $('loading').hidden = false
  $('close').hidden = false
  setLoadProgress(0, 'Preparing track…')
  audio.unlock()
  try {
    setLoadProgress(6, 'Initializing renderer…')
    if (!view) {
      if ($('view').getContext('webgl2', { antialias: false, powerPreference: 'high-performance' })) {
        const { World } = await import('./world.js')
        view = new World($('view'))
      } else {
        view = new Lite($('view'))
      }
    }
    setLoadProgress(14, 'Building simulation…')
    view.roadMotion = settings.roadMotion / 100
    sim = new Simulation(tracks[selected])
    syncSimSettings()
    sim.climate.tick(0, settings)
    $('events').hidden = sim.race
    $('events').title = 'Challenges (' + keyName(settings.keys.events) + ')'
    $('map').classList.toggle('interactive', !sim.race)
    $('map').onclick = () => {
      if (playing && sim.challenges) showEvents()
    }
    sim.cue = (kind) => {
      if (settings.audio) audio.cue(kind)
      if (kind === 'police') buzz(120)
      else if (kind !== 'bank') buzz(kind === 'gate' ? 22 : 90)
      if (kind === 'evaded') cursor.celebrate({ tier: 'evaded', label: 'ESCAPED' })
    }
    sim.hit = (m, contact) => {
      buzz(Math.min(180, 30 + m * 4))
      if (settings.audio) audio.hit(m)
      view.impact?.(m, contact)
    }
    $('home').hidden = true
    $('game').hidden = false
    let worldRatio = 0,
      audioRatio = 0
    const syncCombined = (status) => {
      const pct = 18 + worldRatio * 66 + audioRatio * 14
      setLoadProgress(pct, status)
    }
    syncCombined('Building road and scenery…')
    await Promise.all([
      Promise.resolve(
        view.build(sim, settings.quality, (r, msg) => {
          worldRatio = clamp(r, 0, 1)
          syncCombined(msg)
        }),
      ),
      audio.prepare(sim.race, (r) => {
        audioRatio = clamp(r, 0, 1)
        syncCombined()
      }),
    ])
    acc = 0
    prevGear = 1
    setLoadProgress(100, 'Ready')
    renderGame(0)
    await new Promise((resolve) => setTimeout(resolve, 210))
    resume()
    for (const k of heldDuringLoad) action(k, true)
  } catch (err) {
    console.error(err)
    sim = null
    $('game').hidden = true
    $('home').hidden = false
    alert('Could not load the track. ' + err.message)
  } finally {
    busy = false
    cursor.setLoading(false, 100)
    $('loading').hidden = true
  }
}
function refreshHint() {
  const key = (k) => keyName(settings.keys[k])
  const shifts = settings.trans === 'manual' ? '  ·  ' + key('down') + '/' + key('up') + ' Shift' : ''
  $('hint').textContent =
    [key('gas'), key('left'), key('brake'), key('right')].join(' ') +
    '  Drive   ·   ' +
    key('hand') +
    '  Handbrake' +
    shifts +
    '   ·   ' +
    key('camera') +
    '  Camera   ·   ' +
    key('pause') +
    '  Pause' +
    (sim.race ? '' : '   ·   ' + key('events') + '  Challenges')
}
const clock = (s) => {
  const t = Math.max(0, Math.round(s * 100))
  return Math.floor(t / 6000) + ':' + ((t % 6000) / 100).toFixed(2).padStart(5, '0')
}
const raceClock = (s) => {
  const t = Math.max(0, Math.round(s * 10))
  return Math.floor(t / 600) + ':' + ((t % 600) / 10).toFixed(1).padStart(4, '0')
}
const limitClock = (s) => {
  const t = Math.max(0, Math.round(s))
  return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0')
}
function hud() {
  const { race, road, cars, p, track, time, countdown } = sim
  const streetRaceGo = !!(sim.challenges?.run?.gates && sim.challenges.run.started && sim.challenges.run.elapsed < 1)
  $('message').textContent = countdown
    ? Math.ceil(countdown)
    : race && sim.timedOut
      ? 'Time up'
      : (race && time < 1) || streetRaceGo
        ? 'GO!'
        : sim.wrong
          ? 'Wrong way'
          : ''
  const rem = sim.timeRemaining
  const lowTime = rem != null && rem <= 15 && countdown <= 0
  $('info').innerHTML = race
    ? '<b>P' +
      sim.position +
      ' / 6</b> &nbsp; LAP ' +
      clamp(Math.floor(p.progress / road.length) + 1, 1, LAPS) +
      ' / ' +
      LAPS +
      '<br>' +
      clock(time) +
      (rem != null
        ? ' &nbsp;·&nbsp; <span class="timeLeft' +
          (lowTime ? ' low' : '') +
          '">' +
          clock(rem) +
          ' left</span>'
        : '')
    : '<b>' +
      (sim.city.districtName?.(p.x, p.z) || (sim.mile ? sim.city.region.name(sim.mile.s) : track.name)) +
      '</b><br>' +
      sim.climate.label +
      ' · ' +
      (sim.travel / 1000).toFixed(2) +
      ' km'
  const zones = ['front', 'rear', 'left', 'right']
  const worst = zones.reduce((a, b) => (p.damage[a] >= p.damage[b] ? a : b))
  const damaged = p.damage[worst] > 0.035
  $('recover').classList.toggle('damaged', damaged)
  if (damaged) {
    const bent = p.suspension.wheels.some((w) => w.damage > 0.33)
    const warning = document.createElement('div')
    warning.className = 'damage'
    warning.textContent = (bent ? 'Suspension' : worst) + ' damage'
    const repair = document.createElement('span')
    repair.textContent = keyName(settings.keys.recover) + ' Repair'
    warning.append(repair)
    $('info').append(warning)
  }
  const wanted = sim.wanted
  const stars = !race && !sim.challenges?.run && wanted ? wanted.stars : 0
  const wantedEl = $('wantedStars')
  if (wantedEl) {
    wantedEl.hidden = stars <= 0
    wantedEl.dataset.stars = String(stars)
    wantedEl.setAttribute(
      'aria-label',
      stars > 0 ? stars + ' wanted ' + (stars === 1 ? 'star' : 'stars') : '',
    )
    const nodes = wantedEl.children
    for (let i = 0; i < nodes.length; i++) nodes[i].classList.toggle('lit', i < stars)
  }
  $('map')?.classList.toggle('pursuit', stars > 0)
  $('meter').hidden = view.cameraMode === 3 && innerWidth > 720
  $('speed').textContent = Math.round(Math.hypot(p.speed, p.side) * 3.6)
  $('gear').textContent = p.reverse ? 'R' : p.gear
  $('rpm').textContent =
    (settings.trans === 'auto' ? 'AT' : 'MT') + '   •   ' + Math.round(p.rpm) + ' RPM'
  const r = p.rpm / sim.spec.red
  $('rev').style.setProperty('--pct', 100 * r + '%')
  $('rev').style.setProperty('--color', r > 0.9 ? '#ff4328' : 'var(--lime)')
  $('hint').hidden = time > 7 || countdown > 0 || !!sim.challenges?.run || !!sim.challenges?.combo
  showObjective()
  $('cue').hidden = true
  if (sim.blocked > 1.1) {
    $('cue').textContent = matchMedia('(pointer: coarse)').matches
      ? 'Hold brake to reverse'
      : 'Hold ' + keyName(settings.keys.brake) + ' to reverse'
    $('cue').hidden = false
  }
  const course = road || sim.challenges?.run?.event.route
  if (course && !sim.wrong && p.speed > 20) {
    const progress = race ? p.progress : course.nearest(p.x, p.z).s
    // Predict braking distance from the curvature of the next 150 metres.
    for (let d = 5; d <= 150; d += 10) {
      const change = angle(course.at(progress + d + 10).yaw - course.at(progress + d - 10).yaw)
      if (
        p.speed * p.speed >
        ((race ? 220 : 153) / Math.max(0.001, Math.abs(change)) + (race ? 23 : 14) * d) *
          (1 - sim.climate.wet * 0.115)
      ) {
        $('cue').textContent = change > 0 ? 'BRAKE  ››' : '‹‹  BRAKE'
        $('cue').hidden = false
        break
      }
    }
  }
  const m = $('map').getContext('2d')
  // Corrected Heading-Up gyro rotation: rotate by -p.yaw so forward road ALWAYS aligns UP with the navigator arrow.
  const mapRot = -p.yaw

  m.clearRect(0, 0, 400, 400)
  m.save()
  m.beginPath()
  m.arc(200, 200, 188, 0, Math.PI * 2)
  m.clip()

  m.save()
  m.translate(200, 200)
  m.rotate(mapRot)
  m.scale(1.18, 1.18)
  m.translate(-p.x, -p.z)
  // Cache the static geometry. Only the map transform and live markers move.
  if (!sim.mapPath) {
    const path = new Path2D()
    if (race) {
      road.points.forEach((a) => path.lineTo(a.x, a.z))
      path.closePath()
    } else
      for (const line of sim.city.lines) {
        path.moveTo(line[0].x, line[0].z)
        for (let i = 1; i < line.length; i += 3) path.lineTo(line[i].x, line[i].z)
      }
    sim.mapPath = path
    if (!race && sim.city.mapFeatures) {
      const mf = sim.city.mapFeatures
      const buildPoly = (lists) => {
        const p2 = new Path2D()
        for (const pts of lists) {
          if (!pts.length) continue
          p2.moveTo(pts[0].x, pts[0].z)
          for (let i = 1; i < pts.length; i++) p2.lineTo(pts[i].x, pts[i].z)
          p2.closePath()
        }
        return p2
      }
      const buildLine = (lists) => {
        const p2 = new Path2D()
        for (const pts of lists) {
          if (pts.length < 2) continue
          p2.moveTo(pts[0].x, pts[0].z)
          for (let i = 1; i < pts.length; i++) p2.lineTo(pts[i].x, pts[i].z)
        }
        return p2
      }
      sim.mapLayers = {
        water: buildPoly(mf.water),
        parks: buildPoly(mf.parks),
        flyovers: buildLine(mf.flyovers),
        tunnels: buildLine(mf.tunnels),
        rail: buildLine(mf.rail),
      }
    }
  }
  if (sim.mapLayers) {
    m.fillStyle = '#142033'
    m.fill(sim.mapLayers.water)
    m.strokeStyle = '#223654'
    m.lineWidth = 4
    m.stroke(sim.mapLayers.water)
    m.fillStyle = '#182d24'
    m.fill(sim.mapLayers.parks)
    m.strokeStyle = '#274738'
    m.lineWidth = 3
    m.stroke(sim.mapLayers.parks)
  }
  m.lineWidth = 19
  m.strokeStyle = '#b1c0d8aa'
  m.stroke(sim.mapPath)
  if (sim.mapLayers) {
    m.lineWidth = 5
    m.strokeStyle = '#a86452cc'
    m.stroke(sim.mapLayers.rail)
    m.save()
    m.setLineDash([12, 10])
    m.lineWidth = 6
    m.strokeStyle = '#8e9db5cc'
    m.stroke(sim.mapLayers.tunnels)
    m.restore()
    m.lineWidth = 14
    m.strokeStyle = '#141922dd'
    m.stroke(sim.mapLayers.flyovers)
    m.lineWidth = 8.5
    m.strokeStyle = '#e8a838ee'
    m.stroke(sim.mapLayers.flyovers)
  }
  if (sim.challenges) {
    const { run, gate } = sim.challenges
    if (run) {
      if (!run.mapPath) {
        const path = new Path2D()
        const points = run.event.route?.path || sim.city.path
        for (const q of points) {
          if (run.event.id === 'trap' && q.s > (sim.city.coast ? 185 : 152)) break
          path.lineTo(q.x, q.z)
        }
        run.mapPath = path
      }
      m.lineWidth = 4
      m.strokeStyle = '#c0ff23'
      m.stroke(run.mapPath)
    }
    if (gate) {
      m.save()
      m.translate(gate.x, gate.z)
      m.rotate(gate.yaw)
      m.fillStyle = '#101921'
      m.fillRect(-12, -5, 24, 10)
      m.fillStyle = run ? '#c0ff23' : '#ffb638'
      m.fillRect(-10, -3, 20, 6)
      m.restore()
    }
  }
  if (race) {
    m.fillStyle = '#fff'
    m.fillRect(-12, -2, 24, 4)
  }
  // Show race rivals only (hide civilian traffic white dots on the map).
  for (const c of cars) {
    if (c.hidden) continue
    if (!race && c.rival == null) continue
    const isSmart = !!(c.ml && sim.smartRival)
    m.fillStyle = isSmart ? '#ffffff' : '#ff5442'
    m.beginPath()
    m.arc(c.x, c.z, isSmart ? 7.5 : 6, 0, Math.PI * 2)
    m.fill()
    if (isSmart) {
      m.strokeStyle = '#c0ff23'
      m.lineWidth = 2.5
      m.stroke()
    }
  }
  // Show chasing police units as flashing red/blue radar blips during free-roam pursuits.
  const fleet = !race && stars > 0 ? sim.policeFleet || [] : []
  for (let i = 0; i < fleet.length; i++) {
    const u = fleet[i]
    if (!u.chasing || u.hidden) continue
    const redPhase = ((u.lightsPhase || time) * 2.4) % 1 < 0.5
    m.fillStyle = redPhase ? '#ff1e2d' : '#1780ff'
    m.beginPath()
    m.arc(u.x, u.z, 9.5, 0, Math.PI * 2)
    m.fill()
    m.strokeStyle = '#ffffff'
    m.lineWidth = 2.4
    m.stroke()
    m.strokeStyle = redPhase ? 'rgba(255,30,45,0.52)' : 'rgba(23,128,255,0.52)'
    m.lineWidth = 3.5
    m.beginPath()
    m.arc(u.x, u.z, 15, 0, Math.PI * 2)
    m.stroke()
  }
  m.restore()
  m.restore()

  // Clean subtle gyro tilt ring + edge radar pointers for off-map chasing police (zero N/E/S/W or gyro text).
  m.save()
  m.translate(200, 200)
  const gyroTilt = clamp(
    (p.suspension?.roll || 0) * 1.8 - (p.ay || 0) * 0.014 + (deviceGyro.active ? (deviceGyro.gamma * Math.PI) / 180 * 0.35 : 0),
    -0.55,
    0.55,
  )
  m.save()
  m.rotate(gyroTilt)
  m.strokeStyle = 'rgba(192, 255, 35, 0.38)'
  m.lineWidth = 3
  m.beginPath()
  m.arc(0, 0, 178, -Math.PI * 0.14, Math.PI * 0.14)
  m.stroke()
  m.beginPath()
  m.arc(0, 0, 178, Math.PI - Math.PI * 0.14, Math.PI + Math.PI * 0.14)
  m.stroke()
  m.restore()

  for (let i = 0; i < fleet.length; i++) {
    const u = fleet[i]
    if (!u.chasing || u.hidden) continue
    const dx = (u.x - p.x) * 1.18,
      dz = (u.z - p.z) * 1.18
    if (Math.hypot(dx, dz) > 168) {
      const worldAng = Math.atan2(dx, -dz)
      const relAng = worldAng + mapRot
      const redPhase = ((u.lightsPhase || time) * 2.4) % 1 < 0.5
      m.save()
      m.rotate(relAng)
      m.fillStyle = redPhase ? '#ff1e2d' : '#1780ff'
      m.strokeStyle = '#ffffff'
      m.lineWidth = 2
      m.beginPath()
      m.moveTo(0, -186)
      m.lineTo(9, -168)
      m.lineTo(-9, -168)
      m.closePath()
      m.fill()
      m.stroke()
      m.restore()
    }
  }

  // Corrected player navigator arrow aligned straight ahead (UP)
  m.beginPath()
  m.moveTo(0, -24)
  m.lineTo(15, 19)
  m.lineTo(0, 11)
  m.lineTo(-15, 19)
  m.closePath()
  m.strokeStyle = '#050812'
  m.lineWidth = 4
  m.stroke()
  m.fillStyle = '#c0ff23'
  m.fill()
  m.restore()
}
const records = {}
try {
  Object.assign(records, JSON.parse(localStorage.redlineRecords || '{}'))
} catch {}
function overview(id, stop) {
  const { city, p, challenges } = sim
  const canvas = $('cityMap'),
    c = canvas.getContext('2d')
  const east = Math.max(...city.path.map((q) => q.x))
  const event = challenges.events.find((e) => e.id === id)
  const road = event?.route || city
  const west = id === 'pass' ? Math.min(...road.path.map((q) => q.x)) : -city.X
  const depth = id === 'pass' ? Math.max(...road.path.map((q) => Math.abs(q.z))) : city.Z
  const scale = Math.min(545 / (east - west + 80), 492 / (depth * 2 + 100))
  $('routeTitle').textContent =
    stop != null ? $('destination').selectedOptions[0].textContent : event?.name || 'Free roam'
  $('routeLength').textContent = (road.length / 1000).toFixed(2) + ' km'
  c.clearRect(0, 0, 600, 540)
  c.save()
  c.translate(300 - ((east + west) * scale) / 2, 270)
  c.scale(scale, scale)
  c.lineJoin = c.lineCap = 'round'
  function line(points, color, width) {
    c.beginPath()
    points.forEach((q) => c.lineTo(q.x, q.z))
    c.strokeStyle = color
    c.lineWidth = width / scale
    c.stroke()
  }
  function dot(q, color, r) {
    c.beginPath()
    c.arc(q.x, q.z, r / scale, 0, 2 * Math.PI)
    c.fillStyle = color
    c.fill()
    c.lineWidth = 3 / scale
    c.strokeStyle = '#091320'
    c.stroke()
  }
  function poly(points, fill, stroke) {
    if (!points.length) return
    c.beginPath()
    c.moveTo(points[0].x, points[0].z)
    for (let i = 1; i < points.length; i++) c.lineTo(points[i].x, points[i].z)
    c.closePath()
    c.fillStyle = fill
    c.fill()
    if (stroke) {
      c.strokeStyle = stroke
      c.lineWidth = 2 / scale
      c.stroke()
    }
  }
  if (city.mapFeatures) {
    city.mapFeatures.water.forEach((pts) => poly(pts, '#142033', '#223654'))
    city.mapFeatures.parks.forEach((pts) => poly(pts, '#182d24', '#274738'))
  }
  city.lines.forEach((points) => line(points, '#4b596e', 7))
  if (city.mapFeatures) {
    city.mapFeatures.rail.forEach((pts) => line(pts, '#a86452', 3))
    c.save()
    c.setLineDash([7 / scale, 6 / scale])
    city.mapFeatures.tunnels.forEach((pts) => line(pts, '#8e9db5', 3.5))
    c.restore()
    city.mapFeatures.flyovers.forEach((pts) => {
      line(pts, '#141922', 8)
      line(pts, '#e8a838', 5)
    })
  }
  line(road.path, '#c0ff23', 9)
  if (id === 'sprint') challenges.gates.forEach((g) => dot(g, '#c0ff23', 7))
  if (id === 'trap') dot(challenges.trap, '#ffb44b', 12)
  if (event?.route) dot(road.at(road.length - 18), '#ff6b4a', 9)
  dot(road.at(stop ?? (id === 'drift' ? city.length * 0.3 : 20)), '#ffffff', 11)
  dot(p, '#c0ff23', 10)
  c.restore()
}
function showEvents(result) {
  playing = false
  cursor.setDriving(false)
  clear()
  audio.mute()
  dialog(result ? 'Run complete' : 'Challenges', false)
  $('paused').hidden = true
  $('board').hidden = false
  const events = sim.challenges
  const key = (e) => sim.track.id + '-' + e.id
  $('eventResult').hidden = !result
  if (result) {
    const { event, value, stars } = result,
      old = records[key(event)]
    const best =
      value > 0 &&
      (old === undefined || (event.route || event.id === 'sprint' ? value < old : value > old))
    if (best) {
      records[key(event)] = value
      try {
        localStorage.redlineRecords = JSON.stringify(records)
      } catch {}
    }
    $('eventResult').textContent =
      (best ? 'New best · ' : '') +
      scoreText(event.id, value) +
      '  ' +
      ('★'.repeat(stars) + '☆'.repeat(3 - stars))
    events.result = null
    if (stars >= 1 || best) {
      cursor.celebrate({
        tier: stars >= 3 ? 'victory' : 'podium',
        label: best ? 'NEW BEST ★' : stars >= 3 ? 'GOLD ★★★' : 'CLEARED ★',
      })
    }
  }
  const dest = $('destination')
  const fraction = sim.mile?.s / sim.city.region.length
  dest.value = !sim.mile
    ? 'east'
    : fraction < 0.2
      ? '.012'
      : fraction < 0.3
        ? '.24'
        : fraction < 0.68
          ? '.445'
          : '.795'
  const stop = () => (dest.value === 'east' ? 22 : +dest.value * sim.city.region.length)
  cursor.syncSelects?.()
  dest.onchange =
    dest.onfocus =
    dest.onmouseenter =
      () => overview(dest.value === 'east' ? 'scenic' : 'pass', stop())
  $('explore').onmouseenter = dest.onchange
  $('eventList').onmouseleave = dest.onchange
  if (result || events.run) overview((result || events.run).event.id)
  else dest.onchange()
  $('explore').onclick = () => {
    events.launch(stop(), dest.value === 'east' ? sim.city : sim.city.region)
    view.snap = true
    view.kick = view.orbit = acc = 0
    resume()
  }
  $('eventList').replaceChildren()
  for (const e of events.events) {
    const button = document.createElement('button'),
      best = records[key(e)]
    button.className = 'event'
    const replay = e === result?.event || e === events.run?.event
    const count = best === undefined ? 0 : medals(e, best)
    button.innerHTML =
      '<b>' +
      (replay ? 'Retry · ' : '') +
      e.name +
      '</b><span>' +
      ('★'.repeat(count) + '☆'.repeat(3 - count)) +
      '</span><p>' +
      e.description +
      '</p><small>Gold ' +
      scoreText(e.id, e.targets[2]) +
      (e.timeLimit != null ? ' · Limit ' + limitClock(e.timeLimit) : '') +
      (best !== undefined ? '　 Best ' + scoreText(e.id, best) : '') +
      '</small>'
    button.onmouseenter = button.onfocus = () => overview(e.id)
    button.onclick = () => {
      events.start(e.id)
      view.snap = true
      view.orbit = 0
      view.kick = 0
      acc = 0
      resume()
    }
    $('eventList').append(button)
  }
  $('freeDrive').innerHTML = '<span>' + (events.run ? 'End challenge' : 'Free roam') + '</span>'
  $('freeDrive').onclick = () => {
    events.reset()
    resume()
  }
}
function showObjective() {
  const c = sim.challenges,
    goal = $('objective'),
    combo = $('combo')
  goal.hidden = !c?.run
  combo.hidden = !c || (!c.combo && !c.wait)
  if (!c) return
  const r = c.run,
    p = sim.p
  if (r) {
    let title = r.event.name,
      detail =
        (sim.countdown > 0 ? 'Get ready…' : 'Accelerate to start') +
        (r.timeLimit != null ? ' · ' + raceClock(r.timeLimit) + ' limit' : '')
    if (r.started) {
      if (r.event.id === 'drift') {
        title = scoreText('drift', r.score)
        detail = (45 - r.elapsed).toFixed(1) + ' s left · Link drifts'
      } else {
        const g = c.gate,
          dx = g.x - p.x,
          dz = g.z - p.z
        const diff = angle(Math.atan2(dx, -dz) - p.yaw)
        const dir =
          Math.abs(diff) > 2 ? 'Turn around' : diff > 0.38 ? 'Right' : diff < -0.38 ? 'Left' : 'Ahead'
        title = r.gates
          ? 'P' + r.rank + ' / 4 · Gate ' + (r.index + 1) + '/' + r.gates.length
          : r.event.id === 'sprint'
            ? 'Gate ' + (r.index + 1) + '/12 · ' + r.elapsed.toFixed(1) + ' s'
            : 'Speed trap · ' + Math.round(p.speed * 3.6) + ' km/h'
        const rem = r.timeLimit != null ? Math.max(0, r.timeLimit - r.elapsed) : null
        const low = rem != null && rem <= 15
        detail =
          dir +
          ' · ' +
          Math.round(Math.hypot(dx, dz)) +
          ' m' +
          (rem != null
            ? ' · <em class="timeLeft' + (low ? ' low' : '') + '">' + raceClock(rem) + ' left</em>'
            : '')
      }
    }
    goal.innerHTML = '<b>' + title + '</b><span>' + detail + '</span>'
  }
  if (!combo.hidden)
    combo.textContent = c.wait
      ? c.toast
      : c.label + '　' + Math.round(c.points) + ' ×' + c.factor.toFixed(1)
}
// Continue on the same simulation if the GPU resets or a render pass fails.
// A canvas already bound to WebGL cannot be reused as a 2D surface.
function renderGame(dt, alpha = 1) {
  if (!view.renderer) return view.render(dt, alpha)
  try {
    if (!view.renderer.getContext().isContextLost()) return view.render(dt, alpha)
  } catch (error) {
    console.error('WebGL frame failed', error)
  }
  const original = $('view'),
    next = original.cloneNode(false),
    previous = view
  original.replaceWith(next)
  view = new Lite(next)
  view.build(sim, settings.quality)
  view.cameraMode = previous.cameraMode
  view.roadMotion = previous.roadMotion
  view.render(0, 1)
  console.warn('Graphics interrupted. Continuing in Canvas mode.')
  previous.clear()
  previous.renderer.dispose()
}
function frame(now) {
  requestAnimationFrame(frame)
  if (!playing) return
  const dt = clamp((now - last) / 1000, 0, 0.15)
  last = now
  const gp = readGamepad()
  const frameInput = gp
    ? {
        ...input,
        gas: Math.max(+!!input.gas, gp.gas),
        brake: Math.max(+!!input.brake, gp.brake),
        hand: Math.max(+!!input.hand, gp.hand),
        ...(gp.useSteer && !input.left && !input.right ? { steer: gp.steer } : {}),
      }
    : input
  acc += dt
  while (acc >= 1 / 120) {
    sim.tick(1 / 120, frameInput, settings)
    acc -= 1 / 120
  }
  const alpha = clamp(acc * 120, 0, 1)
  if (prevGear !== sim.p.gear) {
    buzz(18)
    prevGear = sim.p.gear
  }
  const bump = sim.p.suspension.wheels.some((w) => Math.abs(w.bump) > 0.009 && w.load > 0)
  const curb = sim.p.suspension.wheels.some((w) => w.curb && w.load > 0)
  if (
    (sim.p.slip > 0.24 || ((sim.offroad || curb || bump) && Math.abs(sim.p.speed) > 3)) &&
    now - lastBuzz > (curb ? 115 : 190) &&
    sim.cooldown <= 0
  ) {
    buzz(curb ? 17 : bump ? 12 : 26)
    lastBuzz = now
  }
  renderGame(dt, alpha)
  hud()
  audio.update(sim, settings.audio, view.cameraMode === 3)
  if (sim.finished) pause()
  if (sim.challenges?.result) showEvents(sim.challenges.result)
}
requestAnimationFrame(frame)
