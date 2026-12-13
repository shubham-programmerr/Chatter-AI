const mongoose = require('mongoose');

const botMemorySchema = new mongoose.Schema({
  summary: {
    type: String,
    default: ''
  },
  lastSyncedCount: {
    type: Number,
    default: 0
  },
  updatedAt: {
    type: Date,
    default: null
  }
}, { _id: false });

const roomSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true
  },
  description: {
    type: String,
    default: ''
  },
  users: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  }],
  invitedUsers: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  }],
  kickedUsers: [{
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    username: {
      type: String,
      default: ''
    },
    kickedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    kickedAt: {
      type: Date,
      default: Date.now
    },
    expiresAt: {
      type: Date,
      required: true
    }
  }],
  isGroup: {
    type: Boolean,
    default: true
  },
  isPrivate: {
    type: Boolean,
    default: false
  },
  isPersonal: {
    type: Boolean,
    default: false
  },
  isDM: {
    type: Boolean,
    default: false
  },
  dmParticipants: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  }],
  dmKey: {
    type: String,
    default: undefined
  },
  dmNotificationPrefs: [{
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    mutedNotifications: {
      type: Boolean,
      default: false
    },
    callRinging: {
      type: Boolean,
      default: true
    },
    updatedAt: {
      type: Date,
      default: Date.now
    }
  }],
  owner: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  password: {
    type: String,
    default: null // null = no password protection
  },
  passwordProtected: {
    type: Boolean,
    default: false
  },
  botConfig: {
    autoWelcome: {
      type: Boolean,
      default: false
    },
    welcomeMessage: {
      type: String,
      default: ''
    },
    autoReact: {
      type: Boolean,
      default: false
    },
    customPersona: {
      type: String,
      default: ''
    },
    welcomeRules: [{
      targetName: {
        type: String,
        required: true,
        trim: true
      },
      message: {
        type: String,
        default: ''
      },
      styleHint: {
        type: String,
        default: ''
      },
      oneTime: {
        type: Boolean,
        default: false
      },
      createdBy: {
        type: String,
        default: ''
      },
      createdAt: {
        type: Date,
        default: Date.now
      }
    }]
  },
  botMemory: {
    type: botMemorySchema,
    select: false,
    default: () => ({ summary: '', lastSyncedCount: 0, updatedAt: null })
  },
  pinnedMessage: {
    type: {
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
      },
      pinnedBy: {
        type: String,
        default: ''
      },
      pinnedAt: {
        type: Date,
        default: null
      }
    },
    default: null
  }
}, { timestamps: true });

// Add indexes for faster queries
roomSchema.index({ owner: 1 });
roomSchema.index({ users: 1 });
roomSchema.index({ createdAt: -1 });
roomSchema.index({ isPersonal: 1, owner: 1 });
roomSchema.index({ dmKey: 1 }, { unique: true, sparse: true });
roomSchema.index({ isDM: 1, dmParticipants: 1 });

module.exports = mongoose.model('Room', roomSchema);
