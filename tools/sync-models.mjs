import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_MODELS_DIR = path.join(ROOT_DIR, 'models');
const PUBLIC_MODELS_DIR = path.join(ROOT_DIR, 'public', 'models');
const SOURCE_SOUNDS_DIR = path.join(ROOT_DIR, 'sounds');
const PUBLIC_SOUNDS_DIR = path.join(ROOT_DIR, 'public', 'sounds');

const CHARACTER_RE = /^character(?:[_-].*)?\.glb$/i;
const PEOPLE_RE = /^people\d*(?:[_-].*)?\.glb$/i;
const ZOMBIE_RE = /^zombie(?:[_-].*)?\.glb$/i;
const SOLDIER_RE = /^soldier(?:[_-].*)?\.glb$/i;
const TASHKENT_RE = /^(?:tashkent|toshkent|teleminora)(?:[_-].*)?\.glb$/i;
const REGISTON_RE = /^(?:registon|registan)(?:[_-].*)?\.glb$/i;

const SOUND_FOLDERS = [
  'hit',
  'fall',
  'npc_voice',
  'car_enter',
  'car_crash',
  'engine_malibu',
  'engine_gentra',
  'engine_cobalt',
  'engine_other_cars',
];
const AUDIO_EXT_RE = /\.(?:mp3|wav|ogg|m4a|aac|flac|webm)$/i;

function formatCarName(filename) {
  const base = filename
    .replace(/\.glb$/i, '')
    .replace(/(?:[_-](?:opt|optimized|draco|compressed|lowpoly))+$/i, '');
  const cleaned = base
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Custom Car';
  return cleaned
    .split(' ')
    .map((word) => {
      if (word.length <= 3 && /^[a-z0-9]+$/i.test(word)) {
        return word.toUpperCase();
      }
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
}

function slugify(filename) {
  return (
    'car_' +
    filename
      .replace(/\.glb$/i, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
  );
}

async function listGlbFiles(dirPath) {
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && /\.glb$/i.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

import zlib from 'node:zlib';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function makeSolidPng1x1(r, g, b, a = 255) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const rawScanline = Buffer.from([0, r, g, b, a]);
  const idat = zlib.deflateSync(rawScanline);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

const FLAT_NORMAL_PNG = makeSolidPng1x1(128, 128, 255, 255);
const NEUTRAL_MAP_PNG = makeSolidPng1x1(255, 200, 128, 255);

function hasValidImageMagic(slice) {
  if (slice.length >= 12 && slice.toString('ascii', 0, 4) === 'RIFF' && slice.toString('ascii', 8, 12) === 'WEBP') {
    return true;
  }
  if (slice.length >= 8 && slice[0] === 0x89 && slice[1] === 0x50 && slice[2] === 0x4e && slice[3] === 0x47) {
    return true;
  }
  if (slice.length >= 3 && slice[0] === 0xff && slice[1] === 0xd8 && slice[2] === 0xff) {
    return true;
  }
  return false;
}

/**
 * Repairs any corrupted embedded WebP/PNG/JPEG textures inside a GLB binary in-place
 * (e.g. truncated/missing RIFF headers that cause Chrome createImageBitmap InvalidStateError).
 */
async function repairCorruptedGlbTextures(glbPath) {
  const buf = await fs.readFile(glbPath);
  if (buf.length < 28 || buf.readUInt32LE(0) !== 0x46546c67) return 0;

  const jsonLen = buf.readUInt32LE(12);
  if (buf.readUInt32LE(16) !== 0x4e4f534a) return 0;
  const gltf = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
  if (!Array.isArray(gltf.images) || gltf.images.length === 0) return 0;

  const binChunkOff = 20 + jsonLen;
  if (binChunkOff + 8 > buf.length || buf.readUInt32LE(binChunkOff + 4) !== 0x004e4942) return 0;
  const binLen = buf.readUInt32LE(binChunkOff);
  const binData = buf.subarray(binChunkOff + 8, binChunkOff + 8 + binLen);

  // Identify which image indices are used as normal maps
  const normalImgIndices = new Set();
  for (const mat of gltf.materials || []) {
    const ntIdx = mat?.normalTexture?.index;
    if (ntIdx != null && gltf.textures?.[ntIdx]) {
      const t = gltf.textures[ntIdx];
      const srcIdx = t.source ?? t.extensions?.EXT_texture_webp?.source;
      if (srcIdx != null) normalImgIndices.add(srcIdx);
    }
  }

  const extraChunks = [];
  let extraOffset = binData.length;
  // Ensure appended chunks start 4-byte aligned
  const alignPad0 = (4 - (extraOffset % 4)) % 4;
  if (alignPad0 > 0) {
    extraChunks.push(Buffer.alloc(alignPad0));
    extraOffset += alignPad0;
  }

  let repairedCount = 0;
  for (let i = 0; i < gltf.images.length; i++) {
    const img = gltf.images[i];
    if (img.bufferView == null) continue;
    const bv = gltf.bufferViews?.[img.bufferView];
    if (!bv) continue;
    const start = bv.byteOffset || 0;
    const slice = binData.subarray(start, start + bv.byteLength);
    if (hasValidImageMagic(slice)) continue;

    // Replace corrupted image bytes with a valid 1x1 PNG (flat normal for normal maps, neutral otherwise)
    const replacement = normalImgIndices.has(i) ? FLAT_NORMAL_PNG : NEUTRAL_MAP_PNG;
    const newBvIdx = gltf.bufferViews.length;
    gltf.bufferViews.push({
      buffer: bv.buffer ?? 0,
      byteOffset: extraOffset,
      byteLength: replacement.length,
    });
    extraChunks.push(replacement);
    extraOffset += replacement.length;
    const pad = (4 - (extraOffset % 4)) % 4;
    if (pad > 0) {
      extraChunks.push(Buffer.alloc(pad));
      extraOffset += pad;
    }

    img.bufferView = newBvIdx;
    img.mimeType = 'image/png';

    // Point any texture referencing this image via EXT_texture_webp to standard `source` (now PNG!)
    for (const tex of gltf.textures || []) {
      if (tex?.extensions?.EXT_texture_webp?.source === i) {
        tex.source = i;
        delete tex.extensions.EXT_texture_webp;
        if (Object.keys(tex.extensions).length === 0) {
          delete tex.extensions;
        }
      }
    }
    repairedCount++;
  }

  if (repairedCount === 0) return 0;

  const newBin = Buffer.concat([binData, ...extraChunks]);
  if (gltf.buffers?.[0]) {
    gltf.buffers[0].byteLength = newBin.length;
  }

  let jsonBuf = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  if (jsonPad > 0) {
    jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);
  }

  const totalLen = 12 + 8 + jsonBuf.length + 8 + newBin.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); // 'glTF'
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLen, 8);

  const jsonHdr = Buffer.alloc(8);
  jsonHdr.writeUInt32LE(jsonBuf.length, 0);
  jsonHdr.writeUInt32LE(0x4e4f534a, 4); // 'JSON'

  const binHdr = Buffer.alloc(8);
  binHdr.writeUInt32LE(newBin.length, 0);
  binHdr.writeUInt32LE(0x004e4942, 4); // 'BIN\0'

  await fs.writeFile(glbPath, Buffer.concat([header, jsonHdr, jsonBuf, binHdr, newBin]));
  console.log(`[sync-models] Repaired ${repairedCount} corrupted embedded texture(s) in ${path.basename(glbPath)}`);
  return repairedCount;
}

export async function syncModelsManifest() {
  await fs.mkdir(SOURCE_MODELS_DIR, { recursive: true });
  await fs.mkdir(PUBLIC_MODELS_DIR, { recursive: true });

  const rootGlbs = await listGlbFiles(SOURCE_MODELS_DIR);
  const rootSet = new Set(rootGlbs);

  // Repair any corrupted embedded textures and sync any .glb from /models/ -> /public/models/
  for (const fileName of rootGlbs) {
    const srcPath = path.join(SOURCE_MODELS_DIR, fileName);
    const destPath = path.join(PUBLIC_MODELS_DIR, fileName);
    const repaired = await repairCorruptedGlbTextures(srcPath);
    let needsCopy = repaired > 0;
    if (!needsCopy) {
      try {
        const [srcStat, destStat] = await Promise.all([fs.stat(srcPath), fs.stat(destPath)]);
        if (srcStat.size !== destStat.size || srcStat.mtimeMs > destStat.mtimeMs) {
          needsCopy = true;
        }
      } catch {
        needsCopy = true;
      }
    }
    if (needsCopy) {
      await fs.copyFile(srcPath, destPath);
    }
  }

  // Also sync any .lottie startup animations from /models/ -> /public/models/ (and /public/loading.lottie)
  try {
    const entries = await fs.readdir(SOURCE_MODELS_DIR, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isFile() || !/\.lottie$/i.test(e.name)) continue;
      const srcPath = path.join(SOURCE_MODELS_DIR, e.name);
      const destPublicModels = path.join(PUBLIC_MODELS_DIR, e.name);
      await fs.copyFile(srcPath, destPublicModels);
      if (/^loading\.lottie$/i.test(e.name)) {
        await fs.copyFile(srcPath, path.join(ROOT_DIR, 'public', 'loading.lottie'));
      }
    }
  } catch {
    // Ignore optional .lottie sync errors
  }

  // Also include any .glb placed directly inside /public/models/
  const publicGlbs = await listGlbFiles(PUBLIC_MODELS_DIR);
  const allFileNames = Array.from(new Set([...rootGlbs, ...publicGlbs])).sort((a, b) =>
    a.localeCompare(b)
  );

  const cars = [];
  const people = [];
  let character = null;
  let zombie = null;
  let soldier = null;
  let landmarkTashkent = null;
  let landmarkRegiston = null;

  for (let i = 0; i < allFileNames.length; i++) {
    const fileName = allFileNames[i];
    const destPath = path.join(PUBLIC_MODELS_DIR, fileName);
    let sizeBytes = 0;
    try {
      const st = await fs.stat(destPath);
      sizeBytes = st.size;
    } catch {
      sizeBytes = 0;
    }

    const entry = {
      fileName,
      url: `./models/${encodeURIComponent(fileName)}`,
      sizeBytes,
      source: rootSet.has(fileName) ? 'models' : 'public/models',
    };

    if (CHARACTER_RE.test(fileName)) {
      if (!character || /^character\.glb$/i.test(fileName)) {
        character = entry;
      }
      continue;
    }

    if (PEOPLE_RE.test(fileName)) {
      people.push(entry);
      continue;
    }

    if (ZOMBIE_RE.test(fileName)) {
      if (!zombie || /^zombie\.glb$/i.test(fileName)) {
        zombie = entry;
      }
      continue;
    }

    if (SOLDIER_RE.test(fileName)) {
      if (!soldier || /^soldier\.glb$/i.test(fileName)) {
        soldier = entry;
      }
      continue;
    }

    if (TASHKENT_RE.test(fileName)) {
      if (!landmarkTashkent || /^tashkent\.glb$/i.test(fileName)) {
        landmarkTashkent = entry;
      }
      continue;
    }

    if (REGISTON_RE.test(fileName)) {
      if (!landmarkRegiston || /^registon(?:_opt)?\.glb$/i.test(fileName)) {
        landmarkRegiston = entry;
      }
      continue;
    }

    cars.push({
      id: `${slugify(fileName)}_${cars.length + 1}`,
      ...entry,
      name: formatCarName(fileName),
    });
  }

  const manifest = {
    version: 5,
    generatedAt: new Date().toISOString(),
    count: cars.length,
    cars,
    people,
    character,
    zombie,
    soldier,
    landmarkTashkent,
    landmarkRegiston,
  };

  const manifestPath = path.join(PUBLIC_MODELS_DIR, 'manifest.json');
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf-8');

  await syncSoundsManifest();

  console.log(
    `[sync-models] Discovered ${cars.length} car(s), ${people.length} people GLB(s)${character ? ', character.glb' : ''}${zombie ? `, ${zombie.fileName}` : ''}${soldier ? `, ${soldier.fileName}` : ''}${landmarkTashkent ? ', tashkent.glb' : ''}${landmarkRegiston ? `, ${landmarkRegiston.fileName}` : ''} -> public/models/manifest.json`
  );
  return manifest;
}

async function listAudioFiles(dirPath) {
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && AUDIO_EXT_RE.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

export async function syncSoundsManifest() {
  await fs.mkdir(SOURCE_SOUNDS_DIR, { recursive: true });
  await fs.mkdir(PUBLIC_SOUNDS_DIR, { recursive: true });

  const categories = {};
  let totalFiles = 0;

  for (const folder of SOUND_FOLDERS) {
    const srcFolder = path.join(SOURCE_SOUNDS_DIR, folder);
    const destFolder = path.join(PUBLIC_SOUNDS_DIR, folder);
    await fs.mkdir(srcFolder, { recursive: true });
    await fs.mkdir(destFolder, { recursive: true });

    const srcAudio = await listAudioFiles(srcFolder);
    const srcSet = new Set(srcAudio);

    // Copy any audio files from sounds/<folder>/ -> public/sounds/<folder>/
    for (const fileName of srcAudio) {
      const srcPath = path.join(srcFolder, fileName);
      const destPath = path.join(destFolder, fileName);
      let needsCopy = false;
      try {
        const [srcStat, destStat] = await Promise.all([fs.stat(srcPath), fs.stat(destPath)]);
        if (srcStat.size !== destStat.size || srcStat.mtimeMs > destStat.mtimeMs) {
          needsCopy = true;
        }
      } catch {
        needsCopy = true;
      }
      if (needsCopy) {
        await fs.copyFile(srcPath, destPath);
      }
    }

    const pubAudio = await listAudioFiles(destFolder);
    // Remove stale synced files in public/sounds/<folder> ONLY if removed from sounds/<folder> while sounds/<folder> had files?
    // Keep both sounds/<folder> and direct public/sounds/<folder> files discovered cleanly!
    const allAudio = Array.from(new Set([...srcAudio, ...pubAudio])).sort((a, b) => a.localeCompare(b));
    categories[folder] = allAudio.map((fileName) => ({
      fileName,
      url: `./sounds/${folder}/${encodeURIComponent(fileName)}`,
      source: srcSet.has(fileName) ? `sounds/${folder}` : `public/sounds/${folder}`,
    }));
    totalFiles += allAudio.length;
  }

  const soundsManifest = {
    version: 1,
    generatedAt: new Date().toISOString(),
    categories,
  };

  await fs.writeFile(
    path.join(PUBLIC_SOUNDS_DIR, 'manifest.json'),
    JSON.stringify(soundsManifest, null, 2) + '\n',
    'utf-8'
  );
  console.log(`[sync-sounds] Synced ${totalFiles} custom audio file(s) across ${SOUND_FOLDERS.length} folders -> public/sounds/manifest.json`);
  return soundsManifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  syncModelsManifest().catch((err) => {
    console.error('[sync-models] Error:', err);
    process.exit(1);
  });
}
