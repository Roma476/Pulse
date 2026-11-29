ALTER TABLE users ADD COLUMN discord_id TEXT;
ALTER TABLE users ADD COLUMN discord_name TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS users_discord ON users (discord_id) WHERE discord_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS oauth (state TEXT PRIMARY KEY, challenge TEXT NOT NULL, ticket_hash TEXT, kind TEXT NOT NULL, user_id INTEGER, back TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'waiting', found_user INTEGER, discord_id TEXT, discord_name TEXT, discord_email TEXT, message TEXT, created INTEGER NOT NULL);
