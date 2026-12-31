import type { Favorite } from './db.client';

const favorite: Favorite = {
  title: '山海',
  year: '2025',
  source_name: 'Demo',
  total_episodes: 5,
  cover: '',
  save_time: 100,
};
const data = { 'demo+1': favorite };
const response = (value: unknown) => ({ ok: true, json: async () => value });
const originalFetch = global.fetch;
const api = jest.fn();
let db: typeof import('./db.client');
function login(username: string) {
  document.cookie = `auth=${encodeURIComponent(
    JSON.stringify({ username })
  )}; path=/`;
}
function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { resolve, promise };
}
beforeEach(() => {
  jest.resetModules();
  global.fetch = api.mockReset();
  localStorage.clear();
  login('alice');
  Object.assign(window, { RUNTIME_CONFIG: { STORAGE_TYPE: 'upstash' } });
  db = jest.requireActual<typeof import('./db.client')>('./db.client');
});
afterEach(() => {
  jest.restoreAllMocks();
  global.fetch = originalFetch;
  document.cookie = 'auth=; path=/; max-age=0';
  Reflect.deleteProperty(window, 'RUNTIME_CONFIG');
});

it('shares one refresh across cards, list readers and subsequent renders', async () => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(10000);
  api.mockResolvedValueOnce(response(data));
  const cards = Array.from({ length: 20 }, (_, i) =>
    db.isFavorited('demo', String(i))
  );
  const [list, checked] = await Promise.all([
    db.getAllFavorites(),
    Promise.all(cards),
  ]);
  expect(checked.filter(Boolean)).toHaveLength(1);
  expect(list).toEqual(data);
  expect(await db.isFavorited('demo', '1')).toBe(true);
  expect(api).toHaveBeenCalledTimes(1);

  const next = deferred();
  api.mockReturnValueOnce(next.promise);
  now.mockReturnValue(13000);
  const update = new Promise((resolve) => {
    const unsubscribe = db.subscribeToDataUpdates(
      'favoritesUpdated',
      (items) => {
        unsubscribe();
        resolve(items);
      }
    );
  });
  expect(await db.getAllFavorites()).toEqual(data);
  expect(await db.isFavorited('demo', '1')).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
  next.resolve(response({}));
  expect(await update).toEqual({});
  expect(await db.isFavorited('demo', '1')).toBe(false);
  expect(api).toHaveBeenCalledTimes(2);
});

it('coalesces play history separately from favorites and invalidates on logout', async () => {
  api.mockResolvedValue(response({}));
  await Promise.all([
    db.getAllPlayRecords(),
    db.getAllPlayRecords(),
    db.getAllFavorites(),
  ]);
  expect(api.mock.calls.map(([url]) => url)).toEqual([
    '/api/playrecords',
    '/api/favorites',
  ]);
  db.clearUserCache();
  await db.getAllPlayRecords();
  expect(api).toHaveBeenCalledTimes(3);
});

it('does not store or return data from another account after switching users', async () => {
  const first = deferred();
  api.mockReturnValueOnce(first.promise).mockResolvedValueOnce(response({}));
  const old = db.getAllFavorites();
  login('bob');
  expect(await db.getAllFavorites()).toEqual({});
  first.resolve(response(data));
  expect(await old).toEqual({});
  expect(await db.getAllFavorites()).toEqual({});
  expect(
    JSON.parse(localStorage.getItem('moontv_cache_bob') || '{}').favorites.data
  ).toEqual({});
  expect(api).toHaveBeenCalledTimes(2);
});

it('rejects stale reads and keeps optimistic writes in server order', async () => {
  const read = deferred();
  const save = deferred();
  const other = { 'demo+2': favorite };
  api
    .mockReturnValueOnce(read.promise)
    .mockReturnValueOnce(save.promise)
    .mockResolvedValueOnce(response({}))
    .mockResolvedValueOnce(response(other));
  const first = db.getAllFavorites();
  const adding = db.saveFavorite('demo', '1', favorite);
  expect(await db.isFavorited('demo', '1')).toBe(true);
  const deleting = db.deleteFavorite('demo', '1');
  expect(await db.isFavorited('demo', '1')).toBe(false);
  expect(api).toHaveBeenCalledTimes(2);
  save.resolve(response({}));
  await Promise.all([adding, deleting]);
  read.resolve(response({ ...data, ...other }));
  expect(await first).toEqual(other);
  expect(await db.getAllFavorites()).toEqual(other);
  expect(api).toHaveBeenCalledTimes(4);
  expect(JSON.parse(api.mock.calls[1][1].body)).toEqual({
    key: 'demo+1',
    favorite,
  });
  expect(api.mock.calls[2][0]).toBe('/api/favorites?key=demo%2B1');
});

it('reconciles a failed clear against the server', async () => {
  api
    .mockResolvedValueOnce(response(data))
    .mockResolvedValueOnce({ ok: false, status: 500 })
    .mockResolvedValueOnce(response(data));
  await db.getAllFavorites();
  await expect(db.clearAllFavorites()).rejects.toThrow('500');
  expect(await db.getAllFavorites()).toEqual(data);
  expect(api).toHaveBeenCalledTimes(3);
});
