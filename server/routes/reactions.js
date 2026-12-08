const express = require('express');
const router = express.Router();
const Message = require('../models/Message');
const Room = require('../models/Room');
const authMiddleware = require('../middleware/authMiddleware');
const { evaluateDmRoomPermission } = require('../utils/friendship');

const verifyReactionWritePermission = async (roomId, userId, res) => {
  const roomDoc = await Room.findById(roomId).select('isPrivate isPersonal isDM dmParticipants owner users invitedUsers kickedUsers').lean();
  if (!roomDoc) {
    res.status(404).json({ error: 'Room not found' });
    return false;
  }
  const permission = await evaluateDmRoomPermission({ room: roomDoc, userId });
  if (!permission.allowed || !permission.canWrite) {
    res.status(403).json({
      error:
        permission.isDM && permission.isParticipant
          ? 'This DM is read-only because you are no longer friends.'
          : 'Access denied'
    });
    return false;
  }
  return true;
};

// Add reaction to message
router.post('/:messageId/react', authMiddleware, async (req, res) => {
  try {
    const { messageId } = req.params;
    const { emoji } = req.body;
    const userId = req.userId;

    const normalizedEmoji = typeof emoji === 'string' ? emoji.trim() : '';
    if (!normalizedEmoji || normalizedEmoji.length > 24) {
      return res.status(400).json({ error: 'Invalid emoji' });
    }

    const message = await Message.findById(messageId);
    if (!message) {
      return res.status(404).json({ error: 'Message not found' });
    }
    if (message.isDeleted) {
      return res.status(400).json({ error: 'Cannot react to a deleted message' });
    }

    if (!(await verifyReactionWritePermission(message.room, userId, res))) {
      return;
    }

    // Find if this emoji reaction already exists
    let reactionIndex = message.reactions.findIndex(r => r.emoji === emoji);

    if (reactionIndex === -1) {
      // Create new reaction
      message.reactions.push({
        emoji,
        users: [userId]
      });
    } else {
      // Add user to existing reaction
      if (!message.reactions[reactionIndex].users.includes(userId)) {
        message.reactions[reactionIndex].users.push(userId);
      } else {
        // User already reacted with this emoji, remove the reaction
        message.reactions[reactionIndex].users = message.reactions[reactionIndex].users.filter(
          id => id.toString() !== userId.toString()
        );
        
        // If no one reacted with this emoji anymore, remove the reaction
        if (message.reactions[reactionIndex].users.length === 0 && !message.reactions[reactionIndex].botReacted) {
          message.reactions.splice(reactionIndex, 1);
        }
      }
    }

    await message.save();
    
    // Populate reactions with user data for response
    await message.populate('reactions.users', 'username avatar');
    await message.populate('sender', 'username avatar profilePicture');

    res.json(message);
  } catch (err) {
    console.error('❌ Add reaction error:', err);
    res.status(500).json({ error: 'Failed to add reaction' });
  }
});

// Get all reactions for a message
router.get('/:messageId/reactions', async (req, res) => {
  try {
    const message = await Message.findById(req.params.messageId)
      .populate('reactions.users', 'username avatar');

    if (!message) {
      return res.status(404).json({ error: 'Message not found' });
    }
    if (message.isDeleted) {
      return res.json([]);
    }

    res.json(message.reactions);
  } catch (err) {
    console.error('❌ Get reactions error:', err);
    res.status(500).json({ error: 'Failed to fetch reactions' });
  }
});

// Remove reaction from message (alternative way - remove specific user's reaction)
router.delete('/:messageId/react/:emoji', authMiddleware, async (req, res) => {
  try {
    const { messageId, emoji } = req.params;
    const userId = req.userId;

    const message = await Message.findById(messageId);
    if (!message) {
      return res.status(404).json({ error: 'Message not found' });
    }
    if (message.isDeleted) {
      return res.status(400).json({ error: 'Cannot react to a deleted message' });
    }

    if (!(await verifyReactionWritePermission(message.room, userId, res))) {
      return;
    }

    // Find reaction
    const reactionIndex = message.reactions.findIndex(r => r.emoji === emoji);
    if (reactionIndex !== -1) {
      // Remove user from reaction
      message.reactions[reactionIndex].users = message.reactions[reactionIndex].users.filter(
        id => id.toString() !== userId.toString()
      );

      // If no users left, remove the reaction
      if (message.reactions[reactionIndex].users.length === 0 && !message.reactions[reactionIndex].botReacted) {
        message.reactions.splice(reactionIndex, 1);
      }
    }

    await message.save();
    await message.populate('reactions.users', 'username avatar');
    await message.populate('sender', 'username avatar profilePicture');

    res.json(message);
  } catch (err) {
    console.error('❌ Remove reaction error:', err);
    res.status(500).json({ error: 'Failed to remove reaction' });
  }
});

module.exports = router;
