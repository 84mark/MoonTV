/** @jest-environment node */
import { Response } from 'next/dist/compiled/@edge-runtime/primitives';
import { ReadableStream } from 'stream/web';

import {
  groupSearchResults,
  readSearchList,
  sortSearchResults,
} from './search-list';
import type { SearchBatch } from './types';

const item = {
  id: '1',
  title: '三体',
  year: '2023',
  source: 'abc',
  source_name: 'ABC',
  poster: '',
  episodeCount: 30,
};
const page = { sourceIndex: 0, page: 1, results: [item] };
const headers = { 'Content-Type': 'application/x-ndjson; charset=utf-8' };
it('decodes split characters, multiple messages and a final line without newline', async () => {
  const data = new TextEncoder().encode(
    JSON.stringify(page) +
      '\n' +
      JSON.stringify(page) +
      '\n{"done":true,"limited":true}'
  );
  const input = new ReadableStream<Uint8Array>({
    start(controller) {
      const boundary = data.indexOf(0xe4) + 1;
      controller.enqueue(data.slice(0, boundary));
      controller.enqueue(data.slice(boundary));
      controller.close();
    },
  });
  const results: SearchBatch[] = [];
  const response = new Response(input as unknown as BodyInit, { headers });
  expect(await readSearchList(response, (b) => results.push(b))).toBe(true);
  expect(results).toEqual([page, page]);
});
it('reports truncation after a valid batch', async () => {
  const seen = jest.fn();
  await expect(
    readSearchList(new Response(JSON.stringify(page) + '\n', { headers }), seen)
  ).rejects.toThrow('中断');
  expect(seen).toHaveBeenCalledWith(page);
});
it('reads the previous JSON endpoint during a rolling deployment', async () => {
  const seen = jest.fn();
  await readSearchList(
    new Response(
      JSON.stringify({ results: [{ ...item, episodes: ['full-episode-url'] }] })
    ),
    seen
  );
  expect(seen.mock.calls[0][0].results[0]).toEqual({
    ...item,
    episodeCount: 1,
  });
});
it('deduplicates pages in source order, keeping remakes and films apart', () => {
  const sorted = sortSearchResults(
    [
      { sourceIndex: 1, page: 1, results: [{ ...item, source: 'def' }] },
      { ...page, page: 2, results: [{ ...item, poster: 'duplicate' }] },
      {
        ...page,
        results: [
          item,
          { ...item, id: '2', year: '2024' },
          { ...item, id: '3', episodeCount: 1 },
        ],
      },
    ],
    '三体'
  );
  expect(sorted).toHaveLength(4);
  expect(sorted[0].year).toBe('2024');
  const groups = groupSearchResults(sorted, '三体');
  expect(groups).toHaveLength(3);
  expect(groups.find(([, rows]) => rows.length === 2)?.[1][0]).toEqual(item);
});
