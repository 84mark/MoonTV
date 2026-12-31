import { act, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

import { getAllPlayRecords, savePlayRecord } from '@/lib/db.client';
import { rememberEpisode } from '@/lib/episode-progress';
import { getPreparedPlayback, preparePlayback } from '@/lib/playback-preload';
import { getVideoResolutionFromM3u8 } from '@/lib/video-probe';

import PlayPage from './page';

jest.mock('@/lib/playback-preload', () => ({
  ...jest.requireActual('@/lib/playback-preload'),
  getPreparedPlayback: jest.fn(),
}));

let query = '';
const mockPlayer = jest.fn();
const mockPlayers: Array<{
  handlers: Map<string, (event?: unknown) => void>;
  switch?: string;
  currentTime?: number;
  duration?: number;
  destroy: jest.Mock;
}> = [];
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(query),
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
}));
jest.mock('artplayer', () => ({
  __esModule: true,
  default: class {
    video = document.createElement('video');
    template = { $player: document.createElement('div') };
    handlers = new Map<string, (event?: unknown) => void>();
    on = jest.fn((name: string, handler: (event?: unknown) => void) =>
      this.handlers.set(name, handler)
    );
    destroy = jest.fn();
    constructor(options: unknown) {
      mockPlayer(options);
      mockPlayers.push(this);
    }
  },
}));
jest.mock('@/components/PageLayout', () => ({
  __esModule: true,
  default: ({
    children,
    playbackHeader,
  }: {
    children: ReactNode;
    playbackHeader?: ReactNode;
  }) => (
    <div>
      {playbackHeader}
      {children}
    </div>
  ),
}));
jest.mock('@/components/DoubanComments', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/PlaybackStats', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/EpisodeSelector', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/lib/video-probe', () => ({
  ...jest.requireActual('@/lib/video-probe'),
  getVideoResolutionFromM3u8: jest.fn(),
}));
jest.mock('@/lib/utils', () => ({
  processImageUrl: (url: string) => url,
}));
jest.mock('@/lib/db.client', () => ({
  getAllPlayRecords: jest.fn(),
  savePlayRecord: jest.fn(),
  generateStorageKey: (source: string, id: string) => `${source}+${id}`,
  getSkipConfig: async () => null,
  isFavorited: async () => false,
  subscribeToDataUpdates: () => () => undefined,
}));
const a = {
  source: 'a',
  id: '1',
  title: '剧集',
  year: '2026',
  source_name: 'A',
  poster: '',
  episodes: ['a1', 'a2', 'a3', 'a4'],
};
const b = {
  ...a,
  source: 'b',
  source_name: 'B',
  episodes: ['b1', 'b2', 'b3', 'b4'],
};
beforeEach(() => {
  document.cookie = 'moontv_episodes=; Max-Age=0; Path=/';
  localStorage.clear();
  mockPlayer.mockClear();
  mockPlayers.length = 0;
  (getPreparedPlayback as jest.Mock).mockImplementation(
    jest.requireActual('@/lib/playback-preload').getPreparedPlayback
  );
  global.fetch = jest
    .fn()
    .mockResolvedValue({ ok: true, json: async () => ({ results: [a, b] }) });
  (getAllPlayRecords as jest.Mock).mockResolvedValue({
    'a+1': { index: 1, play_time: 100 },
  });
  (getVideoResolutionFromM3u8 as jest.Mock)
    .mockReset()
    .mockImplementation(async (url: string) => ({
      quality: '720p',
      loadSpeed: url.startsWith('b') ? '2 MB/s' : '100 KB/s',
      pingTime: 10,
      status: 'playable',
      latencyKind: 'response',
      message: '',
    }));
});
it('honors a clicked episode over old history and starts with the first measured current episode without waiting for the next', async () => {
  query = 'title=剧集&year=2026&source=a&id=1&prefer=true&episode=3';
  render(<PlayPage />);
  await waitFor(() =>
    expect(mockPlayer).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'a3' })
    )
  );
  expect(
    (getVideoResolutionFromM3u8 as jest.Mock).mock.calls
      .map((call) => call[0])
      .sort()
  ).toEqual(['a3', 'b3']);
  expect(screen.getByRole('heading', { name: /第 3 集/ })).toBeInTheDocument();
});
it('uses the remembered episode across source changes rather than the first source old record', async () => {
  rememberEpisode('剧集', '2026', 2);
  query = 'title=剧集&year=2026&prefer=true';
  render(<PlayPage />);
  await waitFor(() =>
    expect(mockPlayer).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'a3' })
    )
  );
});

it('reuses discovered sources for a different clicked episode without reusing old measurements or searching again', async () => {
  query = 'title=剧集&year=2026&source=a&id=1&episode=3&preload=handoff';
  (getPreparedPlayback as jest.Mock).mockReturnValue({
    snapshot: {
      sources: [a, b],
      episodeIndex: 0,
      results: new Map(),
      selected: a,
    },
  });
  render(<PlayPage />);
  await waitFor(() =>
    expect(mockPlayer).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'a3' })
    )
  );
  expect(fetch).not.toHaveBeenCalled();
  expect(getVideoResolutionFromM3u8).not.toHaveBeenCalled();
});

it('restores the latest merged episode even when the current source has no history key or episode cookie', async () => {
  query = 'title=剧集&year=2026&source=a&id=1';
  (getAllPlayRecords as jest.Mock).mockResolvedValue({
    'b+1': {
      title: '剧集',
      year: '2026',
      total_episodes: 4,
      index: 3,
      play_time: 50,
      save_time: 200,
    },
  });
  render(<PlayPage />);
  await waitFor(() =>
    expect(mockPlayer).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'a3' })
    )
  );
});

const englishKids = {
  ...a,
  title: '小猪佩奇 第一季 英语版',
  language: '英语',
  episodes: ['english1', 'english2', 'english3'],
};
const mandarinKids = {
  ...b,
  title: '小猪佩奇 第一季 国语版',
  language: '普通话',
  episodes: ['mandarin1', 'mandarin2', 'mandarin3'],
};
it('does not optimize an English children selection into a faster Mandarin version', async () => {
  query = new URLSearchParams({
    title: '小猪佩奇 第1季 英文版',
    year: '2026',
    kids_id: 'peppa',
    kids_language: 'en',
    stype: 'tv',
    prefer: 'true',
    episode: '1',
  }).toString();
  (fetch as jest.Mock).mockResolvedValue({
    ok: true,
    json: async () => ({ results: [mandarinKids, englishKids] }),
  });
  render(<PlayPage />);
  await waitFor(() =>
    expect(mockPlayer).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'english1' })
    )
  );
  expect(
    (getVideoResolutionFromM3u8 as jest.Mock).mock.calls.map((call) => call[0])
  ).toEqual(['english1']);
  expect(screen.getByLabelText('播放语言')).toHaveTextContent('英语版');
});
it('filters a prepared handoff before allowing a children source to reach the player', async () => {
  query = new URLSearchParams({
    title: '小猪佩奇 第一季 英语版',
    year: '2026',
    kids_id: 'peppa',
    kids_language: 'en',
    preload: 'handoff',
    episode: '1',
  }).toString();
  (getPreparedPlayback as jest.Mock).mockReturnValue({
    snapshot: {
      sources: [mandarinKids, englishKids],
      episodeIndex: 0,
      results: new Map(),
      selected: mandarinKids,
    },
  });
  render(<PlayPage />);
  await waitFor(() =>
    expect(mockPlayer).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'english1' })
    )
  );
  expect(mockPlayer).not.toHaveBeenCalledWith(
    expect.objectContaining({ url: 'mandarin1' })
  );
});
it('refuses a mismatched language returned by a direct source fallback', async () => {
  query = new URLSearchParams({
    title: '小猪佩奇 第一季',
    year: '2026',
    kids_id: 'peppa',
    kids_language: 'en',
    source: 'b',
    id: '1',
    episode: '1',
  }).toString();
  (fetch as jest.Mock)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ results: [] }) })
    .mockResolvedValueOnce({ ok: true, json: async () => mandarinKids });
  render(<PlayPage />);
  expect(
    await screen.findByText('所选语言或季数暂无可用片源，请返回选择其他版本。')
  ).toBeInTheDocument();
  expect(mockPlayer).not.toHaveBeenCalled();
});

it('shows the player frame immediately while discovery is still pending', async () => {
  query = 'title=剧集&year=2026';
  (fetch as jest.Mock).mockImplementation(() => new Promise(() => undefined));
  render(<PlayPage />);
  expect(screen.getByLabelText('视频播放器')).toBeInTheDocument();
  expect(screen.queryByText(/正在检测第/)).toBeNull();
});

it('takes over both pending detail requests, starts the clicked episode, then adds fallback sources', async () => {
  let finishDetail!: (value: unknown) => void;
  let finishSearch!: (value: unknown) => void;
  (fetch as jest.Mock).mockImplementation(
    (url: string) =>
      new Promise((resolve) => {
        if (url.startsWith('/api/detail?')) finishDetail = resolve;
        else finishSearch = resolve;
      })
  );
  const initial = 'title=剧集&year=2026&source=a&id=1&prefer=true';
  const session = preparePlayback(initial);
  const leaveDetail = session.subscribe(jest.fn());
  leaveDetail();
  query = `${initial}&episode=3&preload=${session.id}`;
  render(<PlayPage />);
  await act(async () => {
    finishDetail({ ok: true, json: async () => a });
  });
  await waitFor(() =>
    expect(mockPlayer).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'a3' })
    )
  );
  expect((fetch as jest.Mock).mock.calls[0][1].signal.aborted).toBe(false);
  await act(async () => {
    finishSearch({ ok: true, json: async () => ({ results: [b] }) });
  });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(
    (getVideoResolutionFromM3u8 as jest.Mock).mock.calls.map(([url]) => url)
  ).toEqual(['a3', 'b3']);
  expect(mockPlayers[0].switch).toBeUndefined();
  act(() => mockPlayers[0].handlers.get('video:error')?.(new Event('error')));
  await waitFor(() => expect(mockPlayers[0].switch).toBe('b3'));
});

it('reuses a pending title search without waiting for measurements', async () => {
  let finishSearch!: (value: unknown) => void;
  (fetch as jest.Mock).mockImplementation(
    () =>
      new Promise((resolve) => {
        finishSearch = resolve;
      })
  );
  (getVideoResolutionFromM3u8 as jest.Mock).mockImplementation(
    () => new Promise(() => undefined)
  );
  const initial = 'title=剧集&year=2026';
  const session = preparePlayback(initial);
  query = `${initial}&episode=2&preload=${session.id}`;
  render(<PlayPage />);
  await act(async () => {
    finishSearch({ ok: true, json: async () => ({ results: [a, b] }) });
  });
  await waitFor(() =>
    expect(mockPlayer).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'a2' })
    )
  );
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('can take the exact requested source from search if its detail is still waiting', async () => {
  (fetch as jest.Mock).mockImplementation((url: string) =>
    url.startsWith('/api/detail?')
      ? new Promise(() => undefined)
      : Promise.resolve({ ok: true, json: async () => ({ results: [b, a] }) })
  );
  const initial = 'title=剧集&year=2026&source=a&id=1';
  const session = preparePlayback(initial);
  query = `${initial}&episode=2&preload=${session.id}`;
  render(<PlayPage />);
  await waitFor(() =>
    expect(mockPlayer).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'a2' })
    )
  );
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('starts a supplied source before the background search and probes finish', async () => {
  query = 'title=剧集&year=2026&source=a&id=1&episode=2&prefer=true';
  (fetch as jest.Mock).mockImplementation(async (url: string) => {
    if (url.startsWith('/api/detail?'))
      return { ok: true, json: async () => a };
    return new Promise(() => undefined);
  });
  (getVideoResolutionFromM3u8 as jest.Mock).mockImplementation(
    () => new Promise(() => undefined)
  );
  render(<PlayPage />);
  await waitFor(() =>
    expect(mockPlayer).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'a2' })
    )
  );
  expect(String((fetch as jest.Mock).mock.calls[0][0])).toContain(
    '/api/detail?'
  );
});

it('does not wait for or switch to a faster background measurement', async () => {
  query = 'title=剧集&year=2026&episode=2';
  let finish!: (value: unknown) => void;
  (getVideoResolutionFromM3u8 as jest.Mock).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  render(<PlayPage />);
  await waitFor(() =>
    expect(mockPlayer).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'a2' })
    )
  );
  await act(async () => {
    finish({ quality: '1080p', loadSpeed: '20 MB/s', status: 'playable' });
  });
  expect(mockPlayer).toHaveBeenCalledTimes(1);
  expect(mockPlayers[0].switch).toBeUndefined();
});

it('falls back after an actual player error, keeping the selected episode', async () => {
  query = 'title=剧集&year=2026&episode=3';
  render(<PlayPage />);
  await waitFor(() => expect(mockPlayers).toHaveLength(1));
  act(() => mockPlayers[0].handlers.get('video:error')?.(new Event('error')));
  await waitFor(() => expect(mockPlayers[0].switch).toBe('b3'));
  act(() => mockPlayers[0].handlers.get('video:error')?.(new Event('error')));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    '当前线路暂时无法播放'
  );
  expect(mockPlayers[0].switch).toBe('b3');
});

it('does not treat a decoded video paused by autoplay policy as a failed source', async () => {
  jest.useFakeTimers();
  try {
    query = 'title=剧集&year=2026&episode=2';
    render(<PlayPage />);
    await waitFor(() => expect(mockPlayers).toHaveLength(1));
    act(() => mockPlayers[0].handlers.get('video:loadeddata')?.());
    act(() => jest.advanceTimersByTime(13000));
    expect(mockPlayers[0].switch).toBeUndefined();
    expect(screen.queryByRole('alert')).toBeNull();
  } finally {
    jest.useRealTimers();
  }
});

it('offers channel selection and saves the last position before releasing the player', async () => {
  query = 'title=剧集&year=2026&source=a&id=1&episode=3';
  const { unmount } = render(<PlayPage />);
  await waitFor(() => expect(mockPlayers).toHaveLength(1));
  expect(mockPlayer.mock.calls[0][0].settings).toContainEqual(
    expect.objectContaining({ name: 'audio-channel' })
  );
  const player = mockPlayers[0];
  player.currentTime = 42;
  player.duration = 1800;
  unmount();
  expect(savePlayRecord).toHaveBeenCalledWith(
    'a',
    '1',
    expect.objectContaining({ index: 3, play_time: 42 })
  );
  expect(player.destroy).toHaveBeenCalledTimes(1);
});
