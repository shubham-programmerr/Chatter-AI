import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import useSocket from '../hooks/useSocket';
import axios from 'axios';
import { UserAvatar } from '../components/Common/DemoPersonAvatar';
import ThemeToggleButton from '../components/Common/ThemeToggleButton';
import { sanitizeAvatarUrl } from '../utils/avatar';
import { formatCallTimer } from '../utils/ringtone';

const formatRecordingSize = (bytes) => {
  const num = Number(bytes) || 0;
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${Math.round(num / 1024)} KB`;
  return `${(num / (1024 * 1024)).toFixed(1)} MB`;
};

const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:5000/api').replace('localhost', window.location.hostname !== 'localhost' ? window.location.hostname : 'localhost');

const formatRelativeLastSeen = (value, nowMs = Date.now()) => {
  if (!value) return 'Not recorded';
  const ts = new Date(value).getTime();
  if (!Number.isFinite(ts) || ts <= 0) return 'Not recorded';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays}d ago`;
  return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
};

const formatExactLastSeen = (value) => {
  if (!value) return '';
  const ts = new Date(value).getTime();
  if (!Number.isFinite(ts) || ts <= 0) return '';
  return new Date(ts).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
};

const AdminCallAudioPlayer = ({ src, initialDurationSec = 0 }) => {
  const audioRef = useRef(null);
  const probingRef = useRef(false);
  const shouldPlayAfterProbeRef = useRef(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [totalDuration, setTotalDuration] = useState(
    Number.isFinite(Number(initialDurationSec)) && Number(initialDurationSec) > 0
      ? Number(initialDurationSec)
      : 0
  );
  const [playbackRate, setPlaybackRate] = useState(1);

  useEffect(() => {
    setTotalDuration((prev) =>
      prev > 0
        ? prev
        : Number.isFinite(Number(initialDurationSec)) && Number(initialDurationSec) > 0
          ? Number(initialDurationSec)
          : 0
    );
  }, [initialDurationSec]);

  useEffect(() => {
    const audio = audioRef.current;
    return () => {
      if (audio) {
        audio.pause();
      }
    };
  }, []);

  const syncFiniteDuration = (audio) => {
    if (audio && Number.isFinite(audio.duration) && audio.duration > 0) {
      setTotalDuration(audio.duration);
      return true;
    }
    return false;
  };

  const handleLoadedMetadata = () => {
    const audio = audioRef.current;
    if (!audio) return;

    if (syncFiniteDuration(audio)) {
      if (shouldPlayAfterProbeRef.current) {
        shouldPlayAfterProbeRef.current = false;
        audio.play().then(() => setIsPlaying(true)).catch(() => {});
      }
      return;
    }

    if (audio.duration === Infinity && !probingRef.current) {
      probingRef.current = true;
      const finishProbe = () => {
        const el = audioRef.current;
        if (!el) return;
        syncFiniteDuration(el);
        el.removeEventListener('timeupdate', finishProbe);
        try {
          el.currentTime = 0;
        } catch {
          // Ignore seek reset error
        }
        setCurrentTime(0);
        if (shouldPlayAfterProbeRef.current) {
          shouldPlayAfterProbeRef.current = false;
          el.play().then(() => setIsPlaying(true)).catch(() => {});
        }
      };
      audio.addEventListener('timeupdate', finishProbe);
      try {
        audio.currentTime = 1e101;
      } catch {
        probingRef.current = false;
      }
    }
  };

  const togglePlay = async () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
      return;
    }
    if (totalDuration > 0 && audio.currentTime >= totalDuration - 0.15) {
      audio.currentTime = 0;
      setCurrentTime(0);
    }
    try {
      audio.playbackRate = playbackRate;
      await audio.play();
      setIsPlaying(true);
    } catch {
      setIsPlaying(false);
    }
  };

  const handleSeek = (e) => {
    const nextSec = Number(e.target.value);
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(nextSec)) return;
    audio.currentTime = nextSec;
    setCurrentTime(nextSec);
  };

  const cycleRate = () => {
    const rates = [1, 1.5, 2];
    const next = rates[(rates.indexOf(playbackRate) + 1) % rates.length];
    setPlaybackRate(next);
    if (audioRef.current) {
      audioRef.current.playbackRate = next;
    }
  };

  const effectiveTotal = totalDuration > 0 ? totalDuration : Math.max(currentTime, 0);

  return (
    <div className="flex items-center gap-2.5 bg-slate-100 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-full px-3 py-1.5 min-w-[260px] sm:min-w-[300px]">
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        className="hidden"
        onLoadedMetadata={handleLoadedMetadata}
        onDurationChange={() => syncFiniteDuration(audioRef.current)}
        onTimeUpdate={() => {
          const audio = audioRef.current;
          if (!audio) return;
          if (!Number.isFinite(audio.duration) && currentTime === 0 && audio.currentTime > 1e6) return;
          syncFiniteDuration(audio);
          setCurrentTime(audio.currentTime || 0);
        }}
        onEnded={() => {
          const audio = audioRef.current;
          const endSec = syncFiniteDuration(audio) ? audio.duration : totalDuration;
          setIsPlaying(false);
          setCurrentTime(endSec || currentTime);
        }}
        onPause={() => setIsPlaying(false)}
        onPlay={() => setIsPlaying(true)}
      />

      <button
        type="button"
        onClick={togglePlay}
        className="w-7 h-7 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white flex items-center justify-center flex-shrink-0 shadow-sm transition"
        aria-label={isPlaying ? 'Pause call recording' : 'Play call recording'}
      >
        {isPlaying ? (
          <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="6" y="5" width="4" height="14" rx="1" />
            <rect x="14" y="5" width="4" height="14" rx="1" />
          </svg>
        ) : (
          <svg className="w-3.5 h-3.5 ml-0.5" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M8 5.5v13l10-6.5-10-6.5z" />
          </svg>
        )}
      </button>

      <span className="text-xs font-mono font-semibold text-gray-700 dark:text-slate-200 tabular-nums whitespace-nowrap">
        {formatCallTimer(currentTime)} / {formatCallTimer(effectiveTotal)}
      </span>

      <input
        type="range"
        min={0}
        max={effectiveTotal > 0 ? effectiveTotal : 1}
        step={0.1}
        value={effectiveTotal > 0 ? Math.min(currentTime, effectiveTotal) : 0}
        onChange={handleSeek}
        aria-label="Seek call recording"
        className="flex-1 min-w-[70px] h-1.5 accent-emerald-600 cursor-pointer"
      />

      <button
        type="button"
        onClick={cycleRate}
        className="text-[11px] font-mono font-bold px-1.5 py-0.5 rounded bg-white dark:bg-slate-700 text-gray-700 dark:text-slate-200 border border-gray-200 dark:border-slate-600 hover:bg-gray-50 dark:hover:bg-slate-600 transition flex-shrink-0"
        title="Playback speed"
      >
        {playbackRate}x
      </button>
    </div>
  );
};

const Admin = () => {
  const { user, token, logout } = useAuth();
  const { onUserPresenceChanged } = useSocket();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState('users');
  const [users, setUsers] = useState([]);
  const [userSearchQuery, setUserSearchQuery] = useState('');
  const [copiedUserUniqueId, setCopiedUserUniqueId] = useState('');
  const [presenceNowMs, setPresenceNowMs] = useState(() => Date.now());
  const copyTimerRef = useRef(null);
  const [rooms, setRooms] = useState([]);
  const [flaggedMessages, setFlaggedMessages] = useState([]);
  const [bannedIPs, setBannedIPs] = useState([]);
  const [moderationStats, setModerationStats] = useState({});
  const [callRecordings, setCallRecordings] = useState([]);
  const [recordingSearchQuery, setRecordingSearchQuery] = useState('');
  const [recordingAudioUrls, setRecordingAudioUrls] = useState({});
  const [recordingDecodedDurations, setRecordingDecodedDurations] = useState({});
  const [loadingRecordingAudioId, setLoadingRecordingAudioId] = useState('');
  const [recordingAudioError, setRecordingAudioError] = useState({});
  const recordingObjectUrlsRef = useRef({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [previewUserDp, setPreviewUserDp] = useState(null);

  useEffect(() => {
    const timer = setInterval(() => {
      setPresenceNowMs(Date.now());
    }, 30000);
    return () => {
      clearInterval(timer);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      Object.values(recordingObjectUrlsRef.current).forEach((url) => {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore object URL revoke error
        }
      });
      recordingObjectUrlsRef.current = {};
    };
  }, []);

  useEffect(() => {
    if (!token || !user?.isAdmin || !onUserPresenceChanged) return undefined;
    const unsubscribe = onUserPresenceChanged((payload) => {
      if (!payload?.userId) return;
      const targetId = String(payload.userId);
      const nextOnline = Boolean(payload.isOnline);
      const nextLastSeen = payload.lastSeen || new Date().toISOString();
      setUsers((prev) =>
        prev.map((u) =>
          String(u._id) === targetId
            ? { ...u, isOnline: nextOnline, lastSeen: nextLastSeen }
            : u
        )
      );
    });
    return () => unsubscribe?.();
  }, [token, user?.isAdmin, onUserPresenceChanged]);

  const filteredUsers = useMemo(() => {
    const q = userSearchQuery.trim().toLowerCase();
    if (!q) return users;
    const compactQ = q.replace(/[\s-]+/g, '');
    return users.filter((u) => {
      const uname = (u.username || '').toLowerCase();
      const email = (u.email || '').toLowerCase();
      const uniqueId = (u.uniqueId || '').toLowerCase();
      const compactUniqueId = uniqueId.replace(/[\s-]+/g, '');
      const rawId = (u._id || '').toString().toLowerCase();
      return (
        uname.includes(q) ||
        email.includes(q) ||
        uniqueId.includes(q) ||
        (compactQ && compactUniqueId.includes(compactQ)) ||
        rawId.includes(q)
      );
    });
  }, [users, userSearchQuery]);

  const filteredRecordings = useMemo(() => {
    const q = recordingSearchQuery.trim().toLowerCase();
    if (!q) return callRecordings;
    return callRecordings.filter((rec) => {
      const fields = [
        rec.callId,
        rec.caller?.username,
        rec.caller?.uniqueId,
        rec.caller?.email,
        rec.recipient?.username,
        rec.recipient?.uniqueId,
        rec.recipient?.email
      ]
        .filter(Boolean)
        .map((v) => String(v).toLowerCase());
      return fields.some((f) => f.includes(q));
    });
  }, [callRecordings, recordingSearchQuery]);

  const handleLoadRecordingAudio = async (rec) => {
    if (!rec?._id || recordingAudioUrls[rec._id]) return;
    setLoadingRecordingAudioId(rec._id);
    setRecordingAudioError((prev) => ({ ...prev, [rec._id]: '' }));
    try {
      const res = await axios.get(`${API_URL}/admin/call-recordings/${rec._id}/audio`, {
        headers: { Authorization: `Bearer ${token}` },
        responseType: 'blob'
      });
      const blobUrl = URL.createObjectURL(res.data);
      recordingObjectUrlsRef.current[rec._id] = blobUrl;

      const AudioCtxCtor = typeof window !== 'undefined' ? window.AudioContext || window.webkitAudioContext : null;
      if (AudioCtxCtor && typeof res.data?.arrayBuffer === 'function') {
        const decodeCtx = new AudioCtxCtor();
        try {
          const ab = await res.data.arrayBuffer();
          const decoded = await decodeCtx.decodeAudioData(ab);
          if (Number.isFinite(decoded?.duration) && decoded.duration > 0) {
            setRecordingDecodedDurations((prev) => ({ ...prev, [rec._id]: decoded.duration }));
          }
        } catch {
          // Fallback cleanly to stored call duration / audio element duration
        } finally {
          decodeCtx.close().catch(() => {});
        }
      }

      setRecordingAudioUrls((prev) => ({ ...prev, [rec._id]: blobUrl }));
    } catch (err) {
      setRecordingAudioError((prev) => ({
        ...prev,
        [rec._id]: err.response?.data?.error || 'Failed to load recording audio'
      }));
    } finally {
      setLoadingRecordingAudioId('');
    }
  };

  const handleDeleteRecording = async (recordingId) => {
    if (!window.confirm('Delete this call recording permanently?')) return;
    try {
      await axios.delete(`${API_URL}/admin/call-recordings/${recordingId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (recordingObjectUrlsRef.current[recordingId]) {
        URL.revokeObjectURL(recordingObjectUrlsRef.current[recordingId]);
        delete recordingObjectUrlsRef.current[recordingId];
      }
      setRecordingAudioUrls((prev) => {
        const next = { ...prev };
        delete next[recordingId];
        return next;
      });
      setCallRecordings((prev) => prev.filter((r) => r._id !== recordingId));
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to delete call recording');
    }
  };

  const handleCopyUserUniqueId = async (uniqueId) => {
    if (!uniqueId) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(uniqueId);
      }
      setCopiedUserUniqueId(uniqueId);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedUserUniqueId(''), 1800);
    } catch {
      // Ignore clipboard failure gracefully
    }
  };

  // Redirect if not admin
  useEffect(() => {
    if (!user?.isAdmin) {
      navigate('/');
    }
  }, [user, navigate]);

  useEffect(() => {
    if (!previewUserDp) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setPreviewUserDp(null);
      }
    };
    const onNativeBack = (e) => {
      if (previewUserDp) {
        e.preventDefault();
        setPreviewUserDp(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('chatterai:back', onNativeBack);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('chatterai:back', onNativeBack);
    };
  }, [previewUserDp]);

  // Fetch users and rooms once authenticated as admin
  useEffect(() => {
    if (token && user?.isAdmin) {
      fetchData();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, user?.isAdmin]);

  const fetchData = async () => {
    setLoading(true);
    try {
      const [usersRes, roomsRes, statsRes, bannedRes, flaggedRes, recordingsRes] = await Promise.all([
        axios.get(`${API_URL}/admin/users`, {
          headers: { Authorization: `Bearer ${token}` }
        }),
        axios.get(`${API_URL}/admin/rooms`, {
          headers: { Authorization: `Bearer ${token}` }
        }),
        axios.get(`${API_URL}/admin/moderation/stats`, {
          headers: { Authorization: `Bearer ${token}` }
        }).catch(() => ({ data: {} })),
        axios.get(`${API_URL}/admin/moderation/banned-ips`, {
          headers: { Authorization: `Bearer ${token}` }
        }).catch(() => ({ data: [] })),
        axios.get(`${API_URL}/admin/moderation/flagged-messages?page=1&limit=50`, {
          headers: { Authorization: `Bearer ${token}` }
        }).catch(() => ({ data: [] })),
        axios.get(`${API_URL}/admin/call-recordings?limit=100`, {
          headers: { Authorization: `Bearer ${token}` }
        }).catch(() => ({ data: { recordings: [] } }))
      ]);

      setUsers(usersRes.data);
      setRooms(roomsRes.data);
      setModerationStats(statsRes.data);
      setBannedIPs(bannedRes.data);
      setFlaggedMessages(flaggedRes.data.flaggedMessages || []);
      setCallRecordings(recordingsRes.data?.recordings || []);
      setError('');
    } catch (err) {
      console.error('Failed to fetch data:', err);
      if (err.response?.status === 401) {
        logout();
        navigate('/login');
        return;
      }
      const detail = err.response?.data?.error || err.response?.data?.message || err.message;
      setError(detail ? `Failed to load admin data: ${detail}` : 'Failed to load admin data');
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteUser = async (userId, username) => {
    if (!window.confirm(`Delete user "${username}" and all their data?`)) return;

    try {
      await axios.delete(`${API_URL}/admin/users/${userId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });

      setUsers(users.filter(u => u._id !== userId));
      console.log('✅ User deleted:', username);
    } catch (err) {
      setError('Failed to delete user');
      console.error(err);
    }
  };

  const handleDeleteRoom = async (roomId, roomName) => {
    if (!window.confirm(`Delete room "${roomName}" and all messages?`)) return;

    try {
      await axios.delete(`${API_URL}/admin/rooms/${roomId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });

      setRooms(rooms.filter(r => r._id !== roomId));
      console.log('✅ Room deleted:', roomName);
    } catch (err) {
      setError('Failed to delete room');
      console.error(err);
    }
  };

  const handleMakeAdmin = async (userId, username) => {
    try {
      const updatedUser = await axios.put(
        `${API_URL}/admin/users/${userId}/make-admin`,
        {},
        {
          headers: { Authorization: `Bearer ${token}` }
        }
      );

      setUsers(users.map(u => (u._id === userId ? updatedUser.data : u)));
      console.log('✅ User promoted to admin:', username);
    } catch (err) {
      setError('Failed to promote user');
      console.error(err);
    }
  };

  const handleRemoveAdmin = async (userId, username) => {
    if (userId === user._id) {
      setError('Cannot remove yourself as admin');
      return;
    }

    try {
      const updatedUser = await axios.put(
        `${API_URL}/admin/users/${userId}/remove-admin`,
        {},
        {
          headers: { Authorization: `Bearer ${token}` }
        }
      );

      setUsers(users.map(u => (u._id === userId ? updatedUser.data : u)));
      console.log('✅ Admin removed:', username);
    } catch (err) {
      setError('Failed to remove admin');
      console.error(err);
    }
  };

  const handleBanIP = async (ipAddress, reason = 'Profanity violation') => {
    if (!ipAddress) {
      setError('Invalid IP address');
      return;
    }

    try {
      await axios.post(
        `${API_URL}/admin/moderation/ban-ip`,
        { ipAddress, reason },
        {
          headers: { Authorization: `Bearer ${token}` }
        }
      );

      setBannedIPs([...bannedIPs, { ipAddress, reason, bannedAt: new Date(), isActive: true }]);
      setModerationStats({
        ...moderationStats,
        totalActiveBans: (moderationStats.totalActiveBans || 0) + 1
      });
      console.log('✅ IP banned:', ipAddress);
    } catch (err) {
      setError('Failed to ban IP');
      console.error(err);
    }
  };

  const handleCopyIP = (ip) => {
    navigator.clipboard.writeText(ip);
    alert(`✅ Copied IP: ${ip}`);
  };

  const handleUnbanIP = async (ipAddress) => {
    if (!ipAddress) {
      setError('Invalid IP address');
      return;
    }

    try {
      await axios.post(
        `${API_URL}/admin/moderation/unban-ip`,
        { ipAddress },
        {
          headers: { Authorization: `Bearer ${token}` }
        }
      );

      setBannedIPs(bannedIPs.map(b => 
        b.ipAddress === ipAddress ? { ...b, isActive: false, unbannedAt: new Date() } : b
      ));
      setModerationStats({
        ...moderationStats,
        totalActiveBans: Math.max(0, (moderationStats.totalActiveBans || 1) - 1)
      });
      console.log('✅ IP unbanned:', ipAddress);
    } catch (err) {
      setError('Failed to unban IP');
      console.error(err);
    }
  };

  if (loading) {
    return (
      <div className="h-screen flex items-center justify-center bg-gradient-to-br from-blue-50 to-purple-50 dark:from-slate-950 dark:to-slate-900">
        <div className="text-center">
          <div className="mb-4 inline-block">
            <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-500"></div>
          </div>
          <p className="text-gray-600 dark:text-slate-300 font-medium">Loading admin panel...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 via-white to-purple-50 dark:from-slate-950 dark:via-slate-950 dark:to-slate-900">
      {/* Header */}
      <header className="bg-white dark:bg-slate-900 shadow-lg border-b border-gray-200 dark:border-slate-800">
        <div className="max-w-7xl mx-auto px-6 py-6 flex justify-between items-center gap-4 flex-wrap">
          <div className="flex items-center gap-3">
            <div className="text-3xl">⚙️</div>
            <div>
              <h1 className="text-3xl font-bold bg-gradient-to-r from-blue-600 to-purple-600 bg-clip-text text-transparent">
                Admin Panel
              </h1>
              <p className="text-xs text-gray-500 dark:text-slate-400 font-medium">Platform Management</p>
            </div>
          </div>
          <div className="flex items-center gap-3 md:gap-5">
            <div className="text-right hidden sm:block">
              <p className="text-sm text-gray-600 dark:text-slate-300">Admin: {user?.username}</p>
            </div>
            <ThemeToggleButton className="px-3 py-2" showLabelOnDesktop />
            <button
              onClick={() => navigate('/profile')}
              className="bg-gradient-to-r from-blue-500 to-purple-500 hover:from-blue-600 hover:to-purple-600 text-white px-5 py-2.5 rounded-lg transition font-medium shadow-md hover:shadow-lg transform hover:scale-105 active:scale-95"
              title="Edit profile"
            >
              👤 Profile
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-6 py-12">
        {error && (
          <div className="bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 px-4 py-3 rounded-lg mb-6 flex items-center justify-between gap-4">
            <span>{error}</span>
            <button
              onClick={fetchData}
              className="px-3 py-1 bg-red-100 dark:bg-red-900/60 hover:bg-red-200 dark:hover:bg-red-900 text-red-800 dark:text-red-200 rounded text-sm font-medium transition flex-shrink-0"
            >
              Retry
            </button>
          </div>
        )}

        {/* Tab Navigation */}
        <div className="flex gap-4 mb-8 flex-wrap">
          <button
            onClick={() => setActiveTab('users')}
            className={`px-6 py-3 rounded-lg font-semibold transition ${
              activeTab === 'users'
                ? 'bg-gradient-to-r from-blue-500 to-blue-600 text-white shadow-md'
                : 'bg-white dark:bg-slate-900 text-gray-700 dark:text-slate-200 border border-gray-200 dark:border-slate-700 hover:border-blue-300 dark:hover:border-blue-600'
            }`}
          >
            👥 Users ({users.length})
          </button>
          <button
            onClick={() => setActiveTab('rooms')}
            className={`px-6 py-3 rounded-lg font-semibold transition ${
              activeTab === 'rooms'
                ? 'bg-gradient-to-r from-blue-500 to-blue-600 text-white shadow-md'
                : 'bg-white dark:bg-slate-900 text-gray-700 dark:text-slate-200 border border-gray-200 dark:border-slate-700 hover:border-blue-300 dark:hover:border-blue-600'
            }`}
          >
            🌐 Rooms ({rooms.length})
          </button>
          <button
            onClick={() => setActiveTab('moderation')}
            className={`px-6 py-3 rounded-lg font-semibold transition relative ${
              activeTab === 'moderation'
                ? 'bg-gradient-to-r from-red-500 to-red-600 text-white shadow-md'
                : 'bg-white dark:bg-slate-900 text-gray-700 dark:text-slate-200 border border-gray-200 dark:border-slate-700 hover:border-red-300 dark:hover:border-red-600'
            }`}
          >
            🚨 Moderation ({moderationStats.totalFlaggedMessages || 0})
            {moderationStats.totalFlaggedMessages > 0 && (
              <span className="absolute -top-2 -right-2 bg-red-600 text-white text-xs font-bold rounded-full w-6 h-6 flex items-center justify-center">
                {moderationStats.totalFlaggedMessages}
              </span>
            )}
          </button>
          <button
            onClick={() => setActiveTab('recordings')}
            className={`px-6 py-3 rounded-lg font-semibold transition ${
              activeTab === 'recordings'
                ? 'bg-gradient-to-r from-emerald-500 to-teal-600 text-white shadow-md'
                : 'bg-white dark:bg-slate-900 text-gray-700 dark:text-slate-200 border border-gray-200 dark:border-slate-700 hover:border-emerald-300 dark:hover:border-emerald-600'
            }`}
          >
            🎙️ Call Recordings ({callRecordings.length})
          </button>
        </div>

        {/* Users Tab */}
        {activeTab === 'users' && (
          <div className="bg-white dark:bg-slate-900 border border-transparent dark:border-slate-800 rounded-2xl shadow-lg overflow-hidden">
            <div className="px-4 sm:px-6 py-4 border-b border-gray-200 dark:border-slate-800 flex items-center justify-between gap-3 flex-wrap bg-gray-50/70 dark:bg-slate-900">
              <div className="relative flex-1 min-w-[240px] max-w-md">
                <input
                  type="text"
                  value={userSearchQuery}
                  onChange={(e) => setUserSearchQuery(e.target.value)}
                  placeholder="🔍 Search by username, Unique ID (CH-...), or email"
                  aria-label="Search users by username, Unique ID, or email"
                  className="w-full pl-3.5 pr-9 py-2 rounded-xl border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm text-gray-900 dark:text-slate-100 placeholder-gray-400 dark:placeholder-slate-500 focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-200 dark:focus:ring-blue-500/40 transition"
                />
                {userSearchQuery && (
                  <button
                    type="button"
                    onClick={() => setUserSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700 dark:hover:text-slate-200 text-sm font-bold px-1"
                    title="Clear search"
                    aria-label="Clear user search"
                  >
                    ✕
                  </button>
                )}
              </div>
              <p className="text-xs sm:text-sm font-medium text-gray-500 dark:text-slate-400">
                {userSearchQuery.trim()
                  ? `Showing ${filteredUsers.length} of ${users.length} users`
                  : `${users.length} total user${users.length === 1 ? '' : 's'}`}
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gradient-to-r from-blue-50 to-purple-50 dark:from-slate-800 dark:to-slate-900 border-b border-gray-200 dark:border-slate-800">
                  <tr>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">User</th>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Unique ID</th>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Email</th>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Status</th>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Last Seen</th>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Role</th>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Joined</th>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200 dark:divide-slate-800">
                  {filteredUsers.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-6 py-10 text-center text-sm text-gray-500 dark:text-slate-400">
                        No users found matching &quot;{userSearchQuery}&quot;.{' '}
                        <button
                          type="button"
                          onClick={() => setUserSearchQuery('')}
                          className="text-blue-600 dark:text-blue-400 font-semibold hover:underline ml-1"
                        >
                          Clear search
                        </button>
                      </td>
                    </tr>
                  ) : (
                    filteredUsers.map((u) => (
                    <tr key={u._id} className="hover:bg-gray-50 dark:hover:bg-slate-800/60 transition">
                      <td className="px-6 py-4">
                        <div className="flex items-center gap-3">
                          <UserAvatar
                            src={u.profilePicture}
                            alt={u.username}
                            imgClassName="w-10 h-10 rounded-full object-cover border border-gray-200 dark:border-slate-700 shadow-sm hover:scale-105 transition"
                            fallbackClassName="w-10 h-10 border border-gray-200 dark:border-slate-700 shadow-sm hover:scale-105 transition"
                            iconClassName="w-6 h-6"
                            onClick={(dpUrl) =>
                              setPreviewUserDp({
                                username: u.username,
                                email: u.email,
                                uniqueId: u.uniqueId || '',
                                isOnline: Boolean(u.isOnline),
                                lastSeen: u.lastSeen || null,
                                isAdmin: Boolean(u.isAdmin),
                                dpUrl
                              })
                            }
                            clickableFallback={true}
                            title={`Inspect ${u.username}'s DP`}
                            ariaLabel={`Inspect ${u.username}'s DP`}
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewUserDp({
                                username: u.username,
                                email: u.email,
                                uniqueId: u.uniqueId || '',
                                isOnline: Boolean(u.isOnline),
                                lastSeen: u.lastSeen || null,
                                isAdmin: Boolean(u.isAdmin),
                                dpUrl: u.profilePicture || ''
                              })
                            }
                            className="font-medium text-gray-800 dark:text-slate-100 hover:text-blue-600 dark:hover:text-blue-400 transition text-left"
                            title={`Inspect ${u.username}'s DP`}
                          >
                            {u.username}
                          </button>
                        </div>
                      </td>
                      <td className="px-6 py-4">
                        {u.uniqueId ? (
                          <div className="inline-flex items-center gap-1.5">
                            <span className="font-mono text-xs font-bold px-2.5 py-1 rounded-lg bg-blue-50 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800">
                              {u.uniqueId}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleCopyUserUniqueId(u.uniqueId)}
                              className="text-xs px-1.5 py-1 rounded bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-600 dark:text-slate-300 transition"
                              title={`Copy ${u.uniqueId}`}
                              aria-label={`Copy ${u.username}'s Unique ID`}
                            >
                              {copiedUserUniqueId === u.uniqueId ? '✓' : '📋'}
                            </button>
                          </div>
                        ) : (
                          <span className="text-xs text-gray-400 dark:text-slate-500">—</span>
                        )}
                      </td>
                      <td className="px-6 py-4 text-gray-600 dark:text-slate-300 text-sm">{u.email}</td>
                      <td className="px-6 py-4">
                        <span
                          className={`px-3 py-1 rounded-full text-xs font-semibold ${
                            u.isOnline
                              ? 'bg-green-100 dark:bg-green-950/70 text-green-700 dark:text-green-300'
                              : 'bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-slate-300'
                          }`}
                        >
                          {u.isOnline ? '🟢 Online' : '⚫ Offline'}
                        </span>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap" title={formatExactLastSeen(u.lastSeen)}>
                        {u.isOnline ? (
                          <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                            Active now
                          </span>
                        ) : (
                          <div>
                            <p className="text-xs font-semibold text-gray-800 dark:text-slate-200">
                              {formatRelativeLastSeen(u.lastSeen, presenceNowMs)}
                            </p>
                            {u.lastSeen && (
                              <p className="text-[11px] text-gray-500 dark:text-slate-400 mt-0.5">
                                {formatExactLastSeen(u.lastSeen)}
                              </p>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-6 py-4">
                        <span
                          className={`px-3 py-1 rounded-full text-xs font-semibold ${
                            u.isAdmin
                              ? 'bg-purple-100 dark:bg-purple-950/70 text-purple-700 dark:text-purple-300'
                              : 'bg-blue-100 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300'
                          }`}
                        >
                          {u.isAdmin ? '👑 Admin' : 'user'}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-gray-600 dark:text-slate-400 text-sm">
                        {new Date(u.createdAt).toLocaleDateString()}
                      </td>
                      <td className="px-6 py-4 space-x-2">
                        {!u.isAdmin ? (
                          <button
                            onClick={() => handleMakeAdmin(u._id, u.username)}
                            className="px-3 py-1 bg-purple-100 dark:bg-purple-950/70 hover:bg-purple-200 dark:hover:bg-purple-900/70 text-purple-700 dark:text-purple-300 rounded text-xs font-semibold transition"
                          >
                            Make Admin
                          </button>
                        ) : u._id !== user._id ? (
                          <button
                            onClick={() => handleRemoveAdmin(u._id, u.username)}
                            className="px-3 py-1 bg-orange-100 dark:bg-orange-950/70 hover:bg-orange-200 dark:hover:bg-orange-900/70 text-orange-700 dark:text-orange-300 rounded text-xs font-semibold transition"
                          >
                            Remove Admin
                          </button>
                        ) : (
                          <span className="text-xs text-gray-500 dark:text-slate-400">You</span>
                        )}
                        {u._id !== user._id && (
                          <button
                            onClick={() => handleDeleteUser(u._id, u.username)}
                            className="px-3 py-1 bg-red-100 dark:bg-red-950/70 hover:bg-red-200 dark:hover:bg-red-900/70 text-red-700 dark:text-red-300 rounded text-xs font-semibold transition"
                          >
                            Delete
                          </button>
                        )}
                      </td>
                    </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Rooms Tab */}
        {activeTab === 'rooms' && (
          <div className="bg-white dark:bg-slate-900 border border-transparent dark:border-slate-800 rounded-2xl shadow-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gradient-to-r from-blue-50 to-purple-50 dark:from-slate-800 dark:to-slate-900 border-b border-gray-200 dark:border-slate-800">
                  <tr>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Room Name</th>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Owner</th>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Members</th>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Type</th>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Created</th>
                    <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200 dark:divide-slate-800">
                  {rooms.map((r) => {
                    const dmNames = Array.isArray(r.dmParticipants) && r.dmParticipants.length === 2
                      ? `${r.dmParticipants[0]?.username || 'User'} ↔ ${r.dmParticipants[1]?.username || 'User'}`
                      : r.name;
                    return (
                    <tr key={r._id} className="hover:bg-gray-50 dark:hover:bg-slate-800/60 transition">
                      <td className="px-6 py-4 font-medium text-gray-800 dark:text-slate-100">
                        {r.isDM ? `💬 DM: ${dmNames}` : `#${r.name}`}
                      </td>
                      <td className="px-6 py-4 text-gray-600 dark:text-slate-300 text-sm">
                        {r.isDM ? '1v1 Friends' : (r.owner?.username || 'Unknown')}
                      </td>
                      <td className="px-6 py-4">
                        <span className="px-3 py-1 rounded-full text-xs font-semibold bg-blue-100 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300">
                          {r.isDM ? `${r.dmParticipants?.length || 2} participants` : `${r.users.length} users`}
                        </span>
                      </td>
                      <td className="px-6 py-4">
                        <span
                          className={`px-3 py-1 rounded-full text-xs font-semibold ${
                            r.isDM
                              ? 'bg-sky-100 dark:bg-sky-950/70 text-sky-700 dark:text-sky-300'
                              : r.isPersonal
                              ? 'bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300'
                              : r.isPrivate
                                ? 'bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300'
                                : 'bg-green-100 dark:bg-green-950/70 text-green-700 dark:text-green-300'
                          }`}
                        >
                          {r.isDM ? '💬 1v1 DM' : r.isPersonal ? '🛡️ Personal' : r.isPrivate ? '🔒 Private' : '🌐 Public'}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-gray-600 dark:text-slate-400 text-sm">
                        {new Date(r.createdAt).toLocaleDateString()}
                      </td>
                      <td className="px-6 py-4 space-x-2">
                        <button
                          onClick={() => navigate(`/chat/${r._id}`)}
                          className="px-3 py-1 bg-blue-100 dark:bg-blue-950/70 hover:bg-blue-200 dark:hover:bg-blue-900/70 text-blue-700 dark:text-blue-300 rounded text-xs font-semibold transition"
                        >
                          View
                        </button>
                        <button
                          onClick={() => handleDeleteRoom(r._id, r.isDM ? `DM ${dmNames}` : r.name)}
                          className="px-3 py-1 bg-red-100 dark:bg-red-950/70 hover:bg-red-200 dark:hover:bg-red-900/70 text-red-700 dark:text-red-300 rounded text-xs font-semibold transition"
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Moderation Tab */}
        {activeTab === 'moderation' && (
          <div className="space-y-8">
            {/* Stats Cards */}
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div className="bg-white dark:bg-slate-900 rounded-lg shadow-md p-6 border-l-4 border-red-500">
                <div className="text-3xl font-bold text-red-600 dark:text-red-400">{moderationStats.totalFlaggedMessages || 0}</div>
                <div className="text-sm text-gray-600 dark:text-slate-400 mt-1">Total Flagged Messages</div>
              </div>
              <div className="bg-white dark:bg-slate-900 rounded-lg shadow-md p-6 border-l-4 border-orange-500">
                <div className="text-3xl font-bold text-orange-600 dark:text-orange-400">{moderationStats.flaggedToday || 0}</div>
                <div className="text-sm text-gray-600 dark:text-slate-400 mt-1">Flagged Today</div>
              </div>
              <div className="bg-white dark:bg-slate-900 rounded-lg shadow-md p-6 border-l-4 border-yellow-500">
                <div className="text-3xl font-bold text-yellow-600 dark:text-yellow-400">{moderationStats.totalActiveBans || 0}</div>
                <div className="text-sm text-gray-600 dark:text-slate-400 mt-1">Active IP Bans</div>
              </div>
              <div className="bg-white dark:bg-slate-900 rounded-lg shadow-md p-6 border-l-4 border-blue-500">
                <div className="text-3xl font-bold text-blue-600 dark:text-blue-400">{bannedIPs.length}</div>
                <div className="text-sm text-gray-600 dark:text-slate-400 mt-1">Total Bans</div>
              </div>
            </div>

            {/* Banned IPs Section */}
            <div className="bg-white dark:bg-slate-900 border border-transparent dark:border-slate-800 rounded-2xl shadow-lg overflow-hidden">
              <div className="bg-gradient-to-r from-red-50 to-orange-50 dark:from-red-950/60 dark:to-orange-950/50 border-b border-gray-200 dark:border-slate-800 px-6 py-4">
                <h2 className="text-xl font-bold text-red-700 dark:text-red-300">🚫 Banned IP Addresses</h2>
              </div>
              <div className="overflow-x-auto">
                {bannedIPs.length > 0 ? (
                  <table className="w-full">
                    <thead className="bg-gray-50 dark:bg-slate-800 border-b border-gray-200 dark:border-slate-700">
                      <tr>
                        <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">IP Address</th>
                        <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Username</th>
                        <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Reason</th>
                        <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Banned Date</th>
                        <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Violations</th>
                        <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Status</th>
                        <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200 dark:divide-slate-800">
                      {bannedIPs.map((ban) => (
                        <tr key={ban._id || ban.ipAddress} className="hover:bg-gray-50 dark:hover:bg-slate-800/60 transition">
                          <td className="px-6 py-4">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-gray-800 dark:text-slate-100 font-medium whitespace-nowrap">{ban.ipAddress}</span>
                              <button
                                onClick={() => handleCopyIP(ban.ipAddress)}
                                className="px-2 py-1 bg-blue-100 dark:bg-blue-950/70 hover:bg-blue-200 dark:hover:bg-blue-900/70 text-blue-700 dark:text-blue-300 rounded text-xs font-semibold transition"
                                title="Copy IP address"
                              >
                                📋
                              </button>
                            </div>
                          </td>
                          <td className="px-6 py-4 text-gray-600 dark:text-slate-300 text-sm">{ban.username || 'Unknown'}</td>
                          <td className="px-6 py-4">
                            <span className="px-3 py-1 rounded-full text-xs font-semibold bg-orange-100 dark:bg-orange-950/70 text-orange-700 dark:text-orange-300">
                              {ban.reason}
                            </span>
                          </td>
                          <td className="px-6 py-4 text-gray-600 dark:text-slate-400 text-sm">
                            {new Date(ban.bannedAt).toLocaleDateString()}
                          </td>
                          <td className="px-6 py-4 text-center">
                            <span className="inline-flex items-center justify-center w-8 h-8 bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300 rounded-full font-bold text-sm">
                              {ban.violationCount || 1}
                            </span>
                          </td>
                          <td className="px-6 py-4">
                            <span
                              className={`px-3 py-1 rounded-full text-xs font-semibold ${
                                ban.isActive
                                  ? 'bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300'
                                  : 'bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-slate-300'
                              }`}
                            >
                              {ban.isActive ? '🔴 Active' : '⚪ Inactive'}
                            </span>
                          </td>
                          <td className="px-6 py-4">
                            {ban.isActive && (
                              <button
                                onClick={() => handleUnbanIP(ban.ipAddress)}
                                className="px-3 py-1 bg-green-100 dark:bg-green-950/70 hover:bg-green-200 dark:hover:bg-green-900/70 text-green-700 dark:text-green-300 rounded text-xs font-semibold transition"
                              >
                                Unban
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <div className="p-8 text-center text-gray-500 dark:text-slate-400">
                    <p>✅ No banned IPs. Your chat is safe!</p>
                  </div>
                )}
              </div>
            </div>

            {/* Flagged Messages Table */}
            <div className="bg-white dark:bg-slate-900 border border-transparent dark:border-slate-800 rounded-2xl shadow-lg overflow-hidden">
              <div className="bg-gradient-to-r from-yellow-50 to-orange-50 dark:from-amber-950/50 dark:to-orange-950/50 border-b border-gray-200 dark:border-slate-800 px-6 py-4">
                <h2 className="text-xl font-bold text-yellow-700 dark:text-amber-300">⚠️ Flagged Messages (Showing IP Addresses for Instant Ban)</h2>
                <p className="text-xs text-gray-600 dark:text-slate-400 mt-1">Abuse detected - IP addresses visible immediately for quick action</p>
              </div>
              {flaggedMessages && flaggedMessages.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead className="bg-gray-50 dark:bg-slate-800 border-b border-gray-200 dark:border-slate-700">
                      <tr>
                        <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">IP Address</th>
                        <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Username</th>
                        <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Message</th>
                        <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Bad Words</th>
                        <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Room</th>
                        <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Date</th>
                        <th className="px-6 py-4 text-left text-sm font-semibold text-gray-700 dark:text-slate-200">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200 dark:divide-slate-800">
                      {flaggedMessages.map((msg) => (
                        <tr key={msg._id} className="hover:bg-yellow-50 dark:hover:bg-slate-800/60 transition">
                          <td className="px-6 py-4">
                            <div className="flex items-center gap-2">
                              <span className="inline-block px-3 py-2 bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300 rounded font-mono font-bold text-sm border border-red-300 dark:border-red-800 whitespace-nowrap">
                                {msg.ipAddress || 'N/A'}
                              </span>
                              {msg.ipAddress && (
                                <button
                                  onClick={() => handleCopyIP(msg.ipAddress)}
                                  className="px-2 py-1 bg-blue-100 dark:bg-blue-950/70 hover:bg-blue-200 dark:hover:bg-blue-900/70 text-blue-700 dark:text-blue-300 rounded text-xs font-semibold transition"
                                  title="Copy IP address"
                                >
                                  📋
                                </button>
                              )}
                            </div>
                          </td>
                          <td className="px-6 py-4 font-medium text-gray-800 dark:text-slate-100">{msg.senderUsername || 'Unknown'}</td>
                          <td className="px-6 py-4 text-gray-700 dark:text-slate-300 text-sm max-w-xs truncate italic">"{msg.content}"</td>
                          <td className="px-6 py-4">
                            <div className="flex flex-wrap gap-1">
                              {msg.flaggedWords && msg.flaggedWords.length > 0 ? (
                                msg.flaggedWords.map((word, i) => (
                                  <span key={i} className="text-xs bg-red-200 dark:bg-red-900/70 text-red-800 dark:text-red-200 px-2 py-1 rounded font-semibold">
                                    {word}
                                  </span>
                                ))
                              ) : (
                                <span className="text-xs text-gray-500 dark:text-slate-400">-</span>
                              )}
                            </div>
                          </td>
                          <td className="px-6 py-4 text-gray-600 dark:text-slate-300 text-sm">
                            {msg.room?.name ? `#${msg.room.name}` : 'Unknown'}
                          </td>
                          <td className="px-6 py-4 text-gray-600 dark:text-slate-400 text-sm">
                            {new Date(msg.createdAt).toLocaleDateString()}
                          </td>
                          <td className="px-6 py-4">
                            <button
                              onClick={() => handleBanIP(msg.ipAddress, 'Profanity violation')}
                              className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded text-xs font-bold transition shadow hover:shadow-md"
                              title="Ban this IP address immediately"
                            >
                              Ban IP
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="p-8 text-center text-gray-500 dark:text-slate-400">
                  <p>✅ No flagged messages. Great job keeping chat clean!</p>
                </div>
              )}
            </div>

            {/* Recent Flagged Messages */}
            {moderationStats.recentFlaggedMessages && moderationStats.recentFlaggedMessages.length > 0 && (
              <div className="bg-white dark:bg-slate-900 border border-transparent dark:border-slate-800 rounded-2xl shadow-lg overflow-hidden">
                <div className="bg-gradient-to-r from-yellow-50 to-orange-50 dark:from-amber-950/50 dark:to-orange-950/50 border-b border-gray-200 dark:border-slate-800 px-6 py-4">
                  <h2 className="text-xl font-bold text-yellow-700 dark:text-amber-300">⚠️ Recent Flagged Messages</h2>
                </div>
                <div className="space-y-4 p-6">
                  {moderationStats.recentFlaggedMessages.map((msg, idx) => (
                    <div key={idx} className="border border-yellow-200 dark:border-amber-800 rounded-lg p-4 bg-yellow-50 dark:bg-amber-950/30">
                      <div className="flex justify-between items-start mb-2">
                        <div className="font-semibold text-gray-800 dark:text-slate-100">{msg.sender?.username || 'Unknown'}</div>
                        <span className="text-xs text-gray-500 dark:text-slate-400">
                          {new Date(msg.createdAt).toLocaleDateString()}
                        </span>
                      </div>
                      <div className="text-sm text-gray-700 dark:text-slate-300 mb-3 italic">"{msg.content}"</div>
                      {msg.flaggedWords && msg.flaggedWords.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {msg.flaggedWords.map((word, i) => (
                            <span key={i} className="text-xs bg-red-200 dark:bg-red-900/70 text-red-800 dark:text-red-200 px-2 py-1 rounded">
                              {word}
                            </span>
                          ))}
                        </div>
                      )}
                      <div className="mt-3 flex gap-2">
                        {msg.sender && (
                          <button
                            onClick={() => handleBanIP(msg.ipAddress, 'Flagged message content')}
                            className="text-xs bg-red-100 dark:bg-red-950/70 hover:bg-red-200 dark:hover:bg-red-900/70 text-red-700 dark:text-red-300 px-3 py-1 rounded font-semibold transition"
                          >
                            Ban IP
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Admin-Only Call Recordings Archive Tab */}
        {activeTab === 'recordings' && (
          <div className="bg-white dark:bg-slate-900 border border-transparent dark:border-slate-800 rounded-2xl shadow-lg overflow-hidden">
            <div className="px-4 sm:px-6 py-4 border-b border-gray-200 dark:border-slate-800 flex items-center justify-between gap-3 flex-wrap bg-gray-50/70 dark:bg-slate-900">
              <div className="relative flex-1 min-w-[240px] max-w-md">
                <input
                  type="text"
                  value={recordingSearchQuery}
                  onChange={(e) => setRecordingSearchQuery(e.target.value)}
                  placeholder="🔍 Search calls by username, Unique ID (CH-...), or Call ID"
                  aria-label="Search call recordings"
                  className="w-full pl-3.5 pr-9 py-2 rounded-xl border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm text-gray-900 dark:text-slate-100 placeholder-gray-400 dark:placeholder-slate-500 focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 dark:focus:ring-emerald-500/40 transition"
                />
                {recordingSearchQuery && (
                  <button
                    type="button"
                    onClick={() => setRecordingSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700 dark:hover:text-slate-200 text-sm font-bold px-1"
                    aria-label="Clear recording search"
                  >
                    ✕
                  </button>
                )}
              </div>
              <p className="text-xs sm:text-sm font-medium text-gray-500 dark:text-slate-400">
                🛡️ Admin-only archive · {filteredRecordings.length} recording{filteredRecordings.length === 1 ? '' : 's'}
              </p>
            </div>

            {filteredRecordings.length === 0 ? (
              <div className="p-10 text-center text-gray-500 dark:text-slate-400 text-sm">
                <p className="text-4xl mb-2">🎙️</p>
                <p className="font-semibold text-gray-700 dark:text-slate-200">
                  {recordingSearchQuery.trim() ? 'No matching call recordings' : 'No call recordings saved yet'}
                </p>
                <p className="text-xs mt-1">
                  Completed disclosed 1v1 DM voice calls will appear here for admin review.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-gray-200 dark:divide-slate-800">
                {filteredRecordings.map((rec) => {
                  const audioUrl = recordingAudioUrls[rec._id];
                  const isLoadingAudio = loadingRecordingAudioId === rec._id;
                  const audioErr = recordingAudioError[rec._id];
                  return (
                    <div key={rec._id} className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-gray-50 dark:hover:bg-slate-800/40 transition">
                      <div className="flex items-start sm:items-center gap-3 min-w-0">
                        <div className="flex -space-x-2 flex-shrink-0">
                          <UserAvatar
                            src={rec.caller?.profilePicture}
                            alt={rec.caller?.username || 'Caller'}
                            imgClassName="w-10 h-10 rounded-full object-cover border-2 border-white dark:border-slate-900 shadow"
                            fallbackClassName="w-10 h-10 border-2 border-white dark:border-slate-900 shadow"
                            clickableFallback={false}
                          />
                          <UserAvatar
                            src={rec.recipient?.profilePicture}
                            alt={rec.recipient?.username || 'Recipient'}
                            imgClassName="w-10 h-10 rounded-full object-cover border-2 border-white dark:border-slate-900 shadow"
                            fallbackClassName="w-10 h-10 border-2 border-white dark:border-slate-900 shadow"
                            clickableFallback={false}
                          />
                        </div>
                        <div className="min-w-0">
                          <p className="font-semibold text-gray-900 dark:text-slate-100 text-sm sm:text-base truncate">
                            @{rec.caller?.username || 'Unknown'} ↔ @{rec.recipient?.username || 'Unknown'}
                          </p>
                          <div className="flex flex-wrap items-center gap-2 mt-0.5 text-xs text-gray-500 dark:text-slate-400">
                            {rec.caller?.uniqueId && <span className="font-mono text-blue-600 dark:text-blue-400">{rec.caller.uniqueId}</span>}
                            {rec.caller?.uniqueId && rec.recipient?.uniqueId && <span>·</span>}
                            {rec.recipient?.uniqueId && <span className="font-mono text-blue-600 dark:text-blue-400">{rec.recipient.uniqueId}</span>}
                            <span>·</span>
                            <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                              ⏱ {formatCallTimer(rec.durationSec)}
                            </span>
                            <span>·</span>
                            <span>{formatRecordingSize(rec.sizeBytes)}</span>
                            <span>·</span>
                            <span>{formatExactLastSeen(rec.createdAt)}</span>
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5 flex-shrink-0">
                        {audioUrl ? (
                          <div className="flex items-center gap-2 flex-wrap">
                            <AdminCallAudioPlayer
                              src={audioUrl}
                              initialDurationSec={recordingDecodedDurations[rec._id] || rec.durationSec || 0}
                            />
                            <a
                              href={audioUrl}
                              download={`call-${rec.caller?.username || 'caller'}-${rec.recipient?.username || 'peer'}-${rec.callId}.${rec.mimeType?.includes('mp4') || rec.mimeType?.includes('m4a') ? 'm4a' : rec.mimeType?.includes('ogg') ? 'ogg' : 'webm'}`}
                              className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-gray-700 dark:text-slate-200 text-xs font-semibold transition"
                            >
                              ⬇ Download
                            </a>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleLoadRecordingAudio(rec)}
                            disabled={isLoadingAudio}
                            className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold shadow-sm transition"
                          >
                            {isLoadingAudio ? 'Loading...' : '▶ Play Recording'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDeleteRecording(rec._id)}
                          className="px-3 py-2 rounded-lg bg-red-500 hover:bg-red-600 text-white text-xs font-semibold transition"
                        >
                          🗑️ Delete
                        </button>
                        {audioErr && (
                          <span className="text-xs text-red-600 dark:text-red-400 w-full">{audioErr}</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </main>

      {/* Admin Full-Size User DP Modal */}
      {previewUserDp && (
        <div
          className="fixed inset-0 bg-black/75 flex items-center justify-center z-50 p-4"
          onClick={() => setPreviewUserDp(null)}
        >
          <div
            className="bg-white dark:bg-slate-900 border border-transparent dark:border-slate-700 rounded-2xl shadow-2xl max-w-sm w-full overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-slate-800 bg-gradient-to-r from-blue-50 to-purple-50 dark:from-slate-800 dark:to-slate-900">
              <div className="min-w-0">
                <p className="font-bold text-gray-800 dark:text-slate-100 truncate">
                  {previewUserDp.username} {previewUserDp.isAdmin ? '👑' : ''}
                </p>
                {previewUserDp.uniqueId && (
                  <p className="font-mono text-xs font-bold text-blue-600 dark:text-blue-400 mt-0.5">
                    {previewUserDp.uniqueId}
                  </p>
                )}
                {previewUserDp.email && (
                  <p className="text-xs text-gray-500 dark:text-slate-400 truncate">{previewUserDp.email}</p>
                )}
                <p className="text-[11px] text-gray-500 dark:text-slate-400 mt-0.5">
                  {previewUserDp.isOnline
                    ? '🟢 Online now'
                    : previewUserDp.lastSeen
                      ? `⚫ Last seen ${formatRelativeLastSeen(previewUserDp.lastSeen, presenceNowMs)}`
                      : '⚫ Last seen not recorded'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewUserDp(null)}
                className="text-gray-500 dark:text-slate-400 hover:text-gray-800 dark:hover:text-white rounded-lg px-2 py-1 transition font-bold"
                aria-label="Close user DP preview"
              >
                ✕
              </button>
            </div>
            <div className="p-6 flex flex-col items-center justify-center bg-gray-50 dark:bg-slate-950">
              <UserAvatar
                src={previewUserDp.dpUrl}
                alt={previewUserDp.username}
                imgClassName="max-h-80 w-full object-contain rounded-xl shadow-md bg-white dark:bg-slate-900"
                fallbackClassName="w-36 h-36 shadow-lg"
                iconClassName="w-20 h-20"
              />
              {!sanitizeAvatarUrl(previewUserDp.dpUrl) && (
                <p className="text-xs text-gray-500 dark:text-slate-400 mt-4">No profile photo uploaded yet</p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Admin;
