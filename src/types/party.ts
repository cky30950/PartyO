import type { AppTheme } from '../lib/themes';
export type { AppTheme };

export type RsvpStatus = 'going' | 'maybe' | 'declined';

export type ApprovalStatus = 'approved' | 'pending' | 'waitlist' | 'rejected';

export interface Guest {
  id: string;
  uid?: string;
  email?: string;
  name: string;
  isHost?: boolean;
  status: RsvpStatus;
  approvalStatus?: ApprovalStatus;
  identityOrIg?: string; // 審核用：參加者身份或 IG ID
  note?: string;
  updatedAt: string;
}

export type SplitType = 'equal' | 'custom_shares' | 'exact';

export type ExpenseCategory = 'venue' | 'food' | 'drinks' | 'transport' | 'supplies' | 'other';

export interface Expense {
  id: string;
  title: string;
  amount: number; // HKD (or selected currency), up to 2 decimal places
  paidByGuestId: string;
  splitType: SplitType;
  participantIds: string[];
  customShares?: Record<string, number>; // e.g., { guestId: 1.5 }
  exactAmounts?: Record<string, number>; // e.g., { guestId: 120 }
  category: ExpenseCategory;
  receiptUrl?: string; // Cloudflare R2 儲存的原版單據圖片網址
  receiptKey?: string; // Cloudflare R2 物件路徑
  receiptSummary?: string; // Gemini AI 辨識摘要
  createdAt: string;
}

export type PaymentMethod = 'PayMe' | 'FPS' | 'Cash' | 'Other';

export interface SettlementPayment {
  key: string; // `${fromGuestId}__${toGuestId}`
  paid: boolean;
  paidAmount?: number; // 記錄確認收款當下的金額，避免補記開支後誤判為已全額付款
  method?: PaymentMethod;
  paidAt?: string;
}

export interface PartyThemeSong {
  videoId: string;
  title: string;
  artists?: string;
  thumbnail?: string;
  url?: string;
}

export interface Party {
  id: string;
  title: string;
  description: string;
  startTime: string; // ISO string or YYYY-MM-DDTHH:mm local datetime
  endTime?: string; // 選填，留空代表未指定結束時間
  location: string;
  address?: string;
  hostName: string;
  maxGuests?: number;
  theme?: AppTheme;
  announcement?: string;
  announcementUpdatedAt?: string;
  manuallyEnded?: boolean;
  currency: string;
  paymeLink?: string;
  paymeQrImage?: string;
  fpsInfo?: string;
  fpsQrImage?: string;
  youtubePlaylistId?: string;
  youtubePlaylistUrl?: string;
  youtubePlaylistName?: string;
  themeSong?: PartyThemeSong;
  spotifyPlaylistId?: string;
  spotifyPlaylistUrl?: string;
  spotifyPlaylistName?: string;
  guests: Guest[];
  rsvps?: Record<string, Guest>; // 以 Firebase Auth UID 為 key，訪客只能新增或更新自己的記錄
  expenses: Expense[];
  settlementPayments: Record<string, SettlementPayment>;
  createdAt: string;
  updatedAt: string;
}

/**
 * 首頁列表用的輕量摘要（RTDB `partySummaries/<id>`）。
 * 只含列表與複製活動所需的欄位，不含 guests/rsvps/expenses 及收款 QR 圖片，
 * 避免每次入首頁都要下載所有派對的完整資料。
 */
export interface PartySummary {
  id: string;
  title: string;
  description: string;
  startTime: string;
  endTime?: string;
  location: string;
  address?: string;
  hostName: string;
  maxGuests?: number;
  theme?: AppTheme;
  manuallyEnded?: boolean;
  createdAt: string;
  updatedAt: string;
  /** 已批准參加者中 status === 'going' 的人數（與首頁舊算法一致） */
  goingCount: number;
  /** 待審核報名人數 */
  pendingCount: number;
  /** 開支筆數 */
  expenseCount: number;
}

export interface GuestBalance {
  guestId: string;
  guestName: string;
  paid: number;
  owed: number;
  net: number; // positive = should receive, negative = owes others
}

export interface HostPaymentProfile {
  paymeLink?: string;
  paymeQrImage?: string;
  fpsInfo?: string;
  fpsQrImage?: string;
  updatedAt?: string;
}

export interface Transfer {
  key: string;
  fromGuestId: string;
  fromName: string;
  toGuestId: string;
  toName: string;
  amount: number;
}

export interface PartyPhoto {
  id: string;
  partyId: string;
  originalKey: string;
  originalUrl: string;
  thumbKey?: string;
  thumbUrl?: string;
  fileName: string;
  contentType: string;
  size: number;
  width?: number;
  height?: number;
  uploadedByUid: string;
  uploadedByName: string;
  uploadedAt: string;
}

export interface PartySong {
  id: string;
  partyId: string;
  trackId: string;
  uri: string;
  playlistItemId?: string;
  name: string;
  artists: string;
  albumName?: string;
  albumImage?: string;
  durationMs?: number;
  externalUrl: string;
  requestedByUid: string;
  requestedByName: string;
  requestedAt: string;
  syncedToYoutube?: boolean;
  syncedToSpotify?: boolean;
}

export interface PastGuestRecord {
  email: string;
  name: string;
  uid?: string;
  identityOrIg?: string;
  attendedCount: number;
  lastUpdatedAt: string;
  lastPartyTitle?: string;
}
