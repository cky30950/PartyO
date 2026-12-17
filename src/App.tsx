import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { toast } from 'sonner';
import type {
  AppTheme,
  ApprovalStatus,
  Guest,
  HostPaymentProfile,
  Party,
  PartySummary,
  PastGuestRecord,
  RsvpStatus,
} from './types/party';
import {
  auth,
  isOwnerUser,
  signInWithGoogle,
  signOutUser,
} from './lib/firebase';
import {
  addAdminEmail,
  adminRemoveGuest,
  adminSetRsvpApproval,
  adminUpdateGuestStatus,
  collectPastGuestsWithEmail,
  fetchAllPartiesOnce,
  listCachedPartySummaries,
  readCachedAppTheme,
  readCachedParty,
  readCachedHostPaymentProfile,
  removeAdminEmail,
  saveAppTheme,
  saveHostPaymentProfile,
  saveParty,
  subscribeAdminEmails,
  subscribeAppTheme,
  subscribeHostPaymentProfile,
  subscribeParty,
  subscribePartySummaries,
  subscribeSelfAdminStatus,
  upsertSelfRsvp,
} from './lib/partyStore';
import {
  buildGoogleCalendarUrl,
  buildGoogleMapsUrl,
  buildShortPartyUrl,
} from './lib/calendar';
import { fireConfetti } from './lib/celebrate';
import { buildPartySummary } from './lib/partySummary';
import { applyThemeToDocument, getThemeTokens } from './lib/themes';

// 首頁同活動頁分開載入：入邊個先下載邊個，唔使一次過載晒所有分頁同功能。
const HomeView = lazy(() =>
  import('./components/HomeView').then((m) => ({ default: m.HomeView }))
);
const PartyDashboard = lazy(() =>
  import('./components/PartyDashboard').then((m) => ({ default: m.PartyDashboard }))
);

function PageLoading({ text = '載入中...' }: { text?: string }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
      {text}
    </div>
  );
}

type RedirectTarget = 'cal' | 'map' | null;

function readPartyIdFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  return params.get('p') || params.get('party');
}

function readRedirectTargetFromUrl(): RedirectTarget {
  if (typeof window === 'undefined') return null;
  const go = new URLSearchParams(window.location.search).get('go');
  return go === 'cal' || go === 'map' ? go : null;
}

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');

  const [partyId, setPartyId] = useState<string | null>(() => readPartyIdFromUrl());
  const [redirectTarget, setRedirectTarget] = useState<RedirectTarget>(() =>
    readRedirectTargetFromUrl()
  );
  // 有快取時即時顯示活動（跳轉連結除外，確保跳去最新地點／日曆資料）
  const [initialCachedParty] = useState<Party | null>(() =>
    partyId && !redirectTarget ? readCachedParty(partyId) : null
  );
  const [party, setParty] = useState<Party | null>(initialCachedParty);
  const [loading, setLoading] = useState<boolean>(Boolean(partyId) && !initialCachedParty);
  // 快取顯示期間唔俾修改，避免用舊資料成個 node 覆蓋雲端最新 RSVP／開支。
  const [partyFresh, setPartyFresh] = useState(false);
  const [syncError, setSyncError] = useState<string>('');
  const [listSyncError, setListSyncError] = useState<string>('');
  const [partySummaries, setPartySummaries] = useState<PartySummary[]>(() =>
    listCachedPartySummaries()
  );
  const [pastGuests, setPastGuests] = useState<PastGuestRecord[]>([]);
  const [hostPaymentProfile, setHostPaymentProfile] = useState<HostPaymentProfile | null>(() =>
    readCachedHostPaymentProfile()
  );
  const [appTheme, setAppTheme] = useState<AppTheme>(() => readCachedAppTheme());
  const [isCoAdmin, setIsCoAdmin] = useState(false);
  const [adminEmails, setAdminEmails] = useState<string[]>([]);

  const isOwner = isOwnerUser(user);
  const isAdmin = isOwner || isCoAdmin;
  const activeTheme: AppTheme = partyId && party?.theme ? party.theme : appTheme;

  // 全站同步監聽首頁／預設主題風格
  useEffect(() => {
    const unsub = subscribeAppTheme((nextTheme) => setAppTheme(nextTheme));
    return () => unsub();
  }, []);

  // 進入個別活動時自動切換成該活動主題，返回首頁時切回預設主題
  useEffect(() => {
    applyThemeToDocument(activeTheme);
  }, [activeTheme]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  // 監聽目前登入帳號是否已被加入共同管理員名單
  useEffect(() => {
    if (!user?.email || isOwner) {
      setIsCoAdmin(false);
      return;
    }
    return subscribeSelfAdminStatus(user.email, setIsCoAdmin);
  }, [user?.email, isOwner]);

  // 主管理員即時監聽共同管理員郵件清單
  useEffect(() => {
    if (!isOwner) {
      setAdminEmails([]);
      return;
    }
    return subscribeAdminEmails(setAdminEmails, () => {
      setAdminEmails([]);
    });
  }, [isOwner]);

  const refreshList = useCallback(() => {
    setPartySummaries(listCachedPartySummaries());
  }, []);

  const navigateToParty = useCallback((id: string | null) => {
    setPartyId(id);
    setRedirectTarget(null);
    setSyncError('');
    const url = new URL(window.location.href);
    url.searchParams.delete('party');
    url.searchParams.delete('go');
    if (id) {
      url.searchParams.set('p', id);
    } else {
      url.searchParams.delete('p');
    }
    window.history.pushState({}, '', url.toString());
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setPartyId(readPartyIdFromUrl());
      setRedirectTarget(readRedirectTargetFromUrl());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (!isAdmin) return;
    const unsub = subscribeHostPaymentProfile(
      (profile) => setHostPaymentProfile(profile),
      () => {
        setHostPaymentProfile(readCachedHostPaymentProfile());
      }
    );
    return () => unsub();
  }, [isAdmin]);

  // 首頁只訂閱輕量摘要，唔再下載所有派對完整資料（連 QR 圖同開支）。
  useEffect(() => {
    if (partyId) return;
    setListSyncError('');
    const unsub = subscribePartySummaries(
      (list) => {
        setListSyncError('');
        setPartySummaries(list);
      },
      (err) => {
        setListSyncError(err.message || '無法讀取雲端派對列表');
        refreshList();
      },
      { canBackfill: isAdmin }
    );
    return () => unsub();
  }, [partyId, isAdmin, refreshList]);

  // 歷次參加者需要完整派對資料，延遲到 idle 先載入，唔同活動本身爭頻寬。
  useEffect(() => {
    if (!partyId || !isAdmin) {
      if (!isAdmin) setPastGuests([]);
      return;
    }
    let cancelled = false;
    const load = () => {
      fetchAllPartiesOnce()
        .then((list) => {
          if (!cancelled) setPastGuests(collectPastGuestsWithEmail(list));
        })
        .catch(() => {});
    };
    let idleId: number | undefined;
    let timerId: ReturnType<typeof setTimeout> | undefined;
    if (typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(load, { timeout: 3000 });
    } else {
      timerId = setTimeout(load, 2500);
    }
    return () => {
      cancelled = true;
      if (idleId !== undefined) window.cancelIdleCallback?.(idleId);
      if (timerId !== undefined) clearTimeout(timerId);
    };
  }, [partyId, isAdmin]);

  useEffect(() => {
    if (!partyId) {
      setParty(null);
      setLoading(false);
      setSyncError('');
      refreshList();
      return;
    }

    const cached = redirectTarget ? null : readCachedParty(partyId);
    setParty(cached);
    setLoading(!cached);
    setPartyFresh(false);
    setSyncError('');
    const unsub = subscribeParty(
      partyId,
      (data) => {
        setParty(data);
        setPartyFresh(true);
        setLoading(false);
        refreshList();
      },
      (err) => {
        setSyncError(err.message);
        setLoading(false);
      }
    );

    return () => unsub();
  }, [partyId, redirectTarget, refreshList]);

  // 處理站內短跳轉：?p=<id>&go=cal（Google 日曆）或 ?p=<id>&go=map（Google 地圖）
  useEffect(() => {
    if (!party || !redirectTarget) return;
    const destination =
      redirectTarget === 'cal'
        ? buildGoogleCalendarUrl(party, buildShortPartyUrl(party.id))
        : buildGoogleMapsUrl(
            [party.location?.trim(), party.address?.trim()].filter(Boolean).join(' ')
          );
    window.location.replace(destination);
  }, [party, redirectTarget]);

  async function handleSignIn() {
    setAuthBusy(true);
    setAuthError('');
    try {
      await signInWithGoogle();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '登入失敗，請稍後再試';
      if (!msg.includes('popup-closed-by-user')) {
        setAuthError(`Google 登入失敗：${msg}`);
      }
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleSignOut() {
    setAuthBusy(true);
    setAuthError('');
    try {
      await signOutUser();
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleUpdateParty(updated: Party) {
    if (!isAdmin) return;
    if (!partyFresh) {
      toast.error('同步最新資料中，請稍候再試');
      throw new Error('同步最新資料中，請稍候再試');
    }
    const prev = party;
    setParty(updated);
    try {
      await saveParty(updated);
      refreshList();
    } catch (err) {
      setParty(prev);
      throw err;
    }
  }

  async function handleSaveSelfRsvp(guest: Guest) {
    if (!party || !user) return;
    if (!partyFresh) {
      throw new Error('同步最新資料中，請稍候再試');
    }
    const existing = party.rsvps?.[user.uid];
    const nextApproval: ApprovalStatus =
      existing?.approvalStatus === 'approved'
        ? 'approved'
        : existing?.approvalStatus === 'waitlist'
          ? 'waitlist'
          : 'pending';
    const entry: Guest = {
      ...guest,
      id: user.uid,
      uid: user.uid,
      email: user.email ?? undefined,
      approvalStatus: nextApproval,
      updatedAt: new Date().toISOString(),
    };
    const optimistic: Party = {
      ...party,
      rsvps: {
        ...(party.rsvps ?? {}),
        [user.uid]: entry,
      },
      updatedAt: entry.updatedAt,
    };
    setParty(optimistic);
    const before = buildPartySummary(party);
    const after = buildPartySummary(optimistic);
    await upsertSelfRsvp(party.id, entry, {
      goingDelta: after.goingCount - before.goingCount,
      pendingDelta: after.pendingCount - before.pendingCount,
    });
    refreshList();
    void Promise.all([
      user.getIdToken(),
      import('./lib/notifyAdmins'),
      import('./lib/mediaApiBase'),
    ])
      .then(([idToken, { notifyAdminsOnRsvp }, { readCachedMediaApiBase }]) =>
        notifyAdminsOnRsvp({
          apiBase: readCachedMediaApiBase(),
          idToken,
          partyId: party.id,
          partyTitle: party.title,
          guestName: entry.name,
          status: entry.status,
          identityOrIg: entry.identityOrIg,
          note: entry.note,
          updatedAt: entry.updatedAt,
          isUpdate: Boolean(existing),
        })
      )
      .catch(() => {});
  }

  async function handleAdminChangeGuestStatus(guestId: string, nextStatus: RsvpStatus) {
    if (!party || !isAdmin) return;
    if (!partyFresh) {
      toast.error('同步最新資料中，請稍候再試');
      return;
    }
    try {
      const updated = await adminUpdateGuestStatus(party, guestId, nextStatus);
      setParty(updated);
      refreshList();
    } catch (err) {
      const detail = err instanceof Error ? err.message : '更新失敗';
      toast.error(`更新出席狀態失敗：${detail}`);
    }
  }

  async function handleAdminSetRsvpApproval(guestId: string, approvalStatus: ApprovalStatus) {
    if (!party || !isAdmin) return;
    if (!partyFresh) {
      toast.error('同步最新資料中，請稍候再試');
      return;
    }
    try {
      const updated = await adminSetRsvpApproval(party, guestId, approvalStatus);
      setParty(updated);
      refreshList();
      const labels: Record<ApprovalStatus, string> = {
        approved: '已批准參加者加入名單',
        waitlist: '已安排至候補名單',
        rejected: '已拒絕該報名申請',
        pending: '已設為待審核',
      };
      toast.success(labels[approvalStatus]);
      if (approvalStatus === 'approved') {
        fireConfetti('approve');
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : '權限不足或網路錯誤';
      toast.error(`審核操作失敗：${detail}（請確認雲端權限設定）`);
    }
  }

  async function handleAdminRemoveGuest(guestId: string) {
    if (!party || !isAdmin) return;
    if (!partyFresh) {
      toast.error('同步最新資料中，請稍候再試');
      return;
    }
    try {
      const updated = await adminRemoveGuest(party, guestId);
      setParty(updated);
      refreshList();
      toast.success('已從名單移除');
    } catch (err) {
      const detail = err instanceof Error ? err.message : '移除失敗';
      toast.error(`移除參加者失敗：${detail}`);
    }
  }

  async function handleSaveHostPaymentProfile(profile: HostPaymentProfile) {
    if (!isAdmin) return;
    const saved = await saveHostPaymentProfile(profile);
    setHostPaymentProfile(saved);
  }

  async function handleChangeDefaultTheme(nextTheme: AppTheme) {
    if (!isAdmin) return;
    setAppTheme(nextTheme);
    try {
      await saveAppTheme(nextTheme);
      toast.success(`已切換首頁預設主題：${getThemeTokens(nextTheme).name}`);
    } catch {
      toast.error('主題同步失敗，請檢查 Realtime Database 規則');
    }
  }

  async function handleChangePartyTheme(nextTheme: AppTheme) {
    if (!isAdmin || !party) return;
    try {
      await handleUpdateParty({
        ...party,
        theme: nextTheme,
      });
      toast.success(`此活動主題已切換為「${getThemeTokens(nextTheme).name}」`);
    } catch {
      toast.error('活動主題儲存失敗，請稍後再試');
    }
  }

  async function handleAddAdminEmail(email: string) {
    if (!isOwner) return;
    const added = await addAdminEmail(email);
    toast.success(`已新增管理員：${added}`);
  }

  async function handleRemoveAdminEmail(email: string) {
    if (!isOwner) return;
    await removeAdminEmail(email);
    toast.success(`已移除管理員：${email}`);
  }

  if (!partyId) {
    // 唔等 auth 先出首頁：先顯示快取／摘要列表，登入狀態之後先補上。
    return (
      <Suspense fallback={<PageLoading />}>
      <HomeView
        recentParties={partySummaries}
        authReady={authReady}
        isAdmin={isAdmin}
        isOwner={isOwner}
        adminEmails={adminEmails}
        onAddAdminEmail={handleAddAdminEmail}
        onRemoveAdminEmail={handleRemoveAdminEmail}
        currentUser={user}
        hostPaymentProfile={hostPaymentProfile}
        appTheme={appTheme}
        onChangeTheme={handleChangeDefaultTheme}
        authBusy={authBusy}
        authError={authError}
        listSyncError={listSyncError}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
        onOpenParty={(id) => navigateToParty(id)}
        onRefreshList={refreshList}
      />
      </Suspense>
    );
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
        {redirectTarget === 'cal'
          ? '正在開啟 Google 日曆...'
          : redirectTarget === 'map'
            ? '正在開啟 Google 地圖...'
            : '載入派對資料中...'}
      </div>
    );
  }

  if (party && redirectTarget) {
    const destination =
      redirectTarget === 'cal'
        ? buildGoogleCalendarUrl(party, buildShortPartyUrl(party.id))
        : buildGoogleMapsUrl(
            [party.location?.trim(), party.address?.trim()].filter(Boolean).join(' ')
          );
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-50 px-4 text-center">
        <p className="text-sm font-bold text-slate-800">
          {redirectTarget === 'cal' ? '正在跳轉至 Google 日曆...' : '正在跳轉至 Google 地圖...'}
        </p>
        <a
          href={destination}
          className="rounded-xl bg-brand-600 px-4 py-2 text-xs font-semibold text-white hover:bg-brand-700"
        >
          立即開啟
        </a>
        <button
          type="button"
          onClick={() => navigateToParty(party.id)}
          className="text-xs font-medium text-slate-500 underline underline-offset-2 hover:text-slate-700"
        >
          查看活動詳情
        </button>
      </div>
    );
  }

  if (!party) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-50 px-4 text-center">
        <p className="text-base font-bold text-slate-800">搵唔到呢個派對活動</p>
        <p className="max-w-sm text-xs text-slate-500">
          {syncError
            ? `連線錯誤：${syncError}（請檢查雲端資料庫及權限設定）`
            : '連結可能已失效，或該派對尚未建立，請向主辦人確認連結。'}
        </p>
        <button
          type="button"
          onClick={() => navigateToParty(null)}
          className="rounded-xl bg-brand-600 px-4 py-2 text-xs font-semibold text-white hover:bg-brand-700"
        >
          返回首頁
        </button>
      </div>
    );
  }

  return (
    <Suspense fallback={<PageLoading text="載入派對資料中..." />}>
    <PartyDashboard
      party={party}
      syncing={!partyFresh}
      pastGuests={pastGuests}
      isAdmin={isAdmin}
      currentUser={user}
      hostPaymentProfile={hostPaymentProfile}
      appTheme={activeTheme}
      onChangeTheme={handleChangePartyTheme}
      authBusy={authBusy}
      authError={authError}
      onBack={() => navigateToParty(null)}
      onSignIn={handleSignIn}
      onSignOut={handleSignOut}
      onUpdateParty={handleUpdateParty}
      onSaveHostPaymentProfile={handleSaveHostPaymentProfile}
      onSaveSelfRsvp={handleSaveSelfRsvp}
      onAdminChangeGuestStatus={handleAdminChangeGuestStatus}
      onAdminSetRsvpApproval={handleAdminSetRsvpApproval}
      onAdminRemoveGuest={handleAdminRemoveGuest}
    />
    </Suspense>
  );
}

export default App;
