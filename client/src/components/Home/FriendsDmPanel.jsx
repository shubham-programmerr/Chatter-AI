import React, { useEffect, useState } from 'react';
import { UserAvatar } from '../Common/DemoPersonAvatar';
import { formatCallHistorySummary } from '../../utils/ringtone';

const formatShortPreview = (lastMessage, peer) => {
  if (!lastMessage) return 'No messages yet';
  if (lastMessage.isDeleted) return '🚫 Message was deleted';
  if (lastMessage.messageType === 'call' || lastMessage.callInfo?.status) {
    const callStatus = lastMessage.callInfo?.status || 'missed';
    const isMissedOrFailed = callStatus === 'missed' || callStatus === 'declined' || callStatus === 'failed';
    const callerId = String(lastMessage.callInfo?.callerId || lastMessage.senderId || '');
    const peerId = peer?._id ? String(peer._id) : '';
    const summary = formatCallHistorySummary({
      status: callStatus,
      durationSec: lastMessage.callInfo?.durationSec || 0,
      callerId,
      recipientId: lastMessage.callInfo?.recipientId,
      callerUsername: lastMessage.senderUsername,
      peerUsername: peer?.username,
      isCallerCurrentUser: peerId && callerId ? callerId !== peerId : null
    });
    return `${isMissedOrFailed ? '📵' : '📞'} ${summary}`;
  }
  const hasPhoto = Boolean(lastMessage.hasPhoto || lastMessage.fileUrl);
  const hasAudio = Boolean(lastMessage.hasAudio || lastMessage.audioUrl);
  if (hasPhoto && !lastMessage.content) return '📷 Shared a photo';
  if (hasAudio && !lastMessage.content) return '🎤 Voice message';
  const prefix = hasPhoto ? '📷 ' : hasAudio ? '🎤 ' : '';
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

const noSelectStyle = {
  WebkitUserSelect: 'none',
  WebkitTouchCallout: 'none'
};

/**
 * Dedicated Home panel separating 1v1 DMs, Friend List, and Friend Requests via compact symbol toggles.
 */
const FriendsDmPanel = ({
  friends = [],
  incomingRequests = [],
  outgoingRequests = [],
  dmThreads = [],
  loading = false,
  busyActionId = '',
  unreadDmCounts = {},
  unreadDmRoomIds = new Set(),
  preferredView = null,
  onPreferredViewHandled,
  onAcceptRequest,
  onDeclineRequest,
  onSearchByUniqueId,
  onSendRequestByUniqueId,
  onOpenDmWithFriend,
  onOpenDmRoom,
  onWarmDmRoom,
  onUnfriend
}) => {
  const [subView, setSubView] = useState('dms');
  const [requestsTab, setRequestsTab] = useState('received');
  const [confirmUnfriendId, setConfirmUnfriendId] = useState(null);
  const [searchIdInput, setSearchIdInput] = useState('');
  const [searchingUser, setSearchingUser] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [searchNotice, setSearchNotice] = useState('');
  const [searchResult, setSearchResult] = useState(null);
  const [searchActionBusy, setSearchActionBusy] = useState(false);
  const dmConversations = dmThreads.filter((t) => t && t.lastMessage);
  const totalRequestsCount = incomingRequests.length + outgoingRequests.length;

  const handleSearchFriendSubmit = async (e) => {
    e.preventDefault();
    const trimmed = searchIdInput.trim();
    if (!trimmed) {
      setSearchError('Enter a Unique ID (e.g. CH-7K9P2M).');
      setSearchResult(null);
      return;
    }
    if (!onSearchByUniqueId) return;

    setSearchingUser(true);
    setSearchError('');
    setSearchNotice('');
    try {
      const data = await onSearchByUniqueId(trimmed);
      setSearchResult(data);
    } catch (err) {
      setSearchResult(null);
      setSearchError(err.response?.data?.error || err.message || 'No user found with that Unique ID.');
    } finally {
      setSearchingUser(false);
    }
  };

  const handleSendSearchRequest = async () => {
    const targetUniqueId = searchResult?.user?.uniqueId;
    if (!targetUniqueId || !onSendRequestByUniqueId || searchActionBusy) return;

    setSearchActionBusy(true);
    setSearchError('');
    setSearchNotice('');
    try {
      const res = await onSendRequestByUniqueId(targetUniqueId);
      setSearchResult((prev) =>
        prev
          ? {
              ...prev,
              relationship: {
                ...prev.relationship,
                status: res?.status || 'outgoing',
                requestId: res?.requestId || prev.relationship?.requestId || null,
                dmRoomId: res?.dmRoomId || prev.relationship?.dmRoomId || null
              }
            }
          : prev
      );
      setSearchNotice(res?.message || 'Friend request sent!');
    } catch (err) {
      setSearchError(err.response?.data?.error || err.message || 'Failed to send friend request.');
    } finally {
      setSearchActionBusy(false);
    }
  };

  const handleSearchCardRespond = async (action) => {
    const requestId = searchResult?.relationship?.requestId;
    if (!requestId || searchActionBusy) return;
    const handler = action === 'accept' ? onAcceptRequest : onDeclineRequest;
    if (!handler) return;

    setSearchActionBusy(true);
    setSearchError('');
    setSearchNotice('');
    try {
      const res = await handler(requestId);
      setSearchResult((prev) => {
        if (!prev) return prev;
        if (action === 'accept') {
          return {
            ...prev,
            relationship: {
              status: 'friends',
              requestId,
              dmRoomId: res?.dmRoomId || prev.relationship?.dmRoomId || null
            }
          };
        }
        return {
          ...prev,
          relationship: { status: 'none', requestId: null, dmRoomId: null }
        };
      });
      setSearchNotice(
        action === 'accept'
          ? `You are now friends with @${searchResult.user.username}!`
          : 'Friend request removed.'
      );
    } catch (err) {
      setSearchError(err.response?.data?.error || err.message || 'Failed to update friend request.');
    } finally {
      setSearchActionBusy(false);
    }
  };

  const getThreadUnreadCount = (thread) => {
    const rid = thread?.roomId ? String(thread.roomId) : '';
    if (!rid) return 0;
    if (unreadDmCounts && typeof unreadDmCounts[rid] === 'number') {
      return Math.max(0, unreadDmCounts[rid]);
    }
    if (typeof thread.unreadCount === 'number') {
      return Math.max(0, thread.unreadCount);
    }
    return unreadDmRoomIds?.has?.(rid) ? 1 : 0;
  };

  const hasAnyUnreadDm =
    dmConversations.some((t) => getThreadUnreadCount(t) > 0) ||
    Boolean(unreadDmRoomIds?.size > 0);

  useEffect(() => {
    if (preferredView === 'dms' || preferredView === 'friends' || preferredView === 'requests') {
      setSubView(preferredView);
      onPreferredViewHandled?.();
    }
  }, [preferredView, onPreferredViewHandled]);

  useEffect(() => {
    if (subView !== 'friends' || !onWarmDmRoom || friends.length === 0) return undefined;
    const warmTimer = setTimeout(() => {
      friends
        .filter((f) => f?.dmRoomId)
        .slice(0, 2)
        .forEach((f) => onWarmDmRoom(f.dmRoomId));
    }, 120);
    return () => clearTimeout(warmTimer);
  }, [subView, friends, onWarmDmRoom]);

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

  const headerTitle =
    subView === 'requests'
      ? 'Friend Requests'
      : subView === 'friends'
      ? 'Friend List'
      : '1v1 Direct Messages';

  const headerIcon =
    subView === 'requests' ? '📩' : subView === 'friends' ? '👥' : '💬';

  return (
    <div
      className="space-y-4 select-none"
      style={noSelectStyle}
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* Compact Header with 3 Separate Small Symbols: DMs | Friends | Requests */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-gray-200 dark:border-slate-800 px-4 py-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xl flex-shrink-0">{headerIcon}</span>
          <h3 className="text-lg md:text-xl font-bold text-gray-800 dark:text-slate-100 truncate">
            {headerTitle}
          </h3>
        </div>

        <div className="flex items-center gap-1.5 flex-shrink-0">
          {/* Small Symbol: 1v1 DMs */}
          <button
            type="button"
            onClick={() => setSubView('dms')}
            className={`inline-flex items-center gap-1.5 h-9 px-2.5 rounded-xl text-sm font-bold border transition ${
              subView === 'dms'
                ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                : hasAnyUnreadDm
                ? 'bg-blue-50 dark:bg-blue-950/70 hover:bg-blue-100 dark:hover:bg-blue-900/70 text-blue-700 dark:text-blue-300 border-blue-300 dark:border-blue-700'
                : 'bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-700 dark:text-slate-200 border-gray-200 dark:border-slate-700'
            }`}
            title={`1v1 DMs (${dmConversations.length})`}
            aria-label={`Direct Messages (${dmConversations.length})`}
            aria-pressed={subView === 'dms'}
          >
            <span className="text-base leading-none" aria-hidden="true">💬</span>
            <span className="tabular-nums leading-none">{dmConversations.length}</span>
          </button>

          {/* Small Symbol: Friend List */}
          <button
            type="button"
            onClick={() => setSubView('friends')}
            className={`inline-flex items-center gap-1.5 h-9 px-2.5 rounded-xl text-sm font-bold border transition ${
              subView === 'friends'
                ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                : 'bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-700 dark:text-slate-200 border-gray-200 dark:border-slate-700'
            }`}
            title={`Friend List (${friends.length})`}
            aria-label={`Friend List (${friends.length})`}
            aria-pressed={subView === 'friends'}
          >
            <span className="text-base leading-none" aria-hidden="true">👥</span>
            <span className="tabular-nums leading-none">{friends.length}</span>
          </button>

          {/* Small Symbol: Friend Requests (Incoming + Sent) */}
          <button
            type="button"
            onClick={() => setSubView('requests')}
            className={`inline-flex items-center gap-1.5 h-9 px-2.5 rounded-xl text-sm font-bold border transition ${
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
            <span className="text-base leading-none" aria-hidden="true">📩</span>
            <span className="tabular-nums leading-none">{totalRequestsCount}</span>
          </button>
        </div>
      </div>

      {/* Sub-view 1: Dedicated 1v1 Direct Messages */}
      {subView === 'dms' && (
        dmConversations.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-md p-8 text-center border border-gray-200 dark:border-slate-800">
            <div className="text-4xl md:text-5xl mb-3">💬</div>
            <p className="text-gray-700 dark:text-slate-200 font-semibold text-base mb-1">No 1v1 DMs yet</p>
            <p className="text-gray-500 dark:text-slate-400 text-xs md:text-sm max-w-md mx-auto">
              Only friends can message 1v1. Open your Friend List (👥) and tap Message to start a conversation.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {dmConversations.map((thread) => {
              const unreadCount = getThreadUnreadCount(thread);
              const peer = thread.peerUser || {};
              return (
                <button
                  key={thread.roomId}
                  type="button"
                  onPointerEnter={() => onWarmDmRoom?.(thread.roomId)}
                  onTouchStart={() => onWarmDmRoom?.(thread.roomId)}
                  onFocus={() => onWarmDmRoom?.(thread.roomId)}
                  onClick={() => onOpenDmRoom?.(thread.roomId, thread)}
                  onContextMenu={(e) => e.preventDefault()}
                  style={noSelectStyle}
                  aria-label={`Open 1v1 DM with @${peer.username || 'User'}${unreadCount > 0 ? ` (${unreadCount} unread)` : ''}`}
                  className="w-full text-left bg-white dark:bg-slate-900 rounded-2xl shadow-md hover:shadow-lg transition border border-gray-200 dark:border-slate-800 hover:border-blue-300 dark:hover:border-blue-700 p-4 flex items-center justify-between gap-3 cursor-pointer select-none focus:outline-none focus:ring-2 focus:ring-blue-400"
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="relative flex-shrink-0">
                      <UserAvatar
                        src={peer.profilePicture}
                        alt={peer.username}
                        imgClassName={`w-11 h-11 rounded-full object-cover border-2 border-white dark:border-slate-700 shadow-sm ${
                          thread.isReadOnly ? 'grayscale opacity-80' : ''
                        }`}
                        fallbackClassName="w-11 h-11 border-2 border-white dark:border-slate-700 shadow-sm"
                      />
                      {!thread.isReadOnly && (
                        <span
                          className={`absolute bottom-0 right-0 w-3 h-3 rounded-full border-2 border-white dark:border-slate-900 ${
                            peer.isOnline ? 'bg-green-500' : 'bg-gray-400 dark:bg-slate-600'
                          }`}
                          title={peer.isOnline ? 'Online' : 'Offline'}
                        />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="font-bold text-gray-800 dark:text-slate-100 text-base md:text-lg truncate select-none">
                          @{peer.username || 'User'}
                        </p>
                        {thread.notificationPrefs?.mutedNotifications && (
                          <span
                            className="text-xs text-gray-400 dark:text-slate-500 flex-shrink-0"
                            title="Notifications off"
                            aria-label="Notifications off"
                          >
                            🔕
                          </span>
                        )}
                        {thread.isReadOnly ? (
                          <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300">
                            🔒 Read-only
                          </span>
                        ) : (
                          <span
                            className={`text-[11px] font-semibold px-1.5 py-0.5 rounded-full ${
                              peer.isOnline
                                ? 'bg-green-100 dark:bg-green-950/70 text-green-700 dark:text-green-300'
                                : 'bg-gray-100 dark:bg-slate-800 text-gray-500 dark:text-slate-400'
                            }`}
                          >
                            {peer.isOnline ? 'Online' : 'Offline'}
                          </span>
                        )}
                      </div>
                      <p className="text-xs md:text-sm text-gray-500 dark:text-slate-400 truncate mt-0.5 select-none">
                        {formatShortPreview(thread.lastMessage, peer)}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5 flex-shrink-0">
                    {thread.lastMessage?.createdAt && (
                      <span
                        className={`text-[11px] ${
                          unreadCount > 0
                            ? 'text-blue-600 dark:text-blue-400 font-semibold'
                            : 'text-gray-400 dark:text-slate-500'
                        }`}
                      >
                        {formatRelativeClock(thread.lastMessage.createdAt)}
                      </span>
                    )}
                    {unreadCount > 0 && (
                      <span
                        data-testid={`dm-unread-count-${thread.roomId}`}
                        className="min-w-[24px] h-6 px-2 rounded-full bg-blue-600 text-white text-xs font-bold inline-flex items-center justify-center tabular-nums shadow-sm"
                        aria-label={`${unreadCount} unread message${unreadCount === 1 ? '' : 's'}`}
                      >
                        {unreadCount > 99 ? '99+' : unreadCount}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )
      )}

      {/* Sub-view 2: Dedicated Friend List */}
      {subView === 'friends' && (
        friends.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-md p-8 text-center border border-gray-200 dark:border-slate-800">
            <div className="text-4xl md:text-5xl mb-3">🫂</div>
            <p className="text-gray-700 dark:text-slate-200 font-semibold text-base mb-1">No friends added yet</p>
            <p className="text-gray-500 dark:text-slate-400 text-xs md:text-sm max-w-md mx-auto">
              Join a shared chat room and tap someone&apos;s avatar or + in Online Users to send a Friend Request.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {friends.map((friend) => {
              const friendId = friend._id;
              const isConfirming = confirmUnfriendId === friendId;
              const isBusy = busyActionId === friendId || busyActionId === friend.dmRoomId;

              return (
                <div
                  key={friendId}
                  onPointerEnter={() => friend.dmRoomId && onWarmDmRoom?.(friend.dmRoomId)}
                  onTouchStart={() => friend.dmRoomId && onWarmDmRoom?.(friend.dmRoomId)}
                  className="bg-white dark:bg-slate-900 rounded-2xl shadow-md hover:shadow-lg transition border border-gray-200 dark:border-slate-800 hover:border-indigo-300 dark:hover:border-indigo-700 p-4 flex items-center justify-between gap-3 flex-wrap"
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
                        <p className="font-bold text-gray-800 dark:text-slate-100 text-base md:text-lg truncate">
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
                      </div>
                      <p className="text-xs text-gray-500 dark:text-slate-400 truncate mt-0.5">
                        {friend.sharedRoom?.name ? `Friends from #${friend.sharedRoom.name}` : 'Connected friend'}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 flex-shrink-0">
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
                          onPointerEnter={() => friend.dmRoomId && onWarmDmRoom?.(friend.dmRoomId)}
                          onTouchStart={() => friend.dmRoomId && onWarmDmRoom?.(friend.dmRoomId)}
                          onFocus={() => friend.dmRoomId && onWarmDmRoom?.(friend.dmRoomId)}
                          onClick={() => onOpenDmWithFriend?.(friendId, friend.dmRoomId, friend)}
                          className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-600 hover:to-blue-700 text-white text-xs md:text-sm font-semibold shadow-sm hover:shadow transition disabled:opacity-50"
                        >
                          💬 Message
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
        )
      )}

      {/* Sub-view 3: Dedicated Friend Requests (Two tabs: Requests Received/Sent | Search Friend) */}
      {subView === 'requests' && (
        <div className="space-y-4">
          <div className="inline-flex rounded-xl bg-white dark:bg-slate-900 p-1 shadow-sm border border-gray-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setRequestsTab('received')}
              className={`px-3.5 py-2 rounded-lg text-xs md:text-sm font-bold transition flex items-center gap-1.5 ${
                requestsTab === 'received'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'text-gray-600 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-800'
              }`}
            >
              <span>📩</span>
              <span>Requests Received</span>
              <span
                className={`text-[11px] px-1.5 py-0.5 rounded-full tabular-nums ${
                  requestsTab === 'received'
                    ? 'bg-white/20 text-white'
                    : 'bg-gray-100 dark:bg-slate-800 text-gray-600 dark:text-slate-300'
                }`}
              >
                {totalRequestsCount}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setRequestsTab('search')}
              className={`px-3.5 py-2 rounded-lg text-xs md:text-sm font-bold transition flex items-center gap-1.5 ${
                requestsTab === 'search'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-gray-600 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-800'
              }`}
            >
              <span>🔍</span>
              <span>Search Friend</span>
            </button>
          </div>

          {requestsTab === 'search' ? (
            <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-md p-4 sm:p-5 border border-gray-200 dark:border-slate-800 space-y-4">
              <div>
                <h4 className="text-sm sm:text-base font-bold text-gray-800 dark:text-slate-100">
                  🔍 Search &amp; Add Friend by Unique ID
                </h4>
                <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                  Ask your friend for their Unique ID (shown after Username in Profile) and send a request directly.
                </p>
              </div>

              <form onSubmit={handleSearchFriendSubmit} className="flex flex-col sm:flex-row gap-2.5">
                <input
                  type="text"
                  value={searchIdInput}
                  onChange={(e) => {
                    setSearchIdInput(e.target.value.toUpperCase());
                    setSearchError('');
                    setSearchNotice('');
                  }}
                  maxLength={16}
                  placeholder="Enter Unique ID (e.g. CH-7K9P2M)"
                  aria-label="Search user by Unique ID"
                  className="flex-1 px-4 py-2.5 border border-gray-300 dark:border-slate-700 rounded-xl bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-slate-100 placeholder-gray-400 dark:placeholder-slate-500 font-mono uppercase tracking-wider focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-200 dark:focus:ring-blue-500/40 transition text-sm"
                />
                <button
                  type="submit"
                  disabled={searchingUser}
                  className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-blue-500 to-indigo-600 hover:from-blue-600 hover:to-indigo-700 text-white text-xs sm:text-sm font-semibold shadow-sm hover:shadow transition disabled:opacity-50 flex-shrink-0"
                >
                  {searchingUser ? 'Searching...' : '🔍 Search'}
                </button>
              </form>

              {searchError && (
                <div className="bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm">
                  {searchError}
                </div>
              )}

              {searchNotice && (
                <div className="bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-medium">
                  {searchNotice}
                </div>
              )}

              {searchResult?.user && (
                <div className="p-4 rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800/70 flex items-center justify-between gap-3 flex-wrap">
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="relative flex-shrink-0">
                      <UserAvatar
                        src={searchResult.user.profilePicture}
                        alt={searchResult.user.username}
                        imgClassName="w-11 h-11 rounded-full object-cover border-2 border-white dark:border-slate-700 shadow-sm"
                        fallbackClassName="w-11 h-11 border-2 border-white dark:border-slate-700 shadow-sm"
                      />
                      <span
                        className={`absolute bottom-0 right-0 w-3 h-3 rounded-full border-2 border-white dark:border-slate-900 ${
                          searchResult.user.isOnline ? 'bg-green-500' : 'bg-gray-400 dark:bg-slate-600'
                        }`}
                      />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="font-bold text-gray-800 dark:text-slate-100 text-sm sm:text-base truncate">
                          @{searchResult.user.username}
                        </p>
                        <span className="font-mono text-xs font-semibold px-2 py-0.5 rounded-md bg-blue-100 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300">
                          {searchResult.user.uniqueId}
                        </span>
                      </div>
                      <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                        {searchResult.user.isOnline ? '● Online' : 'Offline'}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 flex-shrink-0">
                    {searchResult.relationship?.status === 'self' && (
                      <span className="px-3 py-1.5 rounded-xl bg-gray-200 dark:bg-slate-700 text-gray-600 dark:text-slate-300 text-xs font-semibold">
                        This is you
                      </span>
                    )}
                    {searchResult.relationship?.status === 'none' && (
                      <button
                        type="button"
                        disabled={searchActionBusy}
                        onClick={handleSendSearchRequest}
                        className="px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 text-white text-xs sm:text-sm font-semibold shadow-sm transition disabled:opacity-50"
                      >
                        {searchActionBusy ? 'Sending...' : '➕ Add Friend'}
                      </button>
                    )}
                    {searchResult.relationship?.status === 'outgoing' && (
                      <>
                        <span className="px-3 py-1.5 rounded-xl bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300 text-xs font-semibold">
                          ⏳ Request Sent
                        </span>
                        {searchResult.relationship?.requestId && (
                          <button
                            type="button"
                            disabled={searchActionBusy}
                            onClick={() => handleSearchCardRespond('decline')}
                            className="px-3 py-1.5 rounded-xl bg-gray-200 dark:bg-slate-700 hover:bg-gray-300 dark:hover:bg-slate-600 text-gray-700 dark:text-slate-200 text-xs font-semibold transition disabled:opacity-50"
                          >
                            Cancel
                          </button>
                        )}
                      </>
                    )}
                    {searchResult.relationship?.status === 'incoming' && (
                      <>
                        <button
                          type="button"
                          disabled={searchActionBusy}
                          onClick={() => handleSearchCardRespond('accept')}
                          className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-semibold shadow-sm transition disabled:opacity-50"
                        >
                          {searchActionBusy ? '...' : '✓ Accept Request'}
                        </button>
                        <button
                          type="button"
                          disabled={searchActionBusy}
                          onClick={() => handleSearchCardRespond('decline')}
                          className="px-3 py-2 rounded-xl bg-gray-200 dark:bg-slate-700 hover:bg-gray-300 dark:hover:bg-slate-600 text-gray-700 dark:text-slate-200 text-xs font-semibold transition disabled:opacity-50"
                        >
                          Decline
                        </button>
                      </>
                    )}
                    {searchResult.relationship?.status === 'friends' && (
                      <>
                        <span className="px-3 py-1.5 rounded-xl bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 text-xs font-semibold">
                          ✓ Friends
                        </span>
                        <button
                          type="button"
                          onClick={() => onOpenDmWithFriend?.(searchResult.user._id, searchResult.relationship?.dmRoomId, searchResult.user)}
                          className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs sm:text-sm font-semibold shadow-sm transition"
                        >
                          💬 Message
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : incomingRequests.length === 0 && outgoingRequests.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-md p-8 text-center border border-gray-200 dark:border-slate-800">
              <div className="text-4xl mb-2">📭</div>
              <p className="text-gray-700 dark:text-slate-200 font-semibold text-sm md:text-base">
                No pending friend requests
              </p>
              <p className="text-gray-500 dark:text-slate-400 text-xs mt-1">
                Switch to Search Friend to add someone by Unique ID, or tap + inside a shared room.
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
                                {reqItem.room?.name ? `Met in #${reqItem.room.name}` : 'Added via Unique ID'}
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
                                {reqItem.room?.name ? `Sent from #${reqItem.room.name}` : 'Sent via Unique ID'}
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
      )}
    </div>
  );
};

export default FriendsDmPanel;
