import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { useAuth } from '../../context/AuthContext';
import { getCustomBranding } from '../../utils/customBranding';

const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:5000/api').replace('localhost', window.location.hostname !== 'localhost' ? window.location.hostname : 'localhost');

const RoomSettings = ({ room, token, onUpdate, onClose, navigate }) => {
  const { user } = useAuth();
  const canConfigurePersonal = getCustomBranding(user?.email).canCreatePersonalRoom || Boolean(room.isPersonal);
  // Get initial password from localStorage only (never from room.password which is hashed)
  const getInitialPassword = () => {
    const stored = localStorage.getItem(`room_password_${room._id}`);
    return stored || '';
  };

  const [formData, setFormData] = useState({
    name: room.name || '',
    description: room.description || '',
    isPrivate: room.isPrivate || false,
    isPersonal: room.isPersonal || false,
    roomPassword: getInitialPassword(),
    autoWelcome: Boolean(room.botConfig?.autoWelcome),
    welcomeMessage: room.botConfig?.welcomeMessage || '',
    autoReact: Boolean(room.botConfig?.autoReact),
    customPersona: room.botConfig?.customPersona || ''
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [savedPassword, setSavedPassword] = useState('');
  const [showSavedPassword, setShowSavedPassword] = useState(false);
  const [unkickingUserId, setUnkickingUserId] = useState('');

  const activeKickedUsers = Array.isArray(room?.kickedUsers)
    ? room.kickedUsers.filter((k) => k && k.expiresAt && new Date(k.expiresAt).getTime() > Date.now())
    : [];

  const handleUnkickUser = async (targetUserId) => {
    if (!targetUserId) return;
    setUnkickingUserId(String(targetUserId));
    setError('');
    try {
      const res = await axios.delete(`${API_URL}/rooms/${room._id}/kick/${targetUserId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      onUpdate({
        ...room,
        kickedUsers: res.data?.kickedUsers || []
      });
      setSuccess('✅ Member kick lifted early.');
    } catch (err) {
      setError(`❌ ${err.response?.data?.error || 'Failed to lift room kick'}`);
    } finally {
      setUnkickingUserId('');
    }
  };

  // Load password from localStorage when component mounts or room changes
  useEffect(() => {
    const stored = localStorage.getItem(`room_password_${room._id}`);
    if (stored) {
      setFormData(prev => ({
        ...prev,
        roomPassword: stored
      }));
    }
  }, [room._id]);

  const handleChange = (e) => {
    const { name, value, type, checked } = e.target;
    setFormData(prev => ({
      ...prev,
      [name]: type === 'checkbox' ? checked : value
    }));
  };

  const handleSaveSettings = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    const trimmedPassword = formData.roomPassword.trim();
    const effectivePrivate = formData.isPersonal ? true : formData.isPrivate;

    if (effectivePrivate && !formData.isPersonal && !room.passwordProtected && !trimmedPassword) {
      setError('❌ Private rooms require a password. Enter a password or switch the room to Public.');
      return;
    }

    setLoading(true);

    try {
      const updateData = {
        name: formData.name,
        description: formData.description,
        isPrivate: effectivePrivate,
        isPersonal: formData.isPersonal,
        botConfig: {
          autoWelcome: formData.autoWelcome,
          welcomeMessage: formData.welcomeMessage,
          autoReact: formData.autoReact,
          customPersona: formData.customPersona
        }
      };

      // Send updated password when provided; keep existing hashed password if omitted
      if (trimmedPassword) {
        updateData.password = trimmedPassword;
      }

      // If making room public, clear password
      if (!formData.isPrivate && room.isPrivate) {
        updateData.password = null;
        updateData.removePassword = true;
      }

      // Sync stored owner password hint cleanly
      if (!formData.isPrivate) {
        localStorage.removeItem(`room_password_${room._id}`);
      } else if (trimmedPassword) {
        localStorage.setItem(`room_password_${room._id}`, trimmedPassword);
      }

      const response = await axios.put(
        `${API_URL}/rooms/${room._id}`,
        updateData,
        {
          headers: { Authorization: `Bearer ${token}` }
        }
      );

      if (trimmedPassword && response.data.isPrivate) {
        onUpdate(response.data);
        setSavedPassword(trimmedPassword);
        setShowSavedPassword(true);
        localStorage.setItem(`room_password_${room._id}`, trimmedPassword);
        setTimeout(() => {
          onClose();
        }, 8000);
      } else {
        setSuccess('✅ Room settings updated successfully!');
        onUpdate(response.data);
        setTimeout(() => {
          onClose();
        }, 2000);
      }
    } catch (err) {
      const errorMsg = err.response?.data?.error || 'Failed to update room';
      setError(`❌ ${errorMsg}`);
      console.error('Settings update error:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteRoom = async () => {
    setLoading(true);
    try {
      await axios.delete(
        `${API_URL}/rooms/${room._id}`,
        {
          headers: { Authorization: `Bearer ${token}` }
        }
      );
      setSuccess('✅ Room deleted successfully!');
      setTimeout(() => {
        navigate('/');
      }, 1000);
    } catch (err) {
      const errorMsg = err.response?.data?.error || 'Failed to delete room';
      setError(`❌ ${errorMsg}`);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
      <div className="bg-white dark:bg-slate-900 border border-transparent dark:border-slate-700 rounded-2xl shadow-2xl max-w-md w-full max-h-dvh-modal overflow-y-auto">
        {/* Header */}
        <div className="sticky top-0 bg-gradient-to-r from-blue-500 to-purple-500 text-white p-6 flex items-center justify-between shadow-md">
          <div className="flex items-center gap-2">
            <span className="text-2xl">⚙️</span>
            <h2 className="text-xl font-bold">Room Settings</h2>
          </div>
          <button
            onClick={onClose}
            className="text-white hover:bg-white hover:bg-opacity-20 rounded-lg p-2 transition"
            title="Close settings"
          >
            ✕
          </button>
        </div>

        {/* Content */}
        <form onSubmit={handleSaveSettings} className="p-6 space-y-5">
          {/* Success Message */}
          {success && (
            <div className="bg-green-50 dark:bg-green-950/60 border-2 border-green-300 dark:border-green-800 rounded-lg p-4">
              <p className="text-green-700 dark:text-green-300 font-semibold text-sm mb-2">{success}</p>
            </div>
          )}

          {/* Password Display - Only after saving with password */}
          {showSavedPassword && savedPassword && (
            <div className="bg-gradient-to-r from-green-50 to-green-100 dark:from-green-950/60 dark:to-emerald-950/60 border-2 border-green-400 dark:border-green-800 rounded-lg p-4 shadow-lg">
              <p className="text-green-700 dark:text-green-300 font-bold text-base mb-3">✅ Room Password Saved!</p>
              <div className="bg-white dark:bg-slate-900 border-2 border-green-400 dark:border-green-700 rounded p-4">
                <p className="text-xs text-gray-600 dark:text-slate-300 mb-2 font-semibold">📝 YOUR ROOM PASSWORD:</p>
                <div className="flex items-center gap-2 mb-3">
                  <input
                    type="text"
                    value={savedPassword}
                    readOnly
                    className="flex-1 text-3xl font-mono font-bold text-green-600 dark:text-green-400 bg-green-50 dark:bg-slate-800 px-3 py-3 rounded border-2 border-green-300 dark:border-green-800 text-center"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(savedPassword);
                      alert('✅ Password copied to clipboard!');
                    }}
                    className="px-4 py-3 bg-green-500 hover:bg-green-600 text-white rounded font-semibold transition"
                    title="Copy password to clipboard"
                  >
                    📋 Copy
                  </button>
                </div>
                <p className="text-xs text-gray-600 dark:text-slate-300 font-semibold">💡 Share this password with users who want to join this room</p>
                <p className="text-xs text-gray-500 dark:text-slate-400 mt-2">Window closes automatically in 8 seconds...</p>
              </div>
            </div>
          )}

          {/* Error Message */}
          {error && (
            <div className="bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 px-4 py-3 rounded-lg text-sm">
              {error}
            </div>
          )}

          {/* Room Name */}
          <div>
            <label className="block text-sm font-semibold text-gray-700 dark:text-slate-200 mb-2">
              📝 Room Name
            </label>
            <input
              type="text"
              name="name"
              value={formData.name}
              onChange={handleChange}
              className="w-full border border-gray-300 dark:border-slate-700 rounded-lg px-4 py-3 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-slate-100"
              required
            />
          </div>

          {/* Description */}
          <div>
            <label className="block text-sm font-semibold text-gray-700 dark:text-slate-200 mb-2">
              📄 Description
            </label>
            <textarea
              name="description"
              value={formData.description}
              onChange={handleChange}
              placeholder="What's this room about?"
              className="w-full border border-gray-300 dark:border-slate-700 rounded-lg px-4 py-3 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition resize-none bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-slate-100 placeholder-gray-400 dark:placeholder-slate-500"
              rows="3"
            />
          </div>

          {/* Personal Room Toggle (restricted to authorized custom users or existing personal rooms) */}
          {canConfigurePersonal && (
            <div className="bg-gradient-to-r from-indigo-50 to-purple-50 dark:from-indigo-950/50 dark:to-purple-950/50 p-4 rounded-lg border border-indigo-200 dark:border-indigo-800">
              <label className="flex items-center gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  name="isPersonal"
                  checked={formData.isPersonal}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setFormData((prev) => ({
                      ...prev,
                      isPersonal: checked,
                      isPrivate: checked ? true : prev.isPrivate,
                      roomPassword: checked ? '' : prev.roomPassword
                    }));
                  }}
                  className="w-5 h-5 cursor-pointer accent-indigo-600"
                />
                <span className="flex items-center gap-2 text-sm font-semibold text-indigo-800 dark:text-indigo-300">
                  <span>🛡️</span>
                  <span>Personal Room (Strictly Only Me)</span>
                </span>
              </label>
              <p className="text-xs text-indigo-700 dark:text-indigo-300 mt-2 ml-8">
                Hidden from all other users — nobody else can see or enter this room
              </p>
            </div>
          )}

          {/* Privacy Toggle */}
          {!formData.isPersonal && (
            <div className="bg-gradient-to-r from-purple-50 to-pink-50 dark:from-purple-950/50 dark:to-pink-950/40 p-4 rounded-lg border border-purple-200 dark:border-purple-800">
              <label className="flex items-center gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  name="isPrivate"
                  checked={formData.isPrivate}
                  onChange={handleChange}
                  className="w-5 h-5 cursor-pointer accent-purple-600"
                />
                <span className="flex items-center gap-2 text-sm font-semibold text-gray-700 dark:text-slate-200">
                  <span>🔒</span>
                  <span>Make this room private</span>
                </span>
              </label>
              <p className="text-xs text-gray-600 dark:text-slate-400 mt-2 ml-8">
                Only room members can see and join this room
              </p>
            </div>
          )}

          {/* Password Field */}
          {formData.isPrivate && !formData.isPersonal && (
            <div className="bg-gradient-to-r from-blue-50 to-cyan-50 dark:from-blue-950/50 dark:to-cyan-950/40 p-4 rounded-lg border border-blue-200 dark:border-blue-800">
              <label className="block text-sm font-semibold text-gray-700 dark:text-slate-200 mb-2 flex items-center gap-2">
                <span>🔐</span>
                <span>{room.passwordProtected ? 'Room Password (Change Password)' : 'Room Password (Required)'}</span>
              </label>
              <input
                type="text"
                name="roomPassword"
                value={formData.roomPassword}
                onChange={handleChange}
                required={!room.passwordProtected}
                placeholder="Enter a PIN / password (e.g., 1234)"
                autoComplete="off"
                spellCheck="false"
                className="w-full border border-blue-300 dark:border-blue-700 rounded-lg px-4 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 text-sm font-semibold"
              />
              <p className="text-xs text-gray-600 dark:text-slate-400 mt-2">
                {room.passwordProtected
                  ? '💡 Leave blank to keep the existing password, or enter a new one. Uncheck "Make this room private" above to switch back to Public.'
                  : '🔑 Required for private rooms so invited members can enter via 🔐 Join.'}
              </p>
            </div>
          )}

          {/* Bot Powers Section */}
          <div className="bg-gradient-to-r from-indigo-50 to-purple-50 dark:from-indigo-950/50 dark:to-purple-950/50 p-4 rounded-lg border border-indigo-200 dark:border-indigo-800 space-y-3">
            <p className="text-sm font-bold text-indigo-800 dark:text-indigo-300 flex items-center gap-2">
              <span>🤖</span>
              <span>Rivo AI Room Powers</span>
            </p>
            <label className="flex items-center gap-3 cursor-pointer">
              <input
                type="checkbox"
                name="autoWelcome"
                checked={formData.autoWelcome}
                onChange={handleChange}
                className="w-4 h-4 cursor-pointer accent-indigo-600"
              />
              <span className="text-sm font-medium text-gray-700 dark:text-slate-200">
                👋 Auto-welcome new users when they join
              </span>
            </label>
            {formData.autoWelcome && (
              <input
                type="text"
                name="welcomeMessage"
                value={formData.welcomeMessage}
                onChange={handleChange}
                maxLength={200}
                placeholder="Optional custom welcome (use {username} or leave blank for AI)"
                className="w-full border border-indigo-200 dark:border-indigo-800 rounded-lg px-3 py-2 text-xs bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-400"
              />
            )}
            <label className="flex items-center gap-3 cursor-pointer">
              <input
                type="checkbox"
                name="autoReact"
                checked={formData.autoReact}
                onChange={handleChange}
                className="w-4 h-4 cursor-pointer accent-indigo-600"
              />
              <span className="text-sm font-medium text-gray-700 dark:text-slate-200">
                😊 Auto-react to chat messages with emojis
              </span>
            </label>
            <div>
              <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1">
                🎭 Bot Room Style / Persona (optional)
              </label>
              <input
                type="text"
                name="customPersona"
                value={formData.customPersona}
                onChange={handleChange}
                maxLength={200}
                placeholder="e.g., Reply in Hinglish, keep answers super funny"
                className="w-full border border-indigo-200 dark:border-indigo-800 rounded-lg px-3 py-2 text-xs bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-400"
              />
            </div>
          </div>

          {/* Room Info */}
          <div className="bg-gray-50 dark:bg-slate-800 p-4 rounded-lg border border-gray-200 dark:border-slate-700">
            <p className="text-xs font-semibold text-gray-600 dark:text-slate-400 mb-2">ℹ️ Room Info</p>
            <div className="space-y-1 text-xs text-gray-700 dark:text-slate-300">
              <p>👥 Members: <span className="font-semibold">{room.users?.length || 0}</span></p>
              <p>🔑 Owner: <span className="font-semibold">{room.owner?.username || 'Unknown'}</span></p>
              <p>📅 Created: <span className="font-semibold">{new Date(room.createdAt).toLocaleDateString()}</span></p>
              {formData.isPersonal ? (
                <p>🛡️ Status: <span className="font-semibold text-indigo-600 dark:text-indigo-400">Personal Room (Only Me)</span></p>
              ) : room.passwordProtected || formData.roomPassword.trim() ? (
                <p>🔐 Status: <span className="font-semibold text-blue-600 dark:text-blue-400">Password Protected (members enter password to join)</span></p>
              ) : formData.isPrivate ? (
                <p>🔐 Status: <span className="font-semibold text-amber-600 dark:text-amber-400">Password Required — set a password above to save</span></p>
              ) : null}
              {formData.isPrivate && formData.roomPassword && (
                <div className="mt-3 pt-3 border-t border-gray-300 dark:border-slate-700 bg-gradient-to-r from-green-50 to-green-100 dark:from-green-950/50 dark:to-emerald-950/50 p-3 rounded border border-green-300 dark:border-green-800">
                  <p className="text-xs font-bold text-green-800 dark:text-green-300 mb-2">🔐 Current Password:</p>
                  <div className="flex items-center gap-2">
                    <div className="flex-1 bg-white dark:bg-slate-900 border-2 border-green-400 dark:border-green-700 rounded px-3 py-2">
                      <p className="font-mono font-bold text-green-600 dark:text-green-400 text-base">{formData.roomPassword}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText(formData.roomPassword);
                        alert('✅ Password copied to clipboard!');
                      }}
                      className="px-3 py-2 bg-green-500 hover:bg-green-600 text-white rounded font-semibold transition text-sm whitespace-nowrap"
                      title="Copy password"
                    >
                      📋 Copy
                    </button>
                  </div>
                  <p className="text-xs text-green-700 dark:text-green-300 mt-2">💡 Share this password with others</p>
                </div>
              )}
            </div>
          </div>

          {/* Active 6-Hour Kicked Members */}
          {!formData.isPersonal && activeKickedUsers.length > 0 && (
            <div className="bg-amber-50 dark:bg-amber-950/40 p-4 rounded-lg border border-amber-200 dark:border-amber-800/70 space-y-2.5">
              <p className="text-xs font-bold text-amber-800 dark:text-amber-300 flex items-center justify-between">
                <span>🚫 Kicked Members (6h Block)</span>
                <span>{activeKickedUsers.length}</span>
              </p>
              <div className="space-y-2 max-h-40 overflow-y-auto">
                {activeKickedUsers.map((entry) => {
                  const uid = String(entry.userId || entry.user?._id || entry.user || '');
                  const minsLeft = Math.max(1, Math.ceil((new Date(entry.expiresAt).getTime() - Date.now()) / 60000));
                  const hrs = Math.floor(minsLeft / 60);
                  const mins = minsLeft % 60;
                  const timeText = hrs > 0 ? `${hrs}h ${mins}m left` : `${mins}m left`;
                  return (
                    <div
                      key={uid}
                      className="flex items-center justify-between gap-2 bg-white dark:bg-slate-900 border border-amber-200/80 dark:border-slate-700 rounded-lg px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-semibold text-gray-800 dark:text-slate-100 truncate">
                          @{entry.username || 'User'}
                        </p>
                        <p className="text-[11px] text-amber-700 dark:text-amber-400">{timeText}</p>
                      </div>
                      <button
                        type="button"
                        disabled={unkickingUserId === uid}
                        onClick={() => handleUnkickUser(uid)}
                        className="px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs transition disabled:opacity-50 flex-shrink-0"
                      >
                        {unkickingUserId === uid ? 'Lifting...' : 'Unkick'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Save Button */}
          <button
            type="submit"
            disabled={loading}
            className="w-full bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-600 hover:to-blue-700 text-white font-semibold py-3 rounded-lg transition shadow-md hover:shadow-lg disabled:opacity-50 transform hover:scale-105 active:scale-95"
          >
            {loading ? '💾 Saving...' : '💾 Save Changes'}
          </button>

          {/* Divider */}
          <div className="border-t border-gray-200 dark:border-slate-700 pt-5">
            <p className="text-xs font-semibold text-red-600 dark:text-red-400 mb-3">⚠️ Danger Zone</p>
            
            {!showDeleteConfirm ? (
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(true)}
                className="w-full bg-red-50 dark:bg-red-950/60 hover:bg-red-100 dark:hover:bg-red-900/60 text-red-700 dark:text-red-300 font-semibold py-2 rounded-lg border border-red-200 dark:border-red-900 transition"
              >
                🗑️ Delete Room
              </button>
            ) : (
              <div className="bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-900 rounded-lg p-3">
                <p className="text-sm font-semibold text-red-700 dark:text-red-300 mb-3">
                  Are you sure? This cannot be undone.
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowDeleteConfirm(false)}
                    className="flex-1 px-4 py-2 rounded-lg bg-gray-200 dark:bg-slate-700 hover:bg-gray-300 dark:hover:bg-slate-600 text-gray-700 dark:text-slate-200 transition font-medium text-sm"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleDeleteRoom}
                    disabled={loading}
                    className="flex-1 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white transition font-medium text-sm disabled:opacity-50"
                  >
                    {loading ? 'Deleting...' : 'Delete'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};

export default RoomSettings;
