import lottie, { AnimationItem } from 'lottie-web';
import { unzipSync, strFromU8 } from 'fflate';

const CUSTOM_LOTTIE_STORAGE_KEY = 'pelican_custom_loading_lottie_b64';

const LOTTIE_CANDIDATE_URLS = [
  './loading.lottie',
  './models/loading.lottie',
  './assets/loading.lottie',
];

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function guessImageMime(path: string): string {
  const p = path.toLowerCase();
  if (p.endsWith('.png')) return 'image/png';
  if (p.endsWith('.webp')) return 'image/webp';
  if (p.endsWith('.svg')) return 'image/svg+xml';
  if (p.endsWith('.gif')) return 'image/gif';
  return 'image/jpeg';
}

/**
 * Parses either a .lottie (dotLottie v1/v2 ZIP archive) or raw Lottie JSON buffer
 * into a standard lottie-web animationData object with any embedded images inlined.
 */
export function parseDotLottieBytes(bytes: Uint8Array): Record<string, unknown> {
  // Check ZIP magic header ("PK\x03\x04")
  const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (!isZip) {
    return JSON.parse(strFromU8(bytes)) as Record<string, unknown>;
  }

  const files = unzipSync(bytes);
  const paths = Object.keys(files);

  let animPath: string | null = null;

  // 1. Try dotLottie manifest.json (v1 & v2 specs)
  const manifestKey = paths.find((p) => p === 'manifest.json' || p.endsWith('/manifest.json'));
  if (manifestKey) {
    try {
      const manifest = JSON.parse(strFromU8(files[manifestKey])) as {
        animations?: Array<{ id?: string; file?: string }>;
      };
      const first = manifest.animations?.[0];
      if (first?.file && files[first.file]) {
        animPath = first.file;
      } else if (first?.id) {
        const candidates = [
          `animations/${first.id}.json`,
          `a/${first.id}.json`,
          `${first.id}.json`,
        ];
        animPath = candidates.find((c) => Boolean(files[c])) ?? null;
      }
    } catch {
      // Ignore malformed manifest and fall back to scanning animation JSON files
    }
  }

  // 2. Fallback: find first animation JSON inside animations/ or a/ or root
  if (!animPath) {
    animPath =
      paths.find(
        (p) =>
          p.endsWith('.json') &&
          !p.endsWith('manifest.json') &&
          !p.startsWith('states/') &&
          !p.startsWith('t/') &&
          (p.startsWith('animations/') || p.startsWith('a/') || !p.includes('/'))
      ) ??
      paths.find((p) => p.endsWith('.json') && !p.endsWith('manifest.json')) ??
      null;
  }

  if (!animPath || !files[animPath]) {
    throw new Error('No animation JSON found inside .lottie archive');
  }

  const animData = JSON.parse(strFromU8(files[animPath])) as Record<string, unknown>;

  // 3. Inline any embedded raster/vector assets from images/ or i/ inside the .lottie archive
  if (Array.isArray(animData.assets)) {
    for (const asset of animData.assets as Array<Record<string, unknown>>) {
      if (typeof asset.p !== 'string' || asset.p.startsWith('data:')) continue;
      const baseName = asset.p.replace(/^.*[\\/]/, '');
      const imgPath =
        paths.find(
          (k) =>
            k === `images/${baseName}` ||
            k === `i/${baseName}` ||
            k.endsWith(`/${baseName}`) ||
            k === baseName
        ) ?? null;
      if (imgPath && files[imgPath]) {
        const mime = guessImageMime(imgPath);
        asset.u = '';
        asset.p = `data:${mime};base64,${bytesToBase64(files[imgPath])}`;
        asset.e = 1;
      }
    }
  }

  return animData;
}

export interface LottiePlayerController {
  hasCustomFile: boolean;
  mountAnimationData: (data: Record<string, unknown>) => void;
  loadFromFile: (file: File) => Promise<void>;
  destroy: () => void;
}

/**
 * Mounts loading.lottie inside the given container:
 * - Auto-discovers ./loading.lottie, ./models/loading.lottie, ./assets/loading.lottie
 * - Also restores a locally imported loading.lottie saved in localStorage
 * - Falls back cleanly if loading.lottie has not been uploaded yet
 */
export async function initStartupLottie(
  container: HTMLElement,
  fallbackEl: HTMLElement | null
): Promise<LottiePlayerController> {
  let activeAnim: AnimationItem | null = null;
  let hasCustomFile = false;

  const syncSvgAspect = () => {
    const svg = container.querySelector('svg');
    if (!svg) return;
    const isLandscape = window.innerWidth >= window.innerHeight * 0.95;
    svg.setAttribute('preserveAspectRatio', isLandscape ? 'xMidYMid slice' : 'xMidYMid meet');
  };

  window.addEventListener('resize', syncSvgAspect);

  const mountAnimationData = (data: Record<string, unknown>) => {
    if (activeAnim) {
      activeAnim.destroy();
      activeAnim = null;
    }
    container.innerHTML = '';
    fallbackEl?.classList.add('hidden');
    container.classList.remove('hidden');
    const isLandscape = window.innerWidth >= window.innerHeight * 0.95;
    activeAnim = lottie.loadAnimation({
      container,
      renderer: 'svg',
      loop: true,
      autoplay: true,
      animationData: data,
      rendererSettings: {
        preserveAspectRatio: isLandscape ? 'xMidYMid slice' : 'xMidYMid meet',
      },
    });
    syncSvgAspect();
    hasCustomFile = true;
  };

  // 1. Try fetching loading.lottie from public/, public/models/, or public/assets/
  for (const url of LOTTIE_CANDIDATE_URLS) {
    try {
      const res = await fetch(url, { cache: 'no-cache' });
      if (!res.ok) continue;
      const ctype = (res.headers.get('content-type') || '').toLowerCase();
      // Ignore Vite SPA HTML fallbacks when file does not exist
      if (ctype.includes('text/html')) continue;
      const buf = await res.arrayBuffer();
      if (buf.byteLength < 32) continue;
      const bytes = new Uint8Array(buf);
      // Verify it's a ZIP (.lottie) or JSON ({), never HTML (<)
      if (bytes[0] === 0x3c) continue;
      const data = parseDotLottieBytes(bytes);
      mountAnimationData(data);
      break;
    } catch {
      // Try next candidate path
    }
  }

  // 2. If not found on disk yet, check if the user loaded loading.lottie in-app (saved in localStorage)
  if (!hasCustomFile) {
    try {
      const saved = window.localStorage.getItem(CUSTOM_LOTTIE_STORAGE_KEY);
      if (saved) {
        const data = parseDotLottieBytes(base64ToBytes(saved));
        mountAnimationData(data);
      }
    } catch {
      // Ignore corrupt storage
    }
  }

  const loadFromFile = async (file: File): Promise<void> => {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const data = parseDotLottieBytes(bytes);
    mountAnimationData(data);
    try {
      if (bytes.byteLength <= 1_500_000) {
        window.localStorage.setItem(CUSTOM_LOTTIE_STORAGE_KEY, bytesToBase64(bytes));
      }
    } catch {
      // Ignore quota errors on very large files
    }
  };

  return {
    get hasCustomFile() {
      return hasCustomFile;
    },
    mountAnimationData,
    loadFromFile,
    destroy() {
      window.removeEventListener('resize', syncSvgAspect);
      if (activeAnim) {
        activeAnim.destroy();
        activeAnim = null;
      }
    },
  };
}
