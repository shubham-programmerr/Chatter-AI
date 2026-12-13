import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import chatterLogo from '../../assets/chatterai-logo.png';
import ChatterAiBrand from './ChatterAiBrand';

const MIN_SPLASH_MS = 450;
const SLOW_HINT_MS = 3500;
const MAX_SPLASH_WAIT_MS = 25000;
const FADE_OUT_MS = 280;

/**
 * Full-screen branded starter overlay shown on cold boot and fresh login until initial
 * Home rooms and friends data finish loading, preventing empty/pulsing room flashes.
 */
const AppStarterSplash = () => {
  const { isAuthenticated, loading } = useAuth();
  const location = useLocation();

  const [phase, setPhase] = useState('visible');
  const [homeReady, setHomeReady] = useState(() =>
    typeof window !== 'undefined' ? Boolean(window.__chatteraiHomeBootReady) : false
  );
  const [minBeatElapsed, setMinBeatElapsed] = useState(false);
  const [slowConnection, setSlowConnection] = useState(false);

  const wasAuthenticatedRef = useRef(isAuthenticated);
  const minTimerRef = useRef(null);
  const slowTimerRef = useRef(null);
  const maxWaitTimerRef = useRef(null);
  const fadeTimerRef = useRef(null);

  const startCycleTimers = (resetHomeReady = false) => {
    if (minTimerRef.current) clearTimeout(minTimerRef.current);
    if (slowTimerRef.current) clearTimeout(slowTimerRef.current);
    if (maxWaitTimerRef.current) clearTimeout(maxWaitTimerRef.current);
    if (fadeTimerRef.current) clearTimeout(fadeTimerRef.current);

    if (resetHomeReady && typeof window !== 'undefined') {
      window.__chatteraiHomeBootReady = false;
    }
    setHomeReady(typeof window !== 'undefined' ? Boolean(window.__chatteraiHomeBootReady) : false);
    setMinBeatElapsed(false);
    setSlowConnection(false);
    setPhase('visible');

    minTimerRef.current = setTimeout(() => {
      setMinBeatElapsed(true);
    }, MIN_SPLASH_MS);

    slowTimerRef.current = setTimeout(() => {
      setSlowConnection(true);
    }, SLOW_HINT_MS);

    maxWaitTimerRef.current = setTimeout(() => {
      setHomeReady(true);
      setMinBeatElapsed(true);
    }, MAX_SPLASH_WAIT_MS);
  };

  useEffect(() => {
    startCycleTimers(false);

    const onHomeReady = () => {
      if (typeof window !== 'undefined') {
        window.__chatteraiHomeBootReady = true;
      }
      setHomeReady(true);
    };
    window.addEventListener('chatterai:home-ready', onHomeReady);

    return () => {
      window.removeEventListener('chatterai:home-ready', onHomeReady);
      if (minTimerRef.current) clearTimeout(minTimerRef.current);
      if (slowTimerRef.current) clearTimeout(slowTimerRef.current);
      if (maxWaitTimerRef.current) clearTimeout(maxWaitTimerRef.current);
      if (fadeTimerRef.current) clearTimeout(fadeTimerRef.current);
    };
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

    // Re-show starter screen synchronously before paint right after login until Home finishes loading
    if (!prev && isAuthenticated) {
      startCycleTimers(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (phase !== 'visible') return;
    if (loading || !minBeatElapsed) return;

    const waitingForHomeData = isAuthenticated && location.pathname === '/' && !homeReady;
    if (waitingForHomeData) return;

    setPhase('fading');
    fadeTimerRef.current = setTimeout(() => {
      setPhase('done');
    }, FADE_OUT_MS);
  }, [phase, loading, minBeatElapsed, isAuthenticated, location.pathname, homeReady]);

  if (phase === 'done') return null;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading ChatterAI"
      className={`fixed inset-0 z-[200] flex flex-col items-center justify-center bg-white select-none transition-opacity duration-300 ${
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
