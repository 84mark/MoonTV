import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import { getDoubanCategories } from '@/lib/douban.client';

import Home from './page';

jest.mock('@/lib/douban.client', () => ({ getDoubanCategories: jest.fn() }));
jest.mock('@/components/SiteProvider', () => ({
  useSite: () => ({ announcement: '' }),
}));
jest.mock('@/components/ContinueWatching', () => () => null);
jest.mock(
  '@/components/PageLayout',
  () =>
    ({ children }: { children: ReactNode }) =>
      <>{children}</>
);
jest.mock(
  '@/components/ScrollableRow',
  () =>
    ({ children }: { children: ReactNode }) =>
      <>{children}</>
);
jest.mock(
  '@/components/VideoCard',
  () =>
    ({ title, currentEpisode }: { title: string; currentEpisode?: number }) =>
      (
        <span>
          {title}
          {currentEpisode}
        </span>
      )
);

const categories = getDoubanCategories as jest.Mock;
beforeEach(() => {
  localStorage.clear();
  categories.mockReset().mockReturnValue(new Promise(() => undefined));
});

it('shows each category independently and cancels outstanding loads on unmount', async () => {
  categories
    .mockResolvedValueOnce({ code: 200, list: [{ id: '1', title: '影片 A' }] })
    .mockResolvedValueOnce({ code: 503 });
  const { unmount } = render(<Home />);
  expect(await screen.findByText('影片 A')).toBeInTheDocument();
  expect(await screen.findByText('暂无数据，请稍后再试。')).toBeInTheDocument();
  const signal = categories.mock.calls[2][1];
  unmount();
  expect(signal.aborted).toBe(true);
});

it('updates favorite progress on history events with no extra favorite reads', async () => {
  const film = {
    title: '影片',
    year: '2026',
    total_episodes: 20,
    save_time: 1,
  };
  localStorage.setItem('moontv_favorites', JSON.stringify({ 'a+1': film }));
  localStorage.setItem(
    'moontv_play_records',
    JSON.stringify({ 'b+1': { ...film, index: 3 } })
  );
  render(<Home />);
  fireEvent.click(screen.getByRole('button', { name: '收藏夹' }));
  expect(await screen.findByText('影片3')).toBeInTheDocument();
  act(() => {
    window.dispatchEvent(
      new CustomEvent('playRecordsUpdated', {
        detail: { 'c+1': { ...film, index: 8 } },
      })
    );
  });
  expect(screen.getByText('影片8')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '清空' }));
  expect(await screen.findByText('暂无收藏内容')).toBeInTheDocument();
});
