import React, { useEffect, useMemo, useState } from 'react';
import { sanitizeAvatarUrl } from '../../utils/avatar';

const DemoPersonAvatar = ({
  className = 'w-8 h-8',
  iconClassName = 'w-3/5 h-3/5',
  onClick,
  title,
  ariaLabel
}) => {
  const content = (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={`${iconClassName} text-slate-600 dark:text-slate-300`}
    >
      <path d="M12 12c2.761 0 5-2.239 5-5s-2.239-5-5-5-5 2.239-5 5 2.239 5 5 5zm0 2c-3.866 0-7 2.239-7 5v1a1 1 0 001 1h12a1 1 0 001-1v-1c0-2.761-3.134-5-7-5z" />
    </svg>
  );

  const baseClasses = `inline-flex items-center justify-center rounded-full bg-gradient-to-br from-slate-200 to-slate-300 dark:from-slate-700 dark:to-slate-600 flex-shrink-0 ${className}`;

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        title={title}
        aria-label={ariaLabel || title}
        className={`${baseClasses} focus:outline-none focus:ring-2 focus:ring-blue-400`}
      >
        {content}
      </button>
    );
  }

  return (
    <div className={baseClasses} title={title} aria-label={ariaLabel || title || 'Demo user avatar'}>
      {content}
    </div>
  );
};

/**
 * Render a custom uploaded avatar image (never Google avatars), falling back to DemoPersonAvatar
 * on missing URLs or load errors.
 */
export const UserAvatar = ({
  src,
  alt = 'User avatar',
  imgClassName = 'w-8 h-8 rounded-full object-cover',
  fallbackClassName = 'w-8 h-8',
  iconClassName = 'w-3/5 h-3/5',
  buttonClassName = 'rounded-full focus:outline-none focus:ring-2 focus:ring-blue-400 transition cursor-pointer flex-shrink-0',
  onClick,
  clickableFallback = true,
  title,
  ariaLabel
}) => {
  const [imgError, setImgError] = useState(false);
  const safeSrc = useMemo(() => sanitizeAvatarUrl(src), [src]);

  useEffect(() => {
    setImgError(false);
  }, [safeSrc]);

  const activeSrc = imgError ? null : safeSrc;

  if (!activeSrc) {
    return (
      <DemoPersonAvatar
        className={fallbackClassName}
        iconClassName={iconClassName}
        onClick={clickableFallback && onClick ? () => onClick(null) : undefined}
        title={clickableFallback ? title : undefined}
        ariaLabel={clickableFallback ? ariaLabel : undefined}
      />
    );
  }

  const image = (
    <img
      src={activeSrc}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setImgError(true)}
      className={imgClassName}
      title={onClick ? undefined : title}
    />
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={() => onClick(activeSrc)}
        className={buttonClassName}
        title={title}
        aria-label={ariaLabel || title}
      >
        {image}
      </button>
    );
  }

  return image;
};

export default DemoPersonAvatar;
