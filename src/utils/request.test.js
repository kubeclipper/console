import request from './request';
import { setLocalStorageItem, getToken } from './localStorage';
import { rootStore } from 'stores';

jest.mock('stores', () => ({ rootStore: { getNewToken: jest.fn() } }));

const refreshed = {
  token: 'new',
  refreshToken: 'new-refresh',
  expires: Number.MAX_SAFE_INTEGER,
  refreshExpire: 60000,
};
const originalFetch = global.fetch;

beforeEach(() => {
  localStorage.clear();
  setLocalStorageItem('token', {
    token: 'old',
    refreshToken: 'old-refresh',
    expires: Date.now() - 1000,
  });
  global.fetch = jest.fn().mockResolvedValue({
    headers: { get: () => 'application/json' },
    status: 200,
    ok: true,
    json: async () => ({}),
  });
});

afterEach(() => {
  global.fetch = originalFetch;
});

it('refreshes once and sends the new token on every waiting request', async () => {
  rootStore.getNewToken.mockResolvedValue(refreshed);
  await Promise.all([request.get('/first'), request.get('/second')]);
  expect(rootStore.getNewToken).toHaveBeenCalledTimes(1);
  expect(
    global.fetch.mock.calls.map(([, options]) => options.headers.Authorization)
  ).toEqual(['Bearer new', 'Bearer new']);
});

it('clears the shared refresh after failure so a later request can recover', async () => {
  rootStore.getNewToken
    .mockRejectedValueOnce(new Error('network error'))
    .mockResolvedValueOnce(refreshed);
  await expect(request.get('/first')).rejects.toThrow('network error');
  expect(global.fetch).not.toHaveBeenCalled();
  await request.get('/second');
  expect(getToken()).toBe('new');
  expect(global.fetch).toHaveBeenCalledTimes(1);
});

it('does not restore a session that was cleared during refresh', async () => {
  let complete;
  rootStore.getNewToken.mockReturnValue(
    new Promise((resolve) => {
      complete = resolve;
    })
  );
  const inFlight = request.get('/first');
  localStorage.clear();
  complete(refreshed);
  await expect(inFlight).rejects.toThrow('The login session changed');
  expect(getToken()).toBe('');
  expect(global.fetch).not.toHaveBeenCalled();
});
