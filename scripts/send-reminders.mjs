import admin from 'firebase-admin';

const SERVICE_ACCOUNT_RAW = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
const DATABASE_URL =
  process.env.FIREBASE_DATABASE_URL ||
  'https://cheungec-ea477-default-rtdb.firebaseio.com';
const APP_BASE_URL = (process.env.PARTYO_APP_URL || '').trim().replace(/\/?$/, '/');
const TIMEZONE_OFFSET = process.env.PARTY_TIMEZONE_OFFSET || '+08:00';

if (!SERVICE_ACCOUNT_RAW) {
  console.error('缺少環境變數 FIREBASE_SERVICE_ACCOUNT_JSON，無法執行推送檢查。');
  process.exit(1);
}

const serviceAccount = JSON.parse(SERVICE_ACCOUNT_RAW);

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
  databaseURL: DATABASE_URL,
});

const db = admin.database();
const messaging = admin.messaging();

/**
 * 解析派對本地時間字串（例如 "2026-12-25T19:00"），在 UTC 環境下補上香港時區 +08:00
 */
function parsePartyStartTime(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const hasExplicitTz = /([zZ]|[+-]\d{2}:\d{2})$/.test(trimmed);
  const isoCandidate = hasExplicitTz ? trimmed : `${trimmed}${TIMEZONE_OFFSET}`;
  const d = new Date(isoCandidate);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatLocalTime(date) {
  return new Intl.DateTimeFormat('zh-HK', {
    timeZone: 'Asia/Hong_Kong',
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

function truncateText(text, maxLen = 140) {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= maxLen) return singleLine;
  return `${singleLine.slice(0, maxLen - 1)}…`;
}

const REMINDER_WINDOWS = [
  {
    key: 'h24',
    label: '明日開局提醒',
    minHoursBefore: 2.5,
    maxHoursBefore: 24.5,
    buildTitle: (party) => `⏰ 明天開局：${party.title}`,
    buildBody: (party, startDate) => {
      const timeText = formatLocalTime(startDate);
      const loc = party.location ? ` · ${party.location}` : '';
      return `距離活動開始不到 24 小時（${timeText}${loc}），記得準時出席！`;
    },
  },
  {
    key: 'h2',
    label: '即將開局提醒',
    minHoursBefore: -0.1,
    maxHoursBefore: 2.5,
    buildTitle: (party) => `🎉 2 小時內開局：${party.title}`,
    buildBody: (party, startDate) => {
      const timeText = formatLocalTime(startDate);
      const loc = party.location ? `地點：${party.location}` : '點擊查看活動詳情與地圖';
      return `${timeText} 開始，${loc}`;
    },
  },
];

async function sendMulticastAndCleanup({
  partyId,
  partyTitle,
  tokenEntries,
  title,
  body,
  tag,
  label,
}) {
  const linkUrl = APP_BASE_URL
    ? `${APP_BASE_URL}?p=${encodeURIComponent(partyId)}`
    : `./?p=${encodeURIComponent(partyId)}`;
  const tokens = tokenEntries.map(([, rec]) => rec.token);

  const response = await messaging.sendEachForMulticast({
    tokens,
    notification: { title, body },
    data: {
      partyId,
      title,
      body,
      url: linkUrl,
      tag,
    },
    webpush: {
      notification: {
        title,
        body,
        icon: APP_BASE_URL ? `${APP_BASE_URL}icon-192.png` : './icon-192.png',
        badge: APP_BASE_URL ? `${APP_BASE_URL}icon-192.png` : './icon-192.png',
      },
      ...(APP_BASE_URL ? { fcmOptions: { link: linkUrl } } : {}),
    },
  });

  console.log(
    `[${label}] ${partyTitle} (${partyId}): 成功 ${response.successCount} / 失敗 ${response.failureCount}`
  );

  // 自動清理失效的裝置 Token
  const cleanupTasks = [];
  const validEntries = [];
  response.responses.forEach((res, idx) => {
    if (!res.success) {
      const code = res.error?.code || '';
      if (
        code === 'messaging/registration-token-not-registered' ||
        code === 'messaging/invalid-registration-token'
      ) {
        const [uid] = tokenEntries[idx];
        cleanupTasks.push(db.ref(`partyPushTokens/${partyId}/${uid}`).remove());
        return;
      }
    }
    validEntries.push(tokenEntries[idx]);
  });

  if (cleanupTasks.length > 0) {
    await Promise.all(cleanupTasks);
    console.log(`已清理 ${cleanupTasks.length} 個失效的推送 Token`);
  }

  return {
    successCount: response.successCount,
    remainingEntries: validEntries,
  };
}

async function run() {
  const now = new Date();
  const [partiesSnap, tokensSnap, adminTokensSnap, adminsSnap, sentSnap] = await Promise.all([
    db.ref('parties').once('value'),
    db.ref('partyPushTokens').once('value'),
    db.ref('adminPushTokens').once('value'),
    db.ref('adminConfig/admins').once('value'),
    db.ref('partyRemindersSent').once('value'),
  ]);

  const parties = partiesSnap.val() || {};
  const allTokens = tokensSnap.val() || {};
  const globalAdminTokens = adminTokensSnap.val() || {};
  const cloudAdmins = adminsSnap.val() || {};
  const allSent = sentSnap.val() || {};

  const adminEmails = new Set(['cky30950@gmail.com']);
  for (const [k, v] of Object.entries(cloudAdmins)) {
    if (v === true) adminEmails.add(k.replace(/,/g, '.').trim().toLowerCase());
  }

  const STATUS_LABELS = { going: '出席', maybe: '未定', declined: '唔得閒' };
  let totalSentCount = 0;

  for (const [partyId, party] of Object.entries(parties)) {
    if (!party || party.manuallyEnded) continue;

    const sentForParty = allSent[partyId] || {};
    const partyTokensMap = allTokens[partyId] || {};

    // 0. 補漏推播：48 小時內有新參加者報名／更新且尚未通知管理員時，補發推播給所有管理員
    const rsvpsMap = party.rsvps || {};
    const notifiedRsvps = sentForParty.rsvpNotified || {};
    const adminTokenMap = new Map();
    for (const [uid, rec] of Object.entries(globalAdminTokens)) {
      if (rec && typeof rec.token === 'string' && rec.token.trim()) {
        adminTokenMap.set(rec.token.trim(), [uid, rec]);
      }
    }
    for (const [uid, rec] of Object.entries(partyTokensMap)) {
      const email = (rec?.email || '').trim().toLowerCase();
      if (rec && typeof rec.token === 'string' && rec.token.trim() && adminEmails.has(email)) {
        adminTokenMap.set(rec.token.trim(), [uid, rec]);
      }
    }
    const adminTokenEntries = Array.from(adminTokenMap.values());

    if (adminTokenEntries.length > 0) {
      for (const [guestUid, rsvp] of Object.entries(rsvpsMap)) {
        if (!rsvp || !rsvp.updatedAt || notifiedRsvps[guestUid] === rsvp.updatedAt) continue;
        const rsvpDate = new Date(rsvp.updatedAt);
        const hoursAgo = Number.isNaN(rsvpDate.getTime())
          ? Infinity
          : (now.getTime() - rsvpDate.getTime()) / (1000 * 60 * 60);
        if (hoursAgo < -0.1 || hoursAgo > 48) continue;

        const targetAdmins = adminTokenEntries.filter(([uid]) => uid !== guestUid);
        if (targetAdmins.length === 0) continue;

        const statusLabel = STATUS_LABELS[rsvp.status] || '報名';
        const parts = [
          `${rsvp.name || '參加者'}（${statusLabel}）`,
          rsvp.identityOrIg ? `身份：${rsvp.identityOrIg}` : '',
          rsvp.note ? `備註：${rsvp.note}` : '',
        ].filter(Boolean);

        const result = await sendMulticastAndCleanup({
          partyId,
          partyTitle: party.title,
          tokenEntries: targetAdmins,
          title: `🎉 參加者報名：${party.title}`,
          body: truncateText(parts.join(' · '), 160),
          tag: `partyo-${partyId}-rsvp-${guestUid}-${rsvp.updatedAt}`,
          label: '新報名通知管理員',
        });
        if (result.successCount > 0) {
          totalSentCount += result.successCount;
          await db
            .ref(`partyRemindersSent/${partyId}/rsvpNotified/${guestUid}`)
            .set(rsvp.updatedAt);
        }
      }
    }

    let tokenEntries = Object.entries(partyTokensMap).filter(
      ([, rec]) => rec && typeof rec.token === 'string' && rec.token.trim().length > 0
    );
    if (tokenEntries.length === 0) continue;

    // 1. 主辦人置頂公告更新推播（只要 48 小時內有新公告且未曾推播過該版本）
    const announcementText = typeof party.announcement === 'string' ? party.announcement.trim() : '';
    const announcementUpdatedAt =
      typeof party.announcementUpdatedAt === 'string' ? party.announcementUpdatedAt.trim() : '';

    if (
      announcementText &&
      announcementUpdatedAt &&
      sentForParty.lastAnnouncementSentAt !== announcementUpdatedAt
    ) {
      const annDate = new Date(announcementUpdatedAt);
      const hoursSinceUpdate = Number.isNaN(annDate.getTime())
        ? Infinity
        : (now.getTime() - annDate.getTime()) / (1000 * 60 * 60);

      if (hoursSinceUpdate >= -0.1 && hoursSinceUpdate <= 48) {
        const result = await sendMulticastAndCleanup({
          partyId,
          partyTitle: party.title,
          tokenEntries,
          title: `📢 ${party.title}：主辦人最新公告`,
          body: truncateText(announcementText, 140),
          tag: `partyo-${partyId}-ann-${announcementUpdatedAt}`,
          label: '置頂公告更新',
        });
        tokenEntries = result.remainingEntries;
        if (result.successCount > 0) {
          totalSentCount += result.successCount;
          await db
            .ref(`partyRemindersSent/${partyId}/lastAnnouncementSentAt`)
            .set(announcementUpdatedAt);
        }
      }
    }

    if (tokenEntries.length === 0) continue;

    // 2. 活動開局前定時提醒（前 24 小時與前 2 小時）
    const startDate = parsePartyStartTime(party.startTime);
    if (!startDate) continue;

    const hoursUntilStart = (startDate.getTime() - now.getTime()) / (1000 * 60 * 60);
    if (hoursUntilStart < -0.5 || hoursUntilStart > 25) continue;

    for (const win of REMINDER_WINDOWS) {
      if (sentForParty[win.key]) continue;
      if (hoursUntilStart > win.maxHoursBefore || hoursUntilStart <= win.minHoursBefore) {
        continue;
      }

      const result = await sendMulticastAndCleanup({
        partyId,
        partyTitle: party.title,
        tokenEntries,
        title: win.buildTitle(party),
        body: win.buildBody(party, startDate),
        tag: `partyo-${partyId}-${win.key}`,
        label: win.label,
      });
      tokenEntries = result.remainingEntries;

      if (result.successCount > 0) {
        totalSentCount += result.successCount;
        await db.ref(`partyRemindersSent/${partyId}/${win.key}`).set(now.toISOString());
      }
    }
  }

  console.log(`推送檢查完成，共發送 ${totalSentCount} 則手機提醒。`);
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('執行推送提醒腳本失敗：', err);
    process.exit(1);
  });
