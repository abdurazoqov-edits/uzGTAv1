import * as pc from 'playcanvas';
import { CarAudioEngine } from './audio';
import {
  applyBoneCharAngles,
  buildRealisticHumanEntity,
  computeFreshEntityBounds,
  getSharedRpmHumanGlb,
  HumanoidRig,
  instantiateNormalizedHumanGlb,
} from './character';
import { OpenWorldHandle, WorldBench } from './world';

const DRIVER_OUTFITS: Array<{
  top: [number, number, number];
  bottom: [number, number, number];
  shoes: [number, number, number];
  hair: [number, number, number];
}> = [
  { top: [0.88, 0.92, 0.98], bottom: [0.32, 0.40, 0.56], shoes: [0.95, 0.95, 0.96], hair: [0.22, 0.18, 0.14] },
  { top: [0.26, 0.30, 0.38], bottom: [0.28, 0.32, 0.40], shoes: [0.94, 0.94, 0.96], hair: [0.12, 0.10, 0.09] },
  { top: [0.34, 0.64, 0.48], bottom: [0.56, 0.50, 0.42], shoes: [0.92, 0.90, 0.86], hair: [0.38, 0.28, 0.18] },
  { top: [0.76, 0.28, 0.26], bottom: [0.20, 0.24, 0.34], shoes: [0.92, 0.92, 0.94], hair: [0.15, 0.11, 0.08] },
  { top: [0.84, 0.66, 0.26], bottom: [0.24, 0.26, 0.32], shoes: [0.22, 0.22, 0.24], hair: [0.28, 0.20, 0.13] },
  { top: [0.26, 0.50, 0.78], bottom: [0.18, 0.22, 0.28], shoes: [0.94, 0.94, 0.95], hair: [0.10, 0.08, 0.08] },
];

/**
 * Seats a realistic driver STRICTLY INSIDE the car cabin behind the windshield!
 */
export function createSeatedDriverEntity(
  app: pc.Application,
  seed: number,
  carWidth: number,
  carHeight: number,
  carLength: number,
  carName: string,
  rpmContainer?: pc.ContainerResource | null
): pc.Entity {
  const tint = DRIVER_OUTFITS[seed % DRIVER_OUTFITS.length];
  const holder = new pc.Entity(`TrafficDriver_${seed}`);
  const driverScaleHeight = Math.max(1.20, Math.min(1.44, carHeight * 0.84));

  let modelEntity: pc.Entity;
  let rig: HumanoidRig;

  if (rpmContainer) {
    const built = instantiateNormalizedHumanGlb(app, rpmContainer, driverScaleHeight, false, tint);
    modelEntity = built.wrapper;
    rig = built.rig;
  } else {
    const fallback = buildRealisticHumanEntity(
      {
        skin: [0.85, 0.67, 0.54],
        hair: tint.hair,
        jacket: tint.top,
        shirt: [0.94, 0.95, 0.96],
        pants: tint.bottom,
        shoes: tint.shoes,
        heightScale: driverScaleHeight / 1.76,
      },
      false
    );
    modelEntity = fallback.entity;
    rig = fallback.rig;
  }

  applyBoneCharAngles(rig.leftUpLeg, 88, 0, 0);
  applyBoneCharAngles(rig.rightUpLeg, 88, 0, 0);
  applyBoneCharAngles(rig.leftLeg, -88, 0, 0);
  applyBoneCharAngles(rig.rightLeg, -88, 0, 0);
  applyBoneCharAngles(rig.leftArm, 56, -10, rig.leftArmDropDeg);
  applyBoneCharAngles(rig.rightArm, 56, 10, -rig.rightArmDropDeg);
  applyBoneCharAngles(rig.leftForeArm, 24, 0, 0);
  applyBoneCharAngles(rig.rightForeArm, 24, 0, 0);
  applyBoneCharAngles(rig.spine, -6, 0, 0);

  app.root.addChild(modelEntity);
  modelEntity.getWorldTransform();
  let headTopY = driverScaleHeight;
  if (rig.head) {
    headTopY = rig.head.node.getPosition().y + 0.22 * (driverScaleHeight / 1.76);
  } else {
    const b = computeFreshEntityBounds(modelEntity);
    if (b) {
      const top = b.center.y + b.halfExtents.y;
      if (top > 0.4) headTopY = top;
    }
  }
  app.root.removeChild(modelEntity);

  const isVan = /damas/i.test(carName);
  const desiredHeadTopY = Math.max(0.90, carHeight * (isVan ? 0.76 : 0.72));
  const seatX = -Math.min(0.40, carWidth * 0.21);
  const seatY = desiredHeadTopY - headTopY;
  const seatZ = isVan ? -carLength * 0.20 : 0.04;

  holder.setLocalPosition(seatX, seatY, seatZ);
  holder.addChild(modelEntity);
  return holder;
}

// ============================================================================
// City People System (`people1.glb`, `people2.glb`, `people3.glb`, ...)
// Same animation & armature pipeline as main PlayableCharacter!
//  • Walk around the city (Start Plaza, Tashkent Tower, Registon, Riverfront)
//  • Sit naturally on wooden park benches (`skameka`)
//  • Swim in the flowing mountain-to-mountain river & Bay View Lake (`daryo`)
//  • When hit by the player: Fall down -> Lie on ground -> Get back up ->
//    Chase & beat up the player with Punch/Kick combos!
// ============================================================================
type NpcAnimKey =
  | 'idle'
  | 'walk'
  | 'run'
  | 'punchLeft'
  | 'punchRight'
  | 'kickLeft'
  | 'kickRight'
  | 'hit'
  | 'death'
  | 'wave';

type NpcRole = 'walker' | 'sitter' | 'swimmer';
type NpcAiState = 'routine' | 'knocked_down' | 'getting_up' | 'stagger' | 'aggro_chase' | 'aggro_attack';

interface CityPerson {
  id: number;
  role: NpcRole;
  root: pc.Entity;
  modelHolder: pc.Entity;
  rig: HumanoidRig;
  animComp: pc.AnimComponent | null;
  usesEmbeddedAnim: boolean;
  animNames: Partial<Record<NpcAnimKey, string>>;
  currentClip: string;

  x: number;
  y: number;
  z: number;
  yaw: number;
  walkSpeed: number;
  gaitPhase: number;
  voicePitch: number;

  // Routine data
  waypoints: Array<{ x: number; z: number }>;
  wpIdx: number;
  pauseTimer: number;
  bench?: WorldBench;
  benchSeatOffsetX?: number;

  // Combat / reaction AI
  aiState: NpcAiState;
  stateTimer: number;
  knockVx: number;
  knockVz: number;
  aggroHitsTaken: number;
  attackCooldown: number;
  attackCycle: number;
  attackHitDelivered: boolean;
  aggroMemoryTimer: number;
  fallTiltDeg: number;
}

const CITY_WALK_ROUTES: Array<Array<{ x: number; z: number }>> = [
  // 0: Start Plaza / Shoreline Blvd West Sidewalk (immediately visible!)
  [
    { x: -11.5, z: 72 },
    { x: -11.5, z: 46 },
    { x: -24.0, z: 42 },
    { x: -24.0, z: 72 },
  ],
  // 1: Start Plaza / Shoreline Blvd East Sidewalk
  [
    { x: 11.5, z: 70 },
    { x: 11.5, z: 45 },
    { x: 24.0, z: 45 },
    { x: 24.0, z: 70 },
  ],
  // 2: Tashkent TV Tower Central Plaza promenade
  [
    { x: -14, z: 20 },
    { x: 0, z: 14 },
    { x: 14, z: 22 },
    { x: 14, z: 38 },
    { x: -14, z: 38 },
  ],
  // 3: Registon Square Forecourt Promenade
  [
    { x: -144, z: -98 },
    { x: -102, z: -98 },
    { x: -102, z: -110 },
    { x: -144, z: -110 },
  ],
  // 4: Registon Esplanade & North Creek Walk
  [
    { x: -86, z: -94 },
    { x: -34, z: -90 },
    { x: -8, z: -90 },
    { x: -46, z: -96 },
  ],
  // 5: Riverfront South Promenade (near Stevens Creek Bridge)
  [
    { x: 6, z: -98 },
    { x: 42, z: -98 },
    { x: 96, z: -104 },
    { x: 42, z: -94 },
  ],
  // 6: Bay View Waterfront Boardwalk
  [
    { x: 158, z: 54 },
    { x: 158, z: -48 },
    { x: 150, z: -48 },
    { x: 150, z: 54 },
  ],
  // 7: Stan Courtyard & West Campus Walk
  [
    { x: -110, z: -26 },
    { x: -110, z: -72 },
    { x: -126, z: -72 },
    { x: -126, z: -26 },
  ],
];

const RIVER_SWIM_ROUTES: Array<Array<{ x: number; z: number }>> = [
  // River west of Stevens Creek Bridge (near Registon bend)
  [
    { x: -56, z: -164 },
    { x: -24, z: -136 },
    { x: 8, z: -126 },
    { x: -26, z: -139 },
  ],
  // River right under & east of Stevens Creek Bridge
  [
    { x: 26, z: -123 },
    { x: 68, z: -130 },
    { x: 108, z: -140 },
    { x: 64, z: -132 },
  ],
  // River east bend approaching Bay View
  [
    { x: 126, z: -142 },
    { x: 168, z: -145 },
    { x: 192, z: -136 },
    { x: 164, z: -143 },
  ],
  // Bay View Waterfront Lake
  [
    { x: 204, z: -18 },
    { x: 214, z: 24 },
    { x: 202, z: 46 },
    { x: 196, z: 8 },
  ],
];

function loadContainerUrl(app: pc.Application, url: string, name: string): Promise<pc.ContainerResource | null> {
  return new Promise((resolve) => {
    const asset = new pc.Asset(name, 'container', { url });
    asset.once('load', () => resolve((asset.resource as pc.ContainerResource | null) || null));
    asset.once('error', () => resolve(null));
    app.assets.add(asset);
    app.assets.load(asset);
  });
}

function bindEmbeddedCharacterAnimations(
  entity: pc.Entity,
  resource: pc.ContainerResource
): { animComp: pc.AnimComponent | null; animNames: Partial<Record<NpcAnimKey, string>>; usesEmbeddedAnim: boolean } {
  const animAssets = resource.animations || [];
  if (animAssets.length === 0) {
    return { animComp: null, animNames: {}, usesEmbeddedAnim: false };
  }
  try {
    entity.addComponent('anim', { activate: true, speed: 1.0 });
    const anim = entity.anim;
    if (!anim) return { animComp: null, animNames: {}, usesEmbeddedAnim: false };

    const getClipName = (a: pc.Asset): string => {
      const track = a.resource as pc.AnimTrack | null | undefined;
      const raw = (track && track.name) || a.name || '';
      return raw.replace(/^.*\|/, '').trim();
    };
    const findClip = (patterns: RegExp[]): pc.Asset | undefined => {
      for (const re of patterns) {
        const found = animAssets.find((a) => re.test(getClipName(a)));
        if (found) return found;
      }
      return undefined;
    };

    const idleAsset =
      findClip([/^idle_?neutral$/i, /^idle$/i, /^stand$/i, /^breathing_idle$/i]) ||
      findClip([/^walk$/i]) ||
      animAssets.find((a) => !/death|die|gun|shoot|hit/i.test(getClipName(a)));
    const walkAsset = findClip([/^walk$/i, /^walking$/i, /walk(?!_?back)/i]);
    const runAsset = findClip([/^run$/i, /^sprint$/i, /^jog$/i]);

    const entries: Array<{ key: NpcAnimKey; asset: pc.Asset | undefined; loop: boolean }> = [
      { key: 'idle', asset: idleAsset, loop: true },
      { key: 'walk', asset: walkAsset || runAsset || idleAsset, loop: true },
      { key: 'run', asset: runAsset || walkAsset || idleAsset, loop: true },
      { key: 'punchLeft', asset: findClip([/^punch_?left$/i, /left_?punch/i, /^punch$/i]), loop: false },
      { key: 'punchRight', asset: findClip([/^punch_?right$/i, /right_?punch/i, /^punch$/i]), loop: false },
      { key: 'kickLeft', asset: findClip([/^kick_?left$/i, /left_?kick/i, /^kick$/i]), loop: false },
      { key: 'kickRight', asset: findClip([/^kick_?right$/i, /right_?kick/i, /^kick$/i]), loop: false },
      { key: 'hit', asset: findClip([/^hit_?recieve/i, /^hit_?receive/i, /^hit$/i, /damage/i]), loop: false },
      { key: 'death', asset: findClip([/^death$/i, /^die$/i, /fall_?down/i, /knockdown/i]), loop: false },
      { key: 'wave', asset: findClip([/^wave$/i, /^interact$/i]), loop: false },
    ];

    const validEntries = entries.filter((e) => Boolean(e.asset?.resource));
    const states: Array<{ name: string; speed: number; loop?: boolean }> = [
      { name: 'START', speed: 1 },
      { name: 'ANY', speed: 1 },
      { name: 'END', speed: 1 },
    ];
    for (const e of validEntries) {
      states.push({ name: e.key, speed: 1, loop: e.loop });
    }

    const stateGraph = new pc.AnimStateGraph({
      layers: [
        {
          name: 'Base',
          states,
          transitions: [{ from: 'START', to: 'idle', defaultTransition: true }],
        },
      ],
      parameters: {},
    });

    anim.loadStateGraph(stateGraph);
    const animNames: Partial<Record<NpcAnimKey, string>> = {};
    for (const e of validEntries) {
      anim.assignAnimation(e.key, e.asset!.resource as pc.AnimTrack, 'Base', 1.0, e.loop);
      animNames[e.key] = e.key;
    }

    const usesEmbeddedAnim = Boolean(animNames.idle);
    if (usesEmbeddedAnim && anim.baseLayer) {
      anim.baseLayer.play('idle');
      anim.baseLayer.activeStateCurrentTime = 0;
    }
    return { animComp: anim, animNames, usesEmbeddedAnim };
  } catch {
    return { animComp: null, animNames: {}, usesEmbeddedAnim: false };
  }
}

function resetRigToRestPose(rig: HumanoidRig): void {
  const keys: Array<Exclude<keyof HumanoidRig, 'leftArmDropDeg' | 'rightArmDropDeg'>> = [
    'hips',
    'spine',
    'head',
    'leftUpLeg',
    'rightUpLeg',
    'leftLeg',
    'rightLeg',
    'leftArm',
    'rightArm',
    'leftForeArm',
    'rightForeArm',
  ];
  for (const k of keys) {
    const b = rig[k];
    if (!b) continue;
    b.node.setLocalRotation(b.baseQuat);
    b.node.setLocalPosition(b.basePos);
  }
}

export class CityPeopleManager {
  private readonly app: pc.Application;
  private readonly world: OpenWorldHandle;
  private readonly audio: CarAudioEngine;
  public readonly root: pc.Entity;
  private people: CityPerson[] = [];

  constructor(app: pc.Application, world: OpenWorldHandle, audio: CarAudioEngine) {
    this.app = app;
    this.world = world;
    this.audio = audio;
    this.root = new pc.Entity('CityPeopleRoot');
    this.app.root.addChild(this.root);
  }

  /**
   * Loads `people1.glb`, `people2.glb`, `people3.glb` (any `people*.glb` in `models/`).
   * If the user hasn't dropped `people*.glb` yet, seamlessly falls back to `character.glb`
   * (or `human_rpm.glb` with varied outfits) so the city is alive immediately!
   */
  public async spawnCityPeople(
    peopleUrls: Array<{ fileName: string; url: string }>,
    characterFallbackUrl: string | null,
    isMobile: boolean
  ): Promise<void> {
    const containers: Array<{ res: pc.ContainerResource; isCustomPeople: boolean }> = [];

    // 1. Load user-supplied people1.glb, people2.glb, people3.glb...
    if (peopleUrls.length > 0) {
      const loaded = await Promise.all(peopleUrls.map((p) => loadContainerUrl(this.app, p.url, p.fileName)));
      for (const res of loaded) {
        if (res) containers.push({ res, isCustomPeople: true });
      }
    }

    // 2. Fallback to character.glb (has exact same full animation set) or human_rpm.glb if no people*.glb yet
    if (containers.length === 0 && characterFallbackUrl) {
      const charRes = await loadContainerUrl(this.app, characterFallbackUrl, 'people_fallback_char.glb');
      if (charRes) containers.push({ res: charRes, isCustomPeople: false });
    }
    if (containers.length === 0) {
      const rpmRes = await getSharedRpmHumanGlb(this.app);
      if (rpmRes) containers.push({ res: rpmRes, isCustomPeople: false });
    }

    let idCounter = 0;

    const createPersonEntity = (
      role: NpcRole,
      x: number,
      y: number,
      z: number,
      yaw: number,
      seed: number,
      opts?: {
        waypoints?: Array<{ x: number; z: number }>;
        bench?: WorldBench;
        benchSeatOffsetX?: number;
      }
    ): CityPerson => {
      const pRoot = new pc.Entity(`CityPerson_${role}_${idCounter}`);
      const modelHolder = new pc.Entity('PersonModelHolder');
      pRoot.addChild(modelHolder);
      this.root.addChild(pRoot);

      const outfit = DRIVER_OUTFITS[seed % DRIVER_OUTFITS.length];
      let rig: HumanoidRig = { leftArmDropDeg: 0, rightArmDropDeg: 0 };
      let animComp: pc.AnimComponent | null = null;
      let animNames: Partial<Record<NpcAnimKey, string>> = {};
      let usesEmbeddedAnim = false;

      if (containers.length > 0) {
        const picked = containers[seed % containers.length];
        // Match main PlayableCharacter scale (1.52m skeleton span = ~1.72m head-to-toe)
        // Preserve original textures untouched for custom people1/2/3.glb; tint varied outfits for fallback copies
        const tint = picked.isCustomPeople ? undefined : outfit;
        const built = instantiateNormalizedHumanGlb(this.app, picked.res, 1.52, !isMobile, tint);
        modelHolder.addChild(built.wrapper);
        rig = built.rig;
        const bound = bindEmbeddedCharacterAnimations(built.entity, picked.res);
        animComp = bound.animComp;
        animNames = bound.animNames;
        usesEmbeddedAnim = bound.usesEmbeddedAnim;
      } else {
        const built = buildRealisticHumanEntity(
          {
            skin: [0.85, 0.67, 0.54],
            hair: outfit.hair,
            jacket: outfit.top,
            shirt: [0.95, 0.95, 0.96],
            pants: outfit.bottom,
            shoes: outfit.shoes,
            heightScale: 0.97,
          },
          !isMobile
        );
        modelHolder.addChild(built.entity);
        rig = built.rig;
      }

      pRoot.setLocalPosition(x, y, z);
      pRoot.setLocalEulerAngles(0, yaw, 0);

      const person: CityPerson = {
        id: idCounter++,
        role,
        root: pRoot,
        modelHolder,
        rig,
        animComp,
        usesEmbeddedAnim,
        animNames,
        currentClip: 'idle',
        x,
        y,
        z,
        yaw,
        walkSpeed: 1.55 + (seed % 4) * 0.22,
        gaitPhase: seed * 1.37,
        voicePitch: 0.88 + (seed % 5) * 0.08,
        waypoints: opts?.waypoints || [],
        wpIdx: seed % Math.max(1, (opts?.waypoints || []).length),
        pauseTimer: 0,
        bench: opts?.bench,
        benchSeatOffsetX: opts?.benchSeatOffsetX ?? 0,
        aiState: 'routine',
        stateTimer: 0,
        knockVx: 0,
        knockVz: 0,
        aggroHitsTaken: 0,
        attackCooldown: 0,
        attackCycle: seed,
        attackHitDelivered: false,
        aggroMemoryTimer: 0,
        fallTiltDeg: 0,
      };
      return person;
    };

    // A. City Walkers (spread across Start Plaza, Tashkent, Registon, Riverfront, Bay View)
    const walkerCount = isMobile ? 9 : 14;
    for (let i = 0; i < walkerCount; i++) {
      const route = CITY_WALK_ROUTES[i % CITY_WALK_ROUTES.length];
      const startIdx = Math.floor(i / CITY_WALK_ROUTES.length) % route.length;
      const p0 = route[startIdx];
      const p1 = route[(startIdx + 1) % route.length];
      const mix = 0.25 + ((i * 0.31) % 0.5);
      const sx = p0.x + (p1.x - p0.x) * mix;
      const sz = p0.z + (p1.z - p0.z) * mix;
      const sy = this.world.getTerrainHeight(sx, sz);
      const yaw = (Math.atan2(-(p1.x - p0.x), -(p1.z - p0.z)) * 180) / Math.PI;
      const person = createPersonEntity('walker', sx, sy, sz, yaw, i, { waypoints: route });
      person.wpIdx = (startIdx + 1) % route.length;
      this.people.push(person);
    }

    // B. Bench Sitters (`skamekada otirganlar`)
    const maxSitters = isMobile ? Math.min(6, this.world.benches.length) : Math.min(9, this.world.benches.length);
    for (let i = 0; i < maxSitters; i++) {
      const bench = this.world.benches[i];
      const rad = (bench.yawDeg * Math.PI) / 180;
      const fwdX = -Math.sin(rad);
      const fwdZ = -Math.cos(rad);
      const rightX = Math.cos(rad);
      const rightZ = -Math.sin(rad);
      const seatOffset = i % 2 === 0 ? -0.34 : 0.34;
      const sx = bench.x + rightX * seatOffset - fwdX * 0.04;
      const sz = bench.z + rightZ * seatOffset - fwdZ * 0.04;
      const person = createPersonEntity('sitter', sx, bench.y, sz, bench.yawDeg, walkerCount + i, {
        bench,
        benchSeatOffsetX: seatOffset,
      });
      this.people.push(person);
    }

    // C. River & Lake Swimmers (`daryoda chomilayotganlar`)
    const swimmerCount = isMobile ? 4 : 6;
    for (let i = 0; i < swimmerCount; i++) {
      const route = RIVER_SWIM_ROUTES[i % RIVER_SWIM_ROUTES.length];
      const startIdx = (i >= RIVER_SWIM_ROUTES.length ? 2 : 0) % route.length;
      const p0 = route[startIdx];
      const p1 = route[(startIdx + 1) % route.length];
      const sx = (p0.x + p1.x) * 0.5;
      const sz = (p0.z + p1.z) * 0.5;
      const yaw = (Math.atan2(-(p1.x - p0.x), -(p1.z - p0.z)) * 180) / Math.PI;
      const person = createPersonEntity('swimmer', sx, this.world.riverWaterY - 0.16, sz, yaw, walkerCount + maxSitters + i, {
        waypoints: route,
      });
      person.walkSpeed = 1.05 + (i % 3) * 0.18;
      person.wpIdx = (startIdx + 1) % route.length;
      this.people.push(person);
    }
  }

  public getPedestrianPositions(): Array<{ x: number; z: number }> {
    const out: Array<{ x: number; z: number }> = [];
    for (let i = 0; i < this.people.length; i++) {
      const p = this.people[i];
      if (p.role !== 'swimmer') {
        out.push({ x: p.x, z: p.z });
      }
    }
    return out;
  }

  private switchNpcClip(p: CityPerson, clip: NpcAnimKey, speed = 1.0, forceRestart = false): void {
    if (!p.usesEmbeddedAnim || !p.animComp || !p.animComp.baseLayer) return;
    if (!p.animComp.enabled) {
      resetRigToRestPose(p.rig);
      p.animComp.enabled = true;
    }
    const stateName = p.animNames[clip] || p.animNames.idle;
    if (!stateName) return;

    if (p.currentClip !== stateName || forceRestart) {
      p.currentClip = stateName;
      try {
        if (forceRestart) {
          p.animComp.baseLayer.transition(stateName, 0.05);
          p.animComp.baseLayer.activeStateCurrentTime = 0;
        } else {
          p.animComp.baseLayer.transition(stateName, 0.14);
        }
      } catch {
        // Ignore
      }
    }
    p.animComp.speed = speed;
  }

  /**
   * Called when the main player throws a Punch or Kick!
   * Finds nearby city person(s), plays `sounds/hit/` + `sounds/npc_voice/` + `sounds/fall/`,
   * knocks them down flat on the ground first, after which they get back up and beat up the player!
   */
  public handlePlayerMeleeAttack(
    playerX: number,
    playerZ: number,
    playerYawDeg: number,
    isKick: boolean
  ): boolean {
    const yawRad = (playerYawDeg * Math.PI) / 180;
    const fwdX = -Math.sin(yawRad);
    const fwdZ = -Math.cos(yawRad);

    let best: CityPerson | null = null;
    let bestDist = Infinity;

    for (let i = 0; i < this.people.length; i++) {
      const p = this.people[i];
      if (p.aiState === 'knocked_down') continue; // Already down on ground
      const dx = p.x - playerX;
      const dz = p.z - playerZ;
      const dist = Math.hypot(dx, dz);
      if (dist > 2.85) continue;

      const dot = dist > 0.05 ? (dx * fwdX + dz * fwdZ) / dist : 1;
      // Allow hitting anyone directly in front within 2.85m, or right next to player within 1.55m
      if (dot > 0.15 || dist < 1.55) {
        if (dist < bestDist) {
          bestDist = dist;
          best = p;
        }
      }
    }

    if (!best) return false;

    // 1. Play hit impact sound (`sounds/hit/`)
    if (isKick) {
      this.audio.playKickHit();
    } else {
      this.audio.playPunchHit();
    }

    // 2. Play NPC vocal reaction (`sounds/npc_voice/`)
    this.audio.playNpcVoice(best.voicePitch);

    // Direction away from player
    const dx = best.x - playerX;
    const dz = best.z - playerZ;
    const len = Math.hypot(dx, dz) || 1;
    const pushX = dx / len;
    const pushZ = dz / len;

    // Turn NPC to face the attacker
    best.yaw = (Math.atan2(pushX, pushZ) * 180) / Math.PI;
    best.aggroMemoryTimer = 26.0;

    // If sitting on bench, step slightly forward off bench before falling!
    if (best.role === 'sitter' && best.aiState === 'routine' && best.bench) {
      const brad = (best.bench.yawDeg * Math.PI) / 180;
      best.x += -Math.sin(brad) * 0.55;
      best.z += -Math.cos(brad) * 0.55;
      best.y = this.world.getTerrainHeight(best.x, best.z);
    }

    const wasRoutine = best.aiState === 'routine';
    best.aggroHitsTaken += 1;

    // First hit on a peaceful person ALWAYS knocks them flat down first, then they get up & fight back!
    // During an active fight, every 2nd hit or a heavy kick knocks them down again!
    if (wasRoutine || isKick || best.aggroHitsTaken % 2 === 1) {
      this.knockDownPerson(best, pushX * (isKick ? 5.2 : 3.8), pushZ * (isKick ? 5.2 : 3.8));
    } else {
      best.aiState = 'stagger';
      best.stateTimer = 0.42;
      best.knockVx = pushX * 2.2;
      best.knockVz = pushZ * 2.2;
      if (best.usesEmbeddedAnim && best.animNames.hit) {
        this.switchNpcClip(best, 'hit', 1.15, true);
      }
    }

    return true;
  }

  private knockDownPerson(p: CityPerson, pushVx: number, pushVz: number): void {
    p.aiState = 'knocked_down';
    p.stateTimer = 1.75; // Lie down for ~1.75s, then get back up & fight!
    p.knockVx = pushVx;
    p.knockVz = pushVz;
    p.attackHitDelivered = false;

    // Play fall-to-ground sound (`sounds/fall/`)
    this.audio.playNpcFall();

    if (p.usesEmbeddedAnim) {
      resetRigToRestPose(p.rig);
      if (p.animComp) p.animComp.enabled = true;
      p.modelHolder.setLocalPosition(0, 0, 0);
      p.modelHolder.setLocalEulerAngles(0, 0, 0);
      if (p.animNames.death) {
        this.switchNpcClip(p, 'death', 1.15, true);
      } else if (p.animNames.hit) {
        this.switchNpcClip(p, 'hit', 1.0, true);
      }
    }
  }

  /**
   * Handles player driving a car into a walking/standing city person safely.
   */
  public handleCarBump(carX: number, carZ: number, carVx: number, carVz: number, carRadius: number): void {
    const speed = Math.hypot(carVx, carVz);
    if (speed < 2.8) return;

    for (let i = 0; i < this.people.length; i++) {
      const p = this.people[i];
      if (p.role === 'swimmer' || p.aiState === 'knocked_down') continue;
      const dx = p.x - carX;
      const dz = p.z - carZ;
      const minD = carRadius + 0.55;
      const dSq = dx * dx + dz * dz;
      if (dSq < minD * minD && dSq > 0.0001) {
        const d = Math.sqrt(dSq);
        const nx = dx / d;
        const nz = dz / d;
        p.x = carX + nx * (minD + 0.35);
        p.z = carZ + nz * (minD + 0.35);
        p.aggroMemoryTimer = 22.0;
        this.audio.playNpcVoice(p.voicePitch);
        this.knockDownPerson(p, nx * Math.min(7.5, speed * 0.55), nz * Math.min(7.5, speed * 0.55));
      }
    }
  }

  private clampToWorld(x: number, z: number): { x: number; z: number } {
    const r = this.world.worldRadius - 4;
    let nx = Math.max(-r, Math.min(r, x));
    let nz = Math.max(-r, Math.min(r, z));
    const rad = 0.48;
    for (let i = 0; i < this.world.colliders.length; i++) {
      const b = this.world.colliders[i];
      if (nx + rad > b.minX && nx - rad < b.maxX && nz + rad > b.minZ && nz - rad < b.maxZ) {
        const pL = Math.abs(nx + rad - b.minX);
        const pR = Math.abs(b.maxX - (nx - rad));
        const pT = Math.abs(nz + rad - b.minZ);
        const pB = Math.abs(b.maxZ - (nz - rad));
        const m = Math.min(pL, pR, pT, pB);
        if (m === pL) nx = b.minX - rad;
        else if (m === pR) nx = b.maxX + rad;
        else if (m === pT) nz = b.minZ - rad;
        else nz = b.maxZ + rad;
      }
    }
    return { x: nx, z: nz };
  }

  public update(
    dt: number,
    elapsedSec: number,
    playerX: number,
    playerZ: number,
    playerOnFoot: boolean,
    onNpcHitPlayer: (npcX: number, npcZ: number, isKick: boolean) => void
  ): void {
    for (let i = 0; i < this.people.length; i++) {
      const p = this.people[i];
      if (p.attackCooldown > 0) p.attackCooldown = Math.max(0, p.attackCooldown - dt);

      // Apply knockback velocity decay
      if (Math.hypot(p.knockVx, p.knockVz) > 0.08) {
        const pos = this.clampToWorld(p.x + p.knockVx * dt, p.z + p.knockVz * dt);
        p.x = pos.x;
        p.z = pos.z;
        const damp = Math.exp(-6.5 * dt);
        p.knockVx *= damp;
        p.knockVz *= damp;
      }

      // =======================================================================
      // STATE 1: KNOCKED DOWN (lying flat on the ground!)
      // =======================================================================
      if (p.aiState === 'knocked_down') {
        p.stateTimer -= dt;
        p.y = this.world.getTerrainHeight(p.x, p.z);
        if (p.role === 'swimmer') {
          p.y = Math.max(p.y, this.world.riverWaterY - 0.25);
        }

        if (p.usesEmbeddedAnim && p.animNames.death && p.animComp?.baseLayer) {
          // Hold on final frame of Death clip once finished so they stay lying down!
          const layer = p.animComp.baseLayer;
          if (layer.activeStateProgress >= 0.94) {
            p.animComp.speed = 0;
          }
          p.modelHolder.setLocalPosition(0, 0, 0);
          p.modelHolder.setLocalEulerAngles(0, 0, 0);
        } else {
          // Procedural fallback: smoothly tip backward onto the ground
          p.fallTiltDeg = Math.min(86, p.fallTiltDeg + dt * 260);
          p.modelHolder.setLocalPosition(0, 0.14, 0);
          p.modelHolder.setLocalEulerAngles(-p.fallTiltDeg, 0, 0);
        }

        if (p.stateTimer <= 0) {
          // Now get back up and retaliate!
          p.aiState = 'getting_up';
          p.stateTimer = 0.65;
          this.audio.playNpcVoice(p.voicePitch * 0.94); // Angry shout as they stand up!
          if (p.usesEmbeddedAnim) {
            this.switchNpcClip(p, 'idle', 1.0, true);
          }
        }
        p.root.setLocalPosition(p.x, p.y, p.z);
        p.root.setLocalEulerAngles(0, p.yaw, 0);
        continue;
      }

      // =======================================================================
      // STATE 2: GETTING BACK UP (`qaytib ornidan turib`)
      // =======================================================================
      if (p.aiState === 'getting_up') {
        p.stateTimer -= dt;
        const frac = Math.max(0, Math.min(1, p.stateTimer / 0.65)); // 1 -> 0 as standing up
        p.y = this.world.getTerrainHeight(p.x, p.z);
        if (p.role === 'swimmer') {
          p.y = Math.max(p.y, this.world.riverWaterY - 0.16);
        }

        // Smooth rise pitch back to upright (0 deg)
        const riseDeg = (p.usesEmbeddedAnim && p.animNames.death ? 52 : p.fallTiltDeg) * frac;
        p.modelHolder.setLocalPosition(0, 0.10 * frac, 0);
        p.modelHolder.setLocalEulerAngles(-riseDeg, 0, 0);

        // Turn to face the player while getting up!
        const targetYaw = (Math.atan2(-(playerX - p.x), -(playerZ - p.z)) * 180) / Math.PI;
        const diff = ((targetYaw - p.yaw + 540) % 360) - 180;
        p.yaw += diff * Math.min(1, dt * 7);

        if (p.stateTimer <= 0) {
          p.fallTiltDeg = 0;
          p.modelHolder.setLocalPosition(0, 0, 0);
          p.modelHolder.setLocalEulerAngles(0, 0, 0);
          p.aiState = 'aggro_chase';
          p.attackCooldown = 0.25;
        }
        p.root.setLocalPosition(p.x, p.y, p.z);
        p.root.setLocalEulerAngles(0, p.yaw, 0);
        continue;
      }

      // =======================================================================
      // STATE 3: STAGGER (brief flinch when hit mid-fight)
      // =======================================================================
      if (p.aiState === 'stagger') {
        p.stateTimer -= dt;
        p.y = this.world.getTerrainHeight(p.x, p.z);
        p.modelHolder.setLocalPosition(0, 0, 0);
        p.modelHolder.setLocalEulerAngles(0, 0, 0);
        if (p.stateTimer <= 0) {
          p.aiState = 'aggro_chase';
        }
        p.root.setLocalPosition(p.x, p.y, p.z);
        p.root.setLocalEulerAngles(0, p.yaw, 0);
        continue;
      }

      // =======================================================================
      // STATE 4 & 5: AGGRO CHASE & ATTACK (`buni ham urib kaltaklab ketsin`!)
      // =======================================================================
      if (p.aiState === 'aggro_chase' || p.aiState === 'aggro_attack') {
        p.aggroMemoryTimer -= dt;
        const dx = playerX - p.x;
        const dz = playerZ - p.z;
        const dist = Math.hypot(dx, dz);

        // Give up if player escaped far away or drove off for a long time
        if (dist > 56 || (!playerOnFoot && dist > 26 && p.aggroMemoryTimer < 14) || p.aggroMemoryTimer <= 0) {
          p.aiState = 'routine';
          p.aggroHitsTaken = 0;
          p.modelHolder.setLocalPosition(0, 0, 0);
          p.modelHolder.setLocalEulerAngles(0, 0, 0);
          continue;
        }

        // Face player cleanly
        const targetYaw = (Math.atan2(-dx, -dz) * 180) / Math.PI;
        const diff = ((targetYaw - p.yaw + 540) % 360) - 180;
        p.yaw += diff * Math.min(1, dt * 11);

        if (p.aiState === 'aggro_attack') {
          p.stateTimer -= dt;
          const isKick = p.attackCycle % 3 === 2;
          // Deliver hit halfway through the swing!
          if (!p.attackHitDelivered && p.stateTimer <= 0.24) {
            p.attackHitDelivered = true;
            if (playerOnFoot && dist <= 2.25) {
              onNpcHitPlayer(p.x, p.z, isKick);
            }
          }
          if (!p.usesEmbeddedAnim) {
            const prog = 1 - Math.max(0, p.stateTimer / 0.48);
            const thrust = Math.sin(Math.min(1, prog * 1.25) * Math.PI);
            if (isKick) {
              applyBoneCharAngles(p.rig.rightUpLeg, 92 * thrust, 0, 0);
              applyBoneCharAngles(p.rig.rightLeg, -(1 - thrust) * 55, 0, 0);
              applyBoneCharAngles(p.rig.spine, 14 * thrust, -18 * thrust, 0);
            } else if (p.attackCycle % 2 === 0) {
              applyBoneCharAngles(p.rig.rightArm, 92 * thrust, 0, -p.rig.rightArmDropDeg);
              applyBoneCharAngles(p.rig.rightForeArm, 16 + (1 - thrust) * 50, 0, 0);
              applyBoneCharAngles(p.rig.spine, -8 * thrust, 28 * thrust, 0);
            } else {
              applyBoneCharAngles(p.rig.leftArm, 92 * thrust, 0, p.rig.leftArmDropDeg);
              applyBoneCharAngles(p.rig.leftForeArm, 16 + (1 - thrust) * 50, 0, 0);
              applyBoneCharAngles(p.rig.spine, -8 * thrust, -28 * thrust, 0);
            }
          }
          if (p.stateTimer <= 0) {
            p.aiState = 'aggro_chase';
            p.attackCooldown = 0.42;
          }
        } else {
          // Sprint after player!
          const attackRange = playerOnFoot ? 1.75 : 3.2;
          if (dist > attackRange) {
            const chaseSpeed = 5.35;
            const nx = dx / Math.max(0.01, dist);
            const nz = dz / Math.max(0.01, dist);
            const nextPos = this.clampToWorld(p.x + nx * chaseSpeed * dt, p.z + nz * chaseSpeed * dt);
            p.x = nextPos.x;
            p.z = nextPos.z;
            if (p.usesEmbeddedAnim) {
              this.switchNpcClip(p, 'run', 1.05, false);
            } else {
              this.animateProceduralGait(p, dt, chaseSpeed, true);
            }
          } else if (playerOnFoot && p.attackCooldown <= 0) {
            // Launch punch or kick!
            p.aiState = 'aggro_attack';
            p.stateTimer = 0.48;
            p.attackHitDelivered = false;
            p.attackCycle += 1;
            const isKick = p.attackCycle % 3 === 2;
            const clip: NpcAnimKey = isKick
              ? p.attackCycle % 2 === 0
                ? 'kickRight'
                : 'kickLeft'
              : p.attackCycle % 2 === 0
                ? 'punchRight'
                : 'punchLeft';
            if (p.usesEmbeddedAnim) {
              this.switchNpcClip(p, clip, 1.15, true);
            }
            this.audio.playPunchSwing();
          } else {
            if (p.usesEmbeddedAnim) {
              this.switchNpcClip(p, 'idle', 1.0, false);
            } else {
              this.animateProceduralGait(p, dt, 0, false);
            }
          }
        }

        p.y = this.world.getTerrainHeight(p.x, p.z);
        p.modelHolder.setLocalPosition(0, 0, 0);
        p.modelHolder.setLocalEulerAngles(0, 0, 0);
        p.root.setLocalPosition(p.x, p.y, p.z);
        p.root.setLocalEulerAngles(0, p.yaw, 0);
        continue;
      }

      // =======================================================================
      // ROUTINE BEHAVIOR: Sitter / Swimmer / City Walker
      // =======================================================================
      if (p.role === 'sitter' && p.bench) {
        this.updateSitterRoutine(p, dt, elapsedSec);
      } else if (p.role === 'swimmer') {
        this.updateSwimmerRoutine(p, dt, elapsedSec);
      } else {
        this.updateWalkerRoutine(p, dt);
      }

      p.root.setLocalPosition(p.x, p.y, p.z);
      p.root.setLocalEulerAngles(0, p.yaw, 0);
    }
  }

  private updateSitterRoutine(p: CityPerson, dt: number, elapsedSec: number): void {
    const bench = p.bench!;
    const rad = (bench.yawDeg * Math.PI) / 180;
    const fwdX = -Math.sin(rad);
    const fwdZ = -Math.cos(rad);
    const rightX = Math.cos(rad);
    const rightZ = -Math.sin(rad);
    const offX = p.benchSeatOffsetX ?? 0;
    const targetX = bench.x + rightX * offX - fwdX * 0.04;
    const targetZ = bench.z + rightZ * offX - fwdZ * 0.04;

    const dx = targetX - p.x;
    const dz = targetZ - p.z;
    const d = Math.hypot(dx, dz);

    // If returning after a fight, walk back to bench first!
    if (d > 0.35) {
      const spd = p.walkSpeed;
      p.x += (dx / d) * Math.min(d, spd * dt);
      p.z += (dz / d) * Math.min(d, spd * dt);
      p.y = this.world.getTerrainHeight(p.x, p.z);
      const tYaw = (Math.atan2(-dx, -dz) * 180) / Math.PI;
      const diff = ((tYaw - p.yaw + 540) % 360) - 180;
      p.yaw += diff * Math.min(1, dt * 8);
      p.modelHolder.setLocalPosition(0, 0, 0);
      p.modelHolder.setLocalEulerAngles(0, 0, 0);
      if (p.usesEmbeddedAnim) {
        this.switchNpcClip(p, 'walk', 0.9, false);
      } else {
        this.animateProceduralGait(p, dt, spd, false);
      }
      return;
    }

    // Seated comfortably on the wooden bench!
    p.x = targetX;
    p.z = targetZ;
    p.y = bench.y;
    p.yaw = bench.yawDeg;

    if (p.animComp && p.animComp.enabled) {
      p.animComp.enabled = false;
      resetRigToRestPose(p.rig);
    }

    // Lower hips onto bench slats and fold legs 90 deg naturally
    p.modelHolder.setLocalPosition(0, -0.34, 0.05);
    p.modelHolder.setLocalEulerAngles(0, 0, 0);

    const lookYaw = Math.sin(elapsedSec * 0.55 + p.id * 1.9) * 16;
    const breath = Math.sin(elapsedSec * 1.8 + p.id) * 1.6;
    applyBoneCharAngles(p.rig.leftUpLeg, 86, -4, 0);
    applyBoneCharAngles(p.rig.rightUpLeg, 86, 4, 0);
    applyBoneCharAngles(p.rig.leftLeg, -86, 0, 0);
    applyBoneCharAngles(p.rig.rightLeg, -86, 0, 0);
    applyBoneCharAngles(p.rig.leftArm, 28, -8, p.rig.leftArmDropDeg);
    applyBoneCharAngles(p.rig.rightArm, 28, 8, -p.rig.rightArmDropDeg);
    applyBoneCharAngles(p.rig.leftForeArm, 38, 0, 0);
    applyBoneCharAngles(p.rig.rightForeArm, 38, 0, 0);
    applyBoneCharAngles(p.rig.spine, -4 + breath, 0, 0);
    applyBoneCharAngles(p.rig.head, -2, lookYaw, 0);
  }

  private updateSwimmerRoutine(p: CityPerson, dt: number, elapsedSec: number): void {
    const wps = p.waypoints;
    if (wps.length > 0) {
      const target = wps[p.wpIdx % wps.length];
      const dx = target.x - p.x;
      const dz = target.z - p.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 2.2) {
        p.wpIdx = (p.wpIdx + 1) % wps.length;
      } else {
        const dirX = dx / dist;
        const dirZ = dz / dist;
        p.x += dirX * p.walkSpeed * dt;
        p.z += dirZ * p.walkSpeed * dt;
        const targetYaw = (Math.atan2(-dirX, -dirZ) * 180) / Math.PI;
        const diff = ((targetYaw - p.yaw + 540) % 360) - 180;
        p.yaw += diff * Math.min(1, dt * 3.5);
      }
    }

    // Float smoothly at the real river water surface (`WATER_SURFACE_Y = -0.52m`)
    const bob = Math.sin(elapsedSec * 2.6 + p.id * 1.7) * 0.06;
    p.y = this.world.riverWaterY - 0.14 + bob;

    if (p.animComp && p.animComp.enabled) {
      p.animComp.enabled = false;
      resetRigToRestPose(p.rig);
    }

    // Horizontal breaststroke / freestyle swimming body posture & limb strokes!
    p.gaitPhase += dt * 4.4;
    const stroke = p.gaitPhase;
    const s = Math.sin(stroke);
    const c = Math.cos(stroke);
    const roll = Math.sin(stroke) * 10;

    p.modelHolder.setLocalPosition(0, 0.05, 0);
    p.modelHolder.setLocalEulerAngles(-74, 0, roll);

    // Freestyle / breaststroke alternating arms & flutter-kicking legs
    applyBoneCharAngles(p.rig.leftArm, 115 + s * 52, 24 * c, p.rig.leftArmDropDeg);
    applyBoneCharAngles(p.rig.rightArm, 115 - s * 52, -24 * c, -p.rig.rightArmDropDeg);
    applyBoneCharAngles(p.rig.leftForeArm, 30 + Math.max(0, c) * 35, 0, 0);
    applyBoneCharAngles(p.rig.rightForeArm, 30 + Math.max(0, -c) * 35, 0, 0);
    applyBoneCharAngles(p.rig.leftUpLeg, Math.sin(stroke * 2.0) * 24, 0, 0);
    applyBoneCharAngles(p.rig.rightUpLeg, -Math.sin(stroke * 2.0) * 24, 0, 0);
    applyBoneCharAngles(p.rig.leftLeg, -14 - Math.max(0, Math.cos(stroke * 2.0)) * 22, 0, 0);
    applyBoneCharAngles(p.rig.rightLeg, -14 - Math.max(0, -Math.cos(stroke * 2.0)) * 22, 0, 0);
    applyBoneCharAngles(p.rig.head, 48, Math.sin(stroke) * 14, 0);
    applyBoneCharAngles(p.rig.spine, 6, Math.sin(stroke) * 8, 0);
  }

  private updateWalkerRoutine(p: CityPerson, dt: number): void {
    p.modelHolder.setLocalPosition(0, 0, 0);
    p.modelHolder.setLocalEulerAngles(0, 0, 0);

    if (p.pauseTimer > 0) {
      p.pauseTimer -= dt;
      if (p.usesEmbeddedAnim) {
        this.switchNpcClip(p, 'idle', 0.8, false);
      } else {
        this.animateProceduralGait(p, dt, 0, false);
      }
      p.y = this.world.getTerrainHeight(p.x, p.z);
      return;
    }

    const wps = p.waypoints;
    if (wps.length > 0) {
      const target = wps[p.wpIdx % wps.length];
      const dx = target.x - p.x;
      const dz = target.z - p.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 1.1) {
        p.wpIdx = (p.wpIdx + 1) % wps.length;
        if (Math.random() < 0.28) {
          p.pauseTimer = 1.6 + Math.random() * 2.4;
        }
      } else {
        const dirX = dx / dist;
        const dirZ = dz / dist;
        const nextPos = this.clampToWorld(p.x + dirX * p.walkSpeed * dt, p.z + dirZ * p.walkSpeed * dt);
        p.x = nextPos.x;
        p.z = nextPos.z;
        const targetYaw = (Math.atan2(-dirX, -dirZ) * 180) / Math.PI;
        const diff = ((targetYaw - p.yaw + 540) % 360) - 180;
        p.yaw += diff * Math.min(1, dt * 6.5);
      }
    }

    p.y = this.world.getTerrainHeight(p.x, p.z);
    if (p.usesEmbeddedAnim) {
      this.switchNpcClip(p, 'walk', Math.max(0.75, p.walkSpeed / 1.9), false);
    } else {
      this.animateProceduralGait(p, dt, p.walkSpeed, false);
    }
  }

  private animateProceduralGait(p: CityPerson, dt: number, speed: number, running: boolean): void {
    const moving = speed > 0.15;
    if (moving) {
      p.gaitPhase += dt * (running ? 10.6 : 6.4);
    } else {
      p.gaitPhase = 0;
    }
    const s = Math.sin(p.gaitPhase);
    const c = Math.cos(p.gaitPhase);
    const amp = moving ? (running ? 1.15 : 0.78) : 0;

    applyBoneCharAngles(p.rig.leftUpLeg, s * 32 * amp, 0, 0);
    applyBoneCharAngles(p.rig.rightUpLeg, -s * 32 * amp, 0, 0);
    applyBoneCharAngles(p.rig.leftLeg, -Math.max(0, -c) * 40 * amp, 0, 0);
    applyBoneCharAngles(p.rig.rightLeg, -Math.max(0, c) * 40 * amp, 0, 0);
    applyBoneCharAngles(p.rig.leftArm, -s * 26 * amp, 0, p.rig.leftArmDropDeg);
    applyBoneCharAngles(p.rig.rightArm, s * 26 * amp, 0, -p.rig.rightArmDropDeg);
    applyBoneCharAngles(p.rig.leftForeArm, moving ? 14 + Math.max(0, s) * 20 * amp : 6, 0, 0);
    applyBoneCharAngles(p.rig.rightForeArm, moving ? 14 + Math.max(0, -s) * 20 * amp : 6, 0, 0);
    applyBoneCharAngles(p.rig.spine, moving ? (running ? -9 : -3.5) * amp : 0, s * 6 * amp, 0);
    applyBoneCharAngles(p.rig.head, 0, -s * 3 * amp, 0);
  }
}
