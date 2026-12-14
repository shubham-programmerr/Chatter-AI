import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import MessageBubble from './MessageBubble';
import TypingIndicator from './TypingIndicator';
import VoiceMessagePlayer from './VoiceMessagePlayer';
import { UserAvatar } from '../Common/DemoPersonAvatar';
import {
  applyMentionSelection,
  filterMentionSuggestions,
  findActiveMentionQuery,
  getOnlineMentionTargets,
  isBotTriggerMessage,
  splitMessageWithMentions
} from '../../utils/mentions';
import { processChatImageFile } from '../../utils/imageUpload';
import { computeConsecutiveGrouping } from '../../utils/messageGrouping';
import { formatReplyPreviewData } from '../../utils/replyPreview';
import {
  MAX_VOICE_DATA_URL_CHARS,
  MAX_VOICE_DURATION_SEC,
  blobToAudioDataUrl,
  formatAudioDuration,
  getSupportedAudioMimeType,
  isVoiceRecordingSupported,
  normalizeAudioMime
} from '../../utils/voiceUpload';

const SendIcon = () => (
  <svg className="w-5 h-5 translate-x-[1px]" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M3.478 2.405a.75.75 0 00-.926.94l2.432 7.905H13.5a.75.75 0 010 1.5H4.984l-2.432 7.905a.75.75 0 00.926.94 60.519 60.519 0 0018.445-8.986.75.75 0 000-1.218A60.517 60.517 0 003.478 2.405z" />
  </svg>
);

const getEditableText = (el) => {
  if (!el) return '';
  const text = (el.textContent || '').replace(/\u00a0/g, ' ');
  return text === '\n' && el.childNodes.length <= 1 ? '' : text;
};

const getEditableCaretOffset = (el) => {
  if (!el || typeof window === 'undefined') return 0;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return getEditableText(el).length;
  const range = sel.getRangeAt(0);
  if (!el.contains(range.endContainer)) return getEditableText(el).length;
  const preRange = range.cloneRange();
  preRange.selectNodeContents(el);
  preRange.setEnd(range.endContainer, range.endOffset);
  return preRange.toString().replace(/\u00a0/g, ' ').length;
};

const setEditableCaretOffset = (el, targetOffset) => {
  if (!el || typeof window === 'undefined' || typeof document === 'undefined') return;
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  let remaining = Math.max(0, targetOffset);
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
  let node = walker.nextNode();
  while (node) {
    const len = node.nodeValue ? node.nodeValue.length : 0;
    if (remaining <= len) {
      range.setStart(node, remaining);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
      return;
    }
    remaining -= len;
    node = walker.nextNode();
  }
  range.selectNodeContents(el);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
};

const ReplyComposerBanner = ({ replyingTo, onCancel }) => {
  const preview = formatReplyPreviewData(replyingTo);
  if (!preview) return null;

  return (
    <div
      className={`flex items-center gap-2.5 px-3 py-2 rounded-xl border border-gray-200 dark:border-slate-700 border-l-4 ${
        preview.isBot
          ? 'border-l-purple-500 bg-purple-50/70 dark:bg-purple-950/40'
          : 'border-l-blue-500 bg-blue-50/70 dark:bg-blue-950/40'
      }`}
      role="status"
      aria-label={`Replying to ${preview.senderLabel}`}
    >
      <span className="text-sm flex-shrink-0" aria-hidden="true">↩️</span>
      <div className="flex-1 min-w-0">
        <p className={`text-xs font-bold truncate ${preview.isBot ? 'text-purple-700 dark:text-purple-300' : 'text-blue-700 dark:text-blue-300'}`}>
          Replying to {preview.senderLabel}
        </p>
        <p className="text-xs text-gray-600 dark:text-slate-300 truncate">
          {preview.previewText || 'Message'}
        </p>
      </div>
      <button
        type="button"
        onClick={onCancel}
        className="text-gray-400 hover:text-gray-700 dark:text-slate-400 dark:hover:text-slate-100 text-sm font-bold px-1.5 py-0.5 rounded-lg hover:bg-white dark:hover:bg-slate-800 transition flex-shrink-0"
        title="Cancel reply"
        aria-label="Cancel reply"
      >
        ✕
      </button>
    </div>
  );
};

const EditComposerBanner = ({ editingMessage, error, onCancel }) => {
  const preview = formatReplyPreviewData(editingMessage);
  if (!preview) return null;

  return (
    <div
      className="flex items-center gap-2.5 px-3 py-2 rounded-xl border border-amber-200 dark:border-amber-800/70 border-l-4 border-l-amber-500 bg-amber-50/80 dark:bg-amber-950/40"
      role="status"
      aria-label="Editing message"
    >
      <span className="text-sm flex-shrink-0" aria-hidden="true">✏️</span>
      <div className="flex-1 min-w-0">
        <p className="text-xs font-bold text-amber-800 dark:text-amber-300 truncate">
          Editing message
        </p>
        <p className={`text-xs truncate ${error ? 'text-red-600 dark:text-red-400 font-medium' : 'text-gray-600 dark:text-slate-300'}`}>
          {error || preview.previewText || 'Caption'}
        </p>
      </div>
      <button
        type="button"
        onClick={onCancel}
        className="text-gray-400 hover:text-gray-700 dark:text-slate-400 dark:hover:text-slate-100 text-sm font-bold px-1.5 py-0.5 rounded-lg hover:bg-white dark:hover:bg-slate-800 transition flex-shrink-0"
        title="Cancel editing"
        aria-label="Cancel editing"
      >
        ✕
      </button>
    </div>
  );
};

const PinnedMessageBar = ({
  pinnedMessage,
  canUnpin,
  unpinning,
  jumpHint,
  onJump,
  onUnpin
}) => {
  const preview = formatReplyPreviewData(pinnedMessage);
  if (!pinnedMessage?.messageId || !preview) return null;

  return (
    <div className="flex items-center gap-2 px-3 py-1.5 border-b border-gray-200 dark:border-slate-800 bg-amber-50/75 dark:bg-slate-900/95 backdrop-blur-sm flex-shrink-0 z-10">
      <button
        type="button"
        onClick={onJump}
        className="flex-1 min-w-0 flex items-center gap-2 text-left rounded-lg px-1.5 py-0.5 hover:bg-amber-100/70 dark:hover:bg-slate-800 transition"
        title="Jump to pinned message"
      >
        <span className="text-sm flex-shrink-0" aria-hidden="true">📌</span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-bold text-amber-800 dark:text-amber-300 truncate">
              Pinned · {preview.senderLabel}
            </span>
          </div>
          <p className="text-xs text-gray-700 dark:text-slate-300 truncate">
            {jumpHint || preview.previewText || 'Pinned message'}
          </p>
        </div>
      </button>
      {canUnpin && (
        <button
          type="button"
          onClick={onUnpin}
          disabled={unpinning}
          className="text-gray-400 hover:text-red-600 dark:text-slate-400 dark:hover:text-red-400 text-xs font-bold px-2 py-1 rounded-lg hover:bg-white dark:hover:bg-slate-800 transition flex-shrink-0 disabled:opacity-50"
          title="Unpin message"
          aria-label="Unpin message"
        >
          {unpinning ? '...' : '✕'}
        </button>
      )}
    </div>
  );
};

const ChatWindow = ({
  messages,
  typing,
  currentUser,
  onlineUsers = [],
  isDM = false,
  isReadOnly = false,
  readOnlyBanner = '',
  dmPeerUsername = '',
  pendingMention = null,
  onPendingMentionConsumed,
  onSendMessage,
  onReact,
  onDeleteMessage,
  onEditMessage,
  onStartEditMessage,
  onCancelEdit,
  editingMessage = null,
  pinnedMessage = null,
  canManageRoom = false,
  canInviteFriends = false,
  onPinMessage,
  onUnpinMessage,
  onAskBotPhoto,
  onOpenInviteFriends,
  onRespondRoomInvite,
  onEnterInvitedRoom,
  onViewProfile,
  onViewSeenBy,
  onViewImage,
  onOpenEmojiPicker,
  replyingTo = null,
  onReplyMessage,
  onCancelReply,
  onStartTyping,
  onStopTyping,
  hasMoreOlder = false,
  loadingOlder = false,
  onLoadOlder,
  isSyncingMessages = false
}) => {
  const [input, setInput] = useState('');
  const [cursorPos, setCursorPos] = useState(0);
  const [manualPickerOpen, setManualPickerOpen] = useState(false);
  const [dismissedQuery, setDismissedQuery] = useState(null);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [pendingImage, setPendingImage] = useState(null);
  const [processingImage, setProcessingImage] = useState(false);
  const [pendingAudio, setPendingAudio] = useState(null);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [encodingAudio, setEncodingAudio] = useState(false);
  const [attachmentError, setAttachmentError] = useState('');
  const [editError, setEditError] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [unpinning, setUnpinning] = useState(false);
  const [pinnedJumpHint, setPinnedJumpHint] = useState('');
  const [showPlusMenu, setShowPlusMenu] = useState(false);
  const [highlightedMessageId, setHighlightedMessageId] = useState('');
  const [scrolledUnreadCount, setScrolledUnreadCount] = useState(0);
  const [scrolledUnreadHasMention, setScrolledUnreadHasMention] = useState(false);
  const [isScrolledUp, setIsScrolledUp] = useState(false);
  const highlightTimerRef = useRef(null);
  const pinHintTimerRef = useRef(null);
  const lastTailKeyRef = useRef(null);
  const prevEditingIdRef = useRef(null);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current);
      }
      if (pinHintTimerRef.current) {
        clearTimeout(pinHintTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (replyingTo?._id) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [replyingTo?._id]);

  useEffect(() => {
    const nextEditId = editingMessage?._id ? String(editingMessage._id) : null;
    const prevEditId = prevEditingIdRef.current;
    prevEditingIdRef.current = nextEditId;

    if (nextEditId) {
      const nextText = typeof editingMessage.content === 'string' ? editingMessage.content : '';
      setInput(nextText);
      setCursorPos(nextText.length);
      setEditError('');
      setPendingImage(null);
      setPendingAudio(null);
      setAttachmentError('');
      setShowPlusMenu(false);
      requestAnimationFrame(() => {
        if (inputRef.current) {
          inputRef.current.textContent = nextText;
          inputRef.current.focus();
          setEditableCaretOffset(inputRef.current, nextText.length);
        }
      });
    } else if (prevEditId) {
      setInput('');
      setCursorPos(0);
      setEditError('');
      if (inputRef.current) {
        inputRef.current.textContent = '';
      }
    }
  }, [editingMessage?._id, editingMessage?.content]);

  const handleJumpToMessage = useCallback((targetMessageId) => {
    if (!targetMessageId || !messagesContainerRef.current) return false;
    const targetStr = String(targetMessageId);
    const candidates = messagesContainerRef.current.querySelectorAll('[data-message-id]');
    let targetEl = null;
    for (const el of candidates) {
      if (el.getAttribute('data-message-id') === targetStr) {
        targetEl = el;
        break;
      }
    }
    if (!targetEl) return false;

    targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightedMessageId(targetStr);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => {
      setHighlightedMessageId('');
      highlightTimerRef.current = null;
    }, 1500);
    return true;
  }, []);

  const handleJumpToPinned = useCallback(() => {
    if (!pinnedMessage?.messageId) return;
    const found = handleJumpToMessage(pinnedMessage.messageId);
    if (!found) {
      setPinnedJumpHint('In older history — tap Load older messages');
      if (pinHintTimerRef.current) clearTimeout(pinHintTimerRef.current);
      pinHintTimerRef.current = setTimeout(() => {
        setPinnedJumpHint('');
        pinHintTimerRef.current = null;
      }, 2800);
    }
  }, [pinnedMessage?.messageId, handleJumpToMessage]);

  const handleUnpin = async () => {
    if (!onUnpinMessage || unpinning) return;
    setUnpinning(true);
    try {
      await onUnpinMessage();
    } finally {
      setUnpinning(false);
    }
  };

  const voiceSupported = useMemo(() => isVoiceRecordingSupported(), []);
  const supportsPlainTextOnly = useMemo(() => {
    if (typeof document === 'undefined') return false;
    const probe = document.createElement('div');
    probe.contentEditable = 'plaintext-only';
    return probe.contentEditable === 'plaintext-only';
  }, []);

  const inputRef = useRef(null);
  const fileInputRef = useRef(null);
  const plusMenuContainerRef = useRef(null);
  const messagesContainerRef = useRef(null);
  const prependAnchorRef = useRef(null);
  const didRestorePrependRef = useRef(false);
  const prevMessagesCountRef = useRef(0);
  const isNearBottomRef = useRef(true);
  const lastTypingEmitAtRef = useRef(0);
  const stopTypingTimerRef = useRef(null);
  const isTypingActiveRef = useRef(false);
  const mediaRecorderRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const audioChunksRef = useRef([]);
  const recordTimerRef = useRef(null);
  const recordStartMsRef = useRef(0);
  const recordOutcomeRef = useRef('preview');
  const latestInputRef = useRef(input);
  const latestPendingImageRef = useRef(pendingImage);

  latestInputRef.current = input;
  latestPendingImageRef.current = pendingImage;

  const releaseRecordingResources = useCallback(() => {
    if (recordTimerRef.current) {
      clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
    mediaRecorderRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      recordOutcomeRef.current = 'cancel';
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore stop errors during unmount cleanup
        }
      }
      releaseRecordingResources();
    };
  }, [releaseRecordingResources]);

  useEffect(() => {
    if (!showPlusMenu) return undefined;
    const handlePointerDown = (e) => {
      if (plusMenuContainerRef.current && !plusMenuContainerRef.current.contains(e.target)) {
        setShowPlusMenu(false);
      }
    };
    const handleEsc = (e) => {
      if (e.key === 'Escape') {
        setShowPlusMenu(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [showPlusMenu]);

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
      if (isRecording) return;
      if (!hasText) {
        triggerStopTyping();
        return;
      }

      const now = Date.now();
      if (!isTypingActiveRef.current || now - lastTypingEmitAtRef.current >= 1500) {
        isTypingActiveRef.current = true;
        lastTypingEmitAtRef.current = now;
        onStartTyping?.('typing');
      }

      if (stopTypingTimerRef.current) {
        clearTimeout(stopTypingTimerRef.current);
      }
      stopTypingTimerRef.current = setTimeout(() => {
        triggerStopTyping();
      }, 2200);
    },
    [isRecording, onStartTyping, triggerStopTyping]
  );

  // Broadcast live "recording audio" indicator with heartbeat while voice recording is active
  useEffect(() => {
    if (!isRecording) return undefined;
    if (stopTypingTimerRef.current) {
      clearTimeout(stopTypingTimerRef.current);
      stopTypingTimerRef.current = null;
    }
    isTypingActiveRef.current = false;
    lastTypingEmitAtRef.current = 0;
    onStartTyping?.('recording');

    const heartbeat = setInterval(() => {
      onStartTyping?.('recording');
    }, 1800);

    return () => {
      clearInterval(heartbeat);
      onStopTyping?.();
    };
  }, [isRecording, onStartTyping, onStopTyping]);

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

  const messageGroupingFlags = useMemo(
    () => computeConsecutiveGrouping(messages),
    [messages]
  );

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
    if (isDM || !showMentionMenu) return false;
    const query = isTypingMention ? activeMention.query.trim().toLowerCase() : '';
    return !query || 'rivo'.includes(query) || 'riv'.includes(query) || 'bot'.includes(query) || 'ai'.includes(query) || 'chatterai'.includes(query);
  }, [isDM, showMentionMenu, isTypingMention, activeMention]);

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

  const handleScrollToLatest = useCallback(() => {
    const container = messagesContainerRef.current;
    isNearBottomRef.current = true;
    setIsScrolledUp(false);
    setScrolledUnreadCount(0);
    setScrolledUnreadHasMention(false);
    if (container) {
      container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
    }
  }, []);

  const handleMessagesScroll = () => {
    const container = messagesContainerRef.current;
    if (!container) return;
    const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    isNearBottomRef.current = distanceFromBottom < 120;
    setIsScrolledUp(distanceFromBottom > 180);
    if (distanceFromBottom < 75) {
      setScrolledUnreadCount(0);
      setScrolledUnreadHasMention(false);
    }
  };

  const firstMessageId = messages[0]?._id || null;
  useLayoutEffect(() => {
    const anchor = prependAnchorRef.current;
    const container = messagesContainerRef.current;
    const prevCount = prevMessagesCountRef.current;
    prevMessagesCountRef.current = messages.length;

    const getTailKey = (msg) => (msg ? msg.clientMsgId || (msg._id ? String(msg._id) : null) : null);
    const nextTailKey = messages.length > 0 ? getTailKey(messages[messages.length - 1]) : null;
    const prevTailKey = lastTailKeyRef.current;

    if (anchor && container && firstMessageId && firstMessageId !== anchor.firstId) {
      const heightDiff = container.scrollHeight - anchor.prevScrollHeight;
      container.scrollTop = anchor.prevScrollTop + Math.max(0, heightDiff);
      prependAnchorRef.current = null;
      didRestorePrependRef.current = true;
      lastTailKeyRef.current = nextTailKey;
      return;
    }

    // Snap directly to bottom before first paint when entering a room (or switching rooms cleanly)
    const prevTailMissing = Boolean(
      prevTailKey && messages.length > 0 && !messages.some((m) => getTailKey(m) === prevTailKey)
    );
    if (((prevCount === 0 && messages.length > 0) || prevTailMissing) && container) {
      container.scrollTop = container.scrollHeight;
      isNearBottomRef.current = true;
      setIsScrolledUp(false);
      setScrolledUnreadCount(0);
      setScrolledUnreadHasMention(false);
      didRestorePrependRef.current = true;
      lastTailKeyRef.current = nextTailKey;
      return;
    }

    if (messages.length === 0) {
      lastTailKeyRef.current = null;
      setScrolledUnreadCount(0);
      setScrolledUnreadHasMention(false);
      setIsScrolledUp(false);
      return;
    }

    if (prevTailKey && nextTailKey && nextTailKey !== prevTailKey) {
      const prevIdx = messages.findIndex((m) => getTailKey(m) === prevTailKey);
      if (prevIdx >= 0 && !isNearBottomRef.current) {
        const myId = currentUser?._id ? String(currentUser._id) : '';
        const appended = messages
          .slice(prevIdx + 1)
          .filter((m) => !m?.isPending && (!myId || String(m?.sender?._id || '') !== myId));

        if (appended.length > 0) {
          setScrolledUnreadCount((prev) => prev + appended.length);
          if (currentUser?.username) {
            const hasMention = appended.some((m) =>
              splitMessageWithMentions(m?.content || '', [], currentUser.username).some(
                (seg) => seg.isMention && seg.isSelf
              )
            );
            if (hasMention) {
              setScrolledUnreadHasMention(true);
            }
          }
        }
      } else if (isNearBottomRef.current) {
        setScrolledUnreadCount(0);
        setScrolledUnreadHasMention(false);
      }
    }

    lastTailKeyRef.current = nextTailKey;
  }, [firstMessageId, messages, currentUser?._id, currentUser?.username]);

  useEffect(() => {
    if (didRestorePrependRef.current) {
      didRestorePrependRef.current = false;
      return;
    }
    if (isNearBottomRef.current) {
      requestAnimationFrame(scrollToBottom);
    }
  }, [messages.length, typing.length, scrollToBottom]);

  const handleTriggerLoadOlder = () => {
    if (!onLoadOlder || loadingOlder) return;
    const container = messagesContainerRef.current;
    if (container) {
      prependAnchorRef.current = {
        prevScrollHeight: container.scrollHeight,
        prevScrollTop: container.scrollTop,
        firstId: messages[0]?._id || null
      };
    }
    onLoadOlder();
  };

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

  useEffect(() => {
    if (!isRecording && inputRef.current && getEditableText(inputRef.current) !== input) {
      inputRef.current.textContent = input;
    }
  }, [isRecording, input]);

  const insertMentionUsername = useCallback(
    (username, preferActiveQuery = true) => {
      const currentPos = inputRef.current ? getEditableCaretOffset(inputRef.current) : cursorPos;
      const match = preferActiveQuery ? findActiveMentionQuery(input, currentPos) : null;
      const { nextText, nextCursor } = applyMentionSelection(input, match, username, currentPos);

      if (inputRef.current && getEditableText(inputRef.current) !== nextText) {
        inputRef.current.textContent = nextText;
      }
      setInput(nextText);
      setCursorPos(nextCursor);
      setManualPickerOpen(false);
      setDismissedQuery(null);
      notifyTypingActivity(nextText.trim().length > 0);

      requestAnimationFrame(() => {
        if (inputRef.current) {
          inputRef.current.focus();
          setEditableCaretOffset(inputRef.current, nextCursor);
        }
      });
    },
    [input, cursorPos, notifyTypingActivity]
  );

  // Consume quick `@` mentions triggered from OnlineUsers sidebar or Ask Rivo Photo shortcut
  useEffect(() => {
    if (!pendingMention?.username) return;
    if (pendingMention.avoidDuplicateBotTag && isBotTriggerMessage(input)) {
      requestAnimationFrame(() => inputRef.current?.focus());
    } else {
      insertMentionUsername(pendingMention.username, true);
    }
    onPendingMentionConsumed?.();
  }, [pendingMention, input, insertMentionUsername, onPendingMentionConsumed]);

  const handleInputChange = (e) => {
    const el = e.currentTarget;
    const nextValue = getEditableText(el);
    if (!nextValue && el.innerHTML) {
      el.innerHTML = '';
    }
    const nextPos = getEditableCaretOffset(el);
    setInput(nextValue);
    setCursorPos(nextPos);
    setDismissedQuery(null);
    notifyTypingActivity(nextValue.trim().length > 0);
  };

  const syncCursorPosition = (e) => {
    setCursorPos(getEditableCaretOffset(e.currentTarget));
  };

  const handleSelectedImageFile = useCallback(async (file) => {
    if (!file) return;
    setAttachmentError('');
    setProcessingImage(true);
    try {
      const processed = await processChatImageFile(file);
      setPendingImage(processed);
      requestAnimationFrame(() => inputRef.current?.focus());
    } catch (err) {
      setAttachmentError(err?.message || 'Failed to process photo.');
    } finally {
      setProcessingImage(false);
    }
  }, []);

  const sendComposedMessage = useCallback(
    (textValue, { fileUrl = '', audioUrl = '', audioDuration = 0 } = {}) => {
      const trimmed = typeof textValue === 'string' ? textValue.trim() : '';
      if (!trimmed && !fileUrl && !audioUrl) return;

      isNearBottomRef.current = true;
      triggerStopTyping();
      onSendMessage(textValue, { fileUrl, audioUrl, audioDuration });
      setInput('');
      setCursorPos(0);
      setPendingImage(null);
      setPendingAudio(null);
      setAttachmentError('');
      setManualPickerOpen(false);
      setDismissedQuery(null);
      setShowPlusMenu(false);
      requestAnimationFrame(scrollToBottom);
    },
    [onSendMessage, scrollToBottom, triggerStopTyping]
  );

  const finishRecording = useCallback(
    (outcome = 'preview') => {
      recordOutcomeRef.current = outcome;
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
          return;
        } catch {
          // Fall through to resource cleanup below
        }
      }
      setIsRecording(false);
      releaseRecordingResources();
    },
    [releaseRecordingResources]
  );

  const handleStartRecording = useCallback(async () => {
    if (isRecording || processingImage || encodingAudio) return;
    setShowPlusMenu(false);

    if (!voiceSupported) {
      setAttachmentError('Voice recording is not supported in this browser or requires HTTPS.');
      return;
    }

    setAttachmentError('');
    setPendingAudio(null);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferredMime = getSupportedAudioMimeType();
      let recorder;
      try {
        recorder = preferredMime
          ? new MediaRecorder(stream, { mimeType: preferredMime, audioBitsPerSecond: 24000 })
          : new MediaRecorder(stream, { audioBitsPerSecond: 24000 });
      } catch {
        recorder = preferredMime
          ? new MediaRecorder(stream, { mimeType: preferredMime })
          : new MediaRecorder(stream);
      }

      mediaStreamRef.current = stream;
      mediaRecorderRef.current = recorder;
      audioChunksRef.current = [];
      recordOutcomeRef.current = 'preview';
      recordStartMsRef.current = Date.now();
      setRecordingSeconds(0);
      setIsRecording(true);

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      recorder.onerror = () => {
        setIsRecording(false);
        releaseRecordingResources();
        setAttachmentError('Microphone recording failed. Please try again.');
      };

      recorder.onstop = async () => {
        const outcome = recordOutcomeRef.current;
        const elapsedSec = Math.max(
          0.1,
          Math.round(((Date.now() - recordStartMsRef.current) / 1000) * 10) / 10
        );
        const chunks = audioChunksRef.current;
        audioChunksRef.current = [];
        setIsRecording(false);
        releaseRecordingResources();

        if (outcome === 'cancel') return;

        const safeMime = normalizeAudioMime(recorder.mimeType || preferredMime || chunks[0]?.type);
        const blob = new Blob(chunks, { type: safeMime });
        if (elapsedSec < 0.4 || blob.size < 100) {
          setAttachmentError('Voice message was too short. Please hold/speak a little longer.');
          return;
        }

        setEncodingAudio(true);
        try {
          const dataUrl = await blobToAudioDataUrl(blob);
          if (dataUrl.length > MAX_VOICE_DATA_URL_CHARS) {
            setAttachmentError('Voice message exceeded the maximum size limit.');
            return;
          }

          if (outcome === 'send') {
            sendComposedMessage(latestInputRef.current, {
              fileUrl: latestPendingImageRef.current?.dataUrl || '',
              audioUrl: dataUrl,
              audioDuration: elapsedSec
            });
          } else {
            setPendingAudio({ dataUrl, duration: elapsedSec });
          }
        } catch (err) {
          setAttachmentError(err?.message || 'Could not prepare voice message.');
        } finally {
          setEncodingAudio(false);
        }
      };

      recordTimerRef.current = setInterval(() => {
        const elapsed = Math.floor((Date.now() - recordStartMsRef.current) / 1000);
        setRecordingSeconds(elapsed);
        if (elapsed >= MAX_VOICE_DURATION_SEC) {
          recordOutcomeRef.current = 'preview';
          if (recorder.state !== 'inactive') {
            try {
              recorder.stop();
            } catch {
              // Ignore timer stop errors
            }
          }
        }
      }, 250);

      recorder.start(250);
    } catch (err) {
      releaseRecordingResources();
      setIsRecording(false);
      if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
        setAttachmentError('Microphone permission denied. Please allow mic access in your browser.');
      } else if (err?.name === 'NotFoundError' || err?.name === 'DevicesNotFoundError') {
        setAttachmentError('No microphone device found.');
      } else {
        setAttachmentError('Could not access microphone.');
      }
    }
  }, [encodingAudio, isRecording, processingImage, releaseRecordingResources, sendComposedMessage, voiceSupported]);

  const handleFileInputChange = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) {
      handleSelectedImageFile(file);
    }
  };

  const handleComposerPaste = (e) => {
    const items = e.clipboardData?.items;
    if (items) {
      for (const item of items) {
        if (item.kind === 'file' && item.type?.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            handleSelectedImageFile(file);
            return;
          }
        }
      }
    }

    if (!supportsPlainTextOnly) {
      const text = e.clipboardData?.getData('text/plain');
      if (typeof text === 'string') {
        e.preventDefault();
        if (typeof document !== 'undefined') {
          document.execCommand('insertText', false, text);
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

  const handleSubmit = async (e) => {
    e?.preventDefault?.();
    if (processingImage || encodingAudio || savingEdit) return;

    if (editingMessage?._id) {
      const trimmed = typeof input === 'string' ? input.trim() : '';
      if (!trimmed && !editingMessage.fileUrl && !editingMessage.audioUrl) {
        setEditError('Message cannot be empty');
        return;
      }
      if (trimmed === (editingMessage.content || '').trim()) {
        setInput('');
        setCursorPos(0);
        if (inputRef.current) inputRef.current.textContent = '';
        onCancelEdit?.();
        return;
      }
      if (!onEditMessage) return;

      setSavingEdit(true);
      setEditError('');
      try {
        await onEditMessage(editingMessage._id, trimmed);
        setInput('');
        setCursorPos(0);
        if (inputRef.current) inputRef.current.textContent = '';
        triggerStopTyping();
      } catch (err) {
        setEditError(err?.response?.data?.error || err?.message || 'Failed to save edit');
      } finally {
        setSavingEdit(false);
      }
      return;
    }

    sendComposedMessage(input, {
      fileUrl: pendingImage?.dataUrl || '',
      audioUrl: pendingAudio?.dataUrl || '',
      audioDuration: pendingAudio?.duration || 0
    });
  };

  const handleKeyDown = (e) => {
    if (showMentionMenu && suggestionItems.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlightedIndex((prev) => (prev + 1) % suggestionItems.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlightedIndex((prev) => (prev - 1 + suggestionItems.length) % suggestionItems.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        const chosen = suggestionItems[highlightedIndex] || suggestionItems[0];
        if (chosen) {
          e.preventDefault();
          insertMentionUsername(chosen.username, isTypingMention);
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setManualPickerOpen(false);
        if (mentionQueryKey) setDismissedQuery(mentionQueryKey);
        return;
      }
    }

    if (e.key === 'Escape' && editingMessage) {
      e.preventDefault();
      onCancelEdit?.();
      return;
    }

    if (e.key === 'Escape' && replyingTo) {
      e.preventDefault();
      onCancelReply?.();
      return;
    }

    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const isEditingMode = Boolean(editingMessage?._id);

  return (
    <div
      className="flex flex-col flex-1 h-full min-h-0 bg-gradient-to-b from-gray-50 to-white dark:from-slate-950 dark:to-slate-900"
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
          e.preventDefault();
        }
      }}
      onDrop={handleDropFile}
    >
      <PinnedMessageBar
        pinnedMessage={pinnedMessage}
        canUnpin={canManageRoom}
        unpinning={unpinning}
        jumpHint={pinnedJumpHint}
        onJump={handleJumpToPinned}
        onUnpin={handleUnpin}
      />

      <div className="relative flex-1 min-h-0 flex flex-col">
        {/* Messages Area - Strictly internal scroll container */}
        <div
          ref={messagesContainerRef}
          onScroll={handleMessagesScroll}
          className="flex-1 overflow-y-auto overflow-x-hidden overscroll-contain touch-pan-y px-2.5 py-2 md:p-4 min-h-0"
          style={{ WebkitOverflowScrolling: 'touch' }}
        >
          {messages.length === 0 ? (
            isSyncingMessages ? (
              <div className="space-y-3 py-2 animate-pulse" aria-label="Loading messages">
                <div className="flex items-end gap-2">
                  <div className="w-7 h-7 rounded-full bg-gray-200 dark:bg-slate-800 flex-shrink-0" />
                  <div className="bg-gray-200 dark:bg-slate-800 rounded-2xl rounded-bl-none h-10 w-44" />
                </div>
                <div className="flex justify-end">
                  <div className="bg-blue-100 dark:bg-blue-950/60 rounded-2xl rounded-br-none h-10 w-36" />
                </div>
                <div className="flex items-end gap-2">
                  <div className="w-7 h-7 rounded-full bg-gray-200 dark:bg-slate-800 flex-shrink-0" />
                  <div className="bg-gray-200 dark:bg-slate-800 rounded-2xl rounded-bl-none h-12 w-56" />
                </div>
                <div className="flex justify-end">
                  <div className="bg-blue-100 dark:bg-blue-950/60 rounded-2xl rounded-br-none h-9 w-28" />
                </div>
              </div>
            ) : (
              <div className="h-full flex items-center justify-center">
                <div className="text-center px-4">
                  <div className="text-4xl md:text-5xl mb-3">💬</div>
                  <p className="text-gray-400 dark:text-slate-500 text-base md:text-base">No messages yet. Start the conversation!</p>
                </div>
              </div>
            )
          ) : (
            <>
              {hasMoreOlder && (
                <div className="flex justify-center mb-3">
                  <button
                    type="button"
                    onClick={handleTriggerLoadOlder}
                    disabled={loadingOlder}
                    className="text-xs font-semibold text-blue-600 dark:text-blue-300 bg-blue-50 dark:bg-slate-800 hover:bg-blue-100 dark:hover:bg-slate-700 border border-blue-200 dark:border-slate-700 px-3.5 py-1.5 rounded-full shadow-sm transition disabled:opacity-60"
                  >
                    {loadingOlder ? '⏳ Loading older messages...' : '⬆️ Load older messages'}
                  </button>
                </div>
              )}
              {messages.map((msg, idx) => {
                const groupFlags = messageGroupingFlags[idx] || {
                  groupedWithPrev: false,
                  groupedWithNext: false
                };
                return (
                  <MessageBubble
                    key={msg.clientMsgId || msg._id}
                    message={msg}
                    isCurrentUser={msg.sender?._id === currentUser?._id}
                    currentUserId={currentUser?._id || ''}
                    dmPeerUsername={dmPeerUsername}
                    isAdminView={Boolean(currentUser?.isAdmin)}
                    isBot={msg.isBot}
                    currentUsername={currentUser?.username}
                    knownMentionNames={knownMentionNames}
                    isLatestOwnMessage={(msg.clientMsgId || msg._id) === latestOwnMessageId}
                    isGroupedWithPrev={groupFlags.groupedWithPrev}
                    isGroupedWithNext={groupFlags.groupedWithNext}
                    onReact={onReact}
                    onDelete={onDeleteMessage}
                    onEdit={onStartEditMessage}
                    pinnedMessageId={pinnedMessage?.messageId || null}
                    canManageRoom={canManageRoom}
                    onPin={onPinMessage}
                    onUnpin={onUnpinMessage}
                    isDM={isDM}
                    isReadOnly={isReadOnly}
                    onAskBotPhoto={isDM ? undefined : onAskBotPhoto}
                    onRespondRoomInvite={onRespondRoomInvite}
                    onEnterInvitedRoom={onEnterInvitedRoom}
                    onViewProfile={onViewProfile}
                    onViewSeenBy={onViewSeenBy}
                    onViewImage={onViewImage}
                    onOpenEmojiPicker={onOpenEmojiPicker}
                    onReply={onReplyMessage}
                    onJumpToMessage={handleJumpToMessage}
                    isHighlighted={highlightedMessageId === String(msg._id)}
                  />
                );
              })}
            </>
          )}
        </div>

        {(scrolledUnreadCount > 0 || isScrolledUp) && messages.length > 0 && (
          <div className="pointer-events-none absolute bottom-3 left-0 right-0 flex justify-center z-20 px-4">
            <button
              type="button"
              onClick={handleScrollToLatest}
              className={`pointer-events-auto inline-flex items-center gap-1.5 rounded-full shadow-lg border transition active:scale-95 ${
                scrolledUnreadCount > 0
                  ? 'px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white border-blue-500 text-xs font-bold'
                  : 'w-9 h-9 justify-center bg-white/95 dark:bg-slate-800/95 hover:bg-gray-50 dark:hover:bg-slate-700 text-gray-700 dark:text-slate-200 border-gray-200 dark:border-slate-700'
              }`}
              aria-label={
                scrolledUnreadCount > 0
                  ? `Jump to ${scrolledUnreadCount} unread message${scrolledUnreadCount === 1 ? '' : 's'}`
                  : 'Scroll to latest messages'
              }
            >
              {scrolledUnreadCount > 0 ? (
                <>
                  {scrolledUnreadHasMention && (
                    <span className="px-1.5 py-0.5 rounded-full bg-amber-400 text-amber-950 text-[10px] font-extrabold leading-none">
                      @
                    </span>
                  )}
                  <span>{scrolledUnreadCount} unread</span>
                  <span aria-hidden="true">↓</span>
                </>
              ) : (
                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2.4" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 14l-7 7m0 0l-7-7m7 7V3" />
                </svg>
              )}
            </button>
          </div>
        )}
      </div>

      {/* Live Typing Indicator Bar (pinned cleanly above composer) */}
      <TypingIndicator users={typing} />

      {/* Input Area - Pinned cleanly above keyboard / bottom nav bar */}
      {isReadOnly ? (
        <div
          className="border-t border-amber-200 dark:border-amber-900/60 bg-amber-50/90 dark:bg-slate-900 px-4 py-3.5 flex-shrink-0 z-10"
          style={{ paddingBottom: 'max(0.85rem, env(safe-area-inset-bottom))' }}
        >
          <div className="max-w-3xl mx-auto flex items-center justify-center gap-2 text-center text-xs md:text-sm font-medium text-amber-800 dark:text-amber-300">
            <span>🔒</span>
            <span>
              {readOnlyBanner ||
                'You are no longer friends — this 1v1 DM is read-only. Send a friend request from a shared room to message again.'}
            </span>
          </div>
        </div>
      ) : (
      <div
        className="relative border-t border-gray-200 dark:border-slate-800 px-2.5 py-2 md:p-4 bg-white dark:bg-slate-900 shadow-lg flex-shrink-0 z-10"
        style={{ paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))' }}
      >
        {/* @Mention Suggestions Popup */}
        {showMentionMenu && (
          <div className="absolute bottom-full left-2 right-2 md:left-4 md:right-4 max-w-2xl mx-auto mb-1.5 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-xl shadow-2xl overflow-hidden z-30">
            <div className="flex items-center justify-between px-3 py-1.5 bg-gradient-to-r from-blue-50 to-purple-50 dark:from-slate-800 dark:to-slate-800 border-b border-gray-100 dark:border-slate-700">
              <span className="text-xs font-bold text-gray-700 dark:text-slate-200">
                @ Mention online member ({filteredMembers.length})
              </span>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setManualPickerOpen(false);
                  if (mentionQueryKey) setDismissedQuery(mentionQueryKey);
                }}
                className="text-gray-400 hover:text-gray-700 dark:text-slate-400 dark:hover:text-slate-200 text-xs font-bold px-1.5 py-0.5 rounded"
                aria-label="Close mention suggestions"
              >
                ✕
              </button>
            </div>

            <div className="max-h-48 overflow-y-auto overscroll-contain touch-pan-y divide-y divide-gray-100 dark:divide-slate-800">
              {filteredMembers.length === 0 && !showBotOption ? (
                <p className="px-3 py-3 text-xs md:text-sm text-gray-500 dark:text-slate-400 text-center">
                  No matching online members in this room
                </p>
              ) : (
                <>
                  {filteredMembers.length === 0 && (
                    <p className="px-3 py-2 text-xs text-gray-500 dark:text-slate-400 bg-gray-50/70 dark:bg-slate-800/70">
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
                          active
                            ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                            : 'hover:bg-gray-50 dark:hover:bg-slate-800 text-gray-800 dark:text-slate-200'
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
                            imgClassName="w-7 h-7 rounded-full object-cover border border-gray-200 dark:border-slate-700 flex-shrink-0"
                            fallbackClassName="w-7 h-7 border border-gray-200 dark:border-slate-700 flex-shrink-0"
                          />
                        )}
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold truncate">
                            {item.type === 'bot' ? item.label : `@${item.username}`}
                          </p>
                          <p className="text-xs text-gray-500 dark:text-slate-400 truncate">
                            {item.type === 'bot' ? item.subtitle : '● Online in room'}
                          </p>
                        </div>
                        <span className="text-xs text-blue-600 dark:text-blue-400 font-semibold flex-shrink-0">Tag</span>
                      </button>
                    );
                  })}
                </>
              )}
            </div>
          </div>
        )}

        <div className="space-y-1.5 md:space-y-2 max-w-7xl mx-auto">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif,image/*"
            onChange={handleFileInputChange}
            className="hidden"
          />

          {(editingMessage || replyingTo || attachmentError || processingImage || encodingAudio || pendingImage || pendingAudio) && (
            <div className="space-y-1.5">
              {editingMessage && (
                <EditComposerBanner
                  editingMessage={editingMessage}
                  error={editError}
                  onCancel={onCancelEdit}
                />
              )}
              {!editingMessage && replyingTo && (
                <ReplyComposerBanner replyingTo={replyingTo} onCancel={onCancelReply} />
              )}
              {attachmentError && (
                <div className="flex items-center gap-2.5 px-3 py-2 rounded-xl border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/50">
                  <span className="text-xs md:text-sm text-red-600 dark:text-red-300 font-medium flex-1 truncate">{attachmentError}</span>
                  <button
                    type="button"
                    onClick={() => setAttachmentError('')}
                    className="text-gray-400 hover:text-gray-700 dark:text-slate-400 dark:hover:text-slate-200 text-sm font-bold px-1.5 py-0.5 rounded"
                    aria-label="Dismiss attachment error"
                  >
                    ✕
                  </button>
                </div>
              )}

              {(processingImage || encodingAudio) && (
                <div className="flex items-center gap-2 px-3 py-2 rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 text-xs md:text-sm text-gray-600 dark:text-slate-300 font-medium">
                  <span className="inline-block animate-spin">⏳</span>
                  <span>{processingImage ? 'Preparing photo...' : 'Preparing voice message...'}</span>
                </div>
              )}

              {pendingImage && (
                <div className="flex items-center gap-2.5 px-2.5 py-2 rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800">
                  <img
                    src={pendingImage.dataUrl}
                    alt={pendingImage.name}
                    className="w-11 h-11 rounded-lg object-cover border border-gray-200 dark:border-slate-700 flex-shrink-0 shadow-sm"
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-xs md:text-sm font-semibold text-gray-800 dark:text-slate-100 truncate">{pendingImage.name}</p>
                    <p className="text-[11px] text-gray-500 dark:text-slate-400">
                      {isDM ? 'Photo ready — add a caption or tap Send' : 'Photo ready — add a caption or tap 🤖 Ask Rivo'}
                    </p>
                  </div>
                  {!isDM && (
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        if (!isBotTriggerMessage(input)) {
                          insertMentionUsername('rivo', false);
                        } else {
                          requestAnimationFrame(() => inputRef.current?.focus());
                        }
                      }}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition flex-shrink-0 border ${
                        isBotTriggerMessage(input)
                          ? 'bg-purple-600 text-white border-purple-600'
                          : 'bg-purple-100 dark:bg-purple-950/70 hover:bg-purple-200 dark:hover:bg-purple-900/70 text-purple-700 dark:text-purple-300 border-purple-200 dark:border-purple-800'
                      }`}
                      title="Ask Rivo AI about this photo"
                    >
                      🤖 Ask Rivo
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setPendingImage(null);
                      setAttachmentError('');
                    }}
                    className="text-gray-500 hover:text-red-600 dark:text-slate-400 dark:hover:text-red-400 text-sm font-bold px-2 py-1 rounded-lg hover:bg-white dark:hover:bg-slate-700 transition flex-shrink-0"
                    title="Remove selected photo"
                    aria-label="Remove selected photo"
                  >
                    ✕
                  </button>
                </div>
              )}

              {pendingAudio && (
                <div className="flex items-center gap-2.5 px-3 py-2 rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800">
                  <div className="flex-1 min-w-0">
                    <VoiceMessagePlayer
                      src={pendingAudio.dataUrl}
                      duration={pendingAudio.duration}
                      variant="preview"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setPendingAudio(null);
                      setAttachmentError('');
                    }}
                    className="text-gray-500 hover:text-red-600 dark:text-slate-400 dark:hover:text-red-400 text-sm font-bold px-2 py-1 rounded-lg hover:bg-white dark:hover:bg-slate-700 transition flex-shrink-0"
                    title="Discard voice message"
                    aria-label="Discard voice message"
                  >
                    ✕
                  </button>
                </div>
              )}
            </div>
          )}

          {isRecording ? (
            <div className="flex items-center gap-1.5 md:gap-2.5">
              <button
                type="button"
                onClick={() => finishRecording('cancel')}
                className="w-10 h-10 rounded-full flex items-center justify-center bg-red-50 dark:bg-red-950/60 hover:bg-red-100 dark:hover:bg-red-900/60 text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900 transition flex-shrink-0"
                title="Cancel recording"
                aria-label="Cancel recording"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                </svg>
              </button>

              <div className="flex-1 min-w-0 flex items-center gap-2 px-4 h-10 rounded-full bg-red-50/80 dark:bg-red-950/50 border border-red-200 dark:border-red-900">
                <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse flex-shrink-0" />
                <span className="text-xs md:text-sm font-semibold text-red-700 dark:text-red-300 tabular-nums flex-shrink-0">
                  {formatAudioDuration(recordingSeconds)}
                </span>
                <span className="text-xs text-red-500 dark:text-red-400 truncate">Recording voice...</span>
              </div>

              <button
                type="button"
                onClick={() => finishRecording('preview')}
                className="w-10 h-10 rounded-full flex items-center justify-center bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-700 dark:text-slate-200 border border-gray-300 dark:border-slate-700 transition flex-shrink-0"
                title="Stop and preview"
                aria-label="Stop recording to preview"
              >
                <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="6" y="6" width="12" height="12" rx="2" />
                </svg>
              </button>

              <button
                type="button"
                onClick={() => finishRecording('send')}
                title="Send voice message"
                aria-label="Send voice message"
                className="w-10 h-10 rounded-full bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-600 hover:to-blue-700 text-white flex items-center justify-center transition shadow-sm hover:shadow active:scale-95 flex-shrink-0"
              >
                <SendIcon />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 md:gap-2.5">
              <div ref={plusMenuContainerRef} className="relative flex-shrink-0">
                {showPlusMenu && !isEditingMode && (
                  <div
                    role="menu"
                    aria-label="Message actions"
                    className="absolute bottom-full left-0 mb-2 w-48 bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-2xl shadow-xl py-1.5 z-30"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setShowPlusMenu(false);
                        fileInputRef.current?.click();
                      }}
                      disabled={processingImage || encodingAudio}
                      className="w-full flex items-center gap-2.5 px-3.5 py-2 text-left text-sm text-gray-700 dark:text-slate-200 hover:bg-blue-50 dark:hover:bg-slate-700 hover:text-blue-700 dark:hover:text-blue-300 transition disabled:opacity-50"
                    >
                      <span className="w-7 h-7 rounded-full bg-blue-50 dark:bg-blue-950/70 text-blue-600 dark:text-blue-400 flex items-center justify-center flex-shrink-0">
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M3 9a2 2 0 012-2h2l1.5-2h7L17 7h2a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
                          <circle cx="12" cy="13" r="3.5" />
                        </svg>
                      </span>
                      <span className="font-medium truncate">
                        {processingImage ? 'Preparing photo...' : pendingImage ? 'Replace photo' : 'Upload photo'}
                      </span>
                    </button>
                    {!isDM && (
                    <button
                      type="button"
                      role="menuitem"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setShowPlusMenu(false);
                        setManualPickerOpen((prev) => !prev);
                        setDismissedQuery(null);
                        requestAnimationFrame(() => inputRef.current?.focus());
                      }}
                      className="w-full flex items-center gap-2.5 px-3.5 py-2 text-left text-sm text-gray-700 dark:text-slate-200 hover:bg-blue-50 dark:hover:bg-slate-700 hover:text-blue-700 dark:hover:text-blue-300 transition"
                    >
                      <span className="w-7 h-7 rounded-full bg-purple-50 dark:bg-purple-950/70 text-purple-600 dark:text-purple-400 flex items-center justify-center font-bold text-sm flex-shrink-0">
                        @
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="font-medium truncate">Mention member</p>
                        <p className="text-[11px] text-gray-400 dark:text-slate-400 truncate">{onlineTargets.length} online</p>
                      </div>
                    </button>
                    )}
                    {canInviteFriends && !isDM && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setShowPlusMenu(false);
                          onOpenInviteFriends?.();
                        }}
                        className="w-full flex items-center gap-2.5 px-3.5 py-2 text-left text-sm text-gray-700 dark:text-slate-200 hover:bg-emerald-50 dark:hover:bg-slate-700 hover:text-emerald-700 dark:hover:text-emerald-300 transition"
                      >
                        <span className="w-7 h-7 rounded-full bg-emerald-50 dark:bg-emerald-950/70 text-emerald-600 dark:text-emerald-400 flex items-center justify-center text-sm flex-shrink-0">
                          📩
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="font-medium truncate">Invite friend</p>
                          <p className="text-[11px] text-gray-400 dark:text-slate-400 truncate">Send room invite in DM</p>
                        </div>
                      </button>
                    )}
                  </div>
                )}
                <button
                  type="button"
                  disabled={isEditingMode}
                  onClick={() => setShowPlusMenu((prev) => !prev)}
                  aria-expanded={showPlusMenu}
                  aria-haspopup="menu"
                  aria-label="More message options"
                  title={
                    isDM
                      ? 'Upload photo'
                      : canInviteFriends
                      ? 'Photo, @mention & Invite friend'
                      : 'Photo & @mention'
                  }
                  className={`w-10 h-10 rounded-full flex items-center justify-center transition border disabled:opacity-40 disabled:cursor-not-allowed ${
                    showPlusMenu || pendingImage || showMentionMenu
                      ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                      : 'bg-gray-100 dark:bg-slate-800 hover:bg-blue-50 dark:hover:bg-slate-700 text-blue-600 dark:text-blue-400 border-gray-200 dark:border-slate-700'
                  }`}
                >
                  <svg
                    className={`w-5 h-5 transition-transform duration-150 ${showPlusMenu ? 'rotate-45' : ''}`}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 5v14M5 12h14" />
                  </svg>
                </button>
              </div>

              <div className="relative flex-1 min-w-0">
                {!input && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 left-4 right-4 flex items-center text-gray-400 dark:text-slate-500 text-base md:text-sm truncate select-none"
                  >
                    {isEditingMode
                      ? 'Edit your message...'
                      : pendingAudio
                      ? 'Add a note (optional)...'
                      : pendingImage
                      ? 'Add a caption (optional)...'
                      : isDM
                      ? (dmPeerUsername ? `Message @${dmPeerUsername}...` : 'Send a 1v1 DM...')
                      : 'Message, @mention, or say riv / rivo...'}
                  </span>
                )}
                <div
                  ref={inputRef}
                  role="textbox"
                  tabIndex={0}
                  aria-multiline="true"
                  aria-label="Message input"
                  contentEditable={supportsPlainTextOnly ? 'plaintext-only' : 'true'}
                  suppressContentEditableWarning
                  enterKeyHint="send"
                  inputMode="text"
                  autoCapitalize="sentences"
                  autoCorrect="on"
                  spellCheck
                  onInput={handleInputChange}
                  onClick={syncCursorPosition}
                  onKeyUp={syncCursorPosition}
                  onKeyDown={handleKeyDown}
                  onPaste={handleComposerPaste}
                  onFocus={() => {
                    if (isNearBottomRef.current) {
                      setTimeout(scrollToBottom, 120);
                    }
                  }}
                  className="w-full min-h-[42px] max-h-24 overflow-y-auto border border-gray-300 dark:border-slate-700 rounded-[22px] px-4 py-2 md:py-2.5 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition bg-gray-50 dark:bg-slate-800 text-gray-800 dark:text-slate-100 text-base md:text-sm whitespace-pre-wrap break-words"
                />
              </div>

              {!isEditingMode && (
                <button
                  type="button"
                  onClick={handleStartRecording}
                  disabled={processingImage || encodingAudio}
                  title={voiceSupported ? 'Record voice message' : 'Voice recording unavailable in this browser'}
                  aria-label="Record voice message"
                  className={`w-10 h-10 rounded-full flex items-center justify-center transition flex-shrink-0 border ${
                    pendingAudio
                      ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                      : voiceSupported
                      ? 'bg-gray-100 dark:bg-slate-800 hover:bg-blue-50 dark:hover:bg-slate-700 text-blue-600 dark:text-blue-400 border-gray-200 dark:border-slate-700'
                      : 'bg-gray-100 dark:bg-slate-800 text-gray-400 dark:text-slate-600 border-gray-200 dark:border-slate-700'
                  } disabled:opacity-50`}
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
                    <rect x="9" y="2.5" width="6" height="11" rx="3" />
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 10.5a7 7 0 0014 0M12 17.5V21M8.5 21h7" />
                  </svg>
                </button>
              )}

              <button
                type="button"
                onClick={handleSubmit}
                disabled={
                  processingImage ||
                  encodingAudio ||
                  savingEdit ||
                  (isEditingMode
                    ? !input.trim() && !editingMessage?.fileUrl && !editingMessage?.audioUrl
                    : !input.trim() && !pendingImage && !pendingAudio)
                }
                title={isEditingMode ? 'Save changes' : 'Send message'}
                aria-label={isEditingMode ? 'Save edited message' : 'Send message'}
                className={`w-10 h-10 rounded-full text-white flex items-center justify-center transition shadow-sm hover:shadow active:scale-95 flex-shrink-0 disabled:opacity-50 disabled:cursor-not-allowed ${
                  isEditingMode
                    ? 'bg-gradient-to-r from-emerald-500 to-green-600 hover:from-emerald-600 hover:to-green-700'
                    : 'bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-600 hover:to-blue-700'
                }`}
              >
                {isEditingMode ? (
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                  </svg>
                ) : (
                  <SendIcon />
                )}
              </button>
            </div>
          )}

          <p className="text-sm md:text-xs text-gray-500 dark:text-slate-400 flex items-center gap-1 px-1 hidden md:flex">
            <span>💡</span>{' '}
            <span className="hidden lg:inline">
              {isDM
                ? 'Tip: Type @ to mention, tap + for photo, or 🎤 for voice (1v1 DM — Rivo AI off)'
                : 'Tip: Say "rivo" / "riv" to talk to AI, type @ to mention, tap + for photo, or 🎤 for voice'}
            </span>
          </p>
        </div>
      </div>
      )}
    </div>
  );
};

export default ChatWindow;
