import React, { useState } from 'react';
import { UserAvatar } from '../Common/DemoPersonAvatar';

const REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🔥', '👏', '🎉'];

const formatTime = (date) =>
  new Date(date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

const getReactionCount = (reaction) =>
  (reaction.users?.length || 0) + (reaction.botReacted ? 1 : 0);

const getReactionTooltip = (reaction) => {
  const names = [];
  if (reaction.botReacted) names.push('ChatterAI 🤖');
  if (Array.isArray(reaction.users)) {
    reaction.users.filter(Boolean).forEach((u) => {
      if (u.username) names.push(u.username);
    });
  }
  return names.join(', ');
};

const ReactionSection = ({
  reactions,
  alignRight,
  showPicker,
  onTogglePicker,
  onSelectEmoji
}) => (
  <div className={`flex items-center gap-0.5 mt-1 flex-wrap ${alignRight ? 'justify-end' : ''}`}>
    {reactions && reactions.length > 0 && (
      <div className="flex gap-1 flex-wrap">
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
    )}

    <div className="relative">
      <button
        type="button"
        onClick={onTogglePicker}
        className="opacity-70 md:opacity-0 md:group-hover:opacity-100 focus:opacity-100 transition p-1 rounded hover:bg-gray-200 text-base"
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

const MessageBubble = ({ message, isCurrentUser, isBot, onReact, onViewProfile }) => {
  const [showReactionPicker, setShowReactionPicker] = useState(false);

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
            <p className="text-sm md:text-xs font-bold text-purple-600 mb-0.5">ChatterAI</p>
            <div className="bg-gradient-to-br from-purple-50 to-violet-50 text-gray-900 px-3.5 py-2 rounded-2xl rounded-tl-sm shadow-sm border border-purple-100">
              <p className="break-words whitespace-pre-wrap text-[17px] md:text-base leading-relaxed">{message.content}</p>
            </div>
            <p className="text-xs text-gray-400 mt-0.5">{formatTime(message.createdAt)}</p>
            <ReactionSection
              reactions={message.reactions}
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
                : 'bg-white text-gray-900 rounded-bl-none border border-gray-200'
            }`}
          >
            <p className="break-words whitespace-pre-wrap leading-relaxed">{message.content}</p>
          </div>
          <p className="text-xs text-gray-400 mt-0.5">{formatTime(message.createdAt)}</p>
          <ReactionSection
            reactions={message.reactions}
            alignRight={isCurrentUser}
            showPicker={showReactionPicker}
            onTogglePicker={() => setShowReactionPicker((prev) => !prev)}
            onSelectEmoji={handleReaction}
          />
        </div>
      </div>
    </div>
  );
};

export default MessageBubble;
