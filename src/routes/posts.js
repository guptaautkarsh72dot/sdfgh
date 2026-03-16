import { Router } from 'express';
import multer from 'multer';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { queryOne, queryAll, run } from '../database.js';
import { authenticate, optionalAuth } from '../middleware.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const uploadsDir = path.join(__dirname, '..', '..', 'uploads');

// Ensure uploads directory exists
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// Configure multer for media uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => {
    const uniqueName = `${Date.now()}-${Math.round(Math.random() * 1E9)}${path.extname(file.originalname)}`;
    cb(null, uniqueName);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB limit
  fileFilter: (req, file, cb) => {
    const allowedVideo = /mp4|webm|mov|avi|mkv|ogg/;
    const allowedImage = /jpg|jpeg|png|gif|webp|heic/;
    const ext = path.extname(file.originalname).toLowerCase();
    
    const isVideo = allowedVideo.test(ext) && file.mimetype.startsWith('video/');
    const isImage = allowedImage.test(ext) && file.mimetype.startsWith('image/');

    if (isVideo || isImage) {
      cb(null, true);
    } else {
      cb(new Error('Only images and video files are allowed'));
    }
  }
});

const router = Router();

const MAX_POST_LENGTH = 500;

// Create a post (with optional media)
router.post('/', authenticate, upload.single('media'), (req, res) => {
  try {
    const { content, parentId } = req.body;

    if (!content || !content.trim()) {
      return res.status(400).json({ error: 'Post content is required' });
    }

    if (content.length > MAX_POST_LENGTH) {
      return res.status(400).json({ error: `Post exceeds ${MAX_POST_LENGTH} characters` });
    }

    if (parentId) {
      const parentPost = queryOne('SELECT id FROM posts WHERE id = ?', [parentId]);
      if (!parentPost) {
        return res.status(404).json({ error: 'Parent post not found' });
      }
    }

    const mediaUrl = req.file ? `/uploads/${req.file.filename}` : null;
    let mediaType = null;

    if (req.file) {
      mediaType = req.file.mimetype.startsWith('video/') ? 'video' : 'image';
    }

    const result = run(
      'INSERT INTO posts (user_id, content, media_url, media_type, parent_id) VALUES (?, ?, ?, ?, ?)',
      [req.userId, content.trim(), mediaUrl, mediaType, parentId || null]
    );

    const post = getPostById(result.lastInsertRowid, req.userId);
    res.status(201).json(post);
  } catch (err) {
    console.error('Create post error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Get feed (posts from followed users + own posts)
router.get('/feed', authenticate, (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const offset = (page - 1) * limit;

    const posts = queryAll(`
      SELECT 
        p.id, p.content, p.media_url, p.media_type, p.parent_id, p.created_at,
        u.id as user_id, u.username, u.display_name, u.avatar_color, u.avatar_url,
        (SELECT COUNT(*) FROM likes WHERE post_id = p.id) as likes_count,
        (SELECT COUNT(*) FROM posts AS rp WHERE rp.parent_id = p.id) as replies_count,
        (SELECT COUNT(*) FROM bookmarks WHERE post_id = p.id) as bookmarks_count,
        (SELECT COUNT(*) FROM reposts WHERE post_id = p.id) as reposts_count,
        CASE WHEN EXISTS(SELECT 1 FROM likes WHERE post_id = p.id AND user_id = ?) THEN 1 ELSE 0 END as is_liked,
        CASE WHEN EXISTS(SELECT 1 FROM bookmarks WHERE post_id = p.id AND user_id = ?) THEN 1 ELSE 0 END as is_bookmarked,
        CASE WHEN EXISTS(SELECT 1 FROM reposts WHERE post_id = p.id AND user_id = ?) THEN 1 ELSE 0 END as is_reposted
      FROM posts p
      JOIN users u ON p.user_id = u.id
      WHERE p.parent_id IS NULL
        AND (p.user_id = ? OR p.user_id IN (SELECT following_id FROM follows WHERE follower_id = ?))
      ORDER BY p.created_at DESC
      LIMIT ? OFFSET ?
    `, [req.userId, req.userId, req.userId, req.userId, req.userId, limit, offset]);

    const total = queryOne(`
      SELECT COUNT(*) as count FROM posts p
      WHERE p.parent_id IS NULL
        AND (p.user_id = ? OR p.user_id IN (SELECT following_id FROM follows WHERE follower_id = ?))
    `, [req.userId, req.userId]);

    res.json({
      posts: posts.map(formatPost),
      pagination: { page, limit, total: total.count, pages: Math.ceil(total.count / limit) }
    });
  } catch (err) {
    console.error('Get feed error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Get explore (all posts)
router.get('/explore', optionalAuth, (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const offset = (page - 1) * limit;
    const userId = req.userId || 0;

    const posts = queryAll(`
      SELECT 
        p.id, p.content, p.media_url, p.media_type, p.parent_id, p.created_at,
        u.id as user_id, u.username, u.display_name, u.avatar_color, u.avatar_url,
        (SELECT COUNT(*) FROM likes WHERE post_id = p.id) as likes_count,
        (SELECT COUNT(*) FROM posts AS rp WHERE rp.parent_id = p.id) as replies_count,
        (SELECT COUNT(*) FROM bookmarks WHERE post_id = p.id) as bookmarks_count,
        (SELECT COUNT(*) FROM reposts WHERE post_id = p.id) as reposts_count,
        CASE WHEN EXISTS(SELECT 1 FROM likes WHERE post_id = p.id AND user_id = ?) THEN 1 ELSE 0 END as is_liked,
        CASE WHEN EXISTS(SELECT 1 FROM bookmarks WHERE post_id = p.id AND user_id = ?) THEN 1 ELSE 0 END as is_bookmarked,
        CASE WHEN EXISTS(SELECT 1 FROM reposts WHERE post_id = p.id AND user_id = ?) THEN 1 ELSE 0 END as is_reposted
      FROM posts p
      JOIN users u ON p.user_id = u.id
      WHERE p.parent_id IS NULL
      ORDER BY p.created_at DESC
      LIMIT ? OFFSET ?
    `, [userId, userId, userId, limit, offset]);

    const total = queryOne('SELECT COUNT(*) as count FROM posts WHERE parent_id IS NULL', []);

    res.json({
      posts: posts.map(formatPost),
      pagination: { page, limit, total: total.count, pages: Math.ceil(total.count / limit) }
    });
  } catch (err) {
    console.error('Get explore error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Get single post with replies + ancestor thread chain
router.get('/:id', optionalAuth, (req, res) => {
  try {
    const userId = req.userId || 0;
    const post = getPostById(req.params.id, userId);

    if (!post) return res.status(404).json({ error: 'Post not found' });

    // Build ancestor chain (walk up parent_id until root)
    const ancestors = [];
    let currentParentId = post.parentId;
    while (currentParentId) {
      const parent = getPostById(currentParentId, userId);
      if (!parent) break;
      ancestors.unshift(parent); // prepend so oldest is first
      currentParentId = parent.parentId;
    }

    const replies = queryAll(`
      SELECT 
        p.id, p.content, p.media_url, p.media_type, p.parent_id, p.created_at,
        u.id as user_id, u.username, u.display_name, u.avatar_color, u.avatar_url,
        (SELECT COUNT(*) FROM likes WHERE post_id = p.id) as likes_count,
        (SELECT COUNT(*) FROM posts AS rp WHERE rp.parent_id = p.id) as replies_count,
        (SELECT COUNT(*) FROM bookmarks WHERE post_id = p.id) as bookmarks_count,
        (SELECT COUNT(*) FROM reposts WHERE post_id = p.id) as reposts_count,
        CASE WHEN EXISTS(SELECT 1 FROM likes WHERE post_id = p.id AND user_id = ?) THEN 1 ELSE 0 END as is_liked,
        CASE WHEN EXISTS(SELECT 1 FROM bookmarks WHERE post_id = p.id AND user_id = ?) THEN 1 ELSE 0 END as is_bookmarked,
        CASE WHEN EXISTS(SELECT 1 FROM reposts WHERE post_id = p.id AND user_id = ?) THEN 1 ELSE 0 END as is_reposted
      FROM posts p
      JOIN users u ON p.user_id = u.id
      WHERE p.parent_id = ?
      ORDER BY p.created_at ASC
    `, [userId, userId, userId, req.params.id]);

    res.json({ post, ancestors, replies: replies.map(formatPost) });
  } catch (err) {
    console.error('Get post error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Delete a post
router.delete('/:id', authenticate, (req, res) => {
  try {
    const post = queryOne('SELECT * FROM posts WHERE id = ?', [req.params.id]);
    if (!post) return res.status(404).json({ error: 'Post not found' });
    if (post.user_id !== req.userId) return res.status(403).json({ error: 'Not authorized' });

    // Delete associated media file
    if (post.media_url) {
      const filePath = path.join(__dirname, '..', '..', post.media_url);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    }

    run('DELETE FROM posts WHERE id = ?', [req.params.id]);
    res.json({ message: 'Post deleted' });
  } catch (err) {
    console.error('Delete post error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Like/unlike a post
router.post('/:id/like', authenticate, (req, res) => {
  try {
    const post = queryOne('SELECT id FROM posts WHERE id = ?', [req.params.id]);
    if (!post) return res.status(404).json({ error: 'Post not found' });

    const existing = queryOne('SELECT id FROM likes WHERE user_id = ? AND post_id = ?', [req.userId, req.params.id]);

    if (existing) {
      run('DELETE FROM likes WHERE id = ?', [existing.id]);
    } else {
      run('INSERT INTO likes (user_id, post_id) VALUES (?, ?)', [req.userId, req.params.id]);
    }

    const likesCount = queryOne('SELECT COUNT(*) as count FROM likes WHERE post_id = ?', [req.params.id]);
    res.json({ liked: !existing, likes_count: likesCount.count });
  } catch (err) {
    console.error('Like error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Bookmark/unbookmark a post
router.post('/:id/bookmark', authenticate, (req, res) => {
  try {
    const post = queryOne('SELECT id FROM posts WHERE id = ?', [req.params.id]);
    if (!post) return res.status(404).json({ error: 'Post not found' });

    const existing = queryOne('SELECT id FROM bookmarks WHERE user_id = ? AND post_id = ?', [req.userId, req.params.id]);

    if (existing) {
      run('DELETE FROM bookmarks WHERE id = ?', [existing.id]);
    } else {
      run('INSERT INTO bookmarks (user_id, post_id) VALUES (?, ?)', [req.userId, req.params.id]);
    }

    const bookmarksCount = queryOne('SELECT COUNT(*) as count FROM bookmarks WHERE post_id = ?', [req.params.id]);
    res.json({ bookmarked: !existing, bookmarks_count: bookmarksCount.count });
  } catch (err) {
    console.error('Bookmark error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Repost/unrepost a post
router.post('/:id/repost', authenticate, (req, res) => {
  try {
    const post = queryOne('SELECT id FROM posts WHERE id = ?', [req.params.id]);
    if (!post) return res.status(404).json({ error: 'Post not found' });

    const existing = queryOne('SELECT id FROM reposts WHERE user_id = ? AND post_id = ?', [req.userId, req.params.id]);

    if (existing) {
      run('DELETE FROM reposts WHERE id = ?', [existing.id]);
    } else {
      run('INSERT INTO reposts (user_id, post_id) VALUES (?, ?)', [req.userId, req.params.id]);
    }

    const repostsCount = queryOne('SELECT COUNT(*) as count FROM reposts WHERE post_id = ?', [req.params.id]);
    res.json({ reposted: !existing, reposts_count: repostsCount.count });
  } catch (err) {
    console.error('Repost error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

function getPostById(id, userId = 0) {
  const post = queryOne(`
    SELECT 
      p.id, p.content, p.media_url, p.media_type, p.parent_id, p.created_at,
      u.id as user_id, u.username, u.display_name, u.avatar_color, u.avatar_url,
      (SELECT COUNT(*) FROM likes WHERE post_id = p.id) as likes_count,
      (SELECT COUNT(*) FROM posts AS rp WHERE rp.parent_id = p.id) as replies_count,
      (SELECT COUNT(*) FROM bookmarks WHERE post_id = p.id) as bookmarks_count,
      (SELECT COUNT(*) FROM reposts WHERE post_id = p.id) as reposts_count,
      CASE WHEN EXISTS(SELECT 1 FROM likes WHERE post_id = p.id AND user_id = ?) THEN 1 ELSE 0 END as is_liked,
      CASE WHEN EXISTS(SELECT 1 FROM bookmarks WHERE post_id = p.id AND user_id = ?) THEN 1 ELSE 0 END as is_bookmarked,
      CASE WHEN EXISTS(SELECT 1 FROM reposts WHERE post_id = p.id AND user_id = ?) THEN 1 ELSE 0 END as is_reposted
    FROM posts p
    JOIN users u ON p.user_id = u.id
    WHERE p.id = ?
  `, [userId, userId, userId, id]);

  return post ? formatPost(post) : null;
}

function formatPost(post) {
  return {
    id: post.id,
    content: post.content,
    mediaUrl: post.media_url || null,
    mediaType: post.media_type || null,
    parentId: post.parent_id,
    createdAt: post.created_at,
    likesCount: post.likes_count,
    repliesCount: post.replies_count,
    bookmarksCount: post.bookmarks_count,
    repostsCount: post.reposts_count || 0,
    isLiked: !!post.is_liked,
    isBookmarked: !!post.is_bookmarked,
    isReposted: !!post.is_reposted,
    user: {
      id: post.user_id,
      username: post.username,
      displayName: post.display_name,
      avatarColor: post.avatar_color,
      avatarUrl: post.avatar_url || null
    }
  };
}

export default router;
