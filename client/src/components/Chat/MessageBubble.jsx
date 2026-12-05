import React, { useMemo, useState } from 'react';
import { UserAvatar } from '../Common/DemoPersonAvatar';
import { splitMessageWithMentions } from '../../utils/mentions';

const REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🔥', '👏', '🎉'];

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
      ? 'bg-amber-200 text-amber-950 font-bold px-1 py-0.5 rounded'
      : 'bg-blue-100 text-blue-800 font-semibold px-1 py-0.5 rounded';
    return (
      <span key={idx} className={pillClass}>
        {seg.text}
      </span>
    );
  });

const ReactionBadges = ({ reactions, alignRight, onSelectEmoji }) => {
  if (!reactions || reactions.length === 0) return null;
  return (
    <div className={`flex gap-1 flex-wrap mt-1 ${alignRight ? 'justify-end' : ''}`}>
      {reactions.map((reaction, idx) => (
        <button
          key={idx}
          type="button"
          onClick={() => onSelectEmoji(reaction.emoji)}
          className="flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-gray-100 hover:bg-gray-200 transition text-sm md:text-xs border border-gray-200 hover:border-gray-300"
          title={getReactionTooltip(reaction)}
        >
          <span>{reaction.emoji}</span>
          <span className="text-gray-600 font-medium text-xs">{getReactionCount(reaction)}</span>
        </button>
      ))}
    </div>
  );
};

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
      <p className="text-[11px] text-gray-400 mt-0.5 leading-tight select-none">
        {message.isPending ? 'Sending...' : '✓ Sent'}
      </p>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onViewSeenBy?.({ message, seenUsers })}
      className={`mt-0.5 inline-flex items-center gap-1.5 text-xs text-gray-500 hover:text-blue-600 transition rounded-full px-1 py-0.5 leading-tight hover:bg-blue-50 ${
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
            imgClassName="w-4 h-4 rounded-full object-cover ring-1 ring-white"
            fallbackClassName="w-4 h-4 ring-1 ring-white"
            iconClassName="w-2.5 h-2.5"
          />
        ))}
      </span>
      <span className="text-blue-600 font-bold leading-none">✓✓</span>
      <span className="font-medium truncate max-w-[180px] sm:max-w-[240px]">
        {formatSeenLabel(seenUsers)}
      </span>
    </button>
  );
};

const MessageMetaFooter = ({
  message,
  alignRight,
  showPicker,
  onTogglePicker,
  onSelectEmoji
}) => (
  <div className={`flex items-center gap-1.5 mt-0.5 ${alignRight ? 'flex-row-reverse' : ''}`}>
    <span className="text-xs text-gray-400 leading-none">{formatTime(message.createdAt)}</span>
    <div className="relative flex items-center">
      <button
        type="button"
        onClick={onTogglePicker}
        className="opacity-70 md:opacity-0 md:group-hover:opacity-100 focus:opacity-100 transition px-1 py-0.5 rounded hover:bg-gray-200 text-sm leading-none"
        title="Add reaction"
        aria-label="Add emoji reaction"
      >
        😊
      </button>

      {showPicker && (
        <div
          className={`absolute bottom-full mb-1 ${alignRight ? 'right-0' : 'left-0'} bg-white border border-gray-300 rounded-lg p-1.5 shadow-lg flex gap-1 z-50 w-max max-w-[calc(100vw-2rem)] flex-wrap`}
        >
          {REACTION_EMOJIS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              onClick={() => onSelectEmoji(emoji)}
              className="text-base md:text-lg hover:scale-125 transition p-0.5"
            >
              {emoji}
            </button>
          ))}
        </div>
      )}
    </div>
  </div>
);

const MessageBubble = ({
  message,
  isCurrentUser,
  isBot,
  currentUsername = '',
  knownMentionNames = [],
  isLatestOwnMessage = false,
  onReact,
  onViewProfile,
  onViewSeenBy
}) => {
  const [showReactionPicker, setShowReactionPicker] = useState(false);

  const segments = useMemo(
    () => splitMessageWithMentions(message.content, knownMentionNames, currentUsername),
    [message.content, knownMentionNames, currentUsername]
  );
  const mentionsMe = !isCurrentUser && segments.some((seg) => seg.isMention && seg.isSelf);

  const handleReaction = (emoji) => {
    onReact(message._id, emoji);
    setShowReactionPicker(false);
  };

  if (isBot) {
    return (
      <div className="flex justify-start mb-2 md:mb-3 animate-fadeIn group">
        <div className="flex gap-2 max-w-[85%] sm:max-w-sm lg:max-w-md xl:max-w-lg">
          <div className="flex-shrink-0">
            <div className="flex items-center justify-center h-7 w-7 rounded-full bg-gradient-to-br from-violet-400 to-purple-600 text-white text-base font-bold shadow-md">
              🤖
            </div>
          </div>
          <div className="flex flex-col w-full min-w-0">
            <p className="text-sm md:text-xs font-bold text-purple-600 mb-0.5">Rivo</p>
            <div
              className={`bg-gradient-to-br from-purple-50 to-violet-50 text-gray-900 px-3.5 py-2 rounded-2xl rounded-tl-sm shadow-sm border ${
                mentionsMe ? 'border-amber-300 ring-1 ring-amber-200' : 'border-purple-100'
              }`}
            >
              <p className="break-words whitespace-pre-wrap text-[17px] md:text-base leading-relaxed">
                {renderMessageText(segments, false)}
              </p>
            </div>
            <ReactionBadges
              reactions={message.reactions}
              alignRight={false}
              onSelectEmoji={handleReaction}
            />
            <MessageMetaFooter
              message={message}
              alignRight={false}
              showPicker={showReactionPicker}
              onTogglePicker={() => setShowReactionPicker((prev) => !prev)}
              onSelectEmoji={handleReaction}
            />
          </div>
        </div>
      </div>
    );
  }

  const rawSenderDp = message.sender?.profilePicture || null;
  const senderName = message.sender?.username || message.senderUsername || 'User';
  const senderIdStr = message.sender?._id ? String(message.sender._id) : '';
  const seenUsers = Array.isArray(message.seenBy)
    ? message.seenBy.filter((s) => s && s._id && String(s._id) !== senderIdStr && s.username)
    : [];

  return (
    <div className={`flex mb-2 md:mb-3 animate-fadeIn group ${isCurrentUser ? 'justify-end' : 'justify-start'}`}>
      <div className={`flex gap-2 max-w-[85%] sm:max-w-sm lg:max-w-md xl:max-w-lg ${isCurrentUser ? 'flex-row-reverse' : ''}`}>
        <div className="flex-shrink-0">
          <UserAvatar
            src={rawSenderDp}
            alt={senderName}
            imgClassName="h-7 w-7 rounded-full object-cover shadow-md border-2 border-white"
            fallbackClassName="h-7 w-7 shadow-md border-2 border-white"
            buttonClassName="rounded-full focus:outline-none focus:ring-2 focus:ring-blue-400 hover:scale-110 active:scale-95 transition cursor-pointer block"
            onClick={(dpUrl) => onViewProfile?.({ username: senderName, dpUrl })}
            clickableFallback={false}
            title={`View ${senderName}'s DP`}
            ariaLabel={`View ${senderName}'s profile picture`}
          />
        </div>
        <div className={`flex flex-col min-w-0 ${isCurrentUser ? 'items-end' : 'flex-1'}`}>
          {!isCurrentUser && (
            <p className="text-sm md:text-xs font-bold text-gray-700 mb-0.5">
              {message.sender?.username || 'Unknown'}
            </p>
          )}
          <div
            className={`px-3.5 py-2 rounded-2xl shadow-sm text-[17px] md:text-base max-w-full ${
              isCurrentUser
                ? 'bg-gradient-to-br from-blue-500 to-blue-600 text-white rounded-br-none'
                : mentionsMe
                ? 'bg-amber-50/70 text-gray-900 rounded-bl-none border border-amber-300 ring-1 ring-amber-200'
                : 'bg-white text-gray-900 rounded-bl-none border border-gray-200'
            }`}
          >
            <p className="break-words whitespace-pre-wrap leading-relaxed">
              {renderMessageText(segments, isCurrentUser)}
            </p>
          </div>
          <ReactionBadges
            reactions={message.reactions}
            alignRight={isCurrentUser}
            onSelectEmoji={handleReaction}
          />
          <MessageMetaFooter
            message={message}
            alignRight={isCurrentUser}
            showPicker={showReactionPicker}
            onTogglePicker={() => setShowReactionPicker((prev) => !prev)}
            onSelectEmoji={handleReaction}
          />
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
