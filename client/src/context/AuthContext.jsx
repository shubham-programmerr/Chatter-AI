import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import axios from 'axios';
import jwtDecode from 'jwt-decode';
import { sanitizeUserAvatar } from '../utils/avatar';
import { clearAllRoomSessionCache } from '../utils/roomCache';
import { disconnectSharedSocket } from '../hooks/useSocket';

const AuthContext = createContext();
const API_URL = (process.env.REACT_APP_API_URL || 'http://localhost:5000/api').replace('localhost', window.location.hostname !== 'localhost' ? window.location.hostname : 'localhost');

const isTokenValid = (token) => {
  if (!token) return false;
  try {
    const decoded = jwtDecode(token);
    if (!decoded.exp) return true;
    return decoded.exp * 1000 > Date.now();
  } catch {
    return false;
  }
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
};

const readInitialAuthSession = () => {
  try {
    const storedToken = localStorage.getItem('token');
    const storedUser = localStorage.getItem('user');
    if (storedToken && storedUser && isTokenValid(storedToken)) {
      const sanitized = sanitizeUserAvatar(JSON.parse(storedUser));
      return { token: storedToken, user: sanitized, needsNormalization: true };
    }
    return { token: null, user: null, needsCleanup: Boolean(storedToken || storedUser) };
  } catch {
    return { token: null, user: null, needsCleanup: true };
  }
};

export const AuthProvider = ({ children }) => {
  const [initialAuth] = useState(readInitialAuthSession);
  const [user, setUser] = useState(initialAuth.user);
  const [token, setToken] = useState(initialAuth.token);
  const [loading] = useState(false);
  const [ipBanned, setIpBanned] = useState(false);
  const hasAlertedBanRef = useRef(false);

  // Sync cleaned/invalidated initial session back to localStorage without extra re-renders
  useEffect(() => {
    if (initialAuth.needsNormalization && initialAuth.user) {
      try {
        localStorage.setItem('user', JSON.stringify(initialAuth.user));
      } catch {
        // Ignore storage write errors
      }
    } else if (initialAuth.needsCleanup) {
      localStorage.removeItem('token');
      localStorage.removeItem('user');
    }
  }, [initialAuth]);

  const logout = useCallback(() => {
    setUser(null);
    setToken(null);
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    disconnectSharedSocket();
    clearAllRoomSessionCache();
  }, []);

  const triggerBanLogout = useCallback((banMessage) => {
    setIpBanned(true);
    logout();
    if (!hasAlertedBanRef.current) {
      hasAlertedBanRef.current = true;
      alert(banMessage || '⛔ Your IP address has been banned due to policy violations. Please contact support.');
    }
  }, [logout]);

  const updateUser = (updates) => {
    setUser((prev) => {
      const next = sanitizeUserAvatar({ ...(prev || {}), ...updates });
      localStorage.setItem('user', JSON.stringify(next));
      return next;
    });
  };

  // Immediate IP-ban enforcement via Socket.IO push & Axios 403 interceptor, plus 60s fallback poll
  useEffect(() => {
    if (!token) return;

    let cancelled = false;
    axios
      .get(`${API_URL}/profile`, {
        headers: { Authorization: `Bearer ${token}` },
        timeout: 8000
      })
      .then((res) => {
        if (cancelled || !res.data?._id) return;
        const fresh = sanitizeUserAvatar(res.data);
        setUser((prev) => {
          const merged = sanitizeUserAvatar({ ...(prev || {}), ...fresh });
          localStorage.setItem('user', JSON.stringify(merged));
          return merged;
        });
      })
      .catch(() => {});

    const handleSocketBan = (event) => {
      triggerBanLogout(event?.detail?.message);
    };
    window.addEventListener('chatterai:ip-banned', handleSocketBan);

    const interceptorId = axios.interceptors.response.use(
      (response) => response,
      (error) => {
        if (error.response?.status === 403 && error.response?.data?.isBanned === true) {
          triggerBanLogout(error.response?.data?.message);
        }
        return Promise.reject(error);
      }
    );

    const checkIPBan = async () => {
      try {
        const response = await axios.get(`${API_URL}/admin/check-ip-ban`, {
          headers: { Authorization: `Bearer ${token}` },
          timeout: 5000 // 5 second timeout
        });

        if (response.data?.isBanned === true) {
          console.warn('🚫 User IP is banned. Auto-logging out...');
          triggerBanLogout(response.data?.message);
        } else {
          setIpBanned(false);
        }
      } catch (error) {
        // Only logout if we get a clear 403 with isBanned flag, or 401 invalid/expired token
        if (error.response?.status === 403 && error.response?.data?.isBanned === true) {
          console.warn('🚫 User IP is banned. Auto-logging out...');
          triggerBanLogout(error.response?.data?.message);
        } else if (error.response?.status === 401) {
          console.warn('🔑 Session expired or invalid token. Logging out...');
          logout();
        } else if (error.response?.status === 404) {
          // Endpoint doesn't exist yet - silently continue
          console.log('ℹ️ IP ban check endpoint not available yet');
        } else {
          // Any other error - just log it, don't logout user
          console.log('ℹ️ IP ban check skipped:', error.message);
        }
      }
    };

    // Check immediately (but with small delay to let login complete)
    const initialTimeout = setTimeout(checkIPBan, 1000);

    // Check every 60 seconds (less frequent fallback)
    const interval = setInterval(checkIPBan, 60000);

    return () => {
      cancelled = true;
      clearTimeout(initialTimeout);
      clearInterval(interval);
      window.removeEventListener('chatterai:ip-banned', handleSocketBan);
      axios.interceptors.response.eject(interceptorId);
    };
  }, [token, logout, triggerBanLogout]);

  const applyAuthSession = (data) => {
    const { token: nextToken, ...rawUserData } = data;
    const userData = sanitizeUserAvatar(rawUserData);
    setIpBanned(false);
    hasAlertedBanRef.current = false;
    setToken(nextToken);
    setUser(userData);
    localStorage.setItem('token', nextToken);
    localStorage.setItem('user', JSON.stringify(userData));
    return userData;
  };

  const register = async (username, email, password) => {
    try {
      const response = await axios.post(`${API_URL}/auth/register`, {
        username,
        email,
        password
      });
      return applyAuthSession(response.data);
    } catch (error) {
      throw error.response?.data?.message || 'Registration failed';
    }
  };

  const login = async (email, password) => {
    try {
      const response = await axios.post(`${API_URL}/auth/login`, {
        email,
        password
      });
      return applyAuthSession(response.data);
    } catch (error) {
      throw error.response?.data?.message || 'Login failed';
    }
  };

  const googleLogin = async (credential) => {
    try {
      const response = await axios.post(`${API_URL}/auth/google`, {
        credential
      });
      return applyAuthSession(response.data);
    } catch (error) {
      console.error('Google login error:', error);
      throw error.response?.data?.message || 'Google login failed';
    }
  };

  const value = {
    user,
    token,
    loading,
    ipBanned,
    register,
    login,
    googleLogin,
    logout,
    updateUser,
    isAuthenticated: !!token
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
};

