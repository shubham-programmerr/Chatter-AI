import React, { useEffect, useRef, useState } from 'react';
import { formatAudioDuration } from '../../utils/voiceUpload';

const WAVEFORM_BARS = [35, 65, 45, 85, 60, 95, 50, 75, 40, 88, 62, 48, 80, 55, 70, 42, 72, 50];

const VoiceMessagePlayer = ({ src, duration = 0, variant = 'received' }) => {
  const audioRef = useRef(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [resolvedDuration, setResolvedDuration] = useState(duration || 0);

  useEffect(() => {
    setResolvedDuration(duration || 0);
    setCurrentTime(0);
    setIsPlaying(false);
  }, [src, duration]);

  useEffect(() => {
    const audio = audioRef.current;
    return () => {
      if (audio) {
        audio.pause();
      }
    };
  }, []);

  const syncMetadata = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      setResolvedDuration((prev) => (prev > 0 ? prev : audio.duration));
    }
  };

  const togglePlay = async (e) => {
    e.stopPropagation();
    const audio = audioRef.current;
    if (!audio) return;

    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
      return;
    }

    try {
      await audio.play();
      setIsPlaying(true);
    } catch {
      setIsPlaying(false);
    }
  };

  const handleSeek = (e) => {
    e.stopPropagation();
    const audio = audioRef.current;
    const total = resolvedDuration || (Number.isFinite(audio?.duration) ? audio.duration : 0);
    if (!audio || !total) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    audio.currentTime = ratio * total;
    setCurrentTime(audio.currentTime);
  };

  const totalSec = resolvedDuration > 0 ? resolvedDuration : 0;
  const progress = totalSec > 0 ? Math.min(1, currentTime / totalSec) : 0;
  const displayTime = isPlaying || currentTime > 0 ? formatAudioDuration(currentTime) : formatAudioDuration(totalSec);

  const isSent = variant === 'sent';
  const buttonClass = isSent
    ? 'bg-white text-blue-600 hover:bg-blue-50'
    : 'bg-blue-600 text-white hover:bg-blue-700';
  const activeBarClass = isSent ? 'bg-white' : 'bg-blue-600 dark:bg-blue-400';
  const inactiveBarClass = isSent ? 'bg-white/40' : 'bg-gray-300 dark:bg-slate-600';
  const timeClass = isSent ? 'text-blue-100' : 'text-gray-500 dark:text-slate-400';

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="flex items-center gap-2.5 min-w-[185px] sm:min-w-[220px] select-none"
    >
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onLoadedMetadata={syncMetadata}
        onTimeUpdate={() => {
          const audio = audioRef.current;
          if (!audio) return;
          setCurrentTime(audio.currentTime || 0);
          if (Number.isFinite(audio.duration) && audio.duration > 0) {
            setResolvedDuration(audio.duration);
          }
        }}
        onEnded={() => {
          setIsPlaying(false);
          setCurrentTime(0);
        }}
        onPause={() => setIsPlaying(false)}
      />
      <button
        type="button"
        onClick={togglePlay}
        className={`w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 shadow-sm transition active:scale-95 ${buttonClass}`}
        title={isPlaying ? 'Pause voice message' : 'Play voice message'}
        aria-label={isPlaying ? 'Pause voice message' : 'Play voice message'}
      >
        {isPlaying ? (
          <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="6" y="5" width="4" height="14" rx="1" />
            <rect x="14" y="5" width="4" height="14" rx="1" />
          </svg>
        ) : (
          <svg className="w-3.5 h-3.5 ml-0.5" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M8 5.5v13l10-6.5-10-6.5z" />
          </svg>
        )}
      </button>

      <div className="flex-1 min-w-0 flex flex-col gap-1">
        <div
          onClick={handleSeek}
          role="slider"
          aria-label="Voice message progress"
          aria-valuemin={0}
          aria-valuemax={Math.round(totalSec)}
          aria-valuenow={Math.round(currentTime)}
          tabIndex={0}
          className="flex items-center gap-[2px] h-5 cursor-pointer"
        >
          {WAVEFORM_BARS.map((heightPct, idx) => {
            const barProgress = (idx + 1) / WAVEFORM_BARS.length;
            const filled = progress > 0 && barProgress <= progress + 0.02;
            return (
              <span
                key={idx}
                className={`flex-1 rounded-full transition-colors ${filled ? activeBarClass : inactiveBarClass}`}
                style={{ height: `${heightPct}%` }}
              />
            );
          })}
        </div>
        <span className={`text-[11px] font-medium leading-none ${timeClass}`}>
          {displayTime}
        </span>
      </div>
    </div>
  );
};

export default VoiceMessagePlayer;
