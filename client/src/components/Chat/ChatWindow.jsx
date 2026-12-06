import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import MessageBubble from './MessageBubble';
import TypingIndicator from './TypingIndicator';
import { UserAvatar } from '../Common/DemoPersonAvatar';
import {
  applyMentionSelection,
  filterMentionSuggestions,
  findActiveMentionQuery,
  getOnlineMentionTargets
} from '../../utils/mentions';
import { processChatImageFile } from '../../utils/imageUpload';

const getMessageSenderKey = (msg) => {
  if (!msg) return '';
  if (msg.isBot) return `bot:${msg.senderUsername || 'Rivo'}`;
  if (msg.senderUsername === 'System') return 'system';
  if (msg.sender?._id) return `user:${String(msg.sender._id)}`;
  const name = msg.sender?.username || msg.senderUsername || '';
  return name ? `name:${name}` : '';
};

const isSameCalendarDay = (a, b) => {
  if (!a || !b) return true;
  const da = new Date(a);
  const db = new Date(b);
  if (Number.isNaN(da.getTime()) || Number.isNaN(db.getTime())) return true;
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate()
  );
};

const isSameConsecutiveGroup = (prevMsg, currMsg) => {
  if (!prevMsg || !currMsg) return false;
  const prevKey = getMessageSenderKey(prevMsg);
  const currKey = getMessageSenderKey(currMsg);
  if (!prevKey || prevKey !== currKey) return false;
  return isSameCalendarDay(prevMsg.createdAt, currMsg.createdAt);
};

const ChatWindow = ({
  messages,
  typing,
  currentUser,
  onlineUsers = [],
  pendingMention = null,
  onPendingMentionConsumed,
  onSendMessage,
  onReact,
  onViewProfile,
  onViewSeenBy,
  onViewImage,
  onOpenEmojiPicker,
  onStartTyping,
  onStopTyping
}) => {
  const [input, setInput] = useState('');
  const [cursorPos, setCursorPos] = useState(0);
  const [manualPickerOpen, setManualPickerOpen] = useState(false);
  const [dismissedQuery, setDismissedQuery] = useState(null);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [pendingImage, setPendingImage] = useState(null);
  const [processingImage, setProcessingImage] = useState(false);
  const [imageError, setImageError] = useState('');

  const inputRef = useRef(null);
  const fileInputRef = useRef(null);
  const messagesContainerRef = useRef(null);
  const isNearBottomRef = useRef(true);
  const lastTypingEmitAtRef = useRef(0);
  const stopTypingTimerRef = useRef(null);
  const isTypingActiveRef = useRef(false);

  const triggerStopTyping = useCallback(() => {
    if (stopTypingTimerRef.current) {
      clearTimeout(stopTypingTimerRef.current);
      stopTypingTimerRef.current = null;
    }
    if (isTypingActiveRef.current) {
      isTypingActiveRef.current = false;
      lastTypingEmitAtRef.current = 0;
      onStopTyping?.();
    }
  }, [onStopTyping]);

  const notifyTypingActivity = useCallback(
    (hasText) => {
      if (!hasText) {
        triggerStopTyping();
        return;
      }

      const now = Date.now();
      if (!isTypingActiveRef.current || now - lastTypingEmitAtRef.current >= 1500) {
        isTypingActiveRef.current = true;
        lastTypingEmitAtRef.current = now;
        onStartTyping?.();
      }

      if (stopTypingTimerRef.current) {
        clearTimeout(stopTypingTimerRef.current);
      }
      stopTypingTimerRef.current = setTimeout(() => {
        triggerStopTyping();
      }, 2200);
    },
    [onStartTyping, triggerStopTyping]
  );

  useEffect(() => {
    const handleVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        triggerStopTyping();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      triggerStopTyping();
    };
  }, [triggerStopTyping]);

  const onlineTargets = useMemo(
    () => getOnlineMentionTargets(onlineUsers, currentUser?._id),
    [onlineUsers, currentUser?._id]
  );

  const knownMentionNames = useMemo(() => {
    const names = new Set();
    onlineUsers.forEach((u) => {
      if (u?.username) names.add(u.username);
    });
    messages.forEach((m) => {
      if (m?.sender?.username) names.add(m.sender.username);
      if (m?.senderUsername && m.senderUsername !== 'System' && !m.isBot) {
        names.add(m.senderUsername);
      }
    });
    return Array.from(names);
  }, [onlineUsers, messages]);

  const latestOwnMessageId = useMemo(() => {
    const myId = currentUser?._id ? String(currentUser._id) : '';
    if (!myId) return null;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (!m?.isBot && m?.senderUsername !== 'System' && m?.sender?._id && String(m.sender._id) === myId) {
        return m.clientMsgId || m._id;
      }
    }
    return null;
  }, [messages, currentUser?._id]);

  const activeMention = useMemo(
    () => findActiveMentionQuery(input, cursorPos),
    [input, cursorPos]
  );

  const mentionQueryKey = activeMention ? `${activeMention.start}:${activeMention.query}` : null;
  const isTypingMention = Boolean(activeMention && dismissedQuery !== mentionQueryKey);
  const showMentionMenu = manualPickerOpen || isTypingMention;

  const filteredMembers = useMemo(() => {
    if (!showMentionMenu) return [];
    const query = isTypingMention ? activeMention.query : '';
    return filterMentionSuggestions(onlineTargets, query);
  }, [showMentionMenu, isTypingMention, activeMention, onlineTargets]);

  const showBotOption = useMemo(() => {
    if (!showMentionMenu) return false;
    const query = isTypingMention ? activeMention.query.trim().toLowerCase() : '';
    return !query || 'rivo'.includes(query) || 'riv'.includes(query) || 'bot'.includes(query) || 'ai'.includes(query) || 'chatterai'.includes(query);
  }, [showMentionMenu, isTypingMention, activeMention]);

  const suggestionItems = useMemo(() => {
    const items = filteredMembers.map((u) => ({
      type: 'user',
      key: u._id || u.username,
      username: u.username,
      profilePicture: u.profilePicture
    }));
    if (showBotOption) {
      items.push({
        type: 'bot',
        key: '__bot__',
        username: 'rivo',
        label: 'Rivo 🤖',
        subtitle: 'Or just say "rivo" / "riv" / @bot'
      });
    }
    return items;
  }, [filteredMembers, showBotOption]);

  useEffect(() => {
    setHighlightedIndex(0);
  }, [mentionQueryKey, manualPickerOpen, filteredMembers.length]);

  const scrollToBottom = useCallback(() => {
    const container = messagesContainerRef.current;
    if (!container) return;
    container.scrollTop = container.scrollHeight;
  }, []);

  const handleMessagesScroll = () => {
    const container = messagesContainerRef.current;
    if (!container) return;
    const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    isNearBottomRef.current = distanceFromBottom < 120;
  };

  useEffect(() => {
    if (isNearBottomRef.current) {
      requestAnimationFrame(scrollToBottom);
    }
  }, [messages.length, typing.length, scrollToBottom]);

  // Keep latest messages visible when mobile soft keyboard / emoji picker resizes the chat container
  useEffect(() => {
    const container = messagesContainerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return undefined;

    const observer = new ResizeObserver(() => {
      if (isNearBottomRef.current) {
        scrollToBottom();
      }
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [scrollToBottom]);

  const insertMentionUsername = useCallback(
    (username, preferActiveQuery = true) => {
      const currentPos = inputRef.current?.selectionStart ?? cursorPos;
      const match = preferActiveQuery ? findActiveMentionQuery(input, currentPos) : null;
      const { nextText, nextCursor } = applyMentionSelection(input, match, username, currentPos);

      setInput(nextText);
      setCursorPos(nextCursor);
      setManualPickerOpen(false);
      setDismissedQuery(null);
      notifyTypingActivity(nextText.trim().length > 0);

      requestAnimationFrame(() => {
        if (inputRef.current) {
          inputRef.current.focus();
          inputRef.current.setSelectionRange(nextCursor, nextCursor);
        }
      });
    },
    [input, cursorPos, notifyTypingActivity]
  );

  // Consume quick `@` mentions triggered from OnlineUsers sidebar
  useEffect(() => {
    if (!pendingMention?.username) return;
    insertMentionUsername(pendingMention.username, true);
    onPendingMentionConsumed?.();
  }, [pendingMention, insertMentionUsername, onPendingMentionConsumed]);

  const handleInputChange = (e) => {
    const nextValue = e.target.value;
    const nextPos = e.target.selectionStart ?? nextValue.length;
    setInput(nextValue);
    setCursorPos(nextPos);
    setDismissedQuery(null);
    notifyTypingActivity(nextValue.trim().length > 0);
  };

  const syncCursorPosition = (e) => {
    const pos = e.target.selectionStart ?? e.target.value.length;
    setCursorPos(pos);
  };

  const handleKeyDown = (e) => {
    if (!showMentionMenu || suggestionItems.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev + 1) % suggestionItems.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev - 1 + suggestionItems.length) % suggestionItems.length);
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      const chosen = suggestionItems[highlightedIndex] || suggestionItems[0];
      if (chosen) {
        e.preventDefault();
        insertMentionUsername(chosen.username, isTypingMention);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setManualPickerOpen(false);
      if (mentionQueryKey) setDismissedQuery(mentionQueryKey);
    }
  };

  const handleSelectedImageFile = useCallback(async (file) => {
    if (!file) return;
    setImageError('');
    setProcessingImage(true);
    try {
      const processed = await processChatImageFile(file);
      setPendingImage(processed);
      requestAnimationFrame(() => inputRef.current?.focus());
    } catch (err) {
      setImageError(err?.message || 'Failed to process photo.');
    } finally {
      setProcessingImage(false);
    }
  }, []);

  const handleFileInputChange = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) {
      handleSelectedImageFile(file);
    }
  };

  const handlePasteImage = (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.kind === 'file' && item.type?.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          handleSelectedImageFile(file);
          break;
        }
      }
    }
  };

  const handleDropFile = (e) => {
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;
    const imageFile = Array.from(files).find((f) => f.type?.startsWith('image/'));
    if (imageFile) {
      e.preventDefault();
      handleSelectedImageFile(imageFile);
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (processingImage) return;
    const trimmed = input.trim();
    const fileUrl = pendingImage?.dataUrl || '';
    if (!trimmed && !fileUrl) return;

    isNearBottomRef.current = true;
    triggerStopTyping();
    onSendMessage(input, fileUrl);
    setInput('');
    setCursorPos(0);
    setPendingImage(null);
    setImageError('');
    setManualPickerOpen(false);
    setDismissedQuery(null);
    requestAnimationFrame(scrollToBottom);
  };

  return (
    <div
      className="flex flex-col flex-1 h-full min-h-0 bg-gradient-to-b from-gray-50 to-white"
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
          e.preventDefault();
        }
      }}
      onDrop={handleDropFile}
    >
      {/* Messages Area - Strictly internal scroll container */}
      <div
        ref={messagesContainerRef}
        onScroll={handleMessagesScroll}
        className="flex-1 overflow-y-auto overscroll-contain touch-pan-y px-2.5 py-2 md:p-4 min-h-0"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        {messages.length === 0 ? (
          <div className="h-full flex items-center justify-center">
            <div className="text-center px-4">
              <div className="text-4xl md:text-5xl mb-3">💬</div>
              <p className="text-gray-400 text-base md:text-base">No messages yet. Start the conversation!</p>
            </div>
          </div>
        ) : (
          <>
            {messages.map((msg, idx) => {
              const prevMsg = idx > 0 ? messages[idx - 1] : null;
              const nextMsg = idx < messages.length - 1 ? messages[idx + 1] : null;
              return (
                <MessageBubble
                  key={msg.clientMsgId || msg._id}
                  message={msg}
                  isCurrentUser={msg.sender?._id === currentUser?._id}
                  isBot={msg.isBot}
                  currentUsername={currentUser?.username}
                  knownMentionNames={knownMentionNames}
                  isLatestOwnMessage={(msg.clientMsgId || msg._id) === latestOwnMessageId}
                  isGroupedWithPrev={isSameConsecutiveGroup(prevMsg, msg)}
                  isGroupedWithNext={isSameConsecutiveGroup(msg, nextMsg)}
                  onReact={onReact}
                  onViewProfile={onViewProfile}
                  onViewSeenBy={onViewSeenBy}
                  onViewImage={onViewImage}
                  onOpenEmojiPicker={onOpenEmojiPicker}
                />
              );
            })}
          </>
        )}
      </div>

      {/* Live Typing Indicator Bar (pinned cleanly above composer) */}
      <TypingIndicator users={typing} />

      {/* Input Area - Pinned cleanly above keyboard / bottom nav bar */}
      <div
        className="relative border-t border-gray-200 px-2.5 py-2 md:p-4 bg-white shadow-lg flex-shrink-0 z-10"
        style={{ paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))' }}
      >
        {/* @Mention Suggestions Popup */}
        {showMentionMenu && (
          <div className="absolute bottom-full left-2 right-2 md:left-4 md:right-4 max-w-2xl mx-auto mb-1.5 bg-white border border-gray-200 rounded-xl shadow-2xl overflow-hidden z-30">
            <div className="flex items-center justify-between px-3 py-1.5 bg-gradient-to-r from-blue-50 to-purple-50 border-b border-gray-100">
              <span className="text-xs font-bold text-gray-700">
                @ Mention online member ({filteredMembers.length})
              </span>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setManualPickerOpen(false);
                  if (mentionQueryKey) setDismissedQuery(mentionQueryKey);
                }}
                className="text-gray-400 hover:text-gray-700 text-xs font-bold px-1.5 py-0.5 rounded"
                aria-label="Close mention suggestions"
              >
                ✕
              </button>
            </div>

            <div className="max-h-48 overflow-y-auto overscroll-contain touch-pan-y divide-y divide-gray-100">
              {filteredMembers.length === 0 && !showBotOption ? (
                <p className="px-3 py-3 text-xs md:text-sm text-gray-500 text-center">
                  No matching online members in this room
                </p>
              ) : (
                <>
                  {filteredMembers.length === 0 && (
                    <p className="px-3 py-2 text-xs text-gray-500 bg-gray-50/70">
                      No other members online in this room right now
                    </p>
                  )}
                  {suggestionItems.map((item, idx) => {
                    const active = idx === highlightedIndex;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => insertMentionUsername(item.username, isTypingMention)}
                        className={`w-full flex items-center gap-2.5 px-3 py-2 text-left transition ${
                          active ? 'bg-blue-50 text-blue-700' : 'hover:bg-gray-50 text-gray-800'
                        }`}
                      >
                        {item.type === 'bot' ? (
                          <div className="flex items-center justify-center h-7 w-7 rounded-full bg-gradient-to-br from-violet-400 to-purple-600 text-white text-sm font-bold flex-shrink-0">
                            🤖
                          </div>
                        ) : (
                          <UserAvatar
                            src={item.profilePicture}
                            alt={item.username}
                            imgClassName="w-7 h-7 rounded-full object-cover border border-gray-200 flex-shrink-0"
                            fallbackClassName="w-7 h-7 border border-gray-200 flex-shrink-0"
                          />
                        )}
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold truncate">
                            {item.type === 'bot' ? item.label : `@${item.username}`}
                          </p>
                          <p className="text-xs text-gray-500 truncate">
                            {item.type === 'bot' ? item.subtitle : '● Online in room'}
                          </p>
                        </div>
                        <span className="text-xs text-blue-600 font-semibold flex-shrink-0">Tag</span>
                      </button>
                    );
                  })}
                </>
              )}
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-1.5 md:space-y-2 max-w-7xl mx-auto">
          {(imageError || processingImage || pendingImage) && (
            <div className="flex items-center gap-2.5 px-2.5 py-2 rounded-xl border border-gray-200 bg-gray-50">
              {imageError ? (
                <>
                  <span className="text-xs md:text-sm text-red-600 font-medium flex-1 truncate">{imageError}</span>
                  <button
                    type="button"
                    onClick={() => setImageError('')}
                    className="text-gray-400 hover:text-gray-700 text-sm font-bold px-1.5 py-0.5 rounded"
                    aria-label="Dismiss photo error"
                  >
                    ✕
                  </button>
                </>
              ) : processingImage ? (
                <div className="flex items-center gap-2 text-xs md:text-sm text-gray-600 font-medium py-1">
                  <span className="inline-block animate-spin">⏳</span>
                  <span>Preparing photo...</span>
                </div>
              ) : pendingImage ? (
                <>
                  <img
                    src={pendingImage.dataUrl}
                    alt={pendingImage.name}
                    className="w-12 h-12 rounded-lg object-cover border border-gray-200 flex-shrink-0 shadow-sm"
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-xs md:text-sm font-semibold text-gray-800 truncate">{pendingImage.name}</p>
                    <p className="text-[11px] text-gray-500">Photo ready — add a caption or tap Send</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setPendingImage(null);
                      setImageError('');
                    }}
                    className="text-gray-500 hover:text-red-600 text-sm font-bold px-2 py-1 rounded-lg hover:bg-white transition flex-shrink-0"
                    title="Remove selected photo"
                    aria-label="Remove selected photo"
                  >
                    ✕
                  </button>
                </>
              ) : null}
            </div>
          )}

          <div className="flex items-center gap-1.5 md:gap-2.5">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif,image/*"
              onChange={handleFileInputChange}
              className="hidden"
            />
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setManualPickerOpen((prev) => !prev);
                setDismissedQuery(null);
              }}
              className={`w-9 h-9 md:w-10 md:h-10 rounded-full flex items-center justify-center font-bold text-base transition flex-shrink-0 border ${
                showMentionMenu
                  ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                  : 'bg-gray-100 hover:bg-blue-50 text-blue-600 border-gray-200'
              }`}
              title={`Mention online member (${onlineTargets.length} online)`}
              aria-label="Mention online member"
            >
              @
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={processingImage}
              className={`w-9 h-9 md:w-10 md:h-10 rounded-full flex items-center justify-center transition flex-shrink-0 border ${
                pendingImage
                  ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                  : 'bg-gray-100 hover:bg-blue-50 text-blue-600 border-gray-200'
              } disabled:opacity-50`}
              title="Upload photo"
              aria-label="Upload photo"
            >
              {processingImage ? (
                <span className="text-xs animate-spin">⏳</span>
              ) : (
                <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3 9a2 2 0 012-2h2l1.5-2h7L17 7h2a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
                  <circle cx="12" cy="13" r="3.5" />
                </svg>
              )}
            </button>
            <input
              ref={inputRef}
              type="text"
              value={input}
              onChange={handleInputChange}
              onClick={syncCursorPosition}
              onKeyUp={syncCursorPosition}
              onKeyDown={handleKeyDown}
              onPaste={handlePasteImage}
              onFocus={() => {
                if (isNearBottomRef.current) {
                  setTimeout(scrollToBottom, 120);
                }
              }}
              placeholder={pendingImage ? 'Add a caption (optional)...' : 'Message, @mention, or say riv / rivo...'}
              className="flex-1 min-w-0 border border-gray-300 rounded-full px-3.5 md:px-4 py-2 md:py-2.5 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition bg-gray-50 text-gray-800 text-base md:text-sm"
            />
            <button
              type="submit"
              disabled={processingImage || (!input.trim() && !pendingImage)}
              className="bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-600 hover:to-blue-700 text-white px-4 md:px-6 py-2 md:py-2.5 rounded-full transition font-semibold shadow-md hover:shadow-lg transform hover:scale-105 active:scale-95 text-base md:text-sm flex-shrink-0 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
            >
              Send
            </button>
          </div>
          <p className="text-sm md:text-xs text-gray-500 flex items-center gap-1 px-1 hidden md:flex">
            <span>💡</span> <span className="hidden lg:inline">Tip: Say &quot;rivo&quot; / &quot;riv&quot; to talk to AI, type @ to mention, or use 📷 to share a photo</span>
          </p>
        </form>
      </div>
    </div>
  );
};

export default ChatWindow;
