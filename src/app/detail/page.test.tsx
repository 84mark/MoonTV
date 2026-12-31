import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactNode } from 'react';

import { preparePlayback } from '@/lib/playback-preload';

import DetailPage from './page';

let query = '';
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(query),
}));
jest.mock('@/lib/playback-preload', () => ({
  preparePlayback: jest.fn((query: string) => ({
    id: 'fixture',
    query,
    detail: jest
      .requireActual('@/lib/playback-preload')
      .loadPlaybackDetail(
        new URLSearchParams(query),
        new AbortController().signal
      ),
    snapshot: {
      status: 'searching',
      sources: [],
      results: new Map(),
      selected: null,
      firstSource: null,
      completed: 0,
    },
    subscribe: () => () => undefined,
  })),
}));
jest.mock('@/components/PageLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
jest.mock('@/components/DoubanComments', () => ({
  __esModule: true,
  default: () => <div>短评组件</div>,
}));
const subject = {
  id: '1292052',
  title: '肖申克的救赎',
  year: '1994',
  intro: '剧情简介内容',
  poster:
    'https://img3.doubanio.com/view/photo/s_ratio_poster/public/p480747492.jpg',
  rating: 9.7,
  ratingCount: 1000,
  genres: ['剧情'],
  directors: ['导演'],
  actors: ['演员'],
  photos: [
    {
      id: '123456',
      url: 'https://img3.doubanio.com/view/photo/l/public/p123456.jpg',
    },
  ],
};
const response = (data: unknown, ok = true) => ({
  ok,
  status: ok ? 200 : 502,
  json: async () => data,
});
beforeEach(() => {
  global.fetch = jest.fn();
});
it('shows synopsis, photos, ratings and reviews before an explicit play action, preserving source selection parameters', async () => {
  query =
    'title=测试&source=fixture&id=101&prefer=true&stitle=原搜索&stype=movie&year=1994&douban_id=1292052';
  (fetch as jest.Mock)
    .mockResolvedValueOnce(
      response({ title: '测试', year: '1994', desc: '源简介' })
    )
    .mockResolvedValueOnce(response({ subject, candidates: [] }));
  const { container } = render(<DetailPage />);
  expect(await screen.findByText('剧情简介内容')).toBeInTheDocument();
  expect(screen.getByText('9.7')).toBeInTheDocument();
  expect(screen.getByAltText('肖申克的救赎剧照 1')).toHaveAttribute(
    'src',
    expect.stringContaining('/api/image?')
  );
  expect(screen.getByText('短评组件')).toBeInTheDocument();
  expect(container.querySelector('video')).toBeNull();
  const link = new URL(
    screen.getByRole('link', { name: /立即播放/ }).getAttribute('href') || '',
    'https://example.test'
  );
  expect(link.pathname).toBe('/play');
  new URLSearchParams(query).forEach((value, key) => {
    expect(link.searchParams.get(key)).toBe(value);
  });
});
it('allows immediate playback and retains source synopsis if Douban fails', async () => {
  query = 'title=测试&source=fixture&id=101';
  (fetch as jest.Mock)
    .mockResolvedValueOnce(response({ title: '测试', desc: '源简介' }))
    .mockResolvedValueOnce(response({}, false));
  render(<DetailPage />);
  expect(screen.getByRole('link', { name: /立即播放/ })).toHaveAttribute(
    'href',
    expect.stringContaining('source=fixture')
  );
  expect(await screen.findByText('源简介')).toBeInTheDocument();
  expect(await screen.findByText(/豆瓣资料暂时无法获取/)).toBeInTheDocument();
});
it('renders the introduction before loading optional photos and shares cancellation', async () => {
  query = 'title=肖申克的救赎&douban_id=1292052';
  let finish!: (value: unknown) => void;
  (fetch as jest.Mock)
    .mockResolvedValueOnce(
      response({
        subject: { ...subject, photos: [], kind: 'movie' },
        candidates: [],
      })
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
  const { unmount } = render(<DetailPage />);
  expect(await screen.findByText('剧情简介内容')).toBeInTheDocument();
  expect(screen.getByText('正在加载剧照…')).toBeInTheDocument();
  const [metadata, gallery] = (fetch as jest.Mock).mock.calls;
  expect(metadata[0]).toContain('photos=defer');
  expect(gallery[0]).toBe(
    '/api/douban/subject?id=1292052&kind=movie&photos=only'
  );
  expect(gallery[1].signal).toBe(metadata[1].signal);
  await act(async () => finish(response({ photos: subject.photos })));
  expect(await screen.findByAltText('肖申克的救赎剧照 1')).toBeInTheDocument();
  unmount();
  expect(gallery[1].signal.aborted).toBe(true);
});

it('keeps the summary and reviews available if the separate gallery fails', async () => {
  query = 'title=肖申克的救赎';
  (fetch as jest.Mock)
    .mockResolvedValueOnce(
      response({
        subject: { ...subject, photos: [], kind: 'movie' },
        candidates: [],
      })
    )
    .mockRejectedValueOnce(new Error('network'));
  render(<DetailPage />);
  expect(await screen.findByText(/暂未获取到剧照/)).toBeInTheDocument();
  expect(screen.getByText('剧情简介内容')).toBeInTheDocument();
  expect(screen.getByText('短评组件')).toBeInTheDocument();
  expect(screen.queryByText(/豆瓣资料暂时无法获取/)).toBeNull();
});
it('requires choosing an ambiguous film and carries the chosen Douban ID to playback', async () => {
  query = 'title=同名影片';
  (fetch as jest.Mock)
    .mockResolvedValueOnce(
      response({
        subject: null,
        candidates: [{ id: '1292052', title: '同名影片', year: '1994' }],
      })
    )
    .mockResolvedValueOnce(response({ subject, candidates: [] }));
  render(<DetailPage />);
  fireEvent.click(await screen.findByRole('button', { name: /同名影片/ }));
  await waitFor(() =>
    expect(screen.getByRole('link', { name: /立即播放/ })).toHaveAttribute(
      'href',
      expect.stringContaining('douban_id=1292052')
    )
  );
});

it('keeps fallback Douban posters on the built-in image proxy when metadata fails', async () => {
  const poster =
    'https://img3.doubanio.com/view/photo/s_ratio_poster/public/p480747492.jpg';
  query = `title=测试&poster=${encodeURIComponent(poster)}`;
  localStorage.setItem('imageProxyUrl', 'https://broken.example/?url=');
  (fetch as jest.Mock).mockResolvedValueOnce(response({}, false));
  render(<DetailPage />);
  expect(screen.getByAltText('测试海报')).toHaveAttribute(
    'src',
    expect.stringContaining('/api/image?')
  );
  await screen.findByText(/豆瓣资料暂时无法获取/);
  localStorage.clear();
});

it('puts playable episode links beside the poster and retains the original category return target', async () => {
  query = 'title=剧集&source=fixture&id=101&returnTo=%2Fdouban%3Ftype%3Dtv';
  (fetch as jest.Mock)
    .mockResolvedValueOnce(
      response({ title: '剧集', episodes: ['one', 'two', 'three'] })
    )
    .mockResolvedValueOnce(response({ subject: null, candidates: [] }));
  render(<DetailPage />);
  const episode = await screen.findByRole('link', { name: '播放第 3 集' });
  const url = new URL(
    episode.getAttribute('href') || '',
    'https://example.test'
  );
  expect(url.searchParams.get('episode')).toBe('3');
  expect(url.searchParams.get('prefer')).toBe('true');
  expect(url.searchParams.get('preload')).toBe('fixture');
  expect(episode).toHaveTextContent(/^3$/);
  expect(screen.queryByRole('link', { name: /立即播放/ })).toBeNull();
  expect(screen.getByRole('link', { name: /返回浏览/ })).toHaveAttribute(
    'href',
    '/douban?type=tv'
  );
});

it('loads introduction and starts source detection without waiting for source details', async () => {
  query = 'title=肖申克的救赎&source=slow&id=101&year=1994';
  (fetch as jest.Mock).mockImplementation((url: string) =>
    url.startsWith('/api/detail?')
      ? new Promise(() => undefined)
      : Promise.resolve(response({ subject, candidates: [] }))
  );
  render(<DetailPage />);
  expect(preparePlayback).toHaveBeenCalledWith(
    new URLSearchParams(query).toString(),
    false
  );
  expect(await screen.findByText('剧情简介内容')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /立即播放/ })).toHaveAttribute(
    'href',
    expect.stringContaining('/play?')
  );
  expect(fetch).toHaveBeenCalledWith(
    expect.stringContaining('/api/douban/subject?'),
    expect.objectContaining({ signal: expect.any(AbortSignal) })
  );
});
it('uses the shared detail for legacy source-only links', async () => {
  query = 'source=fixture&id=101';
  (fetch as jest.Mock)
    .mockResolvedValueOnce(
      response({ title: subject.title, year: subject.year })
    )
    .mockResolvedValueOnce(response({ subject, candidates: [] }));
  render(<DetailPage />);
  expect(await screen.findByText('剧情简介内容')).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(2);
  const url = new URL(
    (fetch as jest.Mock).mock.calls[1][0],
    'https://example.test'
  );
  expect(url.searchParams.get('title')).toBe(subject.title);
  expect(url.searchParams.get('year')).toBe(subject.year);
});

it('does not block playback when background probes cannot confirm a source', async () => {
  query = 'title=测试';
  (preparePlayback as jest.Mock).mockReturnValueOnce({
    id: 'unconfirmed',
    query: new URLSearchParams(query).toString(),
    detail: Promise.resolve(null),
    snapshot: {
      status: 'complete',
      sources: [],
      results: new Map(),
      selected: null,
      firstSource: null,
      completed: 0,
    },
    subscribe: () => () => undefined,
  });
  (fetch as jest.Mock).mockResolvedValue(
    response({ subject: null, candidates: [] })
  );
  render(<DetailPage />);
  await screen.findByText('暂未检测到可用片源，仍可尝试播放');
  expect(screen.getByRole('link', { name: /立即播放/ })).toHaveAttribute(
    'href',
    expect.stringContaining('/play?')
  );
});
