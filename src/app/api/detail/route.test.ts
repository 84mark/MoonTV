/** @jest-environment node */
import { Request, Response } from 'next/dist/compiled/@edge-runtime/primitives';

import { getDetailFromApi, searchFromApi } from '@/lib/downstream';
import { readSourceSettings } from '@/lib/source-store';

jest.mock('@/lib/db', () => ({ getStorage: jest.fn() }));
jest.mock('@/lib/runtime', () => ({
  __esModule: true,
  default: { api_site: {}, cache_time: 300 },
}));
jest.mock('@/lib/source-store', () => ({
  getSourceDatabase: () => ({}),
  readSourceSettings: jest.fn(),
}));
jest.mock('@/lib/downstream', () => ({
  getDetailFromApi: jest.fn(),
  searchFromApi: jest.fn(),
}));

Object.assign(globalThis, { Request, Response });
const detail = jest.requireActual('./route').GET;
const resources = jest.requireActual('../search/resources/route').GET;
const searchOne = jest.requireActual('../search/one/route').GET;
const site = { key: 'demo', api: 'https://example.com', name: 'A' };
beforeEach(() => {
  jest.clearAllMocks();
  (readSourceSettings as jest.Mock).mockResolvedValue({ sources: [site] });
  (getDetailFromApi as jest.Mock).mockResolvedValue({ title: 'A' });
  (searchFromApi as jest.Mock).mockResolvedValue([{ title: 'A' }]);
});

it('uses one shared source snapshot per detail request and forwards cancellation', async () => {
  const req = new Request('https://app.test/api/detail?source=demo&id=1');
  const response = await detail(req);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(readSourceSettings).toHaveBeenCalledTimes(1);
  expect(getDetailFromApi).toHaveBeenCalledWith(site, '1', req.signal);
  (readSourceSettings as jest.Mock).mockResolvedValue({ sources: [] });
  expect((await detail(req)).status).toBe(400);
  expect(readSourceSettings).toHaveBeenCalledTimes(2);
});

it('reads the settings only once per compatibility endpoint', async () => {
  expect(await (await resources()).json()).toEqual([site]);
  expect(readSourceSettings).toHaveBeenCalledTimes(1);
  const req = new Request(
    'https://app.test/api/search/one?resourceId=demo&q=A'
  );
  expect((await searchOne(req)).status).toBe(200);
  expect(readSourceSettings).toHaveBeenCalledTimes(2);
  expect(searchFromApi).toHaveBeenCalledWith(
    site,
    'A',
    expect.any(Number),
    req.signal
  );
});
