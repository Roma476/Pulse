CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, email TEXT, pass_hash TEXT NOT NULL, pass_salt TEXT NOT NULL, bio TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, supporter INTEGER NOT NULL DEFAULT 0, avatar_v INTEGER NOT NULL DEFAULT 0, discord_id TEXT, discord_name TEXT);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
CREATE TABLE IF NOT EXISTS playlists (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', tracks TEXT NOT NULL, count INTEGER NOT NULL, cover TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL, hidden INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS playlists_user ON playlists (user_id);
CREATE TABLE IF NOT EXISTS reports (playlist_id TEXT NOT NULL, reporter TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL, PRIMARY KEY (playlist_id, reporter));
CREATE TABLE IF NOT EXISTS attempts (kind TEXT NOT NULL, key TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS attempts_lookup ON attempts (kind, key, at);
CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users (email) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS users_discord ON users (discord_id) WHERE discord_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS oauth (state TEXT PRIMARY KEY, challenge TEXT NOT NULL, ticket_hash TEXT, kind TEXT NOT NULL, user_id INTEGER, back TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'waiting', found_user INTEGER, discord_id TEXT, discord_name TEXT, discord_email TEXT, message TEXT, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS resets (user_id INTEGER PRIMARY KEY, code_hash TEXT NOT NULL, expires INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0);

-- Songs the catalog gets wrong, fixed by hand (see README: "Song fixes").
CREATE TABLE IF NOT EXISTS song_fixes (
  id TEXT PRIMARY KEY,       -- the song's id in Pulse, e.g. "dz:3135556"
  duration INTEGER,          -- its real length in seconds (NULL: leave as is)
  video TEXT,                -- the YouTube video id to play (NULL: search as usual)
  note TEXT                  -- why, for you
);

-- Profile pictures (one per account; base64 of a small JPEG, PNG or WebP).
CREATE TABLE IF NOT EXISTS avatars (
  user_id INTEGER PRIMARY KEY,
  type TEXT NOT NULL,
  data TEXT NOT NULL,
  updated INTEGER NOT NULL
);

-- Artist pages Deezer gets wrong, fixed by hand (see README: "Artist fixes").
CREATE TABLE IF NOT EXISTS artist_fixes (
  artist TEXT NOT NULL,      -- the Deezer artist number, e.g. "123456" (deezer.com/artist/123456)
  item TEXT NOT NULL,        -- "track:<Deezer number>" or "album:<Deezer number>" ("*" for notidal)
  action TEXT NOT NULL,      -- "add" (show it on this artist), "hide" (don't), or "notidal"
  note TEXT,                 -- why, for you
  PRIMARY KEY (artist, item)
);
