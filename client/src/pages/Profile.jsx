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
  const [loading, setLoading] = useState(() => !user?.username);
  const [isEditing, setIsEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [profilePic, setProfilePic] = useState(null);
  const [previewPic, setPreviewPic] = useState(() => sanitizeAvatarUrl(user?.profilePicture) || '');
  const [myUniqueId, setMyUniqueId] = useState(() => user?.uniqueId || '');
  const [copiedId, setCopiedId] = useState(false);
  const copyTimerRef = useRef(null);
  const [savedSnapshot, setSavedSnapshot] = useState(() => ({
    username: user?.username || '',
    email: user?.email || '',
    phone: '',
    dob: '',
    profilePicture: sanitizeAvatarUrl(user?.profilePicture) || ''
  }));
  const [formData, setFormData] = useState(() => ({
    username: user?.username || '',
    email: user?.email || '',
    phone: '',
    dob: ''
  }));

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

      const cleanDp = sanitizeAvatarUrl(res.data.profilePicture) || '';
      const loadedForm = {
        username: res.data.username || '',
        email: res.data.email || '',
        phone: res.data.phone || '',
        dob: res.data.dob ? res.data.dob.split('T')[0] : ''
      };
      setFormData(loadedForm);
      setSavedSnapshot({ ...loadedForm, profilePicture: cleanDp });
      setPreviewPic(cleanDp);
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
      setError('Unable to copy Unique ID automatically — please copy it manually.');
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
      const nextSaved = {
        username: res.data.username || '',
        email: res.data.email || '',
        phone: res.data.phone || '',
        dob: res.data.dob ? res.data.dob.split('T')[0] : '',
        profilePicture: cleanDp
      };
      setSavedSnapshot(nextSaved);
      setFormData({
        username: nextSaved.username,
        email: nextSaved.email,
        phone: nextSaved.phone,
        dob: nextSaved.dob
      });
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
      setIsEditing(false);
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
              <p className="text-xs text-gray-500 dark:text-slate-400 font-medium hidden sm:block">
                {isEditing ? 'Edit your account details' : 'Your account card & Unique ID'}
              </p>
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
      <main className="max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-10">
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

        {!isEditing ? (
          <div className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-2xl shadow-lg overflow-hidden max-w-2xl mx-auto">
            <div className="h-24 sm:h-28 bg-gradient-to-r from-blue-500 via-indigo-500 to-purple-600" />
            <div className="px-6 sm:px-8 pb-8 -mt-14 sm:-mt-16 flex flex-col items-center text-center">
              <UserAvatar
                src={previewPic}
                alt={formData.username || 'Profile'}
                imgClassName="w-28 h-28 sm:w-32 sm:h-32 rounded-full object-cover border-4 border-white dark:border-slate-900 shadow-lg bg-white dark:bg-slate-800"
                fallbackClassName="w-28 h-28 sm:w-32 sm:h-32 border-4 border-white dark:border-slate-900 shadow-lg"
                iconClassName="w-14 h-14 sm:w-16 sm:h-16"
              />

              <h2 className="mt-4 text-2xl sm:text-3xl font-bold text-gray-900 dark:text-slate-100 break-all">
                {formData.username || 'User'}
              </h2>

              <div className="mt-3 inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800">
                <span className="text-xs font-semibold text-gray-500 dark:text-slate-400">ID:</span>
                <span
                  data-testid="my-unique-id"
                  className="font-mono text-sm sm:text-base font-bold tracking-wider text-blue-700 dark:text-blue-300"
                >
                  {myUniqueId || 'Generating...'}
                </span>
                <button
                  type="button"
                  disabled={!myUniqueId}
                  onClick={handleCopyUniqueId}
                  className={`ml-1 px-2.5 py-1 rounded-lg text-xs font-semibold transition disabled:opacity-50 ${
                    copiedId
                      ? 'bg-emerald-600 text-white'
                      : 'bg-white dark:bg-slate-800 hover:bg-gray-100 dark:hover:bg-slate-700 text-gray-700 dark:text-slate-200 border border-gray-200 dark:border-slate-700 shadow-sm'
                  }`}
                >
                  {copiedId ? '✓ Copied!' : '📋 Copy'}
                </button>
              </div>

              <div className="mt-8 w-full pt-6 border-t border-gray-200 dark:border-slate-800 flex items-center justify-center gap-3 sm:gap-4 flex-wrap">
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setSuccess('');
                    setIsEditing(true);
                  }}
                  className="bg-gradient-to-r from-blue-500 to-indigo-600 hover:from-blue-600 hover:to-indigo-700 text-white px-7 py-2.5 rounded-xl transition font-semibold shadow-md hover:shadow-lg transform hover:scale-105 active:scale-95 text-sm sm:text-base"
                >
                  ✏️ Edit Profile
                </button>
                <button
                  type="button"
                  onClick={() => {
                    logout();
                    navigate('/login');
                  }}
                  className="bg-red-500 hover:bg-red-600 text-white px-6 py-2.5 rounded-xl transition font-semibold shadow-md hover:shadow-lg transform hover:scale-105 active:scale-95 text-sm sm:text-base"
                >
                  🚪 Logout
                </button>
              </div>
            </div>
          </div>
        ) : (
        <form onSubmit={handleSubmit} className="bg-white dark:bg-slate-900 border border-transparent dark:border-slate-800 rounded-2xl shadow-lg p-6 sm:p-8">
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

              {/* Unique ID (read-only after Username) */}
              <div>
                <label className="block text-sm font-semibold text-gray-700 dark:text-slate-200 mb-2">Unique ID</label>
                <div className="w-full px-4 py-2.5 border border-gray-300 dark:border-slate-700 rounded-lg bg-gray-50 dark:bg-slate-800/80 flex items-center justify-between gap-2">
                  <span
                    data-testid="my-unique-id"
                    className="font-mono text-base font-bold tracking-wider text-blue-700 dark:text-blue-300 truncate"
                  >
                    {myUniqueId || 'Generating...'}
                  </span>
                  <button
                    type="button"
                    disabled={!myUniqueId}
                    onClick={handleCopyUniqueId}
                    className={`px-3 py-1 rounded-lg text-xs font-semibold transition flex-shrink-0 disabled:opacity-50 ${
                      copiedId
                        ? 'bg-emerald-600 text-white'
                        : 'bg-white dark:bg-slate-700 hover:bg-gray-100 dark:hover:bg-slate-600 text-gray-700 dark:text-slate-200 border border-gray-200 dark:border-slate-600 shadow-sm'
                    }`}
                  >
                    {copiedId ? '✓ Copied!' : '📋 Copy'}
                  </button>
                </div>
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
          <div className="flex gap-3 sm:gap-4 justify-between items-center pt-8 border-t border-gray-200 dark:border-slate-800 flex-wrap">
            <button
              type="button"
              onClick={() => {
                setFormData({
                  username: savedSnapshot.username,
                  email: savedSnapshot.email,
                  phone: savedSnapshot.phone,
                  dob: savedSnapshot.dob
                });
                setPreviewPic(savedSnapshot.profilePicture);
                setProfilePic(null);
                setError('');
                setIsEditing(false);
              }}
              className="bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-700 dark:text-slate-200 px-6 sm:px-8 py-3 rounded-lg transition font-semibold"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-600 hover:to-blue-700 disabled:opacity-50 text-white px-6 sm:px-8 py-3 rounded-lg transition font-semibold shadow-md hover:shadow-lg transform hover:scale-105 active:scale-95"
            >
              {saving ? '💾 Saving...' : '✅ Save Changes'}
            </button>
          </div>
        </form>
        )}
      </main>
    </div>
  );
};

export default Profile;
