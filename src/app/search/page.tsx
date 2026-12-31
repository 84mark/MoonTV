/* eslint-disable @typescript-eslint/no-explicit-any */
'use client';

import { ChevronUp, Search, X } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';

import {
  addSearchHistory,
  clearSearchHistory,
  deleteSearchHistory,
  getSearchHistory,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import {
  groupSearchResults,
  readSearchList,
  sortSearchResults,
} from '@/lib/search-list';
import type { SearchBatch, SearchSummary } from '@/lib/types';
import { yellowWords } from '@/lib/yellow';

import PageLayout from '@/components/PageLayout';
import VideoCard from '@/components/VideoCard';

const PAGE_SIZE = 48;

function SearchPageClient() {
  // 搜索历史
  const [searchHistory, setSearchHistory] = useState<string[]>([]);
  // 返回顶部按钮显示状态
  const [showBackToTop, setShowBackToTop] = useState(false);

  const router = useRouter();
  const searchParams = useSearchParams();
  const [searchQuery, setSearchQuery] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const query = searchParams.get('q')?.trim() || '';
  const [attempt, setAttempt] = useState(0);
  const [notice, setNotice] = useState('');
  const [searchResults, setSearchResults] = useState<SearchSummary[]>([]);
  const [visible, setVisible] = useState(PAGE_SIZE);
  const more = useRef<HTMLButtonElement>(null);
  const [viewMode, setViewMode] = useState<'agg' | 'all'>(() =>
    typeof window !== 'undefined' &&
    localStorage.getItem('defaultAggregateSearch') === 'false'
      ? 'all'
      : 'agg'
  );
  const aggregatedResults = useMemo(
    () => (viewMode === 'agg' ? groupSearchResults(searchResults, query) : []),
    [viewMode, searchResults, query]
  );
  const count =
    viewMode === 'agg' ? aggregatedResults.length : searchResults.length;

  useEffect(() => {
    const element = more.current;
    if (!element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setVisible((n) => n + PAGE_SIZE);
      },
      { rootMargin: '600px' }
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [count, visible, viewMode]);

  useEffect(() => {
    void getSearchHistory().then(setSearchHistory);
    const unsubscribe = subscribeToDataUpdates<string[]>(
      'searchHistoryUpdated',
      setSearchHistory
    );
    const onScroll = () => setShowBackToTop(document.body.scrollTop > 300);
    onScroll();
    document.body.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      unsubscribe();
      document.body.removeEventListener('scroll', onScroll);
    };
  }, []);

  useEffect(() => {
    setSearchQuery(query);
    if (query) void addSearchHistory(query);
    else document.getElementById('searchInput')?.focus();
  }, [query]);

  useEffect(() => {
    setVisible(PAGE_SIZE);
    setSearchResults([]);
    setNotice('');
    setIsLoading(!!query);
    if (!query) return;

    const controller = new AbortController();
    const { signal } = controller;
    const batches: SearchBatch[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let dirty = false;
    const publish = () => {
      timer = undefined;
      if (!dirty || signal.aborted) return;
      dirty = false;
      setSearchResults(sortSearchResults(batches, query));
    };
    const receive = (batch: SearchBatch) => {
      if (signal.aborted) return;
      if (!(window as any).RUNTIME_CONFIG?.DISABLE_YELLOW_FILTER) {
        batch.results = batch.results.filter(
          (item) => !yellowWords.some((word) => item.type_name?.includes(word))
        );
      }
      if (!batch.results.length) return;
      batches.push(batch);
      dirty = true;
      // Show the first match immediately and group subsequent bursts into renders.
      if (batches.length === 1) publish();
      else if (!timer) timer = setTimeout(publish, 120);
    };
    const run = async () => {
      try {
        const response = await fetch(
          `/api/search?q=${encodeURIComponent(query)}&format=stream`,
          { cache: 'no-store', signal }
        );
        const limited = await readSearchList(response, receive);
        if (limited && !signal.aborted)
          setNotice(
            batches.length
              ? '部分片源未能返回，已显示可用结果。'
              : '部分片源未能返回，暂未找到相关结果。'
          );
      } catch {
        if (!signal.aborted)
          setNotice(
            batches.length
              ? '连接中断，已保留收到的结果。'
              : '搜索失败，请重试。'
          );
      } finally {
        clearTimeout(timer);
        if (!signal.aborted) {
          publish();
          setIsLoading(false);
        }
      }
    };
    void run();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [query, attempt]);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = searchQuery.trim().replace(/\s+/g, ' ');
    if (!trimmed) return;
    setSearchQuery(trimmed);
    if (trimmed !== query)
      router.push(`/search?q=${encodeURIComponent(trimmed)}`);
    else if (!isLoading) setAttempt((value) => value + 1);
  };

  // 返回顶部功能
  const scrollToTop = () => {
    try {
      // 根据调试结果，真正的滚动容器是 document.body
      document.body.scrollTo({
        top: 0,
        behavior: 'smooth',
      });
    } catch (error) {
      // 如果平滑滚动完全失败，使用立即滚动
      document.body.scrollTop = 0;
    }
  };

  return (
    <PageLayout activePath='/search'>
      <div className='catalog-page overflow-visible mb-10'>
        {/* 搜索框 */}
        <div className='mb-8'>
          <form onSubmit={handleSearch} className='max-w-2xl mx-auto'>
            <div className='relative'>
              <Search className='absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-gray-400 dark:text-gray-500' />
              <input
                id='searchInput'
                type='text'
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder='搜索电影、电视剧...'
                className='search-field w-full h-12 rounded-lg bg-gray-50/80 py-3 pl-10 pr-4 text-sm text-gray-700 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-400 focus:bg-white border border-gray-200/50 shadow-sm dark:bg-gray-800 dark:text-gray-300 dark:placeholder-gray-500 dark:focus:bg-gray-700 dark:border-gray-700'
              />
            </div>
          </form>
        </div>

        {/* 搜索结果或搜索历史 */}
        <div className='max-w-[95%] mx-auto mt-12 overflow-visible'>
          {isLoading && !searchResults.length ? (
            <div className='flex justify-center items-center h-40'>
              <div className='animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500'></div>
            </div>
          ) : query ? (
            <section className='mb-12'>
              {/* 标题 + 聚合开关 */}
              <div className='mb-8 flex items-center justify-between'>
                <h2 className='text-xl font-bold text-gray-800 dark:text-gray-200'>
                  搜索结果
                  {isLoading && (
                    <span
                      role='status'
                      className='ml-3 text-sm font-normal text-gray-500'
                    >
                      正在搜索更多片源…
                    </span>
                  )}
                </h2>
                {/* 聚合开关 */}
                <label className='flex items-center gap-2 cursor-pointer select-none'>
                  <span className='text-sm text-gray-700 dark:text-gray-300'>
                    聚合
                  </span>
                  <div className='relative'>
                    <input
                      type='checkbox'
                      className='sr-only peer'
                      checked={viewMode === 'agg'}
                      onChange={() => {
                        setVisible(PAGE_SIZE);
                        setViewMode(viewMode === 'agg' ? 'all' : 'agg');
                      }}
                    />
                    <div className='w-9 h-5 bg-gray-300 rounded-full peer-checked:bg-blue-500 transition-colors dark:bg-gray-600'></div>
                    <div className='absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full transition-transform peer-checked:translate-x-4'></div>
                  </div>
                </label>
              </div>
              <div
                key={`search-results-${viewMode}`}
                className='justify-start grid grid-cols-2 gap-x-3 gap-y-5 sm:gap-y-8 px-0 sm:px-2 sm:grid-cols-[repeat(auto-fill,_minmax(11rem,_1fr))] sm:gap-x-8'
              >
                {viewMode === 'agg'
                  ? aggregatedResults
                      .slice(0, visible)
                      .map(([mapKey, group]) => {
                        return (
                          <div key={`agg-${mapKey}`} className='w-full'>
                            <VideoCard
                              from='search'
                              items={group}
                              query={query !== group[0].title ? query : ''}
                            />
                          </div>
                        );
                      })
                  : searchResults.slice(0, visible).map((item) => (
                      <div
                        key={`all-${item.source}-${item.id}`}
                        className='w-full'
                      >
                        <VideoCard
                          id={item.id}
                          title={item.title}
                          poster={item.poster}
                          episodes={item.episodeCount}
                          source={item.source}
                          source_name={item.source_name}
                          typeName={item.type_name}
                          douban_id={item.douban_id?.toString()}
                          query={query !== item.title ? query : ''}
                          year={item.year}
                          from='search'
                          type={item.episodeCount > 1 ? 'tv' : 'movie'}
                        />
                      </div>
                    ))}
                {!notice && searchResults.length === 0 && (
                  <div className='col-span-full text-center text-gray-500 py-8 dark:text-gray-400'>
                    未找到相关结果
                  </div>
                )}
              </div>
              {count > visible && (
                <button
                  type='button'
                  ref={more}
                  className='mx-auto mt-6 block text-sm text-blue-600 dark:text-blue-400'
                  onClick={() => setVisible((n) => n + PAGE_SIZE)}
                >
                  加载更多
                </button>
              )}
              {notice && (
                <p
                  role='status'
                  className='my-6 text-center text-sm text-gray-500 dark:text-gray-400'
                >
                  {notice}{' '}
                  <button
                    type='button'
                    className='text-blue-600 hover:underline dark:text-blue-400'
                    onClick={() => setAttempt((value) => value + 1)}
                  >
                    重新搜索
                  </button>
                </p>
              )}
            </section>
          ) : searchHistory.length > 0 ? (
            // 搜索历史
            <section className='mb-12'>
              <h2 className='mb-4 text-xl font-bold text-gray-800 text-left dark:text-gray-200'>
                搜索历史
                {searchHistory.length > 0 && (
                  <button
                    onClick={() => {
                      clearSearchHistory(); // 事件监听会自动更新界面
                    }}
                    className='ml-3 text-sm text-gray-500 hover:text-red-500 transition-colors dark:text-gray-400 dark:hover:text-red-500'
                  >
                    清空
                  </button>
                )}
              </h2>
              <div className='flex flex-wrap gap-2'>
                {searchHistory.map((item) => (
                  <div key={item} className='relative group'>
                    <button
                      onClick={() => {
                        setSearchQuery(item);
                        router.push(
                          `/search?q=${encodeURIComponent(item.trim())}`
                        );
                      }}
                      className='px-4 py-2 bg-gray-500/10 hover:bg-gray-300 rounded-full text-sm text-gray-700 transition-colors duration-200 dark:bg-gray-700/50 dark:hover:bg-gray-600 dark:text-gray-300'
                    >
                      {item}
                    </button>
                    {/* 删除按钮 */}
                    <button
                      aria-label='删除搜索历史'
                      onClick={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        deleteSearchHistory(item); // 事件监听会自动更新界面
                      }}
                      className='absolute -top-1 -right-1 w-4 h-4 opacity-0 group-hover:opacity-100 bg-gray-400 hover:bg-red-500 text-white rounded-full flex items-center justify-center text-[10px] transition-colors'
                    >
                      <X className='w-3 h-3' />
                    </button>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </div>
      </div>

      {/* 返回顶部悬浮按钮 */}
      <button
        onClick={scrollToTop}
        className={`fixed bottom-20 md:bottom-6 right-6 z-[500] w-12 h-12 bg-blue-500/90 hover:bg-blue-500 text-white rounded-full shadow-lg backdrop-blur-sm transition-all duration-300 ease-in-out flex items-center justify-center group ${
          showBackToTop
            ? 'opacity-100 translate-y-0 pointer-events-auto'
            : 'opacity-0 translate-y-4 pointer-events-none'
        }`}
        aria-label='返回顶部'
      >
        <ChevronUp className='w-6 h-6 transition-transform group-hover:scale-110' />
      </button>
    </PageLayout>
  );
}

export default function SearchPage() {
  return (
    <Suspense>
      <SearchPageClient />
    </Suspense>
  );
}
