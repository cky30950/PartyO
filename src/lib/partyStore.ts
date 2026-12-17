import { get, increment, onValue, ref, remove, set, update } from 'firebase/database';
import { app, decodeEmailKey, encodeEmailKey, OWNER_EMAIL, rtdb } from './firebase';
import { isValidAppTheme } from './themes';
import { buildPartySummary, normalizePartySummary } from './partySummary';
import type {
  AppTheme,
  ApprovalStatus,
  Expense,
  Guest,
  HostPaymentProfile,
  Party,
  PartySummary,
  PastGuestRecord,
  RsvpStatus,
} from '../types/party';

export {
  getAllGuests,
  getApprovedGuests,
  getPendingRsvps,
  getRejectedRsvps,
  getWaitlistRsvps,
  isHostGuest,
} from './partySummary';

const RECENT_CACHE_KEY = 'partyo_recent_parties_v1';
const SUMMARY_CACHE_KEY = 'partyo_party_summaries_v1';
const PARTY_CACHE_PREFIX = 'partyo_party_cache_v1:';
const HOST_PAYMENT_CACHE_KEY = 'partyo_host_payment_profile_v1';
const APP_THEME_CACHE_KEY = 'partyo_app_theme_v1';

export function generateId(prefix = ''): string {
  const random = Math.random().toString(36).slice(2, 10);
  const time = Date.now().toString(36).slice(-4);
  return prefix ? `${prefix}_${random}${time}` : `${random}${time}`;
}

/**
 * 遞迴移除物件中的 undefined 欄位，避免 Firebase Realtime Database 拒絕寫入
 */
function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return value;
}

function toArray<T>(val: unknown): T[] {
  if (Array.isArray(val)) return val.filter((item): item is T => item != null);
  if (val && typeof val === 'object') {
    return Object.values(val as Record<string, T>).filter((item): item is T => item != null);
  }
  return [];
}

/**
 * Realtime Database 會略過空陣列與空物件，讀取時統一補回預設欄位
 */
function normalizeParty(raw: Partial<Party> & { id?: string }, fallbackId = ''): Party {
  const expenses = toArray<Expense>(raw.expenses).map((exp) => ({
    ...exp,
    participantIds: toArray<string>(exp.participantIds),
  }));

  return {
    id: raw.id || fallbackId,
    title: raw.title ?? '',
    description: raw.description ?? '',
    startTime: raw.startTime ?? '',
    endTime: raw.endTime ?? '',
    location: raw.location ?? '',
    address: raw.address ?? '',
    hostName: raw.hostName ?? '',
    maxGuests: typeof raw.maxGuests === 'number' && raw.maxGuests > 0 ? raw.maxGuests : undefined,
    theme: isValidAppTheme(raw.theme) ? raw.theme : undefined,
    announcement: raw.announcement ?? '',
    announcementUpdatedAt: raw.announcementUpdatedAt ?? '',
    manuallyEnded: typeof raw.manuallyEnded === 'boolean' ? raw.manuallyEnded : undefined,
    currency: raw.currency ?? 'HK$',
    paymeLink: raw.paymeLink ?? '',
    paymeQrImage: raw.paymeQrImage ?? '',
    fpsInfo: raw.fpsInfo ?? '',
    fpsQrImage: raw.fpsQrImage ?? '',
    youtubePlaylistId: raw.youtubePlaylistId ?? '',
    youtubePlaylistUrl: raw.youtubePlaylistUrl ?? '',
    youtubePlaylistName: raw.youtubePlaylistName ?? '',
    themeSong:
      raw.themeSong && typeof raw.themeSong === 'object' && raw.themeSong.videoId
        ? {
            videoId: raw.themeSong.videoId,
            title: raw.themeSong.title || '',
            artists: raw.themeSong.artists || '',
            thumbnail: raw.themeSong.thumbnail || '',
            url: raw.themeSong.url || `https://music.youtube.com/watch?v=${raw.themeSong.videoId}`,
          }
        : undefined,
    guests: toArray<Guest>(raw.guests),
    rsvps: raw.rsvps && typeof raw.rsvps === 'object' ? raw.rsvps : {},
    expenses,
    settlementPayments:
      raw.settlementPayments && typeof raw.settlementPayments === 'object'
        ? raw.settlementPayments
        : {},
    createdAt: raw.createdAt ?? '',
    updatedAt: raw.updatedAt ?? '',
  };
}

export function collectPastGuestsWithEmail(parties: Party[]): PastGuestRecord[] {
  const byEmail = new Map<string, PastGuestRecord>();
  const seenPartyPerEmail = new Map<string, Set<string>>();

  for (const p of parties) {
    const candidates: Guest[] = [
      ...(p.guests ?? []),
      ...Object.values(p.rsvps ?? {}),
    ];
    for (const g of candidates) {
      if (!g || g.approvalStatus === 'rejected') continue;
      const email = (g.email || '').trim().toLowerCase();
      if (!email) continue;

      let partySet = seenPartyPerEmail.get(email);
      if (!partySet) {
        partySet = new Set<string>();
        seenPartyPerEmail.set(email, partySet);
      }
      partySet.add(p.id);

      const updatedAt = g.updatedAt || p.updatedAt || p.createdAt || '';
      const existing = byEmail.get(email);
      if (!existing) {
        byEmail.set(email, {
          email,
          name: g.name?.trim() || email.split('@')[0],
          uid: g.uid || undefined,
          identityOrIg: g.identityOrIg?.trim() || undefined,
          attendedCount: partySet.size,
          lastUpdatedAt: updatedAt,
          lastPartyTitle: p.title || undefined,
        });
      } else {
        existing.attendedCount = partySet.size;
        if (updatedAt > existing.lastUpdatedAt) {
          existing.lastUpdatedAt = updatedAt;
          if (g.name?.trim()) existing.name = g.name.trim();
          if (g.uid) existing.uid = g.uid;
          if (g.identityOrIg?.trim()) existing.identityOrIg = g.identityOrIg.trim();
          if (p.title) existing.lastPartyTitle = p.title;
        } else {
          if (!existing.uid && g.uid) existing.uid = g.uid;
          if (!existing.identityOrIg && g.identityOrIg?.trim()) {
            existing.identityOrIg = g.identityOrIg.trim();
          }
        }
      }
    }
  }

  return Array.from(byEmail.values()).sort((a, b) =>
    b.lastUpdatedAt.localeCompare(a.lastUpdatedAt)
  );
}

/**
 * 首頁摘要快取（輕量）：只存 PartySummary，唔再將所有派對完整資料
 * （連 QR 圖片、開支）塞入 localStorage。
 */
let summaryMapMemory: Record<string, PartySummary> | null = null;

function readSummaryMap(): Record<string, PartySummary> {
  if (summaryMapMemory) return summaryMapMemory;
  try {
    const raw = localStorage.getItem(SUMMARY_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, Partial<PartySummary>>;
      const normalized: Record<string, PartySummary> = {};
      for (const [id, item] of Object.entries(parsed)) {
        const summary = normalizePartySummary(item, id);
        if (summary) normalized[id] = summary;
      }
      summaryMapMemory = normalized;
      return normalized;
    }
  } catch {
    // fall through to legacy migration
  }
  // 一次性遷移舊版完整派對快取：抽出摘要後刪走舊 key，之後唔再 parse 大 JSON。
  try {
    const legacyRaw = localStorage.getItem(RECENT_CACHE_KEY);
    if (!legacyRaw) {
      summaryMapMemory = {};
      return summaryMapMemory;
    }
    const parsed = JSON.parse(legacyRaw) as Record<string, Partial<Party>>;
    const migrated: Record<string, PartySummary> = {};
    for (const [id, item] of Object.entries(parsed)) {
      if (item) migrated[id] = buildPartySummary(normalizeParty(item, id));
    }
    if (writeSummaryMap(migrated)) {
      localStorage.removeItem(RECENT_CACHE_KEY);
    }
    return migrated;
  } catch {
    summaryMapMemory = {};
    return summaryMapMemory;
  }
}

let lastSummaryCacheJson = '';

function writeSummaryMap(map: Record<string, PartySummary>): boolean {
  summaryMapMemory = map;
  try {
    const json = JSON.stringify(map);
    if (json === lastSummaryCacheJson) return true;
    localStorage.setItem(SUMMARY_CACHE_KEY, json);
    lastSummaryCacheJson = json;
    return true;
  } catch {
    return false;
  }
}

function upsertCachedSummary(summary: PartySummary): void {
  const map = readSummaryMap();
  const existing = map[summary.id];
  if (existing && JSON.stringify(existing) === JSON.stringify(summary)) return;
  map[summary.id] = summary;
  writeSummaryMap(map);
}

function removeCachedSummary(partyId: string): void {
  const map = readSummaryMap();
  if (!(partyId in map)) return;
  delete map[partyId];
  writeSummaryMap(map);
}

export function listCachedPartySummaries(): PartySummary[] {
  return Object.values(readSummaryMap()).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt)
  );
}

/**
 * 單一派對快取：只保留最近開啟／儲存嗰個活動嘅完整資料，
 * 令再次入同一活動時可以即時顯示，唔使等雲端 snapshot。
 */
export function readCachedParty(partyId: string): Party | null {
  try {
    const raw = localStorage.getItem(PARTY_CACHE_PREFIX + partyId);
    if (raw) {
      const party = normalizeParty(JSON.parse(raw) as Partial<Party>, partyId);
      return party.id === partyId ? party : null;
    }
  } catch {
    // ignore corrupted cache
  }
  // 舊版快取可能仲有呢個活動：抽出嚟用，順手觸發摘要遷移。
  try {
    const legacyRaw = localStorage.getItem(RECENT_CACHE_KEY);
    if (!legacyRaw) return null;
    const parsed = JSON.parse(legacyRaw) as Record<string, Partial<Party>>;
    const item = parsed[partyId];
    readSummaryMap(); // 遷移並刪走舊 key
    if (!item) return null;
    const party = normalizeParty(item, partyId);
    writeCachedParty(party, true);
    return party;
  } catch {
    return null;
  }
}

let cachedPartyWriteTimer: ReturnType<typeof setTimeout> | null = null;
let lastCachedPartyKey = '';

function writeCachedParty(party: Party, immediate = false): void {
  const key = `${party.id}:${party.updatedAt}:${JSON.stringify(party).length}`;
  if (key === lastCachedPartyKey) return;
  lastCachedPartyKey = key;
  const write = () => {
    cachedPartyWriteTimer = null;
    try {
      // 只保留一個活動嘅完整快取，避免 localStorage 無限脹大。
      for (let i = localStorage.length - 1; i >= 0; i -= 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith(PARTY_CACHE_PREFIX) && k !== PARTY_CACHE_PREFIX + party.id) {
          localStorage.removeItem(k);
        }
      }
      localStorage.setItem(PARTY_CACHE_PREFIX + party.id, JSON.stringify(party));
    } catch {
      // Ignore storage quota errors
    }
  };
  if (cachedPartyWriteTimer) clearTimeout(cachedPartyWriteTimer);
  if (immediate) {
    write();
    return;
  }
  // 延遲寫入，避免 snapshot 連續更新時同步 stringify 阻塞畫面。
  cachedPartyWriteTimer = setTimeout(write, 400);
}

function removeCachedParty(partyId: string): void {
  if (cachedPartyWriteTimer) {
    clearTimeout(cachedPartyWriteTimer);
    cachedPartyWriteTimer = null;
  }
  try {
    localStorage.removeItem(PARTY_CACHE_PREFIX + partyId);
  } catch {
    // ignore
  }
  if (lastCachedPartyKey.startsWith(`${partyId}:`)) lastCachedPartyKey = '';
}

/**
 * 將摘要寫入雲端 `partySummaries/<id>`。Best-effort：
 * 規則未部署或權限不足時靜默失敗，唔可以阻住派對本身嘅儲存；
 * 首頁會用 fallback 補齊缺失摘要。
 */
async function writePartySummaryToCloud(party: Party): Promise<void> {
  const summary = buildPartySummary(party);
  upsertCachedSummary(summary);
  try {
    await set(ref(rtdb, `partySummaries/${summary.id}`), stripUndefined(summary));
  } catch {
    // 短暫網絡問題重試一次；仍失敗就靠首頁 fallback／backfill 補齊。
    await new Promise((resolve) => setTimeout(resolve, 2000));
    try {
      await set(ref(rtdb, `partySummaries/${summary.id}`), stripUndefined(summary));
    } catch {
      // 摘要未寫入雲端時，首頁 fallback 會處理
    }
  }
}

export async function saveParty(party: Party): Promise<void> {
  const updated: Party = stripUndefined({
    ...party,
    updatedAt: new Date().toISOString(),
  });

  await set(ref(rtdb, `parties/${updated.id}`), updated);
  writeCachedParty(updated, true);
  invalidateAllPartiesCache();
  await writePartySummaryToCloud(updated);
}

/**
 * 已登入 Google 的訪客新增或更新自己的報名記錄（只寫入 rsvps[uid] 與 updatedAt）。
 * summaryDelta 為今次報名對首頁計數嘅增減，以 increment 原子更新，
 * best-effort，失敗唔影響報名本身。
 */
export async function upsertSelfRsvp(
  partyId: string,
  guest: Guest,
  summaryDelta?: { goingDelta: number; pendingDelta: number }
): Promise<void> {
  if (!guest.uid) {
    throw new Error('缺少使用者 UID，無法更新報名狀態');
  }
  const updatedAt = new Date().toISOString();
  const entry: Guest = stripUndefined({
    ...guest,
    id: guest.uid,
    uid: guest.uid,
    approvalStatus: guest.approvalStatus ?? 'pending',
    updatedAt,
  });

  await update(ref(rtdb, `parties/${partyId}`), {
    [`rsvps/${guest.uid}`]: entry,
    updatedAt,
  });

  const cached = readCachedParty(partyId);
  if (cached) {
    writeCachedParty({
      ...cached,
      rsvps: { ...(cached.rsvps ?? {}), [guest.uid]: entry },
      updatedAt,
    });
  }
  if (summaryDelta && (summaryDelta.goingDelta !== 0 || summaryDelta.pendingDelta !== 0)) {
    const map = readSummaryMap();
    if (map[partyId]) {
      map[partyId] = {
        ...map[partyId],
        goingCount: Math.max(0, map[partyId].goingCount + summaryDelta.goingDelta),
        pendingCount: Math.max(0, map[partyId].pendingCount + summaryDelta.pendingDelta),
        updatedAt,
      };
      writeSummaryMap(map);
    }
    // 用 increment 原子調整計數，多人同時 RSVP 唔會互相覆蓋；唔等佢完成先回覆。
    const patch: Record<string, unknown> = { updatedAt };
    if (summaryDelta.goingDelta !== 0) patch.goingCount = increment(summaryDelta.goingDelta);
    if (summaryDelta.pendingDelta !== 0) {
      patch.pendingCount = increment(summaryDelta.pendingDelta);
    }
    void update(ref(rtdb, `partySummaries/${partyId}`), patch).catch(() => {
      // 摘要未建立或規則未部署時跳過；管理員下次儲存／首頁 backfill 會補齊。
      // 規則 validate 會阻止喺無摘要時建立只有計數嘅殘缺節點。
    });
  }
}

/**
 * 主辦人更新任一參加者的出席狀態（自動判斷屬於 rsvps 或 guests）
 */
export async function adminUpdateGuestStatus(
  party: Party,
  guestId: string,
  nextStatus: RsvpStatus
): Promise<Party> {
  const updatedAt = new Date().toISOString();
  let nextParty: Party;

  if (party.rsvps && party.rsvps[guestId]) {
    const nextEntry: Guest = stripUndefined({
      ...party.rsvps[guestId],
      status: nextStatus,
      updatedAt,
    });
    await update(ref(rtdb, `parties/${party.id}`), {
      [`rsvps/${guestId}`]: nextEntry,
      updatedAt,
    });
    nextParty = {
      ...party,
      rsvps: { ...party.rsvps, [guestId]: nextEntry },
      updatedAt,
    };
  } else {
    const nextGuests = stripUndefined(
      party.guests.map((g) =>
        g.id === guestId ? { ...g, status: nextStatus, updatedAt } : g
      )
    );
    await update(ref(rtdb, `parties/${party.id}`), {
      guests: nextGuests,
      updatedAt,
    });
    nextParty = { ...party, guests: nextGuests, updatedAt };
  }
  writeCachedParty(nextParty);
  await writePartySummaryToCloud(nextParty);
  return nextParty;
}

/**
 * 主辦人審核訪客報名（批准或拒絕）
 */
export async function adminSetRsvpApproval(
  party: Party,
  guestId: string,
  approvalStatus: ApprovalStatus
): Promise<Party> {
  const existing = party.rsvps?.[guestId];
  if (!existing) return party;

  const updatedAt = new Date().toISOString();
  const nextEntry: Guest = stripUndefined({
    ...existing,
    approvalStatus,
    status: approvalStatus === 'approved' && existing.approvalStatus === 'waitlist' ? 'going' : existing.status,
    updatedAt,
  });
  await update(ref(rtdb, `parties/${party.id}`), {
    [`rsvps/${guestId}`]: nextEntry,
    updatedAt,
  });
  const nextParty: Party = {
    ...party,
    rsvps: { ...(party.rsvps ?? {}), [guestId]: nextEntry },
    updatedAt,
  };
  writeCachedParty(nextParty);
  await writePartySummaryToCloud(nextParty);
  return nextParty;
}

/**
 * 主辦人移除任一參加者（自動判斷屬於 rsvps 或 guests）
 */
export async function adminRemoveGuest(party: Party, guestId: string): Promise<Party> {
  const updatedAt = new Date().toISOString();
  let nextParty: Party;

  if (party.rsvps && party.rsvps[guestId]) {
    await update(ref(rtdb, `parties/${party.id}`), {
      [`rsvps/${guestId}`]: null,
      updatedAt,
    });
    const nextRsvps = { ...party.rsvps };
    delete nextRsvps[guestId];
    nextParty = { ...party, rsvps: nextRsvps, updatedAt };
  } else {
    const nextGuests = stripUndefined(party.guests.filter((g) => g.id !== guestId));
    await update(ref(rtdb, `parties/${party.id}`), {
      guests: nextGuests,
      updatedAt,
    });
    nextParty = { ...party, guests: nextGuests, updatedAt };
  }
  writeCachedParty(nextParty);
  await writePartySummaryToCloud(nextParty);
  return nextParty;
}

export async function fetchPartyOnce(
  partyId: string,
  options?: { cacheParty?: boolean }
): Promise<Party | null> {
  const snap = await get(ref(rtdb, `parties/${partyId}`));
  if (!snap.exists()) return null;

  const data = normalizeParty(snap.val() as Partial<Party>, partyId);
  if (options?.cacheParty !== false) writeCachedParty(data);
  upsertCachedSummary(buildPartySummary(data));
  return data;
}

/**
 * 即時監聽單一派對活動（Realtime Database WebSocket 推送）
 */
export function subscribeParty(
  partyId: string,
  onData: (party: Party | null) => void,
  onError?: (err: Error) => void
): () => void {
  const partyRef = ref(rtdb, `parties/${partyId}`);
  return onValue(
    partyRef,
    (snap) => {
      if (snap.exists()) {
        const data = normalizeParty(snap.val() as Partial<Party>, partyId);
        writeCachedParty(data);
        upsertCachedSummary(buildPartySummary(data));
        onData(data);
      } else {
        removeCachedParty(partyId);
        removeCachedSummary(partyId);
        onData(null);
      }
    },
    (err) => {
      onError?.(err);
    }
  );
}

const ALL_PARTIES_CACHE_TTL_MS = 5 * 60 * 1000;
let cachedAllParties: { data: Party[]; expiresAt: number } | null = null;

function invalidateAllPartiesCache(): void {
  cachedAllParties = null;
}

/**
 * 單次讀取所有派對並快取 5 分鐘（只供歷次參加者彙整同摘要 backfill，
 * 唔再用於首頁列表；呼叫方應延遲到 idle 先執行）。
 */
export async function fetchAllPartiesOnce(forceRefresh = false): Promise<Party[]> {
  if (!forceRefresh && cachedAllParties && Date.now() < cachedAllParties.expiresAt) {
    return cachedAllParties.data;
  }
  const snap = await get(ref(rtdb, 'parties'));
  if (!snap.exists()) {
    writeSummaryMap({});
    cachedAllParties = { data: [], expiresAt: Date.now() + ALL_PARTIES_CACHE_TTL_MS };
    return [];
  }
  const rawMap = snap.val() as Record<string, Partial<Party>>;
  const parties: Party[] = [];
  for (const [id, item] of Object.entries(rawMap)) {
    if (!item) continue;
    parties.push(normalizeParty(item, id));
  }
  // 唔喺呢度覆寫摘要快取：呢個 fetch 可能係 idle 嘅歷次參加者彙整，
  // 結果未必係最新列表狀態；摘要快取由首頁訂閱維護。
  const sorted = parties.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  cachedAllParties = { data: sorted, expiresAt: Date.now() + ALL_PARTIES_CACHE_TTL_MS };
  return sorted;
}

/**
 * 以 shallow REST 讀取所有派對 id（只回傳 key，唔下載內容），
 * 用嚟偵測邊啲舊派對未有摘要。失敗時回傳 null。
 */
async function fetchPartyIdsShallow(): Promise<Set<string> | null> {
  try {
    const databaseURL = app.options.databaseURL;
    if (!databaseURL) return null;
    const res = await fetch(`${databaseURL.replace(/\/+$/, '')}/parties.json?shallow=true`);
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, unknown> | null;
    return new Set(data ? Object.keys(data) : []);
  } catch {
    return null;
  }
}

/**
 * 首頁即時監聽輕量摘要列表（`partySummaries`），唔再下載所有派對完整資料。
 *
 * 舊派對未有摘要時嘅處理：
 * - 用 shallow key 清單偵測缺失；有缺失先至單次讀取完整派對補齊列表顯示，
 * - 管理員（canBackfill）會順手將缺失摘要寫返雲端，之後所有人入首頁都只讀摘要；
 * - 規則未部署時寫入會靜默失敗，列表仍以 fallback 顯示正確，唔會漏活動。
 */
export function subscribePartySummaries(
  onData: (summaries: PartySummary[]) => void,
  onError?: (err: Error) => void,
  options?: { canBackfill?: boolean }
): () => void {
  let cancelled = false;
  let cloudSummaries: Record<string, PartySummary> = {};
  // 先以本機快取墊底，雲端摘要未齊時列表唔會閃爍或變空。
  let fallbackSummaries: Record<string, PartySummary> = { ...readSummaryMap() };
  let staleIds = new Set<string>();
  let checkedOnce = false;
  let checking = false;

  const emit = (force = false) => {
    if (cancelled) return;
    const merged: Record<string, PartySummary> = { ...fallbackSummaries };
    for (const [id, summary] of Object.entries(cloudSummaries)) {
      if (!staleIds.has(id)) merged[id] = summary;
    }
    // 完整性未確認前唔好用空列表覆蓋快取顯示（舊派對可能未有摘要）。
    if (!force && !checkedOnce && Object.keys(merged).length === 0) return;
    const sorted = Object.values(merged).sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt)
    );
    writeSummaryMap(merged);
    onData(sorted);
  };

  const checkCompleteness = async () => {
    if (checking || cancelled) return;
    checking = true;
    try {
      const partyIds = await fetchPartyIdsShallow();
      if (cancelled) return;
      if (!partyIds) {
        // 偵測唔到（離線／暫時失敗）：保留快取 fallback，唔好令無摘要嘅派對消失；
        // 連一個摘要都無先至 fallback 讀完整列表，避免首頁空白。之後 focus／定時會再檢。
        if (Object.keys(cloudSummaries).length === 0) {
          try {
            const parties = await fetchAllPartiesOnce();
            if (cancelled) return;
            fallbackSummaries = Object.fromEntries(
              parties.map((party) => [party.id, buildPartySummary(party)])
            );
            checkedOnce = true;
            emit(true);
          } catch (err) {
            if (!cancelled && Object.keys(fallbackSummaries).length === 0) {
              onError?.(err instanceof Error ? err : new Error('無法讀取雲端派對列表'));
            }
          }
        } else {
          emit();
        }
        return;
      }
      checkedOnce = true;
      staleIds = new Set(
        Object.keys(cloudSummaries).filter((id) => !partyIds.has(id))
      );
      // fallback 入面已不存在嘅派對（例如舊版 client 刪除）一併清走。
      for (const id of Object.keys(fallbackSummaries)) {
        if (!partyIds.has(id)) delete fallbackSummaries[id];
      }
      const missingIds = [...partyIds].filter((id) => !(id in cloudSummaries));
      if (missingIds.length === 0) {
        fallbackSummaries = {};
        emit(true);
        return;
      }
      try {
        let parties = await fetchAllPartiesOnce();
        if (cancelled) return;
        let missing = parties.filter((party) => missingIds.includes(party.id));
        if (missing.length < missingIds.length) {
          // 5 分鐘記憶體快取可能未包含新派對，強制刷新一次。
          parties = await fetchAllPartiesOnce(true);
          if (cancelled) return;
          missing = parties.filter((party) => missingIds.includes(party.id));
        }
        fallbackSummaries = Object.fromEntries(
          missing.map((party) => [party.id, buildPartySummary(party)])
        );
        emit(true);
        if (options?.canBackfill) {
          // 逐個 best-effort 寫入；規則未部署時失敗亦唔影響顯示。
          await Promise.all(missing.map((party) => writePartySummaryToCloud(party)));
        }
      } catch (err) {
        if (!cancelled && Object.keys(cloudSummaries).length === 0 && Object.keys(fallbackSummaries).length === 0) {
          onError?.(err instanceof Error ? err : new Error('無法讀取雲端派對列表'));
        }
      }
    } finally {
      checking = false;
    }
  };

  const unsub = onValue(
    ref(rtdb, 'partySummaries'),
    (snap) => {
      const rawMap = snap.exists()
        ? (snap.val() as Record<string, Partial<PartySummary>>)
        : {};
      const previousIds = Object.keys(cloudSummaries);
      cloudSummaries = {};
      for (const [id, item] of Object.entries(rawMap)) {
        const summary = normalizePartySummary(item, id);
        if (summary) {
          cloudSummaries[id] = summary;
          staleIds.delete(id); // 摘要重新出現就唔再當 stale
        }
      }
      // 其他裝置刪除活動時摘要會消失，唔好俾 fallback 快取令佢繼續顯示。
      for (const id of previousIds) {
        if (!(id in cloudSummaries)) {
          staleIds.add(id);
          delete fallbackSummaries[id];
        }
      }
      emit();
      void checkCompleteness();
    },
    (err) => {
      // 摘要節點讀唔到（例如規則未部署）：fallback 讀完整列表一次，保證列表正確。
      void (async () => {
        try {
          const parties = await fetchAllPartiesOnce();
          if (cancelled) return;
          fallbackSummaries = Object.fromEntries(
            parties.map((party) => [party.id, buildPartySummary(party)])
          );
          checkedOnce = true;
          emit(true);
          if (options?.canBackfill) {
            await Promise.all(parties.map((party) => writePartySummaryToCloud(party)));
          }
        } catch {
          if (!cancelled) onError?.(err);
        }
      })();
    }
  );

  // 舊版 client 新增／刪除派對唔會寫摘要：返到前景或每 5 分鐘用 shallow key 清單再檢一次（只讀 key，好輕）。
  const onVisible = () => {
    if (document.visibilityState === 'visible') void checkCompleteness();
  };
  document.addEventListener('visibilitychange', onVisible);
  const recheckTimer = setInterval(() => void checkCompleteness(), 5 * 60 * 1000);

  return () => {
    cancelled = true;
    document.removeEventListener('visibilitychange', onVisible);
    clearInterval(recheckTimer);
    unsub();
  };
}

export async function deleteParty(partyId: string): Promise<void> {
  await remove(ref(rtdb, `parties/${partyId}`));
  await Promise.all([
    remove(ref(rtdb, `partySummaries/${partyId}`)).catch(() => {}),
    remove(ref(rtdb, `partyPushTokens/${partyId}`)).catch(() => {}),
    remove(ref(rtdb, `partyRemindersSent/${partyId}`)).catch(() => {}),
  ]);
  removeCachedSummary(partyId);
  removeCachedParty(partyId);
  invalidateAllPartiesCache();
}

export function readCachedHostPaymentProfile(): HostPaymentProfile | null {
  try {
    const raw = localStorage.getItem(HOST_PAYMENT_CACHE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as HostPaymentProfile;
  } catch {
    return null;
  }
}

function writeCachedHostPaymentProfile(profile: HostPaymentProfile | null): void {
  try {
    if (!profile) {
      localStorage.removeItem(HOST_PAYMENT_CACHE_KEY);
    } else {
      localStorage.setItem(HOST_PAYMENT_CACHE_KEY, JSON.stringify(profile));
    }
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * 將主辦人常用收款資料（PayMe / 轉數快及二維碼）保存到雲端，供下次開新局自動套用
 */
export async function saveHostPaymentProfile(profile: HostPaymentProfile): Promise<HostPaymentProfile> {
  const cleaned: HostPaymentProfile = stripUndefined({
    paymeLink: profile.paymeLink?.trim() ?? '',
    paymeQrImage: profile.paymeQrImage ?? '',
    fpsInfo: profile.fpsInfo?.trim() ?? '',
    fpsQrImage: profile.fpsQrImage ?? '',
    updatedAt: new Date().toISOString(),
  });
  await set(ref(rtdb, 'adminConfig/paymentProfile'), cleaned);
  writeCachedHostPaymentProfile(cleaned);
  return cleaned;
}

/**
 * 即時監聽主辦人雲端預設收款資料
 */
export function subscribeHostPaymentProfile(
  onData: (profile: HostPaymentProfile | null) => void,
  onError?: (err: Error) => void
): () => void {
  const profileRef = ref(rtdb, 'adminConfig/paymentProfile');
  return onValue(
    profileRef,
    (snap) => {
      if (snap.exists()) {
        const data = snap.val() as HostPaymentProfile;
        writeCachedHostPaymentProfile(data);
        onData(data);
      } else {
        onData(null);
      }
    },
    (err) => {
      onError?.(err);
    }
  );
}

export function readCachedAppTheme(): AppTheme {
  try {
    const raw = localStorage.getItem(APP_THEME_CACHE_KEY);
    return isValidAppTheme(raw) ? raw : 'tavern';
  } catch {
    return 'tavern';
  }
}

function writeCachedAppTheme(theme: AppTheme): void {
  try {
    localStorage.setItem(APP_THEME_CACHE_KEY, theme);
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * 主辦人切換全站主題並即時同步至所有使用者
 */
export async function saveAppTheme(theme: AppTheme): Promise<void> {
  writeCachedAppTheme(theme);
  await set(ref(rtdb, 'appSettings/theme'), theme);
}

/**
 * 全站即時監聽主題設定（所有使用者同步更新）
 */
export function subscribeAppTheme(
  onData: (theme: AppTheme) => void,
  onError?: (err: Error) => void
): () => void {
  const themeRef = ref(rtdb, 'appSettings/theme');
  return onValue(
    themeRef,
    (snap) => {
      const raw = snap.val();
      const theme: AppTheme = isValidAppTheme(raw) ? raw : 'tavern';
      writeCachedAppTheme(theme);
      onData(theme);
    },
    (err) => {
      onError?.(err);
    }
  );
}

/**
 * 檢查目前登入用戶是否在雲端共同管理員名單內（僅讀取自己的 email key）
 */
export function subscribeSelfAdminStatus(
  email: string,
  onData: (isCoAdmin: boolean) => void
): () => void {
  const key = encodeEmailKey(email);
  const selfRef = ref(rtdb, `adminConfig/admins/${key}`);
  return onValue(
    selfRef,
    (snap) => {
      onData(snap.val() === true);
    },
    () => {
      onData(false);
    }
  );
}

/**
 * 主管理員專用：即時監聽所有已新增的共同管理員郵件清單
 */
export function subscribeAdminEmails(
  onData: (emails: string[]) => void,
  onError?: (err: Error) => void
): () => void {
  const adminsRef = ref(rtdb, 'adminConfig/admins');
  return onValue(
    adminsRef,
    (snap) => {
      if (!snap.exists()) {
        onData([]);
        return;
      }
      const raw = snap.val() as Record<string, unknown>;
      const emails = Object.entries(raw)
        .filter(([, val]) => val === true)
        .map(([key]) => decodeEmailKey(key))
        .filter((email) => email !== OWNER_EMAIL)
        .sort((a, b) => a.localeCompare(b));
      onData(emails);
    },
    (err) => {
      onError?.(err);
    }
  );
}

/**
 * 主管理員專用：新增共同管理員郵件
 */
export async function addAdminEmail(rawEmail: string): Promise<string> {
  const normalized = rawEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    throw new Error('請輸入有效的電郵地址');
  }
  if (normalized === OWNER_EMAIL) {
    throw new Error('此電郵已是主管理員，無需重複新增');
  }
  const key = encodeEmailKey(normalized);
  await set(ref(rtdb, `adminConfig/admins/${key}`), true);
  return normalized;
}

/**
 * 主管理員專用：移除共同管理員郵件
 */
export async function removeAdminEmail(rawEmail: string): Promise<void> {
  const normalized = rawEmail.trim().toLowerCase();
  if (normalized === OWNER_EMAIL) {
    throw new Error('無法移除主管理員帳號');
  }
  const key = encodeEmailKey(normalized);
  await remove(ref(rtdb, `adminConfig/admins/${key}`));
}
