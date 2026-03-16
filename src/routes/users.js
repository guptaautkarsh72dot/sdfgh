import { Router } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { queryOne, queryAll, run } from '../database.js';
import { authenticate, optionalAuth } from '../middleware.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const uploadsDir = path.join(__dirname, '..', '..', 'uploads');
const avatarsDir = path.join(uploadsDir, 'avatars');
const coversDir = path.join(uploadsDir, 'covers');

// Ensure directories exist
[avatarsDir, coversDir].forEach(dir => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

// Configure multer for avatar uploads
const avatarStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, avatarsDir),
  filename: (req, file, cb) => {
    const uniqueName = `avatar-${req.userId}-${Date.now()}${path.extname(file.originalname)}`;
    cb(null, uniqueName);
  }
});

const avatarUpload = multer({
  storage: avatarStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowedImage = /jpg|jpeg|png|gif|webp|heic/;
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowedImage.test(ext) && file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error('Only image files are allowed'));
  }
});

// Configure multer for cover uploads
const coverStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, coversDir),
  filename: (req, file, cb) => {
    const uniqueName = `cover-${req.userId}-${Date.now()}${path.extname(file.originalname)}`;
    cb(null, uniqueName);
  }
});

const coverUpload = multer({
  storage: coverStorage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB for covers
  fileFilter: (req, file, cb) => {
    const allowedImage = /jpg|jpeg|png|gif|webp|heic/;
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowedImage.test(ext) && file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error('Only image files are allowed'));
  }
});

const router = Router();

const USER_SELECT = 'id, username, display_name, email, bio, avatar_color, avatar_url, cover_url, created_at';
const USER_PUBLIC_SELECT = 'id, username, display_name, bio, avatar_color, avatar_url, cover_url, created_at';

function formatUserResponse(user) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    email: user.email,
    bio: user.bio,
    avatarColor: user.avatar_color,
    avatarUrl: user.avatar_url || null,
    coverUrl: user.cover_url || null,
    createdAt: user.created_at
  };
}

// Get user profile
router.get('/:username', optionalAuth, (req, res) => {
  try {
    const user = queryOne(
      `SELECT ${USER_PUBLIC_SELECT} FROM users WHERE username = ?`,
      [req.params.username.toLowerCase()]
    );

    if (!user) return res.status(404).json({ error: 'User not found' });

    const postsCount = queryOne('SELECT COUNT(*) as count FROM posts WHERE user_id = ? AND parent_id IS NULL', [user.id]);
    const followingCount = queryOne('SELECT COUNT(*) as count FROM follows WHERE follower_id = ?', [user.id]);
    const followersCount = queryOne('SELECT COUNT(*) as count FROM follows WHERE following_id = ?', [user.id]);

    let isFollowing = false;
    if (req.userId) {
      isFollowing = !!queryOne(
        'SELECT 1 as found FROM follows WHERE follower_id = ? AND following_id = ?',
        [req.userId, user.id]
      );
    }

    res.json({
      id: user.id,
      username: user.username,
      displayName: user.display_name,
      bio: user.bio,
      avatarColor: user.avatar_color,
      avatarUrl: user.avatar_url || null,
      coverUrl: user.cover_url || null,
      createdAt: user.created_at,
      postsCount: postsCount.count,
      followingCount: followingCount.count,
      followersCount: followersCount.count,
      isFollowing,
      isOwn: req.userId === user.id
    });
  } catch (err) {
    console.error('Get user error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Helper to format a post row consistently (matches posts.js format)
function formatUserPost(post) {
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

// Get user's posts
router.get('/:username/posts', optionalAuth, (req, res) => {
  try {
    const user = queryOne('SELECT id FROM users WHERE username = ?', [req.params.username.toLowerCase()]);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const offset = (page - 1) * limit;
    const userId = req.userId || 0;
    const tab = req.query.tab || 'posts';

    // Common SELECT fields for all tabs
    const selectFields = `
      p.id, p.content, p.media_url, p.media_type, p.parent_id, p.created_at,
      u.id as user_id, u.username, u.display_name, u.avatar_color, u.avatar_url,
      (SELECT COUNT(*) FROM likes WHERE post_id = p.id) as likes_count,
      (SELECT COUNT(*) FROM posts AS rp WHERE rp.parent_id = p.id) as replies_count,
      (SELECT COUNT(*) FROM bookmarks WHERE post_id = p.id) as bookmarks_count,
      (SELECT COUNT(*) FROM reposts WHERE post_id = p.id) as reposts_count,
      CASE WHEN EXISTS(SELECT 1 FROM likes WHERE post_id = p.id AND user_id = ?) THEN 1 ELSE 0 END as is_liked,
      CASE WHEN EXISTS(SELECT 1 FROM bookmarks WHERE post_id = p.id AND user_id = ?) THEN 1 ELSE 0 END as is_bookmarked,
      CASE WHEN EXISTS(SELECT 1 FROM reposts WHERE post_id = p.id AND user_id = ?) THEN 1 ELSE 0 END as is_reposted
    `;

    let query = '';

    if (tab === 'posts') {
      query = `
        SELECT ${selectFields}
        FROM posts p JOIN users u ON p.user_id = u.id
        WHERE p.user_id = ${user.id} AND p.parent_id IS NULL
        ORDER BY p.created_at DESC LIMIT ? OFFSET ?
      `;
    } else if (tab === 'replies') {
      query = `
        SELECT ${selectFields}
        FROM posts p JOIN users u ON p.user_id = u.id
        WHERE p.user_id = ${user.id} AND p.parent_id IS NOT NULL
        ORDER BY p.created_at DESC LIMIT ? OFFSET ?
      `;
    } else if (tab === 'likes') {
      query = `
        SELECT ${selectFields}
        FROM posts p JOIN users u ON p.user_id = u.id
        JOIN likes l ON p.id = l.post_id AND l.user_id = ${user.id}
        ORDER BY l.created_at DESC LIMIT ? OFFSET ?
      `;
    } else if (tab === 'reposts') {
      query = `
        SELECT ${selectFields}
        FROM posts p JOIN users u ON p.user_id = u.id
        JOIN reposts r ON p.id = r.post_id AND r.user_id = ${user.id}
        ORDER BY r.created_at DESC LIMIT ? OFFSET ?
      `;
    } else {
      // bookmarks
      query = `
        SELECT ${selectFields}
        FROM posts p JOIN users u ON p.user_id = u.id
        JOIN bookmarks b ON p.id = b.post_id AND b.user_id = ${user.id}
        ORDER BY b.created_at DESC LIMIT ? OFFSET ?
      `;
    }

    const posts = queryAll(query, [userId, userId, userId, limit, offset]);

    res.json({
      posts: posts.map(formatUserPost)
    });
  } catch (err) {
    console.error('Get user posts error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Update profile
router.put('/profile/update', authenticate, (req, res) => {
  try {
    const { displayName, bio } = req.body;
    if (displayName && displayName.length > 50) return res.status(400).json({ error: 'Display name too long' });
    if (bio && bio.length > 160) return res.status(400).json({ error: 'Bio must be 160 characters or less' });

    if (displayName !== undefined) run('UPDATE users SET display_name = ? WHERE id = ?', [displayName, req.userId]);
    if (bio !== undefined) run('UPDATE users SET bio = ? WHERE id = ?', [bio, req.userId]);

    const user = queryOne(`SELECT ${USER_SELECT} FROM users WHERE id = ?`, [req.userId]);
    res.json(formatUserResponse(user));
  } catch (err) {
    console.error('Update profile error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Upload/change avatar
router.post('/profile/avatar', authenticate, avatarUpload.single('avatar'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No image file provided' });

    const currentUser = queryOne('SELECT avatar_url FROM users WHERE id = ?', [req.userId]);
    if (currentUser && currentUser.avatar_url) {
      const oldPath = path.join(__dirname, '..', '..', currentUser.avatar_url);
      if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
    }

    const avatarUrl = `/uploads/avatars/${req.file.filename}`;
    run('UPDATE users SET avatar_url = ? WHERE id = ?', [avatarUrl, req.userId]);

    const user = queryOne(`SELECT ${USER_SELECT} FROM users WHERE id = ?`, [req.userId]);
    res.json(formatUserResponse(user));
  } catch (err) {
    console.error('Upload avatar error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Remove avatar
router.delete('/profile/avatar', authenticate, (req, res) => {
  try {
    const currentUser = queryOne('SELECT avatar_url FROM users WHERE id = ?', [req.userId]);
    if (currentUser && currentUser.avatar_url) {
      const oldPath = path.join(__dirname, '..', '..', currentUser.avatar_url);
      if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
    }
    run('UPDATE users SET avatar_url = NULL WHERE id = ?', [req.userId]);
    const user = queryOne(`SELECT ${USER_SELECT} FROM users WHERE id = ?`, [req.userId]);
    res.json(formatUserResponse(user));
  } catch (err) {
    console.error('Remove avatar error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Upload/change cover image
router.post('/profile/cover', authenticate, coverUpload.single('cover'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No image file provided' });

    const currentUser = queryOne('SELECT cover_url FROM users WHERE id = ?', [req.userId]);
    if (currentUser && currentUser.cover_url) {
      const oldPath = path.join(__dirname, '..', '..', currentUser.cover_url);
      if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
    }

    const coverUrl = `/uploads/covers/${req.file.filename}`;
    run('UPDATE users SET cover_url = ? WHERE id = ?', [coverUrl, req.userId]);

    const user = queryOne(`SELECT ${USER_SELECT} FROM users WHERE id = ?`, [req.userId]);
    res.json(formatUserResponse(user));
  } catch (err) {
    console.error('Upload cover error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Remove cover image
router.delete('/profile/cover', authenticate, (req, res) => {
  try {
    const currentUser = queryOne('SELECT cover_url FROM users WHERE id = ?', [req.userId]);
    if (currentUser && currentUser.cover_url) {
      const oldPath = path.join(__dirname, '..', '..', currentUser.cover_url);
      if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
    }
    run('UPDATE users SET cover_url = NULL WHERE id = ?', [req.userId]);
    const user = queryOne(`SELECT ${USER_SELECT} FROM users WHERE id = ?`, [req.userId]);
    res.json(formatUserResponse(user));
  } catch (err) {
    console.error('Remove cover error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Follow/unfollow
router.post('/:username/follow', authenticate, (req, res) => {
  try {
    const targetUser = queryOne('SELECT id FROM users WHERE username = ?', [req.params.username.toLowerCase()]);
    if (!targetUser) return res.status(404).json({ error: 'User not found' });
    if (targetUser.id === req.userId) return res.status(400).json({ error: 'Cannot follow yourself' });

    const existing = queryOne('SELECT id FROM follows WHERE follower_id = ? AND following_id = ?', [req.userId, targetUser.id]);

    if (existing) run('DELETE FROM follows WHERE id = ?', [existing.id]);
    else run('INSERT INTO follows (follower_id, following_id) VALUES (?, ?)', [req.userId, targetUser.id]);

    const followersCount = queryOne('SELECT COUNT(*) as count FROM follows WHERE following_id = ?', [targetUser.id]);
    res.json({ following: !existing, followers_count: followersCount.count });
  } catch (err) {
    console.error('Follow error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Get followers
router.get('/:username/followers', optionalAuth, (req, res) => {
  try {
    const user = queryOne('SELECT id FROM users WHERE username = ?', [req.params.username.toLowerCase()]);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const followers = queryAll(`
      SELECT u.id, u.username, u.display_name, u.bio, u.avatar_color, u.avatar_url,
        CASE WHEN EXISTS(SELECT 1 FROM follows WHERE follower_id = ? AND following_id = u.id) THEN 1 ELSE 0 END as is_following
      FROM follows f JOIN users u ON f.follower_id = u.id
      WHERE f.following_id = ? ORDER BY f.created_at DESC
    `, [req.userId || 0, user.id]);

    res.json(followers.map(u => ({
      id: u.id, username: u.username, displayName: u.display_name, bio: u.bio,
      avatarColor: u.avatar_color, avatarUrl: u.avatar_url || null, isFollowing: !!u.is_following
    })));
  } catch (err) {
    console.error('Get followers error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Get following
router.get('/:username/following', optionalAuth, (req, res) => {
  try {
    const user = queryOne('SELECT id FROM users WHERE username = ?', [req.params.username.toLowerCase()]);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const following = queryAll(`
      SELECT u.id, u.username, u.display_name, u.bio, u.avatar_color, u.avatar_url,
        CASE WHEN EXISTS(SELECT 1 FROM follows WHERE follower_id = ? AND following_id = u.id) THEN 1 ELSE 0 END as is_following
      FROM follows f JOIN users u ON f.following_id = u.id
      WHERE f.follower_id = ? ORDER BY f.created_at DESC
    `, [req.userId || 0, user.id]);

    res.json(following.map(u => ({
      id: u.id, username: u.username, displayName: u.display_name, bio: u.bio,
      avatarColor: u.avatar_color, avatarUrl: u.avatar_url || null, isFollowing: !!u.is_following
    })));
  } catch (err) {
    console.error('Get following error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Search users
router.get('/', optionalAuth, (req, res) => {
  try {
    const query = req.query.q;
    if (!query || query.length < 2) {
      const users = queryAll(`
        SELECT id, username, display_name, bio, avatar_color, avatar_url,
          CASE WHEN EXISTS(SELECT 1 FROM follows WHERE follower_id = ? AND following_id = users.id) THEN 1 ELSE 0 END as is_following
        FROM users WHERE id != ?
        ORDER BY (SELECT COUNT(*) FROM follows WHERE following_id = users.id) DESC LIMIT 10
      `, [req.userId || 0, req.userId || 0]);

      return res.json(users.map(u => ({
        id: u.id, username: u.username, displayName: u.display_name, bio: u.bio,
        avatarColor: u.avatar_color, avatarUrl: u.avatar_url || null, isFollowing: !!u.is_following
      })));
    }

    const users = queryAll(`
      SELECT id, username, display_name, bio, avatar_color, avatar_url,
        CASE WHEN EXISTS(SELECT 1 FROM follows WHERE follower_id = ? AND following_id = users.id) THEN 1 ELSE 0 END as is_following
      FROM users WHERE username LIKE ? OR display_name LIKE ? LIMIT 20
    `, [req.userId || 0, `%${query}%`, `%${query}%`]);

    res.json(users.map(u => ({
      id: u.id, username: u.username, displayName: u.display_name, bio: u.bio,
      avatarColor: u.avatar_color, avatarUrl: u.avatar_url || null, isFollowing: !!u.is_following
    })));
  } catch (err) {
    console.error('Search users error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

export default router;
