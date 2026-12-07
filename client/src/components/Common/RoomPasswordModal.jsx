import React, { useEffect, useState } from 'react';

/**
 * Reusable in-page password prompt dialog for joining password-protected rooms
 * or configuring a password when making a room private.
 */
const RoomPasswordModal = ({
  isOpen,
  title = '🔐 Room Password Required',
  subtitle = 'Enter the room password to join.',
  confirmLabel = 'Join Room',
  allowEmpty = false,
  emptyLabel = 'Make Owner-Only Private',
  error = '',
  submitting = false,
  onSubmit,
  onClose
}) => {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [localError, setLocalError] = useState('');

  useEffect(() => {
    if (isOpen) {
      setPassword('');
      setShowPassword(false);
      setLocalError('');
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !submitting) {
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, submitting, onClose]);

  if (!isOpen) return null;

  const displayError = error || localError;

  const handleSubmit = (e) => {
    e.preventDefault();
    const trimmed = password.trim();
    if (!allowEmpty && !trimmed) {
      setLocalError('Please enter a password.');
      return;
    }
    setLocalError('');
    onSubmit?.(trimmed);
  };

  return (
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4"
      onClick={() => !submitting && onClose?.()}
    >
      <div
        className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl max-w-sm w-full max-h-dvh-modal overflow-y-auto border border-gray-200 dark:border-slate-700"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bg-gradient-to-r from-blue-500 to-purple-500 text-white px-5 py-4 flex items-center justify-between">
          <h3 className="text-base md:text-lg font-bold truncate">{title}</h3>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="text-white hover:bg-white/20 rounded-lg px-2 py-1 transition font-bold disabled:opacity-50"
            aria-label="Close password modal"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {subtitle && <p className="text-xs md:text-sm text-gray-600 dark:text-slate-300">{subtitle}</p>}

          {displayError && (
            <div className="bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 px-3 py-2 rounded-lg text-xs md:text-sm">
              {displayError}
            </div>
          )}

          <div>
            <label className="block text-xs md:text-sm font-semibold text-gray-700 dark:text-slate-200 mb-1.5">
              Room Password
            </label>
            <div className="flex gap-2">
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (localError) setLocalError('');
                }}
                placeholder="Enter password / PIN"
                autoFocus
                autoComplete="off"
                className="flex-1 min-w-0 border border-gray-300 dark:border-slate-700 rounded-lg px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-blue-500 bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-slate-100 placeholder-gray-400 dark:placeholder-slate-500 text-base md:text-sm"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                className="px-3 py-2 border border-gray-300 dark:border-slate-700 rounded-lg bg-gray-50 dark:bg-slate-800 hover:bg-gray-100 dark:hover:bg-slate-700 text-sm text-gray-700 dark:text-slate-200 flex-shrink-0"
                title={showPassword ? 'Hide password' : 'Show password'}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? '🙈' : '👁️'}
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-2 pt-1">
            <button
              type="submit"
              disabled={submitting}
              className="w-full bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-600 hover:to-blue-700 text-white font-semibold py-2.5 rounded-lg transition shadow-md disabled:opacity-50 text-sm"
            >
              {submitting ? 'Please wait...' : confirmLabel}
            </button>
            {allowEmpty && (
              <button
                type="button"
                disabled={submitting}
                onClick={() => onSubmit?.('')}
                className="w-full bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-700 dark:text-slate-200 font-medium py-2 rounded-lg transition text-xs md:text-sm disabled:opacity-50"
              >
                {emptyLabel}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};

export default RoomPasswordModal;
