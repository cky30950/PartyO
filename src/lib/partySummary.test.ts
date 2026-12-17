import { describe, expect, it } from 'vitest';
import { buildPartySummary, normalizePartySummary } from './partySummary';
import type { Party } from '../types/party';

function makeParty(overrides: Partial<Party> = {}): Party {
  return {
    id: 'party1234',
    title: '測試派對',
    description: '備註',
    startTime: '2026-12-25T19:00',
    endTime: '2026-12-25T23:00',
    location: 'Party Room',
    address: '旺角',
    hostName: 'Yin',
    maxGuests: 20,
    theme: 'tavern',
    currency: 'HK$',
    paymeLink: 'https://example.invalid/payme',
    paymeQrImage: 'data:image/jpeg;base64,AAAA',
    fpsInfo: '12345678',
    fpsQrImage: 'data:image/jpeg;base64,BBBB',
    guests: [
      {
        id: 'host1',
        name: 'Yin（搞手）',
        isHost: true,
        status: 'going',
        approvalStatus: 'approved',
        updatedAt: '2026-12-17T00:00:00.000Z',
      },
      {
        id: 'guest1',
        name: '阿明',
        status: 'maybe',
        approvalStatus: 'approved',
        updatedAt: '2026-12-17T00:00:00.000Z',
      },
    ],
    rsvps: {
      uid1: {
        id: 'uid1',
        uid: 'uid1',
        name: '阿欣',
        status: 'going',
        approvalStatus: 'approved',
        updatedAt: '2026-12-17T01:00:00.000Z',
      },
      uid2: {
        id: 'uid2',
        uid: 'uid2',
        name: '阿強',
        status: 'going',
        approvalStatus: 'pending',
        updatedAt: '2026-12-17T02:00:00.000Z',
      },
      // 與 guests 同 id 的已批准 RSVP 應覆蓋舊記錄（不重複計數）
      guest1: {
        id: 'guest1',
        uid: 'guest1',
        name: '阿明',
        status: 'going',
        approvalStatus: 'approved',
        updatedAt: '2026-12-17T03:00:00.000Z',
      },
    },
    expenses: [
      {
        id: 'exp1',
        title: '場地',
        amount: 1000,
        paidByGuestId: 'host1',
        splitType: 'equal',
        participantIds: ['host1'],
        category: 'venue',
        createdAt: '2026-12-17T00:00:00.000Z',
      },
    ],
    settlementPayments: {},
    createdAt: '2026-12-17T00:00:00.000Z',
    updatedAt: '2026-12-17T04:00:00.000Z',
    ...overrides,
  };
}

describe('buildPartySummary', () => {
  it('keeps only list fields and counts, without QR images or expense details', () => {
    const summary = buildPartySummary(makeParty());
    expect(summary).toMatchObject({
      id: 'party1234',
      title: '測試派對',
      startTime: '2026-12-25T19:00',
      location: 'Party Room',
      hostName: 'Yin',
      maxGuests: 20,
      goingCount: 3, // host + uid1 + guest1(覆蓋 maybe 後 going)，pending 不計
      pendingCount: 1,
      expenseCount: 1,
    });
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain('base64');
    expect(serialized).not.toContain('payme');
    expect(serialized).not.toContain('fps');
    expect(summary).not.toHaveProperty('guests');
    expect(summary).not.toHaveProperty('rsvps');
    expect(summary).not.toHaveProperty('expenses');
  });

  it('omits optional fields when empty', () => {
    const summary = buildPartySummary(
      makeParty({ endTime: '', address: '', maxGuests: undefined, theme: undefined })
    );
    expect(summary).not.toHaveProperty('endTime');
    expect(summary).not.toHaveProperty('address');
    expect(summary).not.toHaveProperty('maxGuests');
    expect(summary).not.toHaveProperty('theme');
  });
});

describe('normalizePartySummary', () => {
  it('round-trips a built summary', () => {
    const summary = buildPartySummary(makeParty());
    expect(normalizePartySummary(summary, summary.id)).toEqual(summary);
  });

  it('rejects partial summaries with only counts', () => {
    expect(
      normalizePartySummary({ goingCount: 2, pendingCount: 0, expenseCount: 0 }, 'party1234')
    ).toBeNull();
    expect(normalizePartySummary(null, 'party1234')).toBeNull();
    expect(normalizePartySummary(undefined)).toBeNull();
  });

  it('sanitizes invalid counts and theme', () => {
    const summary = normalizePartySummary(
      {
        id: 'party1234',
        title: 'T',
        startTime: '2026-12-25T19:00',
        // @ts-expect-error testing runtime sanitization of cloud data
        theme: 'not-a-theme',
        goingCount: -3,
        pendingCount: 2.9,
        expenseCount: Number.NaN,
      },
      'party1234'
    );
    expect(summary).toMatchObject({ goingCount: 0, pendingCount: 2, expenseCount: 0 });
    expect(summary).not.toHaveProperty('theme');
  });
});
