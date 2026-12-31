/* eslint-disable @next/next/no-img-element */
'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';

import type { DoubanSubject } from '@/lib/douban-comments';
import { validDoubanId } from '@/lib/douban-comments';
import type { DoubanSubjectDetail } from '@/lib/douban-subject';
import { getBuiltinImageProxyUrl } from '@/lib/image-proxy';
import { kidsLanguage } from '@/lib/kids-resources';
import { browseReturn } from '@/lib/navigation';
import type {
  PlaybackPreparation,
  PlaybackPreparationState,
} from '@/lib/playback-preload';
import { preparePlayback } from '@/lib/playback-preload';
import type { SearchResult } from '@/lib/types';
import { processImageUrl } from '@/lib/utils';

import DoubanComments from '@/components/DoubanComments';
import PageLayout from '@/components/PageLayout';

function DetailPageClient() {
  const searchParams = useSearchParams();
  const query = searchParams.toString();
  const title = searchParams.get('title') || '';
  const year = searchParams.get('year') || '';
  const [source, setSource] = useState<SearchResult | null>(null);
  const [subject, setSubject] = useState<DoubanSubjectDetail | null>(null);
  const [candidates, setCandidates] = useState<DoubanSubject[]>([]);
  const [chosenId, setChosenId] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingPhotos, setLoadingPhotos] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [probeRetry, setProbeRetry] = useState(0);
  const [preparation, setPreparation] = useState<PlaybackPreparation | null>(
    null
  );
  const [prepared, setPrepared] = useState<PlaybackPreparationState | null>(
    null
  );
  useEffect(() => {
    const session = preparePlayback(query, probeRetry > 0);
    setPreparation(session);
    setPrepared(session.snapshot);
    setSource(null);
    let active = true;
    void session.detail.then((detail) => {
      if (active) setSource(detail);
    });
    const unsubscribe = session.subscribe(setPrepared);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [query, probeRetry]);

  useEffect(() => {
    setChosenId('');
  }, [query]);
  // Only old source-only links need a detail request to identify the film.
  // Retesting sources should not reload the summary or gallery.
  const needsTitle =
    !title && !validDoubanId(chosenId || searchParams.get('douban_id') || '');
  const fallbackRequest =
    needsTitle && preparation?.query === query ? preparation.detail : null;
  useEffect(() => {
    if (needsTitle && !fallbackRequest) return;
    const controller = new AbortController();
    setSubject(null);
    setCandidates([]);
    setError('');
    setLoading(true);
    setLoadingPhotos(false);
    async function loadPhotos(id: string, kind: 'movie' | 'tv') {
      const params = new URLSearchParams({ id, kind, photos: 'only' });
      setLoadingPhotos(true);
      try {
        const response = await fetch(`/api/douban/subject?${params}`, {
          signal: controller.signal,
        });
        if (!response.ok) return;
        const { photos } = await response.json();
        if (!controller.signal.aborted && Array.isArray(photos))
          setSubject((current) =>
            current?.id === id && current.kind === kind
              ? { ...current, photos }
              : current
          );
      } catch {
        // The gallery is optional and must not hide an available synopsis.
      } finally {
        if (!controller.signal.aborted) setLoadingPhotos(false);
      }
    }
    async function load() {
      const params = new URLSearchParams(query);
      const fallback = fallbackRequest ? await fallbackRequest : null;
      if (controller.signal.aborted) return;
      const supplied =
        chosenId ||
        params.get('douban_id') ||
        String(fallback?.douban_id || '');
      const request = new URLSearchParams({
        title: title || fallback?.title || '',
        photos: 'defer',
      });
      const contentKind = params.get('douban_type') || params.get('stype');
      if (contentKind === 'tv' || contentKind === 'movie')
        request.set('kind', contentKind);
      const releaseYear = year || fallback?.year || '';
      if (/^\d{4}$/.test(releaseYear)) request.set('year', releaseYear);
      if (validDoubanId(supplied)) request.set('id', supplied);
      try {
        const response = await fetch(`/api/douban/subject?${request}`, {
          signal: controller.signal,
        });
        if (!response.ok)
          throw new Error(
            response.status === 401
              ? '登录已过期，请刷新后重新登录。'
              : '豆瓣资料暂时无法获取，仍可直接播放。'
          );
        const data: {
          subject: DoubanSubjectDetail | null;
          candidates: DoubanSubject[];
        } = await response.json();
        if (!controller.signal.aborted) {
          setSubject(data.subject);
          setCandidates(data.candidates);
          const item = data.subject;
          if (item?.id && item.kind && !item.photos.length)
            void loadPhotos(item.id, item.kind);
        }
      } catch (cause) {
        if (!controller.signal.aborted)
          setError(
            cause instanceof Error
              ? cause.message
              : '影片资料加载失败，仍可直接播放。'
          );
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [query, title, year, chosenId, retry, needsTitle, fallbackRequest]);

  const displayTitle = subject?.title || source?.title || title || '影片详情';
  const poster = subject?.poster
    ? getBuiltinImageProxyUrl(subject.poster) || ''
    : source?.poster
    ? getBuiltinImageProxyUrl(source.poster) || processImageUrl(source.poster)
    : searchParams.get('poster')
    ? getBuiltinImageProxyUrl(searchParams.get('poster') || '') ||
      processImageUrl(searchParams.get('poster') || '')
    : '';
  const intro =
    subject?.intro ||
    source?.desc ||
    prepared?.sources.find((item) => item.desc)?.desc ||
    '';
  // Forward every existing playback parameter, including source, prefer and search type.
  const playParams = new URLSearchParams(query);
  if (validDoubanId(chosenId)) playParams.set('douban_id', chosenId);
  else if (subject) playParams.set('douban_id', subject.id);
  if (subject?.kind) playParams.set('douban_type', subject.kind);
  if (preparation) playParams.set('preload', preparation.id);
  if (prepared?.selected) {
    playParams.set('source', prepared.selected.source);
    playParams.set('id', prepared.selected.id);
    playParams.set('title', prepared.selected.title);
    playParams.set('year', prepared.selected.year);
    playParams.delete('prefer');
  }
  const noPlayableSource =
    prepared?.status === 'complete' && !prepared.selected;
  // Read cookies only in preparation's effect, keeping server/client initial markup equal.
  const episodeIndex = prepared?.episodeIndex ?? 0;
  playParams.set('episode', String(episodeIndex + 1));
  const episodeSource = prepared?.selected || source || prepared?.sources[0];
  const playbackLink = `/play?${playParams}`;
  const hasEpisodes = (episodeSource?.episodes?.length || 0) > 1;

  return (
    <PageLayout activePath='/'>
      <div className='mx-auto max-w-6xl space-y-8 px-4 py-6 md:px-8 md:py-10'>
        <Link
          href={browseReturn(searchParams.get('returnTo'))}
          className='inline-flex text-sm text-gray-500 hover:text-blue-600'
        >
          ← 返回浏览
        </Link>
        <section className='glass-panel detail-hero grid gap-6 md:grid-cols-[230px_1fr] md:gap-10'>
          <div className='mx-auto w-40 md:w-full'>
            {poster ? (
              <img
                key={poster}
                src={poster}
                alt={`${displayTitle}海报`}
                className='detail-poster aspect-[2/3] w-full bg-gray-100 object-cover dark:bg-gray-800'
                onError={(event) => {
                  event.currentTarget.style.visibility = 'hidden';
                }}
              />
            ) : (
              <div className='flex aspect-[2/3] items-center justify-center rounded-2xl bg-gray-100 text-gray-400 dark:bg-gray-800'>
                暂无海报
              </div>
            )}
          </div>
          <div className='detail-meta min-w-0'>
            <p className='mb-2 text-xs font-semibold tracking-widest text-blue-600'>
              影片详情
            </p>
            <h1 className='break-words text-3xl font-bold md:text-4xl'>
              {displayTitle}
            </h1>
            {searchParams.has('kids_id') && (
              <span
                aria-label='播放语言'
                className='mt-3 inline-flex rounded-full bg-sky-100 px-3 py-1 text-sm font-semibold text-sky-700 dark:bg-sky-900/50 dark:text-sky-200'
              >
                {(() => {
                  const language = kidsLanguage(
                    prepared?.selected ||
                      source || {
                        title: '',
                        language: searchParams.get('kids_language') || '',
                      }
                  );
                  return language.code === 'unknown' ||
                    language.code.startsWith('multi')
                    ? language.label
                    : `${language.label}版`;
                })()}
              </span>
            )}
            <p className='mt-3 text-sm text-gray-500'>
              {[
                subject?.year || source?.year || year,
                ...(subject?.genres || []),
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {subject && (
              <div className='detail-rating mt-5 flex items-baseline gap-3'>
                <span className='text-3xl font-bold text-amber-500'>
                  {subject.rating !== null
                    ? subject.rating.toFixed(1)
                    : '暂无评分'}
                </span>
                <span className='text-sm text-gray-500'>
                  豆瓣评分
                  {subject.ratingCount > 0 &&
                    ` · ${subject.ratingCount.toLocaleString()} 人评价`}
                </span>
              </div>
            )}
            {subject?.directors.length ? (
              <p className='detail-directors mt-4 text-sm leading-7 text-gray-600 dark:text-gray-300'>
                导演：{subject.directors.join(' / ')}
              </p>
            ) : null}
            {subject?.actors.length ? (
              <p className='detail-cast mt-1 text-sm leading-7 text-gray-600 dark:text-gray-300'>
                主演：{subject.actors.join(' / ')}
              </p>
            ) : null}
            {!hasEpisodes && (
              <Link
                href={playbackLink}
                className='mt-6 inline-flex items-center gap-2 rounded-xl bg-blue-600 px-7 py-3 font-semibold text-white transition-colors hover:bg-blue-700'
              >
                ▶ 立即播放
              </Link>
            )}
            <div className='mt-3 text-xs text-gray-500' aria-live='polite'>
              {noPlayableSource ? (
                <>
                  <span>暂未检测到可用片源，仍可尝试播放</span>
                  <button
                    onClick={() => setProbeRetry((value) => value + 1)}
                    className='ml-3 text-blue-600 hover:underline'
                  >
                    重新检测
                  </button>
                </>
              ) : prepared?.selected ? (
                <span>
                  {prepared.status === 'complete'
                    ? '测速完成，将使用最快片源'
                    : '已找到可播放片源，其余检测中'}
                  ：{prepared.selected.source_name}
                </span>
              ) : prepared?.status === 'error' ? (
                <>
                  <span>预检测暂未完成，可直接播放</span>
                  <button
                    onClick={() => setProbeRetry((value) => value + 1)}
                    className='ml-3 text-blue-600 hover:underline'
                  >
                    重新检测
                  </button>
                </>
              ) : (
                <span>
                  {prepared?.status === 'testing'
                    ? `正在测速 ${prepared.completed}/${prepared.sources.length}`
                    : '正在查找片源…'}
                  ，可直接进入播放
                </span>
              )}
            </div>
          </div>
        </section>
        <section className='glass-panel detail-section'>
          <h2 className='mb-4 text-xl font-semibold'>剧情简介</h2>
          {intro ? (
            <p className='whitespace-pre-line break-words text-sm leading-8 text-gray-600 dark:text-gray-300'>
              {intro}
            </p>
          ) : (
            <p className='text-sm text-gray-500'>
              {loading ? '正在加载影片资料…' : '暂无剧情简介，仍可进入播放。'}
            </p>
          )}
        </section>
        {hasEpisodes && episodeSource && (
          <section className='glass-panel detail-section' aria-label='剧集选集'>
            <h2 className='mb-3 text-sm font-semibold'>
              选集 · 共 {episodeSource.episodes.length} 集
            </h2>
            {episodeIndex > 0 && (
              <p className='mb-3 text-xs text-gray-500'>
                上次观看至第 {episodeIndex + 1} 集
              </p>
            )}
            <p className='mb-4 text-xs text-gray-500'>点击集数播放</p>
            <div className='grid grid-cols-[repeat(auto-fill,minmax(44px,1fr))] gap-2'>
              {episodeSource.episodes.map((_, index) => {
                const params = new URLSearchParams(playParams);
                params.set('episode', String(index + 1));
                // Retain discovered sources across episodes; measurements remain episode-specific.
                if (prepared?.selected) params.delete('prefer');
                else params.set('prefer', 'true');
                return (
                  <Link
                    key={index}
                    href={`/play?${params}`}
                    aria-label={`播放第 ${index + 1} 集`}
                    className={`flex min-h-[44px] items-center justify-center rounded-xl border px-2 py-2 text-center text-sm font-medium transition-colors ${
                      index === episodeIndex
                        ? 'border-green-500 bg-green-500/10 text-green-700 dark:text-green-400'
                        : 'border-gray-200 hover:border-green-500 dark:border-gray-700'
                    }`}
                  >
                    {index + 1}
                  </Link>
                );
              })}
            </div>
          </section>
        )}
        {error && (
          <p role='status' className='text-sm text-gray-500'>
            {error}{' '}
            <button
              onClick={() => setRetry((value) => value + 1)}
              className='text-blue-600 hover:underline'
            >
              重试
            </button>
          </p>
        )}
        {!loading && !subject && (
          <section>
            <p className='text-sm text-gray-500'>
              {candidates.length
                ? '请选择对应的豆瓣影片，查看评分、剧照和短评：'
                : !error
                ? '未找到准确匹配的豆瓣影片。'
                : ''}
            </p>
            <div className='mt-3 flex flex-wrap gap-2'>
              {candidates.map((item) => (
                <button
                  key={item.id}
                  onClick={() => setChosenId(item.id)}
                  className='rounded-lg border border-gray-300 px-3 py-2 text-sm hover:border-blue-500 dark:border-gray-600'
                >
                  {item.title}（{item.year || '年份未知'}）
                </button>
              ))}
            </div>
          </section>
        )}
        {subject && (
          <section className='glass-panel detail-section'>
            <div className='mb-4 flex items-center justify-between'>
              <h2 className='text-xl font-semibold'>剧照</h2>
              <a
                href={`https://movie.douban.com/subject/${subject.id}/photos?type=S`}
                target='_blank'
                rel='noopener noreferrer'
                className='text-sm text-blue-600 hover:underline'
              >
                豆瓣全部剧照 ↗
              </a>
            </div>
            {subject.photos.length ? (
              <div className='grid grid-cols-2 gap-3 md:grid-cols-3'>
                {subject.photos.map((photo, index) => (
                  <a
                    key={photo.id}
                    href={`https://movie.douban.com/photos/photo/${photo.id}/`}
                    target='_blank'
                    rel='noopener noreferrer'
                  >
                    <img
                      src={getBuiltinImageProxyUrl(photo.url) || ''}
                      alt={`${displayTitle}剧照 ${index + 1}`}
                      loading='lazy'
                      className='aspect-video w-full rounded-xl bg-gray-100 object-cover dark:bg-gray-800'
                    />
                  </a>
                ))}
              </div>
            ) : (
              <p className='text-sm text-gray-500'>
                {loadingPhotos
                  ? '正在加载剧照…'
                  : '暂未获取到剧照，可前往豆瓣查看。'}
              </p>
            )}
          </section>
        )}
        {subject && (
          <DoubanComments
            title={subject.title}
            year={subject.year}
            doubanId={subject.id}
            kind={subject.kind}
          />
        )}
      </div>
    </PageLayout>
  );
}
export default function DetailPage() {
  return (
    <Suspense
      fallback={<div className='p-8 text-gray-500'>正在加载影片详情…</div>}
    >
      <DetailPageClient />
    </Suspense>
  );
}
