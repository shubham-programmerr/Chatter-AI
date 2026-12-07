import React from 'react';

const formatGroupNames = (names, singularVerb, pluralVerb) => {
  if (names.length === 1) return `${names[0]} ${singularVerb}`;
  if (names.length === 2) return `${names[0]} and ${names[1]} ${pluralVerb}`;
  return `${names[0]}, ${names[1]} +${names.length - 2} ${pluralVerb}`;
};

const TypingIndicator = ({ users }) => {
  if (!Array.isArray(users) || users.length === 0) return null;

  const recorders = [];
  const typers = [];

  for (const entry of users) {
    if (typeof entry === 'string') {
      if (entry) typers.push(entry);
    } else if (entry?.username) {
      if (entry.activity === 'recording') {
        recorders.push(entry.username);
      } else {
        typers.push(entry.username);
      }
    }
  }

  if (recorders.length === 0 && typers.length === 0) return null;

  const parts = [];
  if (recorders.length > 0) {
    parts.push(`🎤 ${formatGroupNames(recorders, 'is recording audio', 'are recording audio')}`);
  }
  if (typers.length > 0) {
    parts.push(formatGroupNames(typers, 'is typing', 'are typing'));
  }

  const hasRecording = recorders.length > 0;
  const hasTyping = typers.length > 0;

  return (
    <div
      className={`flex items-center gap-2 px-3 py-1 bg-white/95 dark:bg-slate-900/95 border-t border-gray-100 dark:border-slate-800 flex-shrink-0 ${
        hasRecording && !hasTyping ? 'text-rose-600 dark:text-rose-400' : 'text-blue-600 dark:text-blue-400'
      }`}
      aria-live="polite"
    >
      {hasRecording && (
        <span
          className="w-2 h-2 rounded-full bg-rose-500 animate-pulse flex-shrink-0"
          aria-hidden="true"
        />
      )}
      <span className="text-xs md:text-sm font-medium truncate">
        {parts.join(' · ')}
      </span>
      {hasTyping && (
        <div className="flex items-center gap-1 flex-shrink-0" aria-hidden="true">
          <span className="w-1.5 h-1.5 bg-blue-500 rounded-full animate-bounce" />
          <span className="w-1.5 h-1.5 bg-blue-500 rounded-full animate-bounce" style={{ animationDelay: '0.15s' }} />
          <span className="w-1.5 h-1.5 bg-blue-500 rounded-full animate-bounce" style={{ animationDelay: '0.3s' }} />
        </div>
      )}
    </div>
  );
};

export default TypingIndicator;
