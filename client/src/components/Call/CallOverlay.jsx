import React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useCall } from '../../context/CallContext';
import { UserAvatar } from '../Common/DemoPersonAvatar';
import { formatCallTimer } from '../../utils/ringtone';

const PhoneHangupIcon = ({ className = 'w-5 h-5' }) => (
  <svg className={className} fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12 9c-3.15 0-6.11.79-8.69 2.18-.97.52-1.46 1.62-1.15 2.68l.67 2.25c.3 1.01 1.38 1.56 2.38 1.22l2.4-.82c.8-.27 1.32-1.05 1.26-1.89l-.11-1.46c1.05-.19 2.13-.29 3.24-.29s2.19.1 3.24.29l-.11 1.46c-.06.84.46 1.62 1.26 1.89l2.4.82c1 .34 2.08-.21 2.38-1.22l.67-2.25c.31-1.06-.18-2.16-1.15-2.68C18.11 9.79 15.15 9 12 9z" />
  </svg>
);

const PhoneAcceptIcon = ({ className = 'w-5 h-5' }) => (
  <svg className={className} fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M6.62 10.79a15.05 15.05 0 006.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z" />
  </svg>
);

const CallOverlay = () => {
  const {
    callState,
    elapsedSec,
    isMuted,
    isSpeakerOn,
    canSwitchAudioOutput,
    peerMuted,
    isAudioBlocked,
    callNotice,
    remoteAudioRef,
    acceptCall,
    declineCall,
    endCall,
    toggleMute,
    toggleSpeaker,
    retryRemoteAudioPlayback,
    dismissNotice
  } = useCall();

  const navigate = useNavigate();
  const location = useLocation();

  const isIncoming = callState.status === 'incoming';
  const isActiveCall =
    callState.status === 'outgoing' ||
    callState.status === 'connecting' ||
    callState.status === 'connected';
  const inThisDm = Boolean(callState.dmRoomId && location.pathname === `/chat/${callState.dmRoomId}`);

  const activeStatusLabel =
    callState.status === 'outgoing'
      ? 'Calling...'
      : callState.status === 'connecting'
        ? 'Connecting...'
        : formatCallTimer(elapsedSec);

  return (
    <>
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

      {/* Transient call status notice */}
      {callNotice && !isIncoming && (
        <div
          className="fixed top-4 left-1/2 -translate-x-1/2 z-[95] px-4 py-2.5 rounded-full bg-slate-900/95 dark:bg-slate-800/95 text-white text-xs sm:text-sm font-medium shadow-xl border border-slate-700/80 flex items-center gap-2.5 max-w-[calc(100vw-2rem)] animate-fadeIn"
          style={{ marginTop: 'env(safe-area-inset-top)' }}
          role="status"
        >
          <span className="truncate">{callNotice}</span>
          <button
            type="button"
            onClick={dismissNotice}
            className="text-slate-300 hover:text-white font-bold text-xs px-1"
            aria-label="Dismiss call notice"
          >
            ✕
          </button>
        </div>
      )}

      {/* Global Incoming Call Popup (works on Home, Room, Profile, Admin, or DM) */}
      {isIncoming && callState.peer && (
        <div
          className="fixed inset-0 z-[95] bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4 animate-fadeIn"
          role="dialog"
          aria-modal="true"
          aria-label={`Incoming voice call from ${callState.peer.username}`}
        >
          <div className="w-full max-w-sm rounded-3xl bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 shadow-2xl p-6 text-center select-none">
            <div className="relative inline-flex items-center justify-center mb-4">
              <span className="absolute inset-0 rounded-full bg-emerald-400/35 animate-ping" aria-hidden="true" />
              <UserAvatar
                src={callState.peer.profilePicture}
                alt={callState.peer.username}
                imgClassName="relative w-20 h-20 rounded-full object-cover border-4 border-emerald-500 shadow-lg"
                fallbackClassName="relative w-20 h-20 border-4 border-emerald-500 shadow-lg"
                clickableFallback={false}
              />
            </div>

            <p className="text-xs font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400 mb-1">
              Incoming Voice Call
            </p>
            <h2 className="text-xl font-bold text-gray-900 dark:text-slate-100 truncate">
              @{callState.peer.username}
            </h2>
            {callState.peer.uniqueId && (
              <p className="text-xs font-mono text-gray-500 dark:text-slate-400 mt-0.5">
                {callState.peer.uniqueId}
              </p>
            )}

            <div className="mt-6 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={declineCall}
                className="flex items-center justify-center gap-2 py-3 px-4 rounded-2xl bg-red-500 hover:bg-red-600 active:scale-[0.98] text-white font-semibold shadow-md transition"
              >
                <PhoneHangupIcon className="w-5 h-5" />
                <span>Decline</span>
              </button>
              <button
                type="button"
                onClick={acceptCall}
                className="flex items-center justify-center gap-2 py-3 px-4 rounded-2xl bg-emerald-500 hover:bg-emerald-600 active:scale-[0.98] text-white font-semibold shadow-md transition"
              >
                <PhoneAcceptIcon className="w-5 h-5" />
                <span>Accept</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Global Active Call Bar (stays pinned seamlessly across all routes) */}
      {isActiveCall && callState.peer && (
        <div
          className="fixed top-2.5 left-1/2 -translate-x-1/2 z-[90] w-[calc(100vw-1rem)] max-w-xl animate-fadeIn select-none"
          style={{ paddingTop: 'env(safe-area-inset-top)' }}
          role="region"
          aria-label="Active voice call controls"
        >
          <div className="rounded-2xl bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 dark:from-slate-950 dark:via-slate-900 dark:to-slate-950 text-white border border-emerald-500/40 shadow-2xl px-3 sm:px-4 py-2.5 flex items-center justify-between gap-2 sm:gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="relative flex-shrink-0">
                <UserAvatar
                  src={callState.peer.profilePicture}
                  alt={callState.peer.username}
                  imgClassName="w-9 h-9 rounded-full object-cover border border-emerald-400/70"
                  fallbackClassName="w-9 h-9 border border-emerald-400/70"
                  clickableFallback={false}
                />
                <span
                  className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-slate-900 ${
                    callState.status === 'connected' ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'
                  }`}
                />
              </div>

              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <p className="text-xs sm:text-sm font-bold truncate">@{callState.peer.username}</p>
                  {peerMuted && callState.status === 'connected' && (
                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-700 text-amber-300 flex-shrink-0">
                      Muted
                    </span>
                  )}
                </div>
                <p className="text-[11px] sm:text-xs font-mono text-emerald-300 tabular-nums">
                  {activeStatusLabel}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2 flex-shrink-0">
              {isAudioBlocked && (
                <button
                  type="button"
                  onClick={retryRemoteAudioPlayback}
                  className="px-2.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-bold transition"
                >
                  Enable audio
                </button>
              )}

              {!inThisDm && callState.dmRoomId && (
                <button
                  type="button"
                  onClick={() => navigate(`/chat/${callState.dmRoomId}`)}
                  className="hidden sm:inline-flex items-center px-2.5 py-1.5 rounded-xl bg-slate-700/80 hover:bg-slate-600 text-slate-100 text-xs font-semibold transition"
                  title="Open DM chat"
                >
                  Open DM
                </button>
              )}

              <button
                type="button"
                onClick={toggleSpeaker}
                aria-pressed={Boolean(isSpeakerOn)}
                aria-label={
                  !canSwitchAudioOutput && isSpeakerOn
                    ? 'Speaker active; tap for browser audio routing info'
                    : isSpeakerOn
                      ? 'Switch audio to phone earpiece or headset'
                      : 'Switch audio to speaker'
                }
                title={
                  !canSwitchAudioOutput && isSpeakerOn
                    ? 'Speaker active (mobile browsers cannot switch to earpiece — use earphones/Bluetooth)'
                    : isSpeakerOn
                      ? 'Speaker on (tap for phone earpiece or headset)'
                      : 'Phone earpiece or headset (tap for speaker)'
                }
                className={`px-2.5 sm:px-3 py-1.5 rounded-xl text-xs font-semibold transition flex items-center gap-1 ${
                  !canSwitchAudioOutput && isSpeakerOn
                    ? 'bg-slate-700/85 border border-slate-600 text-slate-200 hover:bg-slate-700'
                    : isSpeakerOn
                      ? 'bg-emerald-500/25 border border-emerald-400 text-emerald-200 hover:bg-emerald-500/35'
                      : 'bg-slate-700 hover:bg-slate-600 text-white'
                }`}
              >
                <span aria-hidden="true">{isSpeakerOn ? '🔊' : '📱'}</span>
                <span className="hidden sm:inline">{isSpeakerOn ? 'Speaker' : 'Phone'}</span>
              </button>

              <button
                type="button"
                onClick={toggleMute}
                className={`px-2.5 sm:px-3 py-1.5 rounded-xl text-xs font-semibold transition flex items-center gap-1 ${
                  isMuted
                    ? 'bg-amber-500/20 border border-amber-400 text-amber-300 hover:bg-amber-500/30'
                    : 'bg-slate-700 hover:bg-slate-600 text-white'
                }`}
                aria-label={isMuted ? 'Unmute microphone' : 'Mute microphone'}
              >
                <span aria-hidden="true">{isMuted ? '🔇' : '🎙️'}</span>
                <span className="hidden sm:inline">{isMuted ? 'Unmute' : 'Mute'}</span>
              </button>

              <button
                type="button"
                onClick={() => endCall('ended')}
                className="px-3 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition flex items-center gap-1 shadow"
                aria-label="End call"
              >
                <PhoneHangupIcon className="w-4 h-4" />
                <span className="hidden sm:inline">End</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default CallOverlay;
