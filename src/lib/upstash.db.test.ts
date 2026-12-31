import { UpstashRedisStorage } from './upstash.db';

jest.mock('@upstash/redis', () => ({ Redis: jest.fn() }));

const key = Symbol.for('__MOONTV_UPSTASH_REDIS_CLIENT__');
const client = { keys: jest.fn(), mget: jest.fn() };

beforeEach(() => {
  client.keys.mockReset();
  client.mget.mockReset();
  Reflect.set(global, key, client);
});
afterEach(() => {
  Reflect.deleteProperty(global, key);
});

it('reads one batch of favorites, retaining positions across deleted keys', async () => {
  const keys = ['u:alice:fav:a+1', 'u:alice:fav:a+2', 'u:alice:fav:b+3'];
  client.keys.mockResolvedValue(keys);
  client.mget.mockResolvedValue([{ title: 'A' }, null, { title: 'B' }]);
  expect(await new UpstashRedisStorage().getAllFavorites('alice')).toEqual({
    'a+1': { title: 'A' },
    'b+3': { title: 'B' },
  });
  expect(client.keys).toHaveBeenCalledWith('u:alice:fav:*');
  expect(client.mget).toHaveBeenCalledTimes(1);
  expect(client.mget).toHaveBeenCalledWith(keys);
});

it('bounds history batch sizes and skips empty collections', async () => {
  const store = new UpstashRedisStorage();
  client.keys
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(
      Array.from({ length: 300 }, (_, i) => `u:alice:pr:a+${i}`)
    );
  client.mget.mockImplementation((keys: string[]) =>
    keys.map((title) => ({ title }))
  );
  expect(await store.getAllSkipConfigs('alice')).toEqual({});
  expect(client.mget).not.toHaveBeenCalled();
  const records = await store.getAllPlayRecords('alice');
  expect(Object.keys(records)).toHaveLength(300);
  expect(records['a+299'].title).toBe('u:alice:pr:a+299');
  expect(client.mget.mock.calls.map(([keys]) => keys.length)).toEqual([
    256, 44,
  ]);
});
