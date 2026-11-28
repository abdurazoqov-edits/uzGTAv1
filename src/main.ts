import './styles.css';
import { initStartupLottie, LottiePlayerController } from './lottieLoader';
import { ControlState, HudTelemetry, PlayCanvasCarGame } from './playcanvas/engine';

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
if (!canvas) {
  throw new Error('Missing #game-canvas');
}

const preloaderEl = document.getElementById('preloader')!;
const preloaderLottieEl = document.getElementById('preloader-lottie')!;
const preloaderFallbackEl = document.getElementById('preloader-fallback');
const contextLostEl = document.getElementById('context-lost')!;
const reloadBtn = document.getElementById('btn-reload-gl')!;

const bootStartedAt = performance.now();
let lottieCtrl: LottiePlayerController | null = null;
const lottieInitPromise = initStartupLottie(preloaderLottieEl, preloaderFallbackEl)
  .then((ctrl) => {
    lottieCtrl = ctrl;
    const statusEl = document.getElementById('lottie-status');
    if (statusEl && ctrl.hasCustomFile) {
      statusEl.textContent = 'Active: loading.lottie (plays on startup)';
    }
    return ctrl;
  })
  .catch((err) => {
    console.warn('[Lottie] Startup animation init warning:', err);
    return null;
  });

const speedValEl = document.getElementById('speed-val')!;
const gearEl = document.getElementById('speed-gear')!;
const rpmFillEl = document.getElementById('rpm-fill')!;
const nitroFillEl = document.getElementById('nitro-fill')!;

const btnGarage = document.getElementById('btn-garage')!;
const btnCamera = document.getElementById('btn-camera')!;
const btnTime = document.getElementById('btn-time')!;
const btnSound = document.getElementById('btn-sound')!;
const btnReset = document.getElementById('btn-reset')!;

const btnEnterExit = document.getElementById('btn-enter-exit')!;
const enterExitLabel = document.getElementById('enter-exit-label')!;
const carSteerPad = document.getElementById('car-steer-pad')!;
const footJoyBase = document.getElementById('foot-joy-base')!;
const footJoyKnob = document.getElementById('foot-joy-knob')!;
const carOnlyEls = Array.from(document.querySelectorAll('.car-only'));
const footOnlyEls = Array.from(document.querySelectorAll('.foot-only'));

// Drawer & Tabs
const garageBackdrop = document.getElementById('garage-backdrop')!;
const garageClose = document.getElementById('garage-close')!;
const garageList = document.getElementById('garage-list')!;
const tabBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab-btn'));
const tabPanes: Record<string, HTMLElement> = {
  cars: document.getElementById('tab-cars')!,
  world: document.getElementById('tab-world')!,
};

// File Inputs
const btnImportGlb = document.getElementById('btn-import-glb')!;
const fileInputGlb = document.getElementById('file-input-glb') as HTMLInputElement;
const btnWalkMode = document.getElementById('btn-walk-mode')!;
const btnFlipChar = document.getElementById('btn-flip-char')!;
const btnImportChar = document.getElementById('btn-import-char')!;
const fileInputChar = document.getElementById('file-input-char') as HTMLInputElement;
const btnImportTashkent = document.getElementById('btn-import-tashkent')!;
const fileInputTashkent = document.getElementById('file-input-tashkent') as HTMLInputElement;
const btnImportRegiston = document.getElementById('btn-import-registon')!;
const fileInputRegiston = document.getElementById('file-input-registon') as HTMLInputElement;
const btnImportLottie = document.getElementById('btn-import-lottie')!;
const fileInputLottie = document.getElementById('file-input-lottie') as HTMLInputElement;
const charStatusEl = document.getElementById('char-status')!;
const tashkentStatusEl = document.getElementById('tashkent-status')!;
const registonStatusEl = document.getElementById('registon-status')!;
const lottieStatusEl = document.getElementById('lottie-status')!;

let lastCarsSignature = '';

function openDrawer(tab: 'cars' | 'world'): void {
  garageBackdrop.classList.remove('hidden');
  for (const b of tabBtns) {
    b.classList.toggle('active', b.dataset.tab === tab);
  }
  for (const [key, pane] of Object.entries(tabPanes)) {
    pane.classList.toggle('hidden', key !== tab);
  }
}

for (const b of tabBtns) {
  b.addEventListener('click', () => {
    const t = b.dataset.tab as 'cars' | 'world';
    if (t) openDrawer(t);
  });
}

function renderGarageList(t: HudTelemetry, game: PlayCanvasCarGame): void {
  const sig = `${t.activeCarId}|${t.cars.map((c) => `${c.id}:${c.flip180}:${c.scaleMul}:${c.wheelCount}`).join(',')}`;
  if (sig === lastCarsSignature) return;
  lastCarsSignature = sig;

  garageList.innerHTML = '';
  for (const car of t.cars) {
    const isActive = car.id === t.activeCarId;
    const row = document.createElement('div');
    row.className = `car-row${isActive ? ' active' : ''}`;

    const sourceLabel = car.source === 'models' ? 'models/*.glb' : 'Local .glb';
    const wheelTag = car.wheelCount > 0 ? `${car.wheelCount} wheels` : 'rigid';

    row.innerHTML = `
      <div class="car-row-top">
        <div>
          <div class="car-row-name">${car.name}</div>
          <div class="car-row-meta">${sourceLabel} · ${wheelTag} · ${Math.round(car.scaleMul * 100)}%${car.flip180 ? ' · 180°' : ''}</div>
        </div>
        <button type="button" class="car-mini-btn drive">${isActive ? 'Driving' : 'Drive'}</button>
      </div>
      <div class="car-row-actions">
        <button type="button" class="car-mini-btn" data-act="flip">Flip 180°</button>
        <button type="button" class="car-mini-btn" data-act="scale-down">Size −</button>
        <button type="button" class="car-mini-btn" data-act="scale-up">Size +</button>
      </div>
    `;

    row.querySelector('.drive')?.addEventListener('click', () => {
      game.selectCar(car.id);
      garageBackdrop.classList.add('hidden');
    });
    row.querySelector('[data-act="flip"]')?.addEventListener('click', () => game.flipCar(car.id));
    row.querySelector('[data-act="scale-down"]')?.addEventListener('click', () => game.scaleCar(car.id, -0.1));
    row.querySelector('[data-act="scale-up"]')?.addEventListener('click', () => game.scaleCar(car.id, 0.1));

    garageList.appendChild(row);
  }
}

function syncHud(t: HudTelemetry, game: PlayCanvasCarGame): void {
  const isFoot = t.playerMode === 'foot';
  speedValEl.textContent = String(t.speedKmh);
  gearEl.textContent = t.gear;
  rpmFillEl.style.width = `${Math.round(t.rpmNorm * 100)}%`;
  nitroFillEl.style.width = `${t.nitroPct}%`;

  const camLabels = { chase: 'Chase', hood: 'Hood', orbit: 'Orbit' } as const;
  const timeLabels = { day: 'Day', sunset: 'Sunset', night: 'Night' } as const;
  btnCamera.textContent = camLabels[t.cameraMode];
  btnTime.textContent = timeLabels[t.timeOfDay];
  btnSound.style.opacity = t.muted ? '0.45' : '1';

  // Toggle Car vs On-Foot transparent controls
  carSteerPad.classList.toggle('hidden', isFoot);
  footJoyBase.classList.toggle('hidden', !isFoot);
  for (const el of carOnlyEls) el.classList.toggle('hidden', isFoot);
  for (const el of footOnlyEls) el.classList.toggle('hidden', !isFoot);

  if (isFoot) {
    if (t.nearbyCarName) {
      enterExitLabel.textContent = 'ENTER';
      btnEnterExit.classList.add('pulse');
    } else {
      enterExitLabel.textContent = 'CAR';
      btnEnterExit.classList.remove('pulse');
    }
  } else {
    enterExitLabel.textContent = 'EXIT';
    btnEnterExit.classList.remove('pulse');
  }

  // World & Character status
  charStatusEl.textContent = t.isCustomCharacter
    ? `Loaded: ${t.characterLabel} (Walk, Run, Punch, Kick, Roll, Interact)`
    : 'Realistic Human (drop models/character.glb or Load below)';
  tashkentStatusEl.textContent = t.isCustomTashkent
    ? 'Loaded: tashkent.glb · Central Plaza (0, 29)'
    : 'Architectural Tower · Central Plaza (drop models/tashkent.glb or Load below)';
  registonStatusEl.textContent = t.isCustomRegiston
    ? 'Loaded: registon_opt.glb · Samarqand 2027'
    : 'Samarqand 2027 Registon (drop models/registon_opt.glb or Load below)';

  renderGarageList(t, game);
}

const game = new PlayCanvasCarGame(canvas, {
  onLoadProgress() {
    // loading.lottie plays cleanly until the 3D scene is ready
  },
  onReady(telemetry) {
    syncHud(telemetry, game);
    void lottieInitPromise.then((ctrl) => {
      const elapsed = performance.now() - bootStartedAt;
      const minShowMs = ctrl?.hasCustomFile ? 1200 : 250;
      const waitMs = Math.max(0, minShowMs - elapsed);
      window.setTimeout(() => {
        preloaderEl.classList.add('fade-out');
        window.setTimeout(() => preloaderEl.classList.add('hidden'), 440);
      }, waitMs);
    });
  },
  onTelemetry(telemetry) {
    syncHud(telemetry, game);
  },
  onContextLost(lost) {
    contextLostEl.classList.toggle('hidden', !lost);
  },
});

reloadBtn.addEventListener('click', () => window.location.reload());

// Top Bar Handlers
btnGarage.addEventListener('click', () => {
  game.audio.unlock();
  if (garageBackdrop.classList.contains('hidden')) openDrawer('cars');
  else garageBackdrop.classList.add('hidden');
});
garageClose.addEventListener('click', () => garageBackdrop.classList.add('hidden'));
garageBackdrop.addEventListener('click', (e) => {
  if (e.target === garageBackdrop) garageBackdrop.classList.add('hidden');
});

btnCamera.addEventListener('click', () => game.cycleCamera());
btnTime.addEventListener('click', () => game.cycleTimeOfDay());
btnSound.addEventListener('click', () => game.toggleMute());
btnReset.addEventListener('click', () => game.resetActiveCar());

// GTA Enter / Exit Car Button
btnEnterExit.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  game.toggleEnterExitCar();
});

// Runtime Local GLB Loaders (Car, character.glb, tashkent.glb, registon_opt.glb)
btnImportGlb.addEventListener('click', () => fileInputGlb.click());
fileInputGlb.addEventListener('change', async () => {
  const file = fileInputGlb.files?.[0];
  fileInputGlb.value = '';
  if (!file) return;
  btnImportGlb.textContent = `Loading ${file.name}…`;
  try {
    await game.importLocalGlb(file);
    garageBackdrop.classList.add('hidden');
  } catch (err) {
    console.warn('Local car GLB import failed:', err);
  } finally {
    btnImportGlb.textContent = '+ Load local .glb car';
  }
});

btnWalkMode.addEventListener('click', () => {
  game.switchToFootMode();
  garageBackdrop.classList.add('hidden');
});
btnFlipChar.addEventListener('click', () => game.flipCharacter());
btnImportChar.addEventListener('click', () => fileInputChar.click());
fileInputChar.addEventListener('change', async () => {
  const file = fileInputChar.files?.[0];
  fileInputChar.value = '';
  if (!file) return;
  btnImportChar.textContent = 'Loading…';
  try {
    await game.importCharacterGlb(file);
    garageBackdrop.classList.add('hidden');
  } finally {
    btnImportChar.textContent = '+ Load character.glb';
  }
});

btnImportTashkent.addEventListener('click', () => fileInputTashkent.click());
fileInputTashkent.addEventListener('change', async () => {
  const file = fileInputTashkent.files?.[0];
  fileInputTashkent.value = '';
  if (!file) return;
  btnImportTashkent.textContent = 'Loading…';
  try {
    await game.importTashkentGlb(file);
    garageBackdrop.classList.add('hidden');
  } finally {
    btnImportTashkent.textContent = '+ Load tashkent.glb';
  }
});

btnImportRegiston.addEventListener('click', () => fileInputRegiston.click());
fileInputRegiston.addEventListener('change', async () => {
  const file = fileInputRegiston.files?.[0];
  fileInputRegiston.value = '';
  if (!file) return;
  btnImportRegiston.textContent = 'Loading…';
  try {
    await game.importRegistonGlb(file);
    garageBackdrop.classList.add('hidden');
  } finally {
    btnImportRegiston.textContent = '+ Load registan.glb';
  }
});

btnImportLottie.addEventListener('click', () => fileInputLottie.click());
fileInputLottie.addEventListener('change', async () => {
  const file = fileInputLottie.files?.[0];
  fileInputLottie.value = '';
  if (!file) return;
  btnImportLottie.textContent = 'Loading…';
  try {
    const ctrl = lottieCtrl ?? (await lottieInitPromise);
    if (ctrl) {
      await ctrl.loadFromFile(file);
      lottieStatusEl.textContent = `Active: ${file.name} (saved for startup)`;
      garageBackdrop.classList.add('hidden');
      // Play a quick live startup preview so the user sees their loading.lottie immediately!
      preloaderEl.classList.remove('hidden', 'fade-out');
      window.setTimeout(() => {
        preloaderEl.classList.add('fade-out');
        window.setTimeout(() => preloaderEl.classList.add('hidden'), 440);
      }, 1800);
    }
  } catch (err) {
    console.warn('Failed to load loading.lottie:', err);
    lottieStatusEl.textContent = 'Invalid .lottie / .json file';
  } finally {
    btnImportLottie.textContent = '+ Load loading.lottie';
  }
});

// Multi-Touch Hold Controls (Steering, Pedals, Drift, Nitro, Sprint)
function bindHoldControl(elId: string, control: Exclude<keyof ControlState, 'joyX' | 'joyY'>): void {
  const el = document.getElementById(elId);
  if (!el) return;
  const activePointers = new Set<number>();

  const updateState = () => {
    const on = activePointers.size > 0;
    el.classList.toggle('active', on);
    game.setControl(control, on);
  };

  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    activePointers.add(e.pointerId);
    updateState();
  });

  const release = (e: PointerEvent) => {
    if (activePointers.delete(e.pointerId)) updateState();
  };

  el.addEventListener('pointerup', release);
  el.addEventListener('pointercancel', release);
  el.addEventListener('lostpointercapture', release);
}

bindHoldControl('touch-left', 'left');
bindHoldControl('touch-right', 'right');
bindHoldControl('touch-gas', 'gas');
bindHoldControl('touch-brake', 'brake');
bindHoldControl('touch-drift', 'drift');
bindHoldControl('touch-nitro', 'nitro');
bindHoldControl('touch-sprint', 'sprint');

document.getElementById('touch-horn')?.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  game.triggerHorn();
});

document.getElementById('touch-punch')?.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  game.triggerPunch();
});

document.getElementById('touch-kick')?.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  game.triggerKick();
});

document.getElementById('touch-roll')?.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  game.triggerRoll();
});

document.getElementById('touch-interact')?.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  game.triggerInteract();
});

// On-Foot Virtual Analog Thumbstick
(() => {
  let joyPointerId: number | null = null;
  const maxR = 42;

  const updateJoy = (clientX: number, clientY: number) => {
    const rect = footJoyBase.getBoundingClientRect();
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    let dx = clientX - cx;
    let dy = clientY - cy;
    const dist = Math.hypot(dx, dy);
    if (dist > maxR) {
      dx = (dx / dist) * maxR;
      dy = (dy / dist) * maxR;
    }
    footJoyKnob.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    game.setJoystick(dx / maxR, -dy / maxR);
  };

  const resetJoy = () => {
    joyPointerId = null;
    footJoyKnob.style.transform = 'translate3d(0, 0, 0)';
    game.setJoystick(0, 0);
  };

  footJoyBase.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    joyPointerId = e.pointerId;
    try {
      footJoyBase.setPointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    updateJoy(e.clientX, e.clientY);
  });

  footJoyBase.addEventListener('pointermove', (e) => {
    if (joyPointerId !== e.pointerId) return;
    e.preventDefault();
    updateJoy(e.clientX, e.clientY);
  });

  const endJoy = (e: PointerEvent) => {
    if (joyPointerId === e.pointerId) resetJoy();
  };
  footJoyBase.addEventListener('pointerup', endJoy);
  footJoyBase.addEventListener('pointercancel', endJoy);
  footJoyBase.addEventListener('lostpointercapture', endJoy);
})();

game.init().catch((err) => {
  console.error('[PlayCanvasCarGame] Init failed:', err);
});
