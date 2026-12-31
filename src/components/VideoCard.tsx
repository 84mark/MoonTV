/* eslint-disable @typescript-eslint/no-explicit-any */

import { CheckCircle, Heart, Info, Link } from 'lucide-react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import React, { useCallback, useEffect, useMemo, useState } from 'react';

import {
  deleteFavorite,
  deletePlayRecord,
  generateStorageKey,
  isFavorited,
  saveFavorite,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import { getBuiltinImageProxyUrl, getDoubanImageUrl } from '@/lib/image-proxy';
import type { SearchSummary } from '@/lib/types';
import { processImageUrl } from '@/lib/utils';

import { ImagePlaceholder } from '@/components/ImagePlaceholder';

interface VideoCardProps {
  id?: string;
  source?: string;
  title?: string;
  query?: string;
  poster?: string;
  fallbackPoster?: string;
  episodes?: number;
  source_name?: string;
  typeName?: string;
  progress?: number;
  year?: string;
  from: 'playrecord' | 'favorite' | 'search' | 'douban';
  currentEpisode?: number;
  douban_id?: string;
  onDelete?: () => void;
  rate?: string;
  items?: SearchSummary[];
  type?: string;
  doubanType?: 'movie' | 'tv';
  kidsId?: string;
  kidsLanguage?: string;
}

export default function VideoCard({
  id,
  title = '',
  query = '',
  poster = '',
  fallbackPoster = '',
  episodes,
  source,
  source_name,
  typeName,
  progress = 0,
  year,
  from,
  currentEpisode,
  douban_id,
  onDelete,
  rate,
  items,
  type = '',
  doubanType,
  kidsId,
  kidsLanguage,
}: VideoCardProps) {
  const router = useRouter();
  const [favorited, setFavorited] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [failedPosterUrls, setFailedPosterUrls] = useState<string[]>([]);

  const isAggregate = from === 'search' && !!items?.length;

  const aggregateData = useMemo(() => {
    if (!isAggregate || !items) return null;
    const countMap = new Map<string | number, number>();
    const episodeCountMap = new Map<number, number>();
    items.forEach((item) => {
      if (item.douban_id && item.douban_id !== 0) {
        countMap.set(item.douban_id, (countMap.get(item.douban_id) || 0) + 1);
      }
      const len = item.episodeCount;
      if (len > 0) {
        episodeCountMap.set(len, (episodeCountMap.get(len) || 0) + 1);
      }
    });

    const getMostFrequent = <T extends string | number>(
      map: Map<T, number>
    ) => {
      let maxCount = 0;
      let result: T | undefined;
      map.forEach((cnt, key) => {
        if (cnt > maxCount) {
          maxCount = cnt;
          result = key;
        }
      });
      return result;
    };

    return {
      first: items[0],
      mostFrequentDoubanId: getMostFrequent(countMap),
      mostFrequentEpisodes: getMostFrequent(episodeCountMap) || 0,
    };
  }, [isAggregate, items]);

  const actualTitle = aggregateData?.first.title ?? title;
  const actualPoster = aggregateData?.first.poster ?? poster;
  const posterSrc = processImageUrl(actualPoster);
  // Try the configured proxy, built-in proxy, then the public CDN once each.
  const imageCandidates = Array.from(
    new Set(
      [
        posterSrc,
        getBuiltinImageProxyUrl(actualPoster),
        getDoubanImageUrl(actualPoster)?.href,
        fallbackPoster,
      ].filter((url): url is string => !!url)
    )
  );
  const imageSrc =
    imageCandidates.find((url) => !failedPosterUrls.includes(url)) || '';
  useEffect(() => {
    setFailedPosterUrls([]);
    setIsLoading(false);
  }, [actualPoster, fallbackPoster]);
  const actualSource = aggregateData?.first.source ?? source;
  const actualId = aggregateData?.first.id ?? id;
  const actualDoubanId = String(
    aggregateData?.mostFrequentDoubanId ?? douban_id ?? ''
  );
  const actualEpisodes = aggregateData?.mostFrequentEpisodes ?? episodes;
  const actualYear = aggregateData?.first.year ?? year;
  const actualQuery = query || '';
  const actualSearchType = isAggregate
    ? aggregateData?.first.episodeCount === 1
      ? 'movie'
      : 'tv'
    : type;

  // 获取收藏状态
  useEffect(() => {
    if (from === 'douban' || isAggregate || !actualSource || !actualId) return;
    let active = true;

    const fetchFavoriteStatus = async () => {
      try {
        const fav = await isFavorited(actualSource, actualId);
        if (active) setFavorited(fav);
      } catch (err) {
        // A failed refresh should not break the search grid.
        if (active) setFavorited(false);
      }
    };

    fetchFavoriteStatus();

    // 监听收藏状态更新事件
    const storageKey = generateStorageKey(actualSource, actualId);
    const unsubscribe = subscribeToDataUpdates(
      'favoritesUpdated',
      (newFavorites: Record<string, any>) => {
        // 检查当前项目是否在新的收藏列表中
        const isNowFavorited = !!newFavorites[storageKey];
        setFavorited(isNowFavorited);
      }
    );

    return () => {
      active = false;
      unsubscribe();
    };
  }, [from, isAggregate, actualSource, actualId]);

  const handleToggleFavorite = useCallback(
    async (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (from === 'douban' || !actualSource || !actualId) return;
      try {
        if (favorited) {
          // 如果已收藏，删除收藏
          await deleteFavorite(actualSource, actualId);
          setFavorited(false);
        } else {
          // 如果未收藏，添加收藏
          await saveFavorite(actualSource, actualId, {
            title: actualTitle,
            source_name: source_name || '',
            year: actualYear || '',
            cover: actualPoster,
            total_episodes: actualEpisodes ?? 1,
            save_time: Date.now(),
          });
          setFavorited(true);
        }
      } catch (err) {
        throw new Error('切换收藏状态失败');
      }
    },
    [
      from,
      actualSource,
      actualId,
      actualTitle,
      source_name,
      actualYear,
      actualPoster,
      actualEpisodes,
      favorited,
    ]
  );

  const handleDeleteRecord = useCallback(
    async (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (from !== 'playrecord' || !actualSource || !actualId) return;
      try {
        await deletePlayRecord(actualSource, actualId);
        onDelete?.();
      } catch (err) {
        throw new Error('删除播放记录失败');
      }
    },
    [from, actualSource, actualId, onDelete]
  );

  const handleClick = useCallback(() => {
    const contentKind =
      doubanType ||
      (actualSearchType === 'tv' || (actualEpisodes || 0) > 1 ? 'tv' : 'movie');
    if (from !== 'douban' && (!actualSource || !actualId)) return;
    const params = new URLSearchParams({
      title: actualTitle.trim(),
      poster: actualPoster || '',
      returnTo:
        window.location.pathname +
        window.location.search +
        window.location.hash,
    });
    if (actualSource && actualId) {
      params.set('source', actualSource);
      params.set('id', actualId);
    }
    if (actualYear) params.set('year', actualYear);
    if (actualSearchType) params.set('stype', actualSearchType);
    if (actualQuery) params.set('stitle', actualQuery.trim());
    if (isAggregate) params.set('prefer', 'true');
    if (/^\d{5,12}$/.test(actualDoubanId)) {
      params.set('douban_id', actualDoubanId);
      params.set('douban_type', contentKind);
    }
    if (kidsId) {
      params.set('kids_id', kidsId);
      if (kidsLanguage) params.set('kids_language', kidsLanguage);
    }
    if (
      from === 'playrecord' &&
      Number.isSafeInteger(currentEpisode) &&
      (currentEpisode || 0) > 0
    )
      params.set('episode', String(currentEpisode));
    router.push(`/detail?${params}`);
  }, [
    from,
    actualSource,
    actualId,
    router,
    actualTitle,
    actualYear,
    isAggregate,
    actualQuery,
    actualSearchType,
    actualDoubanId,
    actualPoster,
    doubanType,
    actualEpisodes,
    kidsId,
    kidsLanguage,
    currentEpisode,
  ]);

  const config = useMemo(() => {
    const configs = {
      playrecord: {
        showSourceName: true,
        showProgress: true,
        showPlayButton: true,
        showHeart: true,
        showCheckCircle: true,
        showDoubanLink: false,
        showRating: false,
      },
      favorite: {
        showSourceName: true,
        showProgress: false,
        showPlayButton: true,
        showHeart: true,
        showCheckCircle: false,
        showDoubanLink: false,
        showRating: false,
      },
      search: {
        showSourceName: true,
        showProgress: false,
        showPlayButton: true,
        showHeart: !isAggregate,
        showCheckCircle: false,
        showDoubanLink: !!actualDoubanId,
        showRating: false,
      },
      douban: {
        showSourceName: false,
        showProgress: false,
        showPlayButton: true,
        showHeart: false,
        showCheckCircle: false,
        showDoubanLink: true,
        showRating: !!rate,
      },
    };
    return configs[from] || configs.search;
  }, [from, isAggregate, actualDoubanId, rate]);

  return (
    <div
      className='poster-card group relative w-full cursor-pointer transition-all duration-300 ease-in-out hover:z-[500]'
      onClick={handleClick}
      role='link'
      tabIndex={0}
      aria-label={`查看 ${actualTitle} 介绍`}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && event.key === 'Enter')
          handleClick();
      }}
    >
      {/* 海报容器 */}
      <div className='relative aspect-[2/3] overflow-hidden rounded-lg'>
        {/* 骨架屏 */}
        {!isLoading && <ImagePlaceholder aspectRatio='aspect-[2/3]' />}
        {/* 图片 */}
        {imageSrc && (
          <Image
            src={imageSrc}
            alt={actualTitle}
            fill
            className='object-cover'
            referrerPolicy='no-referrer'
            onLoad={() => setIsLoading(true)}
            onError={() => {
              setIsLoading(false);
              setFailedPosterUrls((urls) =>
                urls.includes(imageSrc) ? urls : [...urls, imageSrc]
              );
            }}
          />
        )}

        {/* 悬浮遮罩 */}
        <div className='absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent opacity-0 transition-opacity duration-300 ease-in-out group-hover:opacity-100' />

        {/* 介绍入口 */}
        {config.showPlayButton && (
          <div className='absolute inset-0 flex items-center justify-center opacity-0 transition-all duration-300 ease-in-out delay-75 group-hover:opacity-100 group-hover:scale-100'>
            <Info
              size={50}
              strokeWidth={0.8}
              className='text-white fill-transparent transition-all duration-300 ease-out hover:fill-blue-500 hover:scale-[1.1]'
            />
          </div>
        )}

        {/* 操作按钮 */}
        {(config.showHeart || config.showCheckCircle) && (
          <div className='absolute bottom-3 right-3 flex gap-3 opacity-0 translate-y-2 transition-all duration-300 ease-in-out group-hover:opacity-100 group-hover:translate-y-0'>
            {config.showCheckCircle && (
              <CheckCircle
                onClick={handleDeleteRecord}
                size={20}
                className='text-white transition-all duration-300 ease-out hover:stroke-blue-500 hover:scale-[1.1]'
              />
            )}
            {config.showHeart && (
              <button
                type='button'
                aria-label={favorited ? '取消收藏' : '收藏'}
                aria-pressed={favorited}
                onClick={handleToggleFavorite}
              >
                <Heart
                  size={20}
                  className={`transition-all duration-300 ease-out ${
                    favorited
                      ? 'fill-red-600 stroke-red-600'
                      : 'fill-transparent stroke-white hover:stroke-red-400'
                  } hover:scale-[1.1]`}
                />
              </button>
            )}
          </div>
        )}

        {/* 徽章 */}
        {config.showRating && rate && (
          <div className='rating-badge absolute top-2 right-2 flex items-center justify-center text-xs font-semibold'>
            {rate}
          </div>
        )}

        {actualEpisodes !== undefined && actualEpisodes > 1 && (
          <div className='absolute top-2 right-2 bg-blue-500 text-white text-xs font-semibold px-2 py-1 rounded-md shadow-md transition-all duration-300 ease-out group-hover:scale-110'>
            {currentEpisode
              ? `${currentEpisode}/${actualEpisodes}`
              : actualEpisodes}
          </div>
        )}

        {/* 豆瓣链接 */}
        {config.showDoubanLink && /^\d{5,12}$/.test(actualDoubanId) && (
          <a
            href={`https://movie.douban.com/subject/${actualDoubanId}`}
            target='_blank'
            rel='noopener noreferrer'
            onClick={(e) => e.stopPropagation()}
            className='absolute top-2 left-2 opacity-0 -translate-x-2 transition-all duration-300 ease-in-out delay-100 group-hover:opacity-100 group-hover:translate-x-0'
          >
            <div className='bg-blue-500 text-white text-xs font-bold w-7 h-7 rounded-full flex items-center justify-center shadow-md hover:bg-blue-600 hover:scale-[1.1] transition-all duration-300 ease-out'>
              <Link size={16} />
            </div>
          </a>
        )}
      </div>

      {/* 进度条 */}
      {config.showProgress && progress !== undefined && (
        <div className='mt-1 h-1 w-full bg-gray-200 rounded-full overflow-hidden'>
          <div
            className='h-full bg-blue-500 transition-all duration-500 ease-out'
            style={{ width: `${progress}%` }}
          />
        </div>
      )}

      {/* 标题与来源 */}
      <div className='mt-2 text-center'>
        <div className='relative'>
          <span className='poster-title block text-sm font-semibold truncate text-gray-900 dark:text-gray-100 transition-colors duration-300 ease-in-out group-hover:text-blue-600 dark:group-hover:text-blue-400 peer'>
            {actualTitle}
          </span>
          {/* 自定义 tooltip */}
          <div className='absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-3 py-1 bg-gray-800 text-white text-xs rounded-md shadow-lg opacity-0 invisible peer-hover:opacity-100 peer-hover:visible transition-all duration-200 ease-out delay-100 whitespace-nowrap pointer-events-none'>
            {actualTitle}
            <div className='absolute top-full left-1/2 transform -translate-x-1/2 w-0 h-0 border-l-4 border-r-4 border-t-4 border-transparent border-t-gray-800'></div>
          </div>
        </div>
        {config.showSourceName && source_name && (
          <span className='block text-xs text-gray-500 dark:text-gray-400 mt-1'>
            <span className='inline-block border rounded px-2 py-0.5 border-gray-500/60 dark:border-gray-400/60 transition-all duration-300 ease-in-out group-hover:border-blue-500/60 group-hover:text-blue-600 dark:group-hover:text-blue-400'>
              {source_name}
              {typeName && ` · ${typeName}`}
            </span>
          </span>
        )}
      </div>
    </div>
  );
}
