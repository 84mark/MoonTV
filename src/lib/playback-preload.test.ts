import { getPreparedPlayback, preparePlayback } from './playback-preload';
import type { SearchResult } from './types';
import type { VideoProbeResult } from './video-probe';
import { getVideoResolutionFromM3u8 } from './video-probe';

jest.mock('./video-probe', () => ({ getVideoResolutionFromM3u8: jest.fn() }));
const a: SearchResult = {
  id: '1',
  source: 'a',
  source_name: 'A',
  title: '测试影片',
  year: '2026',
  poster: '',
  episodes: ['a'],
};
const b = { ...a, source: 'b', source_name: 'B', episodes: ['b'] };
const result = (loadSpeed: string): VideoProbeResult => ({
  loadSpeed,
  quality: '720p',
  pingTime: 50,
  status: 'playable',
  latencyKind: 'response',
  message: '',
});
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const response = (results: SearchResult[]) => ({
  ok: true,
  json: async () => ({ results }),
});
const query = 'title=' + encodeURIComponent(a.title) + '&year=2026';
beforeEach(() => {
  global.fetch = jest.fn().mockResolvedValue(response([a, b]));
  (getVideoResolutionFromM3u8 as jest.Mock).mockReset();
});
it('keeps the first measured result while testing, chooses fastest after completion, and hands the snapshot to playback', async () => {
  let finishA!: (value: VideoProbeResult) => void;
  let finishB!: (value: VideoProbeResult) => void;
  (getVideoResolutionFromM3u8 as jest.Mock).mockImplementation(
    (url) =>
      new Promise((resolve) => {
        if (url === 'a') finishA = resolve;
        else finishB = resolve;
      })
  );
  const session = preparePlayback(query);
  const listener = jest.fn();
  const unsubscribe = session.subscribe(listener);
  expect(session.snapshot.status).toBe('searching');
  expect(session.snapshot.selected).toBeNull();
  await flush();
  expect(session.snapshot.status).toBe('testing');
  finishB(result('100 KB/s'));
  await flush();
  expect(session.snapshot.status).toBe('testing');
  expect(session.snapshot.selected?.source).toBe('b');
  finishA(result('2 MB/s'));
  await flush();
  expect(session.snapshot.status).toBe('complete');
  expect(session.snapshot.firstSource?.source).toBe('b');
  expect(session.snapshot.selected?.source).toBe('a');
  expect(getPreparedPlayback(session.id)?.snapshot).toBe(session.snapshot);
  expect(getVideoResolutionFromM3u8).toHaveBeenCalledTimes(2);
  unsubscribe();
  expect(listener).toHaveBeenCalled();
});
it('marks all-unmeasured results complete with no selected source and forces fresh probes on retry', async () => {
  (getVideoResolutionFromM3u8 as jest.Mock).mockResolvedValue(result('未测得'));
  const first = preparePlayback(query);
  await flush();
  expect(first.snapshot).toMatchObject({
    status: 'complete',
    selected: null,
    completed: 2,
  });
  const retry = preparePlayback(query, true);
  await flush();
  expect(retry.id).not.toBe(first.id);
  expect(getVideoResolutionFromM3u8).toHaveBeenCalledWith('a', { force: true });
});
it('aborts unclaimed search and source requests when leaving the detail page', async () => {
  (fetch as jest.Mock).mockImplementation(() => new Promise(() => undefined));
  const session = preparePlayback(query + '&source=a&id=1');
  const unsubscribe = session.subscribe(jest.fn());
  unsubscribe();
  await flush();
  expect(getPreparedPlayback(session.id)).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
  for (const [, init] of (fetch as jest.Mock).mock.calls)
    expect(init.signal.aborted).toBe(true);
});
it('does not hand an unrelated pending search to an edited playback link', async () => {
  const session = preparePlayback(query);
  const controller = new AbortController();
  const params = new URLSearchParams(query);
  params.set('year', '1998');
  expect(
    getPreparedPlayback(session.id, { params, signal: controller.signal })
  ).toBeNull();
  await flush();
});
it('keeps normal playback available on a search error and distinguishes an empty successful search', async () => {
  (fetch as jest.Mock).mockRejectedValueOnce(new Error('network'));
  const failed = preparePlayback(query);
  await flush();
  expect(failed.snapshot.status).toBe('error');
  (fetch as jest.Mock).mockResolvedValueOnce(response([]));
  const empty = preparePlayback(query);
  await flush();
  expect(empty.snapshot).toMatchObject({ status: 'complete', selected: null });
});
it('filters wrong years/titles and preserves a specifically selected source with detail fallback', async () => {
  (fetch as jest.Mock)
    .mockResolvedValueOnce(
      response([
        { ...a, year: '2025' },
        { ...b, title: '其他电影' },
      ])
    )
    .mockResolvedValueOnce({ ok: true, json: async () => a });
  (getVideoResolutionFromM3u8 as jest.Mock).mockResolvedValue(result('1 MB/s'));
  const session = preparePlayback(query + '&source=a&id=1');
  await flush();
  expect(session.snapshot.sources).toEqual([a]);
  expect(session.snapshot.selected?.source).toBe('a');
  expect(fetch).toHaveBeenLastCalledWith('/api/detail?source=a&id=1', {
    cache: 'no-store',
    signal: expect.any(AbortSignal),
  });
});

it('prepares the explicitly selected episode and its successor, reusing neither the first episode nor stale selection', async () => {
  const series = { ...a, episodes: ['first', 'second', 'third', 'fourth'] };
  (fetch as jest.Mock).mockResolvedValueOnce(response([series]));
  (getVideoResolutionFromM3u8 as jest.Mock).mockResolvedValue(result('1 MB/s'));
  const session = preparePlayback(query + '&episode=3');
  await flush();
  expect(session.snapshot.episodeIndex).toBe(2);
  expect(session.snapshot.selected).toEqual(series);
  expect(
    (getVideoResolutionFromM3u8 as jest.Mock).mock.calls.map((call) => call[0])
  ).toEqual(['third', 'fourth']);
});

it('keeps a selected children language and season even when another language is faster', async () => {
  const english = {
    ...a,
    title: '小猪佩奇 第一季 英语版',
    language: '英语',
    episodes: ['english-one', 'english-two'],
  };
  const mandarin = {
    ...b,
    title: '小猪佩奇 第一季 国语版',
    language: '普通话',
    episodes: ['mandarin-one', 'mandarin-two'],
  };
  const laterSeason = {
    ...english,
    id: '2',
    title: '小猪佩奇 第二季 英文版',
    episodes: ['english-season-two'],
  };
  (fetch as jest.Mock).mockResolvedValueOnce(
    response([mandarin, laterSeason, english])
  );
  (getVideoResolutionFromM3u8 as jest.Mock).mockImplementation(
    async (url: string) =>
      result(url.startsWith('mandarin') ? '10 MB/s' : '100 KB/s')
  );
  const session = preparePlayback(
    new URLSearchParams({
      title: '小猪佩奇 第1季 英文版',
      year: '2026',
      kids_id: 'peppa',
      kids_language: 'en',
      stype: 'tv',
    }).toString()
  );
  await flush();
  expect(session.snapshot.sources).toEqual([english]);
  expect(session.snapshot.selected).toEqual(english);
  expect(
    (getVideoResolutionFromM3u8 as jest.Mock).mock.calls.map((call) => call[0])
  ).toEqual(['english-one', 'english-two']);
});
it('does not admit a mismatched language through a selected-source detail fallback', async () => {
  (fetch as jest.Mock)
    .mockResolvedValueOnce(response([]))
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        ...a,
        title: '小猪佩奇 第一季',
        language: '普通话',
        episodes: ['mandarin'],
      }),
    });
  const session = preparePlayback(
    new URLSearchParams({
      title: '小猪佩奇 第一季',
      kids_id: 'peppa',
      kids_language: 'en',
      source: 'a',
      id: '1',
    }).toString()
  );
  await flush();
  expect(session.snapshot.sources).toEqual([]);
  expect(session.snapshot.selected).toBeNull();
  expect(getVideoResolutionFromM3u8).not.toHaveBeenCalled();
});
