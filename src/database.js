import initSqlJs from 'sql.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = path.join(__dirname, '..', 'chirp.db');

let db;

export async function initDB() {
  const SQL = await initSqlJs();

  // Load existing database or create new one
  if (fs.existsSync(dbPath)) {
    const buffer = fs.readFileSync(dbPath);
    db = new SQL.Database(buffer);
  } else {
    db = new SQL.Database();
  }

  db.run('PRAGMA foreign_keys = ON');

  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      display_name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      bio TEXT DEFAULT '',
      avatar_color TEXT DEFAULT '#6366f1',
      avatar_url TEXT DEFAULT NULL,
      cover_url TEXT DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      content TEXT NOT NULL,
      media_url TEXT DEFAULT NULL,
      media_type TEXT DEFAULT NULL,
      parent_id INTEGER DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (parent_id) REFERENCES posts(id) ON DELETE CASCADE
    )
  `);

  // Add columns if they don't exist
  try { db.run('ALTER TABLE posts ADD COLUMN media_url TEXT DEFAULT NULL'); } catch (e) { }
  try { db.run('ALTER TABLE posts ADD COLUMN media_type TEXT DEFAULT NULL'); } catch (e) { }
  try { db.run('ALTER TABLE users ADD COLUMN avatar_url TEXT DEFAULT NULL'); } catch (e) { }
  try { db.run('ALTER TABLE users ADD COLUMN cover_url TEXT DEFAULT NULL'); } catch (e) { }

  db.run(`
    CREATE TABLE IF NOT EXISTS likes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      post_id INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
      UNIQUE(user_id, post_id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS follows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      follower_id INTEGER NOT NULL,
      following_id INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (follower_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (following_id) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE(follower_id, following_id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS bookmarks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      post_id INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
      UNIQUE(user_id, post_id)
    )
  `);

  // Reposts
  db.run(`
    CREATE TABLE IF NOT EXISTS reposts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      post_id INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
      UNIQUE(user_id, post_id)
    )
  `);

  // Stories (24 hours)
  db.run(`
    CREATE TABLE IF NOT EXISTS stories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      media_url TEXT NOT NULL,
      media_type TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      expires_at DATETIME NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  // Story views (for seen/unseen + viewer list)
  db.run(`
    CREATE TABLE IF NOT EXISTS story_views (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      story_id INTEGER NOT NULL,
      viewer_id INTEGER NOT NULL,
      viewed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (story_id) REFERENCES stories(id) ON DELETE CASCADE,
      FOREIGN KEY (viewer_id) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE(story_id, viewer_id)
    )
  `);

  // Story highlights
  db.run(`
    CREATE TABLE IF NOT EXISTS story_highlights (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS story_highlight_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      highlight_id INTEGER NOT NULL,
      story_id INTEGER NOT NULL,
      added_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (highlight_id) REFERENCES story_highlights(id) ON DELETE CASCADE,
      FOREIGN KEY (story_id) REFERENCES stories(id) ON DELETE CASCADE,
      UNIQUE(highlight_id, story_id)
    )
  `);

  // Chat system tables
  db.run(`
    CREATE TABLE IF NOT EXISTS conversations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS conversation_participants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE(conversation_id, user_id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id INTEGER NOT NULL,
      sender_id INTEGER NOT NULL,
      content TEXT NOT NULL,
      media_url TEXT DEFAULT NULL,
      media_type TEXT DEFAULT NULL,
      read_at DATETIME DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
      FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  // Add media columns to messages if they don't exist (for existing databases)
  try { db.run('ALTER TABLE messages ADD COLUMN media_url TEXT DEFAULT NULL'); } catch (e) { }
  try { db.run('ALTER TABLE messages ADD COLUMN media_type TEXT DEFAULT NULL'); } catch (e) { }

  // Create indexes (ignore errors if they exist)
  const indexes = [
    'CREATE INDEX IF NOT EXISTS idx_posts_user_id ON posts(user_id)',
    'CREATE INDEX IF NOT EXISTS idx_posts_parent_id ON posts(parent_id)',
    'CREATE INDEX IF NOT EXISTS idx_posts_created_at ON posts(created_at)',
    'CREATE INDEX IF NOT EXISTS idx_likes_post_id ON likes(post_id)',
    'CREATE INDEX IF NOT EXISTS idx_likes_user_id ON likes(user_id)',
    'CREATE INDEX IF NOT EXISTS idx_follows_follower ON follows(follower_id)',
    'CREATE INDEX IF NOT EXISTS idx_follows_following ON follows(following_id)',
    'CREATE INDEX IF NOT EXISTS idx_bookmarks_user ON bookmarks(user_id)',
    'CREATE INDEX IF NOT EXISTS idx_reposts_post_id ON reposts(post_id)',
    'CREATE INDEX IF NOT EXISTS idx_reposts_user_id ON reposts(user_id)',
    'CREATE INDEX IF NOT EXISTS idx_stories_user_id ON stories(user_id)',
    'CREATE INDEX IF NOT EXISTS idx_stories_expires_at ON stories(expires_at)',
    'CREATE INDEX IF NOT EXISTS idx_story_views_story_id ON story_views(story_id)',
    'CREATE INDEX IF NOT EXISTS idx_story_views_viewer_id ON story_views(viewer_id)',
    'CREATE INDEX IF NOT EXISTS idx_story_highlights_user_id ON story_highlights(user_id)',
    'CREATE INDEX IF NOT EXISTS idx_story_highlight_items_hid ON story_highlight_items(highlight_id)',
    'CREATE INDEX IF NOT EXISTS idx_conv_participants_conv ON conversation_participants(conversation_id)',
    'CREATE INDEX IF NOT EXISTS idx_conv_participants_user ON conversation_participants(user_id)',
    'CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id)',
    'CREATE INDEX IF NOT EXISTS idx_messages_sender ON messages(sender_id)',
    'CREATE INDEX IF NOT EXISTS idx_messages_created ON messages(created_at)',
    'CREATE INDEX IF NOT EXISTS idx_conversations_updated ON conversations(updated_at)',
  ];

  for (const idx of indexes) {
    try { db.run(idx); } catch (e) { /* ignore */ }
  }

  saveDB();
  console.log('📦 Database initialized successfully');
}

export function saveDB() {
  const data = db.export();
  const buffer = Buffer.from(data);
  fs.writeFileSync(dbPath, buffer);
}

// Helper to run a query and get all results as objects
export function queryAll(sql, params = []) {
  const stmt = db.prepare(sql);
  if (params.length) stmt.bind(params);
  const results = [];
  while (stmt.step()) {
    results.push(stmt.getAsObject());
  }
  stmt.free();
  return results;
}

// Helper to get a single row
export function queryOne(sql, params = []) {
  const results = queryAll(sql, params);
  return results.length > 0 ? results[0] : null;
}

// Helper to run a statement (INSERT, UPDATE, DELETE)
export function run(sql, params = []) {
  const stmt = db.prepare(sql);
  if (params.length) stmt.bind(params);
  stmt.step();
  stmt.free();
  
  // Capture results BEFORE saveDB(), since db.export() can interfere with internal state
  const lastInsertRowid = db.exec("SELECT last_insert_rowid()")[0]?.values[0]?.[0];
  const changes = db.getRowsModified();
  
  saveDB();
  return { lastInsertRowid, changes };
}

export function getDB() {
  return db;
}

export default { initDB, queryAll, queryOne, run, saveDB, getDB };
