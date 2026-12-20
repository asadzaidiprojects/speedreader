import { defineConfig, type Plugin } from 'vite';

// Only our own files may load: no inline scripts or styles, no third parties,
// and no network requests at all (books are read from the user's disk).
// Added at build time only, because the dev server injects inline styles.
// GitHub Pages can't set response headers, so this goes in a meta tag.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "connect-src 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "form-action 'none'",
].join('; ');

function contentSecurityPolicy(): Plugin {
  return {
    name: 'content-security-policy',
    apply: 'build',
    transformIndexHtml: () => [
      {
        tag: 'meta',
        attrs: { 'http-equiv': 'Content-Security-Policy', content: CONTENT_SECURITY_POLICY },
        injectTo: 'head-prepend',
      },
    ],
  };
}

export default defineConfig({
  // Relative, so the same build works at any path (e.g. GitHub Pages' /speedreader/).
  base: './',
  build: {
    target: 'es2022',
  },
  plugins: [contentSecurityPolicy()],
});
