// 只係一個 fetch，獨立成檔避免 RSVP 成功路徑要載入 firebase/messaging。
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

