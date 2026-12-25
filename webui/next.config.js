/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  output: 'standalone',

  // This is an admin panel for a service on someone's home network. The
  // defaults matter more than usual because it is often reachable without
  // authentication.
  async headers() {
    return [
      {
        // Every answer, /api/ included.
        source: '/:path*',
        headers: [
          // Nothing here should ever be framed — clickjacking a "delete
          // playlist" button is the obvious attack.
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-DNS-Prefetch-Control', value: 'off' },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
          },
        ],
      },
      {
        // Every answer outside /api/: pages, the not-found page under any
        // path, and static files with them. An /api/ answer is JSON, never a
        // document, and is read again every few seconds: the policy would add
        // its length to each one. Static files are not left out: Next answers
        // a request to one that is not a GET or HEAD with its 405 page, which
        // is a document, and a document must not go out without the policy.
        source: '/((?!api/).*)',
        headers: [
          {
            // Next needs inline styles and, in dev, eval. The only external
            // origins contacted at runtime are Apple's sign-in script and the
            // music services' image hosts, for cover art (see
            // lib/bridge/artwork.ts). Everything else is locked to self.
            key: 'Content-Security-Policy',
            value: [
              "default-src 'self'",
              "script-src 'self' https://js-cdn.music.apple.com 'unsafe-inline'" +
                (process.env.NODE_ENV === 'production' ? '' : " 'unsafe-eval'"),
              "style-src 'self' 'unsafe-inline'",
              "img-src 'self' data: blob: https://*.mzstatic.com https://i.ytimg.com https://*.ggpht.com https://*.googleusercontent.com",
              "font-src 'self' data:",
              "connect-src 'self' https://*.music.apple.com https://*.itunes.apple.com",
              'frame-src https://*.music.apple.com https://*.apple.com',
              "frame-ancestors 'none'",
              "base-uri 'self'",
              "form-action 'self'",
              "object-src 'none'",
            ].join('; '),
          },
        ],
      },
      {
        // The download login never loads MusicKit or contacts any other origin.
        source: '/account',
        headers: [
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
          {
            key: 'Content-Security-Policy',
            value: [
              "default-src 'self'",
              "script-src 'self' 'unsafe-inline'" +
                (process.env.NODE_ENV === 'production' ? '' : " 'unsafe-eval'"),
              "style-src 'self' 'unsafe-inline'",
              "img-src 'self' data:",
              "connect-src 'self'",
              "frame-src 'none'",
              "frame-ancestors 'none'",
              "base-uri 'none'",
              "form-action 'none'",
              "object-src 'none'",
            ].join('; '),
          },
        ],
      },
    ]
  },
}

export default nextConfig
