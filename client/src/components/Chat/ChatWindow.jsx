import React, { useState, useEffect, useRef } from 'react';
import MessageBubble from './MessageBubble';
import TypingIndicator from './TypingIndicator';

const ChatWindow = ({ messages, typing, currentUser, onSendMessage, onReact, onViewProfile }) => {
  const [input, setInput] = useState('');
  const messagesEndRef = useRef(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'auto' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages.length, typing.length]);

  const handleSubmit = (e) => {
    e.preventDefault();
    if (input.trim()) {
      onSendMessage(input);
      setInput('');
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0 bg-gradient-to-b from-gray-50 to-white">
      {/* Messages Area - Scrollable */}
      <div className="flex-1 overflow-y-auto p-2 md:p-4 space-y-2 min-h-0 pb-20 md:pb-4">
        {messages.length === 0 ? (
          <div className="h-full flex items-center justify-center">
            <div className="text-center px-4">
              <div className="text-4xl md:text-5xl mb-3">💬</div>
              <p className="text-gray-400 text-base md:text-base">No messages yet. Start the conversation!</p>
            </div>
          </div>
        ) : (
          <>
            {messages.map((msg) => (
              <MessageBubble
                key={msg.clientMsgId || msg._id}
                message={msg}
                isCurrentUser={msg.sender?._id === currentUser?._id}
                isBot={msg.isBot}
                onReact={onReact}
                onViewProfile={onViewProfile}
              />
            ))}
          </>
        )}
        {typing.length > 0 && (
          <div className="py-2">
            <TypingIndicator users={typing} />
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Input Area - Always visible at bottom */}
      <div className="border-t border-gray-200 p-2 md:p-4 bg-white shadow-lg flex-shrink-0 z-50" style={{ WebkitOverflowScrolling: 'touch' }}>
        <form onSubmit={handleSubmit} className="space-y-1 md:space-y-2 max-w-7xl mx-auto">
          <div className="flex gap-2 md:gap-3">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Type a message..."
              className="flex-1 border border-gray-300 rounded-full px-3 md:px-4 py-2.5 md:py-2.5 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition bg-gray-50 text-gray-800 text-base md:text-sm"
            />
            <button
              type="submit"
              className="bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-600 hover:to-blue-700 text-white px-4 md:px-6 py-2.5 md:py-2.5 rounded-full transition font-semibold shadow-md hover:shadow-lg transform hover:scale-105 active:scale-95 text-base md:text-sm flex-shrink-0"
            >
              Send
            </button>
          </div>
          <p className="text-sm md:text-xs text-gray-500 flex items-center gap-1 px-1 hidden md:flex">
            <span>💡</span> <span className="hidden lg:inline">Tip: Type @bot to get AI assistance</span>
          </p>
        </form>
      </div>
    </div>
  );
};

export default ChatWindow;
