import * as pc from 'playcanvas';
import { getSharedRpmHumanGlb } from './character';
import { CarDamageRig } from './damage';
import { createSeatedDriverEntity } from './npcs';
import { OpenWorldHandle } from './world';

export interface CarManifestItem {
  id: string;
  fileName: string;
  url: string;
  name: string;
  sizeBytes?: number;
  source?: string;
}

export interface SpecialAssetManifestItem {
  fileName: string;
  url: string;
  sizeBytes?: number;
  source?: string;
}

export interface ModelsManifest {
  version?: number;
  cars: CarManifestItem[];
  people?: SpecialAssetManifestItem[];
  character?: SpecialAssetManifestItem | null;
  zombie?: SpecialAssetManifestItem | null;
  soldier?: SpecialAssetManifestItem | null;
  landmarkTashkent?: SpecialAssetManifestItem | null;
  landmarkRegiston?: SpecialAssetManifestItem | null;
}

export interface WheelRig {
  steerPivot: pc.Entity;
  spinPivot: pc.Entity;
  isFront: boolean;
  radius: number;
}

export interface PlayCanvasCar {
  id: string;
  name: string;
  source: 'models' | 'local';
  root: pc.Entity;
  tiltPivot: pc.Entity;
  userAdjust: pc.Entity;
  wheels: WheelRig[];
  nitroFlames: pc.Entity[];
  damageRig: CarDamageRig;
  spawnX: number;
  spawnZ: number;
  spawnYaw: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  flip180: boolean;
  scaleMul: number;
  carWidth: number;
  carHeight: number;
  carLength: number;
}

export interface CarSummary {
  id: string;
  name: string;
  source: 'models' | 'local';
  flip180: boolean;
  scaleMul: number;
  wheelCount: number;
}

const TARGET_CAR_LENGTH = 4.45;

// Parked right along N Shoreline Blvd facing North toward Tashkent TV Tower at (0, 0, 29)!
const PARKING_BAYS: Array<{ x: number; z: number; yaw: number }> = [
  { x: 0, z: 60, yaw: 0 },
  { x: -6.5, z: 62.5, yaw: 8 },
  { x: 6.5, z: 62.5, yaw: -8 },
  { x: -12.8, z: 64.5, yaw: 14 },
  { x: 12.8, z: 64.5, yaw: -14 },
  { x: -18.5, z: 66.5, yaw: 20 },
  { x: 18.5, z: 66.5, yaw: -20 },
];

const HELPER_MESH_RE = /colmesh|collision_?mesh|shadow_?plane|hitbox/i;
const WHEEL_NAME_RE = /wheel|tire|tyre|rim|hub|roue|rad|rueda|ko.?l|g.?ildirak|balon|shina|brake|disc/i;
const NON_WHEEL_MESH_RE = /light|lamp|glass|window|windshield|headlight|taillight|mirror|wiper|grille|badge|seat|dash|interior/i;
const FRONT_NAME_RE = /front|fl|fr|_f_|_f$|перед|old/i;

function createShadowPlaneTexture(device: pc.GraphicsDevice): pc.Texture {
  const w = 128;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(w * 0.5, h * 0.5, 10, w * 0.5, h * 0.5, w * 0.5);
    grad.addColorStop(0, 'rgba(6, 10, 18, 0.72)');
    grad.addColorStop(0.65, 'rgba(6, 10, 18, 0.36)');
    grad.addColorStop(1, 'rgba(6, 10, 18, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }
  const tex = new pc.Texture(device, {
    width: w,
    height: h,
    format: pc.PIXELFORMAT_RGBA8,
    mipmaps: false,
    minFilter: pc.FILTER_LINEAR,
    magFilter: pc.FILTER_LINEAR,
    addressU: pc.ADDRESS_CLAMP_TO_EDGE,
    addressV: pc.ADDRESS_CLAMP_TO_EDGE,
  });
  tex.setSource(canvas);
  return tex;
}

// ============================================================================
// REAL WHEEL EXTRACTION ENGINE
// Handles:
//   1) GPU-Instanced multi-part wheels (e.g. cobalt_opt.glb with 10..16 instances!)
//   2) Merged 4-wheel meshes (e.g. damas_opt.glb Object_11!)
//   3) Individual named wheel nodes (wheel_fl, tire_fr, etc.)
// ============================================================================

function buildCenteredSubMesh(
  device: pc.GraphicsDevice,
  srcMesh: pc.Mesh,
  toWrapperMat: pc.Mat4,
  center: pc.Vec3,
  triangleFilter?: (v0: pc.Vec3, v1: pc.Vec3, v2: pc.Vec3) => boolean
): { mesh: pc.Mesh; bounds: pc.BoundingBox } | null {
  const posArr: number[] = [];
  const normArr: number[] = [];
  const uvArr: number[] = [];
  const colArr: number[] = [];
  const idxArr: number[] = [];

  const numVerts = srcMesh.getPositions(posArr);
  if (numVerts < 3) return null;
  const numNorms = srcMesh.getNormals(normArr);
  const numUvs = srcMesh.getUvs(0, uvArr);
  const numCols = srcMesh.getColors(colArr);
  const hasCols = numCols >= numVerts && colArr.length >= numVerts * 4;
  const numIdx = srcMesh.getIndices(idxArr);

  const det =
    toWrapperMat.data[0] * (toWrapperMat.data[5] * toWrapperMat.data[10] - toWrapperMat.data[6] * toWrapperMat.data[9]) -
    toWrapperMat.data[1] * (toWrapperMat.data[4] * toWrapperMat.data[10] - toWrapperMat.data[6] * toWrapperMat.data[8]) +
    toWrapperMat.data[2] * (toWrapperMat.data[4] * toWrapperMat.data[9] - toWrapperMat.data[5] * toWrapperMat.data[8]);
  const flipWinding = det < 0;

  const outPos: number[] = [];
  const outNorm: number[] = [];
  const outUv: number[] = [];
  const outCol: number[] = [];
  const outIdx: number[] = [];
  const vertRemap = new Map<number, number>();

  const v0 = new pc.Vec3();
  const v1 = new pc.Vec3();
  const v2 = new pc.Vec3();
  const tmpP = new pc.Vec3();
  const tmpN = new pc.Vec3();

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  const pushVert = (origIdx: number): number => {
    const existing = vertRemap.get(origIdx);
    if (existing !== undefined) return existing;

    tmpP.set(posArr[origIdx * 3], posArr[origIdx * 3 + 1], posArr[origIdx * 3 + 2]);
    toWrapperMat.transformPoint(tmpP, tmpP);
    const lx = tmpP.x - center.x;
    const ly = tmpP.y - center.y;
    const lz = tmpP.z - center.z;
    outPos.push(lx, ly, lz);

    if (lx < minX) minX = lx;
    if (ly < minY) minY = ly;
    if (lz < minZ) minZ = lz;
    if (lx > maxX) maxX = lx;
    if (ly > maxY) maxY = ly;
    if (lz > maxZ) maxZ = lz;

    if (numNorms >= numVerts) {
      tmpN.set(normArr[origIdx * 3], normArr[origIdx * 3 + 1], normArr[origIdx * 3 + 2]);
      toWrapperMat.transformVector(tmpN, tmpN);
      tmpN.normalize();
      outNorm.push(tmpN.x, tmpN.y, tmpN.z);
    }
    if (numUvs >= numVerts) {
      outUv.push(uvArr[origIdx * 2], uvArr[origIdx * 2 + 1]);
    }
    if (hasCols) {
      const co = origIdx * 4;
      outCol.push(colArr[co], colArr[co + 1], colArr[co + 2], colArr[co + 3]);
    }

    const newIdx = vertRemap.size;
    vertRemap.set(origIdx, newIdx);
    return newIdx;
  };

  const triCount = numIdx > 0 ? Math.floor(numIdx / 3) : Math.floor(numVerts / 3);
  for (let t = 0; t < triCount; t++) {
    const i0 = numIdx > 0 ? idxArr[t * 3] : t * 3;
    const i1 = numIdx > 0 ? idxArr[t * 3 + 1] : t * 3 + 1;
    const i2 = numIdx > 0 ? idxArr[t * 3 + 2] : t * 3 + 2;

    if (triangleFilter) {
      v0.set(posArr[i0 * 3], posArr[i0 * 3 + 1], posArr[i0 * 3 + 2]);
      v1.set(posArr[i1 * 3], posArr[i1 * 3 + 1], posArr[i1 * 3 + 2]);
      v2.set(posArr[i2 * 3], posArr[i2 * 3 + 1], posArr[i2 * 3 + 2]);
      toWrapperMat.transformPoint(v0, v0);
      toWrapperMat.transformPoint(v1, v1);
      toWrapperMat.transformPoint(v2, v2);
      if (!triangleFilter(v0, v1, v2)) continue;
    }

    const n0 = pushVert(i0);
    const n1 = pushVert(i1);
    const n2 = pushVert(i2);
    if (flipWinding) {
      outIdx.push(n0, n2, n1);
    } else {
      outIdx.push(n0, n1, n2);
    }
  }

  if (outIdx.length < 3) return null;

  const mesh = new pc.Mesh(device);
  mesh.setPositions(outPos);
  if (outNorm.length === outPos.length) {
    mesh.setNormals(outNorm);
  } else {
    mesh.setNormals(pc.calculateNormals(outPos, outIdx));
  }
  if (outUv.length === (outPos.length / 3) * 2) {
    mesh.setUvs(0, outUv);
  }
  if (hasCols && outCol.length === (outPos.length / 3) * 4) {
    mesh.setColors(outCol, 4);
  }
  mesh.setIndices(outIdx);
  mesh.update(pc.PRIMITIVE_TRIANGLES);

  const bounds = new pc.BoundingBox();
  bounds.setMinMax(new pc.Vec3(minX, minY, minZ), new pc.Vec3(maxX, maxY, maxZ));
  return { mesh, bounds };
}

/**
 * Companion Wheel-Part Harvester (e.g. Malibu's separate 17" aluminium rims, brake discs,
 * lug nuts & center caps that live in different meshes from the rubber tires!):
 * Scans all remaining visible exterior meshes using 0.2mm DSU connected-component islands and
 * moves ONLY disconnected wheel sub-islands strictly inside the 4 wheel cylinders into each
 * wheel's SpinPivot — leaving 100% of body panels, fenders, grilles & trim completely untouched!
 */
function attachCompanionWheelParts(
  device: pc.GraphicsDevice,
  wrapper: pc.Entity,
  renderComps: pc.RenderComponent[],
  rigs: WheelRig[],
  centers: Array<{ key: string; x: number; y: number; z: number }>,
  wheelR: number,
  tireWidth: number
): void {
  if (rigs.length !== 4 || centers.length !== 4) return;

  const invWrapper = wrapper.getWorldTransform().clone().invert();
  const toWrapper = new pc.Mat4();
  const frontZ = (centers[0].z + centers[1].z) * 0.5;
  const rearZ = (centers[2].z + centers[3].z) * 0.5;
  const wheelY = (centers[0].y + centers[1].y + centers[2].y + centers[3].y) * 0.25;
  const halfTrack =
    (Math.abs(centers[0].x) + Math.abs(centers[1].x) + Math.abs(centers[2].x) + Math.abs(centers[3].x)) * 0.25;

  const maxIslandDia = wheelR * 2.16;
  const maxIslandWidth = Math.max(0.38, tireWidth * 1.52);
  const minWheelInnerX = halfTrack - Math.max(0.18, tireWidth * 0.92);
  const maxWheelOuterX = halfTrack + Math.max(0.18, tireWidth * 0.92);
  const maxAllowedRadSq = (wheelR * 1.04) * (wheelR * 1.04);

  let partCounter = 0;

  for (const rc of renderComps) {
    if (!rc.enabled || !rc.entity.enabled) continue;
    const entName = rc.entity.name || '';
    if (NON_WHEEL_MESH_RE.test(entName) || /^Int_/i.test(entName)) continue;

    for (const mi of rc.meshInstances) {
      if (!mi.visible || mi.instancingData || !mi.mesh || !mi.material) continue;
      const matName = mi.material.name || '';
      if (NON_WHEEL_MESH_RE.test(matName)) continue;
      if (mi.material instanceof pc.StandardMaterial) {
        const em = mi.material.emissive;
        if (em.r + em.g + em.b > 0.25) continue;
      }

      toWrapper.mul2(invWrapper, mi.node.getWorldTransform());
      const srcMesh = mi.mesh;
      const srcMat = mi.material;

      const posArr: number[] = [];
      const nVerts = srcMesh.getPositions(posArr);
      if (nVerts < 12) continue;

      const m = toWrapper.data;
      const m0 = m[0], m1 = m[1], m2 = m[2];
      const m4 = m[4], m5 = m[5], m6 = m[6];
      const m8 = m[8], m9 = m[9], m10 = m[10];
      const m12 = m[12], m13 = m[13], m14 = m[14];

      // Quick vertex-zone precheck: skip meshes with zero vertices inside any wheel cylinder
      const wPos = new Float32Array(nVerts * 3);
      let inWheelZone = 0;
      for (let i = 0; i < nVerts; i++) {
        const o = i * 3;
        const x = posArr[o], y = posArr[o + 1], z = posArr[o + 2];
        const wx = m0 * x + m4 * y + m8 * z + m12;
        const wy = m1 * x + m5 * y + m9 * z + m13;
        const wz = m2 * x + m6 * y + m10 * z + m14;
        wPos[o] = wx;
        wPos[o + 1] = wy;
        wPos[o + 2] = wz;

        const ax = Math.abs(wx);
        if (wy <= wheelY + wheelR * 1.06 && ax >= minWheelInnerX && ax <= maxWheelOuterX) {
          const dy = wy - wheelY;
          const dzF = wz - frontZ;
          const dzR = wz - rearZ;
          if (dy * dy + dzF * dzF <= maxAllowedRadSq || dy * dy + dzR * dzR <= maxAllowedRadSq) {
            inWheelZone++;
          }
        }
      }
      if (inWheelZone < 16) continue;

      const normArr: number[] = [];
      const uv0Arr: number[] = [];
      const uv1Arr: number[] = [];
      const colArr: number[] = [];
      const idxArr: number[] = [];
      const nNorms = srcMesh.getNormals(normArr);
      const nUv0 = srcMesh.getUvs(0, uv0Arr);
      const nUv1 = srcMesh.getUvs(1, uv1Arr);
      const nCols = srcMesh.getColors(colArr);
      const nIdx = srcMesh.getIndices(idxArr);
      const hasNorms = nNorms >= nVerts;
      const hasUv0 = nUv0 >= nVerts;
      const hasUv1 = nUv1 >= nVerts;
      const hasCols = nCols >= nVerts && colArr.length >= nVerts * 4;

      // 0.2mm DSU connected-component island clustering
      const vToUnique = new Int32Array(nVerts);
      const posHash = new Map<number, number>();
      let uniqueCount = 0;
      for (let i = 0; i < nVerts; i++) {
        const o = i * 3;
        const qx = Math.max(0, Math.min(65535, Math.round(wPos[o] * 5000) + 32768));
        const qy = Math.max(0, Math.min(65535, Math.round(wPos[o + 1] * 5000) + 32768));
        const qz = Math.max(0, Math.min(65535, Math.round(wPos[o + 2] * 5000) + 32768));
        const key = qx + qy * 65536 + qz * 4294967296;
        let uid = posHash.get(key);
        if (uid === undefined) {
          uid = uniqueCount++;
          posHash.set(key, uid);
        }
        vToUnique[i] = uid;
      }
      posHash.clear();

      const parent = new Int32Array(uniqueCount);
      for (let i = 0; i < uniqueCount; i++) parent[i] = i;
      const findRoot = (a: number): number => {
        let r = a;
        while (parent[r] !== r) r = parent[r];
        while (parent[a] !== r) {
          const next = parent[a];
          parent[a] = r;
          a = next;
        }
        return r;
      };
      const unite = (a: number, b: number): void => {
        const ra = findRoot(a);
        const rb = findRoot(b);
        if (ra !== rb) parent[ra] = rb;
      };

      const triCount = nIdx > 0 ? Math.floor(nIdx / 3) : Math.floor(nVerts / 3);
      for (let t = 0; t < triCount; t++) {
        const i0 = nIdx > 0 ? idxArr[t * 3] : t * 3;
        const i1 = nIdx > 0 ? idxArr[t * 3 + 1] : t * 3 + 1;
        const i2 = nIdx > 0 ? idxArr[t * 3 + 2] : t * 3 + 2;
        unite(vToUnique[i0], vToUnique[i1]);
        unite(vToUnique[i1], vToUnique[i2]);
      }

      const rootToComp = new Int32Array(uniqueCount).fill(-1);
      let numComps = 0;
      const vertComp = new Int32Array(nVerts);
      for (let i = 0; i < nVerts; i++) {
        const r = findRoot(vToUnique[i]);
        let cid = rootToComp[r];
        if (cid === -1) {
          cid = numComps++;
          rootToComp[r] = cid;
        }
        vertComp[i] = cid;
      }

      const cMinX = new Float32Array(numComps).fill(Infinity);
      const cMaxX = new Float32Array(numComps).fill(-Infinity);
      const cMinY = new Float32Array(numComps).fill(Infinity);
      const cMaxY = new Float32Array(numComps).fill(-Infinity);
      const cMinZ = new Float32Array(numComps).fill(Infinity);
      const cMaxZ = new Float32Array(numComps).fill(-Infinity);

      for (let i = 0; i < nVerts; i++) {
        const c = vertComp[i];
        const o = i * 3;
        const wx = wPos[o], wy = wPos[o + 1], wz = wPos[o + 2];
        if (wx < cMinX[c]) cMinX[c] = wx;
        if (wx > cMaxX[c]) cMaxX[c] = wx;
        if (wy < cMinY[c]) cMinY[c] = wy;
        if (wy > cMaxY[c]) cMaxY[c] = wy;
        if (wz < cMinZ[c]) cMinZ[c] = wz;
        if (wz > cMaxZ[c]) cMaxZ[c] = wz;
      }

      const compBucket = new Int8Array(numComps).fill(4);
      let candidateComps = 0;
      for (let c = 0; c < numComps; c++) {
        const spanX = cMaxX[c] - cMinX[c];
        const spanY = cMaxY[c] - cMinY[c];
        const spanZ = cMaxZ[c] - cMinZ[c];
        if (spanX > maxIslandWidth || spanY > maxIslandDia || spanZ > maxIslandDia) continue;
        if (cMaxY[c] > wheelY + wheelR * 1.08) continue;

        const cx = (cMinX[c] + cMaxX[c]) * 0.5;
        const cy = (cMinY[c] + cMaxY[c]) * 0.5;
        const cz = (cMinZ[c] + cMaxZ[c]) * 0.5;
        const ax = Math.abs(cx);
        if (ax < minWheelInnerX || ax > maxWheelOuterX) continue;

        const isRight = cx >= 0 ? 1 : 0;
        const dy = cy - wheelY;
        const distF = Math.hypot(dy, cz - frontZ);
        const distR = Math.hypot(dy, cz - rearZ);
        if (distF < wheelR * 0.62 && distF <= distR) {
          compBucket[c] = isRight;
          candidateComps++;
        } else if (distR < wheelR * 0.62) {
          compBucket[c] = 2 + isRight;
          candidateComps++;
        }
      }
      if (candidateComps === 0) continue;

      // Exact per-vertex radial guard: reject ANY island whose vertices poke outside the wheel cylinder
      const compMaxRadSq = new Float32Array(numComps);
      for (let i = 0; i < nVerts; i++) {
        const c = vertComp[i];
        const q = compBucket[c];
        if (q === 4) continue;
        const o = i * 3;
        const dy = wPos[o + 1] - centers[q].y;
        const dz = wPos[o + 2] - centers[q].z;
        const r2 = dy * dy + dz * dz;
        if (r2 > compMaxRadSq[c]) compMaxRadSq[c] = r2;
      }

      let acceptedComps = 0;
      for (let c = 0; c < numComps; c++) {
        if (compBucket[c] === 4) continue;
        if (compMaxRadSq[c] > maxAllowedRadSq) {
          compBucket[c] = 4;
        } else {
          acceptedComps++;
        }
      }
      if (acceptedComps === 0) continue;

      const det =
        m0 * (m5 * m10 - m6 * m9) -
        m1 * (m4 * m10 - m6 * m8) +
        m2 * (m4 * m9 - m5 * m8);
      const flipWinding = det < 0;

      const wNorm = hasNorms ? new Float32Array(nVerts * 3) : null;
      if (wNorm) {
        for (let i = 0; i < nVerts; i++) {
          const o = i * 3;
          const nx = normArr[o], ny = normArr[o + 1], nz = normArr[o + 2];
          const wnx = m0 * nx + m4 * ny + m8 * nz;
          const wny = m1 * nx + m5 * ny + m9 * nz;
          const wnz = m2 * nx + m6 * ny + m10 * nz;
          const nl = Math.hypot(wnx, wny, wnz) || 1;
          wNorm[o] = wnx / nl;
          wNorm[o + 1] = wny / nl;
          wNorm[o + 2] = wnz / nl;
        }
      }

      const buckets = Array.from({ length: 5 }, () => ({
        remap: new Int32Array(nVerts).fill(-1),
        pos: [] as number[],
        norm: [] as number[],
        uv0: [] as number[],
        uv1: [] as number[],
        col: [] as number[],
        idx: [] as number[],
        nextVert: 0,
      }));

      const pushVert = (bIdx: number, origIdx: number, ox: number, oy: number, oz: number): number => {
        const b = buckets[bIdx];
        const existing = b.remap[origIdx];
        if (existing !== -1) return existing;
        const o = origIdx * 3;
        b.pos.push(wPos[o] - ox, wPos[o + 1] - oy, wPos[o + 2] - oz);
        if (wNorm) b.norm.push(wNorm[o], wNorm[o + 1], wNorm[o + 2]);
        if (hasUv0) b.uv0.push(uv0Arr[origIdx * 2], uv0Arr[origIdx * 2 + 1]);
        if (hasUv1) b.uv1.push(uv1Arr[origIdx * 2], uv1Arr[origIdx * 2 + 1]);
        if (hasCols) {
          const co = origIdx * 4;
          b.col.push(colArr[co], colArr[co + 1], colArr[co + 2], colArr[co + 3]);
        }
        const ni = b.nextVert++;
        b.remap[origIdx] = ni;
        return ni;
      };

      for (let t = 0; t < triCount; t++) {
        const i0 = nIdx > 0 ? idxArr[t * 3] : t * 3;
        const i1 = nIdx > 0 ? idxArr[t * 3 + 1] : t * 3 + 1;
        const i2 = nIdx > 0 ? idxArr[t * 3 + 2] : t * 3 + 2;
        const bIdx = compBucket[vertComp[i0]];
        const ox = bIdx < 4 ? centers[bIdx].x : 0;
        const oy = bIdx < 4 ? centers[bIdx].y : 0;
        const oz = bIdx < 4 ? centers[bIdx].z : 0;
        const n0 = pushVert(bIdx, i0, ox, oy, oz);
        const n1 = pushVert(bIdx, i1, ox, oy, oz);
        const n2 = pushVert(bIdx, i2, ox, oy, oz);
        if (flipWinding) buckets[bIdx].idx.push(n0, n2, n1);
        else buckets[bIdx].idx.push(n0, n1, n2);
      }

      const wheelIdxTotal =
        buckets[0].idx.length + buckets[1].idx.length + buckets[2].idx.length + buckets[3].idx.length;
      if (wheelIdxTotal < 18) continue;

      const buildMesh = (b: (typeof buckets)[number]): pc.Mesh => {
        const mesh = new pc.Mesh(device);
        mesh.setPositions(b.pos);
        if (b.norm.length === b.pos.length) mesh.setNormals(b.norm);
        else mesh.setNormals(pc.calculateNormals(b.pos, b.idx));
        if (b.uv0.length === (b.pos.length / 3) * 2) mesh.setUvs(0, b.uv0);
        if (b.uv1.length === (b.pos.length / 3) * 2) mesh.setUvs(1, b.uv1);
        if (hasCols && b.col.length === (b.pos.length / 3) * 4) mesh.setColors(b.col, 4);
        mesh.setIndices(b.idx);
        mesh.update(pc.PRIMITIVE_TRIANGLES);
        return mesh;
      };

      mi.visible = false;
      for (let q = 0; q < 4; q++) {
        if (buckets[q].idx.length < 3) continue;
        const compEnt = new pc.Entity(`Wheel_${centers[q].key}_RimPart_${partCounter++}`);
        compEnt.addComponent('render', {
          meshInstances: [new pc.MeshInstance(buildMesh(buckets[q]), srcMat)],
          castShadows: true,
          receiveShadows: true,
        });
        rigs[q].spinPivot.addChild(compEnt);
      }

      // Keep any non-wheel remainder (e.g. Malibu brushed-aluminium interior/door trim!) intact on body
      if (buckets[4].idx.length >= 3) {
        const remEnt = new pc.Entity(`Body_TrimRemainder_${partCounter++}`);
        remEnt.addComponent('render', {
          meshInstances: [new pc.MeshInstance(buildMesh(buckets[4]), srcMat)],
          castShadows: true,
          receiveShadows: true,
        });
        wrapper.addChild(remEnt);
      }
    }
  }
}

/**
 * Strategy 1: Extract GPU-Instanced wheel meshes (supports ANY instance count 4..48, e.g. Cobalt's 10..16 instances!)
 * Deduplicates overlapping identical transforms per wheel corner and builds 4 true SteerPivot -> SpinPivot wheels!
 */
function extractGpuInstancedWheels(
  device: pc.GraphicsDevice,
  wrapper: pc.Entity,
  renderComps: pc.RenderComponent[]
): WheelRig[] {
  const instancedMis: Array<{ rc: pc.RenderComponent; mi: pc.MeshInstance }> = [];
  for (const rc of renderComps) {
    if (!rc.enabled || !rc.entity.enabled) continue;
    for (const mi of rc.meshInstances) {
      if (
        mi.instancingData &&
        mi.instancingData.count >= 4 &&
        mi.instancingData.count <= 48 &&
        mi.instancingData.vertexBuffer &&
        mi.mesh &&
        mi.material
      ) {
        instancedMis.push({ rc, mi });
      }
    }
  }
  if (instancedMis.length === 0) return [];

  const invWrapper = wrapper.getWorldTransform().clone().invert();
  interface WheelPart {
    mesh: pc.Mesh;
    material: pc.Material;
    toWrapper: pc.Mat4;
    radius: number;
  }

  const buckets = new Map<
    string,
    { parts: WheelPart[]; seenKeys: Set<string>; sumPos: pc.Vec3; count: number; maxRadius: number }
  >();
  const instMat = new pc.Mat4();
  const nodeWorld = new pc.Mat4();
  const combined = new pc.Mat4();
  const meshCenter = new pc.Vec3();
  const scaleVec = new pc.Vec3();
  const usedMis: pc.MeshInstance[] = [];

  for (const { mi } of instancedMis) {
    const srcMesh = mi.mesh;
    const srcMat = mi.material;
    if (!srcMesh || !srcMat) continue;

    const vb = mi.instancingData!.vertexBuffer!;
    const locked = vb.lock();
    const floats =
      locked instanceof Float32Array
        ? locked
        : ArrayBuffer.isView(locked)
          ? new Float32Array(locked.buffer, locked.byteOffset, Math.floor(locked.byteLength / 4))
          : new Float32Array(locked);
    const count = mi.instancingData!.count;
    nodeWorld.copy(mi.node.getWorldTransform());
    const localBox = srcMesh.aabb;

    // Verify instances actually sit in the lower wheel zone (y < 1.1m) before claiming this MeshInstance
    let wheelLikeCount = 0;
    const parsed: Array<{ key: string; mat: pc.Mat4; center: pc.Vec3; radius: number; sig: string }> = [];

    for (let k = 0; k < count; k++) {
      const off = k * 16;
      if (off + 15 >= floats.length) break;
      instMat.data.set(floats.subarray(off, off + 16));

      combined.mul2(nodeWorld, instMat);
      combined.mul2(invWrapper, combined);

      meshCenter.copy(localBox.center);
      combined.transformPoint(meshCenter, meshCenter);

      combined.getScale(scaleVec);
      const radius = Math.max(
        localBox.halfExtents.x * Math.abs(scaleVec.x),
        localBox.halfExtents.y * Math.abs(scaleVec.y),
        localBox.halfExtents.z * Math.abs(scaleVec.z)
      );

      if (meshCenter.y < 1.15 && Math.abs(meshCenter.x) > 0.35 && Math.abs(meshCenter.z) > 0.55) {
        wheelLikeCount++;
        const key = `${meshCenter.x < 0 ? 'L' : 'R'}_${meshCenter.z < 0 ? 'F' : 'R'}`;
        // Deduplication signature for identical matrix instances on the same mesh
        const sig = `${srcMesh.id}_${Math.round(combined.data[12] * 50)}_${Math.round(combined.data[13] * 50)}_${Math.round(combined.data[14] * 50)}_${Math.round(combined.data[0] * 20)}_${Math.round(combined.data[5] * 20)}_${Math.round(combined.data[10] * 20)}`;
        parsed.push({ key, mat: combined.clone(), center: meshCenter.clone(), radius, sig });
      }
    }
    vb.unlock();

    if (wheelLikeCount < 4) continue;

    for (const item of parsed) {
      let b = buckets.get(item.key);
      if (!b) {
        b = { parts: [], seenKeys: new Set(), sumPos: new pc.Vec3(), count: 0, maxRadius: 0.34 };
        buckets.set(item.key, b);
      }
      if (b.seenKeys.has(item.sig)) continue;
      b.seenKeys.add(item.sig);

      b.parts.push({
        mesh: srcMesh,
        material: srcMat,
        toWrapper: item.mat,
        radius: item.radius,
      });
      b.sumPos.add(item.center);
      b.count += 1;
      if (item.radius > b.maxRadius) b.maxRadius = item.radius;
    }
    usedMis.push(mi);
  }

  if (buckets.size < 4) return [];

  for (const mi of usedMis) {
    mi.visible = false;
  }

  const rigs: WheelRig[] = [];
  for (const [key, bucket] of buckets.entries()) {
    const center = bucket.sumPos.clone().mulScalar(1 / Math.max(1, bucket.count));
    const isFront = key.endsWith('_F');

    const steerPivot = new pc.Entity(`Wheel_${key}_Steer`);
    steerPivot.setLocalPosition(center.x, center.y, center.z);
    wrapper.addChild(steerPivot);

    const spinPivot = new pc.Entity(`Wheel_${key}_Spin`);
    steerPivot.addChild(spinPivot);

    for (let p = 0; p < bucket.parts.length; p++) {
      const part = bucket.parts[p];
      const built = buildCenteredSubMesh(device, part.mesh, part.toWrapper, center);
      if (!built) continue;
      const partEnt = new pc.Entity(`Wheel_${key}_Part_${p}`);
      const newMi = new pc.MeshInstance(built.mesh, part.material);
      partEnt.addComponent('render', {
        meshInstances: [newMi],
        castShadows: true,
        receiveShadows: true,
      });
      spinPivot.addChild(partEnt);
    }

    rigs.push({
      steerPivot,
      spinPivot,
      isFront,
      radius: Math.max(0.24, Math.min(0.55, bucket.maxRadius)),
    });
  }

  return rigs;
}

/**
 * Strategy 2: Split a merged 4-wheel mesh (e.g. damas_opt.glb Object_11!) into 4 centered
 * corner wheels (`FL, FR, RL, RR`) wrapped in SteerPivot -> SpinPivot!
 */
function extractMergedFourCornerWheels(
  device: pc.GraphicsDevice,
  wrapper: pc.Entity,
  renderComps: pc.RenderComponent[],
  carWidth: number,
  carLength: number
): WheelRig[] {
  const invWrapper = wrapper.getWorldTransform().clone().invert();
  const toWrapper = new pc.Mat4();
  const tmpP = new pc.Vec3();

  let bestCandidate: {
    mi: pc.MeshInstance;
    toWrapper: pc.Mat4;
    cornerCenters: Record<string, pc.Vec3>;
    radius: number;
  } | null = null;

  for (const rc of renderComps) {
    if (!rc.enabled || !rc.entity.enabled) continue;
    const entName = rc.entity.name || '';
    if (NON_WHEEL_MESH_RE.test(entName)) continue;

    for (const mi of rc.meshInstances) {
      if (!mi.visible || mi.instancingData || !mi.mesh || !mi.material) continue;
      const matName = mi.material.name || '';
      if (NON_WHEEL_MESH_RE.test(matName)) continue;
      if (mi.material instanceof pc.StandardMaterial) {
        const em = mi.material.emissive;
        // Never pick glowing headlight / taillight / beacon meshes as wheels!
        if (em.r + em.g + em.b > 0.25) continue;
      }

      toWrapper.mul2(invWrapper, mi.node.getWorldTransform());
      const posArr: number[] = [];
      const nVerts = mi.mesh.getPositions(posArr);
      if (nVerts < 48) continue;

      let minY = Infinity, maxY = -Infinity;
      let minX = Infinity, maxX = -Infinity;
      let minZ = Infinity, maxZ = -Infinity;

      const cornerMin: Record<string, pc.Vec3> = {
        LF: new pc.Vec3(Infinity, Infinity, Infinity),
        RF: new pc.Vec3(Infinity, Infinity, Infinity),
        LR: new pc.Vec3(Infinity, Infinity, Infinity),
        RR: new pc.Vec3(Infinity, Infinity, Infinity),
      };
      const cornerMax: Record<string, pc.Vec3> = {
        LF: new pc.Vec3(-Infinity, -Infinity, -Infinity),
        RF: new pc.Vec3(-Infinity, -Infinity, -Infinity),
        LR: new pc.Vec3(-Infinity, -Infinity, -Infinity),
        RR: new pc.Vec3(-Infinity, -Infinity, -Infinity),
      };
      const cornerCount: Record<string, number> = { LF: 0, RF: 0, LR: 0, RR: 0 };
      let midBandVerts = 0;

      for (let i = 0; i < nVerts; i++) {
        tmpP.set(posArr[i * 3], posArr[i * 3 + 1], posArr[i * 3 + 2]);
        toWrapper.transformPoint(tmpP, tmpP);
        if (tmpP.x < minX) minX = tmpP.x;
        if (tmpP.x > maxX) maxX = tmpP.x;
        if (tmpP.y < minY) minY = tmpP.y;
        if (tmpP.y > maxY) maxY = tmpP.y;
        if (tmpP.z < minZ) minZ = tmpP.z;
        if (tmpP.z > maxZ) maxZ = tmpP.z;

        if (Math.abs(tmpP.x) < carWidth * 0.14 || Math.abs(tmpP.z) < carLength * 0.12) {
          midBandVerts++;
        }

        const key = `${tmpP.x < 0 ? 'L' : 'R'}${tmpP.z < 0 ? 'F' : 'R'}`;
        cornerCount[key]++;
        cornerMin[key].min(tmpP);
        cornerMax[key].max(tmpP);
      }

      const spanX = maxX - minX;
      const spanY = maxY - minY;
      const spanZ = maxZ - minZ;

      // Real tires ALWAYS touch the ground (minY < 0.14m), never float at headlight height!
      const isWheelHeight = minY < 0.14 && maxY < 1.05 && spanY > 0.36 && spanY < 0.95;
      const isWideSpan = spanX > carWidth * 0.65 && spanZ > carLength * 0.44;
      const hasCleanGap = midBandVerts / nVerts < 0.06;
      const allFour =
        cornerCount.LF > 16 && cornerCount.RF > 16 && cornerCount.LR > 16 && cornerCount.RR > 16;

      if (isWheelHeight && isWideSpan && hasCleanGap && allFour) {
        const cornerCenters: Record<string, pc.Vec3> = {};
        for (const k of ['LF', 'RF', 'LR', 'RR']) {
          cornerCenters[k] = new pc.Vec3().add2(cornerMin[k], cornerMax[k]).mulScalar(0.5);
        }
        bestCandidate = {
          mi,
          toWrapper: toWrapper.clone(),
          cornerCenters,
          radius: Math.max(0.24, spanY * 0.5),
        };
        break;
      }
    }
    if (bestCandidate) break;
  }

  if (!bestCandidate || !bestCandidate.mi.mesh || !bestCandidate.mi.material) return [];

  const candMesh = bestCandidate.mi.mesh;
  const candMat = bestCandidate.mi.material;
  const rigs: WheelRig[] = [];
  const corners: Array<{ key: string; wantNegX: boolean; wantNegZ: boolean; isFront: boolean }> = [
    { key: 'LF', wantNegX: true, wantNegZ: true, isFront: true },
    { key: 'RF', wantNegX: false, wantNegZ: true, isFront: true },
    { key: 'LR', wantNegX: true, wantNegZ: false, isFront: false },
    { key: 'RR', wantNegX: false, wantNegZ: false, isFront: false },
  ];

  for (const c of corners) {
    const center = bestCandidate.cornerCenters[c.key];
    const built = buildCenteredSubMesh(
      device,
      candMesh,
      bestCandidate.toWrapper,
      center,
      (v0, v1, v2) => {
        const cx = (v0.x + v1.x + v2.x) / 3;
        const cz = (v0.z + v1.z + v2.z) / 3;
        return (cx < 0) === c.wantNegX && (cz < 0) === c.wantNegZ;
      }
    );
    if (!built) continue;

    const steerPivot = new pc.Entity(`Wheel_${c.key}_Steer`);
    steerPivot.setLocalPosition(center.x, center.y, center.z);
    wrapper.addChild(steerPivot);

    const spinPivot = new pc.Entity(`Wheel_${c.key}_Spin`);
    steerPivot.addChild(spinPivot);

    const wheelEnt = new pc.Entity(`Wheel_${c.key}_Mesh`);
    wheelEnt.addComponent('render', {
      meshInstances: [new pc.MeshInstance(built.mesh, candMat)],
      castShadows: true,
      receiveShadows: true,
    });
    spinPivot.addChild(wheelEnt);

    rigs.push({
      steerPivot,
      spinPivot,
      isFront: c.isFront,
      radius: bestCandidate.radius,
    });
  }

  if (rigs.length === 4) {
    bestCandidate.mi.visible = false;
    const wheelCenters = corners.map((c) => {
      const p = bestCandidate!.cornerCenters[c.key];
      return { key: c.key, x: p.x, y: p.y, z: p.z };
    });
    // Also attach companion 17" rims, brake discs, lug nuts & center caps from other meshes (e.g. malibu_opt.glb!)
    attachCompanionWheelParts(
      device,
      wrapper,
      renderComps,
      rigs,
      wheelCenters,
      bestCandidate.radius,
      Math.max(0.22, bestCandidate.radius * 0.72)
    );
    return rigs;
  }
  return [];
}

/**
 * Strategy 3: Individual named wheel entities (`Wheel_FL`, `Tire_FR`, etc.)
 */
function extractNamedWheelEntities(
  device: pc.GraphicsDevice,
  wrapper: pc.Entity,
  renderComps: pc.RenderComponent[]
): WheelRig[] {
  const invWrapper = wrapper.getWorldTransform().clone().invert();
  const toWrapper = new pc.Mat4();
  const rigs: WheelRig[] = [];

  for (const rc of renderComps) {
    if (!rc.enabled || !rc.entity.enabled) continue;
    const ent = rc.entity;
    if (!WHEEL_NAME_RE.test(ent.name || '')) continue;

    let box: pc.BoundingBox | null = null;
    for (const mi of rc.meshInstances) {
      if (!mi.visible) continue;
      if (!box) box = mi.aabb.clone();
      else box.add(mi.aabb);
    }
    if (!box) continue;

    const maxDim = Math.max(box.halfExtents.x, box.halfExtents.y, box.halfExtents.z) * 2;
    if (maxDim < 0.2 || maxDim > 1.25) continue;

    const center = new pc.Vec3();
    invWrapper.transformPoint(box.center, center);
    const isFront = FRONT_NAME_RE.test(ent.name || '') || center.z < -0.25;

    const steerPivot = new pc.Entity(`NamedWheel_${rigs.length}_Steer`);
    steerPivot.setLocalPosition(center.x, center.y, center.z);
    wrapper.addChild(steerPivot);

    const spinPivot = new pc.Entity(`NamedWheel_${rigs.length}_Spin`);
    steerPivot.addChild(spinPivot);

    let addedParts = 0;
    for (const mi of rc.meshInstances) {
      if (!mi.visible || !mi.mesh || !mi.material) continue;
      toWrapper.mul2(invWrapper, mi.node.getWorldTransform());
      const built = buildCenteredSubMesh(device, mi.mesh, toWrapper, center);
      if (!built) continue;
      const part = new pc.Entity(`NamedWheelPart_${addedParts++}`);
      part.addComponent('render', {
        meshInstances: [new pc.MeshInstance(built.mesh, mi.material)],
        castShadows: true,
        receiveShadows: true,
      });
      spinPivot.addChild(part);
      mi.visible = false;
    }

    if (addedParts > 0) {
      rigs.push({
        steerPivot,
        spinPivot,
        isFront,
        radius: Math.max(0.24, Math.min(0.55, box.halfExtents.y)),
      });
    }
  }

  return rigs;
}

/**
 * Strategy 4: Exact Connected-Component (Mesh Island) Wheel Extractor for monolithic cars (e.g. matiz.glb!)
 * where the 4 tires & rims were merged into the main car body mesh:
 * - Builds fast zero-string DSU connected components (0.2mm seam weld) so the car body/fenders stay ONE
 *   intact shell and can NEVER be torn or spun with the wheels!
 * - Locates the 4 real round ground-touching tire islands (LF, RF, LR, RR) to get exact sub-mm axle centers & radius
 * - Extracts ONLY disconnected wheel sub-islands (tire, rim, spokes, hub) strictly contained inside each wheel
 *   cylinder — zero fender arch or body triangles ever detached!
 */
function extractEmbeddedBodyWheels(
  device: pc.GraphicsDevice,
  wrapper: pc.Entity,
  renderComps: pc.RenderComponent[],
  carWidth: number,
  carLength: number
): WheelRig[] {
  const invWrapper = wrapper.getWorldTransform().clone().invert();
  const toWrapper = new pc.Mat4();

  // Locate the main monolithic body mesh that reaches the ground
  let targetMi: pc.MeshInstance | null = null;
  let targetToWrapper: pc.Mat4 | null = null;
  let maxVerts = 0;

  for (const rc of renderComps) {
    if (!rc.enabled || !rc.entity.enabled) continue;
    if (NON_WHEEL_MESH_RE.test(rc.entity.name || '')) continue;
    for (const mi of rc.meshInstances) {
      if (!mi.visible || mi.instancingData || !mi.mesh || !mi.material) continue;
      if (NON_WHEEL_MESH_RE.test(mi.material.name || '')) continue;
      const vc = mi.mesh.vertexBuffer?.numVertices ?? 0;
      if (vc > maxVerts && vc >= 1200) {
        maxVerts = vc;
        targetMi = mi;
        toWrapper.mul2(invWrapper, mi.node.getWorldTransform());
        targetToWrapper = toWrapper.clone();
      }
    }
  }

  if (!targetMi || !targetToWrapper || !targetMi.mesh || !targetMi.material) return [];

  const srcMesh = targetMi.mesh;
  const srcMat = targetMi.material;
  const posArr: number[] = [];
  const normArr: number[] = [];
  const uvArr: number[] = [];
  const idxArr: number[] = [];

  const nVerts = srcMesh.getPositions(posArr);
  if (nVerts < 1200) return [];
  const nNorms = srcMesh.getNormals(normArr);
  const nUvs = srcMesh.getUvs(0, uvArr);
  const nIdx = srcMesh.getIndices(idxArr);

  // Transform all vertices once into flat wrapper-space Float32Array
  const m = targetToWrapper.data;
  const m0 = m[0], m1 = m[1], m2 = m[2];
  const m4 = m[4], m5 = m[5], m6 = m[6];
  const m8 = m[8], m9 = m[9], m10 = m[10];
  const m12 = m[12], m13 = m[13], m14 = m[14];

  const det =
    m0 * (m5 * m10 - m6 * m9) -
    m1 * (m4 * m10 - m6 * m8) +
    m2 * (m4 * m9 - m5 * m8);
  const flipWinding = det < 0;

  const wPos = new Float32Array(nVerts * 3);
  const hasNorms = nNorms >= nVerts;
  const wNorm = hasNorms ? new Float32Array(nVerts * 3) : null;

  // Fast 0.2mm spatial seam welding using exact 48-bit integer keys (zero string allocations!)
  const vToUnique = new Int32Array(nVerts);
  const posHash = new Map<number, number>();
  let uniqueCount = 0;

  for (let i = 0; i < nVerts; i++) {
    const o = i * 3;
    const x = posArr[o];
    const y = posArr[o + 1];
    const z = posArr[o + 2];
    const wx = m0 * x + m4 * y + m8 * z + m12;
    const wy = m1 * x + m5 * y + m9 * z + m13;
    const wz = m2 * x + m6 * y + m10 * z + m14;
    wPos[o] = wx;
    wPos[o + 1] = wy;
    wPos[o + 2] = wz;

    if (wNorm) {
      const nx = normArr[o];
      const ny = normArr[o + 1];
      const nz = normArr[o + 2];
      const wnx = m0 * nx + m4 * ny + m8 * nz;
      const wny = m1 * nx + m5 * ny + m9 * nz;
      const wnz = m2 * nx + m6 * ny + m10 * nz;
      const nl = Math.hypot(wnx, wny, wnz) || 1;
      wNorm[o] = wnx / nl;
      wNorm[o + 1] = wny / nl;
      wNorm[o + 2] = wnz / nl;
    }

    // 0.2mm quantization welds UV/normal split seams on the same tire without ever bridging a 1mm+ fender gap
    const qx = Math.max(0, Math.min(65535, Math.round(wx * 5000) + 32768));
    const qy = Math.max(0, Math.min(65535, Math.round(wy * 5000) + 32768));
    const qz = Math.max(0, Math.min(65535, Math.round(wz * 5000) + 32768));
    const key = qx + qy * 65536 + qz * 4294967296;
    let uid = posHash.get(key);
    if (uid === undefined) {
      uid = uniqueCount++;
      posHash.set(key, uid);
    }
    vToUnique[i] = uid;
  }
  posHash.clear();

  // Disjoint-Set Union over triangle edges to find exact disconnected mesh islands
  const parent = new Int32Array(uniqueCount);
  for (let i = 0; i < uniqueCount; i++) parent[i] = i;

  const findRoot = (a: number): number => {
    let r = a;
    while (parent[r] !== r) r = parent[r];
    while (parent[a] !== r) {
      const next = parent[a];
      parent[a] = r;
      a = next;
    }
    return r;
  };
  const unite = (a: number, b: number): void => {
    const ra = findRoot(a);
    const rb = findRoot(b);
    if (ra !== rb) parent[ra] = rb;
  };

  const triCount = nIdx > 0 ? Math.floor(nIdx / 3) : Math.floor(nVerts / 3);
  for (let t = 0; t < triCount; t++) {
    const i0 = nIdx > 0 ? idxArr[t * 3] : t * 3;
    const i1 = nIdx > 0 ? idxArr[t * 3 + 1] : t * 3 + 1;
    const i2 = nIdx > 0 ? idxArr[t * 3 + 2] : t * 3 + 2;
    const u0 = vToUnique[i0];
    const u1 = vToUnique[i1];
    const u2 = vToUnique[i2];
    unite(u0, u1);
    unite(u1, u2);
  }

  // Assign dense component IDs & compute per-island AABB
  const rootToComp = new Int32Array(uniqueCount).fill(-1);
  let numComps = 0;
  const vertComp = new Int32Array(nVerts);

  for (let i = 0; i < nVerts; i++) {
    const r = findRoot(vToUnique[i]);
    let cid = rootToComp[r];
    if (cid === -1) {
      cid = numComps++;
      rootToComp[r] = cid;
    }
    vertComp[i] = cid;
  }

  const cMinX = new Float32Array(numComps).fill(Infinity);
  const cMaxX = new Float32Array(numComps).fill(-Infinity);
  const cMinY = new Float32Array(numComps).fill(Infinity);
  const cMaxY = new Float32Array(numComps).fill(-Infinity);
  const cMinZ = new Float32Array(numComps).fill(Infinity);
  const cMaxZ = new Float32Array(numComps).fill(-Infinity);
  const cCount = new Int32Array(numComps);

  for (let i = 0; i < nVerts; i++) {
    const c = vertComp[i];
    const o = i * 3;
    const wx = wPos[o], wy = wPos[o + 1], wz = wPos[o + 2];
    if (wx < cMinX[c]) cMinX[c] = wx;
    if (wx > cMaxX[c]) cMaxX[c] = wx;
    if (wy < cMinY[c]) cMinY[c] = wy;
    if (wy > cMaxY[c]) cMaxY[c] = wy;
    if (wz < cMinZ[c]) cMinZ[c] = wz;
    if (wz > cMaxZ[c]) cMaxZ[c] = wz;
    cCount[c]++;
  }

  // Locate the 4 primary ground-touching round outer tire islands (LF=0, RF=1, LR=2, RR=3)
  const bestTireComp = new Int32Array(4).fill(-1);
  const bestTireScore = new Float32Array(4);
  const minWheelX = carWidth * 0.24;
  const minWheelZ = carLength * 0.14;
  const maxWheelZ = carLength * 0.46;

  for (let c = 0; c < numComps; c++) {
    if (cCount[c] < 36) continue;
    const minY = cMinY[c];
    if (minY > 0.085) continue; // Outer rubber tire touches ground!
    const spanX = cMaxX[c] - cMinX[c];
    const spanY = cMaxY[c] - minY;
    const spanZ = cMaxZ[c] - cMinZ[c];

    // Tire must be circular in Y-Z (diameter 0.34m..0.88m) and narrow in X (0.05m..0.44m)
    if (spanY < 0.34 || spanY > 0.88 || spanZ < 0.34 || spanZ > 0.88) continue;
    if (spanX < 0.05 || spanX > 0.44) continue;
    if (Math.abs(spanY - spanZ) / Math.max(spanY, spanZ) > 0.24) continue;

    const cx = (cMinX[c] + cMaxX[c]) * 0.5;
    const cz = (cMinZ[c] + cMaxZ[c]) * 0.5;
    if (Math.abs(cx) < minWheelX || Math.abs(cz) < minWheelZ || Math.abs(cz) > maxWheelZ) continue;

    const q = (cx >= 0 ? 1 : 0) + (cz >= 0 ? 2 : 0);
    // Prefer the largest-diameter outer tire touching the ground (so inner rims never shrink wheelR!)
    const score = Math.max(spanY, spanZ) - minY * 1.5;
    if (score > bestTireScore[q]) {
      bestTireScore[q] = score;
      bestTireComp[q] = c;
    }
  }

  if (
    bestTireComp[0] === -1 ||
    bestTireComp[1] === -1 ||
    bestTireComp[2] === -1 ||
    bestTireComp[3] === -1
  ) {
    return [];
  }

  // Derive sub-millimeter EXACT axle centers & radius directly from the 4 real tire islands!
  const tireCenterX = [0, 1, 2, 3].map((q) => (cMinX[bestTireComp[q]] + cMaxX[bestTireComp[q]]) * 0.5);
  const tireCenterY = [0, 1, 2, 3].map((q) => (cMinY[bestTireComp[q]] + cMaxY[bestTireComp[q]]) * 0.5);
  const tireCenterZ = [0, 1, 2, 3].map((q) => (cMinZ[bestTireComp[q]] + cMaxZ[bestTireComp[q]]) * 0.5);
  const tireRadii = [0, 1, 2, 3].map((q) => {
    const c = bestTireComp[q];
    return Math.max(cMaxY[c] - cMinY[c], cMaxZ[c] - cMinZ[c]) * 0.5;
  });
  const tireWidths = [0, 1, 2, 3].map((q) => cMaxX[bestTireComp[q]] - cMinX[bestTireComp[q]]);

  const frontZ = (tireCenterZ[0] + tireCenterZ[1]) * 0.5;
  const rearZ = (tireCenterZ[2] + tireCenterZ[3]) * 0.5;
  const wheelY = (tireCenterY[0] + tireCenterY[1] + tireCenterY[2] + tireCenterY[3]) * 0.25;
  const halfTrack =
    (Math.abs(tireCenterX[0]) +
      Math.abs(tireCenterX[1]) +
      Math.abs(tireCenterX[2]) +
      Math.abs(tireCenterX[3])) *
    0.25;
  const wheelR = (tireRadii[0] + tireRadii[1] + tireRadii[2] + tireRadii[3]) * 0.25;
  const avgTireW = (tireWidths[0] + tireWidths[1] + tireWidths[2] + tireWidths[3]) * 0.25;

  const centers: Array<{ key: string; x: number; y: number; z: number; isFront: boolean }> = [
    { key: 'LF', x: -halfTrack, y: wheelY, z: frontZ, isFront: true },
    { key: 'RF', x: halfTrack, y: wheelY, z: frontZ, isFront: true },
    { key: 'LR', x: -halfTrack, y: wheelY, z: rearZ, isFront: false },
    { key: 'RR', x: halfTrack, y: wheelY, z: rearZ, isFront: false },
  ];

  // Candidate wheel-corner assignment per whole island (4 = body/fenders, 0..3 = LF/RF/LR/RR wheel)
  const compBucket = new Int8Array(numComps).fill(4);
  const maxIslandDia = wheelR * 2.22;
  const maxIslandWidth = Math.max(0.36, avgTireW * 1.48);
  const minWheelInnerX = halfTrack - avgTireW * 0.85;
  const maxWheelOuterX = halfTrack + avgTireW * 0.85;

  for (let c = 0; c < numComps; c++) {
    const spanX = cMaxX[c] - cMinX[c];
    const spanY = cMaxY[c] - cMinY[c];
    const spanZ = cMaxZ[c] - cMinZ[c];

    // Any large body shell, fender panel, door, bumper, or chassis is IMMEDIATELY kept intact as body!
    if (spanX > maxIslandWidth || spanY > maxIslandDia || spanZ > maxIslandDia) continue;
    if (cMaxY[c] > wheelY + wheelR * 1.12) continue;

    const cx = (cMinX[c] + cMaxX[c]) * 0.5;
    const cy = (cMinY[c] + cMaxY[c]) * 0.5;
    const cz = (cMinZ[c] + cMaxZ[c]) * 0.5;
    const ax = Math.abs(cx);
    if (ax < minWheelInnerX || ax > maxWheelOuterX) continue;

    const isRight = cx >= 0 ? 1 : 0;
    const dzF = cz - frontZ;
    const dzR = cz - rearZ;
    const dy = cy - wheelY;
    const distF = Math.hypot(dy, dzF);
    const distR = Math.hypot(dy, dzR);

    if (distF < wheelR * 0.58 && distF <= distR) {
      compBucket[c] = isRight; // 0 = LF, 1 = RF
    } else if (distR < wheelR * 0.58) {
      compBucket[c] = 2 + isRight; // 2 = LR, 3 = RR
    }
  }

  // Exact per-vertex radial verification: reject ANY candidate island that pokes outside the tire cylinder!
  const compMaxRadSq = new Float32Array(numComps);
  for (let i = 0; i < nVerts; i++) {
    const c = vertComp[i];
    const q = compBucket[c];
    if (q === 4) continue;
    const o = i * 3;
    const dy = wPos[o + 1] - centers[q].y;
    const dz = wPos[o + 2] - centers[q].z;
    const r2 = dy * dy + dz * dz;
    if (r2 > compMaxRadSq[c]) compMaxRadSq[c] = r2;
  }

  const maxAllowedRadSq = (wheelR * 1.07) * (wheelR * 1.07);
  for (let c = 0; c < numComps; c++) {
    if (compBucket[c] === 4) continue;
    // Never reject the 4 primary tire islands themselves; reject any stray arch/trim piece extending past tire radius
    if (
      c !== bestTireComp[0] &&
      c !== bestTireComp[1] &&
      c !== bestTireComp[2] &&
      c !== bestTireComp[3] &&
      compMaxRadSq[c] > maxAllowedRadSq
    ) {
      compBucket[c] = 4;
    }
  }

  // 5 output buckets: 0..3 = LF, RF, LR, RR wheels; 4 = completely intact car body!
  const buckets = Array.from({ length: 5 }, () => ({
    remap: new Int32Array(nVerts).fill(-1),
    pos: [] as number[],
    norm: [] as number[],
    uv: [] as number[],
    idx: [] as number[],
    nextVert: 0,
  }));

  const hasUvs = nUvs >= nVerts;

  const pushBucketVert = (bIdx: number, origIdx: number, ox: number, oy: number, oz: number): number => {
    const b = buckets[bIdx];
    const existing = b.remap[origIdx];
    if (existing !== -1) return existing;
    const o = origIdx * 3;
    b.pos.push(wPos[o] - ox, wPos[o + 1] - oy, wPos[o + 2] - oz);
    if (wNorm) {
      b.norm.push(wNorm[o], wNorm[o + 1], wNorm[o + 2]);
    }
    if (hasUvs) {
      b.uv.push(uvArr[origIdx * 2], uvArr[origIdx * 2 + 1]);
    }
    const ni = b.nextVert++;
    b.remap[origIdx] = ni;
    return ni;
  };

  for (let t = 0; t < triCount; t++) {
    const i0 = nIdx > 0 ? idxArr[t * 3] : t * 3;
    const i1 = nIdx > 0 ? idxArr[t * 3 + 1] : t * 3 + 1;
    const i2 = nIdx > 0 ? idxArr[t * 3 + 2] : t * 3 + 2;

    // Every triangle belongs 100% cleanly to its connected island's bucket!
    const bIdx = compBucket[vertComp[i0]];
    const ox = bIdx < 4 ? centers[bIdx].x : 0;
    const oy = bIdx < 4 ? centers[bIdx].y : 0;
    const oz = bIdx < 4 ? centers[bIdx].z : 0;

    const n0 = pushBucketVert(bIdx, i0, ox, oy, oz);
    const n1 = pushBucketVert(bIdx, i1, ox, oy, oz);
    const n2 = pushBucketVert(bIdx, i2, ox, oy, oz);
    if (flipWinding) {
      buckets[bIdx].idx.push(n0, n2, n1);
    } else {
      buckets[bIdx].idx.push(n0, n1, n2);
    }
  }

  // Verify all 4 wheels & body captured meaningful geometry before committing
  if (
    buckets[0].idx.length < 60 ||
    buckets[1].idx.length < 60 ||
    buckets[2].idx.length < 60 ||
    buckets[3].idx.length < 60 ||
    buckets[4].idx.length < 300
  ) {
    return [];
  }

  const buildBucketMesh = (b: (typeof buckets)[number]): pc.Mesh => {
    const mesh = new pc.Mesh(device);
    mesh.setPositions(b.pos);
    if (b.norm.length === b.pos.length) {
      mesh.setNormals(b.norm);
    } else {
      mesh.setNormals(pc.calculateNormals(b.pos, b.idx));
    }
    if (b.uv.length === (b.pos.length / 3) * 2) {
      mesh.setUvs(0, b.uv);
    }
    mesh.setIndices(b.idx);
    mesh.update(pc.PRIMITIVE_TRIANGLES);
    return mesh;
  };

  // Hide the original monolithic mesh and mount the 100% intact wheel-free body mesh directly on wrapper
  targetMi.visible = false;
  const bodyEnt = new pc.Entity('Body_SeparatedMesh');
  bodyEnt.addComponent('render', {
    meshInstances: [new pc.MeshInstance(buildBucketMesh(buckets[4]), srcMat)],
    castShadows: true,
    receiveShadows: true,
  });
  wrapper.addChild(bodyEnt);

  const rigs: WheelRig[] = [];
  for (let i = 0; i < 4; i++) {
    const c = centers[i];
    const steerPivot = new pc.Entity(`Wheel_${c.key}_Steer`);
    steerPivot.setLocalPosition(c.x, c.y, c.z);
    wrapper.addChild(steerPivot);

    const spinPivot = new pc.Entity(`Wheel_${c.key}_Spin`);
    steerPivot.addChild(spinPivot);

    const wheelEnt = new pc.Entity(`Wheel_${c.key}_Mesh`);
    wheelEnt.addComponent('render', {
      meshInstances: [new pc.MeshInstance(buildBucketMesh(buckets[i]), srcMat)],
      castShadows: true,
      receiveShadows: true,
    });
    spinPivot.addChild(wheelEnt);

    rigs.push({
      steerPivot,
      spinPivot,
      isFront: c.isFront,
      radius: wheelR,
    });
  }

  // Also attach any companion wheel rims/hubcaps living in secondary meshes (e.g. multi-mesh Gentra/sedans)
  attachCompanionWheelParts(device, wrapper, renderComps, rigs, centers, wheelR, avgTireW);

  return rigs;
}

// ============================================================================
// Car Fleet Manager (Real User .glb Cars ONLY — Blue Boxy Car Removed!)
// ============================================================================
export class PlayCanvasCarFleet {
  public readonly app: pc.Application;
  public readonly root: pc.Entity;
  public cars: PlayCanvasCar[] = [];
  public activeCarId: string | null = null;
  public manifestPeople: SpecialAssetManifestItem[] = [];
  public manifestCharacter: SpecialAssetManifestItem | null = null;
  public manifestZombie: SpecialAssetManifestItem | null = null;
  public manifestSoldier: SpecialAssetManifestItem | null = null;
  public manifestTashkent: SpecialAssetManifestItem | null = null;
  public manifestRegiston: SpecialAssetManifestItem | null = null;

  private shadowMat: pc.StandardMaterial;
  private nitroOuterMat: pc.StandardMaterial;
  private nitroCoreMat: pc.StandardMaterial;
  private localCounter = 0;
  private loadedContainers = new Map<string, { resource: pc.ContainerResource; name: string }>();

  constructor(app: pc.Application) {
    this.app = app;
    this.root = new pc.Entity('CarFleetRoot');
    this.app.root.addChild(this.root);

    try {
      const base = typeof window !== 'undefined' ? window.location.href : '';
      const jsUrl = base ? new URL('./draco/gltf/draco_wasm_wrapper.js', base).href : './draco/gltf/draco_wasm_wrapper.js';
      const wasmUrl = base ? new URL('./draco/gltf/draco_decoder.wasm', base).href : './draco/gltf/draco_decoder.wasm';
      pc.dracoInitialize({
        jsUrl,
        wasmUrl,
        numWorkers: 2,
        lazyInit: false,
      });
    } catch (err) {
      console.warn('[PlayCanvasCarFleet] Draco init warning:', err);
    }

    const shadowTex = createShadowPlaneTexture(app.graphicsDevice);
    const sm = new pc.StandardMaterial();
    sm.diffuse.set(1, 1, 1);
    sm.diffuseMap = shadowTex;
    sm.opacityMap = shadowTex;
    sm.opacityMapChannel = 'a';
    sm.blendType = pc.BLEND_NORMAL;
    sm.depthWrite = false;
    sm.useLighting = false;
    sm.useFog = false;
    sm.update();
    this.shadowMat = sm;

    const nOuter = new pc.StandardMaterial();
    nOuter.diffuse.set(0.15, 0.68, 1.0);
    nOuter.emissive.set(0.22, 0.78, 1.0);
    nOuter.emissiveIntensity = 3.2;
    nOuter.opacity = 0.78;
    nOuter.blendType = pc.BLEND_ADDITIVE;
    nOuter.depthWrite = false;
    nOuter.useLighting = false;
    nOuter.update();
    this.nitroOuterMat = nOuter;

    const nCore = new pc.StandardMaterial();
    nCore.diffuse.set(1.0, 0.94, 0.75);
    nCore.emissive.set(1.0, 0.86, 0.45);
    nCore.emissiveIntensity = 4.0;
    nCore.opacity = 0.92;
    nCore.blendType = pc.BLEND_ADDITIVE;
    nCore.depthWrite = false;
    nCore.useLighting = false;
    nCore.update();
    this.nitroCoreMat = nCore;
  }

  private getBay(idx: number): { x: number; z: number; yaw: number } {
    if (idx < PARKING_BAYS.length) return PARKING_BAYS[idx];
    const extra = idx - PARKING_BAYS.length;
    return {
      x: -18 + (extra % 6) * 7.2,
      z: 69 + Math.floor(extra / 6) * 8,
      yaw: 0,
    };
  }

  private normalizeGlbEntity(rawEntity: pc.Entity, carName: string): {
    wrapper: pc.Entity;
    wheels: WheelRig[];
    width: number;
    height: number;
    length: number;
  } {
    const wrapper = new pc.Entity('NormalizedGlbWrapper');
    const orientGroup = new pc.Entity('CarOrientGroup');
    orientGroup.addChild(rawEntity);
    wrapper.addChild(orientGroup);

    this.app.root.addChild(wrapper);

    // 1. Hide exported collision / GTA ColMesh helper meshes & tune HDR clearcoat reflections
    const renderComps = rawEntity.findComponents('render') as pc.RenderComponent[];
    for (const rc of renderComps) {
      if (HELPER_MESH_RE.test(rc.entity.name || '')) {
        rc.enabled = false;
        rc.entity.enabled = false;
        continue;
      }
      rc.castShadows = true;
      rc.receiveShadows = true;
      for (const mi of rc.meshInstances) {
        const mat = mi.material;
        if (mat instanceof pc.StandardMaterial) {
          mat.envAtlas = null;
          // Convert KHR_materials_transmission glass into crisp translucent automotive glass (avoids uSceneColorMap errors & GPU overhead)
          if (mat.useDynamicRefraction || mat.refraction > 0) {
            mat.useDynamicRefraction = false;
            mat.refraction = 0;
            mat.opacity = Math.min(mat.opacity > 0.05 ? mat.opacity : 0.42, 0.46);
            mat.blendType = pc.BLEND_NORMAL;
            mat.depthWrite = false;
            mat.gloss = Math.max(mat.gloss, 0.92);
          }
          if (mat.gloss < 0.35 && !/tire|rubber|wheel|seat|interior/i.test(mat.name || '')) {
            mat.gloss = Math.max(mat.gloss, 0.52);
          }
          mat.update();
        }
      }
    }

    const computeVisibleBounds = (node: pc.Entity): pc.BoundingBox | null => {
      node.getWorldTransform();
      const comps = node.findComponents('render') as pc.RenderComponent[];
      let combined: pc.BoundingBox | null = null;
      const tmp = new pc.BoundingBox();
      for (const rc of comps) {
        if (!rc.enabled || !rc.entity.enabled) continue;
        for (const mi of rc.meshInstances) {
          if (!mi.visible || !mi.mesh) continue;
          tmp.setFromTransformedAabb(mi.mesh.aabb, mi.node.getWorldTransform());
          if (!combined) combined = tmp.clone();
          else combined.add(tmp);
        }
      }
      return combined;
    };

    const rawBounds = computeVisibleBounds(rawEntity);
    if (rawBounds) {
      const sizeX = Math.max(rawBounds.halfExtents.x * 2, 0.001);
      const sizeZ = Math.max(rawBounds.halfExtents.z * 2, 0.001);
      const maxHoriz = Math.max(sizeX, sizeZ);
      const targetLen = /damas|matiz/i.test(carName)
        ? 3.55
        : /malibu/i.test(carName)
          ? 4.68
          : TARGET_CAR_LENGTH;
      const scale = targetLen / maxHoriz;
      orientGroup.setLocalScale(scale, scale, scale);

      // Align long axis along -Z (forward).
      // - X-aligned cars (like Damas with front at -X): -90 deg sends -X -> -Z
      // - +Z-facing cars (Matiz, Malibu with headlights at +Z): 180 deg sends +Z -> -Z
      // - Gentra & Cobalt natively face -Z already (0 deg)
      if (sizeX > sizeZ * 1.12) {
        orientGroup.setLocalEulerAngles(0, -90, 0);
      } else if (/matiz|malibu/i.test(carName)) {
        orientGroup.setLocalEulerAngles(0, 180, 0);
      }

      const scaledBounds = computeVisibleBounds(orientGroup);
      if (scaledBounds) {
        const minY = scaledBounds.center.y - scaledBounds.halfExtents.y;
        orientGroup.setLocalPosition(-scaledBounds.center.x, -minY, -scaledBounds.center.z);
      }
    }

    const finalBounds = computeVisibleBounds(wrapper);
    const width = finalBounds ? Math.max(1.35, Math.min(2.5, finalBounds.halfExtents.x * 2)) : 1.9;
    const height = finalBounds ? Math.max(1.15, Math.min(2.4, finalBounds.halfExtents.y * 2)) : 1.5;
    const length = finalBounds ? Math.max(2.8, Math.min(5.8, finalBounds.halfExtents.z * 2)) : 4.45;

    // 2. REAL WHEEL EXTRACTION (Spin + Front Steering for Cobalt, Damas, Matiz & all future GLBs!)
    wrapper.getWorldTransform();
    let wheels = extractGpuInstancedWheels(this.app.graphicsDevice, wrapper, renderComps);
    if (wheels.length < 4) {
      const merged = extractMergedFourCornerWheels(
        this.app.graphicsDevice,
        wrapper,
        renderComps,
        width,
        length
      );
      if (merged.length >= 4) wheels = merged;
    }
    if (wheels.length < 2) {
      const named = extractNamedWheelEntities(this.app.graphicsDevice, wrapper, renderComps);
      if (named.length > 0) wheels = named;
    }
    if (wheels.length < 4) {
      const embedded = extractEmbeddedBodyWheels(
        this.app.graphicsDevice,
        wrapper,
        renderComps,
        width,
        length
      );
      if (embedded.length === 4) wheels = embedded;
    }

    this.app.root.removeChild(wrapper);
    return { wrapper, wheels, width, height, length };
  }

  private buildExhaustNitroFlames(parentWrapper: pc.Entity, carWidth: number, carLength: number): pc.Entity[] {
    const flames: pc.Entity[] = [];
    const offsets = [-carWidth * 0.25, carWidth * 0.25];
    const exhaustZ = carLength * 0.5 + 0.08;

    for (let i = 0; i < offsets.length; i++) {
      const flameGroup = new pc.Entity(`NitroExhaust_${i}`);
      flameGroup.setLocalPosition(offsets[i], 0.30, exhaustZ);
      flameGroup.enabled = false;

      const outer = new pc.Entity('FlameOuter');
      outer.setLocalPosition(0, 0, 0.38);
      outer.setLocalEulerAngles(90, 0, 0);
      outer.setLocalScale(0.18, 0.85, 0.18);
      outer.addComponent('render', {
        type: 'cone',
        material: this.nitroOuterMat,
        castShadows: false,
        receiveShadows: false,
      });
      flameGroup.addChild(outer);

      const core = new pc.Entity('FlameCore');
      core.setLocalPosition(0, 0, 0.22);
      core.setLocalEulerAngles(90, 0, 0);
      core.setLocalScale(0.10, 0.48, 0.10);
      core.addComponent('render', {
        type: 'cone',
        material: this.nitroCoreMat,
        castShadows: false,
        receiveShadows: false,
      });
      flameGroup.addChild(core);

      parentWrapper.addChild(flameGroup);
      flames.push(flameGroup);
    }
    return flames;
  }

  private registerCarEntity(opts: {
    id: string;
    name: string;
    source: 'models' | 'local';
    modelWrapper: pc.Entity;
    wheels: WheelRig[];
    width: number;
    height: number;
    length: number;
  }): PlayCanvasCar {
    const bay = this.getBay(this.cars.length);

    const root = new pc.Entity(`DrivableCar_${opts.id}`);
    root.setLocalPosition(bay.x, 0.04, bay.z);
    root.setLocalEulerAngles(0, bay.yaw, 0);

    const tiltPivot = new pc.Entity('CarTiltPivot');
    const userAdjust = new pc.Entity('CarUserAdjust');
    userAdjust.addChild(opts.modelWrapper);
    tiltPivot.addChild(userAdjust);
    root.addChild(tiltPivot);

    const nitroFlames = this.buildExhaustNitroFlames(opts.modelWrapper, opts.width, opts.length);
    const damageRig = new CarDamageRig(this.app.graphicsDevice, opts.modelWrapper, opts.length);

    const shadowPlane = new pc.Entity('CarContactShadow');
    shadowPlane.setLocalPosition(0, 0.03, 0);
    shadowPlane.setLocalScale(opts.width * 1.32, 1, opts.length * 1.18);
    shadowPlane.addComponent('render', {
      type: 'plane',
      material: this.shadowMat,
      castShadows: false,
      receiveShadows: false,
    });
    root.addChild(shadowPlane);

    this.root.addChild(root);

    const car: PlayCanvasCar = {
      id: opts.id,
      name: opts.name,
      source: opts.source,
      root,
      tiltPivot,
      userAdjust,
      wheels: opts.wheels,
      nitroFlames,
      damageRig,
      spawnX: bay.x,
      spawnZ: bay.z,
      spawnYaw: bay.yaw,
      x: bay.x,
      y: 0.04,
      z: bay.z,
      yaw: bay.yaw,
      flip180: false,
      scaleMul: 1.0,
      carWidth: opts.width,
      carHeight: opts.height,
      carLength: opts.length,
    };
    this.cars.push(car);
    return car;
  }

  private loadGlbContainer(url: string, name: string): Promise<pc.ContainerResource> {
    return new Promise((resolve, reject) => {
      const asset = new pc.Asset(name, 'container', { url });
      asset.once('load', () => {
        const resource = asset.resource as pc.ContainerResource | null;
        if (!resource) {
          reject(new Error(`Empty GLB container for ${name}`));
          return;
        }
        resolve(resource);
      });
      asset.once('error', (err) => {
        reject(new Error(String(err || `Failed to load ${url}`)));
      });
      this.app.assets.add(asset);
      this.app.assets.load(asset);
    });
  }

  public async fetchManifest(): Promise<ModelsManifest> {
    try {
      const res = await fetch('./models/manifest.json', { cache: 'no-cache' });
      if (res.ok) {
        const json = await res.json();
        const cars = Array.isArray(json?.cars) ? json.cars : [];
        const people = Array.isArray(json?.people) ? json.people : [];
        this.manifestPeople = people;
        this.manifestCharacter = json?.character || null;
        this.manifestZombie = json?.zombie || null;
        this.manifestSoldier = json?.soldier || null;
        this.manifestTashkent = json?.landmarkTashkent || null;
        this.manifestRegiston = json?.landmarkRegiston || null;
        return {
          version: json?.version ?? 5,
          cars,
          people,
          character: this.manifestCharacter,
          zombie: this.manifestZombie,
          soldier: this.manifestSoldier,
          landmarkTashkent: this.manifestTashkent,
          landmarkRegiston: this.manifestRegiston,
        };
      }
    } catch {
      // Ignore
    }
    return {
      cars: [],
      people: [],
      character: null,
      zombie: null,
      soldier: null,
      landmarkTashkent: null,
      landmarkRegiston: null,
    };
  }

  public async loadAllFromManifest(
    manifest: ModelsManifest,
    onProgress?: (label: string, pct: number) => void
  ): Promise<PlayCanvasCar[]> {
    const manifestCars = manifest.cars || [];
    const total = Math.max(1, manifestCars.length);

    for (let i = 0; i < manifestCars.length; i++) {
      const item = manifestCars[i];
      onProgress?.(`Loading ${item.name}…`, 56 + Math.round(((i + 0.35) / total) * 34));
      try {
        const container = await this.loadGlbContainer(item.url, item.fileName);
        this.loadedContainers.set(item.id, { resource: container, name: item.name });
        const raw = container.instantiateRenderEntity({ castShadows: true, receiveShadows: true });
        const norm = this.normalizeGlbEntity(raw, item.name);
        this.registerCarEntity({
          id: item.id,
          name: item.name,
          source: 'models',
          modelWrapper: norm.wrapper,
          wheels: norm.wheels,
          width: norm.width,
          height: norm.height,
          length: norm.length,
        });
      } catch (err) {
        console.warn(`[PlayCanvasCarFleet] Could not load ${item.fileName}:`, err);
      }
      onProgress?.(`Loaded ${item.name}`, 56 + Math.round(((i + 1) / total) * 34));
    }

    if (this.cars.length > 0 && !this.activeCarId) {
      this.activeCarId = this.cars[0].id;
    }

    return this.cars;
  }

  /**
   * Spawns live AI traffic cars on the city roads using the user's OWN .glb car models
   * with steering front wheels, real-time crash denting, UZ plates & cabin-fitted human drivers!
   */
  public async spawnUserCarsAsRoadTraffic(world: OpenWorldHandle, isMobile: boolean): Promise<void> {
    const entries = Array.from(this.loadedContainers.values());
    if (entries.length === 0) return;

    const rpmRes = await getSharedRpmHumanGlb(this.app);

    const totalTraffic = isMobile ? Math.min(4, entries.length * 2) : Math.min(6, entries.length * 3);
    for (let i = 0; i < totalTraffic; i++) {
      const src = entries[i % entries.length];
      try {
        const raw = src.resource.instantiateRenderEntity({ castShadows: !isMobile, receiveShadows: true });
        const norm = this.normalizeGlbEntity(raw, src.name);

        const holder = new pc.Entity(`TrafficUserCar_${src.name}_${i}`);
        holder.addChild(norm.wrapper);

        // Seat a real human driver STRICTLY inside the cabin below the roof!
        const driver = createSeatedDriverEntity(
          this.app,
          i,
          norm.width,
          norm.height,
          norm.length,
          src.name,
          rpmRes
        );
        norm.wrapper.addChild(driver);

        // Attach real-time 3D crash denting to every AI traffic car too!
        const damageRig = new CarDamageRig(this.app.graphicsDevice, norm.wrapper, norm.length);

        const sp = new pc.Entity('TrafficShadow');
        sp.setLocalPosition(0, 0.03, 0);
        sp.setLocalScale(norm.width * 1.3, 1, norm.length * 1.15);
        sp.addComponent('render', {
          type: 'plane',
          material: this.shadowMat,
          castShadows: false,
          receiveShadows: false,
        });
        holder.addChild(sp);

        const routeIndex = i % 3;
        const phase = (i * 0.27 + 0.12) % 1;
        const speed = 10.5 + (i % 3) * 1.6;
        world.registerTrafficCar(
          holder,
          norm.wheels.map((w) => ({
            steerPivot: w.steerPivot,
            spinPivot: w.spinPivot,
            isFront: w.isFront,
            radius: w.radius,
          })),
          routeIndex,
          phase,
          speed,
          { damageRig, carWidth: norm.width, carLength: norm.length }
        );
      } catch (err) {
        console.warn('[PlayCanvasCarFleet] Could not spawn road traffic clone:', err);
      }
    }
  }

  public async importLocalGlbFile(file: File, world?: OpenWorldHandle): Promise<PlayCanvasCar> {
    const blobUrl = URL.createObjectURL(file);
    try {
      this.localCounter += 1;
      const cleanName = file.name
        .replace(/\.glb$/i, '')
        .replace(/(?:[_-](?:opt|optimized|draco|compressed|lowpoly))+$/i, '')
        .replace(/[_-]+/g, ' ')
        .trim();
      const displayName = cleanName
        ? cleanName
            .split(/\s+/)
            .map((w) => (w.length <= 3 ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
            .join(' ')
        : `Custom Car ${this.localCounter}`;

      const container = await this.loadGlbContainer(blobUrl, file.name);
      const id = `local_${Date.now()}_${this.localCounter}`;
      this.loadedContainers.set(id, { resource: container, name: displayName });

      const raw = container.instantiateRenderEntity({ castShadows: true, receiveShadows: true });
      const norm = this.normalizeGlbEntity(raw, displayName);
      const car = this.registerCarEntity({
        id,
        name: displayName,
        source: 'local',
        modelWrapper: norm.wrapper,
        wheels: norm.wheels,
        width: norm.width,
        height: norm.height,
        length: norm.length,
      });

      if (world) {
        try {
          const rpmRes = await getSharedRpmHumanGlb(this.app);
          const tRaw = container.instantiateRenderEntity({ castShadows: false, receiveShadows: true });
          const tNorm = this.normalizeGlbEntity(tRaw, displayName);
          const holder = new pc.Entity(`TrafficLocalCar_${displayName}`);
          holder.addChild(tNorm.wrapper);
          tNorm.wrapper.addChild(
            createSeatedDriverEntity(this.app, this.localCounter, tNorm.width, tNorm.height, tNorm.length, displayName, rpmRes)
          );
          const damageRig = new CarDamageRig(this.app.graphicsDevice, tNorm.wrapper, tNorm.length);
          world.registerTrafficCar(
            holder,
            tNorm.wheels.map((w) => ({
              steerPivot: w.steerPivot,
              spinPivot: w.spinPivot,
              isFront: w.isFront,
              radius: w.radius,
            })),
            1,
            Math.random(),
            11.0,
            { damageRig, carWidth: tNorm.width, carLength: tNorm.length }
          );
        } catch {
          // Ignore traffic clone errors
        }
      }

      return car;
    } finally {
      setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
    }
  }

  public getCarById(id: string | null): PlayCanvasCar | null {
    if (!id) return null;
    return this.cars.find((c) => c.id === id) || null;
  }

  public getActiveCar(): PlayCanvasCar | null {
    return this.getCarById(this.activeCarId) || this.cars[0] || null;
  }

  public findNearestCar(x: number, z: number, maxDist: number): PlayCanvasCar | null {
    let best: PlayCanvasCar | null = null;
    let bestDistSq = maxDist * maxDist;
    for (const c of this.cars) {
      const dx = c.x - x;
      const dz = c.z - z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = c;
      }
    }
    return best;
  }

  public flipCar180(carId: string): PlayCanvasCar | null {
    const car = this.getCarById(carId);
    if (!car) return null;
    car.flip180 = !car.flip180;
    car.userAdjust.setLocalEulerAngles(0, car.flip180 ? 180 : 0, 0);
    return car;
  }

  public scaleCar(carId: string, delta: number): PlayCanvasCar | null {
    const car = this.getCarById(carId);
    if (!car) return null;
    car.scaleMul = Math.max(0.5, Math.min(2.0, Number((car.scaleMul + delta).toFixed(2))));
    car.userAdjust.setLocalScale(car.scaleMul, car.scaleMul, car.scaleMul);
    return car;
  }

  public getSummaries(): CarSummary[] {
    return this.cars.map((c) => ({
      id: c.id,
      name: c.name,
      source: c.source,
      flip180: c.flip180,
      scaleMul: c.scaleMul,
      wheelCount: c.wheels.length,
    }));
  }
}
