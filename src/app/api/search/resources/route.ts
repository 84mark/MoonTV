import { NextResponse } from 'next/server';

import {
  getAvailableApiSites,
  getCacheTime,
  getConfig,
  sourceCacheHeaders,
} from '@/lib/config';

export const runtime = 'edge';

// OrionTV 兼容接口
export async function GET() {
  try {
    const config = await getConfig();
    const apiSites = await getAvailableApiSites(config);
    const cacheTime = await getCacheTime(config);

    return NextResponse.json(apiSites, {
      headers: sourceCacheHeaders(cacheTime),
    });
  } catch (error) {
    return NextResponse.json({ error: '获取资源失败' }, { status: 500 });
  }
}
