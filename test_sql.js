import initSqlJs from 'sql.js';
async function test() {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  db.run("CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL, bio TEXT DEFAULT '', avatar_color TEXT DEFAULT '#6366f1', created_at DATETIME DEFAULT CURRENT_TIMESTAMP)");

  const sql = "INSERT INTO users (username, display_name, email, password, avatar_color) VALUES (?, ?, ?, ?, ?)";
  const params = ['alex', 'Alex', 'alex@example.com', 'hashed', '#000000'];
  db.run(sql, params);

  const rowid = db.exec("SELECT last_insert_rowid()")[0]?.values[0]?.[0];
  console.log("rowid", rowid);
}
test();
