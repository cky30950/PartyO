/// <reference types="@cloudflare/workers-types" />

export interface FcmEnv {
  FIREBASE_PROJECT_ID: string;
  FIREBASE_DATABASE_URL?: string;
  FIREBASE_SERVICE_ACCOUNT_JSON?: string;
  ADMIN_EMAILS: string;
  PARTYO_APP_URL?: string;
  ALLOWED_ORIGIN?: string;
}

interface ServiceAccountJson {
  project_id?: string;
  client_email: string;
  private_key: string;
}

interface PushTokenEntry {
  token?: string;
  uid?: string;
  email?: string;
  name?: string;
}

const DEFAULT_DB_URL = 'https://cheungec-ea477-default-rtdb.firebaseio.com';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/firebase.messaging',
  'https://www.googleapis.com/auth/firebase.database',
  'https://www.googleapis.com/auth/userinfo.email',
].join(' ');

let cachedAccessToken: { token: string; expiresAt: number } | null = null;

function toBase64Url(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodePemKey(pem: string): ArrayBuffer {
  const cleaned = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const bin = atob(cleaned);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

function decodeEmailKey(key: string): string {
  return key.replace(/,/g, '.').trim().toLowerCase();
}

async function getGoogleAccessToken(sa: ServiceAccountJson): Promise<string> {
  if (cachedAccessToken && Date.now() < cachedAccessToken.expiresAt) {
    return cachedAccessToken.token;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const headerB64 = toBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claimB64 = toBase64Url(
    JSON.stringify({
      iss: sa.client_email,
      scope: OAUTH_SCOPES,
      aud: GOOGLE_TOKEN_URL,
      iat: nowSec,
      exp: nowSec + 3600,
    })
  );
  const signingInput = `${headerB64}.${claimB64}`;

  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    decodePemKey(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(signingInput)
  );
  const assertion = `${signingInput}.${toBase64Url(new Uint8Array(signature))}`;

  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
  });

  if (!res.ok) {
    throw new Error(`Google OAuth Token 取得失敗（HTTP ${res.status}）`);
  }

  const json = (await res.json()) as { access_token: string; expires_in?: number };
  cachedAccessToken = {
    token: json.access_token,
    expiresAt: Date.now() + Math.max(300, (json.expires_in ?? 3600) - 300) * 1000,
  };
  return json.access_token;
}

async function rtdbGet<T>(dbUrl: string, path: string, accessToken: string): Promise<T | null> {
  const res = await fetch(`${dbUrl}/${path}.json`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) return null;
  return (await res.json()) as T | null;
}

async function rtdbPut(
  dbUrl: string,
  path: string,
  accessToken: string,
  value: unknown
): Promise<void> {
  await fetch(`${dbUrl}/${path}.json`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(value),
  });
}

async function rtdbDelete(dbUrl: string, path: string, accessToken: string): Promise<void> {
  await fetch(`${dbUrl}/${path}.json`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

const STATUS_LABELS: Record<string, string> = {
  going: '出席',
  maybe: '未定',
  declined: '唔得閒',
};

export async function notifyAdminsOfRsvp(
  env: FcmEnv,
  params: {
    partyId: string;
    partyTitle: string;
    guestUid: string;
    guestName: string;
    status: string;
    identityOrIg?: string;
    note?: string;
    updatedAt?: string;
    isUpdate?: boolean;
    appOrigin?: string;
  }
): Promise<{ sent: number; skipped?: boolean }> {
  const rawSa = (env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!rawSa) {
    return { sent: 0, skipped: true };
  }

  const sa = JSON.parse(rawSa) as ServiceAccountJson;
  const projectId = sa.project_id || env.FIREBASE_PROJECT_ID || 'cheungec-ea477';
  const dbUrl = (env.FIREBASE_DATABASE_URL || DEFAULT_DB_URL).replace(/\/+$/, '');
  const rawAppUrl = (env.PARTYO_APP_URL || params.appOrigin || '').trim();
  const appUrl = rawAppUrl ? rawAppUrl.replace(/\/?$/, '/') : '';
  const accessToken = await getGoogleAccessToken(sa);

  const adminEmails = new Set(
    (env.ADMIN_EMAILS || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
  const [cloudAdmins, adminTokensMap, partyTokensMap] = await Promise.all([
    rtdbGet<Record<string, unknown>>(dbUrl, 'adminConfig/admins', accessToken),
    rtdbGet<Record<string, PushTokenEntry>>(dbUrl, 'adminPushTokens', accessToken),
    rtdbGet<Record<string, PushTokenEntry>>(
      dbUrl,
      `partyPushTokens/${encodeURIComponent(params.partyId)}`,
      accessToken
    ),
  ]);

  if (cloudAdmins && typeof cloudAdmins === 'object') {
    for (const [k, v] of Object.entries(cloudAdmins)) {
      if (v === true) adminEmails.add(decodeEmailKey(k));
    }
  }

  const tokenTargets = new Map<string, Array<{ path: string }>>();
  const addTarget = (token: string, path: string) => {
    const clean = token.trim();
    if (!clean) return;
    const list = tokenTargets.get(clean) || [];
    list.push({ path });
    tokenTargets.set(clean, list);
  };

  if (adminTokensMap && typeof adminTokensMap === 'object') {
    for (const [uid, rec] of Object.entries(adminTokensMap)) {
      if (rec?.token && uid !== params.guestUid) {
        addTarget(rec.token, `adminPushTokens/${encodeURIComponent(uid)}`);
      }
    }
  }

  if (partyTokensMap && typeof partyTokensMap === 'object') {
    for (const [uid, rec] of Object.entries(partyTokensMap)) {
      const email = (rec?.email || '').trim().toLowerCase();
      if (rec?.token && email && adminEmails.has(email) && uid !== params.guestUid) {
        addTarget(
          rec.token,
          `partyPushTokens/${encodeURIComponent(params.partyId)}/${encodeURIComponent(uid)}`
        );
      }
    }
  }

  if (tokenTargets.size === 0) {
    return { sent: 0 };
  }

  const statusLabel = STATUS_LABELS[params.status] || '報名';
  const title = params.isUpdate
    ? `🔄 報名更新：${params.partyTitle}`
    : `🎉 新參加者報名：${params.partyTitle}`;
  const detailParts = [
    `${params.guestName}（${statusLabel}）`,
    params.identityOrIg?.trim() ? `身份：${params.identityOrIg.trim()}` : '',
    params.note?.trim() ? `備註：${params.note.trim()}` : '',
  ].filter(Boolean);
  const body = detailParts.join(' · ').slice(0, 160);
  const linkUrl = appUrl
    ? `${appUrl}?p=${encodeURIComponent(params.partyId)}`
    : `/?p=${encodeURIComponent(params.partyId)}`;
  const tag = `partyo-${params.partyId}-rsvp-${params.guestUid}-${Date.now()}`;

  let sentCount = 0;
  const fcmEndpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`;

  await Promise.all(
    Array.from(tokenTargets.entries()).map(async ([token, sources]) => {
      const res = await fetch(fcmEndpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: {
            token,
            notification: { title, body },
            data: {
              partyId: params.partyId,
              title,
              body,
              url: linkUrl,
              tag,
            },
            webpush: {
              notification: {
                title,
                body,
                ...(appUrl ? { icon: `${appUrl}icon-192.png`, badge: `${appUrl}icon-192.png` } : {}),
              },
              ...(appUrl ? { fcm_options: { link: linkUrl } } : {}),
            },
          },
        }),
      });

      if (res.ok) {
        sentCount += 1;
        return;
      }

      const errText = await res.text().catch(() => '');
      if (res.status === 404 || errText.includes('UNREGISTERED')) {
        await Promise.all(sources.map((s) => rtdbDelete(dbUrl, s.path, accessToken).catch(() => {})));
      }
    })
  );

  if (sentCount > 0 && params.updatedAt) {
    await rtdbPut(
      dbUrl,
      `partyRemindersSent/${encodeURIComponent(params.partyId)}/rsvpNotified/${encodeURIComponent(params.guestUid)}`,
      accessToken,
      params.updatedAt
    ).catch(() => {});
  }

  return { sent: sentCount };
}
