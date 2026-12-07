import React from 'react';
import { UserAvatar } from '../Common/DemoPersonAvatar';

const OnlineUsers = ({ users, currentUserId, onViewProfile, onMentionUser }) => {
  const onlineUsers = users.filter((user) => user.isOnline);

  return (
    <div className="p-3 md:p-4 bg-gradient-to-b from-white to-gray-50 dark:from-slate-900 dark:to-slate-950 w-full h-full flex flex-col">
      {/* Header - Always visible */}
      <div className="flex items-center gap-2 mb-3 flex-shrink-0">
        <div className="flex items-center justify-center w-5 h-5 md:w-6 md:h-6 rounded-full bg-gradient-to-br from-green-400 to-green-600 animate-pulse"></div>
        <h3 className="font-bold text-gray-800 dark:text-slate-100 text-sm md:text-base">
          Online ({onlineUsers.length})
        </h3>
      </div>

      {/* Users List - Scrollable */}
      {onlineUsers.length === 0 ? (
        <div className="flex-1 flex items-center justify-center">
          <p className="text-gray-500 dark:text-slate-400 text-sm md:text-base text-center">No users online</p>
        </div>
      ) : (
        <div className="space-y-2 overflow-y-auto flex-1 pr-1">
          {onlineUsers.map((user) => {
            const isSelf = currentUserId && user._id?.toString?.() === currentUserId?.toString?.();
            return (
              <div key={user._id} className="flex items-center gap-2.5 py-2 px-2 rounded-lg hover:bg-blue-50 dark:hover:bg-slate-800 transition group">
                <UserAvatar
                  src={user.profilePicture}
                  alt={user.username}
                  imgClassName="w-8 h-8 md:w-9 md:h-9 rounded-full object-cover shadow-md border-2 border-white dark:border-slate-700"
                  fallbackClassName="w-8 h-8 md:w-9 md:h-9 shadow-md border-2 border-white dark:border-slate-700"
                  buttonClassName="rounded-full focus:outline-none focus:ring-2 focus:ring-blue-400 hover:scale-105 transition cursor-pointer flex-shrink-0"
                  onClick={(dpUrl) => onViewProfile?.({ username: user.username, dpUrl })}
                  clickableFallback={false}
                  title={`View ${user.username}'s DP`}
                  ariaLabel={`View ${user.username}'s profile picture`}
                />
                <div className="flex-1 min-w-0">
                  <p className="text-gray-800 dark:text-slate-100 text-sm md:text-base font-semibold truncate group-hover:text-blue-600 dark:group-hover:text-blue-400 transition">{user.username}</p>
                  <p className="text-xs text-green-600 dark:text-green-400 font-medium">● Online</p>
                </div>
                {onMentionUser && !isSelf && (
                  <button
                    type="button"
                    onClick={() => onMentionUser(user)}
                    className="px-2 py-1 rounded-md bg-blue-50 dark:bg-blue-950/70 hover:bg-blue-100 dark:hover:bg-blue-900/70 text-blue-600 dark:text-blue-300 text-xs font-bold transition flex-shrink-0"
                    title={`Mention @${user.username}`}
                    aria-label={`Mention @${user.username}`}
                  >
                    @
                  </button>
                )}
                <div className="w-2.5 h-2.5 rounded-full bg-green-500 flex-shrink-0 animate-pulse"></div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default OnlineUsers;
