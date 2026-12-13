import React from 'react';

const SIZE_CLASSES = {
  sm: 'text-lg md:text-xl',
  md: 'text-2xl md:text-[27px]',
  lg: 'text-4xl'
};

/**
 * Shared stylish ChatterAI wordmark rendered cleanly across headers, sidebars, auth cards, and splash.
 */
const ChatterAiBrand = ({
  size = 'md',
  centered = false,
  showAccentBar = true,
  darkSurface = false,
  surface = 'auto',
  subtitle = ''
}) => {
  const effectiveSurface = darkSurface ? 'dark' : surface;
  const textSize = SIZE_CLASSES[size] || SIZE_CLASSES.md;
  const primaryWordClass =
    effectiveSurface === 'dark'
      ? 'bg-gradient-to-r from-white via-slate-100 to-blue-200'
      : effectiveSurface === 'light'
        ? 'bg-gradient-to-r from-slate-900 via-indigo-900 to-blue-800'
        : 'bg-gradient-to-r from-slate-900 via-indigo-900 to-blue-800 dark:from-white dark:via-slate-100 dark:to-blue-200';
  const aiWordClass =
    effectiveSurface === 'dark'
      ? 'bg-gradient-to-tr from-blue-400 via-indigo-400 to-fuchsia-400'
      : effectiveSurface === 'light'
        ? 'bg-gradient-to-tr from-blue-600 via-indigo-500 to-fuchsia-500'
        : 'bg-gradient-to-tr from-blue-600 via-indigo-500 to-fuchsia-500 dark:from-blue-400 dark:via-indigo-400 dark:to-purple-400';

  return (
    <div className={centered ? 'flex flex-col items-center text-center' : 'flex flex-col items-start min-w-0'}>
      <span
        aria-label="ChatterAI"
        className={`inline-flex items-baseline gap-0.5 tracking-[-0.03em] leading-tight select-none ${textSize}`}
      >
        <span className={`font-extrabold ${primaryWordClass} bg-clip-text text-transparent`}>
          Chatter
        </span>
        <span className={`font-black italic pr-0.5 ${aiWordClass} bg-clip-text text-transparent`}>
          AI
        </span>
      </span>
      {showAccentBar && (
        <span
          aria-hidden="true"
          className={`mt-1 h-[2.5px] rounded-full bg-gradient-to-r from-blue-600 via-indigo-500 to-fuchsia-500 ${
            size === 'lg' ? 'w-14' : size === 'sm' ? 'w-7' : 'w-10'
          } ${centered ? 'mx-auto' : ''}`}
        />
      )}
      {subtitle && (
        <p className="text-[11px] text-gray-500 dark:text-slate-400 font-medium hidden md:block leading-tight mt-1">
          {subtitle}
        </p>
      )}
    </div>
  );
};

export default ChatterAiBrand;
