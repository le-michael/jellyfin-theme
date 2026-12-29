// ==UserScript==
// @name         Jellyfin TV Mode Performance Overrides
// @namespace    https://github.com/le-michael/jellyfin-theme
// @version      0.1.0
// @description  Fixes TV mode focus scanning, same-frame scroll, key-hold animation resets, and active-page lazy-loader churn.
// @match        https://your-jellyfin-server.example/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(() => {
  'use strict';

  // Kill-switch for debugging or per-browser opt-out:
  //   localStorage.setItem('jfPerfDisable', '1')
  try {
    if (window.__jfTvPerfInstalled || localStorage.getItem('jfPerfDisable') === '1') return;
  } catch (_) {
    if (window.__jfTvPerfInstalled) return;
  }
  window.__jfTvPerfInstalled = true;

  const isTvMode = () => document.documentElement.classList.contains('layout-tv');

  function isInHiddenView(el) {
    for (let p = el; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const cl = p.classList;
      if (cl.contains('hide')) return true;
      if (cl.contains('pageTabContent') && !cl.contains('is-active')) return true;
    }
    return false;
  }

  // ===========================================================================
  // 1) Active-Page LazyLoader Unload Guard + Zero-Leak View-Hide Cleanup
  //    (Requires document-start / <head> execution to catch initial page load;
  //     post-boot still catches all subsequently rendered tabs/views.)
  // ===========================================================================
  const NativeIO = window.IntersectionObserver;
  const deferredLazy = new Set();

  function unloadLazyEl(el) {
    if (!el || !el.isConnected || el.hasAttribute('data-src')) return;
    const prev = el.previousSibling;
    if (prev && prev.tagName === 'CANVAS') prev.classList.remove('lazy-hidden');
    el.parentNode?.querySelector('.cardPadder')?.classList.remove('lazy-hidden-children');

    let url = '';
    if (el.tagName !== 'IMG') {
      const bg = el.style.backgroundImage;
      if (!bg || bg === 'none' || !bg.startsWith('url(')) return;
      url = bg.slice(4, -1).replace(/["']/g, '');
      el.style.backgroundImage = 'none';
    } else {
      url = el.getAttribute('src') || '';
      if (!url) return;
      el.setAttribute('src', '');
    }
    el.setAttribute('data-src', url);
    el.classList.remove('lazy-image-fadein-fast', 'lazy-image-fadein');
    el.classList.add('lazy-hidden');
  }

  function flushHiddenLazy() {
    for (const el of deferredLazy) {
      if (!el.isConnected) {
        deferredLazy.delete(el);
      } else if (isInHiddenView(el)) {
        unloadLazyEl(el);
        deferredLazy.delete(el);
      }
    }
    // Sweep any mid-flight images that finished decoding right after viewhide
    document
      .querySelectorAll('.mainAnimatedPage.hide .lazy:not([data-src]), .pageTabContent:not(.is-active) .lazy:not([data-src])')
      .forEach(unloadLazyEl);
  }

  if (typeof NativeIO === 'function') {
    window.IntersectionObserver = function (callback, options) {
      if (options && options.rootMargin === '50%' && options.threshold === 0 && !options.root) {
        const wrappedCb = function (entries, observer) {
          if (!isTvMode()) {
            callback.call(this, entries, observer);
            return;
          }
          const filtered = [];
          for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            const el = entry.target;
            if (entry.isIntersecting) {
              deferredLazy.delete(el);
              filtered.push(entry);
            } else if (el && el.isConnected) {
              if (isInHiddenView(el)) {
                deferredLazy.delete(el);
                filtered.push(entry);
              } else if (!el.hasAttribute('data-src')) {
                deferredLazy.add(el);
              }
            }
          }
          if (filtered.length) callback.call(this, filtered, observer);
        };
        return new NativeIO(wrappedCb, options);
      }
      return new NativeIO(callback, options);
    };
    window.IntersectionObserver.prototype = NativeIO.prototype;
  }

  // ===========================================================================
  // 2) Focus Container Scoping + Same-Frame Scroll + Zero-Reset Key-Hold Fix
  //    (Works cleanly both pre-boot and post-boot.)
  // ===========================================================================
  function initDomOverrides() {
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', initDomOverrides, { once: true });
      return;
    }

    // 2a) Filter hidden cached pages/tabs out of focusManager's body.querySelectorAll
    const origQSA = Element.prototype.querySelectorAll;
    Element.prototype.querySelectorAll = function (sel) {
      const res = origQSA.call(this, sel);
      if (
        this === document.body &&
        isTvMode() &&
        typeof sel === 'string' &&
        sel.endsWith(',.focusable') &&
        sel.includes('not([type="range"])')
      ) {
        const out = [];
        for (let i = 0; i < res.length; i++) {
          if (!isInHiddenView(res[i])) out.push(res[i]);
        }
        return out;
      }
      return res;
    };

    // 2b) Persistent exponential retargetable smoother (eliminates 0px freeze frames
    //     on rapid double-press/key-hold in both native scrollers and emby-scroller)
    const TAU_MS = 42;
    const smoothAnims = new Map();
    const embyAnims = new Map();
    let rafId = 0;

    function tickAnims(now) {
      rafId = 0;
      let active = false;

      for (const [scroller, st] of smoothAnims) {
        const dt = Math.min(40, Math.max(4, now - st.lastTs));
        st.lastTs = now;
        const alpha = 1 - Math.exp(-dt / TAU_MS);
        let doneX = true;
        let doneY = true;
        if (st.hasX) {
          const dx = st.targetX - st.curX;
          if (Math.abs(dx) <= 0.75) {
            st.curX = st.targetX;
            st.hasX = false;
          } else {
            st.curX += dx * alpha;
            doneX = false;
          }
        }
        if (st.hasY) {
          const dy = st.targetY - st.curY;
          if (Math.abs(dy) <= 0.75) {
            st.curY = st.targetY;
            st.hasY = false;
          } else {
            st.curY += dy * alpha;
            doneY = false;
          }
        }
        const opts = { behavior: 'instant' };
        if (st.writeX) opts.left = Math.round(st.curX);
        if (st.writeY) opts.top = Math.round(st.curY);
        scroller.scrollTo(opts);
        if (!doneX || !doneY) active = true;
        else smoothAnims.delete(scroller);
      }

      for (const [slider, st] of embyAnims) {
        if (!slider.isConnected) {
          embyAnims.delete(slider);
          continue;
        }
        const dt = Math.min(40, Math.max(4, now - st.lastTs));
        st.lastTs = now;
        const alpha = 1 - Math.exp(-dt / TAU_MS);
        const diff = st.target - st.cur;
        if (Math.abs(diff) <= 0.5) {
          st.cur = st.target;
          slider.style.transition = 'none';
          slider.style.transform = `${st.fn}(${Math.round(st.cur)}px)`;
          embyAnims.delete(slider);
        } else {
          st.cur += diff * alpha;
          slider.style.transition = 'none';
          slider.style.transform = `${st.fn}(${st.cur.toFixed(1)}px)`;
          active = true;
        }
      }

      if (active) rafId = requestAnimationFrame(tickAnims);
    }

    const ensureRaf = () => {
      if (!rafId) rafId = requestAnimationFrame(tickAnims);
    };

    function patchEmbyScroller(el) {
      if (!el || el.__jfScrollerPatched || !isTvMode()) return;
      const scroller = el.scroller;
      if (!scroller || typeof scroller.slideTo !== 'function') return;
      if (scroller.getScrollEventName?.() !== 'scrollanimate') return;
      const slider = scroller.getScrollSlider?.();
      if (!slider) return;

      el.__jfScrollerPatched = true;
      const origSlideTo = scroller.slideTo.bind(scroller);
      const isHoriz = scroller.options ? scroller.options.horizontal !== false : true;
      const fn = isHoriz ? 'translateX' : 'translateY';

      const readLive = () => {
        const st = embyAnims.get(slider);
        if (st) return st.cur;
        const m = getComputedStyle(slider).transform?.match(/matrix\(([^)]+)\)/);
        return m ? parseFloat(m[1].split(',')[isHoriz ? 4 : 5]) || 0 : 0;
      };

      scroller.slideTo = function (dest, immediate, posInfo) {
        if (!isTvMode()) {
          return origSlideTo(dest, immediate, posInfo);
        }
        const prev = readLive();
        origSlideTo(dest, true, posInfo); // reuse exact Jellyfin bounds/RTL math
        const match = (slider.style.transform || '').match(/translate[XY]\((-?[\d.]+)px\)/);
        if (!match) return;
        const target = parseFloat(match[1]);

        if (immediate) {
          embyAnims.delete(slider);
          slider.style.transition = 'none';
          slider.style.transform = `${fn}(${Math.round(target)}px)`;
          return;
        }

        const now = performance.now();
        let st = embyAnims.get(slider);
        const isNew = !st;
        if (!st) {
          st = { fn, cur: prev, target, lastTs: now };
          embyAnims.set(slider, st);
        } else {
          st.target = target;
        }

        if (Math.abs(st.target - st.cur) <= 0.5) {
          slider.style.transition = 'none';
          slider.style.transform = `${fn}(${Math.round(st.target)}px)`;
          embyAnims.delete(slider);
          return;
        }

        if (isNew) {
          st.cur += (st.target - st.cur) * (1 - Math.exp(-10 / TAU_MS));
          st.lastTs = now;
        }
        slider.style.transition = 'none';
        slider.style.transform = `${fn}(${st.cur.toFixed(1)}px)`;
        ensureRaf();
      };
    }

    // Opt out of Jellyfin's setTimeout(0) focusScroll cleanly via its official DOM seam
    // (Jellyfin only attaches focusScroll in TV mode, so these attributes are inert on desktop)
    document.body.setAttribute('data-scroll-mode-x', 'custom');
    document.body.setAttribute('data-scroll-mode-y', 'custom');
    document.body.setAttribute('data-jf-fast-scroll', '1');

    function enhanceSubtree(root) {
      if (!root || root.nodeType !== 1 || !isTvMode()) return;

      const shelves = root.matches?.('.itemsContainer.scrollX')
        ? [root, ...root.querySelectorAll('.itemsContainer.scrollX')]
        : root.querySelectorAll('.itemsContainer.scrollX');
      for (const s of shelves) {
        s.classList.add('focuscontainer-x');
        if (s.getAttribute('data-scroll-mode-x') !== 'custom') {
          s.setAttribute('data-scroll-mode-x', 'custom');
          s.setAttribute('data-jf-fast-scroll', '1');
        }
      }

      const views = root.matches?.('.pageTabContent, .mainAnimatedPage')
        ? [root, ...root.querySelectorAll('.pageTabContent, .mainAnimatedPage')]
        : root.querySelectorAll('.pageTabContent, .mainAnimatedPage');
      for (const v of views) {
        v.classList.add('focuscontainer-x', 'focuscontainer-down');
      }

      const embyScrollers = root.matches?.('.emby-scroller')
        ? [root, ...root.querySelectorAll('.emby-scroller')]
        : root.querySelectorAll('.emby-scroller');
      for (const sc of embyScrollers) {
        if (sc.scroller) patchEmbyScroller(sc);
        else queueMicrotask(() => patchEmbyScroller(sc));
      }
    }

    enhanceSubtree(document.body);

    let flushTimer = 0;
    const scheduleFlush = () => {
      if (!isTvMode()) return;
      flushHiddenLazy();
      clearTimeout(flushTimer);
      flushTimer = setTimeout(flushHiddenLazy, 500);
    };

    new MutationObserver((recs) => {
      if (!isTvMode()) return;
      let hiddenChanged = false;
      for (const r of recs) {
        if (r.type === 'childList') {
          for (const n of r.addedNodes) {
            if (n.nodeType === 1) enhanceSubtree(n);
          }
        } else if (
          r.type === 'attributes' &&
          (r.target.classList?.contains('mainAnimatedPage') || r.target.classList?.contains('pageTabContent'))
        ) {
          hiddenChanged = true;
        }
      }
      if (hiddenChanged) scheduleFlush();
    }).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
    });

    // Catch layout-tv class being added by Jellyfin after initial <head> boot
    new MutationObserver(() => {
      if (isTvMode()) enhanceSubtree(document.body);
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

    document.addEventListener('viewhide', scheduleFlush, true);

    const rootScroller = {
      isRoot: true,
      get scrollLeft() { return window.pageXOffset; },
      get scrollTop() { return window.pageYOffset; },
      get scrollWidth() { return Math.max(document.documentElement.scrollWidth, document.body.scrollWidth); },
      get scrollHeight() { return Math.max(document.documentElement.scrollHeight, document.body.scrollHeight); },
      get clientWidth() { return Math.min(document.documentElement.clientWidth, document.body.clientWidth); },
      get clientHeight() { return Math.min(document.documentElement.clientHeight, document.body.clientHeight); },
      getBoundingClientRect() { return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight }; },
      scrollTo(opts) { window.scrollTo(opts); },
    };

    const isExternalCustom = (el, attr) =>
      el.getAttribute(attr) === 'custom' && !el.hasAttribute('data-jf-fast-scroll');

    function findScroller(el, isY) {
      const styleProp = isY ? 'overflowY' : 'overflowX';
      const scrollProp = isY ? 'scrollHeight' : 'scrollWidth';
      const clientProp = isY ? 'clientHeight' : 'clientWidth';
      const modeAttr = isY ? 'data-scroll-mode-y' : 'data-scroll-mode-x';
      for (let p = el?.parentElement; p && p !== document.body; p = p.parentElement) {
        if (p.getAttribute(modeAttr) === 'custom') return p;
        const cs = getComputedStyle(p);
        if (cs.position === 'fixed') return p;
        const ov = cs[styleProp];
        if (ov === 'scroll' || (ov === 'auto' && p[scrollProp] > p[clientProp])) return p;
      }
      return rootScroller;
    }

    const clamp = (v, lo, hi) => (v <= lo ? lo : v >= hi ? hi : v);

    function calcTarget(scroller, elRect, isY, center) {
      const sRect = scroller.getBoundingClientRect();
      const scrollPos = isY ? scroller.scrollTop : scroller.scrollLeft;
      const scrollSize = isY ? scroller.scrollHeight : scroller.scrollWidth;
      const clientSize = isY ? scroller.clientHeight : scroller.clientWidth;
      const maxScroll = Math.max(0, scrollSize - clientSize);
      const pos = isY ? scrollPos + elRect.top - sRect.top : scrollPos + elRect.left - sRect.left;
      const size = isY ? elRect.height : elRect.width;
      let target;
      if (center) {
        target = pos + (size - clientSize) / 2;
      } else {
        const dStart = pos - scrollPos;
        const dEnd = scrollPos + clientSize - 1 - (pos + size - 1);
        target = scrollPos - (dStart < 0 && dStart < dEnd ? -dStart : dEnd < 0 ? dEnd : 0);
      }
      return clamp(Math.round(target), 0, maxScroll);
    }

    function setSmoothTarget(scroller, tx, ty) {
      const now = performance.now();
      let st = smoothAnims.get(scroller);
      const isNew = !st;
      if (!st) {
        st = {
          curX: scroller.scrollLeft,
          curY: scroller.scrollTop,
          targetX: scroller.scrollLeft,
          targetY: scroller.scrollTop,
          hasX: false,
          hasY: false,
          writeX: false,
          writeY: false,
          lastTs: now,
        };
        smoothAnims.set(scroller, st);
      }
      if (tx !== null) {
        st.targetX = tx;
        st.hasX = Math.abs(tx - st.curX) >= 0.75;
        st.writeX = true;
      }
      if (ty !== null) {
        st.targetY = ty;
        st.hasY = Math.abs(ty - st.curY) >= 0.75;
        st.writeY = true;
      }
      if (!st.hasX && !st.hasY) {
        smoothAnims.delete(scroller);
        return;
      }
      if (isNew) {
        const alpha0 = 1 - Math.exp(-10 / TAU_MS);
        const opts = { behavior: 'instant' };
        if (st.hasX) {
          st.curX += (st.targetX - st.curX) * alpha0;
          opts.left = Math.round(st.curX);
        }
        if (st.hasY) {
          st.curY += (st.targetY - st.curY) * alpha0;
          opts.top = Math.round(st.curY);
        }
        st.lastTs = now;
        scroller.scrollTo(opts);
      }
      ensureRaf();
    }

    window.addEventListener(
      'focusin',
      (e) => {
        if (!isTvMode()) return;
        const el = e.target;
        if (!el || el.nodeType !== 1) return;

        const emb = el.closest?.('.emby-scroller');
        if (emb && emb.scroller && !emb.__jfScrollerPatched) patchEmbyScroller(emb);

        const op = el.offsetParent;
        const isFixed = !!(op && (!op.offsetParent || getComputedStyle(op).position === 'fixed'));
        let sx = findScroller(el, false);
        let sy = findScroller(el, true);
        if (!sx.isRoot && isExternalCustom(sx, 'data-scroll-mode-x')) sx = null;
        if (!sy.isRoot && isExternalCustom(sy, 'data-scroll-mode-y')) sy = null;
        if (!sx && !sy) return;

        const elRect = el.getBoundingClientRect();
        const tx = sx ? calcTarget(sx, elRect, false, !isFixed) : null;
        let ty = sy ? calcTarget(sy, elRect, true, !isFixed) : null;
        if (sy && isFixed && elRect.bottom < 0) ty = 0;
        if (sy === rootScroller) {
          const hdr = document.querySelector('.headerTop');
          if (hdr && ty < hdr.clientHeight) ty = 0;
        }

        if (localStorage.getItem('enableSmoothScroll') === 'true') {
          if (sx === sy && sx) setSmoothTarget(sx, tx, ty);
          else {
            if (sx) setSmoothTarget(sx, tx, null);
            if (sy) setSmoothTarget(sy, null, ty);
          }
        } else {
          if (sx) smoothAnims.delete(sx);
          if (sy) smoothAnims.delete(sy);
          if (sx === sy && sx) {
            if (Math.abs(sx.scrollLeft - tx) >= 1 || Math.abs(sx.scrollTop - ty) >= 1) {
              sx.scrollTo({ left: tx, top: ty, behavior: 'instant' });
            }
          } else {
            if (sx && Math.abs(sx.scrollLeft - tx) >= 1) sx.scrollTo({ left: tx, behavior: 'instant' });
            if (sy && Math.abs(sy.scrollTop - ty) >= 1) sy.scrollTo({ top: ty, behavior: 'instant' });
          }
        }
      },
      { capture: true }
    );
  }

  initDomOverrides();
})();
