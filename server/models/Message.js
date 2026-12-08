const mongoose = require('mongoose');

const roomInviteSnapshotSchema = new mongoose.Schema({
  inviteId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'RoomInvite',
    default: null
  },
  roomId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Room',
    default: null
  },
  roomName: {
    type: String,
    default: ''
  },
  isPrivate: {
    type: Boolean,
    default: false
  },
  status: {
    type: String,
    enum: ['pending', 'accepted', 'rejected'],
    default: 'pending'
  },
  respondedAt: {
    type: Date,
    default: null
  }
}, { _id: false });

const callInfoSchema = new mongoose.Schema({
  callId: {
    type: String,
    default: ''
  },
  status: {
    type: String,
    enum: ['', 'completed', 'missed', 'declined', 'canceled', 'failed'],
    default: ''
  },
  durationSec: {
    type: Number,
    default: 0
  },
  callerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null
  },
  recipientId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null
  }
}, { _id: false });

const messageSchema = new mongoose.Schema({
  room: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Room',
    required: true
  },
  sender: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
    // Not required strictly, because the Bot might not be a "User" in the DB
  },
  senderUsername: {
    type: String,
    default: 'Anonymous'
  },
  content: {
    type: String,
    default: ''
  },
  isBot: {
    type: Boolean,
    default: false
  },
  fileUrl: {
    type: String,
    default: '' // For Week 3 Cloudinary integration
  },
  audioUrl: {
    type: String,
    default: ''
  },
  audioDuration: {
    type: Number,
    default: 0
  },
  ipAddress: {
    type: String,
    index: true
  },
  isFlagged: {
    type: Boolean,
    default: false,
    index: true
  },
  flaggedWords: [String],
  isDeleted: {
    type: Boolean,
    default: false,
    index: true
  },
  deletedAt: {
    type: Date,
    default: null
  },
  deletedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null
  },
  isEdited: {
    type: Boolean,
    default: false
  },
  editedAt: {
    type: Date,
    default: null
  },
  roomInvite: {
    type: roomInviteSnapshotSchema,
    default: undefined
  },
  messageType: {
    type: String,
    enum: ['text', 'call', 'system'],
    default: 'text'
  },
  callInfo: {
    type: callInfoSchema,
    default: undefined
  },
  replyTo: {
    messageId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Message',
      default: null
    },
    senderUsername: {
      type: String,
      default: ''
    },
    isBot: {
      type: Boolean,
      default: false
    },
    content: {
      type: String,
      default: ''
    },
    mediaType: {
      type: String,
      enum: ['', 'photo', 'voice'],
      default: ''
    }
  },
  reactions: [{
    emoji: {
      type: String,
      required: true
    },
    users: [{
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User'
    }],
    botReacted: {
      type: Boolean,
      default: false
    }
  }],
  seenBy: [{
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    seenAt: {
      type: Date,
      default: Date.now
    }
  }]
}, { timestamps: true });

// Add indexes for faster queries
messageSchema.index({ room: 1, createdAt: -1 });
messageSchema.index({ sender: 1 });
messageSchema.index({ isFlagged: 1, createdAt: -1 });
messageSchema.index({ ipAddress: 1 });

module.exports = mongoose.model('Message', messageSchema);
