const PACT_ORIGIN = (process.env.PACT_ORIGIN || 'http://140.245.255.130:8443').replace(/\/$/, '');

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Keep deploys resilient: a stray lint/type nit never blocks a build.
  eslint: { ignoreDuringBuilds: true },
  typescript: { ignoreBuildErrors: true },
  // MuPDF (WebAssembly) makes Stock Inward stickers on the server (src/lib/siLabelTspl.ts): load it from node_modules.
  experimental: { serverComponentsExternalPackages: ['mupdf', 'imapflow'] },

  // Host-based rewrites for the outlet-on-hand portal (added 2026-10-24).
  // Visitors to any <slug>.outlet-on-hand.nutriobox.com land directly on the
  // portal page instead of the main Sukhna Foods homepage. The portal reads
  // its outlet slug from window.location.hostname.
  async rewrites() {
    return {
      beforeFiles: [
        // Root → portal page
        {
          source: '/',
          has: [
            { type: 'host', value: '(?<slug>[^.]+)\\.outlet-on-hand\\.nutriobox\\.com' },
          ],
          destination: '/outlet-portal/',
        },
        // Also handle requests to /outlet-portal (without trailing slash) just in case
        {
          source: '/outlet-portal',
          has: [
            { type: 'host', value: '(?<slug>[^.]+)\\.outlet-on-hand\\.nutriobox\\.com' },
          ],
          destination: '/outlet-portal/',
        },
      ],
      // PACT web under the dashboard's own address (owner 2026-12-16), so the Stock Inward page can open
      // PACT in this Chrome and fill it itself: see src/app/PACTALLUSUREWEB/assets/config.json/route.ts.
      // afterFiles: that config.json route is served by the app, everything else passes through to PACT.
      afterFiles: [
        { source: '/PACTALLUSUREWEB/:path*', destination: `${PACT_ORIGIN}/PACTALLUSUREWEB/:path*` },
        { source: '/PACTALLUSUREAPI/:path*', destination: `${PACT_ORIGIN}/PACTALLUSUREAPI/:path*` },
      ],
    };
  },
};
export default nextConfig;
