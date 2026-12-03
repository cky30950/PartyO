import { useEffect, useState, type FormEvent } from 'react';
import type { User } from 'firebase/auth';
import {
  Bell,
  BellOff,
  BellRing,
  ChevronDown,
  ChevronUp,
  HelpCircle,
  KeyRound,
  LogIn,
  Send,
  Smartphone,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  detectPushDeviceKind,
  disablePartyPushNotification,
  enablePartyPushNotification,
  getEnvVapidKey,
  isBrowserPushAvailable,
  listenForegroundPush,
  saveCloudVapidKey,
  sendTestPushNotification,
  subscribeCloudVapidKey,
  subscribePartyPushCount,
  subscribeSelfPushStatus,
  type PushDeviceKind,
} from '../lib/pushNotifications';

interface PushReminderBarProps {
  partyId: string;
  partyTitle?: string;
  isAdmin: boolean;
  currentUser: User | null;
  authBusy: boolean;
  onSignIn: () => Promise<void>;
}

const VAPID_CACHE_KEY = 'partyo_fcm_vapid_key_v1';

function readCachedVapidKey(): string {
  try {
    return (localStorage.getItem(VAPID_CACHE_KEY) || '').trim();
  } catch {
    return '';
  }
}

interface DeviceGuideContent {
  badge: string;
  title: string;
  steps: string[];
  tip?: string;
}

function getDeviceGuide(
  device: PushDeviceKind,
  permission: NotificationPermission | 'unsupported',
  subscribed: boolean
): DeviceGuideContent {
  if (device === 'ios-inapp') {
    return {
      badge: '偵測到 iPhone 內置瀏覽器',
      title: 'iPhone 需先切換到 Safari 並加入主畫面才能開啟通知',
      steps: [
        '點右上角或右下角的「⋯ / 分享」→ 選擇「在 Safari 開啟」（或複製網址貼到 Safari）。',
        '在 Safari 按底部「分享」圖示（方格向上箭頭）→ 往下滑點「加入主畫面」。',
        '回到手機桌面，從「PartyO」圖示打開活動頁，再按「開啟通知」並選「允許」。',
      ],
    };
  }

  if (device === 'ios-other-browser') {
    return {
      badge: '偵測到 iPhone 非 Safari 瀏覽器',
      title: 'iPhone 需使用 Safari 加入主畫面才能收到手機通知',
      steps: [
        '先複製目前網址，改用系統內建的 Safari 瀏覽器開啟。',
        '在 Safari 按底部「分享」圖示 → 點選「加入主畫面」。',
        '從桌面「PartyO」圖示打開，再點「開啟通知」並選「允許」。',
      ],
    };
  }

  if (device === 'ios-safari') {
    return {
      badge: '偵測到 iPhone / iPad Safari',
      title: '3 步開啟 iPhone 手機推送通知',
      steps: [
        '按 Safari 底部中央的「分享」圖示（方格向上箭頭）。',
        '往下滑找到並點選「加入主畫面」→ 按右上角「新增」。',
        '回到手機桌面點「PartyO」圖示進入，再按「開啟通知」並點「允許」即可。',
      ],
      tip: '提示：iOS 規定必須從主畫面圖示打開的網頁 App 才能接收推送通知。',
    };
  }

  if (device === 'android-inapp') {
    return {
      badge: '偵測到 Android 內置瀏覽器',
      title: 'Android 需改用 Chrome 開啟以接收通知',
      steps: [
        '點右上角「⋮」或選單 → 選擇「在 Chrome 開啟」（或「在瀏覽器開啟」）。',
        '進入後點「開啟通知」，並在上方彈窗按「允許」。',
      ],
    };
  }

  if (permission === 'denied') {
    if (device === 'ios-pwa') {
      return {
        badge: '偵測到 iPhone（已封鎖通知）',
        title: '如何重新開啟 iPhone 的 PartyO 通知權限',
        steps: [
          '打開 iPhone 系統「設定」→ 往下滑點「通知」→ 找到「PartyO」。',
          '開啟「允許通知」，並勾選「鎖定畫面」、「通知中心」及「橫幅」。',
          '回到 PartyO 再點一次「開啟通知」即可完成。',
        ],
      };
    }
    if (device === 'android') {
      return {
        badge: '偵測到 Android（已封鎖通知）',
        title: '如何重新允許 Android 瀏覽器通知',
        steps: [
          '點瀏覽器網址列左側的「設定／鎖頭」圖示 → 點「權限」→「通知」。',
          '將通知權限改為「允許」，然後重新整理本頁再點「開啟通知」。',
        ],
      };
    }
    if (device === 'macos-safari') {
      return {
        badge: '偵測到 Mac Safari（已封鎖通知）',
        title: '如何重新允許 Mac Safari 通知',
        steps: [
          '按上方選單列「Safari → 設定 → 網站 → 通知」。',
          '將本網站的權限改為「允許」，再重新整理頁面並點「開啟通知」。',
        ],
      };
    }
    return {
      badge: '偵測到電腦瀏覽器（已封鎖通知）',
      title: '如何重新允許瀏覽器通知',
      steps: [
        '點網址列左側的「網站設定／鎖頭」圖示 → 找到「通知」並改為「允許」。',
        '重新整理頁面後，再按一次「開啟通知」即可。',
      ],
    };
  }

  if (device === 'ios-pwa') {
    return {
      badge: '偵測到 iPhone 主畫面模式',
      title: subscribed ? 'iPhone 通知檢查清單' : '如何在 iPhone 開啟推送通知',
      steps: subscribed
        ? [
            '你已完成訂閱！開局前（24h／2h）及主辦人發佈置頂公告時會自動推送。',
            '如未見彈出橫幅，請到 iPhone「設定 → 通知 → PartyO」確認已開啟「橫幅」與「聲音」。',
            '若開啟了「專注模式／勿擾模式」，系統可能會把通知暫存於通知中心。',
          ]
        : [
            '點上方「開啟通知」按鈕，在系統彈窗按「允許」。',
            '之後可到 iPhone「設定 → 通知 → PartyO」調整橫幅與提示聲。',
          ],
    };
  }

  if (device === 'android') {
    return {
      badge: '偵測到 Android 手機',
      title: subscribed ? 'Android 通知檢查清單' : '如何在 Android 開啟推送通知',
      steps: subscribed
        ? [
            '你已完成訂閱！開局前（24h／2h）及更新置頂公告時會直接推送到手機。',
            '如收不到通知，請在手機「設定 → 應用程式 → Chrome → 通知」確認未靜音或被省電模式限制。',
          ]
        : [
            '點上方「開啟通知」按鈕，在瀏覽器彈窗按「允許」。',
            '（選用）點 Chrome 右上角「⋮ → 加到主畫面」，操作會更像原生 App。',
          ],
    };
  }

  if (device === 'macos-safari') {
    return {
      badge: '偵測到 Mac Safari',
      title: subscribed ? 'Mac 通知檢查清單' : '如何在 Mac Safari 開啟通知',
      steps: subscribed
        ? [
            '你已完成訂閱！如未見到桌面彈窗，請到 Mac「系統設定 → 通知 → Safari」確認已開啟「允許通知」。',
          ]
        : [
            '點上方「開啟通知」按鈕，並在 Safari 上方提示列按「允許」。',
            '確認 Mac「系統設定 → 通知 → Safari」已開啟允許通知。',
          ],
    };
  }

  return {
    badge: '偵測到電腦瀏覽器',
    title: subscribed ? '電腦通知檢查清單' : '如何在電腦瀏覽器開啟通知',
    steps: subscribed
      ? [
          '你已完成訂閱！開局前及更新公告時會在桌面通知列彈出提醒。',
          '如未見彈窗，請確認系統（macOS / Windows）的「系統設定 → 通知」已允許瀏覽器顯示通知，且未開勿擾模式。',
        ]
      : [
          '點上方「開啟通知」按鈕，並在瀏覽器左上角彈窗按「允許」。',
          '如使用手機收通知，建議直接用手機開啟此活動連結並開啟通知。',
        ],
  };
}

export function PushReminderBar({
  partyId,
  partyTitle,
  isAdmin,
  currentUser,
  authBusy,
  onSignIn,
}: PushReminderBarProps) {
  const envVapidKey = getEnvVapidKey();
  const [cloudVapidKey, setCloudVapidKey] = useState(() => readCachedVapidKey());
  const [cloudKeyLoaded, setCloudKeyLoaded] = useState(Boolean(envVapidKey));
  const [subscribed, setSubscribed] = useState(false);
  const [subscriberCount, setSubscriberCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [showKeySetup, setShowKeySetup] = useState(false);
  const [vapidDraft, setVapidDraft] = useState('');
  const [showGuide, setShowGuide] = useState(false);
  const [permissionState, setPermissionState] = useState<NotificationPermission | 'unsupported'>(() =>
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported'
  );

  const effectiveVapidKey = envVapidKey || cloudVapidKey;
  const deviceKind = detectPushDeviceKind();
  const pushSupported = isBrowserPushAvailable();
  const needsExternalBrowserOrInstall =
    deviceKind === 'ios-inapp' ||
    deviceKind === 'ios-safari' ||
    deviceKind === 'ios-other-browser' ||
    deviceKind === 'android-inapp';

  const deviceGuide = getDeviceGuide(deviceKind, permissionState, subscribed);

  useEffect(() => {
    const unsub = subscribeCloudVapidKey((key) => {
      setCloudVapidKey(key);
      setCloudKeyLoaded(true);
      try {
        if (key) {
          localStorage.setItem(VAPID_CACHE_KEY, key);
        } else {
          localStorage.removeItem(VAPID_CACHE_KEY);
        }
      } catch {
        // Ignore storage errors
      }
      if (key) setVapidDraft((prev) => (prev ? prev : key));
    });
    return unsub;
  }, []);

  useEffect(() => {
    if (!currentUser?.uid) {
      setSubscribed(false);
      return;
    }
    return subscribeSelfPushStatus(partyId, currentUser.uid, setSubscribed);
  }, [partyId, currentUser?.uid]);

  useEffect(() => {
    if (!isAdmin) {
      setSubscriberCount(null);
      return;
    }
    return subscribePartyPushCount(partyId, setSubscriberCount);
  }, [partyId, isAdmin]);

  useEffect(() => {
    let unsub = () => {};
    void listenForegroundPush((title, body) => {
      toast.info(`${title}：${body}`);
    }).then((fn) => {
      unsub = fn;
    });
    return () => unsub();
  }, []);

  async function handleEnable() {
    if (!currentUser) {
      await onSignIn();
      return;
    }
    setBusy(true);
    try {
      await enablePartyPushNotification({
        partyId,
        uid: currentUser.uid,
        email: currentUser.email,
        name: currentUser.displayName,
        vapidKey: effectiveVapidKey,
        isAdmin,
      });
      setSubscribed(true);
      if (typeof window !== 'undefined' && 'Notification' in window) {
        setPermissionState(Notification.permission);
      }
      toast.success('已開啟通知！開局前及主辦人更新置頂公告時會推送提醒你');
    } catch (err) {
      if (typeof window !== 'undefined' && 'Notification' in window) {
        setPermissionState(Notification.permission);
      }
      setShowGuide(true);
      const msg = err instanceof Error ? err.message : '開啟推送通知失敗';
      toast.error(msg);
    } finally {
      setBusy(false);
    }
  }

  async function handleDisable() {
    if (!currentUser) return;
    setBusy(true);
    try {
      await disablePartyPushNotification(partyId, currentUser.uid);
      setSubscribed(false);
      toast.success('已取消此活動的手機推送通知');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '取消推送通知失敗';
      toast.error(msg);
    } finally {
      setBusy(false);
    }
  }

  async function handleTestPush() {
    if (!isAdmin) return;
    setBusy(true);
    try {
      await sendTestPushNotification({ partyId, partyTitle });
      if (typeof window !== 'undefined' && 'Notification' in window) {
        setPermissionState(Notification.permission);
      }
      toast.success('已發送測試通知，請留意裝置通知列');
    } catch (err) {
      if (typeof window !== 'undefined' && 'Notification' in window) {
        setPermissionState(Notification.permission);
      }
      setShowGuide(true);
      const msg = err instanceof Error ? err.message : '測試通知發送失敗';
      toast.error(msg);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveVapidKey(e: FormEvent) {
    e.preventDefault();
    const trimmed = vapidDraft.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      await saveCloudVapidKey(trimmed);
      setShowKeySetup(false);
      toast.success('已儲存推送通知金鑰，所有參加者現在都可以開啟通知');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '儲存金鑰失敗';
      toast.error(msg);
    } finally {
      setBusy(false);
    }
  }

  if (!effectiveVapidKey && (!cloudKeyLoaded || !isAdmin)) {
    return null;
  }

  const autoShowGuide =
    needsExternalBrowserOrInstall || permissionState === 'denied' || showGuide;

  return (
    <div className="mb-4 rounded-2xl bg-white p-3.5 shadow-sm ring-1 ring-slate-200/80">
      {!effectiveVapidKey ? (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
              <KeyRound className="h-4 w-4 text-brand-600" />
              <span>啟用免費手機推送通知（需貼上 Web Push 公鑰）</span>
            </div>
            <button
              type="button"
              onClick={() => setShowKeySetup((v) => !v)}
              className="shrink-0 rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-200"
            >
              {showKeySetup ? '收起' : '立即設定'}
            </button>
          </div>
          {showKeySetup ? (
            <form onSubmit={handleSaveVapidKey} className="space-y-2">
              <p className="text-[11px] leading-relaxed text-slate-500">
                請於推播管理後台產生 Web Push 公鑰並複製貼上即可。
              </p>
              <div className="flex gap-2">
                <input
                  type="text"
                  required
                  value={vapidDraft}
                  onChange={(e) => setVapidDraft(e.target.value)}
                  placeholder="貼上 Web Push VAPID Public Key..."
                  className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2 text-xs outline-none focus:border-brand-500"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="shrink-0 rounded-xl bg-brand-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-60"
                >
                  儲存
                </button>
              </div>
            </form>
          ) : null}
        </div>
      ) : needsExternalBrowserOrInstall ? (
        <div className="space-y-2">
          <div className="flex items-start gap-2.5">
            <Smartphone className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
            <div className="min-w-0 flex-1 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <p className="font-bold text-slate-800">{deviceGuide.title}</p>
                <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800 ring-1 ring-amber-200">
                  {deviceGuide.badge}
                </span>
              </div>
              <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-[11px] leading-relaxed text-slate-600">
                {deviceGuide.steps.map((step, idx) => (
                  <li key={idx}>{step}</li>
                ))}
              </ol>
              {deviceGuide.tip ? (
                <p className="mt-1.5 text-[10px] text-slate-400">{deviceGuide.tip}</p>
              ) : null}
            </div>
          </div>
        </div>
      ) : !pushSupported ? (
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <BellOff className="h-4 w-4 shrink-0 text-slate-400" />
          <span>目前瀏覽器不支援手機推送通知，建議改用 Chrome 或 Safari 主畫面模式開啟。</span>
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
              {subscribed ? (
                <BellRing className="h-4 w-4 shrink-0 text-emerald-600" />
              ) : (
                <Bell className="h-4 w-4 shrink-0 text-brand-600" />
              )}
              <div className="min-w-0">
                <p className="text-xs font-bold text-slate-800">
                  {subscribed ? '已開啟活動手機推送通知' : '活動手機推送通知'}
                </p>
                <p className="text-[11px] text-slate-500">
                  開局前（24h／2h）及主辦人更新置頂公告時自動提醒
                  {isAdmin && subscriberCount !== null ? ` · 目前 ${subscriberCount} 人已訂閱` : ''}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {isAdmin ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleTestPush}
                  className="inline-flex items-center gap-1 rounded-xl bg-amber-100 px-3 py-1.5 text-xs font-semibold text-amber-900 transition hover:bg-amber-200 disabled:opacity-60"
                >
                  <Send className="h-3.5 w-3.5" />
                  測試通知
                </button>
              ) : null}
              {!currentUser ? (
                <button
                  type="button"
                  disabled={authBusy}
                  onClick={onSignIn}
                  className="inline-flex items-center gap-1 rounded-xl bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-brand-700 disabled:opacity-60"
                >
                  <LogIn className="h-3.5 w-3.5" />
                  登入開啟通知
                </button>
              ) : subscribed ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleDisable}
                  className="inline-flex items-center gap-1 rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-600 transition hover:bg-slate-200 disabled:opacity-60"
                >
                  <BellOff className="h-3.5 w-3.5" />
                  {busy ? '處理中...' : '關閉通知'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleEnable}
                  className="inline-flex items-center gap-1 rounded-xl bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-brand-700 disabled:opacity-60"
                >
                  <Bell className="h-3.5 w-3.5" />
                  {busy ? '開啟中...' : '開啟通知'}
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowGuide((v) => !v)}
                className="inline-flex items-center gap-0.5 rounded-xl bg-slate-100 px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 transition hover:bg-slate-200"
              >
                <HelpCircle className="h-3.5 w-3.5" />
                教學
                {autoShowGuide ? (
                  <ChevronUp className="h-3 w-3" />
                ) : (
                  <ChevronDown className="h-3 w-3" />
                )}
              </button>
            </div>
          </div>

          {autoShowGuide ? (
            <div className="rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs ring-1 ring-slate-200/80">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-bold text-slate-800">{deviceGuide.title}</span>
                <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-600 ring-1 ring-slate-200">
                  {deviceGuide.badge}
                </span>
              </div>
              <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-[11px] leading-relaxed text-slate-600">
                {deviceGuide.steps.map((step, idx) => (
                  <li key={idx}>{step}</li>
                ))}
              </ol>
              {deviceGuide.tip ? (
                <p className="mt-1.5 text-[10px] text-slate-400">{deviceGuide.tip}</p>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
