import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import useSocket from '../hooks/useSocket';
import axios from 'axios';
import { getCustomBranding } from '../utils/customBranding';
import { getCustomAvatarUrl } from '../utils/avatar';
import { bulkSyncDmPrefsFromThreads, subscribeDmPrefsChanged } from '../utils/dmNotificationPrefs';
import { UserAvatar } from '../components/Common/DemoPersonAvatar';
import RoomPasswordModal from '../components/Common/RoomPasswordModal';
import ThemeToggleButton from '../components/Common/ThemeToggleButton';
import ChatterAiBrand from '../components/Common/ChatterAiBrand';
import FriendsDmPanel from '../components/Home/FriendsDmPanel';
import {
  getCachedHomeRooms,
  setCachedHomeRooms,
  getCachedFriendsOverview,
  setCachedFriendsOverview,
  fetchFriendsOverviewDeduplicated,
  prefetchFriendsOverview,
  prefetchRoomBootstrap
} from '../utils/roomCache';

const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:5000/api').replace('localhost', window.location.hostname !== 'localhost' ? window.location.hostname : 'localhost');
const API_WAKE_TIMEOUT_MS = 35000;
const WAKE_BANNER_DELAY_MS = 2500;
const WAKE_RETRY_DELAYS_MS = [4000, 8000];

const isTransientWakeError = (err) => {
  if (!err || err.code === 'ERR_CANCELED' || axios.isCancel?.(err)) return false;
  if (!err.response) return true;
  if (err.code === 'ECONNABORTED') return true;
  return Number(err.response.status || 0) >= 502;
};

const RoomActionIcon = ({ locked, passwordProtected }) => {
  if (locked || passwordProtected) {
    return (
      <svg className="w-6 h-6 md:w-5 md:h-5" fill="none" stroke="currentColor" strokeWidth="2.1" viewBox="0 0 24 24" aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" d="M8 11V7a4 4 0 018 0v4" />
        <rect x="5" y="11" width="14" height="10" rx="2" />
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 15v2" />
      </svg>
    );
  }
  return (
    <svg className="w-6 h-6 md:w-5 md:h-5" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M14 4h4a2 2 0 012 2v12a2 2 0 01-2 2h-4" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 12h12m0 0l-4-4m4 4l-4 4" />
    </svg>
  );
};

const Home = () => {
  const { user, logout, token, loading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const {
    onFriendshipUpdated,
    onDmActivityUpdated,
    onDmNotificationPrefsUpdated,
    onRoomInviteReceived,
    onRoomMemberCountUpdated,
    onUserPresenceChanged,
    onRoomKicked,
    onRoomKickLifted
  } = useSocket();
  const [serverWaking, setServerWaking] = useState(false);
  const isMountedRef = useRef(true);
  const wakeDelayTimerRef = useRef(null);
  const activeWakeRequestsRef = useRef(0);
  const retryTimersRef = useRef({});
  const wakeCtrlRef = useRef({});

  const clearWakeTimers = useCallback(() => {
    if (wakeDelayTimerRef.current) {
      clearTimeout(wakeDelayTimerRef.current);
      wakeDelayTimerRef.current = null;
    }
    const timers = retryTimersRef.current;
    Object.values(timers).forEach((timerId) => clearTimeout(timerId));
    Object.keys(timers).forEach((k) => delete timers[k]);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      clearWakeTimers();
    };
  }, [clearWakeTimers]);

  wakeCtrlRef.current = {
    beginWakeRequest: (key) => {
      const existing = retryTimersRef.current[key];
      if (existing) {
        clearTimeout(existing);
        delete retryTimersRef.current[key];
      }
      activeWakeRequestsRef.current += 1;
      if (!wakeDelayTimerRef.current) {
        wakeDelayTimerRef.current = setTimeout(() => {
          wakeDelayTimerRef.current = null;
          if (isMountedRef.current && activeWakeRequestsRef.current > 0) {
            setServerWaking(true);
          }
        }, WAKE_BANNER_DELAY_MS);
      }
    },
    scheduleWakeRetry: (key, attempt, retryFn) => {
      if (!isMountedRef.current || attempt >= WAKE_RETRY_DELAYS_MS.length) {
        return false;
      }
      if (retryTimersRef.current[key]) {
        clearTimeout(retryTimersRef.current[key]);
      }
      setServerWaking(true);
      const timerId = setTimeout(() => {
        delete retryTimersRef.current[key];
        if (isMountedRef.current) {
          retryFn();
        }
      }, WAKE_RETRY_DELAYS_MS[attempt]);
      retryTimersRef.current[key] = timerId;
      return true;
    },
    finishWakeRequest: ({ willRetry = false, succeeded = false } = {}) => {
      activeWakeRequestsRef.current = Math.max(0, activeWakeRequestsRef.current - 1);
      const hasPendingRetries = Object.keys(retryTimersRef.current).length > 0;
      if (willRetry) {
        if (isMountedRef.current) setServerWaking(true);
        return;
      }
      if (!hasPendingRetries && (succeeded || activeWakeRequestsRef.current === 0)) {
        if (wakeDelayTimerRef.current) {
          clearTimeout(wakeDelayTimerRef.current);
          wakeDelayTimerRef.current = null;
        }
        if (isMountedRef.current) setServerWaking(false);
      }
    }
  };

  const [activeHomeTab, setActiveHomeTab] = useState(() =>
    location.search.includes('tab=friends') || location.state?.openTab === 'friends' ? 'friends' : 'rooms'
  );
  const [initialCachedRooms] = useState(() => getCachedHomeRooms(user?._id, 1));
  const [initialCachedFriends] = useState(() => getCachedFriendsOverview(user?._id));
  const [rooms, setRooms] = useState(() =>
    Array.isArray(initialCachedRooms?.rooms) ? initialCachedRooms.rooms : []
  );
  const [roomName, setRoomName] = useState('');
  const [roomDescription, setRoomDescription] = useState('');
  const [isPrivate, setIsPrivate] = useState(false);
  const [isPersonal, setIsPersonal] = useState(false);
  const [roomPassword, setRoomPassword] = useState('');
  const [showCreatePassword, setShowCreatePassword] = useState(false);
  const [passwordModal, setPasswordModal] = useState(null);
  const [friendsData, setFriendsData] = useState(() =>
    initialCachedFriends
      ? {
          friends: initialCachedFriends.friends || [],
          incomingRequests: initialCachedFriends.incomingRequests || [],
          outgoingRequests: initialCachedFriends.outgoingRequests || [],
          dmThreads: initialCachedFriends.dmThreads || []
        }
      : {
          friends: [],
          incomingRequests: [],
          outgoingRequests: [],
          dmThreads: []
        }
  );
  const [loadingFriends, setLoadingFriends] = useState(() => !initialCachedFriends);
  const [busyFriendActionId, setBusyFriendActionId] = useState('');
  const [unreadDmCounts, setUnreadDmCounts] = useState(() => {
    const counts = {};
    (initialCachedFriends?.dmThreads || []).forEach((t) => {
      if (t?.roomId && typeof t.unreadCount === 'number' && t.unreadCount > 0) {
        counts[String(t.roomId)] = t.unreadCount;
      }
    });
    return counts;
  });
  const [friendBannerError, setFriendBannerError] = useState('');
  const [preferredFriendsSubView, setPreferredFriendsSubView] = useState(null);
  const [roomInviteNotice, setRoomInviteNotice] = useState(null);
  const branding = getCustomBranding(user?.email);

  useEffect(() => {
    document.title = branding.isCustom
      ? branding.appTitle
      : 'ChatterAI - Real-Time Chat with AI Bot';
  }, [branding.appTitle, branding.isCustom]);
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState('');
  const [currentPage, setCurrentPage] = useState(() => initialCachedRooms?.pagination?.page || 1);
  const [totalPages, setTotalPages] = useState(() => initialCachedRooms?.pagination?.pages || 1);
  const [totalRooms, setTotalRooms] = useState(
    () => initialCachedRooms?.pagination?.total || initialCachedRooms?.rooms?.length || 0
  );
  const [isLoadingRooms, setIsLoadingRooms] = useState(
    () => !(Array.isArray(initialCachedRooms?.rooms) && initialCachedRooms.rooms.length > 0)
  );
  const dmWarmTimerRef = useRef(null);
  const roomWarmTimerRef = useRef(null);

  const warmDmThread = useCallback(
    (dmRoomId) => {
      if (!dmRoomId || !token) return;
      prefetchRoomBootstrap({
        roomId: dmRoomId,
        token,
        userId: user?._id,
        apiUrl: API_URL,
        prefetch: true
      });
    },
    [token, user?._id]
  );

  const applyFriendsOverviewData = useCallback(
    (overview, { warmTopThreads = false } = {}) => {
      if (!overview) return;
      const dmThreads = overview.dmThreads || [];
      const friendsList = overview.friends || [];
      setFriendsData({
        friends: friendsList,
        incomingRequests: overview.incomingRequests || [],
        outgoingRequests: overview.outgoingRequests || [],
        dmThreads
      });
      if (user?._id) {
        bulkSyncDmPrefsFromThreads(user._id, dmThreads);
      }
      const nextUnreadCounts = {};
      dmThreads.forEach((t) => {
        if (t?.roomId && typeof t.unreadCount === 'number' && t.unreadCount > 0) {
          nextUnreadCounts[String(t.roomId)] = t.unreadCount;
        }
      });
      setUnreadDmCounts(nextUnreadCounts);
      if (warmTopThreads) {
        if (dmWarmTimerRef.current) clearTimeout(dmWarmTimerRef.current);
        dmWarmTimerRef.current = setTimeout(() => {
          const roomIdsToWarm = [];
          dmThreads.slice(0, 2).forEach((t) => {
            if (t?.roomId && !roomIdsToWarm.includes(String(t.roomId))) {
              roomIdsToWarm.push(String(t.roomId));
            }
          });
          friendsList.forEach((f) => {
            if (roomIdsToWarm.length < 3 && f?.dmRoomId && !roomIdsToWarm.includes(String(f.dmRoomId))) {
              roomIdsToWarm.push(String(f.dmRoomId));
            }
          });
          roomIdsToWarm.forEach((rid) => warmDmThread(rid));
        }, 160);
      }
    },
    [warmDmThread, user?._id]
  );

  const fetchFriendsOverview = useCallback(
    async ({ silent = false, attempt = 0 } = {}) => {
      if (!token) return;
      if (!silent) {
        setLoadingFriends(true);
      }
      let willRetry = false;
      let succeeded = false;
      wakeCtrlRef.current.beginWakeRequest('friends');
      try {
        const payload = await fetchFriendsOverviewDeduplicated({
          token,
          userId: user?._id,
          apiUrl: API_URL
        });
        applyFriendsOverviewData(payload, { warmTopThreads: true });
        setFriendBannerError('');
        succeeded = true;
      } catch (err) {
        console.error('Failed to fetch friends overview:', err);
        if (
          isTransientWakeError(err) &&
          wakeCtrlRef.current.scheduleWakeRetry('friends', attempt, () =>
            wakeCtrlRef.current.retryFriends?.(silent, attempt + 1)
          )
        ) {
          willRetry = true;
        } else if (!silent) {
          setFriendBannerError(err.response?.data?.error || 'Failed to load friends and DMs');
        }
      } finally {
        wakeCtrlRef.current.finishWakeRequest({ willRetry, succeeded });
        if (!willRetry) {
          setLoadingFriends(false);
        }
      }
    },
    [token, user?._id, applyFriendsOverviewData]
  );

  wakeCtrlRef.current.retryFriends = (silentFlag, nextAttempt) =>
    fetchFriendsOverview({ silent: silentFlag, attempt: nextAttempt });

  useEffect(() => {
    return () => {
      if (dmWarmTimerRef.current) clearTimeout(dmWarmTimerRef.current);
      if (roomWarmTimerRef.current) clearTimeout(roomWarmTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!loading && !token) {
      navigate('/login');
    }
  }, [token, loading, navigate]);

  useEffect(() => {
    if (location.search.includes('tab=friends') || location.state?.openTab === 'friends') {
      setActiveHomeTab('friends');
    }
  }, [location.search, location.state]);

  useEffect(() => {
    const handleNativeBack = (e) => {
      if (passwordModal) {
        e.preventDefault();
        setPasswordModal(null);
        return;
      }
      if (activeHomeTab !== 'rooms') {
        e.preventDefault();
        setActiveHomeTab('rooms');
        if (location.search.includes('tab=friends') || location.state?.openTab === 'friends') {
          navigate('/', { replace: true });
        }
      }
    };
    window.addEventListener('chatterai:back', handleNativeBack);
    return () => window.removeEventListener('chatterai:back', handleNativeBack);
  }, [passwordModal, activeHomeTab, location.search, location.state, navigate]);

  useEffect(() => {
    if (token) {
      const cachedOverview = getCachedFriendsOverview(user?._id);
      if (cachedOverview) {
        applyFriendsOverviewData(cachedOverview, { warmTopThreads: false });
        setLoadingFriends(false);
        fetchFriendsOverview({ silent: true });
      } else {
        fetchFriendsOverview();
      }
    }
  }, [token, user?._id, applyFriendsOverviewData, fetchFriendsOverview]);

  useEffect(() => {
    if (!token) return undefined;
    const offFriend = onFriendshipUpdated(() => {
      fetchFriendsOverview({ silent: true });
    });
    const offDm = onDmActivityUpdated((payload) => {
      if (payload?.roomId && payload?.senderId && String(payload.senderId) !== String(user?._id)) {
        const rid = String(payload.roomId);
        setUnreadDmCounts((prev) => ({
          ...prev,
          [rid]: (Number(prev[rid]) || 0) + 1
        }));
      }
      fetchFriendsOverview({ silent: true });
    });
    const offInvite = onRoomInviteReceived((payload) => {
      if (payload?.roomId && payload?.dmRoomId) {
        setRoomInviteNotice(payload);
        const rid = String(payload.dmRoomId);
        setUnreadDmCounts((prev) => ({
          ...prev,
          [rid]: (Number(prev[rid]) || 0) + 1
        }));
        fetchFriendsOverview({ silent: true });
      }
    });
    const offMemberCount = onRoomMemberCountUpdated((payload) => {
      const targetId = payload?.roomId ? String(payload.roomId) : '';
      const nextCount = typeof payload?.memberCount === 'number' ? payload.memberCount : null;
      if (!targetId || nextCount === null) return;
      setRooms((prev) => {
        let changed = false;
        const next = prev.map((r) => {
          if (String(r._id) !== targetId || r.memberCount === nextCount) return r;
          changed = true;
          return { ...r, memberCount: nextCount };
        });
        return changed ? next : prev;
      });
    });
    const offPresence = onUserPresenceChanged((payload) => {
      const targetUid = payload?.userId ? String(payload.userId) : '';
      if (!targetUid) return;
      const nextOnline = Boolean(payload.isOnline);
      setFriendsData((prev) => {
        const hasFriend = prev.friends.some((f) => String(f._id) === targetUid);
        const hasDmPeer = prev.dmThreads.some((t) => String(t.peerUser?._id) === targetUid);
        if (!hasFriend && !hasDmPeer) return prev;
        return {
          ...prev,
          friends: prev.friends.map((f) =>
            String(f._id) === targetUid
              ? { ...f, isOnline: nextOnline, ...(payload.lastSeen ? { lastSeen: payload.lastSeen } : {}) }
              : f
          ),
          dmThreads: prev.dmThreads.map((t) =>
            String(t.peerUser?._id) === targetUid
              ? {
                  ...t,
                  peerUser: {
                    ...t.peerUser,
                    isOnline: nextOnline,
                    ...(payload.lastSeen ? { lastSeen: payload.lastSeen } : {})
                  }
                }
              : t
          )
        };
      });
    });
    const offKick = onRoomKicked((payload) => {
      const targetId = payload?.roomId ? String(payload.roomId) : '';
      if (!targetId || user?.isAdmin) return;
      setRooms((prev) =>
        prev.map((r) =>
          String(r._id) === targetId
            ? { ...r, isMember: false, isKicked: true, kickedUntil: payload.kickedUntil || null }
            : r
        )
      );
    });
    const offKickLifted = onRoomKickLifted((payload) => {
      const targetId = payload?.roomId ? String(payload.roomId) : '';
      if (!targetId) return;
      setRooms((prev) =>
        prev.map((r) =>
          String(r._id) === targetId
            ? { ...r, isKicked: false, kickedUntil: null }
            : r
        )
      );
    });
    const offDmPrefs = onDmNotificationPrefsUpdated((payload) => {
      if (!payload?.roomId) return;
      const rid = String(payload.roomId);
      setFriendsData((prev) => ({
        ...prev,
        dmThreads: prev.dmThreads.map((t) =>
          String(t.roomId) === rid
            ? {
                ...t,
                notificationPrefs: {
                  messageNotifications: Boolean(payload.messageNotifications),
                  mutedNotifications: Boolean(payload.mutedNotifications),
                  callRinging: Boolean(payload.callRinging)
                }
              }
            : t
        )
      }));
    });
    const offLocalPrefs = subscribeDmPrefsChanged((detail) => {
      if (!detail?.roomId || !detail?.prefs) return;
      const rid = String(detail.roomId);
      setFriendsData((prev) => ({
        ...prev,
        dmThreads: prev.dmThreads.map((t) =>
          String(t.roomId) === rid ? { ...t, notificationPrefs: detail.prefs } : t
        )
      }));
    });
    return () => {
      offFriend?.();
      offDm?.();
      offInvite?.();
      offMemberCount?.();
      offPresence?.();
      offKick?.();
      offKickLifted?.();
      offDmPrefs?.();
      offLocalPrefs?.();
    };
  }, [
    token,
    user?._id,
    user?.isAdmin,
    onFriendshipUpdated,
    onDmActivityUpdated,
    onDmNotificationPrefsUpdated,
    onRoomInviteReceived,
    onRoomMemberCountUpdated,
    onUserPresenceChanged,
    onRoomKicked,
    onRoomKickLifted,
    fetchFriendsOverview
  ]);

  const handleAcceptFriendRequest = async (requestId) => {
    if (!requestId) return null;
    setBusyFriendActionId(requestId);
    setFriendBannerError('');
    try {
      const res = await axios.post(
        `${API_URL}/friends/requests/${requestId}/accept`,
        {},
        { headers: { Authorization: `Bearer ${token}` } }
      );
      await fetchFriendsOverview({ silent: true });
      return res.data;
    } catch (err) {
      setFriendBannerError(err.response?.data?.error || 'Failed to accept friend request');
      throw err;
    } finally {
      setBusyFriendActionId('');
    }
  };

  const handleDeclineFriendRequest = async (requestId) => {
    if (!requestId) return null;
    setBusyFriendActionId(requestId);
    setFriendBannerError('');
    try {
      const res = await axios.post(
        `${API_URL}/friends/requests/${requestId}/decline`,
        {},
        { headers: { Authorization: `Bearer ${token}` } }
      );
      await fetchFriendsOverview({ silent: true });
      return res.data;
    } catch (err) {
      setFriendBannerError(err.response?.data?.error || 'Failed to update friend request');
      throw err;
    } finally {
      setBusyFriendActionId('');
    }
  };

  const handleSearchUserByUniqueId = useCallback(
    async (uniqueIdQuery) => {
      if (!token) throw new Error('Not authenticated');
      const res = await axios.get(`${API_URL}/friends/search`, {
        params: { uniqueId: uniqueIdQuery },
        headers: { Authorization: `Bearer ${token}` }
      });
      return res.data;
    },
    [token]
  );

  const handleSendFriendRequestByUniqueId = useCallback(
    async (uniqueIdValue) => {
      if (!token) throw new Error('Not authenticated');
      const res = await axios.post(
        `${API_URL}/friends/request`,
        { uniqueId: uniqueIdValue },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      await fetchFriendsOverview({ silent: true });
      return res.data;
    },
    [token, fetchFriendsOverview]
  );

  const handleOpenDmRoom = useCallback(
    (roomId, threadOrPeer = null) => {
      if (!roomId) return;
      const rid = String(roomId);
      setUnreadDmCounts((prev) => {
        if (!(rid in prev)) return prev;
        const next = { ...prev };
        delete next[rid];
        return next;
      });
      setFriendsData((prev) => {
        const updatedThreads = prev.dmThreads.map((t) =>
          String(t.roomId) === rid ? { ...t, unreadCount: 0 } : t
        );
        const nextState = { ...prev, dmThreads: updatedThreads };
        if (user?._id) setCachedFriendsOverview(user._id, nextState);
        return nextState;
      });
      const matchedThread =
        (threadOrPeer && threadOrPeer.peerUser ? threadOrPeer : null) ||
        friendsData.dmThreads.find((t) => String(t.roomId) === rid);
      const peerFallback = matchedThread?.peerUser || (threadOrPeer?._id ? threadOrPeer : null);
      const preloadedDmRoom = peerFallback
        ? {
            _id: rid,
            name: 'Direct Message',
            isDM: true,
            isPrivate: true,
            isPersonal: false,
            users: [],
            dmMeta: {
              isDM: true,
              areFriends: matchedThread ? Boolean(matchedThread.areFriends) : true,
              canSend: matchedThread ? Boolean(matchedThread.areFriends) : true,
              isReadOnly: matchedThread ? Boolean(matchedThread.isReadOnly) : false,
              isModeratorView: false,
              peerUser: peerFallback
            }
          }
        : null;
      navigate(`/chat/${roomId}`, preloadedDmRoom ? { state: { preloadedRoom: preloadedDmRoom } } : undefined);
    },
    [navigate, friendsData.dmThreads, user?._id]
  );

  const totalUnreadDmMessages = Object.values(unreadDmCounts).reduce(
    (sum, n) => sum + (Number(n) > 0 ? Number(n) : 0),
    0
  );

  const handleOpenDmWithFriend = async (friendUserId, knownDmRoomId = null, friendObj = null) => {
    const peerHint =
      friendObj || friendsData.friends.find((f) => String(f._id) === String(friendUserId)) || null;
    if (knownDmRoomId) {
      handleOpenDmRoom(knownDmRoomId, peerHint);
      return;
    }
    setBusyFriendActionId(friendUserId);
    setFriendBannerError('');
    try {
      const res = await axios.post(
        `${API_URL}/friends/dm/${friendUserId}`,
        {},
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (res.data?.roomId) {
        const openedRoomId = String(res.data.roomId);
        setFriendsData((prev) => {
          const updatedFriends = prev.friends.map((f) =>
            String(f._id) === String(friendUserId) ? { ...f, dmRoomId: openedRoomId } : f
          );
          const nextState = { ...prev, friends: updatedFriends };
          if (user?._id) setCachedFriendsOverview(user._id, nextState);
          return nextState;
        });
        handleOpenDmRoom(openedRoomId, res.data?.dmMeta?.peerUser || peerHint);
      }
    } catch (err) {
      setFriendBannerError(err.response?.data?.error || 'Only friends can open 1v1 DMs');
    } finally {
      setBusyFriendActionId('');
    }
  };

  const handleUnfriend = async (friendUserId) => {
    setBusyFriendActionId(friendUserId);
    setFriendBannerError('');
    try {
      await axios.delete(`${API_URL}/friends/${friendUserId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      await fetchFriendsOverview({ silent: true });
    } catch (err) {
      setFriendBannerError(err.response?.data?.error || 'Failed to unfriend user');
    } finally {
      setBusyFriendActionId('');
    }
  };

  useEffect(() => {
    if (token) {
      const cached = getCachedHomeRooms(user?._id, 1);
      if (cached && Array.isArray(cached.rooms) && cached.rooms.length > 0) {
        setRooms(cached.rooms);
        if (cached.pagination) {
          setCurrentPage(cached.pagination.page || 1);
          setTotalPages(cached.pagination.pages || 1);
          setTotalRooms(cached.pagination.total || cached.rooms.length);
        }
        setIsLoadingRooms(false);
        fetchRooms(1, { background: true });
      } else {
        fetchRooms(1);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, user?._id]);

  useEffect(() => {
    if (!token) return;
    if (!isLoadingRooms && !loadingFriends) {
      if (typeof window !== 'undefined') {
        window.__chatteraiHomeBootReady = true;
        window.dispatchEvent(new CustomEvent('chatterai:home-ready'));
      }
    }
  }, [token, isLoadingRooms, loadingFriends]);

  const fetchRooms = async (page = 1, { background = false, attempt = 0 } = {}) => {
    if (!background) {
      setIsLoadingRooms(true);
    }
    let willRetry = false;
    let succeeded = false;
    wakeCtrlRef.current.beginWakeRequest('rooms');
    try {
      const response = await axios.get(`${API_URL}/rooms?page=${page}&limit=15`, {
        headers: { Authorization: `Bearer ${token}` },
        timeout: API_WAKE_TIMEOUT_MS
      });
      const { rooms: roomsData, pagination } = response.data;
      setRooms(roomsData);
      setCurrentPage(pagination.page);
      setTotalPages(pagination.pages);
      setTotalRooms(pagination.total);
      setCachedHomeRooms(user?._id, pagination.page, { rooms: roomsData, pagination });
      succeeded = true;

      // Silently warm top accessible room after initial render/overview settle
      const firstAccessible = roomsData.find((r) => !r.isPrivate || canEnterRoomDirectly(r));
      if (firstAccessible?._id && pagination.page === 1) {
        if (roomWarmTimerRef.current) clearTimeout(roomWarmTimerRef.current);
        roomWarmTimerRef.current = setTimeout(() => {
          warmRoom(firstAccessible);
        }, 200);
      }
    } catch (err) {
      console.error('Failed to fetch rooms', err);
      if (
        isTransientWakeError(err) &&
        wakeCtrlRef.current.scheduleWakeRetry('rooms', attempt, () =>
          fetchRooms(page, { background, attempt: attempt + 1 })
        )
      ) {
        willRetry = true;
      } else if (!background) {
        setError('Failed to load rooms');
      }
    } finally {
      wakeCtrlRef.current.finishWakeRequest({ willRetry, succeeded });
      if (!willRetry) {
        setIsLoadingRooms(false);
      }
    }
  };

  const submitCreateRoom = async (forcePersonal = null) => {
    setError('');
    const personalMode = branding.canCreatePersonalRoom && (forcePersonal !== null ? forcePersonal : isPersonal);
    const privateMode = personalMode ? true : isPrivate;
    const trimmedPassword = roomPassword.trim();

    if (!personalMode && privateMode && !trimmedPassword) {
      setError('Private rooms require a password. Please enter a password or PIN.');
      return;
    }

    setIsCreating(true);

    try {
      console.log('✨ Creating room with:', { roomName, roomDescription, isPrivate: privateMode, isPersonal: personalMode, hasPassword: Boolean(trimmedPassword) });
      await axios.post(
        `${API_URL}/rooms`,
        {
          name: roomName,
          description: roomDescription,
          isPrivate: privateMode,
          isPersonal: personalMode,
          password: !personalMode && privateMode ? trimmedPassword : undefined
        },
        {
          headers: { Authorization: `Bearer ${token}` }
        }
      );

      console.log('✅ Room created');
      setRoomName('');
      setRoomDescription('');
      setIsPrivate(false);
      setIsPersonal(false);
      setRoomPassword('');
      // Reload first page to show new room
      setCurrentPage(1);
      await fetchRooms(1);
    } catch (err) {
      const errorMsg = err.response?.data?.error || err.message || 'Failed to create room';
      console.error('❌ Create room error:', errorMsg, err);
      setError(errorMsg);
    } finally {
      setIsCreating(false);
    }
  };

  const handleCreateRoom = async (e) => {
    e.preventDefault();
    await submitCreateRoom();
  };

  const canEnterRoomDirectly = (room) => {
    if (!room) return false;
    const isOwner = room.owner?._id === user?._id || room.owner?.toString?.() === user?._id;
    const isMember = typeof room.isMember === 'boolean'
      ? room.isMember
      : Array.isArray(room.users) && room.users.some((u) => (u._id || u) === user?._id);
    return isOwner || isMember || user?.isAdmin;
  };

  const warmRoom = (room) => {
    if (!room?._id) return;
    if (canEnterRoomDirectly(room) || (!room.isPrivate && !room.isPersonal)) {
      prefetchRoomBootstrap({
        roomId: room._id,
        token,
        userId: user?._id,
        apiUrl: API_URL
      });
    }
  };

  const submitJoinRoom = async (roomId, password = '') => {
    const response = await axios.post(
      `${API_URL}/rooms/${roomId}/join`,
      { password },
      {
        headers: { Authorization: `Bearer ${token}` }
      }
    );
    navigate(`/chat/${roomId}`, { state: { preloadedRoom: response.data } });
  };

  const handleJoinRoom = async (room) => {
    if (!room?._id) return;
    try {
      setError('');

      // If room is password protected, open the in-page password prompt unless admin
      if (room.passwordProtected && !user?.isAdmin) {
        setPasswordModal({
          roomId: room._id,
          roomName: room.name || '',
          error: '',
          submitting: false
        });
        return;
      }

      // Public rooms enter ChatRoom immediately; Socket.IO joinRoom handles membership cleanly
      if (!room.isPrivate && !room.isPersonal) {
        navigate(`/chat/${room._id}`, { state: { preloadedRoom: room } });
        return;
      }

      await submitJoinRoom(room._id, '');
    } catch (err) {
      const errorMsg = err.response?.data?.error || 'Failed to join room';

      if (err.response?.status === 404) {
        await fetchRooms();
      }

      setError(errorMsg);
      console.error('Failed to join room', errorMsg, err);
    }
  };

  const handlePasswordModalSubmit = async (enteredPassword) => {
    if (!passwordModal) return;
    setPasswordModal((prev) => (prev ? { ...prev, error: '', submitting: true } : prev));

    try {
      await submitJoinRoom(passwordModal.roomId, enteredPassword);
      setPasswordModal(null);
    } catch (err) {
      const errorMsg = err.response?.data?.error || 'Incorrect password. Access denied.';
      if (err.response?.status === 404) {
        await fetchRooms();
        setPasswordModal(null);
        setError(errorMsg);
        return;
      }
      setPasswordModal((prev) => (prev ? { ...prev, error: errorMsg, submitting: false } : prev));
    }
  };

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-dvh-screen bg-gradient-to-br from-blue-50 to-purple-50 dark:from-slate-950 dark:to-slate-900">
        <div className="text-center">
          <div className="mb-4 inline-block">
            <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-500"></div>
          </div>
          <p className="text-gray-600 dark:text-slate-300 font-medium">Loading...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh-screen bg-gradient-to-br from-blue-50 via-white to-purple-50 dark:from-slate-950 dark:via-slate-950 dark:to-slate-900">
      {/* Header */}
      <header className="bg-white dark:bg-slate-900 shadow-lg border-b border-gray-200 dark:border-slate-800 sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-3 md:px-6 py-2.5 md:py-3">
          <div className="flex justify-between items-center gap-2 md:gap-4">
            <div className="flex items-center min-w-0">
              <ChatterAiBrand size="md" subtitle={branding.subtitle} />
            </div>

            <div className="flex items-center gap-2 md:gap-3 flex-shrink-0">
              <div className="flex items-center gap-2 md:gap-2.5">
                <UserAvatar
                  src={user?.profilePicture}
                  alt={user?.username}
                  imgClassName="w-10 h-10 rounded-full object-cover border-2 border-blue-200 dark:border-slate-700 shadow-sm cursor-pointer hover:scale-105 transition"
                  fallbackClassName="w-10 h-10 shadow-sm cursor-pointer hover:scale-105 transition border-2 border-blue-100 dark:border-slate-700"
                  buttonClassName="rounded-full focus:outline-none focus:ring-2 focus:ring-blue-400 flex-shrink-0"
                  onClick={() => navigate('/profile')}
                  title={getCustomAvatarUrl(user) ? 'Your profile' : 'Add your profile picture'}
                  ariaLabel="Your profile"
                />
                <button
                  type="button"
                  onClick={() => navigate('/profile')}
                  className="text-right hidden sm:block hover:opacity-80 transition cursor-pointer leading-tight"
                  title="Open profile"
                >
                  <p className="text-xs text-gray-600 dark:text-slate-400">Welcome back</p>
                  <p className="text-sm md:text-base font-bold text-gray-800 dark:text-slate-100 truncate">{user?.username}</p>
                </button>
              </div>

              <ThemeToggleButton
                className="h-10 min-w-[40px] px-2.5 md:h-9 md:min-w-0 md:px-3 md:py-1.5"
                iconClassName="text-xl md:text-base leading-none"
                showLabelOnDesktop
              />

              {user?.isAdmin && (
                <button
                  onClick={() => navigate('/admin')}
                  className="bg-purple-500 hover:bg-purple-600 text-white h-10 min-w-[40px] md:h-9 md:min-w-0 px-3 md:px-4 py-2 md:py-1.5 rounded-lg transition font-medium shadow-md hover:shadow-lg text-sm inline-flex items-center justify-center flex-shrink-0"
                  title="Admin Panel"
                >
                  <span className="inline md:hidden text-xl leading-none">⚙️</span>
                  <span className="hidden md:inline">⚙️ Admin</span>
                </button>
              )}

              <button
                onClick={handleLogout}
                className="bg-red-500 hover:bg-red-600 text-white h-10 min-w-[40px] md:h-9 md:min-w-0 px-3 md:px-4 py-2 md:py-1.5 rounded-lg transition font-medium shadow-md hover:shadow-lg text-sm inline-flex items-center justify-center flex-shrink-0"
                title="Logout"
              >
                <span className="inline md:hidden text-xl leading-none">🚪</span>
                <span className="hidden md:inline">🚪 Logout</span>
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 md:px-6 py-4 md:py-6">
        {roomInviteNotice && (
          <div className="mb-6 bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200 rounded-2xl px-4 py-3 shadow-sm flex items-center justify-between gap-3 flex-wrap">
            <p className="text-xs md:text-sm font-medium">
              📩 <span className="font-bold">@{roomInviteNotice.senderUsername || 'Friend'}</span> invited you to{' '}
              <span className="font-bold">#{roomInviteNotice.roomName}</span> — open your 1v1 DM to accept or reject.
            </p>
            <div className="flex items-center gap-2 flex-shrink-0">
              <button
                type="button"
                onClick={() => {
                  const dmId = roomInviteNotice.dmRoomId;
                  setRoomInviteNotice(null);
                  if (dmId) handleOpenDmRoom(dmId);
                }}
                className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition shadow-sm"
              >
                Open DM
              </button>
              <button
                type="button"
                onClick={() => setRoomInviteNotice(null)}
                className="text-emerald-600 dark:text-emerald-300 hover:text-emerald-900 font-bold px-1.5"
                aria-label="Dismiss invite alert"
              >
                ✕
              </button>
            </div>
          </div>
        )}
        {branding.isCustom && (
          <div className="mb-6 bg-gradient-to-r from-indigo-600 via-purple-600 to-pink-500 text-white rounded-2xl px-6 py-4 shadow-md flex items-center justify-between gap-4 flex-wrap">
            <div>
              <h2 className="text-lg md:text-xl font-bold">{branding.welcomeHeading}</h2>
              <p className="text-xs md:text-sm text-white/90">
                Create a Personal Room below to keep your chats completely hidden from other users.
              </p>
            </div>
            <span className="px-3 py-1 rounded-full bg-white/20 text-xs font-semibold backdrop-blur-sm">
              ✨ Custom Room Space
            </span>
          </div>
        )}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 md:gap-6">
          {/* Create Room Section */}
          <div className="lg:col-span-1">
            <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-lg p-5 md:p-6 lg:sticky lg:top-20 border border-gray-200 dark:border-slate-800">
              <div className="flex items-center gap-2 mb-4">
                <div className="text-xl md:text-2xl">✨</div>
                <h2 className="text-xl md:text-2xl font-bold text-gray-800 dark:text-slate-100">Create Room</h2>
              </div>

              {error && (
                <div className="bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 px-4 py-3 rounded-lg mb-4 text-xs md:text-sm">
                  {error}
                </div>
              )}

              <form onSubmit={handleCreateRoom} className="space-y-4 md:space-y-5">
                {branding.canCreatePersonalRoom && (
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={() => {
                        const next = !isPersonal;
                        setIsPersonal(next);
                        if (next) {
                          setIsPrivate(true);
                          setRoomPassword('');
                        }
                      }}
                      className={`w-full flex items-center justify-between gap-2 p-3 md:p-3.5 rounded-lg border-2 transition text-left ${
                        isPersonal
                          ? 'bg-gradient-to-r from-indigo-600 to-purple-600 text-white border-indigo-600 shadow-md'
                          : 'bg-gradient-to-r from-indigo-50 to-purple-50 dark:from-indigo-950/50 dark:to-purple-950/50 text-gray-700 dark:text-slate-200 border-indigo-200 dark:border-indigo-800 hover:border-indigo-400'
                      }`}
                    >
                      <span className="flex items-center gap-2 text-xs md:text-sm font-semibold">
                        <span>🛡️</span>
                        <span>Personal Room (Only Me)</span>
                      </span>
                      <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${isPersonal ? 'bg-white text-indigo-700' : 'bg-indigo-100 dark:bg-indigo-900 text-indigo-700 dark:text-indigo-200'}`}>
                        {isPersonal ? 'ON' : 'OFF'}
                      </span>
                    </button>
                    {isPersonal && (
                      <p className="text-xs text-indigo-700 dark:text-indigo-300 font-medium px-1">
                        🔐 Hidden from everyone else — no other user can see or enter this room.
                      </p>
                    )}
                  </div>
                )}

                <div>
                  <label className="block text-sm md:text-base font-semibold text-gray-700 dark:text-slate-200 mb-2">
                    Room Name
                  </label>
                  <input
                    type="text"
                    value={roomName}
                    onChange={(e) => setRoomName(e.target.value)}
                    placeholder="e.g., General Discussion"
                    className="w-full border border-gray-300 dark:border-slate-700 rounded-lg px-4 py-2.5 md:py-3 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-slate-100 placeholder-gray-400 dark:placeholder-slate-500 text-base"
                    required
                  />
                </div>

                <div>
                  <label className="block text-sm md:text-base font-semibold text-gray-700 dark:text-slate-200 mb-2">
                    Description
                  </label>
                  <textarea
                    value={roomDescription}
                    onChange={(e) => setRoomDescription(e.target.value)}
                    placeholder="What's this room for?"
                    className="w-full border border-gray-300 dark:border-slate-700 rounded-lg px-4 py-2.5 md:py-3 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition resize-none bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-slate-100 placeholder-gray-400 dark:placeholder-slate-500 text-base"
                    rows="3"
                  />
                </div>

                {!isPersonal && (
                  <div className="flex items-center gap-3 bg-gradient-to-r from-purple-50 to-pink-50 dark:from-purple-950/50 dark:to-pink-950/40 p-3 md:p-4 rounded-lg border border-purple-200 dark:border-purple-800">
                    <input
                      type="checkbox"
                      id="isPrivate"
                      checked={isPrivate}
                      onChange={(e) => setIsPrivate(e.target.checked)}
                      className="w-5 h-5 cursor-pointer accent-purple-600"
                    />
                    <label htmlFor="isPrivate" className="flex items-center gap-2 cursor-pointer text-sm md:text-base font-semibold text-gray-700 dark:text-slate-200">
                      <span>🔒</span>
                      <span>Make this room private</span>
                    </label>
                  </div>
                )}

                {isPrivate && !isPersonal && (
                  <div className="bg-gradient-to-r from-blue-50 to-cyan-50 dark:from-blue-950/50 dark:to-cyan-950/40 p-3 md:p-4 rounded-lg border border-blue-200 dark:border-blue-800">
                    <label className="block text-sm md:text-base font-semibold text-gray-700 dark:text-slate-200 mb-2 flex items-center gap-2">
                      <span>🔐</span>
                      <span>Room Password (Required)</span>
                    </label>
                    <div className="flex gap-2">
                      <input
                        type={showCreatePassword ? 'text' : 'password'}
                        value={roomPassword}
                        onChange={(e) => setRoomPassword(e.target.value)}
                        placeholder="Enter a PIN / password (e.g., 1234)"
                        required
                        autoComplete="new-password"
                        className="flex-1 min-w-0 border border-blue-300 dark:border-blue-700 rounded-lg px-4 py-2 md:py-3 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 placeholder-gray-400 dark:placeholder-slate-500 text-base md:text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowCreatePassword((prev) => !prev)}
                        className="px-3 py-2 border border-blue-300 dark:border-blue-700 rounded-lg bg-white dark:bg-slate-800 hover:bg-blue-50 dark:hover:bg-slate-700 text-sm text-gray-700 dark:text-slate-200 flex-shrink-0"
                        title={showCreatePassword ? 'Hide password' : 'Show password'}
                        aria-label={showCreatePassword ? 'Hide password' : 'Show password'}
                      >
                        {showCreatePassword ? '🙈' : '👁️'}
                      </button>
                    </div>
                    <p className="text-xs text-gray-600 dark:text-slate-400 mt-2">
                      🔑 Required — members with this password can click 🔐 Join and enter it.
                    </p>
                  </div>
                )}

                <div className="space-y-2">
                  <button
                    type="submit"
                    disabled={isCreating}
                    className={`w-full text-white font-semibold py-2.5 md:py-3 rounded-lg transition shadow-md hover:shadow-lg disabled:opacity-50 transform hover:scale-105 active:scale-95 text-base md:text-lg ${
                      isPersonal
                        ? 'bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700'
                        : 'bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-600 hover:to-blue-700'
                    }`}
                  >
                    {isCreating ? '🔄 Creating...' : isPersonal ? '🛡️ Create Personal Room' : '➕ Create Room'}
                  </button>
                  {branding.canCreatePersonalRoom && !isPersonal && (
                    <button
                      type="button"
                      disabled={isCreating || !roomName.trim()}
                      onClick={() => submitCreateRoom(true)}
                      className="w-full bg-gradient-to-r from-indigo-500 to-purple-600 hover:from-indigo-600 hover:to-purple-700 text-white font-semibold py-2 md:py-2.5 rounded-lg transition shadow-sm hover:shadow-md disabled:opacity-50 text-xs md:text-sm"
                    >
                      🛡️ Create Personal Room (Only Me)
                    </button>
                  )}
                </div>
              </form>
            </div>
          </div>

          {/* Rooms / Friends & DMs Section */}
          <div className="lg:col-span-2">
            {serverWaking && (
              <div
                role="status"
                className="mb-3 px-3.5 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 text-amber-800 dark:text-amber-200 text-xs font-medium flex items-center gap-2"
              >
                <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse flex-shrink-0" />
                <span>Waking server &amp; syncing latest rooms and DMs...</span>
              </div>
            )}
            <div className="mb-4 flex items-center justify-between gap-3 flex-wrap">
              <div
                className="inline-flex rounded-xl bg-white dark:bg-slate-900 p-1 shadow-sm border border-gray-200 dark:border-slate-800 select-none"
                style={{ WebkitUserSelect: 'none', WebkitTouchCallout: 'none' }}
                onContextMenu={(e) => e.preventDefault()}
              >
                <button
                  type="button"
                  onClick={() => {
                    setActiveHomeTab('rooms');
                    if (location.search.includes('tab=friends')) {
                      navigate('/', { replace: true });
                    }
                  }}
                  className={`px-4 py-2 rounded-lg text-sm font-bold transition flex items-center gap-2 select-none ${
                    activeHomeTab === 'rooms'
                      ? 'bg-gradient-to-r from-blue-500 to-blue-600 text-white shadow-sm'
                      : 'text-gray-600 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <span className="text-base">🌐</span>
                  <span>Rooms</span>
                  {totalRooms > 0 && (
                    <span className={`text-xs px-2 py-0.5 rounded-full ${activeHomeTab === 'rooms' ? 'bg-white/20 text-white' : 'bg-gray-100 dark:bg-slate-800 text-gray-600 dark:text-slate-300'}`}>
                      {totalRooms}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onPointerEnter={() => prefetchFriendsOverview({ token, userId: user?._id, apiUrl: API_URL })}
                  onTouchStart={() => prefetchFriendsOverview({ token, userId: user?._id, apiUrl: API_URL })}
                  onFocus={() => prefetchFriendsOverview({ token, userId: user?._id, apiUrl: API_URL })}
                  onClick={() => {
                    setActiveHomeTab('friends');
                    if (!location.search.includes('tab=friends')) {
                      navigate('/?tab=friends', { replace: true });
                    }
                  }}
                  className={`px-4 py-2 rounded-lg text-sm font-bold transition flex items-center gap-2 select-none ${
                    activeHomeTab === 'friends'
                      ? 'bg-gradient-to-r from-blue-500 to-blue-600 text-white shadow-sm'
                      : 'text-gray-600 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <span className="text-base">💬</span>
                  <span>Friends & DMs</span>
                  {totalUnreadDmMessages > 0 && (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-rose-500 text-white font-bold">
                      {totalUnreadDmMessages > 99 ? '99+' : totalUnreadDmMessages}
                    </span>
                  )}
                </button>
              </div>
              {activeHomeTab === 'rooms' && friendsData.incomingRequests.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setPreferredFriendsSubView('requests');
                    setActiveHomeTab('friends');
                  }}
                  className="text-xs font-semibold px-3 py-1.5 rounded-full bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-200 dark:hover:bg-emerald-900/70 transition"
                >
                  📩 {friendsData.incomingRequests.length} friend request{friendsData.incomingRequests.length > 1 ? 's' : ''}
                </button>
              )}
            </div>

            {activeHomeTab === 'friends' ? (
              <div className="space-y-4">
                {friendBannerError && (
                  <div className="bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 px-4 py-3 rounded-xl text-xs md:text-sm flex items-center justify-between gap-2">
                    <span>{friendBannerError}</span>
                    <button type="button" onClick={() => setFriendBannerError('')} className="font-bold">✕</button>
                  </div>
                )}
                <FriendsDmPanel
                  friends={friendsData.friends}
                  incomingRequests={friendsData.incomingRequests}
                  outgoingRequests={friendsData.outgoingRequests}
                  dmThreads={friendsData.dmThreads}
                  loading={loadingFriends}
                  busyActionId={busyFriendActionId}
                  unreadDmCounts={unreadDmCounts}
                  preferredView={preferredFriendsSubView}
                  onPreferredViewHandled={() => setPreferredFriendsSubView(null)}
                  onAcceptRequest={handleAcceptFriendRequest}
                  onDeclineRequest={handleDeclineFriendRequest}
                  onSearchByUniqueId={handleSearchUserByUniqueId}
                  onSendRequestByUniqueId={handleSendFriendRequestByUniqueId}
                  onOpenDmWithFriend={handleOpenDmWithFriend}
                  onOpenDmRoom={handleOpenDmRoom}
                  onWarmDmRoom={warmDmThread}
                  onUnfriend={handleUnfriend}
                />
              </div>
            ) : (
              <>
            <div className="mb-3">
              <h2 className="text-xl md:text-2xl font-bold text-gray-800 dark:text-slate-100 flex items-center gap-2">
                <span>🌐</span> Available Rooms
              </h2>
            </div>

            {isLoadingRooms && rooms.length === 0 ? (
              <div className="space-y-3 md:space-y-4">
                {[0, 1, 2, 3].map((idx) => (
                  <div
                    key={idx}
                    className="bg-white dark:bg-slate-900 rounded-2xl shadow-md border border-gray-200 dark:border-slate-800 p-4 md:p-6 animate-pulse"
                  >
                    <div className="h-5 bg-gray-200 dark:bg-slate-800 rounded w-1/3 mb-2.5" />
                    <div className="h-3.5 bg-gray-100 dark:bg-slate-800/80 rounded w-1/4 mb-3" />
                    <div className="h-3.5 bg-gray-100 dark:bg-slate-800/80 rounded w-2/3 mb-4" />
                    <div className="flex items-center justify-between pt-3 border-t border-gray-100 dark:border-slate-800">
                      <div className="h-4 bg-gray-100 dark:bg-slate-800/80 rounded w-24" />
                      <div className="h-8 bg-blue-100 dark:bg-blue-950/60 rounded-lg w-20" />
                    </div>
                  </div>
                ))}
              </div>
            ) : rooms.length === 0 ? (
              <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-lg p-8 md:p-12 text-center border border-gray-200 dark:border-slate-800">
                <div className="text-5xl md:text-6xl mb-4">📭</div>
                <p className="text-gray-600 dark:text-slate-300 text-base md:text-lg mb-4">No rooms available yet.</p>
                <p className="text-gray-500 dark:text-slate-400 text-sm md:text-base">Create the first room to get started! →</p>
              </div>
            ) : (
              <>
                <div className="space-y-3 md:space-y-4">
                  {rooms.map((room) => {
                    const isOwner = room.owner?._id === user?._id || room.owner?.toString?.() === user?._id;
                    const isMember = typeof room.isMember === 'boolean'
                      ? room.isMember
                      : Array.isArray(room.users) && room.users.some((u) => (u._id || u) === user?._id);
                    const memberCount = typeof room.memberCount === 'number'
                      ? room.memberCount
                      : (room.users?.filter((u) => u?.isOnline !== false)?.length || 0);
                    const isKickedActive = Boolean(
                      !user?.isAdmin &&
                        !isOwner &&
                        room.isKicked &&
                        room.kickedUntil &&
                        new Date(room.kickedUntil).getTime() > Date.now()
                    );
                    const canEnterDirectly = !isKickedActive && (isOwner || isMember || user?.isAdmin);
                    const isLockedPrivate = room.isPrivate && !room.passwordProtected && !canEnterDirectly;

                    return (
                      <div
                        key={room._id}
                        className="bg-white dark:bg-slate-900 rounded-2xl shadow-md hover:shadow-xl transition border border-gray-200 dark:border-slate-800 hover:border-blue-300 dark:hover:border-blue-700 p-4 md:p-5 group"
                      >
                        <div className="flex items-start justify-between mb-2.5 gap-2">
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <h3 className="text-xl font-bold text-gray-800 dark:text-slate-100 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition truncate">
                                #{room.name}
                              </h3>
                              {room.isPersonal ? (
                                <span className="text-xs font-semibold bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 px-2 py-0.5 rounded-full" title="Personal room - strictly private">
                                  🛡️ Personal
                                </span>
                              ) : room.isPrivate ? (
                                <span className="text-lg" title={room.passwordProtected ? 'Password-protected private room' : 'Private room'}>🔒</span>
                              ) : null}
                            </div>
                            <p className="text-gray-500 dark:text-slate-400 text-sm mt-1 select-none">
                              👤 <span className="font-semibold">{room.owner?.username || 'Unknown'}</span>
                            </p>
                            {room.description && (
                              <p className="text-gray-600 dark:text-slate-300 mt-1.5 text-sm leading-relaxed line-clamp-2">{room.description}</p>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center justify-between mt-3 pt-3 border-t border-gray-100 dark:border-slate-800 gap-2 flex-wrap">
                          <div className="flex items-center gap-2 md:gap-3 text-gray-600 dark:text-slate-400 flex-wrap">
                            <div className="flex items-center gap-2">
                              <span className="text-lg md:text-xl">👥</span>
                              <span className="text-sm font-medium">
                                {memberCount} member{memberCount !== 1 ? 's' : ''}
                              </span>
                            </div>
                            {isKickedActive && (
                              <div className="flex items-center gap-1 text-red-600 dark:text-red-400 text-xs font-semibold bg-red-50 dark:bg-red-950/60 px-2 py-1 rounded">
                                <span>🚫</span>
                                <span>Kicked (6h)</span>
                              </div>
                            )}
                            {room.isPrivate && !isMember && !isKickedActive && (
                              room.passwordProtected ? (
                                <div className="flex items-center gap-1 text-blue-700 dark:text-blue-300 text-xs font-semibold bg-blue-50 dark:bg-blue-950/60 px-2 py-1 rounded">
                                  <span>🔐</span>
                                  <span>Password Protected</span>
                                </div>
                              ) : (
                                <div className="flex items-center gap-1 text-red-600 dark:text-red-400 text-xs font-semibold bg-red-50 dark:bg-red-950/60 px-2 py-1 rounded">
                                  <span>🔒</span>
                                  <span>Owner Only</span>
                                </div>
                              )
                            )}
                          </div>
                          <button
                            onPointerEnter={() => { if (!isKickedActive) warmRoom(room); }}
                            onTouchStart={() => { if (!isKickedActive) warmRoom(room); }}
                            onFocus={() => { if (!isKickedActive) warmRoom(room); }}
                            onClick={() => {
                              if (canEnterDirectly) {
                                navigate(`/chat/${room._id}`, { state: { preloadedRoom: room } });
                              } else {
                                handleJoinRoom(room);
                              }
                            }}
                            disabled={isLockedPrivate || isKickedActive}
                            aria-label={
                              isKickedActive
                                ? `Kicked from #${room.name}`
                                : canEnterDirectly
                                ? `Enter #${room.name}`
                                : room.passwordProtected
                                ? `Unlock and join #${room.name}`
                                : `Join #${room.name}`
                            }
                            className={`text-white w-12 h-11 md:w-10 md:h-9 rounded-xl md:rounded-lg flex items-center justify-center transition font-semibold shadow-md hover:shadow-lg transform hover:scale-105 active:scale-95 flex-shrink-0 ${
                              isLockedPrivate || isKickedActive
                                ? 'bg-gray-400 cursor-not-allowed opacity-50'
                                : 'bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-600 hover:to-blue-700'
                            }`}
                            title={
                              isKickedActive
                                ? `Temporarily kicked until ${new Date(room.kickedUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                                : isLockedPrivate
                                ? 'Private room with no password set (owner only)'
                                : room.passwordProtected && !canEnterDirectly
                                ? 'Enter room password to join'
                                : canEnterDirectly
                                ? 'Enter room'
                                : 'Join room'
                            }
                          >
                            <RoomActionIcon
                              locked={isLockedPrivate || isKickedActive}
                              passwordProtected={room.passwordProtected && !canEnterDirectly}
                            />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Pagination Controls */}
                {totalPages > 1 && (
                  <div className="mt-6 md:mt-8 flex items-center justify-center gap-2 md:gap-4">
                    <button
                      onClick={() => fetchRooms(currentPage - 1)}
                      disabled={currentPage === 1 || isLoadingRooms}
                      className="bg-gray-300 dark:bg-slate-800 hover:bg-gray-400 dark:hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed text-gray-800 dark:text-slate-200 px-3 md:px-4 py-2 rounded-lg transition font-medium text-xs md:text-sm"
                    >
                      ← Previous
                    </button>

                    <div className="flex items-center gap-1 md:gap-2">
                      {Array.from({ length: totalPages }, (_, i) => i + 1).map((page) => (
                        <button
                          key={page}
                          onClick={() => fetchRooms(page)}
                          disabled={isLoadingRooms}
                          className={`px-2 md:px-3 py-1.5 md:py-2 rounded-lg transition font-medium text-xs md:text-sm ${
                            currentPage === page
                              ? 'bg-blue-600 text-white'
                              : 'bg-gray-200 dark:bg-slate-800 text-gray-800 dark:text-slate-200 hover:bg-gray-300 dark:hover:bg-slate-700'
                          } disabled:opacity-50`}
                        >
                          {page}
                        </button>
                      ))}
                    </div>

                    <button
                      onClick={() => fetchRooms(currentPage + 1)}
                      disabled={currentPage === totalPages || isLoadingRooms}
                      className="bg-gray-300 dark:bg-slate-800 hover:bg-gray-400 dark:hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed text-gray-800 dark:text-slate-200 px-3 md:px-4 py-2 rounded-lg transition font-medium text-xs md:text-sm"
                    >
                      Next →
                    </button>
                  </div>
                )}

                {/* Room Count Info */}
                {rooms.length > 0 && (
                  <div className="mt-4 text-center">
                    <p className="text-xs md:text-sm text-gray-600 dark:text-slate-400">
                      Showing <span className="font-bold text-blue-600 dark:text-blue-400">{rooms.length}</span> of <span className="font-bold text-blue-600 dark:text-blue-400">{totalRooms}</span> rooms
                      {totalPages > 1 ? ` • Page ${currentPage} of ${totalPages}` : ''}
                    </p>
                  </div>
                )}
              </>
            )}
              </>
            )}
          </div>
        </div>
      </main>

      <RoomPasswordModal
        isOpen={Boolean(passwordModal)}
        title={`🔐 Join #${passwordModal?.roomName || 'Room'}`}
        subtitle="Enter the room password shared by the room owner."
        confirmLabel="Unlock & Join"
        error={passwordModal?.error || ''}
        submitting={Boolean(passwordModal?.submitting)}
        onSubmit={handlePasswordModalSubmit}
        onClose={() => setPasswordModal(null)}
      />
    </div>
  );
};

export default Home;
