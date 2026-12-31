/* eslint-disable no-console */

'use client';

import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { Suspense, useEffect, useMemo, useState } from 'react';

// 客户端收藏 API
import {
  clearAllFavorites,
  Favorite,
  getAllFavorites,
  getAllPlayRecords,
  PlayRecord,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import { getDoubanCategories } from '@/lib/douban.client';
import { indexPlayRecords, playRecordIdentity } from '@/lib/play-records';
import { DoubanItem } from '@/lib/types';

import CapsuleSwitch from '@/components/CapsuleSwitch';
import ContinueWatching from '@/components/ContinueWatching';
import PageLayout from '@/components/PageLayout';
import ScrollableRow from '@/components/ScrollableRow';
import { useSite } from '@/components/SiteProvider';
import VideoCard from '@/components/VideoCard';

function PopularSection({
  title,
  type,
  items,
}: {
  title: string;
  type: 'movie' | 'tv' | 'show';
  items: DoubanItem[] | null;
}) {
  return (
    <section className='mb-8'>
      <div className='mb-4 flex items-center justify-between'>
        <h2 className='text-xl font-bold text-gray-800 dark:text-gray-200'>
          {title}
        </h2>
        <Link
          href={`/douban?type=${type}`}
          className='flex items-center text-sm text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'
        >
          查看更多
          <ChevronRight className='w-4 h-4 ml-1' />
        </Link>
      </div>
      <ScrollableRow>
        {items === null ? (
          Array.from({ length: 8 }, (_, index) => (
            <div
              key={index}
              className='min-w-[128px] w-32 sm:min-w-[180px] sm:w-44'
            >
              <div className='relative aspect-[2/3] w-full overflow-hidden rounded-lg bg-gray-200 animate-pulse dark:bg-gray-800'>
                <div className='absolute inset-0 bg-gray-300 dark:bg-gray-700'></div>
              </div>
              <div className='mt-2 h-4 bg-gray-200 rounded animate-pulse dark:bg-gray-800'></div>
            </div>
          ))
        ) : items.length === 0 ? (
          <p className='py-4 text-sm text-gray-500'>暂无数据，请稍后再试。</p>
        ) : (
          items.map((item) => (
            <div
              key={item.id}
              className='min-w-[128px] w-32 sm:min-w-[180px] sm:w-44'
            >
              <VideoCard
                from='douban'
                doubanType={type === 'movie' ? undefined : 'tv'}
                type={type === 'movie' ? 'movie' : undefined}
                title={item.title}
                poster={item.poster}
                douban_id={item.id}
                rate={item.rate}
                year={item.year}
              />
            </div>
          ))
        )}
      </ScrollableRow>
    </section>
  );
}

function HomeClient() {
  const [activeTab, setActiveTab] = useState<'home' | 'favorites'>('home');
  const [hotMovies, setHotMovies] = useState<DoubanItem[] | null>(null);
  const [hotTvShows, setHotTvShows] = useState<DoubanItem[] | null>(null);
  const [hotVarietyShows, setHotVarietyShows] = useState<DoubanItem[] | null>(
    null
  );
  const { announcement } = useSite();

  const [showAnnouncement, setShowAnnouncement] = useState(false);

  // 检查公告弹窗状态
  useEffect(() => {
    if (typeof window !== 'undefined' && announcement) {
      const hasSeenAnnouncement = localStorage.getItem('hasSeenAnnouncement');
      if (hasSeenAnnouncement !== announcement) {
        setShowAnnouncement(true);
      } else {
        setShowAnnouncement(Boolean(!hasSeenAnnouncement && announcement));
      }
    }
  }, [announcement]);

  const [favorites, setFavorites] = useState<Record<string, Favorite>>({});
  const [history, setHistory] = useState<Record<string, PlayRecord>>({});
  const historyIndex = useMemo(() => indexPlayRecords(history), [history]);
  const favoriteItems = useMemo(
    () =>
      Object.entries(favorites)
        .sort(([, a], [, b]) => b.save_time - a.save_time)
        .map(([key, fav]) => {
          const plus = key.indexOf('+');
          return {
            source: key.slice(0, plus),
            id: key.slice(plus + 1),
            title: fav.title,
            year: fav.year,
            poster: fav.cover,
            episodes: fav.total_episodes,
            source_name: fav.source_name,
            currentEpisode: historyIndex.get(playRecordIdentity(fav))?.index,
            search_title: fav.search_title,
          };
        }),
    [favorites, historyIndex]
  );

  useEffect(() => {
    const controller = new AbortController();
    const sections = [
      {
        params: { kind: 'movie', category: '热门', type: '全部' },
        update: setHotMovies,
      },
      {
        params: { kind: 'tv', category: 'tv', type: 'tv' },
        update: setHotTvShows,
      },
      {
        params: { kind: 'tv', category: 'show', type: 'show' },
        update: setHotVarietyShows,
      },
    ] as const;
    // The client queues categories for rate limiting. Reveal each row as it settles.
    sections.forEach(({ params, update }) => {
      void getDoubanCategories(params, controller.signal)
        .then((data) => {
          if (!controller.signal.aborted)
            update(data.code === 200 ? data.list : []);
        })
        .catch((error) => {
          if (controller.signal.aborted) return;
          console.error('获取豆瓣数据失败:', error);
          update([]);
        });
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (activeTab !== 'favorites') return;
    let active = true;
    const unsubscribeFavorites = subscribeToDataUpdates<
      Record<string, Favorite>
    >('favoritesUpdated', setFavorites);
    const unsubscribeHistory = subscribeToDataUpdates<
      Record<string, PlayRecord>
    >('playRecordsUpdated', setHistory);
    void getAllFavorites().then((items) => {
      if (active) setFavorites(items);
    });
    void getAllPlayRecords().then((items) => {
      if (active) setHistory(items);
    });
    return () => {
      active = false;
      unsubscribeFavorites();
      unsubscribeHistory();
    };
  }, [activeTab]);

  const handleCloseAnnouncement = (announcement: string) => {
    setShowAnnouncement(false);
    localStorage.setItem('hasSeenAnnouncement', announcement); // 记录已查看弹窗
  };

  return (
    <PageLayout>
      <div className='catalog-page overflow-visible'>
        {/* 顶部 Tab 切换 */}
        <div className='mb-8 flex justify-center'>
          <CapsuleSwitch
            options={[
              { label: '首页', value: 'home' },
              { label: '收藏夹', value: 'favorites' },
            ]}
            active={activeTab}
            onChange={(value) => setActiveTab(value as 'home' | 'favorites')}
          />
        </div>

        <div className='max-w-[95%] mx-auto'>
          {activeTab === 'favorites' ? (
            // 收藏夹视图
            <section className='mb-8'>
              <div className='mb-4 flex items-center justify-between'>
                <h2 className='text-xl font-bold text-gray-800 dark:text-gray-200'>
                  我的收藏
                </h2>
                {favoriteItems.length > 0 && (
                  <button
                    className='text-sm text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'
                    onClick={async () => {
                      await clearAllFavorites();
                    }}
                  >
                    清空
                  </button>
                )}
              </div>
              <div className='justify-start grid grid-cols-3 gap-x-2 gap-y-14 sm:gap-y-20 px-0 sm:px-2 sm:grid-cols-[repeat(auto-fill,_minmax(11rem,_1fr))] sm:gap-x-8'>
                {favoriteItems.map((item) => (
                  <div key={item.id + item.source} className='w-full'>
                    <VideoCard
                      query={item.search_title}
                      {...item}
                      from='favorite'
                      type={item.episodes > 1 ? 'tv' : ''}
                    />
                  </div>
                ))}
                {favoriteItems.length === 0 && (
                  <div className='col-span-full text-center text-gray-500 py-8 dark:text-gray-400'>
                    暂无收藏内容
                  </div>
                )}
              </div>
            </section>
          ) : (
            // 首页视图
            <>
              {/* 继续观看 */}
              <ContinueWatching />

              <PopularSection type='movie' title='热门电影' items={hotMovies} />
              <PopularSection type='tv' title='热门剧集' items={hotTvShows} />
              <PopularSection
                type='show'
                title='热门综艺'
                items={hotVarietyShows}
              />
            </>
          )}
        </div>
      </div>
      {announcement && showAnnouncement && (
        <div
          className={`fixed inset-0 z-[900] flex items-center justify-center bg-black/50 backdrop-blur-sm dark:bg-black/70 p-4 transition-opacity duration-300 ${
            showAnnouncement ? '' : 'opacity-0 pointer-events-none'
          }`}
        >
          <div className='glass-panel w-full max-w-md p-6 transition-all duration-300'>
            <div className='flex justify-between items-start mb-4'>
              <h3 className='text-2xl font-bold tracking-tight text-gray-800 dark:text-white border-b border-blue-500 pb-1'>
                提示
              </h3>
              <button
                onClick={() => handleCloseAnnouncement(announcement)}
                className='text-gray-400 hover:text-gray-500 dark:text-gray-500 dark:hover:text-white transition-colors'
                aria-label='关闭'
              ></button>
            </div>
            <div className='mb-6'>
              <div className='relative overflow-hidden rounded-lg mb-4 bg-blue-50 dark:bg-blue-900/20'>
                <div className='absolute inset-y-0 left-0 w-1.5 bg-blue-500 dark:bg-blue-400'></div>
                <p className='ml-4 text-gray-600 dark:text-gray-300 leading-relaxed'>
                  {announcement}
                </p>
              </div>
            </div>
            <button
              onClick={() => handleCloseAnnouncement(announcement)}
              className='w-full rounded-lg bg-gradient-to-r from-blue-600 to-blue-700 px-4 py-3 text-white font-medium shadow-md hover:shadow-lg hover:from-blue-700 hover:to-blue-800 dark:from-blue-600 dark:to-blue-700 dark:hover:from-blue-700 dark:hover:to-blue-800 transition-all duration-300 transform hover:-translate-y-0.5'
            >
              我知道了
            </button>
          </div>
        </div>
      )}
    </PageLayout>
  );
}

export default function Home() {
  return (
    <Suspense>
      <HomeClient />
    </Suspense>
  );
}
