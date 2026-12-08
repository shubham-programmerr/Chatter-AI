import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { UserAvatar } from '../Common/DemoPersonAvatar';

const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:5000/api').replace(
  'localhost',
  window.location.hostname !== 'localhost' ? window.location.hostname : 'localhost'
);

/**
 * Modal opened from room composer "+" menu showing ONLY friends not currently in the room.
 */
const InviteFriendsModal = ({
  isOpen,
  roomId,
  roomName,
  isPrivate = false,
  token,
  onClose
}) => {
  const [friends, setFriends] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [invitingId, setInvitingId] = useState('');

  useEffect(() => {
    if (!isOpen || !roomId || !token) return;
    let active = true;
    setLoading(true);
    setError('');
    setQuery('');

    axios
      .get(`${API_URL}/friends/invitable/${roomId}`, {
        headers: { Authorization: `Bearer ${token}` }
      })
      .then((res) => {
        if (!active) return;
        setFriends(res.data?.friends || []);
      })
      .catch((err) => {
        if (!active) return;
        setError(err.response?.data?.error || 'Failed to load friends');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [isOpen, roomId, token]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const trimmed = query.trim().toLowerCase();
  const visibleFriends = trimmed
    ? friends.filter((f) => (f.username || '').toLowerCase().includes(trimmed))
    : friends;

  const handleInviteFriend = async (friend) => {
    const fid = friend?._id;
    if (!fid || invitingId) return;
    setInvitingId(fid);
    setError('');
    try {
      await axios.post(
        `${API_URL}/friends/room-invites`,
        { roomId, friendId: fid },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setFriends((prev) =>
        prev.map((item) =>
          item._id === fid ? { ...item, alreadyInvited: true } : item
        )
      );
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to send invite');
    } finally {
      setInvitingId('');
    }
  };

  return (
    <div
      className="fixed inset-0 bg-black/65 flex items-center justify-center z-50 p-4"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-slate-900 border border-transparent dark:border-slate-700 rounded-2xl shadow-2xl max-w-md w-full max-h-[82dvh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3.5 border-b border-gray-200 dark:border-slate-800 bg-gradient-to-r from-blue-50 to-purple-50 dark:from-slate-800 dark:to-slate-900 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h3 className="font-bold text-gray-800 dark:text-slate-100 text-base truncate flex items-center gap-1.5">
              <span>📩</span> Invite Friend to #{roomName || 'Room'}
            </h3>
            <p className="text-xs text-gray-500 dark:text-slate-400 truncate mt-0.5">
              {isPrivate
                ? 'Accepted friends join this private room directly in 1v1 DM'
                : 'Sends invite card to their 1v1 DM • shows friends not in room'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-gray-500 dark:text-slate-400 hover:text-gray-800 dark:hover:text-white rounded-lg px-2 py-1 transition font-bold flex-shrink-0"
            aria-label="Close invite modal"
          >
            ✕
          </button>
        </div>

        {friends.length > 4 && (
          <div className="px-4 pt-3">
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search friends..."
              className="w-full px-3 py-2 text-sm rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 text-gray-800 dark:text-slate-100 placeholder-gray-400 dark:placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
        )}

        {error && (
          <div className="mx-4 mt-3 px-3 py-2 rounded-xl bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        <div className="p-4 overflow-y-auto flex-1 space-y-2.5">
          {loading ? (
            <div className="py-8 text-center text-sm text-gray-500 dark:text-slate-400">
              Loading friends...
            </div>
          ) : visibleFriends.length === 0 ? (
            <div className="py-8 text-center">
              <div className="text-4xl mb-2">🫂</div>
              <p className="text-sm font-semibold text-gray-700 dark:text-slate-200">
                {friends.length === 0
                  ? 'No friends available to invite'
                  : 'No matching friends found'}
              </p>
              <p className="text-xs text-gray-500 dark:text-slate-400 mt-1 max-w-xs mx-auto">
                {friends.length === 0
                  ? 'Either all your friends are already in this room, or you have not added friends yet.'
                  : 'Try a different username search.'}
              </p>
            </div>
          ) : (
            visibleFriends.map((friend) => {
              const isBusy = invitingId === friend._id;
              return (
                <div
                  key={friend._id}
                  onContextMenu={(e) => e.preventDefault()}
                  style={{ WebkitUserSelect: 'none', WebkitTouchCallout: 'none' }}
                  className="flex items-center justify-between gap-3 p-2.5 rounded-xl border border-gray-200 dark:border-slate-800 bg-gray-50/70 dark:bg-slate-800/50 select-none"
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <div className="relative flex-shrink-0">
                      <UserAvatar
                        src={friend.profilePicture}
                        alt={friend.username}
                        imgClassName="w-9 h-9 rounded-full object-cover border border-gray-200 dark:border-slate-700"
                        fallbackClassName="w-9 h-9 border border-gray-200 dark:border-slate-700"
                      />
                      <span
                        className={`absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border-2 border-white dark:border-slate-900 ${
                          friend.isOnline ? 'bg-green-500' : 'bg-gray-400 dark:bg-slate-600'
                        }`}
                      />
                    </div>
                    <div className="min-w-0">
                      <p className="font-semibold text-sm text-gray-800 dark:text-slate-100 truncate">
                        @{friend.username}
                      </p>
                      <p className="text-[11px] text-gray-500 dark:text-slate-400">
                        {friend.isOnline ? '● Online' : '⚫ Offline'}
                      </p>
                    </div>
                  </div>

                  {friend.alreadyInvited ? (
                    <span className="px-2.5 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-xs font-semibold flex-shrink-0">
                      ✓ Sent in DM
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleInviteFriend(friend)}
                      className="px-3 py-1.5 rounded-lg bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-600 hover:to-blue-700 text-white text-xs font-semibold shadow-sm transition flex-shrink-0 disabled:opacity-50"
                    >
                      {isBusy ? 'Sending...' : '📩 Invite'}
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};

export default InviteFriendsModal;
