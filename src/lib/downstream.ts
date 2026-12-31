import { API_CONFIG, ApiSite, getConfig } from '@/lib/config';
import { fetchSourceUrl, sourceApiUrl } from '@/lib/source-network';
import type { SearchBatch, SearchResult } from '@/lib/types';
import { cleanHtmlTags } from '@/lib/utils';

interface ApiSearchItem {
  vod_id: string;
  vod_name: string;
  vod_pic: string;
  vod_remarks?: string;
  vod_play_url?: string;
  vod_class?: string;
  vod_year?: string;
  vod_content?: string;
  vod_douban_id?: number;
  vod_lang?: string;
  vod_area?: string;
  type_name?: string;
}

function episodeLinks(value = '') {
  if (!value || typeof value !== 'string') return new Set<string>();
  const pattern = /\$(https?:\/\/[^"'\s#]+?\.m3u8(?:\?[^"'\s#]*)?)/g;
  let longest: string[] = [];
  for (const line of value.split('$$$')) {
    const links = line.match(pattern);
    if (links && links.length > longest.length) longest = links;
  }
  return new Set(longest);
}

function metadata(item: ApiSearchItem, site: ApiSite) {
  return {
    id: String(item.vod_id),
    title: item.vod_name.trim().replace(/\s+/g, ' '),
    poster: typeof item.vod_pic === 'string' ? item.vod_pic : '',
    source: site.key,
    source_name: site.name,
    year: item.vod_year
      ? String(item.vod_year).match(/\d{4}/)?.[0] || ''
      : 'unknown',
    type_name: typeof item.type_name === 'string' ? item.type_name : undefined,
    douban_id: item.vod_douban_id,
  };
}

function parseSearchItem(item: ApiSearchItem, site: ApiSite): SearchResult {
  const episodes = Array.from(episodeLinks(item.vod_play_url), (link) => {
    const url = link.substring(1);
    const end = url.indexOf('(');
    return end > 0 ? url.substring(0, end) : url;
  });
  return {
    ...metadata(item, site),
    episodes,
    class: item.vod_class,
    desc: cleanHtmlTags(
      typeof item.vod_content === 'string' ? item.vod_content : ''
    ),
    language: item.vod_lang,
    region: item.vod_area,
  };
}

async function fetchSourceData<T>(
  url: string,
  options: {
    headers: HeadersInit;
    timeout: number;
    signal?: AbortSignal;
    controller?: AbortController;
  },
  read: (response: Response) => Promise<T>
): Promise<T> {
  const { signal, headers, timeout } = options;
  if (signal?.aborted) throw new Error('Request cancelled');
  const controller = options.controller ?? new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, timeout);
  try {
    const response = await fetchSourceUrl(url, {
      headers,
      signal: controller.signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`片源请求失败: ${response.status}`);
    }
    // The same timeout also covers consuming the body after headers arrive.
    return await read(response);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

// Start the 20 built-in sources together without allowing all 80 follow-up
// pages to fire at once. Custom catalogs share the same per-query limit.
const PAGE_CONCURRENCY = 40;

interface SearchOptions {
  sites: ApiSite[];
  query: string;
  maxPages: number;
  signal?: AbortSignal;
  include?: (type: string) => boolean;
  onBatch?: (batch: SearchBatch) => void;
  onPageFailure?: () => void;
}

/** First pages have priority. All sources and later pages share one request budget. */
export async function searchCatalog({
  sites,
  query,
  maxPages,
  signal,
  include,
  onBatch,
  onPageFailure,
}: SearchOptions): Promise<SearchResult[]> {
  const queue = sites.map((_, sourceIndex) => ({ sourceIndex, page: 1 }));
  const pages: SearchResult[][][] = sites.map(() => []);
  let cursor = 0;
  // Use one listener for the whole search, regardless of the number of pages.
  const active = new Set<AbortController>();
  const cancelPages = () => active.forEach((controller) => controller.abort());

  async function load(
    sourceIndex: number,
    page: number,
    controller: AbortController
  ) {
    const site = sites[sourceIndex];
    const url = sourceApiUrl(site.api, {
      ac: 'videolist',
      wd: query,
      ...(page > 1 ? { pg: String(page) } : {}),
    });
    const data = await fetchSourceData(
      url,
      { controller, headers: API_CONFIG.search.headers, timeout: 8000 },
      (response) => response.json()
    );
    if (signal?.aborted) return;
    if (!Array.isArray(data?.list)) throw new Error('无效的片源搜索结果');
    if (!data.list.length) return;
    if (page === 1) {
      const count = Math.min(Number(data.pagecount) || 1, maxPages, 50);
      for (let next = 2; next <= count; next++)
        queue.push({ sourceIndex, page: next });
    }
    const items = (data.list as ApiSearchItem[]).filter(
      (item) =>
        item?.vod_id != null &&
        typeof item.vod_name === 'string' &&
        (!include || include(String(item.type_name || '')))
    );
    if (onBatch) {
      if (items.length)
        onBatch({
          sourceIndex,
          page,
          results: items.map((item) => ({
            ...metadata(item, site),
            episodeCount: episodeLinks(item.vod_play_url).size,
          })),
        });
    } else {
      pages[sourceIndex][page - 1] = items.map((item) =>
        parseSearchItem(item, site)
      );
    }
  }

  await new Promise<void>((resolve) => {
    function pump() {
      while (
        !signal?.aborted &&
        cursor < queue.length &&
        active.size < PAGE_CONCURRENCY
      ) {
        const { sourceIndex, page } = queue[cursor++];
        const controller = new AbortController();
        active.add(controller);
        void load(sourceIndex, page, controller)
          .catch(() => {
            // Keep the other pages, but avoid caching partial results.
            if (!signal?.aborted) onPageFailure?.();
          })
          .finally(() => {
            active.delete(controller);
            pump();
          });
      }
      if (!active.size) {
        signal?.removeEventListener('abort', cancelPages);
        resolve();
      }
    }
    signal?.addEventListener('abort', cancelPages, { once: true });
    pump();
  });
  // Compatibility clients expect configured source order followed by page order.
  return pages.flat(2);
}

export async function searchFromApi(
  apiSite: ApiSite,
  query: string,
  maxSearchPages?: number,
  signal?: AbortSignal
): Promise<SearchResult[]> {
  if (signal?.aborted) return [];
  const maxPages =
    maxSearchPages ?? (await getConfig()).SiteConfig.SearchDownstreamMaxPage;
  return searchCatalog({ sites: [apiSite], query, maxPages, signal });
}

// 匹配 m3u8 链接的正则
const M3U8_PATTERN = /(https?:\/\/[^"'\s]+?\.m3u8)/g;

export async function getDetailFromApi(
  apiSite: ApiSite,
  id: string,
  signal?: AbortSignal
): Promise<SearchResult> {
  if (apiSite.detail) {
    return handleSpecialSourceDetail(id, apiSite, signal);
  }

  const detailUrl = sourceApiUrl(apiSite.api, { ac: 'videolist', ids: id });

  const data = await fetchSourceData(
    detailUrl,
    { signal, headers: API_CONFIG.detail.headers, timeout: 10000 },
    (response) => response.json()
  );

  if (
    !data ||
    !data.list ||
    !Array.isArray(data.list) ||
    data.list.length === 0
  ) {
    throw new Error('获取到的详情内容无效');
  }

  const videoDetail = data.list[0];
  let episodes: string[] = [];

  // 处理播放源拆分
  if (videoDetail.vod_play_url) {
    const playSources = videoDetail.vod_play_url.split('$$$');
    if (playSources.length > 0) {
      const mainSource = playSources[0];
      const episodeList = mainSource.split('#');
      episodes = episodeList
        .map((ep: string) => {
          const parts = ep.split('$');
          return parts.length > 1 ? parts[1] : '';
        })
        .filter(
          (url: string) =>
            url && (url.startsWith('http://') || url.startsWith('https://'))
        );
    }
  }

  // 如果播放源为空，则尝试从内容中解析 m3u8
  if (episodes.length === 0 && videoDetail.vod_content) {
    const matches = videoDetail.vod_content.match(M3U8_PATTERN) || [];
    episodes = matches.map((link: string) => link.replace(/^\$/, ''));
  }

  return {
    id: id.toString(),
    title: videoDetail.vod_name,
    poster: videoDetail.vod_pic,
    episodes,
    source: apiSite.key,
    source_name: apiSite.name,
    class: videoDetail.vod_class,
    year: videoDetail.vod_year
      ? String(videoDetail.vod_year).match(/\d{4}/)?.[0] || ''
      : 'unknown',
    desc: cleanHtmlTags(videoDetail.vod_content),
    type_name: videoDetail.type_name,
    douban_id: videoDetail.vod_douban_id,
    language: videoDetail.vod_lang,
    region: videoDetail.vod_area,
  };
}

async function handleSpecialSourceDetail(
  id: string,
  apiSite: ApiSite,
  signal?: AbortSignal
): Promise<SearchResult> {
  const detailUrl = `${apiSite.detail}/index.php/vod/detail/id/${id}.html`;

  const html = await fetchSourceData(
    detailUrl,
    { signal, headers: API_CONFIG.detail.headers, timeout: 10000 },
    (response) => response.text()
  );
  let matches: string[] = [];

  if (apiSite.key === 'ffzy') {
    const ffzyPattern =
      /\$(https?:\/\/[^"'\s]+?\/\d{8}\/\d+_[a-f0-9]+\/index\.m3u8)/g;
    matches = html.match(ffzyPattern) || [];
  }

  if (matches.length === 0) {
    const generalPattern = /\$(https?:\/\/[^"'\s]+?\.m3u8)/g;
    matches = html.match(generalPattern) || [];
  }

  // 去重并清理链接前缀
  matches = Array.from(new Set(matches)).map((link: string) => {
    link = link.substring(1); // 去掉开头的 $
    const parenIndex = link.indexOf('(');
    return parenIndex > 0 ? link.substring(0, parenIndex) : link;
  });

  // 提取标题
  const titleMatch = html.match(/<h1[^>]*>([^<]+)<\/h1>/);
  const titleText = titleMatch ? titleMatch[1].trim() : '';

  // 提取描述
  const descMatch = html.match(
    /<div[^>]*class=["']sketch["'][^>]*>([\s\S]*?)<\/div>/
  );
  const descText = descMatch ? cleanHtmlTags(descMatch[1]) : '';

  // 提取封面
  const coverMatch = html.match(/(https?:\/\/[^"'\s]+?\.jpg)/g);
  const coverUrl = coverMatch ? coverMatch[0].trim() : '';

  // 提取年份
  const yearMatch = html.match(/>(\d{4})</);
  const yearText = yearMatch ? yearMatch[1] : 'unknown';

  return {
    id,
    title: titleText,
    poster: coverUrl,
    episodes: matches,
    source: apiSite.key,
    source_name: apiSite.name,
    class: '',
    year: yearText,
    desc: descText,
    type_name: '',
    douban_id: 0,
  };
}
