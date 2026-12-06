import React from 'react';

const formatTypingText = (users) => {
  if (users.length === 1) return `${users[0]} is typing`;
  if (users.length === 2) return `${users[0]} and ${users[1]} are typing`;
  return `${users[0]}, ${users[1]} +${users.length - 2} are typing`;
};

const TypingIndicator = ({ users }) => {
  if (!Array.isArray(users) || users.length === 0) return null;

  return (
    <div
      className="flex items-center gap-2 text-blue-600 px-3 py-1 bg-white/95 border-t border-gray-100 flex-shrink-0"
      aria-live="polite"
    >
      <span className="text-xs md:text-sm font-medium truncate">
        {formatTypingText(users)}
      </span>
      <div className="flex items-center gap-1 flex-shrink-0" aria-hidden="true">
        <span className="w-1.5 h-1.5 bg-blue-500 rounded-full animate-bounce" />
        <span className="w-1.5 h-1.5 bg-blue-500 rounded-full animate-bounce" style={{ animationDelay: '0.15s' }} />
        <span className="w-1.5 h-1.5 bg-blue-500 rounded-full animate-bounce" style={{ animationDelay: '0.3s' }} />
      </div>
    </div>
  );
};

export default TypingIndicator;
