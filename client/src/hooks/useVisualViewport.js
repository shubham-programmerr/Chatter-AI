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

/**
 * Tracks the visible mobile viewport (shrinking above virtual keyboards and emoji panels)
 * and optionally locks body scroll so fixed chat headers and input bars never slide out of view.
 */
const useVisualViewport = ({ lockBodyScroll = false } = {}) => {
  const [viewport, setViewport] = useState(getVisualViewportMetrics);

  useEffect(() => {
    let prevHtmlOverflow;
    let prevBodyOverflow;

    if (lockBodyScroll) {
      prevHtmlOverflow = document.documentElement.style.overflow;
      prevBodyOverflow = document.body.style.overflow;
      document.documentElement.style.overflow = 'hidden';
      document.body.style.overflow = 'hidden';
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
        document.documentElement.style.overflow = prevHtmlOverflow;
        document.body.style.overflow = prevBodyOverflow;
      }
    };
  }, [lockBodyScroll]);

  return viewport;
};

export default useVisualViewport;
