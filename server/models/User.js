const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  username: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    minlength: 3
  },
  email: {
    type: String,
    required: true,
    unique: true,
    trim: true
  },
  password: {
    type: String,
    required: false, // Optional for OAuth users
    default: null
  },
  googleId: {
    type: String,
    default: null,
    sparse: true // Allows multiple null values, no unique constraint needed
  },
  avatar: {
    type: String,
    default: ''
  },
  isOnline: {
    type: Boolean,
    default: false
  },
  lastSeen: {
    type: Date,
    default: null
  },
  isAdmin: {
    type: Boolean,
    default: false
  },
  uniqueId: {
    type: String,
    unique: true,
    sparse: true,
    uppercase: true,
    trim: true
  },
  phone: {
    type: String,
    default: ''
  },
  dob: {
    type: Date,
    default: null
  },
  profilePicture: {
    type: String,
    default: ''
  },
  fcmTokens: [
    {
      token: { type: String, required: true },
      platform: { type: String, default: 'android' },
      updatedAt: { type: Date, default: Date.now }
    }
  ]
}, { timestamps: true });

module.exports = mongoose.model('User', userSchema);
