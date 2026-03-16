import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { queryOne, queryAll, run } from '../database.js';
import { generateToken, authenticate } from '../middleware.js';

const router = Router();

const AVATAR_COLORS = [
  '#6366f1', '#8b5cf6', '#a855f7', '#d946ef', '#ec4899',
  '#f43f5e', '#ef4444', '#f97316', '#eab308', '#22c55e',
  '#14b8a6', '#06b6d4', '#3b82f6', '#6366f1'
];

// Register
router.post('/register', async (req, res) => {
  try {
    const { username, displayName, email, password } = req.body;

    if (!username || !displayName || !email || !password) {
      return res.status(400).json({ error: 'All fields are required' });
    }

    if (username.length < 3 || username.length > 20) {
      return res.status(400).json({ error: 'Username must be 3-20 characters' });
    }

    if (!/^[a-zA-Z0-9_]+$/.test(username)) {
      return res.status(400).json({ error: 'Username can only contain letters, numbers, and underscores' });
    }

    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const existingUser = queryOne('SELECT id FROM users WHERE username = ? OR email = ?', [username.toLowerCase(), email.toLowerCase()]);
    if (existingUser) {
      return res.status(400).json({ error: 'Username or email already taken' });
    }

    const hashedPassword = await bcrypt.hash(password, 12);
    const avatarColor = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];

    const result = run(
      'INSERT INTO users (username, display_name, email, password, avatar_color) VALUES (?, ?, ?, ?, ?)',
      [username.toLowerCase(), displayName, email.toLowerCase(), hashedPassword, avatarColor]
    );

    const userId = result.lastInsertRowid;
    const token = generateToken(userId);
    const user = queryOne('SELECT id, username, display_name, email, bio, avatar_color, avatar_url, cover_url, created_at FROM users WHERE id = ?', [userId]);

    if (!user) {
      return res.status(500).json({ error: 'Failed to create user' });
    }

    res.status(201).json({ token, user: formatUser(user) });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Login
router.post('/login', async (req, res) => {
  try {
    const { login, password } = req.body;

    if (!login || !password) {
      return res.status(400).json({ error: 'All fields are required' });
    }

    const user = queryOne(
      'SELECT * FROM users WHERE username = ? OR email = ?',
      [login.toLowerCase(), login.toLowerCase()]
    );

    if (!user) {
      return res.status(400).json({ error: 'Invalid credentials' });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(400).json({ error: 'Invalid credentials' });
    }

    const token = generateToken(user.id);

    res.json({ token, user: formatUser(user) });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Get current user
router.get('/me', authenticate, (req, res) => {
  try {
    const user = queryOne(
      'SELECT id, username, display_name, email, bio, avatar_color, avatar_url, cover_url, created_at FROM users WHERE id = ?',
      [req.userId]
    );

    if (!user) return res.status(404).json({ error: 'User not found' });

    const postsCount = queryOne('SELECT COUNT(*) as count FROM posts WHERE user_id = ? AND parent_id IS NULL', [req.userId]);
    const followingCount = queryOne('SELECT COUNT(*) as count FROM follows WHERE follower_id = ?', [req.userId]);
    const followersCount = queryOne('SELECT COUNT(*) as count FROM follows WHERE following_id = ?', [req.userId]);

    res.json({
      ...formatUser(user),
      postsCount: postsCount.count,
      followingCount: followingCount.count,
      followersCount: followersCount.count
    });
  } catch (err) {
    console.error('Get me error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

function formatUser(user) {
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

export default router;
