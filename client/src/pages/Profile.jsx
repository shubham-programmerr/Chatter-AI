import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import axios from 'axios';
import { UserAvatar } from '../components/Common/DemoPersonAvatar';
import ThemeToggleButton from '../components/Common/ThemeToggleButton';
import { sanitizeAvatarUrl } from '../utils/avatar';

const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:5000/api').replace('localhost', window.location.hostname !== 'localhost' ? window.location.hostname : 'localhost');

const compressImageToDataUrl = (file, maxSize = 400, quality = 0.8) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => resolve(reader.result);
      img.onload = () => {
        const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(reader.result);
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });

const Profile = () => {
  const { user, token, logout, updateUser } = useAuth();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [profilePic, setProfilePic] = useState(null);
  const [previewPic, setPreviewPic] = useState('');
  const [myUniqueId, setMyUniqueId] = useState(() => user?.uniqueId || '');
  const [copiedId, setCopiedId] = useState(false);
  const [friendIdQuery, setFriendIdQuery] = useState('');
  const [searchingFriend, setSearchingFriend] = useState(false);
  const [friendSearchError, setFriendSearchError] = useState('');
  const [friendSearchResult, setFriendSearchResult] = useState(null);
  const [friendActionBusy, setFriendActionBusy] = useState(false);
  const [friendActionMessage, setFriendActionMessage] = useState('');
  const copyTimerRef = useRef(null);
  const [formData, setFormData] = useState({
    username: '',
    email: '',
    phone: '',
    dob: ''
  });

  // Fetch profile data on mount
  useEffect(() => {
    fetchProfile();
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchProfile = async () => {
    try {
      const res = await axios.get(`${API_URL}/profile`, {
        headers: { Authorization: `Bearer ${token}` }
      });

      const resolvedUniqueId = res.data.uniqueId || '';
      setMyUniqueId(resolvedUniqueId);
      if (resolvedUniqueId && resolvedUniqueId !== user?.uniqueId) {
        updateUser({ uniqueId: resolvedUniqueId });
      }

      setFormData({
        username: res.data.username,
        email: res.data.email,
        phone: res.data.phone || '',
        dob: res.data.dob ? res.data.dob.split('T')[0] : ''
      });
      
      setPreviewPic(sanitizeAvatarUrl(res.data.profilePicture) || '');
      setLoading(false);
    } catch (err) {
      console.error('Failed to fetch profile:', err);
      setError('Failed to load profile');
      setLoading(false);
    }
  };

  const handleCopyUniqueId = async () => {
    if (!myUniqueId) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(myUniqueId);
      } else {
        const tmp = document.createElement('textarea');
        tmp.value = myUniqueId;
        tmp.setAttribute('readonly', '');
        tmp.style.position = 'absolute';
        tmp.style.left = '-9999px';
        document.body.appendChild(tmp);
        tmp.select();
        document.execCommand('copy');
        document.body.removeChild(tmp);
      }
      setCopiedId(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedId(false), 2000);
    } catch {
      setFriendSearchError('Unable to copy automatically — please copy your ID manually.');
    }
  };

  const handleSearchByUniqueId = async (e) => {
    e.preventDefault();
    const trimmed = friendIdQuery.trim();
    if (!trimmed) {
      setFriendSearchError('Enter a Unique ID (e.g. CH-7K9P2M).');
      setFriendSearchResult(null);
      return;
    }

    setSearchingFriend(true);
    setFriendSearchError('');
    setFriendActionMessage('');
    try {
      const res = await axios.get(`${API_URL}/friends/search`, {
        params: { uniqueId: trimmed },
        headers: { Authorization: `Bearer ${token}` }
      });
      setFriendSearchResult(res.data);
    } catch (err) {
      setFriendSearchResult(null);
      setFriendSearchError(err.response?.data?.error || 'Could not find a user with that Unique ID.');
    } finally {
      setSearchingFriend(false);
    }
  };

  const handleSendFriendRequestById = async () => {
    const targetUniqueId = friendSearchResult?.user?.uniqueId;
    if (!targetUniqueId || friendActionBusy) return;

    setFriendActionBusy(true);
    setFriendSearchError('');
    setFriendActionMessage('');
    try {
      const res = await axios.post(
        `${API_URL}/friends/request`,
        { uniqueId: targetUniqueId },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const nextStatus = res.data?.status || 'outgoing';
      setFriendSearchResult((prev) =>
        prev
          ? {
              ...prev,
              relationship: {
                ...prev.relationship,
                status: nextStatus,
                requestId: res.data?.requestId || prev.relationship?.requestId || null,
                dmRoomId: res.data?.dmRoomId || prev.relationship?.dmRoomId || null
              }
            }
          : prev
      );
      setFriendActionMessage(res.data?.message || 'Friend request sent!');
    } catch (err) {
      setFriendSearchError(err.response?.data?.error || 'Failed to send friend request.');
    } finally {
      setFriendActionBusy(false);
    }
  };

  const handleRespondToFoundRequest = async (action) => {
    const requestId = friendSearchResult?.relationship?.requestId;
    if (!requestId || friendActionBusy) return;

    setFriendActionBusy(true);
    setFriendSearchError('');
    setFriendActionMessage('');
    try {
      const res = await axios.post(
        `${API_URL}/friends/requests/${requestId}/${action}`,
        {},
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setFriendSearchResult((prev) => {
        if (!prev) return prev;
        if (action === 'accept') {
          return {
            ...prev,
            relationship: {
              status: 'friends',
              requestId,
              dmRoomId: res.data?.dmRoomId || prev.relationship?.dmRoomId || null
            }
          };
        }
        return {
          ...prev,
          relationship: {
            status: 'none',
            requestId: null,
            dmRoomId: null
          }
        };
      });
      setFriendActionMessage(
        action === 'accept'
          ? `You are now friends with @${friendSearchResult.user.username}!`
          : 'Friend request removed.'
      );
    } catch (err) {
      setFriendSearchError(err.response?.data?.error || 'Failed to update friend request.');
    } finally {
      setFriendActionBusy(false);
    }
  };

  const handleOpenDmFromSearch = async () => {
    const targetUser = friendSearchResult?.user;
    if (!targetUser?._id || friendActionBusy) return;

    const existingDmId = friendSearchResult?.relationship?.dmRoomId;
    if (existingDmId) {
      navigate(`/chat/${existingDmId}`);
      return;
    }

    setFriendActionBusy(true);
    setFriendSearchError('');
    try {
      const res = await axios.post(
        `${API_URL}/friends/dm/${targetUser._id}`,
        {},
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (res.data?.roomId) {
        navigate(`/chat/${res.data.roomId}`);
      }
    } catch (err) {
      setFriendSearchError(err.response?.data?.error || 'Failed to open direct message.');
    } finally {
      setFriendActionBusy(false);
    }
  };

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setFormData(prev => ({
      ...prev,
      [name]: value
    }));
    setError('');
    setSuccess('');
  };

  const handleImageChange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    // Check file size (max 5MB)
    if (file.size > 5 * 1024 * 1024) {
      setError('Image size must be less than 5MB');
      return;
    }

    setError('');
    setProfilePic(file);

    try {
      const compressedDataUrl = await compressImageToDataUrl(file);
      setPreviewPic(compressedDataUrl);
    } catch {
      setError('Failed to process selected image');
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    setSuccess('');

    try {
      let profilePictureUrl = sanitizeAvatarUrl(previewPic) || '';

      // Upload compressed image if changed
      if (profilePic) {
        const formDataImg = new FormData();
        formDataImg.append('file', previewPic || profilePic);
        formDataImg.append('upload_preset', 'chatterai'); // Update with your Cloudinary preset

        try {
          const cloudRes = await axios.post(
            'https://api.cloudinary.com/v1_1/duhqpjvmu/image/upload',
            formDataImg
          );
          profilePictureUrl = cloudRes.data.secure_url;
        } catch (imgErr) {
          // If Cloudinary fails, use base64 (for local testing)
          console.log('Cloudinary upload skipped, using local image');
          profilePictureUrl = previewPic;
        }
      }

      // Update profile
      const res = await axios.put(
        `${API_URL}/profile`,
        {
          ...formData,
          profilePicture: profilePictureUrl
        },
        {
          headers: { Authorization: `Bearer ${token}` }
        }
      );

      const cleanDp = sanitizeAvatarUrl(res.data.profilePicture) || '';
      updateUser({
        username: res.data.username,
        email: res.data.email,
        avatar: '',
        profilePicture: cleanDp
      });
      setPreviewPic(cleanDp);
      setSuccess('Profile updated successfully! 🎉');
      console.log('✅ Profile updated:', res.data);
      setProfilePic(null);
    } catch (err) {
      const errorMsg = err.response?.data?.error || err.message || 'Failed to update profile';
      setError(errorMsg);
      console.error('Profile update error:', err);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="h-screen flex items-center justify-center bg-gradient-to-br from-blue-50 to-purple-50 dark:from-slate-950 dark:to-slate-900">
        <div className="text-center">
          <div className="mb-4 inline-block">
            <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-500"></div>
          </div>
          <p className="text-gray-600 dark:text-slate-300 font-medium">Loading profile...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 via-white to-purple-50 dark:from-slate-950 dark:via-slate-950 dark:to-slate-900">
      {/* Header */}
      <header className="bg-white dark:bg-slate-900 shadow-lg border-b border-gray-200 dark:border-slate-800">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 py-4 flex justify-between items-center gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="text-2xl sm:text-3xl flex-shrink-0">👤</div>
            <div className="min-w-0">
              <h1 className="text-2xl sm:text-3xl font-bold bg-gradient-to-r from-blue-600 to-purple-600 bg-clip-text text-transparent truncate">
                My Profile
              </h1>
              <p className="text-xs text-gray-500 dark:text-slate-400 font-medium hidden sm:block">Manage your Unique ID, friends & account info</p>
            </div>
          </div>
          <div className="flex items-center gap-2 sm:gap-2.5 flex-shrink-0">
            <ThemeToggleButton className="px-2.5 sm:px-3 py-2" showLabelOnDesktop />
            <button
              onClick={() => navigate('/')}
              className="bg-gray-500 hover:bg-gray-600 dark:bg-slate-700 dark:hover:bg-slate-600 text-white px-4 sm:px-5 py-2 rounded-lg transition font-medium shadow-md hover:shadow-lg text-sm sm:text-base"
            >
              ← Back
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-10 space-y-6">
        {/* Unique ID & Find Friend by ID Section */}
        <section className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-2xl shadow-lg p-5 sm:p-8 space-y-5">
          <div className="flex items-center justify-between gap-4 flex-wrap pb-5 border-b border-gray-200 dark:border-slate-800">
            <div>
              <h2 className="text-lg sm:text-xl font-bold text-gray-800 dark:text-slate-100 flex items-center gap-2">
                <span>🆔</span>
                <span>Your Unique ID</span>
              </h2>
              <p className="text-xs sm:text-sm text-gray-500 dark:text-slate-400 mt-1">
                Share this permanent ID so friends can find and add you directly.
              </p>
            </div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <span
                data-testid="my-unique-id"
                className="font-mono text-base sm:text-lg font-bold tracking-wider px-3.5 py-2 rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 select-all"
              >
                {myUniqueId || 'Generating...'}
              </span>
              <button
                type="button"
                disabled={!myUniqueId}
                onClick={handleCopyUniqueId}
                className={`px-4 py-2 rounded-xl text-sm font-semibold transition shadow-sm disabled:opacity-50 ${
                  copiedId
                    ? 'bg-emerald-600 text-white'
                    : 'bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-700 dark:text-slate-200 border border-gray-200 dark:border-slate-700'
                }`}
              >
                {copiedId ? '✓ Copied!' : '📋 Copy ID'}
              </button>
            </div>
          </div>

          <div>
            <h3 className="text-base sm:text-lg font-bold text-gray-800 dark:text-slate-100 mb-2 flex items-center gap-2">
              <span>🔍</span>
              <span>Add Friend by Unique ID</span>
            </h3>
            <form onSubmit={handleSearchByUniqueId} className="flex flex-col sm:flex-row gap-2.5">
              <input
                type="text"
                value={friendIdQuery}
                onChange={(e) => {
                  setFriendIdQuery(e.target.value.toUpperCase());
                  setFriendSearchError('');
                  setFriendActionMessage('');
                }}
                maxLength={16}
                placeholder="Enter friend ID (e.g. CH-7K9P2M)"
                aria-label="Search user by Unique ID"
                className="flex-1 px-4 py-2.5 border border-gray-300 dark:border-slate-700 rounded-xl bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-slate-100 placeholder-gray-400 dark:placeholder-slate-500 font-mono uppercase tracking-wider focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-200 dark:focus:ring-blue-500/40 transition"
              />
              <button
                type="submit"
                disabled={searchingFriend}
                className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-blue-500 to-indigo-600 hover:from-blue-600 hover:to-indigo-700 text-white text-sm font-semibold shadow-sm hover:shadow transition disabled:opacity-50 flex-shrink-0"
              >
                {searchingFriend ? 'Searching...' : '🔍 Search'}
              </button>
            </form>

            {friendSearchError && (
              <div className="mt-3 bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm">
                {friendSearchError}
              </div>
            )}

            {friendActionMessage && (
              <div className="mt-3 bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-medium">
                {friendActionMessage}
              </div>
            )}

            {friendSearchResult?.user && (
              <div className="mt-4 p-4 rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800/70 flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <div className="relative flex-shrink-0">
                    <UserAvatar
                      src={friendSearchResult.user.profilePicture}
                      alt={friendSearchResult.user.username}
                      imgClassName="w-11 h-11 rounded-full object-cover border-2 border-white dark:border-slate-700 shadow-sm"
                      fallbackClassName="w-11 h-11 border-2 border-white dark:border-slate-700 shadow-sm"
                    />
                    <span
                      className={`absolute bottom-0 right-0 w-3 h-3 rounded-full border-2 border-white dark:border-slate-900 ${
                        friendSearchResult.user.isOnline ? 'bg-green-500' : 'bg-gray-400 dark:bg-slate-600'
                      }`}
                    />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="font-bold text-gray-800 dark:text-slate-100 text-sm sm:text-base truncate">
                        @{friendSearchResult.user.username}
                      </p>
                      <span className="font-mono text-xs font-semibold px-2 py-0.5 rounded-md bg-blue-100 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300">
                        {friendSearchResult.user.uniqueId}
                      </span>
                    </div>
                    <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                      {friendSearchResult.user.isOnline ? '● Online' : 'Offline'}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-shrink-0">
                  {friendSearchResult.relationship?.status === 'self' && (
                    <span className="px-3 py-1.5 rounded-xl bg-gray-200 dark:bg-slate-700 text-gray-600 dark:text-slate-300 text-xs font-semibold">
                      This is you
                    </span>
                  )}
                  {friendSearchResult.relationship?.status === 'none' && (
                    <button
                      type="button"
                      disabled={friendActionBusy}
                      onClick={handleSendFriendRequestById}
                      className="px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 text-white text-xs sm:text-sm font-semibold shadow-sm transition disabled:opacity-50"
                    >
                      {friendActionBusy ? 'Sending...' : '➕ Add Friend'}
                    </button>
                  )}
                  {friendSearchResult.relationship?.status === 'outgoing' && (
                    <>
                      <span className="px-3 py-1.5 rounded-xl bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300 text-xs font-semibold">
                        ⏳ Request Sent
                      </span>
                      {friendSearchResult.relationship?.requestId && (
                        <button
                          type="button"
                          disabled={friendActionBusy}
                          onClick={() => handleRespondToFoundRequest('decline')}
                          className="px-3 py-1.5 rounded-xl bg-gray-200 dark:bg-slate-700 hover:bg-gray-300 dark:hover:bg-slate-600 text-gray-700 dark:text-slate-200 text-xs font-semibold transition disabled:opacity-50"
                        >
                          Cancel
                        </button>
                      )}
                    </>
                  )}
                  {friendSearchResult.relationship?.status === 'incoming' && (
                    <>
                      <button
                        type="button"
                        disabled={friendActionBusy}
                        onClick={() => handleRespondToFoundRequest('accept')}
                        className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-semibold shadow-sm transition disabled:opacity-50"
                      >
                        {friendActionBusy ? '...' : '✓ Accept Request'}
                      </button>
                      <button
                        type="button"
                        disabled={friendActionBusy}
                        onClick={() => handleRespondToFoundRequest('decline')}
                        className="px-3 py-2 rounded-xl bg-gray-200 dark:bg-slate-700 hover:bg-gray-300 dark:hover:bg-slate-600 text-gray-700 dark:text-slate-200 text-xs font-semibold transition disabled:opacity-50"
                      >
                        Decline
                      </button>
                    </>
                  )}
                  {friendSearchResult.relationship?.status === 'friends' && (
                    <>
                      <span className="px-3 py-1.5 rounded-xl bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 text-xs font-semibold">
                        ✓ Friends
                      </span>
                      <button
                        type="button"
                        disabled={friendActionBusy}
                        onClick={handleOpenDmFromSearch}
                        className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs sm:text-sm font-semibold shadow-sm transition disabled:opacity-50"
                      >
                        💬 Message
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        </section>

        {error && (
          <div className="bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 px-4 py-3 rounded-lg mb-6">
            {error}
          </div>
        )}

        {success && (
          <div className="bg-green-50 dark:bg-green-950/60 border border-green-200 dark:border-green-800 text-green-700 dark:text-green-300 px-4 py-3 rounded-lg mb-6">
            {success}
          </div>
        )}

        <form onSubmit={handleSubmit} className="bg-white dark:bg-slate-900 border border-transparent dark:border-slate-800 rounded-2xl shadow-lg p-8">
          {/* Profile Picture Section */}
          <div className="mb-8 pb-8 border-b border-gray-200 dark:border-slate-800">
            <h2 className="text-xl font-bold text-gray-800 dark:text-slate-100 mb-6">Profile Picture</h2>
            <div className="flex items-center gap-6">
              <div className="relative">
                <UserAvatar
                  src={previewPic}
                  alt="Profile"
                  imgClassName="w-32 h-32 rounded-full object-cover border-4 border-blue-200 dark:border-slate-700 shadow-lg"
                  fallbackClassName="w-32 h-32 border-4 border-blue-200 dark:border-slate-700 shadow-lg"
                  iconClassName="w-16 h-16"
                />
              </div>
              <div className="flex-1">
                <label className="block mb-3">
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleImageChange}
                    className="hidden"
                  />
                  <span className="inline-block bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-600 hover:to-blue-700 text-white px-6 py-3 rounded-lg cursor-pointer font-medium transition shadow-md hover:shadow-lg transform hover:scale-105 active:scale-95">
                    📸 Choose Image
                  </span>
                </label>
                <p className="text-sm text-gray-600 dark:text-slate-400">Max file size: 5MB (JPG, PNG, GIF)</p>
                {profilePic && (
                  <p className="text-sm text-blue-600 dark:text-blue-400 font-medium mt-2">✓ Image selected</p>
                )}
              </div>
            </div>
          </div>

          {/* Profile Information Section */}
          <div className="mb-8">
            <h2 className="text-xl font-bold text-gray-800 dark:text-slate-100 mb-6">Personal Information</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Username */}
              <div>
                <label className="block text-sm font-semibold text-gray-700 dark:text-slate-200 mb-2">Username</label>
                <input
                  type="text"
                  name="username"
                  value={formData.username}
                  onChange={handleInputChange}
                  className="w-full px-4 py-3 border border-gray-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 placeholder-gray-400 dark:placeholder-slate-500 focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-200 dark:focus:ring-blue-500/40 transition"
                  placeholder="Enter your username"
                />
              </div>

              {/* Email */}
              <div>
                <label className="block text-sm font-semibold text-gray-700 dark:text-slate-200 mb-2">Email</label>
                <input
                  type="email"
                  name="email"
                  value={formData.email}
                  onChange={handleInputChange}
                  className="w-full px-4 py-3 border border-gray-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 placeholder-gray-400 dark:placeholder-slate-500 focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-200 dark:focus:ring-blue-500/40 transition"
                  placeholder="Enter your email"
                />
              </div>

              {/* Phone */}
              <div>
                <label className="block text-sm font-semibold text-gray-700 dark:text-slate-200 mb-2">Phone</label>
                <input
                  type="tel"
                  name="phone"
                  value={formData.phone}
                  onChange={handleInputChange}
                  className="w-full px-4 py-3 border border-gray-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 placeholder-gray-400 dark:placeholder-slate-500 focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-200 dark:focus:ring-blue-500/40 transition"
                  placeholder="Enter your phone number"
                />
              </div>

              {/* Date of Birth */}
              <div>
                <label className="block text-sm font-semibold text-gray-700 dark:text-slate-200 mb-2">Date of Birth</label>
                <input
                  type="date"
                  name="dob"
                  value={formData.dob}
                  onChange={handleInputChange}
                  className="w-full px-4 py-3 border border-gray-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-200 dark:focus:ring-blue-500/40 transition"
                />
              </div>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex gap-4 justify-between items-center pt-8 border-t border-gray-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => {
                logout();
                navigate('/login');
              }}
              className="bg-red-500 hover:bg-red-600 text-white px-8 py-3 rounded-lg transition font-semibold shadow-md hover:shadow-lg transform hover:scale-105 active:scale-95"
            >
              🚪 Logout
            </button>
            <button
              type="submit"
              disabled={saving}
              className="bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-600 hover:to-blue-700 disabled:opacity-50 text-white px-8 py-3 rounded-lg transition font-semibold shadow-md hover:shadow-lg transform hover:scale-105 active:scale-95"
            >
              {saving ? '💾 Saving...' : '✅ Save Changes'}
            </button>
          </div>
        </form>
      </main>
    </div>
  );
};

export default Profile;
