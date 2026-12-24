/** @type {import('next').NextConfig} */
/* eslint-disable @typescript-eslint/no-var-requires */
const nextConfig = {
  output: 'standalone',
  eslint: {
    dirs: ['src'],
  },

  reactStrictMode: false,
  swcMinify: true,

  images: {
    unoptimized: true,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '**',
      },
      {
        protocol: 'http',
        hostname: '**',
      },
    ],
  },

  webpack(config) {
    config.resolve.fallback = {
      ...config.resolve.fallback,
      net: false,
      tls: false,
      crypto: false,
    };

    return config;
  },
};

const withPWA = require('next-pwa')({
  dest: 'public',
  disable: process.env.NODE_ENV === 'development',
  register: true,
  skipWaiting: true,
  // next-on-pages does not publish this internal Next.js build manifest.
  buildExcludes: [/app-build-manifest\.json$/],
  publicExcludes: ['!live/iptv.m3u'],
  runtimeCaching: [
    {
      // Native HLS (notably Safari) does not inherit the Hls.js no-store option.
      // Never persist signed tickets, rolling manifests or live media segments.
      urlPattern: ({ url }) =>
        (url.pathname === '/stream' && url.searchParams.has('token')) ||
        url.pathname === '/api/live/stream' ||
        /\.(?:m3u8|ts|m4s|aac)(?:$)/i.test(url.pathname),
      handler: 'NetworkOnly',
      method: 'GET',
    },
    {
      // A probe must never fall back to Service Worker media caches either.
      urlPattern: ({ request }) => request.cache === 'no-store',
      handler: 'NetworkOnly',
      method: 'GET',
    },
    {
      // Source edits must affect the next request, even on a slow connection.
      urlPattern: ({ url }) =>
        /^\/api\/(?:search(?:\/|$)|detail$|live$|sources(?:\/|$))/.test(
          url.pathname
        ),
      handler: 'NetworkOnly',
      method: 'GET',
      options: { fetchOptions: { cache: 'no-store' } },
    },
    ...require('next-pwa/cache'),
  ],
});

module.exports = withPWA(nextConfig);
