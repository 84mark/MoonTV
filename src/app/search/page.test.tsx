import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { ReadableStream } from 'stream/web';
import { TextDecoder, TextEncoder } from 'util';

import { addSearchHistory, isFavorited, saveFavorite } from '@/lib/db.client';

import SearchPage from './page';

let params = new URLSearchParams();
const push = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => params,
}));
jest.mock('next/image', () => () => null);
jest.mock(
  '@/components/PageLayout',
  () =>
    ({ children }: { children: ReactNode }) =>
      <div>{children}</div>
);
jest.mock('@/lib/db.client', () => ({
  getSearchHistory: async () => [],
  addSearchHistory: jest.fn(),
  isFavorited: jest.fn(async () => false),
  saveFavorite: jest.fn(async () => undefined),
  generateStorageKey: (source: string, id: string) => source + '+' + id,
  subscribeToDataUpdates: () => () => undefined,
}));

Object.assign(global, { TextDecoder });
const original = global.fetch;
const request = jest.fn();
const item = {
  id: '01',
  title: '新片',
  source: 'a',
  source_name: 'A',
  type_name: '电视剧',
  year: '2025',
  poster: '',
  episodes: ['u', 'v'],
};
const response = (results = [item]) => ({
  ok: true,
  json: async () => ({ results }),
});
beforeEach(() => {
  params = new URLSearchParams();
  global.fetch = request.mockReset();
  jest.clearAllMocks();
  localStorage.clear();
});
afterEach(() => {
  global.fetch = original;
});

it('submits once, writes history once, and skips remote favorites for hidden aggregate hearts', async () => {
  request.mockResolvedValue(response());
  const view = render(<SearchPage />);
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: '  新片  ' } });
  fireEvent.submit(input.closest('form') as HTMLFormElement);
  expect(push).toHaveBeenCalledTimes(1);
  params = new URL(push.mock.calls[0][0], 'https://example.com').searchParams;
  view.rerender(<SearchPage />);
  const link = await screen.findByRole('link', { name: '查看 新片 介绍' });
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith(
    '/api/search?q=' + encodeURIComponent('新片') + '&format=stream',
    expect.objectContaining({ cache: 'no-store' })
  );
  expect(addSearchHistory).toHaveBeenCalledTimes(1);
  expect(isFavorited).not.toHaveBeenCalled();
  fireEvent.click(link);
  const detail = new URL(push.mock.calls[1][0], 'https://example.com');
  expect(detail.searchParams.get('stype')).toBe('tv');
  expect(detail.searchParams.get('source')).toBe('a');
  fireEvent.click(screen.getByRole('checkbox'));
  await waitFor(() => expect(isFavorited).toHaveBeenCalledWith('a', '01'));
  expect(screen.getByText('A · 电视剧')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '收藏' }));
  await screen.findByRole('button', { name: '取消收藏' });
  expect(saveFavorite).toHaveBeenCalledWith(
    'a',
    '01',
    expect.objectContaining({ title: '新片', source_name: 'A' })
  );
});

it('shows the first batch while waiting and keeps it when the stream is interrupted', async () => {
  params.set('q', '新片');
  let disconnect!: () => void;
  const { episodes, ...metadata } = item;
  const first = {
    sourceIndex: 0,
    page: 1,
    results: [{ ...metadata, episodeCount: episodes.length }],
  };
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(
        new TextEncoder().encode(JSON.stringify(first) + '\n')
      );
      disconnect = () => controller.close();
    },
  });
  request.mockResolvedValue({
    ok: true,
    headers: { get: () => 'application/x-ndjson' },
    body,
  });
  render(<SearchPage />);
  const link = await screen.findByRole('link', { name: '查看 新片 介绍' });
  expect(screen.getByRole('status')).toHaveTextContent('正在搜索更多片源');
  await act(async () => disconnect());
  expect(screen.getByRole('status')).toHaveTextContent('已保留收到的结果');
  expect(link).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '重新搜索' })).toBeInTheDocument();
});

it('aborts an old request, ignores delayed data and supports explicit retry of the same query', async () => {
  params.set('q', '旧片');
  let finish!: () => void;
  request
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve(response([{ ...item, title: '旧片' }]));
      })
    )
    .mockResolvedValue(response());
  const view = render(<SearchPage />);
  params = new URLSearchParams('q=新片');
  view.rerender(<SearchPage />);
  await screen.findByRole('link', { name: '查看 新片 介绍' });
  expect(request.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => {
    finish();
  });
  expect(screen.queryByRole('link', { name: '查看 旧片 介绍' })).toBeNull();
  fireEvent.submit(
    screen.getByRole('textbox').closest('form') as HTMLFormElement
  );
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  expect(addSearchHistory).toHaveBeenCalledTimes(2);
  await screen.findByRole('link', { name: '查看 新片 介绍' });
});

it('renders the first grid page only and provides a manual fallback for loading more', async () => {
  params.set('q', '新片');
  request.mockResolvedValue(
    response(
      Array.from({ length: 55 }, (_, i) => ({
        ...item,
        id: String(i),
        title: '新片' + i,
      }))
    )
  );
  render(<SearchPage />);
  const more = await screen.findByRole('button', { name: '加载更多' });
  expect(screen.getAllByRole('link', { name: /介绍/ })).toHaveLength(48);
  fireEvent.click(more);
  expect(screen.getAllByRole('link', { name: /介绍/ })).toHaveLength(55);
  expect(request).toHaveBeenCalledTimes(1);
});
