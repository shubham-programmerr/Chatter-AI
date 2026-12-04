import { useEffect, useState } from 'react';

const getVisualViewportMetrics = () => {
  if (typeof window === 'undefined') {
    return { height: null, top: 0 };
  }
  const vv = window.visualViewport;
  if (vv) {
    return {
      height: Math.round(vv.height),
      top: Math.max(0, Math.round(vv.offsetTop))
    };
  }
  return {
    height: window.innerHeight,
    top: 0
  };
};

const applyLockedStyles = (el) => {
  const prev = {
    overflow: el.style.overflow,
    overscrollBehavior: el.style.overscrollBehavior,
    height: el.style.height
  };
  el.style.overflow = 'hidden';
  el.style.overscrollBehavior = 'none';
  el.style.height = '100%';
  return prev;
};

const restoreLockedStyles = (el, prev) => {
  if (!prev) return;
  el.style.overflow = prev.overflow;
  el.style.overscrollBehavior = prev.overscrollBehavior;
  el.style.height = prev.height;
};

/**
 * Tracks the visible mobile viewport (shrinking above virtual keyboards and emoji panels)
 * and locks document scroll + overscroll chaining so fixed chat headers and input bars
 * stay completely steady while swiping.
 */
const useVisualViewport = ({ lockBodyScroll = false } = {}) => {
  const [viewport, setViewport] = useState(getVisualViewportMetrics);

  useEffect(() => {
    let prevHtml = null;
    let prevBody = null;

    if (lockBodyScroll) {
      prevHtml = applyLockedStyles(document.documentElement);
      prevBody = applyLockedStyles(document.body);
    }

    const syncViewport = () => {
      if (lockBodyScroll && window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }
      const next = getVisualViewportMetrics();
      setViewport((prev) =>
        prev.height === next.height && prev.top === next.top ? prev : next
      );
    };

    syncViewport();
    const vv = window.visualViewport;
    window.addEventListener('resize', syncViewport);
    if (vv) {
      vv.addEventListener('resize', syncViewport);
      vv.addEventListener('scroll', syncViewport);
    }

    return () => {
      window.removeEventListener('resize', syncViewport);
      if (vv) {
        vv.removeEventListener('resize', syncViewport);
        vv.removeEventListener('scroll', syncViewport);
      }
      if (lockBodyScroll) {
        restoreLockedStyles(document.documentElement, prevHtml);
        restoreLockedStyles(document.body, prevBody);
      }
    };
  }, [lockBodyScroll]);

  return viewport;
};

export default useVisualViewport;
