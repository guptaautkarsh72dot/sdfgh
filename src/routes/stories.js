import { Router } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { queryAll, queryOne, run } from '../database.js';
import { authenticate } from '../middleware.js';

const router = Router();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const uploadsDir = path.join(__dirname, '..', '..', 'uploads');

if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => {
    const uniqueName = `${Date.now()}-${Math.round(Math.random() * 1e9)}${path.extname(file.originalname)}`;
    cb(null, uniqueName);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const isImage = /jpg|jpeg|png|gif|webp|heic/.test(ext) && file.mimetype.startsWith('image/');
    const isVideo = /mp4|webm|mov|avi|mkv|ogg/.test(ext) && file.mimetype.startsWith('video/');
    if (isImage || isVideo) return cb(null, true);
    cb(new Error('Only images and video files are allowed'));
  }
});

// Get active stories for user + following (last 24h)
router.get('/feed', authenticate, (req, res) => {
  try {
    const stories = queryAll(
      `
      SELECT
        s.id, s.media_url, s.media_type, s.created_at, s.expires_at,
        CASE WHEN EXISTS(
          SELECT 1 FROM story_views sv WHERE sv.story_id = s.id AND sv.viewer_id = ?
        ) THEN 1 ELSE 0 END as is_seen,
        (SELECT COUNT(*) FROM story_views sv2 WHERE sv2.story_id = s.id) as views_count,
        u.id as user_id, u.username, u.display_name, u.avatar_color, u.avatar_url
      FROM stories s
      JOIN users u ON s.user_id = u.id
      WHERE s.expires_at > CURRENT_TIMESTAMP
        AND (s.user_id = ? OR s.user_id IN (SELECT following_id FROM follows WHERE follower_id = ?))
      ORDER BY s.created_at DESC
      `,
      [req.userId, req.userId, req.userId]
    );

    // group by user for UI convenience
    const grouped = {};
    for (const row of stories) {
      const uid = row.user_id;
      if (!grouped[uid]) {
        grouped[uid] = {
          user: {
            id: row.user_id,
            username: row.username,
            displayName: row.display_name,
            avatarColor: row.avatar_color,
            avatarUrl: row.avatar_url || null
          },
          stories: [],
          hasUnseen: false
        };
      }
      grouped[uid].stories.push({
        id: row.id,
        mediaUrl: row.media_url,
        mediaType: row.media_type,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        isSeen: !!row.is_seen,
        viewsCount: row.views_count || 0
      });
      if (!row.is_seen && row.user_id !== req.userId) grouped[uid].hasUnseen = true;
    }

    res.json(Object.values(grouped));
  } catch (err) {
    console.error('Get stories feed error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Create a story (expires in 24h)
router.post('/', authenticate, upload.single('media'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Media file is required' });

    const mediaUrl = `/uploads/${req.file.filename}`;
    const mediaType = req.file.mimetype.startsWith('video/') ? 'video' : 'image';

    const result = run(
      `INSERT INTO stories (user_id, media_url, media_type, expires_at)
       VALUES (?, ?, ?, datetime(CURRENT_TIMESTAMP, '+24 hours'))`,
      [req.userId, mediaUrl, mediaType]
    );

    const story = queryOne(
      `SELECT id, media_url, media_type, created_at, expires_at
       FROM stories WHERE id = ?`,
      [result.lastInsertRowid]
    );

    res.status(201).json({
      id: story.id,
      mediaUrl: story.media_url,
      mediaType: story.media_type,
      createdAt: story.created_at,
      expiresAt: story.expires_at
    });
  } catch (err) {
    console.error('Create story error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Delete own story
router.delete('/:id', authenticate, (req, res) => {
  try {
    const story = queryOne('SELECT id, user_id, media_url FROM stories WHERE id = ?', [req.params.id]);
    if (!story) return res.status(404).json({ error: 'Story not found' });
    if (story.user_id !== req.userId) return res.status(403).json({ error: 'Not authorized' });

    run('DELETE FROM stories WHERE id = ?', [req.params.id]);
    res.json({ message: 'Story removed' });
  } catch (err) {
    console.error('Delete story error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Highlights: list for a user (public)
router.get('/highlights/:username', authenticate, (req, res) => {
  try {
    const target = queryOne('SELECT id FROM users WHERE username = ?', [req.params.username]);
    if (!target) return res.status(404).json({ error: 'User not found' });

    const highlights = queryAll(
      `
      SELECT h.id, h.title, h.created_at,
        (
          SELECT s.media_url
          FROM story_highlight_items hi
          JOIN stories s ON hi.story_id = s.id
          WHERE hi.highlight_id = h.id
          ORDER BY hi.added_at DESC
          LIMIT 1
        ) as cover_media_url,
        (
          SELECT s.media_type
          FROM story_highlight_items hi
          JOIN stories s ON hi.story_id = s.id
          WHERE hi.highlight_id = h.id
          ORDER BY hi.added_at DESC
          LIMIT 1
        ) as cover_media_type
      FROM story_highlights h
      WHERE h.user_id = ?
      ORDER BY h.created_at DESC
      `,
      [target.id]
    );

    res.json(highlights.map(h => ({
      id: h.id,
      title: h.title,
      createdAt: h.created_at,
      coverMediaUrl: h.cover_media_url || null,
      coverMediaType: h.cover_media_type || null
    })));
  } catch (err) {
    console.error('Get highlights error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Highlights: create
router.post('/highlights', authenticate, (req, res) => {
  try {
    const { title } = req.body;
    if (!title || !title.trim()) return res.status(400).json({ error: 'Title is required' });
    if (title.length > 30) return res.status(400).json({ error: 'Title too long' });

    const result = run(
      'INSERT INTO story_highlights (user_id, title) VALUES (?, ?)',
      [req.userId, title.trim()]
    );
    res.status(201).json({ id: result.lastInsertRowid, title: title.trim() });
  } catch (err) {
    console.error('Create highlight error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Highlights: add story
router.post('/highlights/:highlightId/add', authenticate, (req, res) => {
  try {
    const { storyId } = req.body;
    if (!storyId) return res.status(400).json({ error: 'storyId required' });

    const highlight = queryOne('SELECT id, user_id FROM story_highlights WHERE id = ?', [req.params.highlightId]);
    if (!highlight) return res.status(404).json({ error: 'Highlight not found' });
    if (highlight.user_id !== req.userId) return res.status(403).json({ error: 'Not authorized' });

    const story = queryOne('SELECT id, user_id FROM stories WHERE id = ?', [storyId]);
    if (!story) return res.status(404).json({ error: 'Story not found' });
    if (story.user_id !== req.userId) return res.status(403).json({ error: 'Not authorized' });

    try {
      run('INSERT INTO story_highlight_items (highlight_id, story_id) VALUES (?, ?)', [highlight.id, story.id]);
    } catch (e) {
      // ignore unique
    }

    res.json({ added: true });
  } catch (err) {
    console.error('Add to highlight error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Highlights: list stories inside highlight
router.get('/highlights/:highlightId/stories', authenticate, (req, res) => {
  try {
    const highlight = queryOne('SELECT id FROM story_highlights WHERE id = ?', [req.params.highlightId]);
    if (!highlight) return res.status(404).json({ error: 'Highlight not found' });

    const stories = queryAll(
      `
      SELECT s.id, s.media_url, s.media_type, s.created_at
      FROM story_highlight_items hi
      JOIN stories s ON hi.story_id = s.id
      WHERE hi.highlight_id = ?
      ORDER BY hi.added_at ASC
      `,
      [highlight.id]
    );

    res.json(stories.map(s => ({
      id: s.id,
      mediaUrl: s.media_url,
      mediaType: s.media_type,
      createdAt: s.created_at
    })));
  } catch (err) {
    console.error('Get highlight stories error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Mark a story as seen
router.post('/:id/seen', authenticate, (req, res) => {
  try {
    const story = queryOne('SELECT id, user_id FROM stories WHERE id = ? AND expires_at > CURRENT_TIMESTAMP', [req.params.id]);
    if (!story) return res.status(404).json({ error: 'Story not found' });
    if (story.user_id === req.userId) return res.json({ seen: true }); // don't track self

    try {
      run('INSERT INTO story_views (story_id, viewer_id) VALUES (?, ?)', [story.id, req.userId]);
    } catch (e) {
      // ignore unique constraint
    }

    res.json({ seen: true });
  } catch (err) {
    console.error('Mark story seen error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Viewer list for your story
router.get('/:id/viewers', authenticate, (req, res) => {
  try {
    const story = queryOne('SELECT id, user_id FROM stories WHERE id = ?', [req.params.id]);
    if (!story) return res.status(404).json({ error: 'Story not found' });
    if (story.user_id !== req.userId) return res.status(403).json({ error: 'Not authorized' });

    const viewers = queryAll(
      `
      SELECT u.id, u.username, u.display_name, u.avatar_color, u.avatar_url, sv.viewed_at
      FROM story_views sv
      JOIN users u ON sv.viewer_id = u.id
      WHERE sv.story_id = ?
      ORDER BY sv.viewed_at DESC
      `,
      [story.id]
    );

    res.json(viewers.map(v => ({
      id: v.id,
      username: v.username,
      displayName: v.display_name,
      avatarColor: v.avatar_color,
      avatarUrl: v.avatar_url || null,
      viewedAt: v.viewed_at
    })));
  } catch (err) {
    console.error('Get story viewers error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

export default router;

