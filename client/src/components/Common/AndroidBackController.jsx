import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { minimizeAndroidApp } from '../../utils/nativeNavigation';

const EXIT_PROMPT_WINDOW_MS = 2200;

const isAuthRoute = (pathname = '') => pathname === '/login' || pathname === '/register';

/**
 * Intercepts Android hardware/gesture back events inside Capacitor so overlays close first,
 * sub-pages navigate back cleanly inside the app, and root screens require double-back to minimize.
 */
const AndroidBackController = () => {
  const { isAuthenticated } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const navigationType = useNavigationType();

  const currentRoute = `${location.pathname || '/'}${location.search || ''}`;
  const routeStackRef = useRef([currentRoute]);
  const ignoringNextUpdateRef = useRef(false);
  const lastExitAttemptRef = useRef(0);
  const exitTimerRef = useRef(null);
  const [exitHintVisible, setExitHintVisible] = useState(false);

  useEffect(() => {
    setExitHintVisible(false);
    lastExitAttemptRef.current = 0;

    if (ignoringNextUpdateRef.current) {
      ignoringNextUpdateRef.current = false;
      return;
    }

    if (isAuthenticated && isAuthRoute(location.pathname)) {
      return;
    }

    if (isAuthenticated && location.pathname === '/') {
      // Keep Home ('/') as root so pressing Back on Home never reopens previously closed rooms
      routeStackRef.current = [currentRoute];
      return;
    }

    const stack = routeStackRef.current;
    if (navigationType === 'REPLACE' || stack.length === 0) {
      if (stack.length > 0 && isAuthenticated && isAuthRoute(stack[stack.length - 1].split('?')[0])) {
        routeStackRef.current = [currentRoute];
      } else {
        routeStackRef.current = [...stack.slice(0, -1), currentRoute];
      }
      return;
    }

    if (navigationType === 'POP') {
      const idx = stack.lastIndexOf(currentRoute);
      routeStackRef.current = idx >= 0 ? stack.slice(0, idx + 1) : [currentRoute];
      return;
    }

    if (stack[stack.length - 1] !== currentRoute) {
      routeStackRef.current = [...stack, currentRoute];
    }
  }, [currentRoute, isAuthenticated, location.pathname, navigationType]);

  useEffect(() => {
    if (isAuthenticated) {
      const filtered = routeStackRef.current.filter((r) => !isAuthRoute(r.split('?')[0]));
      routeStackRef.current = filtered.length > 0 ? filtered : ['/'];
    }
  }, [isAuthenticated]);

  useEffect(() => {
    const clearExitHint = () => {
      if (exitTimerRef.current) {
        clearTimeout(exitTimerRef.current);
        exitTimerRef.current = null;
      }
      setExitHintVisible(false);
    };

    const handleAndroidBack = () => {
      const backEvent = new CustomEvent('chatterai:back', { cancelable: true });
      window.dispatchEvent(backEvent);
      if (backEvent.defaultPrevented) {
        return;
      }

      if (isAuthenticated && location.pathname !== '/') {
        const stack = routeStackRef.current;
        if (stack.length > 1) {
          stack.pop();
        }
        let target = stack[stack.length - 1] || '/';
        if (isAuthRoute(target.split('?')[0]) || target === currentRoute) {
          target = '/';
        }
        ignoringNextUpdateRef.current = true;
        navigate(target, { replace: true });
        return;
      }

      if (!isAuthenticated && location.pathname === '/register') {
        routeStackRef.current = ['/login'];
        ignoringNextUpdateRef.current = true;
        navigate('/login', { replace: true });
        return;
      }

      const now = Date.now();
      if (now - lastExitAttemptRef.current < EXIT_PROMPT_WINDOW_MS) {
        lastExitAttemptRef.current = 0;
        clearExitHint();
        minimizeAndroidApp();
        return;
      }

      lastExitAttemptRef.current = now;
      setExitHintVisible(true);
      if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
      exitTimerRef.current = setTimeout(() => {
        setExitHintVisible(false);
        exitTimerRef.current = null;
      }, EXIT_PROMPT_WINDOW_MS);
    };

    window.addEventListener('androidBackButton', handleAndroidBack);
    return () => {
      window.removeEventListener('androidBackButton', handleAndroidBack);
    };
  }, [currentRoute, isAuthenticated, location.pathname, navigate]);

  useEffect(() => {
    return () => {
      if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
    };
  }, []);

  if (!exitHintVisible) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-16 left-1/2 -translate-x-1/2 z-[120] px-4 py-2 rounded-full bg-slate-900/95 text-white text-xs font-medium shadow-xl border border-white/15 pointer-events-none select-none"
    >
      Press back again to exit
    </div>
  );
};

export default AndroidBackController;
