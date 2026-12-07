const mongoose = require('mongoose');

const roomInviteSchema = new mongoose.Schema(
  {
    room: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Room',
      required: true
    },
    sender: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    recipient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    dmRoom: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Room',
      required: true
    },
    message: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Message',
      default: null
    },
    status: {
      type: String,
      enum: ['pending', 'accepted', 'rejected'],
      default: 'pending',
      index: true
    },
    respondedAt: {
      type: Date,
      default: null
    }
  },
  { timestamps: true }
);

roomInviteSchema.index({ room: 1, recipient: 1, status: 1 });
roomInviteSchema.index({ recipient: 1, status: 1 });

module.exports = mongoose.model('RoomInvite', roomInviteSchema);
