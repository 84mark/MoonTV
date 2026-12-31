import type { SearchBatch, SearchResult, SearchSummary } from './types';

/** Consume complete newline-delimited messages, including split UTF-8 characters. */
export async function readSearchList(
  response: Response,
  onBatch: (batch: SearchBatch) => void
): Promise<boolean> {
  if (!response.ok) throw new Error('搜索请求失败');
  if (
    !response.headers?.get('Content-Type')?.includes('application/x-ndjson')
  ) {
    // During a rolling deployment the previous API can still return full JSON.
    const { results } = await response.json();
    if (!Array.isArray(results)) throw new Error('无效的搜索结果');
    onBatch({
      sourceIndex: 0,
      page: 1,
      results: results.map(
        ({ episodes, desc: _desc, ...item }: SearchResult) => ({
          ...item,
          episodeCount: episodes.length,
        })
      ),
    });
    return false;
  }

  let limited: boolean | undefined;
  const receive = (line: string) => {
    if (!line.trim()) return;
    const data = JSON.parse(line);
    if (data.done === true) limited = !!data.limited;
    else if (Array.isArray(data.results)) onBatch(data);
    else throw new Error('无效的搜索结果');
  };
  const reader = response.body?.getReader?.();
  if (!reader) {
    (await response.text()).split('\n').forEach(receive);
  } else {
    let text = '';
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        text += decoder.decode(value, { stream: !done });
        const lines = text.split('\n');
        text = lines.pop() || '';
        lines.forEach(receive);
        if (done) break;
      }
      receive(text);
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      throw error;
    } finally {
      reader.releaseLock();
    }
  }
  if (limited === undefined) throw new Error('搜索连接中断');
  return limited;
}

export function sortSearchResults(batches: SearchBatch[], query: string) {
  const unique = new Map<string, SearchSummary>();
  // Arrival order must not change the preferred source or produce duplicate cards.
  batches.sort((a, b) => a.sourceIndex - b.sourceIndex || a.page - b.page);
  for (const batch of batches) {
    for (const item of batch.results) {
      const key = item.source + '+' + item.id;
      if (!unique.has(key)) unique.set(key, item);
    }
  }
  return Array.from(unique.values()).sort(
    (a, b) =>
      Number(b.title === query) - Number(a.title === query) ||
      (Number(b.year) || 0) - (Number(a.year) || 0) ||
      a.title.localeCompare(b.title)
  );
}

export function groupSearchResults(items: SearchSummary[], query: string) {
  const groups = new Map<string, SearchSummary[]>();
  const term = query.replaceAll(' ', '');
  for (const item of items) {
    const key = `${item.title.replaceAll(' ', '')}-${item.year || 'unknown'}-${
      item.episodeCount === 1 ? 'movie' : 'tv'
    }`;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return Array.from(groups.entries()).sort(
    ([ak, [a]], [bk, [b]]) =>
      Number(b.title.replaceAll(' ', '').includes(term)) -
        Number(a.title.replaceAll(' ', '').includes(term)) ||
      (Number(b.year) || 0) - (Number(a.year) || 0) ||
      ak.localeCompare(bk)
  );
}
