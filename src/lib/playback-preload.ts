import { requestedEpisode } from './episode-progress';
import { kidsPlaybackMatches } from './kids-resources';
import { firstMeasuredSource, speedKBps } from './source-selection';
import type { SearchResult } from './types';
import type { VideoProbeResult } from './video-probe';
import { getVideoResolutionFromM3u8 } from './video-probe';

export interface PlaybackPreparationState {
  status: 'searching' | 'testing' | 'complete' | 'error';
  sources: SearchResult[];
  results: Map<string, VideoProbeResult>;
  firstSource: SearchResult | null;
  selected: SearchResult | null;
  completed: number;
  episodeIndex?: number;
}
export interface PlaybackPreparation {
  id: string;
  query: string;
  createdAt: number;
  detail: Promise<SearchResult | null>;
  search: Promise<SearchResult[] | null>;
  snapshot: PlaybackPreparationState;
  subscribe: (
    listener: (state: PlaybackPreparationState) => void
  ) => () => void;
}
interface StoredPreparation extends PlaybackPreparation {
  handoff: (signal: AbortSignal) => void;
}
const sessions = new Map<string, StoredPreparation>();
let sequence = 0;
const key = (source: SearchResult) => `${source.source}-${source.id}`;
const normalized = (title: string) => title.replaceAll(' ', '').toLowerCase();

// Both pages need the same two requests. Keep the promises with the handoff
// instead of caching source URLs across unrelated visits or settings changes.
export async function loadPlaybackDetail(
  params: URLSearchParams,
  signal: AbortSignal
): Promise<SearchResult | null> {
  const source = params.get('source');
  const id = params.get('id');
  if (!source || !id) return null;
  try {
    const response = await fetch(
      `/api/detail?${new URLSearchParams({ source, id })}`,
      { cache: 'no-store', signal }
    );
    if (!response.ok) return null;
    const detail: SearchResult = await response.json();
    return detail &&
      typeof detail.title === 'string' &&
      kidsPlaybackMatches(params, detail)
      ? detail
      : null;
  } catch {
    return null;
  }
}

export async function searchPlaybackSources(
  params: URLSearchParams,
  signal: AbortSignal
): Promise<SearchResult[] | null> {
  const title = params.get('title') || '';
  const search = (params.get('stitle') || title).trim();
  if (!search) return [];
  const year = params.get('year');
  const type = params.get('stype');
  const target = normalized(title);
  try {
    const response = await fetch(
      `/api/search?q=${encodeURIComponent(search)}`,
      {
        cache: 'no-store',
        signal,
      }
    );
    if (!response.ok) return null;
    const data = await response.json();
    if (!Array.isArray(data.results)) return null;
    return (data.results as SearchResult[]).filter(
      (source) =>
        typeof source?.title === 'string' &&
        Array.isArray(source.episodes) &&
        source.episodes.length > 0 &&
        (params.get('kids_id')
          ? kidsPlaybackMatches(params, source)
          : normalized(source.title) === target) &&
        (!year || source.year === year) &&
        (!type ||
          (type === 'movie'
            ? source.episodes.length === 1
            : source.episodes.length > 1))
    );
  } catch {
    return null;
  }
}

export function getPreparedPlayback(
  id: string | null,
  playback?: { params: URLSearchParams; signal: AbortSignal }
): PlaybackPreparation | null {
  const session = id ? sessions.get(id) : undefined;
  if (!session || Date.now() - session.createdAt > 5 * 60 * 1000) {
    if (id) sessions.delete(id);
    return null;
  }
  if (playback && session.snapshot.status === 'searching') {
    const original = new URLSearchParams(session.query);
    // The episode and Douban selection may change between the two routes.
    const fields = [
      'source',
      'id',
      'title',
      'year',
      'stitle',
      'stype',
      'kids_id',
      'kids_language',
    ];
    if (fields.some((name) => original.get(name) !== playback.params.get(name)))
      return null;
    session.handoff(playback.signal);
  }
  return session;
}

export function preparePlayback(
  query: string,
  force = false
): PlaybackPreparation {
  const params = new URLSearchParams(query);
  const controller = new AbortController();
  const episodeIndex = requestedEpisode(params);
  const listeners = new Set<(state: PlaybackPreparationState) => void>();
  const players = new Set<AbortSignal>();
  function abortIfUnused() {
    if (listeners.size || players.size) return;
    controller.abort();
    if (session.snapshot.status === 'searching') sessions.delete(session.id);
  }
  const session: StoredPreparation = {
    id: `${Date.now().toString(36)}-${++sequence}`,
    query,
    createdAt: Date.now(),
    search: searchPlaybackSources(params, controller.signal),
    detail: loadPlaybackDetail(params, controller.signal),
    snapshot: {
      episodeIndex,
      status: 'searching',
      sources: [],
      results: new Map(),
      firstSource: null,
      selected: null,
      completed: 0,
    },
    handoff(signal) {
      players.add(signal);
      signal.addEventListener(
        'abort',
        () => {
          players.delete(signal);
          abortIfUnused();
        },
        { once: true }
      );
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        // The detail effect can be cleaned up just before the play effect
        // subscribes in the same navigation. Let that handoff finish first.
        if (!listeners.size) setTimeout(abortIfUnused, 0);
      };
    },
  };
  while (sessions.size >= 8)
    sessions.delete(sessions.keys().next().value as string);
  sessions.set(session.id, session);
  const publish = (state: PlaybackPreparationState) => {
    session.snapshot = state;
    listeners.forEach((listener) => listener(state));
  };
  void (async () => {
    const matches = await session.search;
    if (controller.signal.aborted) return;
    let sources = matches ? [...matches] : [];
    let failed = !matches;
    const sourceCode = params.get('source');
    const sourceId = params.get('id');
    if (
      sourceCode &&
      sourceId &&
      !sources.some(
        (source) => source.source === sourceCode && source.id === sourceId
      )
    ) {
      const source = await session.detail;
      if (controller.signal.aborted) return;
      if (source && Array.isArray(source.episodes) && source.episodes.length)
        sources.push(source);
      else failed = true;
    }
    sources = Array.from(
      new Map(sources.map((source) => [key(source), source])).values()
    );
    // On an early click the player already handles measurements for the
    // clicked episode. Do not enqueue the old episode and its successor.
    const handedOff = players.size > 0 && !listeners.size;
    publish({
      ...session.snapshot,
      sources,
      status:
        sources.length && !handedOff
          ? 'testing'
          : !sources.length && failed
          ? 'error'
          : 'complete',
    });
    if (!sources.length || handedOff) return;
    await firstMeasuredSource(
      sources,
      (url) => getVideoResolutionFromM3u8(url, { force }),
      (source, result) => {
        const previous = session.snapshot;
        const results = new Map(previous.results).set(key(source), result);
        const firstSource =
          previous.firstSource ||
          (speedKBps(result.loadSpeed) > 0 ? source : null);
        const complete = results.size === sources.length;
        let selected = firstSource;
        if (complete) {
          let bestSpeed = 0;
          for (const item of sources) {
            const speed = speedKBps(results.get(key(item))?.loadSpeed);
            if (speed > bestSpeed) {
              bestSpeed = speed;
              selected = item;
            }
          }
        }
        publish({
          episodeIndex,
          status: complete ? 'complete' : 'testing',
          sources,
          results,
          firstSource,
          selected,
          completed: results.size,
        });
      },
      episodeIndex
    );
  })().catch(() => publish({ ...session.snapshot, status: 'error' }));
  return session;
}
