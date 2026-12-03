import { get, onValue, ref, remove, set } from 'firebase/database';
import { getMessaging, getToken, isSupported, onMessage } from 'firebase/messaging';
import { app, rtdb } from './firebase';

export interface PushTokenRecord {
  token: string;
  uid: string;
  email?: string;
  name?: string;
  platform: 'ios-pwa' | 'android' | 'desktop';
  updatedAt: string;
}

export function getEnvVapidKey(): string {
  return (import.meta.env.VITE_FIREBASE_VAPID_KEY || '').trim();
}

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isTouchMac = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  return /iPhone|iPad|iPod/i.test(ua) || isTouchMac;
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const navStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const mqStandalone = window.matchMedia?.('(display-mode: standalone)').matches === true;
  return navStandalone || mqStandalone;
}

export type PushDeviceKind =
  | 'ios-inapp'
  | 'ios-safari'
  | 'ios-other-browser'
  | 'ios-pwa'
  | 'android-inapp'
  | 'android'
  | 'macos-safari'
  | 'desktop';

export function isInAppBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /FBAN|FBAV|Instagram|Line\/|MicroMessenger|WhatsApp|Snapchat/i.test(ua);
}

export function detectPushDeviceKind(): PushDeviceKind {
  if (typeof navigator === 'undefined') return 'desktop';
  const ua = navigator.userAgent || '';
  const inApp = isInAppBrowser();

  if (isIosDevice()) {
    if (isStandalonePwa()) return 'ios-pwa';
    if (inApp) return 'ios-inapp';
    // iOS 上 CriOS = Chrome, FxiOS = Firefox, EdgiOS = Edge
    if (/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua)) return 'ios-other-browser';
    return 'ios-safari';
  }

  if (/Android/i.test(ua)) {
    return inApp ? 'android-inapp' : 'android';
  }

  if (/Macintosh/i.test(ua) && /Safari/i.test(ua) && !/Chrome|Chromium|Edg/i.test(ua)) {
    return 'macos-safari';
  }

  return 'desktop';
}

export function detectPushPlatform(): 'ios-pwa' | 'android' | 'desktop' {
  if (isIosDevice()) return 'ios-pwa';
  if (typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent || '')) {
    return 'android';
  }
  return 'desktop';
}

export function isBrowserPushAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window
  );
}

/**
 * 讀取並即時監聽儲存在雲端的 Web Push VAPID Public Key
 */
export function subscribeCloudVapidKey(onData: (key: string) => void): () => void {
  const keyRef = ref(rtdb, 'appSettings/fcmVapidKey');
  return onValue(
    keyRef,
    (snap) => {
      const val = snap.exists() ? String(snap.val() ?? '').trim() : '';
      onData(val);
    },
    () => {
      onData('');
    }
  );
}

export async function saveCloudVapidKey(vapidKey: string): Promise<void> {
  await set(ref(rtdb, 'appSettings/fcmVapidKey'), vapidKey.trim());
}

/**
 * 檢查目前使用者是否已訂閱該活動的推送通知
 */
export function subscribeSelfPushStatus(
  partyId: string,
  uid: string,
  onData: (subscribed: boolean) => void
): () => void {
  const tokenRef = ref(rtdb, `partyPushTokens/${partyId}/${uid}`);
  return onValue(
    tokenRef,
    (snap) => {
      onData(snap.exists() && Boolean(snap.val()?.token));
    },
    () => {
      onData(false);
    }
  );
}

/**
 * 僅主辦人使用：即時監聽該活動已開啟通知的人數
 */
export function subscribePartyPushCount(
  partyId: string,
  onData: (count: number) => void
): () => void {
  const tokensRef = ref(rtdb, `partyPushTokens/${partyId}`);
  return onValue(
    tokensRef,
    (snap) => {
      if (!snap.exists()) {
        onData(0);
        return;
      }
      const val = snap.val() as Record<string, PushTokenRecord>;
      const count = Object.values(val).filter((item) => Boolean(item?.token)).length;
      onData(count);
    },
    () => {
      onData(0);
    }
  );
}

/**
 * 等待指定的 ServiceWorkerRegistration 真正進入 activated 狀態，避免 getToken 報 no active Service Worker
 */
async function waitForServiceWorkerActive(
  registration: ServiceWorkerRegistration,
  timeoutMs = 10000
): Promise<ServiceWorkerRegistration> {
  if (registration.active && registration.active.state === 'activated') {
    return registration;
  }

  const worker = registration.installing || registration.waiting || registration.active;
  if (!worker) {
    throw new Error('推送背景服務啟動失敗，請重新整理頁面後再試');
  }

  if (worker.state === 'activated') {
    return registration;
  }

  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      worker.removeEventListener('statechange', onStateChange);
      if (registration.active) {
        resolve();
      } else {
        reject(new Error('推送背景服務啟動逾時，請重新整理頁面後再試'));
      }
    }, timeoutMs);

    const onStateChange = () => {
      if (worker.state === 'activated' || registration.active) {
        window.clearTimeout(timer);
        worker.removeEventListener('statechange', onStateChange);
        resolve();
      } else if (worker.state === 'redundant') {
        window.clearTimeout(timer);
        worker.removeEventListener('statechange', onStateChange);
        reject(new Error('推送背景服務已失效，請重新整理頁面後再試'));
      }
    };

    worker.addEventListener('statechange', onStateChange);
  });

  return registration;
}

/**
 * 註冊專用的推送 Service Worker、確保已啟動並取得推送 Token（若舊訂閱衝突自動重試）
 */
export async function enablePartyPushNotification(params: {
  partyId: string;
  uid: string;
  email?: string | null;
  name?: string | null;
  vapidKey: string;
  isAdmin?: boolean;
}): Promise<string> {
  const { partyId, uid, email, name, vapidKey, isAdmin } = params;
  const cleanVapid = vapidKey.trim();
  if (!cleanVapid) {
    throw new Error('尚未設定手機推送通知金鑰（VAPID Key）');
  }
  if (!isBrowserPushAvailable()) {
    throw new Error('此瀏覽器不支援網頁推送通知');
  }
  const supported = await isSupported().catch(() => false);
  if (!supported) {
    throw new Error('此裝置或瀏覽器模式暫不支援手機推送通知');
  }

  const permission =
    Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('你已封鎖或拒絕通知權限，請到系統／瀏覽器設定重新允許通知');
  }

  const swUrl = new URL('./firebase-messaging-sw.js', window.location.href).href;
  const swScope = new URL('./firebase-cloud-messaging-push-scope/', window.location.href).href;

  let swRegistration = await navigator.serviceWorker.register(swUrl, {
    scope: swScope,
    updateViaCache: 'none',
  });
  swRegistration = await waitForServiceWorkerActive(swRegistration);

  const messaging = getMessaging(app);
  let token = '';
  try {
    token = await getToken(messaging, {
      vapidKey: cleanVapid,
      serviceWorkerRegistration: swRegistration,
    });
  } catch (firstErr) {
    // 若先前殘留過不同 VAPID 金鑰或失效的 PushSubscription，清除後自動重試一次
    try {
      const staleSub = await swRegistration.pushManager.getSubscription();
      if (staleSub) {
        await staleSub.unsubscribe();
      }
      token = await getToken(messaging, {
        vapidKey: cleanVapid,
        serviceWorkerRegistration: swRegistration,
      });
    } catch {
      const detail = firstErr instanceof Error ? firstErr.message : String(firstErr);
      throw new Error(`註冊推送裝置失敗：${detail}`);
    }
  }

  if (!token) {
    throw new Error('無法取得推送裝置權杖，請確認 VAPID 公鑰是否正確');
  }

  const record: PushTokenRecord = {
    token,
    uid,
    ...(email ? { email } : {}),
    ...(name ? { name } : {}),
    platform: detectPushPlatform(),
    updatedAt: new Date().toISOString(),
  };

  await set(ref(rtdb, `partyPushTokens/${partyId}/${uid}`), record);
  if (isAdmin) {
    await set(ref(rtdb, `adminPushTokens/${uid}`), record).catch(() => {});
  }
  return token;
}

export async function notifyAdminsOnRsvp(params: {
  apiBase: string;
  idToken: string;
  partyId: string;
  partyTitle: string;
  guestName: string;
  status: string;
  identityOrIg?: string;
  note?: string;
  updatedAt: string;
  isUpdate: boolean;
}): Promise<void> {
  const base = params.apiBase.trim().replace(/\/+$/, '');
  if (!base || !params.idToken) return;
  try {
    await fetch(`${base}/api/push/notify-rsvp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        partyId: params.partyId,
        partyTitle: params.partyTitle,
        guestName: params.guestName,
        status: params.status,
        identityOrIg: params.identityOrIg || '',
        note: params.note || '',
        updatedAt: params.updatedAt,
        isUpdate: params.isUpdate,
      }),
    });
  } catch {
    // ignore push notification error
  }
}

export async function disablePartyPushNotification(partyId: string, uid: string): Promise<void> {
  await remove(ref(rtdb, `partyPushTokens/${partyId}/${uid}`));
}

/**
 * 僅供管理員測試本機／手機系統通知列是否能正常彈出通知
 */
export async function sendTestPushNotification(params: {
  partyId: string;
  partyTitle?: string;
}): Promise<void> {
  if (!isBrowserPushAvailable()) {
    throw new Error('此瀏覽器或裝置模式不支援通知功能');
  }
  const permission =
    Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('尚未允許通知權限，請先允許通知或到系統設定開啟');
  }

  const appOrigin = `${window.location.origin}/`;
  const title = params.partyTitle
    ? `🔔 測試通知：${params.partyTitle}`
    : '🔔 PartyO 推送通知測試';
  const options: NotificationOptions = {
    body: '手機推送通知運作正常！開局前及主辦人更新置頂公告時會收到類似提醒。',
    icon: `${appOrigin}icon-192.png`,
    badge: `${appOrigin}icon-192.png`,
    tag: `partyo-test-${params.partyId}-${Date.now()}`,
    data: { url: `${appOrigin}?p=${encodeURIComponent(params.partyId)}` },
  };

  try {
    const swUrl = new URL('./firebase-messaging-sw.js', window.location.href).href;
    const swScope = new URL('./firebase-cloud-messaging-push-scope/', window.location.href).href;
    let reg = await navigator.serviceWorker.getRegistration(swScope);
    if (!reg) {
      reg = await navigator.serviceWorker.register(swUrl, {
        scope: swScope,
        updateViaCache: 'none',
      });
    }
    reg = await waitForServiceWorkerActive(reg);
    await reg.showNotification(title, options);
  } catch {
    new Notification(title, options);
  }
}

export async function fetchSelfPushRecord(partyId: string, uid: string): Promise<PushTokenRecord | null> {
  const snap = await get(ref(rtdb, `partyPushTokens/${partyId}/${uid}`));
  return snap.exists() ? (snap.val() as PushTokenRecord) : null;
}

/**
 * 監聽前景推送訊息（當用戶正打開網頁時改以 Toast 提示）
 */
export async function listenForegroundPush(
  onReceive: (title: string, body: string) => void
): Promise<() => void> {
  try {
    const supported = await isSupported();
    if (!supported) return () => {};
    const messaging = getMessaging(app);
    return onMessage(messaging, (payload) => {
      const title = payload.notification?.title || payload.data?.title || 'PartyO 活動提醒';
      const body = payload.notification?.body || payload.data?.body || '活動快要開始了！';
      onReceive(title, body);
    });
  } catch {
    return () => {};
  }
}
