# TV Mode Performance JS Override (`overrides/`)

Optional client-side JavaScript performance overrides for Jellyfin Web TV mode (`html.layout-tv`), paired with a read-only `nginx:alpine` sidecar config for serving and injecting `/web/tv-perf.js` safely without installing runtime JS-injector plugins.

> **Security note:** Always serve `tv-perf.js` as a read-only static file from your own server/reverse proxy (never from an external CDN or GitHub Pages URL) so client auth tokens cannot be exposed to third-party origins.

## What `tv-perf.js` Fixes
1. **Focus container & hidden-view scoping:** Adds `focuscontainer-x` to horizontal `.itemsContainer.scrollX` shelves, adds `focuscontainer-x focuscontainer-down` to active views, and filters hidden `.hide` / inactive `.pageTabContent` nodes out of `focusManager`'s `document.body.querySelectorAll` scan (cuts `#genresTab` `getBoundingClientRect()` calls from `342–486` down to `12` per keypress).
2. **Same-frame focus scroll:** Uses Jellyfin's official `data-scroll-mode-x="custom"` / `data-scroll-mode-y="custom"` seam to eliminate `focusScroll`'s `setTimeout(..., 0)` frame delay while preserving Jellyfin's exact centering math.
3. **Zero-reset double-press / key-hold smooth scroll:** Replaces both `focusScroll`'s 270ms `rAF` ease (which wrote a `0px` freeze frame on every restarted tap/hold) and `emby-scroller`'s `270ms ↔ 50ms` transition whipsaw with a single persistent exponential retargeting loop (`0` frozen frames on held arrow keys).
4. **Active-page `LazyLoader` unload guard:** Wraps `IntersectionObserver` (when loaded in `<head>` / `@run-at document-start`) to stop Jellyfin from unloading already-loaded posters while scrolling within the active page (`0` warm DOM mutations on `#moviesTab`) and flushes deferred elements on `viewhide` / tab switch so memory stays flat.

## Scope & Escape Hatch
- Strictly scoped to **TV mode (`html.layout-tv`)** — desktop and mobile web sessions are untouched.
- Per-browser kill-switch (no server restart required):
  ```js
  localStorage.setItem('jfPerfDisable', '1');
  location.reload();
  ```

## Deployment (Read-Only `nginx:alpine` Sidecar)
Mount `overrides/nginx.conf` and `overrides/tv-perf.js` read-only (`:ro`) into an `nginx:alpine` (`>= 1.27.3` for `upstream ... resolve`) container placed in front of Jellyswarrm (or Jellyfin, changing `server jellyswarrm:3000 resolve;` to `server jellyfin:8096 resolve;`):

```yaml
services:
  web-proxy:
    image: nginx:alpine
    ports:
      - "3001:3000"
    volumes:
      - ./web-override/nginx.conf:/etc/nginx/conf.d/default.conf:ro
      - ./web-override/tv-perf.js:/etc/nginx/web-override/tv-perf.js:ro
    depends_on:
      - jellyswarrm
    restart: unless-stopped
```

When updating `tv-perf.js`, bump `?v=1` in `nginx.conf` and reload Nginx without restarting the backend:
```bash
docker exec <proxy-container> nginx -s reload
```

## Private Local Testing (Userscript)
`overrides/tv-perf.js` includes a standard `// ==UserScript==` header (`@run-at document-start`). Replace `@match` with your server URL and paste into Tampermonkey / Violentmonkey to test privately in a single browser.
