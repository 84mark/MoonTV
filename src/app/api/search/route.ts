import { NextResponse } from 'next/server';

import { getCacheTime, getConfig, sourceCacheHeaders } from '@/lib/config';
import { searchCatalog } from '@/lib/downstream';
import type { SearchBatch } from '@/lib/types';
import { yellowWords } from '@/lib/yellow';

export const runtime = 'edge';

// Two downstream timeouts, including time spent waiting for a free slot.
const SEARCH_TIMEOUT = 16000;

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const query = params.get('q')?.trim() || '';
  const config = await getConfig();
  const headers = sourceCacheHeaders(await getCacheTime(config));
  if (!query) return NextResponse.json({ results: [] }, { headers });

  const sites = config.SourceConfig.filter((site) => !site.disabled);
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (request.signal.aborted) abort();
  else request.signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, SEARCH_TIMEOUT);
  const cleanup = () => {
    clearTimeout(timer);
    request.signal.removeEventListener('abort', abort);
  };
  let pageFailed = false;
  const incomplete = () => controller.signal.aborted || pageFailed;
  const search = (onBatch?: (batch: SearchBatch) => void) =>
    searchCatalog({
      sites,
      query,
      maxPages: config.SiteConfig.SearchDownstreamMaxPage,
      signal: controller.signal,
      include: config.SiteConfig.DisableYellowFilter
        ? undefined
        : (type) => !yellowWords.some((word) => type.includes(word)),
      onBatch,
      onPageFailure: () => {
        pageFailed = true;
      },
    });

  // Only the browser grid opts in. Never cache incremental or incomplete results.
  if (params.get('format') === 'stream') {
    const encoder = new TextEncoder();
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      async start(output) {
        const send = (
          value: SearchBatch | { done: true; limited: boolean }
        ) => {
          if (!cancelled)
            output.enqueue(encoder.encode(JSON.stringify(value) + '\n'));
        };
        try {
          await search(send);
          if (!cancelled) {
            send({ done: true, limited: incomplete() });
            output.close();
          }
        } finally {
          cleanup();
        }
      },
      cancel() {
        cancelled = true;
        abort();
        cleanup();
      },
    });
    return new Response(body, {
      headers: {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'private, no-store, no-transform',
        'X-Accel-Buffering': 'no',
      },
    });
  }

  try {
    const results = await search();
    return NextResponse.json(
      { results },
      {
        headers: incomplete() ? { 'Cache-Control': 'no-store' } : headers,
      }
    );
  } catch {
    return NextResponse.json({ error: '搜索失败' }, { status: 500 });
  } finally {
    cleanup();
  }
}
