import React, { useEffect, useMemo, useRef, useState } from 'react';
import { UserAvatar } from '../Common/DemoPersonAvatar';
import { splitMessageWithMentions } from '../../utils/mentions';
import { QUICK_REACTION_EMOJIS, recordRecentEmoji } from '../../utils/emojiCatalog';
import { formatReplyPreviewData } from '../../utils/replyPreview';
import { formatCallHistorySummary } from '../../utils/ringtone';
import VoiceMessagePlayer from './VoiceMessagePlayer';

const LONG_PRESS_DELAY_MS = 450;
const LONG_PRESS_MOVE_THRESHOLD_PX = 10;
const SWIPE_START_DEADZONE_PX = 12;
const SWIPE_DIRECTION_RATIO = 1.35;
const SWIPE_DAMPED_KNEE_PX = 52;
const SWIPE_MAX_DRAG_PX = 68;
const SWIPE_TRIGGER_PX = 40;

const copyTextToClipboard = async (text) => {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }
  if (typeof document !== 'undefined') {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    }
    document.body.removeChild(textarea);
    return copied;
  }
  return false;
};

const formatTime = (date) =>
  new Date(date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

const getReactionCount = (reaction) =>
  (reaction.users?.length || 0) + (reaction.botReacted ? 1 : 0);

const getReactionTooltip = (reaction) => {
  const names = [];
  if (reaction.botReacted) names.push('Rivo 🤖');
  if (Array.isArray(reaction.users)) {
    reaction.users.filter(Boolean).forEach((u) => {
      if (u.username) names.push(u.username);
    });
  }
  return names.join(', ');
};

const renderMessageText = (segments, isCurrentUser) =>
  segments.map((seg, idx) => {
    if (!seg.isMention) {
      return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
    }
    const pillClass = isCurrentUser
      ? 'bg-white/25 text-white font-semibold px-1 py-0.5 rounded'
      : seg.isSelf
      ? 'bg-amber-200 dark:bg-amber-400/30 text-amber-950 dark:text-amber-200 font-bold px-1 py-0.5 rounded'
      : 'bg-blue-100 dark:bg-blue-900/60 text-blue-800 dark:text-blue-200 font-semibold px-1 py-0.5 rounded';
    return (
      <span key={idx} className={pillClass}>
        {seg.text}
      </span>
    );
  });

const ReactionPickerBar = ({ alignRight, openBelow, onSelectEmoji, onMoreEmojis }) => (
  <div
    onClick={(e) => e.stopPropagation()}
    className={`absolute ${openBelow ? 'top-full mt-1.5' : 'bottom-full mb-1.5'} ${
      alignRight ? 'right-0' : 'left-0'
    } bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-full px-1.5 py-1 shadow-xl flex items-center gap-0.5 z-50 w-max max-w-[calc(100vw-2rem)] overflow-x-auto animate-fadeIn`}
    role="toolbar"
    aria-label="React with emoji"
  >
    {QUICK_REACTION_EMOJIS.map((emoji) => (
      <button
        key={emoji}
        type="button"
        onClick={() => onSelectEmoji(emoji)}
        className="text-lg sm:text-xl leading-none p-1 rounded-full hover:bg-gray-100 dark:hover:bg-slate-700 hover:scale-125 active:scale-125 transition flex-shrink-0"
        aria-label={`React with ${emoji}`}
      >
        {emoji}
      </button>
    ))}
    {onMoreEmojis && (
      <button
        type="button"
        onClick={onMoreEmojis}
        className="w-7 h-7 rounded-full bg-gray-100 dark:bg-slate-700 hover:bg-blue-100 dark:hover:bg-slate-600 text-gray-700 dark:text-slate-200 hover:text-blue-700 dark:hover:text-blue-300 font-bold text-base leading-none flex items-center justify-center flex-shrink-0 ml-0.5 transition"
        title="More emojis"
        aria-label="More emojis"
      >
        +
      </button>
    )}
  </div>
);

const MessageActionPopover = ({
  mode,
  alignRight,
  openBelow,
  canReply,
  canAskBotPhoto,
  canEdit,
  canPin,
  isPinned,
  canCopy,
  canDelete,
  deleting,
  pinning,
  error,
  onReply,
  onAskBotPhoto,
  onEdit,
  onTogglePin,
  onCopy,
  onChooseDelete,
  onCancel,
  onConfirm
}) => {
  if (!mode) return null;
  const positionClass = `${openBelow ? 'top-full mt-1.5' : 'bottom-full mb-1.5'} ${
    alignRight ? 'right-0' : 'left-0'
  }`;

  if (mode === 'menu') {
    const items = [];
    if (canReply) {
      items.push({
        key: 'reply',
        icon: '↩️',
        label: 'Reply',
        onClick: onReply,
        danger: false,
        disabled: false
      });
    }
    if (canAskBotPhoto) {
      items.push({
        key: 'ask-bot-photo',
        icon: '🤖',
        label: 'Ask Rivo',
        onClick: onAskBotPhoto,
        danger: false,
        disabled: false
      });
    }
    if (canEdit) {
      items.push({
        key: 'edit',
        icon: '✏️',
        label: 'Edit message',
        onClick: onEdit,
        danger: false,
        disabled: false
      });
    }
    if (canPin) {
      items.push({
        key: 'pin',
        icon: '📌',
        label: isPinned ? 'Unpin message' : 'Pin message',
        onClick: onTogglePin,
        danger: false,
        disabled: pinning
      });
    }
    if (canCopy) {
      items.push({
        key: 'copy',
        icon: '📋',
        label: 'Copy message',
        onClick: onCopy,
        danger: false,
        disabled: false
      });
    }
    if (canDelete) {
      items.push({
        key: 'delete',
        icon: '🗑️',
        label: 'Delete message',
        onClick: onChooseDelete,
        danger: true,
        disabled: false
      });
    }
    if (items.length === 0) return null;

    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className={`absolute ${positionClass} bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-xl p-1 shadow-xl z-50 w-max min-w-[162px] max-w-[calc(100vw-2rem)] animate-fadeIn`}
        role="menu"
        aria-label="Message actions"
      >
        {items.map((item, idx) => (
          <button
            key={item.key}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onClick={item.onClick}
            className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-semibold transition whitespace-nowrap disabled:opacity-50 ${
              idx > 0 ? 'border-t border-gray-100 dark:border-slate-700/80 mt-0.5' : ''
            } ${
              item.danger
                ? 'text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 active:bg-red-100 dark:active:bg-red-900/50'
                : 'text-gray-700 dark:text-slate-200 hover:bg-blue-50 dark:hover:bg-slate-700 hover:text-blue-700 dark:hover:text-blue-300 active:bg-blue-100 dark:active:bg-slate-600'
            }`}
          >
            <span aria-hidden="true">{item.icon}</span>
            <span>{item.label}</span>
          </button>
        ))}
      </div>
    );
  }

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className={`absolute ${positionClass} bg-white dark:bg-slate-800 border border-red-200 dark:border-red-900 rounded-2xl px-3 py-2 shadow-xl flex items-center gap-2 z-50 w-max max-w-[calc(100vw-2rem)] animate-fadeIn`}
      role="alertdialog"
      aria-label="Confirm message deletion"
    >
      <span className="text-xs font-semibold text-red-700 dark:text-red-400 whitespace-nowrap">
        {error || 'Delete message?'}
      </span>
      <button
        type="button"
        disabled={deleting}
        onClick={onCancel}
        className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-gray-100 dark:bg-slate-700 hover:bg-gray-200 dark:hover:bg-slate-600 text-gray-700 dark:text-slate-200 transition disabled:opacity-50"
      >
        Cancel
      </button>
      <button
        type="button"
        disabled={deleting}
        onClick={onConfirm}
        className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white transition disabled:opacity-50"
      >
        {deleting ? 'Deleting...' : 'Delete'}
      </button>
    </div>
  );
};

const BubblePopovers = ({
  showReactionPicker,
  actionMenuMode,
  canReply,
  canAskBotPhoto,
  canEdit,
  canPin,
  isPinned,
  canCopy,
  canDelete,
  deleting,
  pinning,
  alignRight,
  openBelow,
  deleteError,
  onSelectEmoji,
  onMoreEmojis,
  onReply,
  onAskBotPhoto,
  onEdit,
  onTogglePin,
  onCopy,
  onChooseDelete,
  onCancelDelete,
  onConfirmDelete
}) => (
  <>
    {showReactionPicker && (
      <ReactionPickerBar
        alignRight={alignRight}
        openBelow={openBelow}
        onSelectEmoji={onSelectEmoji}
        onMoreEmojis={onMoreEmojis}
      />
    )}
    <MessageActionPopover
      mode={actionMenuMode}
      alignRight={alignRight}
      openBelow={openBelow}
      canReply={canReply}
      canAskBotPhoto={canAskBotPhoto}
      canEdit={canEdit}
      canPin={canPin}
      isPinned={isPinned}
      canCopy={canCopy}
      canDelete={canDelete}
      deleting={deleting}
      pinning={pinning}
      error={deleteError}
      onReply={onReply}
      onAskBotPhoto={onAskBotPhoto}
      onEdit={onEdit}
      onTogglePin={onTogglePin}
      onCopy={onCopy}
      onChooseDelete={onChooseDelete}
      onCancel={onCancelDelete}
      onConfirm={onConfirmDelete}
    />
  </>
);

const ReplyQuoteCard = ({ replyTo, variant = 'received', onJumpToMessage }) => {
  const preview = formatReplyPreviewData(replyTo);
  if (!preview) return null;

  const canJump = Boolean(!preview.isDeleted && replyTo?.messageId && onJumpToMessage);
  const styleByVariant =
    variant === 'sent'
      ? 'bg-black/15 hover:bg-black/20 border-l-[3px] border-white/85 text-white'
      : variant === 'bot'
      ? 'bg-purple-100/80 dark:bg-purple-900/40 hover:bg-purple-200/70 dark:hover:bg-purple-900/60 border-l-[3px] border-purple-500 text-gray-800 dark:text-slate-100'
      : 'bg-gray-100/90 dark:bg-slate-700/70 hover:bg-gray-200/75 dark:hover:bg-slate-700 border-l-[3px] border-blue-500 text-gray-800 dark:text-slate-100';

  const labelColor =
    variant === 'sent'
      ? 'text-blue-100'
      : preview.isBot
      ? 'text-purple-700 dark:text-purple-300'
      : 'text-blue-700 dark:text-blue-300';

  const snippetColor =
    variant === 'sent'
      ? 'text-white/90'
      : preview.isDeleted
      ? 'text-gray-500 dark:text-slate-400 italic'
      : 'text-gray-600 dark:text-slate-300';

  return (
    <div
      role={canJump ? 'button' : undefined}
      tabIndex={canJump ? 0 : undefined}
      onClick={(e) => {
        e.stopPropagation();
        if (canJump) onJumpToMessage(replyTo.messageId);
      }}
      onKeyDown={(e) => {
        if (canJump && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          e.stopPropagation();
          onJumpToMessage(replyTo.messageId);
        }
      }}
      className={`mb-1.5 px-2.5 py-1.5 rounded-lg text-left max-w-full transition ${
        canJump ? 'cursor-pointer' : 'cursor-default'
      } ${styleByVariant}`}
      title={canJump ? 'Tap to jump to replied message' : undefined}
    >
      <p className={`text-[11px] font-bold leading-tight truncate ${labelColor}`}>
        {preview.senderLabel}
      </p>
      <p className={`text-xs leading-snug truncate mt-0.5 ${snippetColor}`}>
        {preview.previewText || 'Message'}
      </p>
    </div>
  );
};

const DeletedMessagePlaceholder = ({ isCurrentUser, isBot }) => (
  <div
    className={`px-3.5 py-2 rounded-2xl border text-sm italic select-none flex items-center gap-1.5 w-fit max-w-full ${
      isCurrentUser
        ? 'bg-blue-50/80 dark:bg-slate-800/80 text-blue-700/80 dark:text-slate-400 border-blue-200 dark:border-slate-700 rounded-br-none'
        : isBot
        ? 'bg-gray-100/90 dark:bg-slate-800/80 text-gray-500 dark:text-slate-400 border-gray-200 dark:border-slate-700 rounded-tl-sm'
        : 'bg-gray-100/90 dark:bg-slate-800/80 text-gray-500 dark:text-slate-400 border-gray-200 dark:border-slate-700 rounded-bl-none'
    }`}
  >
    <span aria-hidden="true">🚫</span>
    <span>This message was deleted</span>
  </div>
);

const RoomInviteCard = ({
  invite,
  isCurrentUser,
  isAdminView,
  isReadOnly,
  onRespond,
  onEnterRoom
}) => {
  const [submitting, setSubmitting] = useState('');
  const [inviteError, setInviteError] = useState('');

  if (!invite?.roomId) return null;

  const status = invite.status || 'pending';
  const canRespond = Boolean(
    status === 'pending' && !isCurrentUser && !isAdminView && !isReadOnly && invite.inviteId && onRespond
  );

  const handleAction = async (e, action) => {
    e.stopPropagation();
    if (!canRespond || submitting) return;
    setSubmitting(action);
    setInviteError('');
    try {
      await onRespond(invite.inviteId, action);
    } catch (err) {
      setInviteError(err?.response?.data?.error || err?.message || 'Failed to respond');
    } finally {
      setSubmitting('');
    }
  };

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className={`mt-1.5 rounded-xl border p-2.5 text-left min-w-[210px] max-w-[280px] ${
        isCurrentUser
          ? 'bg-white/15 border-white/25 text-white'
          : 'bg-gradient-to-br from-blue-50 to-indigo-50 dark:from-slate-900 dark:to-slate-900 border-blue-200 dark:border-slate-600 text-gray-800 dark:text-slate-100'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span
          className={`text-[11px] font-bold uppercase tracking-wide ${
            isCurrentUser ? 'text-blue-100' : 'text-blue-700 dark:text-blue-300'
          }`}
        >
          📩 Room Invite
        </span>
        {invite.isPrivate && (
          <span
            className={`text-[11px] font-semibold px-1.5 py-0.5 rounded-full ${
              isCurrentUser
                ? 'bg-white/20 text-white'
                : 'bg-purple-100 dark:bg-purple-950/70 text-purple-700 dark:text-purple-300'
            }`}
          >
            🔒 Private
          </span>
        )}
      </div>

      <p className="font-bold text-sm mt-1 truncate">
        #{invite.roomName || 'Chat Room'}
      </p>

      {inviteError && (
        <p className={`text-[11px] mt-1 ${isCurrentUser ? 'text-red-200' : 'text-red-600 dark:text-red-400'}`}>
          {inviteError}
        </p>
      )}

      {canRespond ? (
        <div className="mt-2.5 flex items-center gap-2">
          <button
            type="button"
            disabled={Boolean(submitting)}
            onClick={(e) => handleAction(e, 'accept')}
            className="flex-1 py-1.5 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm transition disabled:opacity-50"
          >
            {submitting === 'accept' ? 'Joining...' : '✓ Accept'}
          </button>
          <button
            type="button"
            disabled={Boolean(submitting)}
            onClick={(e) => handleAction(e, 'reject')}
            className="flex-1 py-1.5 px-2.5 rounded-lg bg-gray-200 dark:bg-slate-700 hover:bg-gray-300 dark:hover:bg-slate-600 text-gray-800 dark:text-slate-100 text-xs font-bold transition disabled:opacity-50"
          >
            {submitting === 'reject' ? '...' : '✕ Reject'}
          </button>
        </div>
      ) : status === 'accepted' ? (
        <div className="mt-2 flex items-center justify-between gap-2 flex-wrap">
          <span
            className={`text-xs font-bold ${
              isCurrentUser ? 'text-emerald-200' : 'text-emerald-700 dark:text-emerald-300'
            }`}
          >
            ✅ Accepted
          </span>
          {!isCurrentUser && !isAdminView && onEnterRoom && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onEnterRoom(invite.roomId);
              }}
              className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition"
            >
              Open Room →
            </button>
          )}
        </div>
      ) : status === 'rejected' ? (
        <p
          className={`mt-2 text-xs font-semibold ${
            isCurrentUser ? 'text-red-200' : 'text-gray-500 dark:text-slate-400'
          }`}
        >
          ❌ Rejected
        </p>
      ) : (
        <p
          className={`mt-2 text-[11px] font-medium ${
            isCurrentUser ? 'text-blue-100' : 'text-gray-500 dark:text-slate-400'
          }`}
        >
          {isAdminView ? '⏳ Pending response' : '⏳ Waiting for friend to accept'}
        </p>
      )}
    </div>
  );
};

const AdminDeletedBanner = ({ deletedBy, isCurrentUser }) => (
  <div
    className={`inline-flex items-center gap-1 text-[11px] font-semibold mb-1 px-2 py-0.5 rounded-full w-fit ${
      isCurrentUser ? 'bg-white/20 text-white' : 'bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300'
    }`}
  >
    <span aria-hidden="true">🗑️</span>
    <span>Deleted{deletedBy?.username ? ` by ${deletedBy.username}` : ''}</span>
  </div>
);

const ReactionBadges = ({ reactions, alignRight, onSelectEmoji }) => {
  if (!reactions || reactions.length === 0) return null;
  const clickable = typeof onSelectEmoji === 'function';
  return (
    <div className={`flex gap-1 flex-wrap mt-1 ${alignRight ? 'justify-end' : ''}`}>
      {reactions.map((reaction, idx) => (
        <button
          key={idx}
          type="button"
          disabled={!clickable}
          onClick={() => onSelectEmoji?.(reaction.emoji)}
          className={`flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-gray-100 dark:bg-slate-800 transition text-sm md:text-xs border border-gray-200 dark:border-slate-700 ${
            clickable ? 'hover:bg-gray-200 dark:hover:bg-slate-700 hover:border-gray-300 dark:hover:border-slate-600' : 'cursor-default opacity-80'
          }`}
          title={getReactionTooltip(reaction)}
        >
          <span>{reaction.emoji}</span>
          <span className="text-gray-600 dark:text-slate-300 font-medium text-xs">{getReactionCount(reaction)}</span>
        </button>
      ))}
    </div>
  );
};

export const DoubleCheckIcon = ({ className = 'w-4 h-3 text-blue-600 dark:text-blue-400 flex-shrink-0' }) => (
  <svg
    viewBox="0 0 15 11"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M1 5.8L4.5 9.2L10.5 2.2" />
    <path d="M6.4 7.7L7.9 9.2L13.9 2.2" />
  </svg>
);

const formatSeenLabel = (seenUsers) => {
  if (seenUsers.length === 1) return `Seen by ${seenUsers[0].username}`;
  if (seenUsers.length === 2) return `Seen by ${seenUsers[0].username}, ${seenUsers[1].username}`;
  return `Seen by ${seenUsers[0].username}, ${seenUsers[1].username} +${seenUsers.length - 2}`;
};

const SeenReceiptRow = ({
  message,
  seenUsers,
  isCurrentUser,
  isLatestOwnMessage,
  onViewSeenBy
}) => {
  if (seenUsers.length === 0) {
    if (!isCurrentUser || !isLatestOwnMessage) return null;
    return (
      <p className="text-[11px] text-gray-400 dark:text-slate-500 mt-0.5 leading-tight select-none">
        {message.isPending ? 'Sending...' : '✓ Sent'}
      </p>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onViewSeenBy?.({ message, seenUsers })}
      className={`mt-0.5 inline-flex items-center gap-1 text-xs text-gray-500 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition rounded-full py-0 leading-tight hover:bg-blue-50 dark:hover:bg-slate-800 ${
        isCurrentUser ? 'justify-end' : 'justify-start'
      }`}
      title="Tap to see who read this message"
    >
      <span className="inline-flex -space-x-1.5 flex-shrink-0">
        {seenUsers.slice(0, 3).map((viewer) => (
          <UserAvatar
            key={viewer._id}
            src={viewer.profilePicture}
            alt={viewer.username}
            imgClassName="w-4 h-4 rounded-full object-cover ring-1 ring-white dark:ring-slate-900"
            fallbackClassName="w-4 h-4 ring-1 ring-white dark:ring-slate-900"
            iconClassName="w-2.5 h-2.5"
          />
        ))}
      </span>
      <DoubleCheckIcon className="w-3.5 h-2.5 text-blue-600 dark:text-blue-400 flex-shrink-0" />
      <span className="font-medium truncate max-w-[180px] sm:max-w-[240px]">
        {formatSeenLabel(seenUsers)}
      </span>
    </button>
  );
};

const MessagePhoto = ({ fileUrl, caption, hasCaption, onOpen }) => {
  if (!fileUrl) return null;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onOpen?.();
      }}
      className={`block overflow-hidden rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-300 ${
        hasCaption ? 'mb-1.5' : ''
      }`}
      title="Tap to view full photo"
      aria-label={caption ? `View photo: ${caption}` : 'View shared photo'}
    >
      <img
        src={fileUrl}
        alt={caption || 'Shared photo'}
        loading="lazy"
        draggable={false}
        className="max-w-[230px] sm:max-w-[280px] max-h-72 w-auto rounded-xl object-cover bg-black/5 hover:opacity-95 transition select-none"
      />
    </button>
  );
};

const MessageBubble = ({
  message,
  isCurrentUser,
  currentUserId = '',
  dmPeerUsername = '',
  isAdminView = false,
  isBot,
  currentUsername = '',
  knownMentionNames = [],
  isLatestOwnMessage = false,
  isGroupedWithPrev = false,
  isGroupedWithNext = false,
  onReact,
  onDelete,
  onEdit,
  pinnedMessageId = null,
  canManageRoom = false,
  isDM = false,
  isReadOnly = false,
  onPin,
  onUnpin,
  onAskBotPhoto,
  onRespondRoomInvite,
  onEnterInvitedRoom,
  onReply,
  onJumpToMessage,
  isHighlighted = false,
  onViewProfile,
  onViewSeenBy,
  onViewImage,
  onOpenEmojiPicker
}) => {
  const [showReactionPicker, setShowReactionPicker] = useState(false);
  const [actionMenuMode, setActionMenuMode] = useState(null);
  const [copiedNotice, setCopiedNotice] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [pinning, setPinning] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [openPickerBelow, setOpenPickerBelow] = useState(false);
  const bubbleAnchorRef = useRef(null);
  const swipeContentRef = useRef(null);
  const swipeBadgeRef = useRef(null);
  const swipeStateRef = useRef(null);
  const longPressTimerRef = useRef(null);
  const pressOriginRef = useRef(null);
  const suppressNextClickRef = useRef(false);
  const suppressResetTimerRef = useRef(null);
  const copiedTimerRef = useRef(null);

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    pressOriginRef.current = null;
  };

  useEffect(() => {
    return () => {
      if (longPressTimerRef.current) {
        clearTimeout(longPressTimerRef.current);
      }
      if (suppressResetTimerRef.current) {
        clearTimeout(suppressResetTimerRef.current);
      }
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const segments = useMemo(
    () => splitMessageWithMentions(message.content, knownMentionNames, currentUsername),
    [message.content, knownMentionNames, currentUsername]
  );
  const mentionsMe = !isCurrentUser && segments.some((seg) => seg.isMention && seg.isSelf);
  const isPending = String(message._id || '').startsWith('tmp-');
  const isDeleted = Boolean(message.isDeleted);
  const showDeletedPlaceholder = isDeleted && !isAdminView;
  const showAdminDeletedBanner = isDeleted && isAdminView;
  const hasPhoto = Boolean(message.fileUrl);
  const hasVoice = Boolean(message.audioUrl);
  const hasMedia = hasPhoto || hasVoice;
  const hasText = Boolean(typeof message.content === 'string' && message.content.trim().length > 0);
  const hasReplyQuote = Boolean(
    message.replyTo &&
      (message.replyTo.senderUsername || message.replyTo.content || message.replyTo.isDeleted)
  );
  const canReact = !isPending && !isDeleted && !isReadOnly;
  const canReply = Boolean(!isPending && !isDeleted && !isReadOnly && onReply && message.senderUsername !== 'System');
  const canAskBotPhoto = Boolean(
    !isDM && !isReadOnly && hasPhoto && !isPending && !isDeleted && onAskBotPhoto && message.senderUsername !== 'System'
  );
  const canEdit = Boolean(
    isCurrentUser && !isBot && !isPending && !isDeleted && !isReadOnly && !message.roomInvite?.roomId && onEdit && message.senderUsername !== 'System'
  );
  const isPinned = Boolean(pinnedMessageId && String(pinnedMessageId) === String(message._id));
  const canPin = Boolean(
    canManageRoom && !isPending && !isDeleted && !isReadOnly && message.senderUsername !== 'System' && onPin && onUnpin
  );
  const canCopy = Boolean(!showDeletedPlaceholder && hasText);
  const canDelete = Boolean(
    !isPending && !isDeleted && onDelete && (isCurrentUser || isAdminView) && message.senderUsername !== 'System'
  );
  const hasLongPressMenu = canReply || canAskBotPhoto || canEdit || canPin || canCopy || canDelete;

  useEffect(() => {
    if (!showReactionPicker && !actionMenuMode) return undefined;

    const handleOutsidePointer = (event) => {
      if (!bubbleAnchorRef.current?.contains(event.target)) {
        setShowReactionPicker(false);
        if (!deleting) {
          setActionMenuMode(null);
          setDeleteError('');
        }
      }
    };

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setShowReactionPicker(false);
        if (!deleting) {
          setActionMenuMode(null);
          setDeleteError('');
        }
      }
    };

    document.addEventListener('pointerdown', handleOutsidePointer);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointer);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showReactionPicker, actionMenuMode, deleting]);

  const computePopoverPlacement = () => {
    if (bubbleAnchorRef.current) {
      const rect = bubbleAnchorRef.current.getBoundingClientRect();
      setOpenPickerBelow(rect.top < 155);
    }
  };

  const openLongPressActionMenu = () => {
    if (!hasLongPressMenu) return;
    computePopoverPlacement();
    setShowReactionPicker(false);
    setDeleteError('');
    setActionMenuMode('menu');
    try {
      if (typeof window !== 'undefined') {
        window.getSelection?.()?.removeAllRanges?.();
      }
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(15);
      }
    } catch {
      // Ignore selection/vibration errors in restricted browsers
    }
  };

  const handlePointerDown = (e) => {
    if (suppressResetTimerRef.current) {
      clearTimeout(suppressResetTimerRef.current);
      suppressResetTimerRef.current = null;
    }
    suppressNextClickRef.current = false;
    if (!hasLongPressMenu) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    if (e.pointerType !== 'mouse' && typeof window !== 'undefined') {
      try {
        window.getSelection?.()?.removeAllRanges?.();
      } catch {
        // Ignore selection errors
      }
    }

    clearLongPressTimer();
    pressOriginRef.current = { x: e.clientX, y: e.clientY };
    longPressTimerRef.current = setTimeout(() => {
      longPressTimerRef.current = null;
      pressOriginRef.current = null;
      suppressNextClickRef.current = true;
      openLongPressActionMenu();
    }, LONG_PRESS_DELAY_MS);
  };

  const handlePointerMove = (e) => {
    if (!longPressTimerRef.current || !pressOriginRef.current) return;
    const dx = e.clientX - pressOriginRef.current.x;
    const dy = e.clientY - pressOriginRef.current.y;
    if (Math.hypot(dx, dy) > LONG_PRESS_MOVE_THRESHOLD_PX) {
      clearLongPressTimer();
    }
  };

  const scheduleSuppressClickReset = () => {
    if (suppressResetTimerRef.current) clearTimeout(suppressResetTimerRef.current);
    suppressResetTimerRef.current = setTimeout(() => {
      suppressNextClickRef.current = false;
      suppressResetTimerRef.current = null;
    }, 350);
  };

  const handlePointerEnd = () => {
    clearLongPressTimer();
    if (suppressNextClickRef.current) {
      scheduleSuppressClickReset();
    }
  };

  const resetSwipeVisuals = (animate = true) => {
    const contentEl = swipeContentRef.current;
    const badgeEl = swipeBadgeRef.current;
    if (contentEl) {
      contentEl.style.transition = animate
        ? 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)'
        : 'none';
      contentEl.style.transform = 'translate3d(0px, 0, 0)';
    }
    if (badgeEl) {
      badgeEl.style.transition = animate ? 'opacity 180ms ease, transform 180ms ease' : 'none';
      badgeEl.style.opacity = '0';
      badgeEl.style.transform = 'translateY(-50%) scale(0.7)';
      const isDark =
        typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
      badgeEl.style.backgroundColor = isDark ? '#1e293b' : '#ffffff';
      badgeEl.style.color = isDark ? '#cbd5e1' : '#4b5563';
      badgeEl.style.borderColor = isDark ? '#334155' : '#e5e7eb';
    }
  };

  const handleSwipePointerDown = (e) => {
    if (!canReply || showReactionPicker || actionMenuMode) return;
    if (e.pointerType === 'mouse') return;
    if (e.target?.closest?.('input, [data-no-swipe="true"]')) return;

    swipeStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      locked: null,
      triggered: false,
      active: true
    };
  };

  const handleSwipePointerMove = (e) => {
    const state = swipeStateRef.current;
    if (!state || !state.active || state.pointerId !== e.pointerId) return;

    const dx = e.clientX - state.startX;
    const dy = e.clientY - state.startY;

    if (state.locked === null) {
      if (Math.abs(dx) < SWIPE_START_DEADZONE_PX && Math.abs(dy) < SWIPE_START_DEADZONE_PX) {
        return;
      }
      if (dx >= SWIPE_START_DEADZONE_PX && dx > Math.abs(dy) * SWIPE_DIRECTION_RATIO) {
        state.locked = 'horizontal';
        clearLongPressTimer();
        try {
          if (typeof window !== 'undefined') {
            window.getSelection?.()?.removeAllRanges?.();
          }
          e.currentTarget.setPointerCapture?.(e.pointerId);
        } catch {
          // Ignore pointer capture or selection errors
        }
      } else {
        state.locked = 'vertical';
        state.active = false;
        return;
      }
    }

    if (state.locked !== 'horizontal') return;

    const rawDx = Math.max(0, dx);
    const dampedDx = Math.min(
      rawDx <= SWIPE_DAMPED_KNEE_PX
        ? rawDx
        : SWIPE_DAMPED_KNEE_PX + (rawDx - SWIPE_DAMPED_KNEE_PX) * 0.35,
      SWIPE_MAX_DRAG_PX
    );

    const contentEl = swipeContentRef.current;
    const badgeEl = swipeBadgeRef.current;
    if (contentEl) {
      contentEl.style.transition = 'none';
      contentEl.style.transform = `translate3d(${dampedDx}px, 0, 0)`;
    }

    const progress = Math.min(dampedDx / SWIPE_TRIGGER_PX, 1);
    const ready = dampedDx >= SWIPE_TRIGGER_PX;
    if (badgeEl) {
      badgeEl.style.transition = 'none';
      badgeEl.style.opacity = String(progress);
      badgeEl.style.transform = `translateY(-50%) scale(${ready ? 1.08 : 0.7 + 0.3 * progress})`;
      badgeEl.style.backgroundColor = ready
        ? '#2563eb'
        : typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
        ? '#1e293b'
        : '#ffffff';
      badgeEl.style.color = ready
        ? '#ffffff'
        : typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
        ? '#cbd5e1'
        : '#4b5563';
      badgeEl.style.borderColor = ready
        ? '#2563eb'
        : typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
        ? '#334155'
        : '#e5e7eb';
    }

    if (ready !== state.triggered) {
      state.triggered = ready;
      if (ready && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        try {
          navigator.vibrate(12);
        } catch {
          // Ignore vibration restrictions
        }
      }
    }
  };

  const finishSwipeGesture = (e, shouldTrigger) => {
    const state = swipeStateRef.current;
    if (!state || state.pointerId !== e.pointerId) return;
    const wasHorizontal = state.locked === 'horizontal';
    const didTrigger = Boolean(shouldTrigger && wasHorizontal && state.triggered);
    swipeStateRef.current = null;

    try {
      if (wasHorizontal && e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture?.(e.pointerId);
      }
    } catch {
      // Ignore capture release errors
    }

    if (wasHorizontal) {
      clearLongPressTimer();
      suppressNextClickRef.current = true;
      scheduleSuppressClickReset();
      resetSwipeVisuals(true);
      if (didTrigger && canReply) {
        onReply(message);
      }
    }
  };

  const handleSwipePointerEnd = (e) => finishSwipeGesture(e, true);
  const handleSwipePointerCancel = (e) => finishSwipeGesture(e, false);

  const closeMenus = () => {
    setActionMenuMode(null);
    setDeleteError('');
    setShowReactionPicker(false);
  };

  const handleReplyFromMenu = (e) => {
    e?.stopPropagation?.();
    if (!canReply) return;
    closeMenus();
    onReply(message);
  };

  const handleAskBotPhotoFromMenu = (e) => {
    e?.stopPropagation?.();
    if (!canAskBotPhoto) return;
    closeMenus();
    onAskBotPhoto(message);
  };

  const handleEditFromMenu = (e) => {
    e?.stopPropagation?.();
    if (!canEdit) return;
    closeMenus();
    onEdit(message);
  };

  const handleTogglePinFromMenu = async (e) => {
    e?.stopPropagation?.();
    if (!canPin || pinning) return;
    setPinning(true);
    try {
      if (isPinned) {
        await onUnpin();
      } else {
        await onPin(message._id);
      }
      setActionMenuMode(null);
    } catch {
      // Keep menu open on transient error
    } finally {
      setPinning(false);
    }
  };

  const handleBubbleContextMenu = (e) => {
    if (!hasLongPressMenu) return;
    e.preventDefault();
    e.stopPropagation();
    clearLongPressTimer();
    suppressNextClickRef.current = true;
    scheduleSuppressClickReset();
    openLongPressActionMenu();
  };

  const handleBubbleClickCapture = (e) => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      if (suppressResetTimerRef.current) {
        clearTimeout(suppressResetTimerRef.current);
        suppressResetTimerRef.current = null;
      }
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const handleToggleBubbleReaction = () => {
    if (!canReact) return;
    if (actionMenuMode) {
      if (!deleting) {
        setActionMenuMode(null);
        setDeleteError('');
      }
      return;
    }
    if (typeof window !== 'undefined' && window.getSelection?.()?.toString()?.trim()) {
      return;
    }
    if (!showReactionPicker) {
      computePopoverPlacement();
    }
    setShowReactionPicker((prev) => !prev);
  };

  const handleCopyMessage = async (e) => {
    e?.stopPropagation?.();
    if (!canCopy) return;
    const copied = await copyTextToClipboard(message.content);
    setActionMenuMode(null);
    if (copied) {
      setCopiedNotice(true);
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => {
        setCopiedNotice(false);
        copiedTimerRef.current = null;
      }, 1600);
    }
  };

  const handleConfirmDelete = async (e) => {
    e?.stopPropagation?.();
    if (!canDelete || deleting) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await onDelete(message._id);
      setActionMenuMode(null);
    } catch (err) {
      setDeleteError(err?.response?.data?.error || err?.message || 'Failed to delete');
    } finally {
      setDeleting(false);
    }
  };

  const handleCancelDelete = (e) => {
    e?.stopPropagation?.();
    setActionMenuMode(null);
    setDeleteError('');
  };

  const handleReaction = (emoji) => {
    recordRecentEmoji(emoji);
    onReact(message._id, emoji);
    setShowReactionPicker(false);
  };

  const handleOpenMoreEmojis = () => {
    setShowReactionPicker(false);
    onOpenEmojiPicker?.(message);
  };

  const rowSpacingClass = isGroupedWithNext ? 'mb-1' : 'mb-2.5 md:mb-3';
  const senderName = message.sender?.username || message.senderUsername || 'User';
  const bubblePaddingClass =
    hasPhoto && !hasText && !hasVoice && !showAdminDeletedBanner && !hasReplyQuote
      ? 'p-1.5'
      : hasPhoto
      ? 'p-1.5 pb-2'
      : hasVoice
      ? 'px-3 py-2'
      : 'px-3.5 py-2';
  const rowHighlightClass = isHighlighted
    ? 'bg-blue-100/70 dark:bg-blue-900/40 ring-2 ring-blue-300/80 dark:ring-blue-500/70 rounded-2xl px-1.5 -mx-1.5 py-0.5 transition-colors duration-300'
    : 'transition-colors duration-300';
  const openPhotoPreview = () =>
    onViewImage?.({
      messageId: message._id,
      url: message.fileUrl,
      caption: message.content || '',
      senderName: isBot ? 'Rivo' : senderName,
      createdAt: message.createdAt,
      canDelete
    });

  if (message.messageType === 'call' || message.callInfo?.status) {
    const callStatus = message.callInfo?.status || 'missed';
    const durationSec = Number(message.callInfo?.durationSec) || 0;
    const isCompleted = callStatus === 'completed';
    const isMissedOrFailed = callStatus === 'missed' || callStatus === 'declined' || callStatus === 'failed';
    const callerId =
      message.callInfo?.callerId ||
      message.sender?._id ||
      (typeof message.sender === 'string' ? message.sender : '');
    const labelText = formatCallHistorySummary({
      status: callStatus,
      durationSec,
      callerId,
      recipientId: message.callInfo?.recipientId,
      callerUsername: message.sender?.username || message.senderUsername,
      currentUserId,
      peerUsername: dmPeerUsername,
      isCallerCurrentUser: isCurrentUser,
      isAdminView
    });

    return (
      <div
        data-message-id={message._id}
        className={`relative flex justify-center my-2 ${rowHighlightClass} animate-fadeIn select-none`}
      >
        <div
          className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-semibold border shadow-sm max-w-[92%] flex-wrap justify-center text-center ${
            isCompleted
              ? 'bg-emerald-50/90 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
              : isMissedOrFailed
                ? 'bg-red-50/90 dark:bg-red-950/40 text-red-600 dark:text-red-300 border-red-200 dark:border-red-800/70'
                : 'bg-gray-100/90 dark:bg-slate-800/80 text-gray-600 dark:text-slate-300 border-gray-200 dark:border-slate-700'
          }`}
        >
          <span aria-hidden="true">{isMissedOrFailed ? '📵' : '📞'}</span>
          <span>{labelText}</span>
          <span className="text-[11px] opacity-70 font-normal">{formatTime(message.createdAt)}</span>
        </div>
      </div>
    );
  }

  if (message.messageType === 'system' || (!isBot && message.senderUsername === 'System')) {
    const contentText = message.content || 'System notice';
    const isKickNotice = contentText.toLowerCase().includes('kicked');
    return (
      <div
        data-message-id={message._id}
        className={`relative flex justify-center my-2 ${rowHighlightClass} animate-fadeIn select-none`}
      >
        <div
          className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-semibold border shadow-sm max-w-[92%] text-center flex-wrap justify-center ${
            isKickNotice
              ? 'bg-red-50/90 dark:bg-red-950/40 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800/70'
              : 'bg-gray-100/90 dark:bg-slate-800/80 text-gray-700 dark:text-slate-300 border-gray-200 dark:border-slate-700'
          }`}
        >
          <span>{contentText}</span>
          <span className="text-[11px] opacity-70 font-normal">{formatTime(message.createdAt)}</span>
        </div>
      </div>
    );
  }

  if (isBot) {
    return (
      <div
        data-message-id={message._id}
        className={`relative flex justify-start ${rowSpacingClass} ${rowHighlightClass} animate-fadeIn group`}
      >
        <div
          ref={swipeContentRef}
          onClickCapture={handleBubbleClickCapture}
          onPointerDown={handleSwipePointerDown}
          onPointerMove={handleSwipePointerMove}
          onPointerUp={handleSwipePointerEnd}
          onPointerCancel={handleSwipePointerCancel}
          className="relative flex gap-2 max-w-[85%] sm:max-w-sm lg:max-w-md xl:max-w-lg will-change-transform"
        >
          {canReply && (
            <div
              ref={swipeBadgeRef}
              aria-hidden="true"
              className="pointer-events-none absolute -left-9 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-600 dark:text-slate-300 shadow-md flex items-center justify-center text-xs opacity-0 scale-75"
            >
              ↩️
            </div>
          )}
          <div className={isGroupedWithPrev ? 'w-9 flex-shrink-0' : 'flex-shrink-0'} aria-hidden={isGroupedWithPrev || undefined}>
            {!isGroupedWithPrev && (
              <div className="flex items-center justify-center h-9 w-9 rounded-full bg-gradient-to-br from-violet-400 to-purple-600 text-white text-lg font-bold shadow-md">
                🤖
              </div>
            )}
          </div>
          <div className="flex flex-col w-full min-w-0">
            {!isGroupedWithPrev && (
              <p className="text-sm md:text-xs font-bold text-purple-600 dark:text-purple-400 mb-0.5">Rivo</p>
            )}
            {showDeletedPlaceholder ? (
              <DeletedMessagePlaceholder isCurrentUser={false} isBot />
            ) : (
              <>
                <div ref={bubbleAnchorRef} className="relative w-fit max-w-full">
                  <div
                    onClick={handleToggleBubbleReaction}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerEnd}
                    onPointerCancel={handlePointerEnd}
                    onContextMenu={handleBubbleContextMenu}
                    className={`bg-gradient-to-br from-purple-50 to-violet-50 dark:from-violet-950/80 dark:to-purple-950/80 text-gray-900 dark:text-slate-100 ${bubblePaddingClass} rounded-2xl rounded-tl-sm shadow-sm transition ${
                      hasLongPressMenu ? 'chat-bubble-longpress' : ''
                    } ${
                      canReact ? 'cursor-pointer active:scale-[0.98]' : ''
                    } ${
                      showAdminDeletedBanner
                        ? 'border-2 border-dashed border-red-300 dark:border-red-700 opacity-90'
                        : showReactionPicker || actionMenuMode
                        ? 'border ring-2 ring-purple-300 dark:ring-purple-500 border-purple-300 dark:border-purple-500'
                        : mentionsMe
                        ? 'border border-amber-300 dark:border-amber-500 ring-1 ring-amber-200 dark:ring-amber-600'
                        : 'border border-purple-100 dark:border-purple-800/70'
                    }`}
                    title={canReact ? (hasLongPressMenu ? 'Tap to react · Long press for options' : 'Tap to react with emoji') : undefined}
                  >
                    {showAdminDeletedBanner && (
                      <AdminDeletedBanner deletedBy={message.deletedBy} isCurrentUser={false} />
                    )}
                    {hasReplyQuote && (
                      <ReplyQuoteCard
                        replyTo={message.replyTo}
                        variant="bot"
                        onJumpToMessage={onJumpToMessage}
                      />
                    )}
                    <MessagePhoto
                      fileUrl={message.fileUrl}
                      caption={message.content}
                      hasCaption={hasText}
                      onOpen={openPhotoPreview}
                    />
                    {hasText && (
                      <p className={`break-words whitespace-pre-wrap text-[17px] md:text-base leading-relaxed ${hasPhoto ? 'px-2' : ''}`}>
                        {renderMessageText(segments, false)}
                      </p>
                    )}
                  </div>
                  <BubblePopovers
                    showReactionPicker={showReactionPicker}
                    actionMenuMode={actionMenuMode}
                    canReply={canReply}
                    canAskBotPhoto={canAskBotPhoto}
                    canEdit={canEdit}
                    canPin={canPin}
                    isPinned={isPinned}
                    canCopy={canCopy}
                    canDelete={canDelete}
                    deleting={deleting}
                    pinning={pinning}
                    alignRight={false}
                    openBelow={openPickerBelow}
                    deleteError={deleteError}
                    onSelectEmoji={handleReaction}
                    onMoreEmojis={onOpenEmojiPicker ? handleOpenMoreEmojis : undefined}
                    onReply={handleReplyFromMenu}
                    onAskBotPhoto={handleAskBotPhotoFromMenu}
                    onEdit={handleEditFromMenu}
                    onTogglePin={handleTogglePinFromMenu}
                    onCopy={handleCopyMessage}
                    onChooseDelete={() => {
                      setDeleteError('');
                      setActionMenuMode('confirm');
                    }}
                    onCancelDelete={handleCancelDelete}
                    onConfirmDelete={handleConfirmDelete}
                  />
                </div>
                <ReactionBadges
                  reactions={message.reactions}
                  alignRight={false}
                  onSelectEmoji={canReact ? handleReaction : undefined}
                />
              </>
            )}
            <div className="flex items-center gap-1.5 mt-0.5 leading-none">
              <span className="text-xs text-gray-400 dark:text-slate-500">
                {formatTime(message.createdAt)}
              </span>
              {isPinned && !showDeletedPlaceholder && (
                <span className="text-[11px] text-amber-600 dark:text-amber-400 font-medium">📌 Pinned</span>
              )}
              {copiedNotice && (
                <span className="text-xs text-green-600 dark:text-green-400 font-medium">✓ Copied</span>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const rawSenderDp = message.sender?.profilePicture || null;
  const senderIdStr = message.sender?._id ? String(message.sender._id) : '';
  const showSenderAvatarColumn = !(isCurrentUser && !isDM);
  const seenUsers = Array.isArray(message.seenBy)
    ? message.seenBy.filter((s) => s && s._id && String(s._id) !== senderIdStr && s.username)
    : [];

  return (
    <div
      data-message-id={message._id}
      className={`relative flex ${rowSpacingClass} ${rowHighlightClass} animate-fadeIn group ${isCurrentUser ? 'justify-end' : 'justify-start'}`}
    >
      <div
        ref={swipeContentRef}
        onClickCapture={handleBubbleClickCapture}
        onPointerDown={handleSwipePointerDown}
        onPointerMove={handleSwipePointerMove}
        onPointerUp={handleSwipePointerEnd}
        onPointerCancel={handleSwipePointerCancel}
        className={`relative flex gap-2 max-w-[85%] sm:max-w-sm lg:max-w-md xl:max-w-lg will-change-transform ${isCurrentUser ? 'flex-row-reverse' : ''}`}
      >
        {canReply && (
          <div
            ref={swipeBadgeRef}
            aria-hidden="true"
            className="pointer-events-none absolute -left-9 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-gray-600 dark:text-slate-300 shadow-md flex items-center justify-center text-xs opacity-0 scale-75"
          >
            ↩️
          </div>
        )}
        {showSenderAvatarColumn && (
          <div className={isGroupedWithPrev ? 'w-9 flex-shrink-0' : 'flex-shrink-0'} aria-hidden={isGroupedWithPrev || undefined}>
            {!isGroupedWithPrev && (
              <UserAvatar
                src={rawSenderDp}
                alt={senderName}
                imgClassName="h-9 w-9 rounded-full object-cover shadow-md border-2 border-white dark:border-slate-800"
                fallbackClassName="h-9 w-9 shadow-md border-2 border-white dark:border-slate-800"
                buttonClassName="rounded-full focus:outline-none focus:ring-2 focus:ring-blue-400 hover:scale-110 active:scale-95 transition cursor-pointer block"
                onClick={(dpUrl) => onViewProfile?.({ userId: message.sender?._id, username: senderName, dpUrl })}
                clickableFallback={Boolean(message.sender?._id && !isBot)}
                title={`View ${senderName}'s profile`}
                ariaLabel={`View ${senderName}'s profile`}
              />
            )}
          </div>
        )}
        <div className={`flex flex-col min-w-0 ${isCurrentUser ? 'items-end' : 'flex-1'}`}>
          {!isCurrentUser && !isGroupedWithPrev && (
            <p className="text-sm md:text-xs font-bold text-gray-700 dark:text-slate-300 mb-0.5">
              {message.sender?.username || 'Unknown'}
            </p>
          )}
          {showDeletedPlaceholder ? (
            <DeletedMessagePlaceholder isCurrentUser={isCurrentUser} isBot={false} />
          ) : (
            <>
              <div ref={bubbleAnchorRef} className="relative w-fit max-w-full">
                <div
                  onClick={handleToggleBubbleReaction}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerEnd}
                  onPointerCancel={handlePointerEnd}
                  onContextMenu={handleBubbleContextMenu}
                  className={`${bubblePaddingClass} rounded-2xl shadow-sm text-[17px] md:text-base max-w-full transition ${
                    hasLongPressMenu ? 'chat-bubble-longpress' : ''
                  } ${
                    canReact ? 'cursor-pointer active:scale-[0.98]' : ''
                  } ${
                    isCurrentUser
                      ? `bg-gradient-to-br from-blue-500 to-blue-600 text-white rounded-br-none ${
                          showAdminDeletedBanner
                            ? 'ring-2 ring-red-400 opacity-90'
                            : showReactionPicker || actionMenuMode
                            ? 'ring-2 ring-blue-300'
                            : ''
                        }`
                      : showAdminDeletedBanner
                      ? 'bg-red-50/40 dark:bg-red-950/30 text-gray-900 dark:text-slate-100 rounded-bl-none border-2 border-dashed border-red-300 dark:border-red-700 opacity-90'
                      : showReactionPicker || actionMenuMode
                      ? 'bg-blue-50/70 dark:bg-slate-700 text-gray-900 dark:text-slate-100 rounded-bl-none border border-blue-300 dark:border-blue-500 ring-2 ring-blue-200 dark:ring-blue-500/40'
                      : mentionsMe
                      ? 'bg-amber-50/70 dark:bg-amber-950/50 text-gray-900 dark:text-slate-100 rounded-bl-none border border-amber-300 dark:border-amber-600 ring-1 ring-amber-200 dark:ring-amber-600/50'
                      : 'bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 rounded-bl-none border border-gray-200 dark:border-slate-700'
                  }`}
                  title={canReact ? (hasLongPressMenu ? 'Tap to react · Long press for options' : 'Tap to react with emoji') : undefined}
                >
                  {showAdminDeletedBanner && (
                    <AdminDeletedBanner deletedBy={message.deletedBy} isCurrentUser={isCurrentUser} />
                  )}
                  {hasReplyQuote && (
                    <ReplyQuoteCard
                      replyTo={message.replyTo}
                      variant={isCurrentUser ? 'sent' : 'received'}
                      onJumpToMessage={onJumpToMessage}
                    />
                  )}
                  <MessagePhoto
                    fileUrl={message.fileUrl}
                    caption={message.content}
                    hasCaption={hasText}
                    onOpen={openPhotoPreview}
                  />
                  {hasVoice && (
                    <div className={`${hasPhoto ? 'px-1.5 mt-1' : ''} ${hasText ? 'mb-1.5' : ''}`}>
                      <VoiceMessagePlayer
                        src={message.audioUrl}
                        duration={message.audioDuration}
                        variant={isCurrentUser ? 'sent' : 'received'}
                      />
                    </div>
                  )}
                  {hasText && !message.roomInvite?.roomId && (
                    <p className={`break-words whitespace-pre-wrap leading-relaxed ${hasPhoto ? 'px-2' : ''}`}>
                      {renderMessageText(segments, isCurrentUser)}
                    </p>
                  )}
                  {message.roomInvite?.roomId && (
                    <RoomInviteCard
                      invite={message.roomInvite}
                      isCurrentUser={isCurrentUser}
                      isAdminView={isAdminView}
                      isReadOnly={isReadOnly}
                      onRespond={onRespondRoomInvite}
                      onEnterRoom={onEnterInvitedRoom}
                    />
                  )}
                </div>
                <BubblePopovers
                  showReactionPicker={showReactionPicker}
                  actionMenuMode={actionMenuMode}
                  canReply={canReply}
                  canAskBotPhoto={canAskBotPhoto}
                  canEdit={canEdit}
                  canPin={canPin}
                  isPinned={isPinned}
                  canCopy={canCopy}
                  canDelete={canDelete}
                  deleting={deleting}
                  pinning={pinning}
                  alignRight={isCurrentUser}
                  openBelow={openPickerBelow}
                  deleteError={deleteError}
                  onSelectEmoji={handleReaction}
                  onMoreEmojis={onOpenEmojiPicker ? handleOpenMoreEmojis : undefined}
                  onReply={handleReplyFromMenu}
                  onAskBotPhoto={handleAskBotPhotoFromMenu}
                  onEdit={handleEditFromMenu}
                  onTogglePin={handleTogglePinFromMenu}
                  onCopy={handleCopyMessage}
                  onChooseDelete={() => {
                    setDeleteError('');
                    setActionMenuMode('confirm');
                  }}
                  onCancelDelete={handleCancelDelete}
                  onConfirmDelete={handleConfirmDelete}
                />
              </div>
              <ReactionBadges
                reactions={message.reactions}
                alignRight={isCurrentUser}
                onSelectEmoji={canReact ? handleReaction : undefined}
              />
            </>
          )}
          <div className="flex items-center gap-1.5 mt-0.5 leading-none">
            <span className="text-xs text-gray-400 dark:text-slate-500">
              {formatTime(message.createdAt)}
            </span>
            {message.isEdited && !showDeletedPlaceholder && (
              <span className="text-[11px] text-gray-400 dark:text-slate-500">· edited</span>
            )}
            {isPinned && !showDeletedPlaceholder && (
              <span className="text-[11px] text-amber-600 dark:text-amber-400 font-medium">📌 Pinned</span>
            )}
            {copiedNotice && (
              <span className="text-xs text-green-600 dark:text-green-400 font-medium">✓ Copied</span>
            )}
            {!showDeletedPlaceholder && hasMedia && canReact && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleToggleBubbleReaction();
                }}
                className="text-xs text-gray-400 dark:text-slate-500 hover:text-blue-600 dark:hover:text-blue-400 transition px-1 py-0.5 rounded-full hover:bg-gray-100 dark:hover:bg-slate-800"
                title="React with emoji"
                aria-label={hasVoice && !hasPhoto ? 'React to voice message' : 'React to media'}
              >
                ☺
              </button>
            )}
          </div>
          {message.senderUsername !== 'System' && (
            <SeenReceiptRow
              message={message}
              seenUsers={seenUsers}
              isCurrentUser={isCurrentUser}
              isLatestOwnMessage={isLatestOwnMessage}
              onViewSeenBy={onViewSeenBy}
            />
          )}
        </div>
      </div>
    </div>
  );
};

export default MessageBubble;
