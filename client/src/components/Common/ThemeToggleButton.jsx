import React from 'react';
import { useTheme } from '../../context/ThemeContext';

/**
 * Reusable Dark/Light theme toggle pill button synced with ThemeContext.
 */
const ThemeToggleButton = ({ className = '', iconClassName = 'text-base', showLabelOnDesktop = false }) => {
  const { isDarkMode, toggleTheme } = useTheme();

  return (
    <button
      type="button"
      onClick={toggleTheme}
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg border transition shadow-sm font-medium ${
        isDarkMode
          ? 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-amber-300'
          : 'bg-gray-100 hover:bg-gray-200 border-gray-200 text-gray-700'
      } ${className}`}
      title={isDarkMode ? 'Switch to light mode' : 'Switch to dark mode'}
      aria-label={isDarkMode ? 'Switch to light mode' : 'Switch to dark mode'}
      aria-pressed={isDarkMode}
    >
      <span className={`${iconClassName} leading-none`} aria-hidden="true">
        {isDarkMode ? '☀️' : '🌙'}
      </span>
      {showLabelOnDesktop && (
        <span className="hidden md:inline text-sm">
          {isDarkMode ? 'Light' : 'Dark'}
        </span>
      )}
    </button>
  );
};

export default ThemeToggleButton;
