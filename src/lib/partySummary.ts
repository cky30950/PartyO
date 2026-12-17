import { isValidAppTheme } from './themes';
import type { Guest, Party, PartySummary } from '../types/party';

/**
 * 判斷該參加者是否為活動搞手（相容舊資料名稱結尾含「（搞手）」）
 */
export function isHostGuest(guest: Pick<Guest, 'isHost' | 'name'>): boolean {
  return Boolean(guest.isHost || guest.name.includes('（搞手）'));
}

/**
 * 取得已通過審核的正式參加者名單（主辦人手動加入 + 已批准的訪客報名），供正式名單與費用分攤使用
 */
export function getApprovedGuests(party: Party): Guest[] {
  const byId = new Map<string, Guest>();
  for (const g of party.guests ?? []) {
    byId.set(g.id, { ...g, approvalStatus: g.approvalStatus ?? 'approved' });
  }
  const rsvpEntries = Object.values(party.rsvps ?? {})
    .filter((g) => (g.approvalStatus ?? 'approved') === 'approved')
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  for (const g of rsvpEntries) {
    byId.set(g.id, g);
  }
  return Array.from(byId.values());
}

/**
 * 取得待主辦人審核的訪客報名名單
 */
export function getPendingRsvps(party: Party): Guest[] {
  return Object.values(party.rsvps ?? {})
    .filter((g) => g.approvalStatus === 'pending')
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
}

/**
 * 取得候補名單（依申請時間先後排序）
 */
export function getWaitlistRsvps(party: Party): Guest[] {
  return Object.values(party.rsvps ?? {})
    .filter((g) => g.approvalStatus === 'waitlist')
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
}

/**
 * 取得已被拒絕的訪客報名（僅供主辦人檢視或重新批准）
 */
export function getRejectedRsvps(party: Party): Guest[] {
  return Object.values(party.rsvps ?? {})
    .filter((g) => g.approvalStatus === 'rejected')
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
}

export function getAllGuests(party: Party): Guest[] {
  return getApprovedGuests(party);
}

/**
 * 由完整派對資料建立首頁用的輕量摘要。
 * 刻意不含 guests/rsvps/expenses 明細及 PayMe/FPS QR 圖片。
 */
export function buildPartySummary(party: Party): PartySummary {
  return {
    id: party.id,
    title: party.title ?? '',
    description: party.description ?? '',
    startTime: party.startTime ?? '',
    ...(party.endTime ? { endTime: party.endTime } : {}),
    location: party.location ?? '',
    ...(party.address ? { address: party.address } : {}),
    hostName: party.hostName ?? '',
    ...(typeof party.maxGuests === 'number' && party.maxGuests > 0
      ? { maxGuests: party.maxGuests }
      : {}),
    ...(isValidAppTheme(party.theme) ? { theme: party.theme } : {}),
    ...(typeof party.manuallyEnded === 'boolean'
      ? { manuallyEnded: party.manuallyEnded }
      : {}),
    createdAt: party.createdAt ?? '',
    updatedAt: party.updatedAt ?? '',
    goingCount: getApprovedGuests(party).filter((g) => g.status === 'going').length,
    pendingCount: getPendingRsvps(party).length,
    expenseCount: party.expenses?.length ?? 0,
  };
}

function toCount(val: unknown): number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? Math.floor(val) : 0;
}

/**
 * 將 RTDB `partySummaries/<id>` 的原始資料正規化；資料不完整（例如只有計數欄位）時回傳 null，
 * 避免首頁出現無標題的假活動。
 */
export function normalizePartySummary(
  raw: Partial<PartySummary> | null | undefined,
  fallbackId = ''
): PartySummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' && raw.id ? raw.id : fallbackId;
  if (!id) return null;
  if (typeof raw.title !== 'string' || typeof raw.startTime !== 'string') return null;
  return {
    id,
    title: raw.title,
    description: typeof raw.description === 'string' ? raw.description : '',
    startTime: raw.startTime,
    ...(typeof raw.endTime === 'string' && raw.endTime ? { endTime: raw.endTime } : {}),
    location: typeof raw.location === 'string' ? raw.location : '',
    ...(typeof raw.address === 'string' && raw.address ? { address: raw.address } : {}),
    hostName: typeof raw.hostName === 'string' ? raw.hostName : '',
    ...(typeof raw.maxGuests === 'number' && raw.maxGuests > 0
      ? { maxGuests: raw.maxGuests }
      : {}),
    ...(isValidAppTheme(raw.theme) ? { theme: raw.theme } : {}),
    ...(typeof raw.manuallyEnded === 'boolean' ? { manuallyEnded: raw.manuallyEnded } : {}),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    goingCount: toCount(raw.goingCount),
    pendingCount: toCount(raw.pendingCount),
    expenseCount: toCount(raw.expenseCount),
  };
}
