import React, { useMemo, useRef, useState } from 'react';
import {
  ALL_EMOJIS,
  EMOJI_CATEGORIES,
  getRecentEmojis,
  recordRecentEmoji
} from '../../utils/emojiCatalog';

const EmojiPickerModal = ({ message, onSelectEmoji, onClose }) => {
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState('smileys');
  const sectionRefs = useRef({});

  const recentEmojis = useMemo(() => getRecentEmojis(), []);

  const searchResults = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return null;
    return ALL_EMOJIS.filter(
      (entry) => entry.emoji.includes(query) || entry.keywords.toLowerCase().includes(query)
    );
  }, [search]);

  if (!message) return null;

  const handlePick = (emoji) => {
    recordRecentEmoji(emoji);
    onSelectEmoji?.(message._id, emoji);
    onClose?.();
  };

  const scrollToSection = (id) => {
    setActiveCategory(id);
    setSearch('');
    requestAnimationFrame(() => {
      sectionRefs.current[id]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const messagePreview = message.content?.trim()
    ? message.content.trim()
    : message.fileUrl
    ? '📷 Photo'
    : message.audioUrl
    ? '🎤 Voice message'
    : '';

  return (
    <div
      className="fixed inset-0 bg-black/50 flex items-end sm:items-center justify-center z-50 sm:p-4"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-slate-900 w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl shadow-2xl border border-gray-200 dark:border-slate-700 overflow-hidden flex flex-col max-h-[75vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-slate-800 bg-gradient-to-r from-blue-50 to-purple-50 dark:from-slate-800 dark:to-slate-900 gap-2">
          <div className="min-w-0">
            <p className="font-bold text-gray-800 dark:text-slate-100 text-sm md:text-base">React with emoji</p>
            {messagePreview && (
              <p className="text-xs text-gray-500 dark:text-slate-400 truncate">&ldquo;{messagePreview}&rdquo;</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-gray-500 dark:text-slate-400 hover:text-gray-800 dark:hover:text-slate-100 rounded-lg px-2 py-1 transition font-bold flex-shrink-0"
            aria-label="Close emoji picker"
          >
            ✕
          </button>
        </div>

        <div className="px-3 pt-2.5 pb-2 border-b border-gray-100 dark:border-slate-800 space-y-2 bg-white dark:bg-slate-900 flex-shrink-0">
          <div className="relative flex items-center">
            <span className="absolute left-3 text-gray-400 text-sm pointer-events-none">🔍</span>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search emojis (heart, laugh, fire...)"
              className="w-full pl-9 pr-8 py-1.5 text-sm border border-gray-300 dark:border-slate-700 rounded-full bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-slate-100 placeholder-gray-400 dark:placeholder-slate-500 focus:bg-white dark:focus:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2.5 text-gray-400 hover:text-gray-700 dark:hover:text-slate-200 text-xs font-bold px-1"
                aria-label="Clear emoji search"
              >
                ✕
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
            {recentEmojis.length > 0 && (
              <button
                type="button"
                onClick={() => scrollToSection('recent')}
                className={`px-2 py-1 rounded-lg text-base flex-shrink-0 transition ${
                  !search && activeCategory === 'recent'
                    ? 'bg-blue-100 dark:bg-blue-900/60 ring-1 ring-blue-300 dark:ring-blue-600'
                    : 'hover:bg-gray-100 dark:hover:bg-slate-800'
                }`}
                title="Recently used"
                aria-label="Recently used emojis"
              >
                🕒
              </button>
            )}
            {EMOJI_CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => scrollToSection(cat.id)}
                className={`px-2 py-1 rounded-lg text-base flex-shrink-0 transition ${
                  !search && activeCategory === cat.id
                    ? 'bg-blue-100 dark:bg-blue-900/60 ring-1 ring-blue-300 dark:ring-blue-600'
                    : 'hover:bg-gray-100 dark:hover:bg-slate-800'
                }`}
                title={cat.label}
                aria-label={cat.label}
              >
                {cat.icon}
              </button>
            ))}
          </div>
        </div>

        <div
          className="flex-1 overflow-y-auto overscroll-contain touch-pan-y p-3 space-y-4 bg-white dark:bg-slate-900"
          style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
        >
          {searchResults ? (
            searchResults.length === 0 ? (
              <p className="text-center text-sm text-gray-500 dark:text-slate-400 py-8">No matching emojis found</p>
            ) : (
              <div>
                <p className="text-xs font-bold uppercase tracking-wide text-gray-400 dark:text-slate-500 mb-2">
                  Results ({searchResults.length})
                </p>
                <div className="grid grid-cols-7 sm:grid-cols-8 gap-1">
                  {searchResults.map(({ emoji }, idx) => (
                    <button
                      key={`${emoji}-${idx}`}
                      type="button"
                      onClick={() => handlePick(emoji)}
                      className="text-2xl p-1.5 rounded-xl hover:bg-blue-50 dark:hover:bg-slate-800 active:scale-110 transition flex items-center justify-center"
                      aria-label={`React with ${emoji}`}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </div>
            )
          ) : (
            <>
              {recentEmojis.length > 0 && (
                <div ref={(el) => { sectionRefs.current.recent = el; }}>
                  <p className="text-xs font-bold uppercase tracking-wide text-gray-400 dark:text-slate-500 mb-1.5">
                    Recently Used
                  </p>
                  <div className="grid grid-cols-7 sm:grid-cols-8 gap-1">
                    {recentEmojis.map((emoji) => (
                      <button
                        key={`recent-${emoji}`}
                        type="button"
                        onClick={() => handlePick(emoji)}
                        className="text-2xl p-1.5 rounded-xl hover:bg-blue-50 dark:hover:bg-slate-800 active:scale-110 transition flex items-center justify-center"
                        aria-label={`React with ${emoji}`}
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {EMOJI_CATEGORIES.map((cat) => (
                <div
                  key={cat.id}
                  ref={(el) => { sectionRefs.current[cat.id] = el; }}
                >
                  <p className="text-xs font-bold uppercase tracking-wide text-gray-400 dark:text-slate-500 mb-1.5">
                    {cat.label}
                  </p>
                  <div className="grid grid-cols-7 sm:grid-cols-8 gap-1">
                    {cat.entries.map(({ emoji }, idx) => (
                      <button
                        key={`${cat.id}-${emoji}-${idx}`}
                        type="button"
                        onClick={() => handlePick(emoji)}
                        className="text-2xl p-1.5 rounded-xl hover:bg-blue-50 dark:hover:bg-slate-800 active:scale-110 transition flex items-center justify-center"
                        aria-label={`React with ${emoji}`}
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default EmojiPickerModal;
