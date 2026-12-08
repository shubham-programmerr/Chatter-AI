const mongoose = require('mongoose');

const callRecordingSchema = new mongoose.Schema({
  callId: {
    type: String,
    required: true,
    unique: true,
    index: true
  },
  dmRoom: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Room',
    required: true,
    index: true
  },
  caller: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  recipient: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  participants: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  }],
  durationSec: {
    type: Number,
    default: 0
  },
  mimeType: {
    type: String,
    default: 'audio/webm'
  },
  sizeBytes: {
    type: Number,
    default: 0
  },
  gridFsFileId: {
    type: mongoose.Schema.Types.ObjectId,
    required: true
  },
  uploadedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  }
}, { timestamps: true });

callRecordingSchema.index({ createdAt: -1 });

module.exports = mongoose.model('CallRecording', callRecordingSchema);
