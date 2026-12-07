import React, { useEffect, useState } from 'react';
import { UserAvatar } from '../Common/DemoPersonAvatar';

const formatShortPreview = (lastMessage) => {
  if (!lastMessage) return 'No messages yet — say hi!';
  if (lastMessage.isDeleted) return '🚫 Message was deleted';
  if (lastMessage.fileUrl && !lastMessage.content) return '📷 Shared a photo';
  if (lastMessage.audioUrl && !lastMessage.content) return '🎤 Voice message';
  const prefix = lastMessage.fileUrl ? '📷 ' : lastMessage.audioUrl ? '🎤 ' : '';
  return `${prefix}${lastMessage.content || ''}`;
};

const formatRelativeClock = (value) => {
  if (!value) return '';
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return '';
  const now = new Date();
  const sameDay = dt.toDateString() === now.toDateString();
  return sameDay
    ? dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : dt.toLocaleDateString([], { month: 'short', day: 'numeric' });
};

/**
 * Dedicated Home panel for 1v1 DMs / Friends list with compact Friend List & Requests symbols.
 */
const FriendsDmPanel = ({
  friends = [],
  incomingRequests = [],
  outgoingRequests = [],
  dmThreads = [],
  loading = false,
  busyActionId = '',
  unreadDmRoomIds = new Set(),
  preferredView = 'friends',
  onPreferredViewHandled,
  onAcceptRequest,
  onDeclineRequest,
  onOpenDmWithFriend,
  onOpenDmRoom,
  onUnfriend
}) => {
  const [subView, setSubView] = useState('friends');
  const [confirmUnfriendId, setConfirmUnfriendId] = useState(null);
  const unfriendedThreads = dmThreads.filter((t) => t && t.isReadOnly);
  const totalRequestsCount = incomingRequests.length + outgoingRequests.length;

  useEffect(() => {
    if (preferredView === 'requests' || preferredView === 'friends') {
      setSubView(preferredView);
      onPreferredViewHandled?.();
    }
  }, [preferredView, onPreferredViewHandled]);

  if (loading && friends.length === 0 && incomingRequests.length === 0 && dmThreads.length === 0) {
    return (
      <div className="space-y-3 md:space-y-4">
        {[0, 1, 2].map((idx) => (
          <div
            key={idx}
            className="bg-white dark:bg-slate-900 rounded-2xl shadow-md border border-gray-200 dark:border-slate-800 p-4 md:p-5 animate-pulse"
          >
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-full bg-gray-200 dark:bg-slate-800" />
              <div className="flex-1 space-y-2">
                <div className="h-4 bg-gray-200 dark:bg-slate-800 rounded w-1/3" />
                <div className="h-3 bg-gray-100 dark:bg-slate-800/80 rounded w-1/2" />
              </div>
              <div className="h-9 bg-blue-100 dark:bg-blue-950/60 rounded-lg w-24" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Compact Header with Small Friend List & Friend Requests Symbols */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-gray-200 dark:border-slate-800 px-4 py-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-lg flex-shrink-0">{subView === 'requests' ? '📩' : '💬'}</span>
          <h3 className="text-base md:text-lg font-bold text-gray-800 dark:text-slate-100 truncate">
            {subView === 'requests' ? 'Friend Requests' : 'Friends & 1v1 DMs'}
          </h3>
        </div>

        <div className="flex items-center gap-1.5 flex-shrink-0">
          {/* Small Symbol: Friend List */}
          <button
            type="button"
            onClick={() => setSubView('friends')}
            className={`inline-flex items-center gap-1.5 h-9 px-2.5 rounded-xl text-xs font-bold border transition ${
              subView === 'friends'
                ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                : 'bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-700 dark:text-slate-200 border-gray-200 dark:border-slate-700'
            }`}
            title={`Friend List (${friends.length})`}
            aria-label={`Friend List (${friends.length})`}
            aria-pressed={subView === 'friends'}
          >
            <span className="text-sm leading-none" aria-hidden="true">👥</span>
            <span className="tabular-nums leading-none">{friends.length}</span>
          </button>

          {/* Small Symbol: Friend Requests (Incoming + Sent) */}
          <button
            type="button"
            onClick={() => setSubView((prev) => (prev === 'requests' ? 'friends' : 'requests'))}
            className={`inline-flex items-center gap-1.5 h-9 px-2.5 rounded-xl text-xs font-bold border transition ${
              subView === 'requests'
                ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                : incomingRequests.length > 0
                ? 'bg-emerald-50 dark:bg-emerald-950/70 hover:bg-emerald-100 dark:hover:bg-emerald-900/70 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700'
                : outgoingRequests.length > 0
                ? 'bg-amber-50 dark:bg-amber-950/60 hover:bg-amber-100 dark:hover:bg-amber-900/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                : 'bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-600 dark:text-slate-300 border-gray-200 dark:border-slate-700'
            }`}
            title={`Friend Requests (${incomingRequests.length} incoming, ${outgoingRequests.length} sent)`}
            aria-label={`Friend Requests (${totalRequestsCount})`}
            aria-pressed={subView === 'requests'}
          >
            <span className="text-sm leading-none" aria-hidden="true">📩</span>
            <span className="tabular-nums leading-none">{totalRequestsCount}</span>
          </button>
        </div>
      </div>

      {subView === 'requests' ? (
        <div className="space-y-4">
          {incomingRequests.length === 0 && outgoingRequests.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-md p-8 text-center border border-gray-200 dark:border-slate-800">
              <div className="text-4xl mb-2">📭</div>
              <p className="text-gray-700 dark:text-slate-200 font-semibold text-sm md:text-base">
                No pending friend requests
              </p>
              <p className="text-gray-500 dark:text-slate-400 text-xs mt-1">
                Join any shared chat room and tap someone&apos;s avatar or + in Online Users to send one.
              </p>
            </div>
          ) : (
            <>
              {incomingRequests.length > 0 && (
                <section className="bg-white dark:bg-slate-900 rounded-2xl shadow-md border border-emerald-200 dark:border-emerald-900/60 overflow-hidden">
                  <div className="px-4 py-2.5 bg-gradient-to-r from-emerald-50 to-teal-50 dark:from-emerald-950/40 dark:to-slate-900 border-b border-emerald-100 dark:border-slate-800 flex items-center justify-between">
                    <h4 className="text-xs md:text-sm font-bold text-gray-800 dark:text-slate-100">
                      📩 Received ({incomingRequests.length})
                    </h4>
                  </div>
                  <div className="divide-y divide-gray-100 dark:divide-slate-800">
                    {incomingRequests.map((reqItem) => {
                      const isBusy = busyActionId === reqItem._id;
                      return (
                        <div key={reqItem._id} className="p-3.5 md:p-4 flex items-center justify-between gap-3 flex-wrap">
                          <div className="flex items-center gap-3 min-w-0 flex-1">
                            <UserAvatar
                              src={reqItem.user?.profilePicture}
                              alt={reqItem.user?.username}
                              imgClassName="w-9 h-9 rounded-full object-cover border border-gray-200 dark:border-slate-700 flex-shrink-0"
                              fallbackClassName="w-9 h-9 border border-gray-200 dark:border-slate-700 flex-shrink-0"
                            />
                            <div className="min-w-0">
                              <p className="font-bold text-sm text-gray-800 dark:text-slate-100 truncate">
                                @{reqItem.user?.username || 'User'}
                              </p>
                              <p className="text-[11px] text-gray-500 dark:text-slate-400 truncate">
                                {reqItem.room?.name ? `Met in #${reqItem.room.name}` : 'From shared room'}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 flex-shrink-0">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => onAcceptRequest?.(reqItem._id)}
                              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition shadow-sm disabled:opacity-50"
                            >
                              {isBusy ? '...' : '✓ Accept'}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => onDeclineRequest?.(reqItem._id)}
                              className="px-2.5 py-1.5 rounded-lg bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-700 dark:text-slate-300 text-xs font-semibold transition disabled:opacity-50"
                            >
                              Decline
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {outgoingRequests.length > 0 && (
                <section className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-gray-200 dark:border-slate-800 overflow-hidden">
                  <div className="px-4 py-2.5 bg-gray-50 dark:bg-slate-800/70 border-b border-gray-100 dark:border-slate-800 flex items-center justify-between">
                    <h4 className="text-xs md:text-sm font-bold text-gray-700 dark:text-slate-300">
                      ⏳ Sent ({outgoingRequests.length})
                    </h4>
                  </div>
                  <div className="divide-y divide-gray-100 dark:divide-slate-800">
                    {outgoingRequests.map((reqItem) => {
                      const isBusy = busyActionId === reqItem._id;
                      return (
                        <div key={reqItem._id} className="px-4 py-3 flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <UserAvatar
                              src={reqItem.user?.profilePicture}
                              alt={reqItem.user?.username}
                              imgClassName="w-8 h-8 rounded-full object-cover border border-gray-200 dark:border-slate-700 flex-shrink-0"
                              fallbackClassName="w-8 h-8 border border-gray-200 dark:border-slate-700 flex-shrink-0"
                            />
                            <div className="min-w-0">
                              <p className="font-semibold text-sm text-gray-800 dark:text-slate-100 truncate">
                                @{reqItem.user?.username || 'User'}
                              </p>
                              <p className="text-[11px] text-gray-500 dark:text-slate-400 truncate">
                                {reqItem.room?.name ? `Sent from #${reqItem.room.name}` : 'Pending approval'}
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => onDeclineRequest?.(reqItem._id)}
                            className="px-3 py-1 rounded-lg bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-600 dark:text-slate-300 text-xs font-semibold transition flex-shrink-0 disabled:opacity-50"
                          >
                            {isBusy ? '...' : 'Cancel'}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {/* Friends & Active 1v1 DMs */}
          {friends.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-md p-8 text-center border border-gray-200 dark:border-slate-800">
              <div className="text-4xl md:text-5xl mb-3">🫂</div>
              <p className="text-gray-700 dark:text-slate-200 font-semibold text-base mb-1">No friends added yet</p>
              <p className="text-gray-500 dark:text-slate-400 text-xs md:text-sm max-w-md mx-auto">
                Join a shared chat room and tap someone&apos;s avatar or + in Online Users to send a Friend Request and unlock 1v1 DMs.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {friends.map((friend) => {
                const friendId = friend._id;
                const isConfirming = confirmUnfriendId === friendId;
                const isBusy = busyActionId === friendId || busyActionId === friend.dmRoomId;
                const hasUnread = friend.dmRoomId && unreadDmRoomIds.has(String(friend.dmRoomId));

                return (
                  <div
                    key={friendId}
                    className="bg-white dark:bg-slate-900 rounded-2xl shadow-md hover:shadow-lg transition border border-gray-200 dark:border-slate-800 hover:border-blue-300 dark:hover:border-blue-700 p-4 flex items-center justify-between gap-3 flex-wrap"
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <div className="relative flex-shrink-0">
                        <UserAvatar
                          src={friend.profilePicture}
                          alt={friend.username}
                          imgClassName="w-11 h-11 rounded-full object-cover border-2 border-white dark:border-slate-700 shadow-sm"
                          fallbackClassName="w-11 h-11 border-2 border-white dark:border-slate-700 shadow-sm"
                        />
                        <span
                          className={`absolute bottom-0 right-0 w-3 h-3 rounded-full border-2 border-white dark:border-slate-900 ${
                            friend.isOnline ? 'bg-green-500' : 'bg-gray-400 dark:bg-slate-600'
                          }`}
                          title={friend.isOnline ? 'Online' : 'Offline'}
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="font-bold text-gray-800 dark:text-slate-100 text-sm md:text-base truncate">
                            @{friend.username}
                          </p>
                          <span
                            className={`text-[11px] font-semibold px-1.5 py-0.5 rounded-full ${
                              friend.isOnline
                                ? 'bg-green-100 dark:bg-green-950/70 text-green-700 dark:text-green-300'
                                : 'bg-gray-100 dark:bg-slate-800 text-gray-500 dark:text-slate-400'
                            }`}
                          >
                            {friend.isOnline ? 'Online' : 'Offline'}
                          </span>
                          {hasUnread && (
                            <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-blue-600 text-white animate-pulse">
                              New
                            </span>
                          )}
                        </div>
                        <p className="text-xs md:text-sm text-gray-500 dark:text-slate-400 truncate mt-0.5">
                          {formatShortPreview(friend.lastMessage)}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 flex-shrink-0">
                      {friend.lastMessage?.createdAt && (
                        <span className="text-[11px] text-gray-400 dark:text-slate-500 hidden sm:inline">
                          {formatRelativeClock(friend.lastMessage.createdAt)}
                        </span>
                      )}

                      {isConfirming ? (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={async () => {
                              await onUnfriend?.(friendId);
                              setConfirmUnfriendId(null);
                            }}
                            className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition disabled:opacity-50"
                          >
                            Confirm Unfriend
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmUnfriendId(null)}
                            className="px-2.5 py-1.5 rounded-lg bg-gray-100 dark:bg-slate-800 text-gray-600 dark:text-slate-300 text-xs font-semibold transition"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => onOpenDmWithFriend?.(friendId, friend.dmRoomId)}
                            className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-600 hover:to-blue-700 text-white text-xs md:text-sm font-semibold shadow-sm hover:shadow transition disabled:opacity-50"
                          >
                            💬 {friend.dmRoomId ? 'Open DM' : 'Message'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmUnfriendId(friendId)}
                            className="px-2.5 py-2 rounded-xl bg-gray-100 dark:bg-slate-800 hover:bg-red-50 dark:hover:bg-red-950/60 text-gray-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 text-xs font-semibold transition"
                            title={`Unfriend @${friend.username}`}
                            aria-label={`Unfriend @${friend.username}`}
                          >
                            Unfriend
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Read-only Past DM History (when unfriended) */}
          {unfriendedThreads.length > 0 && (
            <section className="space-y-3">
              <h4 className="text-sm font-bold text-gray-700 dark:text-slate-200 flex items-center gap-2">
                <span>🔒</span> Past 1v1 DMs — Read-Only ({unfriendedThreads.length})
              </h4>
              <div className="space-y-2.5">
                {unfriendedThreads.map((thread) => (
                  <div
                    key={thread.roomId}
                    className="bg-white/85 dark:bg-slate-900/80 rounded-2xl border border-gray-200 dark:border-slate-800 p-4 flex items-center justify-between gap-3 flex-wrap"
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <UserAvatar
                        src={thread.peerUser?.profilePicture}
                        alt={thread.peerUser?.username}
                        imgClassName="w-10 h-10 rounded-full object-cover border border-gray-200 dark:border-slate-700 flex-shrink-0 grayscale"
                        fallbackClassName="w-10 h-10 border border-gray-200 dark:border-slate-700 flex-shrink-0 opacity-80"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="font-bold text-sm text-gray-800 dark:text-slate-200 truncate">
                            @{thread.peerUser?.username || 'User'}
                          </p>
                          <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300">
                            🔒 Read-only (Not friends)
                          </span>
                        </div>
                        <p className="text-xs text-gray-500 dark:text-slate-400 truncate mt-0.5">
                          {formatShortPreview(thread.lastMessage)}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenDmRoom?.(thread.roomId)}
                      className="px-3.5 py-1.5 rounded-xl bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-700 dark:text-slate-200 text-xs md:text-sm font-semibold transition flex-shrink-0"
                    >
                      View History
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
};

export default FriendsDmPanel;
