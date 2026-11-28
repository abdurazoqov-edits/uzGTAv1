/**
 * Real-World Hybrid WebAudio Engine with Dedicated Custom Sound Folders (`sounds/`):
 *
 * Custom user audio folders (auto-synced to `public/sounds/manifest.json` by `tools/sync-models.mjs`):
 *  - sounds/hit/               -> Punch / kick impact sound when hitting someone
 *  - sounds/fall/              -> Body knockdown / falling to the ground sound
 *  - sounds/npc_voice/         -> NPC voice / shout / angry reaction when hit or fighting back
 *  - sounds/car_enter/         -> Entering a car (door / ignition) sound
 *  - sounds/car_crash/         -> Car-to-car collision crash sound ONLY
 *  - sounds/engine_malibu/     -> Malibu engine loop
 *  - sounds/engine_gentra/     -> Gentra engine loop
 *  - sounds/engine_cobalt/     -> Cobalt engine loop
 *  - sounds/engine_other_cars/ -> Matiz, Damas & all other cars engine loop
 *
 * Every category seamlessly falls back to bundled real recordings / rich WebAudio synthesis
 * whenever its folder is empty, and automatically switches to the user's audio files the moment
 * any .mp3 / .wav / .ogg / .m4a file is placed in that folder!
 */
export type EngineSoundProfile = 'malibu' | 'gentra' | 'cobalt' | 'other';

export type CustomSfxCategory = 'hit' | 'fall' | 'npc_voice' | 'car_enter' | 'car_crash';

interface SoundManifestEntry {
  fileName: string;
  url: string;
}

interface SoundsManifest {
  version?: number;
  categories?: Record<string, SoundManifestEntry[]>;
}

interface EngineBank {
  src: AudioBufferSourceNode;
  filter: BiquadFilterNode;
  gain: GainNode;
}

export interface WorldAudioState {
  inCar: boolean;
  rpmNorm: number;
  throttle: number;
  driftAmount: number;
  nitroActive: boolean;
  waterProximity: number;   // 0..1 (1 = right next to river/lake)
  trafficProximity: number; // 0..1 (1 = right next to passing AI car)
  engineProfile?: EngineSoundProfile;
}

const ENGINE_PROFILES: EngineSoundProfile[] = ['malibu', 'gentra', 'cobalt', 'other'];
const ENGINE_FOLDER_MAP: Record<EngineSoundProfile, string> = {
  malibu: 'engine_malibu',
  gentra: 'engine_gentra',
  cobalt: 'engine_cobalt',
  other: 'engine_other_cars',
};
const SFX_CATEGORIES: CustomSfxCategory[] = ['hit', 'fall', 'npc_voice', 'car_enter', 'car_crash'];

export class CarAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;

  // 4 dedicated real/custom engine banks (Malibu, Gentra, Cobalt, Other cars)
  private engineBanks: Partial<Record<EngineSoundProfile, EngineBank>> = {};

  // Custom SFX audio pools loaded from sounds/<category>/
  private customSfx: Record<CustomSfxCategory, AudioBuffer[]> = {
    hit: [],
    fall: [],
    npc_voice: [],
    car_enter: [],
    car_crash: [],
  };
  private lastSfxIdx: Partial<Record<CustomSfxCategory, number>> = {};

  private riverSrc: AudioBufferSourceNode | null = null;
  private riverGain: GainNode | null = null;
  private hasRealRiver = false;

  private natureSrc: AudioBufferSourceNode | null = null;
  private natureGain: GainNode | null = null;

  // Fallback & accent layers (procedural engine sub, city bed, traffic rush, drift, nitro)
  private engineOscA: OscillatorNode | null = null;
  private engineOscB: OscillatorNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;

  private noiseBuffer: AudioBuffer | null = null;
  private driftNoise: AudioBufferSourceNode | null = null;
  private driftFilter: BiquadFilterNode | null = null;
  private driftGain: GainNode | null = null;

  private nitroOsc: OscillatorNode | null = null;
  private nitroNoise: AudioBufferSourceNode | null = null;
  private nitroGain: GainNode | null = null;

  private cityNoise: AudioBufferSourceNode | null = null;
  private cityFilter: BiquadFilterNode | null = null;
  private cityGain: GainNode | null = null;

  private riverFallbackNoise: AudioBufferSourceNode | null = null;
  private riverFallbackGain: GainNode | null = null;

  private initialized = false;
  private realSamplesRequested = false;
  public muted = false;

  public unlock(): void {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      if (!this.realSamplesRequested) {
        this.loadRealAudioSamples();
      }
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.48;
      master.connect(ctx.destination);
      this.masterGain = master;

      // Shared white/pinkish noise buffer (2s)
      const noiseLen = Math.floor(ctx.sampleRate * 2.0);
      const noiseBuf = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
      const ch = noiseBuf.getChannelData(0);
      let b0 = 0;
      for (let i = 0; i < noiseLen; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.92 * b0 + w * 0.25;
        ch[i] = Math.max(-1, Math.min(1, w * 0.65 + b0 * 0.35));
      }
      this.noiseBuffer = noiseBuf;

      // 1. Procedural Engine Sub / Fallback
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 240;
      filter.Q.value = 1.8;

      const engGain = ctx.createGain();
      engGain.gain.value = 0.0;

      const oscA = ctx.createOscillator();
      oscA.type = 'sawtooth';
      oscA.frequency.value = 50;

      const oscB = ctx.createOscillator();
      oscB.type = 'triangle';
      oscB.frequency.value = 100;

      oscA.connect(filter);
      oscB.connect(filter);
      filter.connect(engGain);
      engGain.connect(master);
      oscA.start();
      oscB.start();

      this.engineOscA = oscA;
      this.engineOscB = oscB;
      this.engineFilter = filter;
      this.engineGain = engGain;

      // 2. Tire Drift Screech
      const driftSrc = ctx.createBufferSource();
      driftSrc.buffer = noiseBuf;
      driftSrc.loop = true;
      const dFilter = ctx.createBiquadFilter();
      dFilter.type = 'bandpass';
      dFilter.frequency.value = 1480;
      dFilter.Q.value = 4.6;
      const dGain = ctx.createGain();
      dGain.gain.value = 0;
      driftSrc.connect(dFilter);
      dFilter.connect(dGain);
      dGain.connect(master);
      driftSrc.start();
      this.driftNoise = driftSrc;
      this.driftFilter = dFilter;
      this.driftGain = dGain;

      // 3. Nitro Afterburner Roar + Turbo Spool
      const nGain = ctx.createGain();
      nGain.gain.value = 0;
      nGain.connect(master);

      const nOsc = ctx.createOscillator();
      nOsc.type = 'sine';
      nOsc.frequency.value = 460;
      const nOscGain = ctx.createGain();
      nOscGain.gain.value = 0.25;
      nOsc.connect(nOscGain);
      nOscGain.connect(nGain);
      nOsc.start();

      const nNoise = ctx.createBufferSource();
      nNoise.buffer = noiseBuf;
      nNoise.loop = true;
      const nFilt = ctx.createBiquadFilter();
      nFilt.type = 'bandpass';
      nFilt.frequency.value = 520;
      nFilt.Q.value = 0.8;
      nNoise.connect(nFilt);
      nFilt.connect(nGain);
      nNoise.start();

      this.nitroOsc = nOsc;
      this.nitroNoise = nNoise;
      this.nitroGain = nGain;

      // 4. City Street Ambience + Passing Traffic Rush
      const cSrc = ctx.createBufferSource();
      cSrc.buffer = noiseBuf;
      cSrc.loop = true;
      const cFilt = ctx.createBiquadFilter();
      cFilt.type = 'lowpass';
      cFilt.frequency.value = 260;
      cFilt.Q.value = 0.7;
      const cGain = ctx.createGain();
      cGain.gain.value = 0.04;
      cSrc.connect(cFilt);
      cFilt.connect(cGain);
      cGain.connect(master);
      cSrc.start();
      this.cityNoise = cSrc;
      this.cityFilter = cFilt;
      this.cityGain = cGain;

      // 5. Flowing River Fallback
      const rSrc = ctx.createBufferSource();
      rSrc.buffer = noiseBuf;
      rSrc.loop = true;
      const rFilt = ctx.createBiquadFilter();
      rFilt.type = 'bandpass';
      rFilt.frequency.value = 680;
      rFilt.Q.value = 0.6;
      const rGain = ctx.createGain();
      rGain.gain.value = 0;
      rSrc.connect(rFilt);
      rFilt.connect(rGain);
      rGain.connect(master);
      rSrc.start();
      this.riverFallbackNoise = rSrc;
      this.riverFallbackGain = rGain;

      this.initialized = true;
      this.loadRealAudioSamples();
    } catch {
      // Audio unavailable
    }
  }

  private async decodeUrl(url: string): Promise<AudioBuffer | null> {
    if (!this.ctx) return null;
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const arr = await res.arrayBuffer();
      return await this.ctx.decodeAudioData(arr);
    } catch {
      return null;
    }
  }

  private async fetchSoundsManifest(): Promise<SoundsManifest | null> {
    try {
      const res = await fetch('./sounds/manifest.json', { cache: 'no-cache' });
      if (!res.ok) return null;
      return (await res.json()) as SoundsManifest;
    } catch {
      return null;
    }
  }

  private mountEngineBank(buf: AudioBuffer | null, initCutoff: number): EngineBank | null {
    if (!buf || !this.ctx || !this.masterGain) return null;
    try {
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const filt = this.ctx.createBiquadFilter();
      filt.type = 'lowpass';
      filt.frequency.value = initCutoff;
      const g = this.ctx.createGain();
      g.gain.value = 0.0;
      src.connect(filt);
      filt.connect(g);
      g.connect(this.masterGain);
      src.start(0);
      return { src, filter: filt, gain: g };
    } catch {
      return null;
    }
  }

  private async loadRealAudioSamples(): Promise<void> {
    if (this.realSamplesRequested || !this.ctx || !this.masterGain) return;
    this.realSamplesRequested = true;

    const [manifest, defaultSupercarBuf, defaultAmgBuf, fallbackEngBuf, riverBuf, natureBuf] = await Promise.all([
      this.fetchSoundsManifest(),
      this.decodeUrl('./assets/audio/engine_malibu_gentra.ogg'),
      this.decodeUrl('./assets/audio/engine_other_cars.ogg'),
      this.decodeUrl('./assets/audio/engine_real.ogg'),
      this.decodeUrl('./assets/audio/river_real.ogg'),
      this.decodeUrl('./assets/audio/nature_birds.ogg'),
    ]);

    if (!this.ctx || !this.masterGain) return;

    const cats = manifest?.categories || {};

    // Load custom per-car engine loops from sounds/engine_malibu/, engine_gentra/, engine_cobalt/, engine_other_cars/
    await Promise.all(
      ENGINE_PROFILES.map(async (profile) => {
        const folder = ENGINE_FOLDER_MAP[profile];
        const items = cats[folder] || [];
        let customBuf: AudioBuffer | null = null;
        for (const item of items) {
          customBuf = await this.decodeUrl(item.url);
          if (customBuf) break;
        }
        const defaultBuf =
          profile === 'malibu' || profile === 'gentra'
            ? defaultSupercarBuf || fallbackEngBuf
            : defaultAmgBuf || fallbackEngBuf;
        const chosen = customBuf || defaultBuf;
        const initCutoff = profile === 'malibu' || profile === 'gentra' ? 1150 : 950;
        const bank = this.mountEngineBank(chosen, initCutoff);
        if (bank) {
          this.engineBanks[profile] = bank;
        }
      })
    );

    // Load ALL custom one-shot SFX files placed in sounds/hit/, fall/, npc_voice/, car_enter/, car_crash/
    await Promise.all(
      SFX_CATEGORIES.map(async (cat) => {
        const items = cats[cat] || [];
        if (items.length === 0) return;
        const decoded = await Promise.all(items.map((item) => this.decodeUrl(item.url)));
        this.customSfx[cat] = decoded.filter((b): b is AudioBuffer => Boolean(b));
      })
    );

    // Real Recorded River Water Loop
    if (riverBuf) {
      try {
        const src = this.ctx.createBufferSource();
        src.buffer = riverBuf;
        src.loop = true;
        const g = this.ctx.createGain();
        g.gain.value = 0.0;
        src.connect(g);
        g.connect(this.masterGain);
        src.start();
        this.riverSrc = src;
        this.riverGain = g;
        this.hasRealRiver = true;
        if (this.riverFallbackGain) {
          this.riverFallbackGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.1);
        }
      } catch {
        this.hasRealRiver = false;
      }
    }

    // Real Recorded Nature & Birds Loop
    if (natureBuf) {
      try {
        const src = this.ctx.createBufferSource();
        src.buffer = natureBuf;
        src.loop = true;
        const g = this.ctx.createGain();
        g.gain.value = 0.16;
        src.connect(g);
        g.connect(this.masterGain);
        src.start();
        this.natureSrc = src;
        this.natureGain = g;
      } catch {
        // Ignore
      }
    }
  }

  /** Plays a random custom audio file from `sounds/<category>/` if the user placed any there. */
  private playCustomSfx(category: CustomSfxCategory, volume = 0.9, rateJitter = 0.04): boolean {
    if (!this.ctx || !this.masterGain || this.muted) return false;
    const pool = this.customSfx[category];
    if (!pool || pool.length === 0) return false;

    let idx = Math.floor(Math.random() * pool.length);
    if (pool.length > 1 && idx === this.lastSfxIdx[category]) {
      idx = (idx + 1) % pool.length;
    }
    this.lastSfxIdx[category] = idx;

    try {
      const src = this.ctx.createBufferSource();
      src.buffer = pool[idx];
      if (rateJitter > 0) {
        src.playbackRate.value = 1 + (Math.random() * 2 - 1) * rateJitter;
      }
      const g = this.ctx.createGain();
      g.gain.value = Math.max(0.05, Math.min(1.5, volume));
      src.connect(g);
      g.connect(this.masterGain);
      src.start();
      return true;
    } catch {
      return false;
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.48, this.ctx.currentTime, 0.04);
    }
  }

  public updateWorld(state: WorldAudioState): void {
    if (!this.initialized || !this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    const rpm = Math.max(0, Math.min(1, state.rpmNorm));
    const thr = Math.max(0, Math.min(1, state.throttle));
    const waterProx = Math.max(0, Math.min(1, state.waterProximity));
    const trafficProx = Math.max(0, Math.min(1, state.trafficProximity));

    // 1. Per-model Engine Bank Crossfade (Malibu, Gentra, Cobalt, Other cars)
    const activeProfile: EngineSoundProfile = state.engineProfile || 'other';
    const activeBank = this.engineBanks[activeProfile];
    const isSporty = activeProfile === 'malibu' || activeProfile === 'gentra';

    if (state.inCar) {
      for (const p of ENGINE_PROFILES) {
        const bank = this.engineBanks[p];
        if (!bank) continue;
        const isCurrent = p === activeProfile;
        const pSporty = p === 'malibu' || p === 'gentra';
        const rate = (pSporty ? 0.72 : 0.64) + rpm * (pSporty ? 1.38 : 1.24) + (state.nitroActive ? 0.28 : 0);
        const cutoff =
          (pSporty ? 820 : 640) + rpm * (pSporty ? 2900 : 2350) + thr * (pSporty ? 1100 : 920) + (state.nitroActive ? 900 : 0);
        const vol = isCurrent ? 0.22 + thr * 0.24 + rpm * 0.16 + (state.nitroActive ? 0.10 : 0) : 0.0;
        bank.src.playbackRate.setTargetAtTime(rate, now, 0.055);
        bank.filter.frequency.setTargetAtTime(cutoff, now, 0.055);
        bank.gain.gain.setTargetAtTime(vol, now, 0.065);
      }

      if (activeBank) {
        const subHz = (isSporty ? 48 : 42) + rpm * (isSporty ? 128 : 108);
        this.engineOscA?.frequency.setTargetAtTime(subHz, now, 0.05);
        this.engineOscB?.frequency.setTargetAtTime(subHz * 2.0, now, 0.05);
        this.engineFilter?.frequency.setTargetAtTime(160 + rpm * 280, now, 0.06);
        this.engineGain?.gain.setTargetAtTime(0.025 + thr * 0.032, now, 0.06);
      } else {
        const baseHz = (isSporty ? 54 : 46) + rpm * (isSporty ? 162 : 138) + (state.nitroActive ? 28 : 0);
        this.engineOscA?.frequency.setTargetAtTime(baseHz, now, 0.05);
        this.engineOscB?.frequency.setTargetAtTime(baseHz * 2.01, now, 0.05);
        this.engineFilter?.frequency.setTargetAtTime(220 + rpm * 960 + thr * 320, now, 0.05);
        this.engineGain?.gain.setTargetAtTime(0.08 + thr * 0.1 + rpm * 0.07, now, 0.06);
      }
    } else {
      for (const p of ENGINE_PROFILES) {
        this.engineBanks[p]?.gain.gain.setTargetAtTime(0.0, now, 0.12);
      }
      this.engineGain?.gain.setTargetAtTime(0.0, now, 0.12);
    }

    // 2. Tire Drift & Nitro Afterburner
    const driftVol = state.inCar ? Math.max(0, Math.min(1, state.driftAmount)) * 0.18 : 0;
    this.driftGain?.gain.setTargetAtTime(driftVol, now, 0.04);
    this.driftFilter?.frequency.setTargetAtTime(1280 + state.driftAmount * 680, now, 0.05);

    this.nitroGain?.gain.setTargetAtTime(state.inCar && state.nitroActive ? 0.22 : 0, now, 0.06);
    this.nitroOsc?.frequency.setTargetAtTime(480 + rpm * 560, now, 0.06);

    // 3. Spatial Flowing River Water Sound
    const riverVol = waterProx * (state.inCar ? 0.24 : 0.44);
    if (this.hasRealRiver && this.riverGain) {
      this.riverGain.gain.setTargetAtTime(riverVol, now, 0.12);
    } else if (this.riverFallbackGain) {
      this.riverFallbackGain.gain.setTargetAtTime(riverVol * 0.35, now, 0.12);
    }

    // 4. Outdoor Nature & Birds Ambience
    if (this.natureGain) {
      this.natureGain.gain.setTargetAtTime(state.inCar ? 0.09 : 0.24, now, 0.2);
    }

    // 5. City Street Ambience + Passing Traffic Rush
    const cityBase = state.inCar ? 0.032 : 0.055;
    const trafficBoost = trafficProx * 0.14;
    this.cityGain?.gain.setTargetAtTime(cityBase + trafficBoost, now, 0.08);
    this.cityFilter?.frequency.setTargetAtTime(220 + trafficProx * 560, now, 0.08);
  }

  public playHorn(): void {
    this.unlock();
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.28, now + 0.025);
    gain.gain.setValueAtTime(0.25, now + 0.24);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
    gain.connect(this.masterGain);

    for (const freq of [392, 493.88]) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = freq;
      const filt = this.ctx.createBiquadFilter();
      filt.type = 'lowpass';
      filt.frequency.value = 1650;
      osc.connect(filt);
      filt.connect(gain);
      osc.start(now);
      osc.stop(now + 0.37);
    }
  }

  /** Entering a car (`sounds/car_enter/` if user provided audio, else realistic door close + ignition click!) */
  public playCarEnter(): void {
    this.unlock();
    if (this.playCustomSfx('car_enter', 0.95, 0.02)) return;
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;

    // 1. Solid car door shut thud
    const thud = this.ctx.createOscillator();
    thud.type = 'triangle';
    thud.frequency.setValueAtTime(112, now);
    thud.frequency.exponentialRampToValueAtTime(34, now + 0.14);
    const tGain = this.ctx.createGain();
    tGain.gain.setValueAtTime(0.52, now);
    tGain.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
    thud.connect(tGain);
    tGain.connect(this.masterGain);
    thud.start(now);
    thud.stop(now + 0.18);

    // 2. Metallic latch click
    if (this.noiseBuffer) {
      const click = this.ctx.createBufferSource();
      click.buffer = this.noiseBuffer;
      const hp = this.ctx.createBiquadFilter();
      hp.type = 'bandpass';
      hp.frequency.setValueAtTime(1650, now);
      hp.Q.value = 2.2;
      const cGain = this.ctx.createGain();
      cGain.gain.setValueAtTime(0.28, now);
      cGain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
      click.connect(hp);
      hp.connect(cGain);
      cGain.connect(this.masterGain);
      click.start(now);
      click.stop(now + 0.07);
    }

    // 3. Soft starter ignition turn-over purr
    const ign = this.ctx.createOscillator();
    ign.type = 'sawtooth';
    ign.frequency.setValueAtTime(58, now + 0.14);
    ign.frequency.exponentialRampToValueAtTime(118, now + 0.36);
    const iFilt = this.ctx.createBiquadFilter();
    iFilt.type = 'lowpass';
    iFilt.frequency.value = 340;
    const iGain = this.ctx.createGain();
    iGain.gain.setValueAtTime(0.001, now + 0.14);
    iGain.gain.linearRampToValueAtTime(0.18, now + 0.21);
    iGain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
    ign.connect(iFilt);
    iFilt.connect(iGain);
    iGain.connect(this.masterGain);
    ign.start(now + 0.14);
    ign.stop(now + 0.44);
  }

  /** Fast air whoosh when swinging a punch */
  public playPunchSwing(): void {
    this.unlock();
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.setValueAtTime(420, now);
    filt.frequency.exponentialRampToValueAtTime(1400, now + 0.07);
    filt.frequency.exponentialRampToValueAtTime(280, now + 0.16);
    filt.Q.value = 1.6;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.26, now + 0.045);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
    src.connect(filt);
    filt.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.18);
  }

  /** Punch impact (`sounds/hit/` if user provided audio, else visceral punch thud + slap!) */
  public playPunchHit(): void {
    this.unlock();
    if (this.playCustomSfx('hit', 1.0, 0.05)) return;
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(165, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.13);
    const thudGain = this.ctx.createGain();
    thudGain.gain.setValueAtTime(0.75, now);
    thudGain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(thudGain);
    thudGain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.17);

    if (this.noiseBuffer) {
      const slap = this.ctx.createBufferSource();
      slap.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1250, now);
      bp.Q.value = 0.9;
      const sGain = this.ctx.createGain();
      sGain.gain.setValueAtTime(0.55, now);
      sGain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);
      slap.connect(bp);
      bp.connect(sGain);
      sGain.connect(this.masterGain);
      slap.start(now);
      slap.stop(now + 0.095);
    }
  }

  /** Body falling to the ground (`sounds/fall/` if user provided audio, else heavy ground-fall thud!) */
  public playNpcFall(): void {
    this.unlock();
    if (this.playCustomSfx('fall', 0.95, 0.04)) return;
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime + 0.05;

    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(98, now);
    osc.frequency.exponentialRampToValueAtTime(28, now + 0.24);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.68, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.30);

    if (this.noiseBuffer) {
      const n = this.ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(480, now);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.45, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
      n.connect(lp);
      lp.connect(ng);
      ng.connect(this.masterGain);
      n.start(now);
      n.stop(now + 0.24);
    }
  }

  /** NPC voice / shout / angry reaction (`sounds/npc_voice/` if user provided audio, else vocal grunt!) */
  public playNpcVoice(pitchScale = 1.0): void {
    this.unlock();
    if (this.playCustomSfx('npc_voice', 1.0, 0.04)) return;
    this.playHumanGrunt(pitchScale);
  }

  /** Realistic formant-filtered human vocal reaction grunt/groan ("UGH! / AY!") */
  public playHumanGrunt(pitchScale = 1.0): void {
    this.unlock();
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime + 0.03;

    const src = this.ctx.createOscillator();
    src.type = 'sawtooth';
    const baseF0 = (128 + Math.random() * 34) * pitchScale;
    src.frequency.setValueAtTime(baseF0 * 1.18, now);
    src.frequency.exponentialRampToValueAtTime(baseF0 * 0.72, now + 0.24);

    const f1 = this.ctx.createBiquadFilter();
    f1.type = 'bandpass';
    f1.frequency.setValueAtTime(640 * Math.sqrt(pitchScale), now);
    f1.Q.value = 4.5;

    const f2 = this.ctx.createBiquadFilter();
    f2.type = 'bandpass';
    f2.frequency.setValueAtTime(1220 * Math.sqrt(pitchScale), now);
    f2.Q.value = 5.5;

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.001, now);
    env.gain.linearRampToValueAtTime(0.42, now + 0.03);
    env.gain.exponentialRampToValueAtTime(0.001, now + 0.26);

    src.connect(f1);
    src.connect(f2);
    f1.connect(env);
    f2.connect(env);
    env.connect(this.masterGain);

    src.start(now);
    src.stop(now + 0.28);
  }

  /**
   * Car-to-Car collision crash ONLY (`sounds/car_crash/` if user provided audio, else procedural crash!).
   * Wall/building bumps call `playCarCrash()` instead so `sounds/car_crash/` ONLY plays on car collisions!
   */
  public playCarToCarCrash(intensity = 0.7): void {
    this.unlock();
    const mag = Math.max(0.35, Math.min(1.15, 0.55 + intensity * 0.6));
    if (this.playCustomSfx('car_crash', mag, 0.04)) return;
    this.playCarCrash(intensity);
  }

  /** Procedural obstacle/wall collision crash (metal crunch + chassis boom + glass) */
  public playCarCrash(intensity = 0.7): void {
    this.unlock();
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const mag = Math.max(0.2, Math.min(1.0, intensity));

    const boom = this.ctx.createOscillator();
    boom.type = 'triangle';
    boom.frequency.setValueAtTime(118 + mag * 42, now);
    boom.frequency.exponentialRampToValueAtTime(28, now + 0.28);
    const boomGain = this.ctx.createGain();
    boomGain.gain.setValueAtTime(0.68 * mag, now);
    boomGain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
    boom.connect(boomGain);
    boomGain.connect(this.masterGain);
    boom.start(now);
    boom.stop(now + 0.34);

    if (this.noiseBuffer) {
      const crunch = this.ctx.createBufferSource();
      crunch.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(680 + mag * 460, now);
      bp.frequency.exponentialRampToValueAtTime(240, now + 0.38);
      bp.Q.value = 1.25;
      const cGain = this.ctx.createGain();
      cGain.gain.setValueAtTime(0.75 * mag, now);
      cGain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
      crunch.connect(bp);
      bp.connect(cGain);
      cGain.connect(this.masterGain);
      crunch.start(now);
      crunch.stop(now + 0.44);

      if (mag > 0.42) {
        const glass = this.ctx.createBufferSource();
        glass.buffer = this.noiseBuffer;
        const hp = this.ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.setValueAtTime(2800, now + 0.02);
        const gGain = this.ctx.createGain();
        gGain.gain.setValueAtTime(0.001, now);
        gGain.gain.linearRampToValueAtTime(0.32 * mag, now + 0.035);
        gGain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
        glass.connect(hp);
        hp.connect(gGain);
        gGain.connect(this.masterGain);
        glass.start(now);
        glass.stop(now + 0.36);
      }
    }
  }

  /** Heavy martial-arts kick impact (`sounds/hit/` if user provided audio, else deep chest thud) */
  public playKickHit(): void {
    this.unlock();
    if (this.playCustomSfx('hit', 1.08, 0.06)) return;
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(132, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.18);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.88, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.21);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.22);

    if (this.noiseBuffer) {
      const n = this.ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(860, now);
      bp.Q.value = 0.8;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.62, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
      n.connect(bp);
      bp.connect(ng);
      ng.connect(this.masterGain);
      n.start(now);
      n.stop(now + 0.13);
    }
  }

  /** Fast dodge-roll whoosh & jacket scuffle */
  public playDodgeRoll(): void {
    this.unlock();
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(340, now);
    bp.frequency.exponentialRampToValueAtTime(920, now + 0.14);
    bp.frequency.exponentialRampToValueAtTime(240, now + 0.34);
    bp.Q.value = 1.2;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.32, now + 0.08);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.38);
  }

  /** Subtle crisp interact/repair confirmation tone */
  public playInteract(): void {
    this.unlock();
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.setValueAtTime(760, now + 0.07);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.18, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.21);
  }

  public dispose(): void {
    try {
      for (const p of ENGINE_PROFILES) {
        this.engineBanks[p]?.src.stop();
      }
      this.riverSrc?.stop();
      this.natureSrc?.stop();
      this.engineOscA?.stop();
      this.engineOscB?.stop();
      this.driftNoise?.stop();
      this.nitroOsc?.stop();
      this.nitroNoise?.stop();
      this.cityNoise?.stop();
      this.riverFallbackNoise?.stop();
      this.ctx?.close();
    } catch {
      // Ignore
    }
  }
}
