import http from 'http';
import { AddressInfo } from 'net';

import { assertKisSuccess, getKisClient } from './client';
import { placeMarketOrder } from './trading';

// DB 대신 메모리에 토큰을 저장한다 (client.ts는 token-store를 통해서만 DB에 접근).
const storedTokens = new Map<string, { accessToken: string; expiresAt: Date; }>();
jest.mock('./token-store', () => ({
  getStoredToken: async (env: string) => storedTokens.get(env) ?? null,
  saveToken: async (env: string, accessToken: string, expiresAt: Date) => {
    storedTokens.set(env, { accessToken, expiresAt });
  },
}));

// 테스트에선 요청 간격 강제를 끈다.
jest.mock('./request-queue', () => ({ scheduleKisRequest: <T>(_env: string, fn: () => Promise<T>) => fn() }));

// 가짜 KIS 서버: tokenP는 매번 새 토큰을 주고, 조회 API는 가장 최근 토큰만 유효로 본다
// (그 외 토큰엔 실제 KIS처럼 HTTP 500 + EGW00123).
let issuedCount = 0;
let currentToken = '';
const seenAuthHeaders: string[] = [];
let silentCount = 0;
let silentOrders = false;
const server = http.createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  if (req.url?.startsWith('/oauth2/tokenP')) {
    issuedCount += 1;
    currentToken = `token-${issuedCount}`;
    res.end(JSON.stringify({ access_token: currentToken, expires_in: 86400 }));
    return;
  }
  if (req.url?.startsWith('/uapi/silent') || (silentOrders && req.method === 'POST')) {
    silentCount += 1; // 연결은 받고 답을 하지 않는다
    return;
  }
  const auth = String(req.headers.authorization ?? '');
  seenAuthHeaders.push(auth);
  if (auth !== `Bearer ${currentToken}`) {
    res.statusCode = 500;
    res.end(JSON.stringify({ rt_cd: '1', msg_cd: 'EGW00123', msg1: '기간이 만료된 token 입니다.' }));
    return;
  }
  res.end(JSON.stringify({ rt_cd: '0', msg_cd: 'OK', msg1: 'ok', output: [] }));
});

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  process.env.KIS_REAL_HOST = `http://127.0.0.1:${port}`;
  process.env.KIS_REAL_APP_KEY = 'test-key';
  process.env.KIS_REAL_APP_SECRET = 'test-secret';
  process.env.KIS_REAL_CANO = '00000000';
  process.env.KIS_ENV = 'real';
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
});

describe('getKisClient', () => {
  it('rebuilds a cached client whose token has expired instead of reusing it', async () => {
    const realNow = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(realNow);

    const first = await getKisClient('real');
    expect(issuedCount).toBe(1);

    // 하루가 지나 캐시된 토큰이 만료된 상황 (2026-10-26 사고의 09:00 chk-holiday 호출)
    nowSpy.mockReturnValue(realNow + 25 * 60 * 60 * 1000);
    const second = await getKisClient('real');
    expect(second).not.toBe(first);
    expect(issuedCount).toBe(2);

    const res = await second.get('uapi/test');
    expect(res.data.rt_cd).toBe('0');
    nowSpy.mockRestore();
  });

  it('refreshes the token and retries the request once when KIS rejects it as expired', async () => {
    const client = await getKisClient('real');
    // KIS 쪽에서 토큰이 먼저 무효가 된 상황 - 서버만 새 토큰으로 바꾼다
    currentToken = 'revoked-by-server';
    const before = issuedCount;
    seenAuthHeaders.length = 0;

    const res = await client.get('uapi/test');

    expect(res.data.rt_cd).toBe('0');
    expect(issuedCount).toBe(before + 1);
    expect(seenAuthHeaders).toEqual([ expect.any(String), `Bearer token-${before + 1}` ]);
  });

  it('답이 오지 않는 조회는 시간 제한으로 끊고, 두 번까지만 다시 보낸다', async () => {
    const client = await getKisClient('real');
    expect(client.defaults.timeout).toBeGreaterThan(0); // 0이면 영원히 기다린다
    silentCount = 0;
    await expect(client.get('uapi/silent', { timeout: 50 })).rejects.toThrow('timeout');
    expect(silentCount).toBe(3);
  }, 10_000);

  it('답이 오지 않는 매수 주문은 다시 보내지 않는다', async () => {
    const client = await getKisClient('real');
    const { timeout } = client.defaults;
    client.defaults.timeout = 50;
    silentOrders = true;
    silentCount = 0;
    await expect(placeMarketOrder({ buy: true, code: '005930', qty: '1' })).rejects.toThrow('timeout');
    expect(silentCount).toBe(1);
    await expect(placeMarketOrder({ buy: false, code: '005930', qty: '1', retryUnanswered: false })).rejects.toThrow('timeout');
    expect(silentCount).toBe(2);
    // 급등주 매도(기본값)는 잔고를 다시 보고 판단하므로 다시 보낸다
    await expect(placeMarketOrder({ buy: false, code: '005930', qty: '1' })).rejects.toThrow('timeout');
    expect(silentCount).toBe(5);
    silentOrders = false;
    client.defaults.timeout = timeout;
  }, 10_000);

  it('토큰이 만료됐을 때 여러 곳에서 동시에 요청해도 한 번만 발급한다', async () => {
    const before = issuedCount;
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 50 * 60 * 60 * 1000);
    await Promise.all(Array.from({ length: 5 }, () => getKisClient('real')));
    expect(issuedCount).toBe(before + 1);
    nowSpy.mockRestore();
  });

  it('빈 응답이나 HTML은 성공으로 보지 않는다', () => {
    [ undefined, null, '', '<html></html>', {}].forEach((body) => {
      expect(() => assertKisSuccess(body as never)).toThrow('형식이 다릅니다');
    });
  });
});