import { onValue, ref, set } from 'firebase/database';
import { rtdb } from './firebase';

// 獨立成檔：首頁／活動頁只需讀取 media API base，唔應因此載入相簿上傳同 zip 等重模組。
const ENV_MEDIA_API_BASE = (
  import.meta.env.VITE_MEDIA_API_BASE || 'https://partyo-media-api.partyo.workers.dev'
)
  .trim()
  .replace(/\/+$/, '');

export function normalizeApiBase(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

const MEDIA_API_CACHE_KEY = 'partyo_media_api_base_v1';

export function readCachedMediaApiBase(): string {
  try {
    const cached = normalizeApiBase(localStorage.getItem(MEDIA_API_CACHE_KEY) || '');
    if (cached) return cached;
  } catch {
    // ignore storage errors
  }
  return ENV_MEDIA_API_BASE;
}

/**
 * 監聽雲端儲存的媒體伺服器網址（/appSettings/mediaApiBase），並同步快取至 localStorage
 */
export function subscribeMediaApiBase(onChange: (apiBase: string) => void): () => void {
  const apiRef = ref(rtdb, 'appSettings/mediaApiBase');
  return onValue(
    apiRef,
    (snap) => {
      const val = snap.val();
      const fromCloud = typeof val === 'string' ? normalizeApiBase(val) : '';
      const resolved = fromCloud || ENV_MEDIA_API_BASE;
      try {
        localStorage.setItem(MEDIA_API_CACHE_KEY, resolved);
      } catch {
        // ignore storage errors
      }
      onChange(resolved);
    },
    () => {
      onChange(readCachedMediaApiBase());
    }
  );
}

export async function saveMediaApiBase(rawUrl: string): Promise<void> {
  const normalized = normalizeApiBase(rawUrl);
  await set(ref(rtdb, 'appSettings/mediaApiBase'), normalized);
  try {
    if (normalized) {
      localStorage.setItem(MEDIA_API_CACHE_KEY, normalized);
    } else {
      localStorage.removeItem(MEDIA_API_CACHE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

