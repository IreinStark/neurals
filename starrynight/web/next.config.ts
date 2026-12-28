import type { NextConfig } from "next";

const djangoUrl = (process.env.NEXT_PUBLIC_DJANGO_URL || "http://127.0.0.1:8000").replace(/\/$/, "");

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Django URLs end in "/"; keep them intact instead of redirecting to the slash-less form.
  skipTrailingSlashRedirect: true,
  experimental: {
    // The Django proxy below buffers request bodies and cuts them off at 10MB by default, which
    // truncates webcam/video uploads (Django resets the connection). Match Django's 100MB limit
    // (style_transfer/views.py MAX_UPLOAD_BYTES).
    middlewareClientMaxBodySize: "100mb",
  },
  // Same-origin proxy to Django so the browser never needs CORS for the v2 API or media.
  async rewrites() {
    return [
      // The designer's Neural Style Studio page (built into public/studio by scripts/build-studio.mjs).
      { source: "/", destination: "/studio/index.html" },
      // GP1 Django endpoints used by the Neural Style Studio page (auth, video jobs).
      { source: "/accounts/:path*/", destination: `${djangoUrl}/accounts/:path*/` },
      { source: "/style_transfer/:path*/", destination: `${djangoUrl}/style_transfer/:path*/` },
      // Order matters: the slash-terminated form must win so Django's trailing "/" is preserved.
      { source: "/api/v2/:path*/", destination: `${djangoUrl}/api/v2/:path*/` },
      { source: "/api/v2/:path*", destination: `${djangoUrl}/api/v2/:path*` },
      { source: "/media/:path*", destination: `${djangoUrl}/media/:path*` },
      // live WebRTC signalling (Django Channels WebSocket)
      { source: "/ws/live/", destination: `${djangoUrl}/ws/live/` },
      // public share links (Open Graph preview page → redirects into the studio)
      { source: "/s/:token/", destination: `${djangoUrl}/s/:token/` },
      { source: "/s/:token", destination: `${djangoUrl}/s/:token/` },
    ];
  },
  // The studio's screens live behind "#". People type or share the short form, so send them there.
  async redirects() {
    return [
      ...["image", "webcam", "video-upload", "gallery", "forgot"].map((screen) => ({
        source: `/${screen}`,
        destination: `/#/${screen}`,
        permanent: false,
      })),
      { source: "/video", destination: "/#/video-upload", permanent: false },
      { source: "/board", destination: "/boards", permanent: false },
    ];
  },
  async headers() {
    // Google Sign-In needs to talk to its popup and load its button in an iframe, so the studio page
    // can't be fully cross-origin isolated (that would only enable multi-threaded WASM).
    const signIn = [
      { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    ];
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // No other site may show this one in a frame (that could trick people into clicking things).
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'; base-uri 'self'; object-src 'none'" },
          { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" },
        ],
      },
      { source: "/", headers: signIn },
      { source: "/studio/:path*", headers: signIn },
      {
        // ONNX models are content-addressed by style id and large: cache hard.
        source: "/models/:file*",
        headers: [{ key: "Cache-Control", value: "public, max-age=604800, immutable" }],
      },
    ];
  },
};

export default nextConfig;
