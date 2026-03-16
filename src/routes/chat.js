import { Router } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { queryOne, queryAll, run } from '../database.js';
import { authenticate } from '../middleware.js';

const router = Router();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const uploadsDir = path.join(__dirname, '..', '..', 'uploads');

// Ensure uploads directory exists (shared with posts)
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// Configure multer for chat media uploads (images, video, audio)
const chatStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => {
    const uniqueName = `${Date.now()}-${Math.round(Math.random() * 1e9)}${path.extname(file.originalname)}`;
    cb(null, uniqueName);
  }
});

const chatUpload = multer({
  storage: chatStorage,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const isImage = /jpg|jpeg|png|gif|webp|heic/.test(ext) && file.mimetype.startsWith('image/');
    const isVideo = /mp4|webm|mov|avi|mkv|ogg/.test(ext) && file.mimetype.startsWith('video/');
    const isAudio = /mp3|wav|m4a|aac|ogg|webm/.test(ext) && file.mimetype.startsWith('audio/');

    if (isImage || isVideo || isAudio) {
      cb(null, true);
    } else {
      cb(new Error('Only image, video, and audio files are allowed'));
    }
  }
});

// Get all conversations for the logged-in user
router.get('/', authenticate, (req, res) => {
  try {
    const conversations = queryAll(`
      SELECT 
        c.id, c.updated_at,
        (SELECT content FROM messages WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1) as last_message,
        (SELECT created_at FROM messages WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1) as last_message_time,
        (SELECT sender_id FROM messages WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1) as last_sender_id,
        (SELECT COUNT(*) FROM messages WHERE conversation_id = c.id AND sender_id != ? AND read_at IS NULL) as unread_count
      FROM conversations c
      JOIN conversation_participants cp ON c.id = cp.conversation_id
      WHERE cp.user_id = ?
      ORDER BY c.updated_at DESC
    `, [req.userId, req.userId]);

    // For each conversation, get the other participant(s)
    const result = conversations.map(conv => {
      const participants = queryAll(`
        SELECT u.id, u.username, u.display_name, u.avatar_color, u.avatar_url
        FROM conversation_participants cp
        JOIN users u ON cp.user_id = u.id
        WHERE cp.conversation_id = ? AND cp.user_id != ?
      `, [conv.id, req.userId]);

      return {
        id: conv.id,
        updatedAt: conv.updated_at,
        lastMessage: conv.last_message || null,
        lastMessageTime: conv.last_message_time || conv.updated_at,
        lastSenderId: conv.last_sender_id || null,
        unreadCount: conv.unread_count,
        participants: participants.map(p => ({
          id: p.id,
          username: p.username,
          displayName: p.display_name,
          avatarColor: p.avatar_color,
          avatarUrl: p.avatar_url || null
        }))
      };
    });

    res.json(result);
  } catch (err) {
    console.error('Get conversations error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Get or create a conversation with a specific user
router.post('/start', authenticate, (req, res) => {
  try {
    const { userId: targetUserId } = req.body;

    if (!targetUserId) return res.status(400).json({ error: 'Target user ID required' });
    if (targetUserId === req.userId) return res.status(400).json({ error: 'Cannot message yourself' });

    const targetUser = queryOne('SELECT id FROM users WHERE id = ?', [targetUserId]);
    if (!targetUser) return res.status(404).json({ error: 'User not found' });

    // Check if a 1-on-1 conversation already exists between these users
    const existingConv = queryOne(`
      SELECT cp1.conversation_id as id
      FROM conversation_participants cp1
      JOIN conversation_participants cp2 ON cp1.conversation_id = cp2.conversation_id
      WHERE cp1.user_id = ? AND cp2.user_id = ?
      AND (SELECT COUNT(*) FROM conversation_participants WHERE conversation_id = cp1.conversation_id) = 2
    `, [req.userId, targetUserId]);

    if (existingConv) {
      return res.json({ conversationId: existingConv.id, isNew: false });
    }

    // Create new conversation
    const convResult = run('INSERT INTO conversations (created_at, updated_at) VALUES (CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)');
    const convId = convResult.lastInsertRowid;

    run('INSERT INTO conversation_participants (conversation_id, user_id) VALUES (?, ?)', [convId, req.userId]);
    run('INSERT INTO conversation_participants (conversation_id, user_id) VALUES (?, ?)', [convId, targetUserId]);

    res.json({ conversationId: convId, isNew: true });
  } catch (err) {
    console.error('Start conversation error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Get messages for a conversation
router.get('/:conversationId/messages', authenticate, (req, res) => {
  try {
    const convId = req.params.conversationId;

    // Verify user is a participant
    const isParticipant = queryOne(
      'SELECT 1 as found FROM conversation_participants WHERE conversation_id = ? AND user_id = ?',
      [convId, req.userId]
    );
    if (!isParticipant) return res.status(403).json({ error: 'Not a participant' });

    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 50;
    const offset = (page - 1) * limit;

    const messages = queryAll(`
      SELECT m.id, m.content, m.media_url, m.media_type, m.sender_id, m.read_at, m.created_at,
        u.username, u.display_name, u.avatar_color, u.avatar_url
      FROM messages m
      JOIN users u ON m.sender_id = u.id
      WHERE m.conversation_id = ?
      ORDER BY m.created_at ASC
      LIMIT ? OFFSET ?
    `, [convId, limit, offset]);

    const total = queryOne('SELECT COUNT(*) as count FROM messages WHERE conversation_id = ?', [convId]);

    // Mark messages as read
    run(
      'UPDATE messages SET read_at = CURRENT_TIMESTAMP WHERE conversation_id = ? AND sender_id != ? AND read_at IS NULL',
      [convId, req.userId]
    );

    res.json({
      messages: messages.map(m => ({
        id: m.id,
        content: m.content,
        mediaUrl: m.media_url || null,
        mediaType: m.media_type || null,
        senderId: m.sender_id,
        readAt: m.read_at,
        createdAt: m.created_at,
        sender: {
          username: m.username,
          displayName: m.display_name,
          avatarColor: m.avatar_color,
          avatarUrl: m.avatar_url || null
        }
      })),
      pagination: { page, limit, total: total.count }
    });
  } catch (err) {
    console.error('Get messages error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Send a text-only message
router.post('/:conversationId/messages', authenticate, (req, res) => {
  try {
    const convId = req.params.conversationId;
    const { content } = req.body;

    if (!content || !content.trim()) return res.status(400).json({ error: 'Message content required' });
    if (content.length > 2000) return res.status(400).json({ error: 'Message too long' });

    // Verify user is a participant
    const isParticipant = queryOne(
      'SELECT 1 as found FROM conversation_participants WHERE conversation_id = ? AND user_id = ?',
      [convId, req.userId]
    );
    if (!isParticipant) return res.status(403).json({ error: 'Not a participant' });

    const result = run(
      'INSERT INTO messages (conversation_id, sender_id, content) VALUES (?, ?, ?)',
      [convId, req.userId, content.trim()]
    );

    // Update conversation timestamp
    run('UPDATE conversations SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [convId]);

    const message = queryOne(`
      SELECT m.id, m.content, m.media_url, m.media_type, m.sender_id, m.read_at, m.created_at,
        u.username, u.display_name, u.avatar_color, u.avatar_url
      FROM messages m
      JOIN users u ON m.sender_id = u.id
      WHERE m.id = ?
    `, [result.lastInsertRowid]);

    res.status(201).json({
      id: message.id,
      content: message.content,
      mediaUrl: message.media_url || null,
      mediaType: message.media_type || null,
      senderId: message.sender_id,
      readAt: message.read_at,
      createdAt: message.created_at,
      sender: {
        username: message.username,
        displayName: message.display_name,
        avatarColor: message.avatar_color,
        avatarUrl: message.avatar_url || null
      }
    });
  } catch (err) {
    console.error('Send message error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Send a message with media (image, video, or audio)
router.post('/:conversationId/media', authenticate, chatUpload.single('media'), (req, res) => {
  try {
    const convId = req.params.conversationId;
    const { content } = req.body;

    // Verify user is a participant
    const isParticipant = queryOne(
      'SELECT 1 as found FROM conversation_participants WHERE conversation_id = ? AND user_id = ?',
      [convId, req.userId]
    );
    if (!isParticipant) return res.status(403).json({ error: 'Not a participant' });

    if (!req.file) {
      return res.status(400).json({ error: 'Media file is required' });
    }

    const mediaUrl = `/uploads/${req.file.filename}`;
    let mediaType = null;

    if (req.file.mimetype.startsWith('image/')) {
      mediaType = 'image';
    } else if (req.file.mimetype.startsWith('video/')) {
      mediaType = 'video';
    } else if (req.file.mimetype.startsWith('audio/')) {
      mediaType = 'audio';
    }

    // Only store user-provided text; otherwise keep content empty
    const textContent = (content && content.trim()) || '';

    const result = run(
      'INSERT INTO messages (conversation_id, sender_id, content, media_url, media_type) VALUES (?, ?, ?, ?, ?)',
      [convId, req.userId, textContent, mediaUrl, mediaType]
    );

    // Update conversation timestamp
    run('UPDATE conversations SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [convId]);

    const message = queryOne(`
      SELECT m.id, m.content, m.media_url, m.media_type, m.sender_id, m.read_at, m.created_at,
        u.username, u.display_name, u.avatar_color, u.avatar_url
      FROM messages m
      JOIN users u ON m.sender_id = u.id
      WHERE m.id = ?
    `, [result.lastInsertRowid]);

    res.status(201).json({
      id: message.id,
      content: message.content,
      mediaUrl: message.media_url || null,
      mediaType: message.media_type || null,
      senderId: message.sender_id,
      readAt: message.read_at,
      createdAt: message.created_at,
      sender: {
        username: message.username,
        displayName: message.display_name,
        avatarColor: message.avatar_color,
        avatarUrl: message.avatar_url || null
      }
    });
  } catch (err) {
    console.error('Send media message error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Get unread message count across all conversations
router.get('/unread/count', authenticate, (req, res) => {
  try {
    const result = queryOne(`
      SELECT COUNT(*) as count FROM messages m
      JOIN conversation_participants cp ON m.conversation_id = cp.conversation_id
      WHERE cp.user_id = ? AND m.sender_id != ? AND m.read_at IS NULL
    `, [req.userId, req.userId]);

    res.json({ count: result.count });
  } catch (err) {
    console.error('Get unread count error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

export default router;
