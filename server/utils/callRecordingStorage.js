const mongoose = require('mongoose');

const BUCKET_NAME = 'callRecordings';

const getCallRecordingBucket = () => {
  const db = mongoose.connection?.db;
  if (!db) {
    throw new Error('Database connection is not ready for call recording storage.');
  }
  return new mongoose.mongo.GridFSBucket(db, { bucketName: BUCKET_NAME });
};

const uploadRecordingBuffer = ({ buffer, filename, contentType = 'audio/webm', metadata = {} }) =>
  new Promise((resolve, reject) => {
    try {
      const bucket = getCallRecordingBucket();
      const uploadStream = bucket.openUploadStream(filename, {
        contentType,
        metadata
      });
      uploadStream.on('error', reject);
      uploadStream.on('finish', () => resolve(uploadStream.id));
      uploadStream.end(buffer);
    } catch (err) {
      reject(err);
    }
  });

const openRecordingDownloadStream = (fileId) => {
  const bucket = getCallRecordingBucket();
  const oid = typeof fileId === 'string' ? new mongoose.Types.ObjectId(fileId) : fileId;
  return bucket.openDownloadStream(oid);
};

const deleteRecordingFile = async (fileId) => {
  if (!fileId) return;
  try {
    const bucket = getCallRecordingBucket();
    const oid = typeof fileId === 'string' ? new mongoose.Types.ObjectId(fileId) : fileId;
    await bucket.delete(oid);
  } catch {
    // Ignore missing GridFS chunks on cleanup
  }
};

module.exports = {
  BUCKET_NAME,
  getCallRecordingBucket,
  uploadRecordingBuffer,
  openRecordingDownloadStream,
  deleteRecordingFile
};
