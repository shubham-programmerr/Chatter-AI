import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import chatterLogo from '../../assets/chatterai-logo.png';
import ChatterAiBrand from './ChatterAiBrand';
import { hideNativeStartupOverlay } from '../../utils/nativeNavigation';
import { isNativeAndroid } from '../../utils/capacitorPlatform';

const SLOW_HINT_MS = 3500;
const MAX_SPLASH_WAIT_MS = 25000;
const FADE_OUT_MS = 200;

/**
 * Coordinates the initial white ChatterAI starter loader.
 * On cold Capacitor Android launch, MainActivity renders the native loader immediately over WebView
 * so there is zero blank white gap; once Home data (or Login) is ready, we dismiss it directly.
 * On web browsers and fresh in-session logins, the React starter overlay renders identically.
 */
const AppStarterSplash = () => {
  const { isAuthenticated, loading } = useAuth();
  const location = useLocation();
  const nativeOverlayActiveOnBoot = isNativeAndroid();

  const [phase, setPhase] = useState(() => (nativeOverlayActiveOnBoot ? 'native' : 'visible'));
  const [homeReady, setHomeReady] = useState(() =>
    typeof window !== 'undefined' ? Boolean(window.__chatteraiHomeBootReady) : false
  );
  const [slowConnection, setSlowConnection] = useState(false);

  const wasAuthenticatedRef = useRef(isAuthenticated);
  const nativeOverlayConsumedRef = useRef(!nativeOverlayActiveOnBoot);
  const slowTimerRef = useRef(null);
  const maxWaitTimerRef = useRef(null);
  const fadeTimerRef = useRef(null);

  const clearCycleTimers = () => {
    if (slowTimerRef.current) clearTimeout(slowTimerRef.current);
    if (maxWaitTimerRef.current) clearTimeout(maxWaitTimerRef.current);
    if (fadeTimerRef.current) clearTimeout(fadeTimerRef.current);
  };

  const startCycleTimers = (targetPhase = 'visible') => {
    clearCycleTimers();
    setHomeReady(typeof window !== 'undefined' ? Boolean(window.__chatteraiHomeBootReady) : false);
    setSlowConnection(false);
    setPhase(targetPhase);

    slowTimerRef.current = setTimeout(() => {
      setSlowConnection(true);
    }, SLOW_HINT_MS);

    maxWaitTimerRef.current = setTimeout(() => {
      setHomeReady(true);
    }, MAX_SPLASH_WAIT_MS);
  };

  useEffect(() => {
    startCycleTimers(nativeOverlayActiveOnBoot ? 'native' : 'visible');

    const onHomeReady = () => {
      if (typeof window !== 'undefined') {
        window.__chatteraiHomeBootReady = true;
      }
      setHomeReady(true);
    };
    window.addEventListener('chatterai:home-ready', onHomeReady);

    return () => {
      window.removeEventListener('chatterai:home-ready', onHomeReady);
      clearCycleTimers();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    const prev = wasAuthenticatedRef.current;
    wasAuthenticatedRef.current = isAuthenticated;

    if (!isAuthenticated) {
      if (typeof window !== 'undefined') {
        window.__chatteraiHomeBootReady = false;
      }
      setHomeReady(false);
      return;
    }

    // Fresh login in an already running session uses the React loader cleanly once native boot overlay is gone
    if (!prev && isAuthenticated && nativeOverlayConsumedRef.current) {
      startCycleTimers('visible');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated]);

  useEffect(() => {
    if ((phase !== 'visible' && phase !== 'native') || loading) return;

    const waitingForHomeData = isAuthenticated && location.pathname === '/' && !homeReady;
    if (waitingForHomeData) return;

    if (phase === 'native') {
      nativeOverlayConsumedRef.current = true;
      const dismissNative = () => {
        hideNativeStartupOverlay();
        setPhase('done');
      };
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(dismissNative);
        });
      } else {
        dismissNative();
      }
      return;
    }

    setPhase('fading');
    fadeTimerRef.current = setTimeout(() => {
      setPhase('done');
    }, FADE_OUT_MS);
  }, [phase, loading, isAuthenticated, location.pathname, homeReady]);

  if (phase === 'done' || phase === 'native') return null;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading ChatterAI"
      className={`fixed inset-0 z-[200] flex flex-col items-center justify-center bg-white select-none transition-opacity duration-200 ${
        phase === 'fading' ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      <div className="relative flex items-center justify-center mb-5">
        <div className="absolute -inset-3 rounded-[2rem] bg-gradient-to-tr from-blue-400/25 via-indigo-400/20 to-purple-400/25 blur-xl animate-pulse" />
        <img
          src={chatterLogo}
          alt="ChatterAI"
          className="relative w-24 h-24 sm:w-28 sm:h-28 rounded-[1.6rem] shadow-xl shadow-indigo-500/15 border border-slate-200/70"
        />
      </div>

      <ChatterAiBrand size="lg" centered surface="light" showAccentBar={false} />

      <div className="mt-5 flex items-center gap-2 text-xs sm:text-sm text-slate-600 font-medium">
        <span className="inline-block w-3.5 h-3.5 rounded-full border-2 border-blue-600 border-t-transparent animate-spin" />
        <span>
          {slowConnection ? 'Waking up server & loading rooms...' : 'Loading your workspace...'}
        </span>
      </div>
    </div>
  );
};

export default AppStarterSplash;
