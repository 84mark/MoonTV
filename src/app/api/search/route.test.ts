/** @jest-environment node */
import {
  Headers,
  Request,
  Response,
} from 'next/dist/compiled/@edge-runtime/primitives';
import { ReadableStream } from 'stream/web';

import { readSearchList, sortSearchResults } from '@/lib/search-list';
import type { SearchBatch } from '@/lib/types';

const config = {
  SourceConfig: [
    { key: 'a', name: 'A', api: 'https://a.example.com/api' },
    { key: 'b', name: 'B', api: 'https://b.example.com/api' },
    {
      key: 'off',
      name: 'Off',
      api: 'https://off.example.com/api',
      disabled: true,
    },
  ],
  SiteConfig: { DisableYellowFilter: false, SearchDownstreamMaxPage: 2 },
};
const mockConfig = jest.fn();
const mockCacheTime = jest.fn();
jest.mock('@/lib/config', () => ({
  getConfig: mockConfig,
  getCacheTime: mockCacheTime,
  API_CONFIG: { search: { headers: {} } },
  sourceCacheHeaders: () => ({ 'Cache-Control': 'public, max-age=60' }),
}));
Object.assign(global, { Headers, Request, Response, ReadableStream });
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { GET }: typeof import('./route') = require('./route');
const original = global.fetch;
const upstream = jest.fn();
const req = (stream = false, signal?: AbortSignal) =>
  new Request(
    'https://tv.example.com/api/search?q=龙猫' +
      (stream ? '&format=stream' : ''),
    { signal }
  );
const url = 'https://media.example.com/play.m3u8?token=abc';
function page(id: number, count = 1) {
  const row = {
    vod_name: '龙猫',
    vod_id: id,
    vod_pic: '',
    vod_year: '1988',
    vod_content: '<p>介绍</p>',
    vod_play_url: '正片$' + url + '#重复$' + url,
  };
  return new Response(
    JSON.stringify({
      pagecount: count,
      list: [row, { ...row, vod_id: 99, type_name: '伦理片' }],
    })
  );
}

beforeEach(() => {
  global.fetch = upstream;
  upstream.mockReset();
  mockConfig.mockReset().mockResolvedValue(config);
  mockCacheTime.mockReset().mockResolvedValue(60);
});
afterEach(() => {
  global.fetch = original;
  jest.restoreAllMocks();
});

it('keeps full metadata, source priority and page order for playback, even with a failed page', async () => {
  upstream.mockImplementation(async (address: string) => {
    const target = new URL(address);
    if (target.searchParams.get('pg') && target.hostname.startsWith('b'))
      throw Error('offline');
    return page(
      target.searchParams.has('pg')
        ? 2
        : target.hostname.startsWith('a')
        ? 1
        : 3,
      6
    );
  });
  const response = await GET(req());
  expect(mockConfig).toHaveBeenCalledTimes(1);
  expect(mockCacheTime).toHaveBeenCalledWith(config);
  expect(upstream).toHaveBeenCalledTimes(4);
  expect(response.headers.get('Cache-Control')).toContain('no-store');
  const { results } = await response.json();
  expect(results.map((item: { id: string }) => item.id)).toEqual([
    '1',
    '2',
    '3',
  ]);
  expect(results[0]).toMatchObject({ episodes: [url], desc: '介绍' });
});

it('caches complete JSON results and distinguishes a failed source from an empty match', async () => {
  upstream.mockImplementation(async () => new Response('{"list":[]}'));
  const response = await GET(req());
  expect(response.headers.get('Cache-Control')).toContain('max-age=60');
  expect(await response.json()).toEqual({ results: [] });
  const receive = jest.fn();
  expect(await readSearchList(await GET(req(true)), receive)).toBe(false);
  upstream.mockResolvedValueOnce(new Response('unavailable', { status: 503 }));
  expect(await readSearchList(await GET(req(true)), receive)).toBe(true);
  expect(receive).not.toHaveBeenCalled();
});

it('emits a compact first page before the slow source finishes, then restores configured priority', async () => {
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  upstream.mockImplementation(async (address: string) => {
    if (address.includes('a.example')) await wait;
    return page(1);
  });
  const response = await GET(req(true));
  expect(response.headers.get('Cache-Control')).toContain('no-store');
  const batches: SearchBatch[] = [];
  let first!: () => void;
  const received = new Promise<void>((resolve) => {
    first = resolve;
  });
  const reading = readSearchList(response, (batch) => {
    batches.push(batch);
    first();
  });
  await received;
  expect(batches).toHaveLength(1);
  expect(batches[0].results).toEqual([
    expect.objectContaining({ source: 'b', episodeCount: 1, title: '龙猫' }),
  ]);
  expect(JSON.stringify(batches)).not.toContain('token=');
  expect(batches[0].results[0]).not.toHaveProperty('desc');
  finish();
  expect(await reading).toBe(false);
  expect(sortSearchResults(batches, '龙猫').map((item) => item.source)).toEqual(
    ['a', 'b']
  );
});

it('prioritizes first pages, limits fan-out and cancels active and queued work on reader cancellation', async () => {
  mockConfig.mockResolvedValueOnce({
    ...config,
    SourceConfig: Array.from({ length: 60 }, (_, i) => ({
      key: String(i),
      name: 'test',
      api: 'https://s' + i + '.example.com/api',
    })),
  });
  const signals: AbortSignal[] = [];
  upstream.mockImplementation(
    (_address, { signal }) =>
      new Promise((_resolve, reject) => {
        signals.push(signal);
        signal.addEventListener('abort', () => reject(Error('aborted')));
      })
  );
  const response = await GET(req(true));
  expect(signals).toHaveLength(40);
  await response.body?.cancel();
  expect(signals.every((signal) => signal.aborted)).toBe(true);
  expect(upstream).toHaveBeenCalledTimes(40);
});

it('keeps successful results and reports a deadline before starting all queued work', async () => {
  const timers = jest.spyOn(global, 'setTimeout');
  mockConfig.mockResolvedValueOnce({
    ...config,
    SourceConfig: Array.from({ length: 60 }, (_, i) => ({
      key: String(i),
      name: 'test',
      api: 'https://s' + i + '.example.com/api',
    })),
  });
  upstream
    .mockResolvedValueOnce(page(1))
    .mockImplementation(
      (_address, { signal }) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(Error('timeout')))
        )
    );
  const response = await GET(req(true));
  const batches: SearchBatch[] = [];
  let first!: () => void;
  const received = new Promise<void>((resolve) => {
    first = resolve;
  });
  const reading = readSearchList(response, (batch) => {
    batches.push(batch);
    first();
  });
  await received;
  const deadline = timers.mock.calls.find(([, ms]) => ms === 16000);
  expect(deadline).toBeDefined();
  (deadline?.[0] as () => void)();
  expect(await reading).toBe(true);
  expect(batches).toHaveLength(1);
  expect(upstream.mock.calls.length).toBeLessThan(60);
});

it('stops queued searches when the full JSON request is aborted', async () => {
  const controller = new AbortController();
  controller.abort();
  const response = await GET(req(false, controller.signal));
  expect(await response.json()).toEqual({ results: [] });
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(upstream).not.toHaveBeenCalled();
});
