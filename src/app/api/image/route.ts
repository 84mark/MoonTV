import { getDoubanImageUrl } from '@/lib/image-proxy';

export const runtime = 'edge';

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/gif',
]);

function failure(status: number) {
  return new Response(null, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

// Return the validated bytes without copying the entire poster into a Blob.
// Pop in wire order so consumed chunks can be released immediately.
function imageBody(chunks: Uint8Array[]) {
  chunks.reverse();
  return new ReadableStream<Uint8Array>({
    pull(output) {
      const chunk = chunks.pop();
      if (chunk) output.enqueue(chunk);
      if (!chunks.length) output.close();
    },
    cancel() {
      chunks.length = 0;
    },
  });
}

export async function GET(request: Request): Promise<Response> {
  let target = getDoubanImageUrl(
    new URL(request.url).searchParams.get('url') || ''
  );
  if (!target) return failure(400);
  if (request.signal.aborted) return failure(499);

  const controller = new AbortController();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const abort = () => {
    controller.abort();
    void reader?.cancel().catch(() => undefined);
  };
  const interrupted = () => failure(request.signal.aborted ? 499 : 504);
  request.signal.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, 10000);
  try {
    // Validate every redirect before issuing a new request. Never forward the
    // visitor's Cookie, Authorization, Origin, or custom-domain Referer.
    for (let redirects = 0; redirects <= 3; redirects++) {
      const upstream: Response = await fetch(target.href, {
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          Referer: 'https://movie.douban.com/',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
          Accept: 'image/avif,image/webp,image/*;q=0.8',
        },
      });

      if (controller.signal.aborted) {
        await upstream.body?.cancel();
        return interrupted();
      }
      if ([301, 302, 303, 307, 308].includes(upstream.status)) {
        const location: string | null = upstream.headers.get('Location');
        await upstream.body?.cancel();
        target = location
          ? getDoubanImageUrl(new URL(location, target).href)
          : null;
        if (!target) return failure(502);
        continue;
      }

      const contentType = (upstream.headers.get('Content-Type') || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      if (!upstream.ok || !IMAGE_TYPES.has(contentType) || !upstream.body) {
        await upstream.body?.cancel();
        return failure(502);
      }
      if (Number(upstream.headers.get('Content-Length')) > MAX_IMAGE_BYTES) {
        await upstream.body.cancel();
        return failure(502);
      }

      // A declared length may be absent, inaccurate or describe compressed
      // bytes. Check the entire decoded body before sending a cacheable 200.
      reader = upstream.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (controller.signal.aborted) return interrupted();
        if (done) break;
        if (!value.byteLength) continue;
        size += value.byteLength;
        if (size > MAX_IMAGE_BYTES) {
          await reader.cancel();
          return failure(502);
        }
        chunks.push(value);
      }
      if (!size) return failure(502);

      return new Response(imageBody(chunks), {
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(size),
          'Cache-Control': 'public, max-age=86400, s-maxage=604800',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    return failure(502);
  } catch {
    return controller.signal.aborted ? interrupted() : failure(502);
  } finally {
    clearTimeout(timeout);
    request.signal.removeEventListener('abort', abort);
    reader?.releaseLock();
  }
}
