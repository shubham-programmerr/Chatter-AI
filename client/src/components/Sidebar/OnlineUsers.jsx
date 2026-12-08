import React from 'react';
import { UserAvatar } from '../Common/DemoPersonAvatar';

const OnlineUsers = ({
  users,
  currentUserId,
  onViewProfile,
  onMentionUser,
  isDM = false,
  friendStatuses = {},
  busyFriendId = '',
  onSendFriendRequest,
  onAcceptFriendRequest,
  onOpenDm,
  canKickMembers = false,
  roomOwnerId = '',
  busyKickUserId = '',
  onKickUser
}) => {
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
            const uid = user._id?.toString?.() || '';
            const isSelf = Boolean(currentUserId && uid === currentUserId?.toString?.());
            const rel = !isSelf && uid ? friendStatuses[uid] : null;
            const relStatus = rel?.status || 'none';
            const isBusy = Boolean(busyFriendId && (busyFriendId === uid || busyFriendId === rel?.requestId));

            return (
              <div
                key={user._id}
                onContextMenu={(e) => e.preventDefault()}
                style={{ WebkitUserSelect: 'none', WebkitTouchCallout: 'none' }}
                className="flex items-center gap-2 py-2 px-2 rounded-lg hover:bg-blue-50 dark:hover:bg-slate-800 transition group select-none"
              >
                <UserAvatar
                  src={user.profilePicture}
                  alt={user.username}
                  imgClassName="w-8 h-8 md:w-9 md:h-9 rounded-full object-cover shadow-md border-2 border-white dark:border-slate-700"
                  fallbackClassName="w-8 h-8 md:w-9 md:h-9 shadow-md border-2 border-white dark:border-slate-700"
                  buttonClassName="rounded-full focus:outline-none focus:ring-2 focus:ring-blue-400 hover:scale-105 transition cursor-pointer flex-shrink-0"
                  onClick={(dpUrl) => onViewProfile?.({ userId: user._id, username: user.username, dpUrl })}
                  clickableFallback={true}
                  title={`View ${user.username}'s profile`}
                  ariaLabel={`View ${user.username}'s profile`}
                />
                <div className="flex-1 min-w-0">
                  <p className="text-gray-800 dark:text-slate-100 text-sm md:text-base font-semibold truncate group-hover:text-blue-600 dark:group-hover:text-blue-400 transition">{user.username}</p>
                  <p className="text-xs text-green-600 dark:text-green-400 font-medium">● Online</p>
                </div>
                {!isDM && !isSelf && onSendFriendRequest && (
                  <>
                    {relStatus === 'friends' ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => onOpenDm?.(user)}
                        className="px-2 py-1 rounded-md bg-emerald-50 dark:bg-emerald-950/70 hover:bg-emerald-100 dark:hover:bg-emerald-900/70 text-emerald-700 dark:text-emerald-300 text-xs font-bold transition flex-shrink-0 disabled:opacity-50"
                        title={`Message @${user.username} (1v1 DM)`}
                        aria-label={`Open 1v1 DM with ${user.username}`}
                      >
                        💬
                      </button>
                    ) : relStatus === 'incoming' ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => onAcceptFriendRequest?.(rel?.requestId, user)}
                        className="px-2 py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition flex-shrink-0 disabled:opacity-50"
                        title={`Accept friend request from ${user.username}`}
                        aria-label={`Accept friend request from ${user.username}`}
                      >
                        ✓
                      </button>
                    ) : relStatus === 'outgoing' ? (
                      <span
                        className="px-2 py-1 rounded-md bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-300 text-xs font-semibold flex-shrink-0"
                        title={`Friend request sent to ${user.username}`}
                      >
                        ⏳
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => onSendFriendRequest(user)}
                        className="px-2 py-1 rounded-md bg-purple-50 dark:bg-purple-950/70 hover:bg-purple-100 dark:hover:bg-purple-900/70 text-purple-700 dark:text-purple-300 text-xs font-bold transition flex-shrink-0 disabled:opacity-50"
                        title={`Add ${user.username} as friend`}
                        aria-label={`Add ${user.username} as friend`}
                      >
                        +
                      </button>
                    )}
                  </>
                )}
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
                {canKickMembers && !isSelf && onKickUser && uid !== String(roomOwnerId || '') && (
                  <button
                    type="button"
                    disabled={busyKickUserId === uid}
                    onClick={() => onKickUser(user)}
                    className="px-2 py-1 rounded-md bg-red-50 dark:bg-red-950/70 hover:bg-red-100 dark:hover:bg-red-900/70 text-red-600 dark:text-red-300 text-xs font-bold transition flex-shrink-0 disabled:opacity-50"
                    title={`Kick @${user.username} for 6 hours`}
                    aria-label={`Kick ${user.username} from room`}
                  >
                    🚫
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
