const mongoose = require('mongoose');

const friendRequestSchema = new mongoose.Schema(
  {
    requester: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    recipient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    // Canonical sorted "minId_maxId" pair key prevents duplicate or reversed rows
    pairKey: {
      type: String,
      required: true,
      unique: true
    },
    status: {
      type: String,
      enum: ['pending', 'accepted'],
      default: 'pending',
      index: true
    },
    sharedRoom: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Room',
      default: null
    },
    acceptedAt: {
      type: Date,
      default: null
    }
  },
  { timestamps: true }
);

friendRequestSchema.index({ requester: 1, status: 1 });
friendRequestSchema.index({ recipient: 1, status: 1 });

module.exports = mongoose.model('FriendRequest', friendRequestSchema);
