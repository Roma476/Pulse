// Pulse accounts and public playlists.
//
// A Cloudflare Worker with a D1 database (binding name: DB). See server/README.md.
//
// What it stores: your username, your email address (only used to send you a code if you
// forget your password; never shown to anyone), a salted hash of your password (never the
// password), sign-in sessions (only a hash of each session key), your profile text, and
// the playlists you make public. Deleting your account deletes all of it.
//
// Sending email goes through EmailJS (your own Gmail, no domain or postal address
// needed): EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID, EMAILJS_PUBLIC_KEY and the secret
// EMAILJS_PRIVATE_KEY. Brevo (BREVO_API_KEY + MAIL_FROM) or Resend (RESEND_API_KEY +
// MAIL_FROM) work too. See server/README.md.

const ALLOWED_ORIGINS = ["https://listen2pulse.github.io", "https://mercy123xz.github.io", "https://pulse.is-a.software", "https://pulse-player-a4c.pages.dev", "https://www.listen2pulse.run.place", "https://listen2pulse.pages.dev"];

// Limits
const MAX_BODY = 1_500_000; // bytes
const MAX_TRACKS = 2000;
const MAX_PLAYLISTS = 200; // public playlists per account
const SESSION_DAYS = 90;
const PBKDF2_ITERATIONS = 100_000; // the most Workers allow
const SIGNUPS_PER_IP_PER_HOUR = 5;
const FAILED_LOGINS_PER_15_MIN = 10;
const HIDE_AFTER_REPORTS = 3;
const RESET_MINUTES = 15; // how long a reset code works
const RESET_TRIES = 5; // wrong codes before it stops working
const RESET_MAILS_PER_IP_PER_HOUR = 5;
const RESET_MAILS_PER_ACCOUNT_PER_HOUR = 3;
const RESET_CHECKS_PER_IP_PER_15_MIN = 20;
const MAX_AVATAR = 200_000; // bytes; the app sends a 256×256 JPEG of about 20–40 KB
const AVATAR_CHANGES_PER_HOUR = 10;
const TIDAL_LOOKUPS_PER_HOUR = 600; // per IP; about one per song played that Deezer doesn't have
const ARTIST_CHECKS_PER_HOUR = 300; // per IP; one per artist page opened (cached for a day)

// Pictures may only come from the music services Pulse uses, so a published playlist
// can't make other people's Pulse load pictures from (and reveal them to) any server.
const PICTURE_HOSTS = [/^cdn-images\.dzcdn\.net$/, /^e-cdns-images\.dzcdn\.net$/, /^i\.ytimg\.com$/, /^i\.scdn\.co$/, /^is\d+-ssl\.mzstatic\.com$/, /^i\d*\.sndcdn\.com$/];

const RESERVED = new Set([
  "admin", "administrator", "pulse", "support", "help", "official", "staff", "mod", "moderator", "root", "system",
  "api", "www", "settings", "login", "signup", "me", "user", "users", "null", "undefined", "deezer", "spotify", "youtube",
]);

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    // DEV_ORIGIN: a local copy of the website, for testing (server/serve.mjs sets it).
    const allowed = env.DEV_ORIGIN ? [...ALLOWED_ORIGINS, env.DEV_ORIGIN] : ALLOWED_ORIGINS;
    const cors = {
      // The app sends no Origin. Pulse's own website reads public pages and can sign in.
      "Access-Control-Allow-Origin": allowed.includes(origin) ? origin : ALLOWED_ORIGINS[0],
      "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Max-Age": "86400",
      Vary: "Origin",
    };
    const reply = (status, data) =>
      new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    // Changes come from the app or from Pulse's own website: any other website can't sign
    // in or change anything for you. (Sign-ins are a key sent in a header, not a cookie, so
    // another site can't borrow one either.)
    if (request.method !== "GET" && origin && !allowed.includes(origin)) return reply(403, { error: "Not allowed from a website." });

    try {
      const url = new URL(request.url);
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const ctx = { env, request, ip, reply, cors, web: !!origin, now: Math.floor(Date.now() / 1000) };
      return await route(ctx, request.method, url.pathname.replace(/\/+$/, "") || "/");
    } catch (e) {
      if (e instanceof Reply) return reply(e.status, { error: e.message });
      console.error(e);
      return reply(500, { error: "Something went wrong on the server. Please try again." });
    }
  },
};

class Reply extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, message) => {
  throw new Reply(status, message);
};

async function route(c, method, path) {
  const m = (re) => path.match(re);
  let p;
  if (method === "GET" && path === "/") return c.reply(200, { ok: true, service: "pulse-accounts" });
  if (method === "POST" && path === "/signup") return signup(c);
  if (method === "POST" && path === "/login") return login(c);
  if (method === "POST" && path === "/logout") return logout(c);
  if (method === "GET" && path === "/me") return me(c);
  if (method === "PUT" && path === "/me") return updateMe(c);
  if (method === "POST" && path === "/me/password") return changePassword(c);
  if (method === "DELETE" && path === "/me") return deleteMe(c);
  if (method === "PUT" && path === "/me/avatar") return setAvatar(c);
  if (method === "DELETE" && path === "/me/avatar") return removeAvatar(c);
  if (method === "GET" && (p = m(/^\/avatars\/([A-Za-z0-9_.]{1,20})$/))) return getAvatar(c, p[1]);
  if (method === "PUT" && path === "/me/email") return changeEmail(c);
  if (method === "DELETE" && path === "/me/discord") return discordDisconnect(c);
  if (method === "POST" && path === "/auth/start") return authStart(c);
  if (method === "GET" && path === "/auth/discord/callback") return discordCallback(c);
  if (method === "POST" && path === "/auth/claim") return authClaim(c);
  if (method === "POST" && path === "/auth/finish") return authFinish(c);
  if (method === "POST" && path === "/reset/start") return resetStart(c);
  if (method === "POST" && path === "/reset/finish") return resetFinish(c);
  if (method === "POST" && path === "/playlists") return publish(c);
  if ((p = m(/^\/playlists\/([A-Za-z0-9]{10})$/))) {
    if (method === "GET") return getPlaylist(c, p[1]);
    if (method === "PUT") return updatePlaylist(c, p[1]);
    if (method === "DELETE") return deletePlaylist(c, p[1]);
  }
  if (method === "GET" && (p = m(/^\/users\/([A-Za-z0-9_.]{1,20})$/))) return getUser(c, p[1]);
  if (method === "GET" && path === "/search") return searchUsers(c);
  if (method === "POST" && path === "/report") return report(c);
  if (method === "GET" && path === "/fixes") return songFixes(c);
  if (method === "GET" && path === "/supporters") return supporters(c);
  if (method === "GET" && path === "/tidal/search") return tidalSearch(c);
  if (method === "GET" && path === "/artist-extra") return artistExtra(c);
  fail(404, "Not found.");
}

// ---------------------------------------------------------------- helpers

async function body(c) {
  const text = await c.request.text();
  if (text.length > MAX_BODY) fail(413, "That's too big.");
  try {
    const b = JSON.parse(text);
    if (!b || typeof b !== "object" || Array.isArray(b)) throw 0;
    return b;
  } catch {
    fail(400, "Couldn't read that.");
  }
}

const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const randomHex = (bytes) => hex(crypto.getRandomValues(new Uint8Array(bytes)));
const sha256 = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));

function randomId() {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return [...bytes].map((b) => abc[b % abc.length]).join("");
}

async function hashPassword(password, saltHex) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const salt = new Uint8Array(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS }, key, 256));
}

function sameText(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function checkUsername(u) {
  if (u.length < 3 || u.length > 20) fail(400, "Usernames are 3 to 20 characters.");
  if (!/^[a-z0-9_.]+$/.test(u)) fail(400, "Usernames can use letters, numbers, _ and . only.");
  if (/^[._]|[._]$|\.\./.test(u)) fail(400, "Usernames can't start or end with . or _, or have .. in them.");
  if (RESERVED.has(u)) fail(400, "That username is taken.");
}

function checkPassword(p, username) {
  if (typeof p !== "string" || p.length < 8) fail(400, "Passwords need at least 8 characters.");
  if (p.length > 200) fail(400, "That password is too long.");
  if (p.toLowerCase().includes(username)) fail(400, "Your password can't contain your username.");
}

function checkEmail(e) {
  if (!e) fail(400, "Enter your email address. It's how you get back in if you forget your password.");
  if (e.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/.test(e)) fail(400, "That email address doesn't look right.");
}

async function emailFree(c, email, exceptId = 0) {
  const row = await c.env.DB.prepare("SELECT id FROM users WHERE email = ? AND id != ?").bind(email, exceptId).first();
  if (row) fail(409, "That email address is already used by another account.");
}

// A user by username, or by email if it has an @ in it.
const findUser = (c, who) =>
  c.env.DB.prepare(`SELECT id, username, email, pass_hash, pass_salt, bio, created, supporter, avatar_v, discord_name FROM users WHERE ${who.includes("@") ? "email" : "username"} = ?`).bind(who).first();

const emailjsReady = (env) => !!(env.EMAILJS_SERVICE_ID && env.EMAILJS_TEMPLATE_ID && env.EMAILJS_PUBLIC_KEY && env.EMAILJS_PRIVATE_KEY);
const mailReady = (env) => typeof env.MAIL_HOOK === "function" || emailjsReady(env) || !!(env.MAIL_FROM && (env.BREVO_API_KEY || env.RESEND_API_KEY));

// Sends one email through EmailJS, Brevo or Resend, whichever is set up. `params` are
// the values an EmailJS template fills in.
async function sendMail(env, to, subject, text, html, params = {}) {
  if (typeof env.MAIL_HOOK === "function") return env.MAIL_HOOK({ to, subject, text, html, params }); // tests
  if (emailjsReady(env)) {
    const r = await fetch("https://api.emailjs.com/api/v1.0/email/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        service_id: env.EMAILJS_SERVICE_ID,
        template_id: env.EMAILJS_TEMPLATE_ID,
        user_id: env.EMAILJS_PUBLIC_KEY,
        accessToken: env.EMAILJS_PRIVATE_KEY,
        // "to_email" is ours; "email" is what EmailJS's ready-made templates use.
        template_params: { to_email: to, email: to, subject, message: text, ...params },
      }),
    });
    if (!r.ok) {
      console.error("emailjs", r.status, await r.text().catch(() => ""));
      fail(502, "The email couldn't be sent. Please try again in a few minutes.");
    }
    return;
  }
  const from = String(env.MAIL_FROM || "");
  const m = from.match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  const sender = m ? { name: m[1] || "Pulse", email: m[2] } : { name: "Pulse", email: from.trim() };
  if (!sender.email || !(env.BREVO_API_KEY || env.RESEND_API_KEY)) fail(503, "Password reset isn't set up on the server yet.");
  const r = env.BREVO_API_KEY
    ? await fetch("https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: { "api-key": env.BREVO_API_KEY, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ sender, to: [{ email: to }], subject, textContent: text, htmlContent: html }),
      })
    : await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: `${sender.name} <${sender.email}>`, to: [to], subject, text, html }),
      });
  if (!r.ok) {
    console.error("mail", r.status, await r.text().catch(() => ""));
    fail(502, "The email couldn't be sent. Please try again in a few minutes.");
  }
}

// Counts something per key in the last `secs` seconds (and records this one).
async function overLimit(c, kind, key, max, secs) {
  const db = c.env.DB;
  await db.prepare("DELETE FROM attempts WHERE at < ?").bind(c.now - 86400).run();
  const row = await db.prepare("SELECT COUNT(*) AS n FROM attempts WHERE kind = ? AND key = ? AND at >= ?").bind(kind, key, c.now - secs).first();
  return (row?.n || 0) >= max;
}
const note = (c, kind, key) => c.env.DB.prepare("INSERT INTO attempts (kind, key, at) VALUES (?, ?, ?)").bind(kind, key, c.now).run();

async function newSession(c, userId) {
  const token = randomHex(32);
  await c.env.DB.prepare("INSERT INTO sessions (token_hash, user_id, created, expires) VALUES (?, ?, ?, ?)")
    .bind(await sha256(token), userId, c.now, c.now + SESSION_DAYS * 86400)
    .run();
  return token;
}

// The signed-in user, or a 401.
async function auth(c) {
  const h = c.request.headers.get("Authorization") || "";
  const token = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  if (!/^[0-9a-f]{64}$/.test(token)) fail(401, "Please sign in again.");
  const row = await c.env.DB.prepare(
    "SELECT u.id, u.username, u.email, u.bio, u.created, u.supporter, u.avatar_v, u.discord_name, u.pass_hash != '' AS has_password, s.token_hash FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires > ?",
  )
    .bind(await sha256(token), c.now)
    .first();
  if (!row) fail(401, "Please sign in again.");
  return row;
}

// Keeps only what Pulse needs from each song, so a playlist can't carry anything else.
function cleanTracks(list) {
  if (!Array.isArray(list)) fail(400, "Those songs couldn't be read.");
  if (list.length > MAX_TRACKS) fail(400, `Public playlists can have up to ${MAX_TRACKS} songs.`);
  const pic = (v) => {
    if (typeof v !== "string" || v.length > 400) return null;
    try {
      const u = new URL(v);
      return u.protocol === "https:" && PICTURE_HOSTS.some((re) => re.test(u.hostname)) ? v : null;
    } catch {
      return null;
    }
  };
  const ref = (a) => (a && typeof a === "object" ? { id: str(a.id, 40), name: str(a.name, 200), picture: pic(a.picture) } : { id: "", name: "", picture: null });
  const out = [];
  for (const t of list) {
    if (!t || typeof t !== "object") continue;
    const id = str(t.id, 120);
    // Songs on your own computer have file paths in them: never published.
    if (!id || id.startsWith("local:")) continue;
    const title = str(t.title, 300);
    if (!title) continue;
    out.push({
      id,
      title,
      duration: Number.isInteger(t.duration) && t.duration >= 0 && t.duration < 100000 ? t.duration : 0,
      artist: ref(t.artist),
      album: t.album && typeof t.album === "object" ? { id: str(t.album.id, 40), title: str(t.album.title, 300) } : null,
      cover_small: pic(t.cover_small),
      cover_big: pic(t.cover_big),
      explicit: t.explicit === true,
      featured: Array.isArray(t.featured) ? t.featured.slice(0, 10).map(ref) : [],
    });
  }
  return out;
}

// `supporter`: an early supporter of Pulse. `avatar`: the address of their profile picture
// (with its version, so a new one is never served from a cache), or null.
const avatarUrl = (c, u) => (u.avatar_v ? `${new URL(c.request.url).origin}/avatars/${u.username}?v=${u.avatar_v}` : null);
const publicUser = (u, c) => ({ username: u.username, bio: u.bio || "", created: u.created, supporter: !!u.supporter, avatar: c ? avatarUrl(c, u) : null });
// Only ever sent to the account's owner.
// `has_password` is false for accounts made with Discord that haven't added one yet.
const hasPassword = (u) => (u.has_password !== undefined ? !!u.has_password : !!u.pass_hash);
const ownUser = (u, c) => ({ ...publicUser(u, c), email: u.email || "", has_password: hasPassword(u), discord: u.discord_name || null });

// ---------------------------------------------------------------- accounts

// Cloudflare Turnstile, for sign-ups on the website. Needs the TURNSTILE_SECRET secret (the
// same widget as the website's Ask box); without it, website sign-up stays closed.
async function checkHuman(c, token) {
  const secret = c.env.TURNSTILE_SECRET;
  if (!secret) fail(503, "Sign-up on the website isn't open yet. Create your account in the Pulse app: Settings → Account.");
  const form = new FormData();
  form.append("secret", secret);
  form.append("response", typeof token === "string" ? token : "");
  if (c.ip) form.append("remoteip", c.ip);
  const check = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form })
    .then((r) => r.json())
    .catch(() => ({ success: false }));
  if (!check.success) fail(403, "The anti-spam check didn't pass. Please try again.");
}

// Accounts are for people 13 and older. The birthday is only checked, never stored.
// Apps from before this send none: they're let through until REQUIRE_BIRTHDATE is "1"
// (set it in the Worker's variables once the app that asks for it is out).
const MIN_AGE = 13;
function checkAge(c, b) {
  if (!("birthdate" in b)) {
    if (String(c.env.REQUIRE_BIRTHDATE || "") === "1") fail(400, "Update Pulse to make an account.");
    return;
  }
  const age = ageOn(str(b.birthdate, 10), new Date(c.now * 1000));
  if (age === null) fail(400, "Enter your birthday.");
  if (age < MIN_AGE) fail(403, "You need to be at least 13 to make a Pulse account.");
}

// Whole years between a "YYYY-MM-DD" birthday and `today` (UTC), or null if it isn't a real date
// (or is in the future, or more than 120 years ago).
function ageOn(birth, today) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birth);
  if (!m) return null;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d || date > today) return null;
  let age = today.getUTCFullYear() - y;
  if (today.getUTCMonth() + 1 < mo || (today.getUTCMonth() + 1 === mo && today.getUTCDate() < d)) age--;
  return age > 120 ? null : age;
}

async function signup(c) {
  const b = await body(c);
  // From the website: a person (Turnstile), who agreed to the Terms and gave a birthday.
  if (c.web) {
    if (b.agree !== true) fail(400, "Please agree to the Terms of Service and Privacy Policy.");
    if (!("birthdate" in b)) fail(400, "Enter your birthday.");
    await checkHuman(c, b.turnstile);
  }
  const username = str(b.username, 40).toLowerCase();
  checkUsername(username);
  checkPassword(b.password, username);
  // Pulse 1.0 doesn't send an email at all: those accounts are made without one, and
  // Pulse 1.1 asks for it when it opens. Newer versions always send it.
  const email = "email" in b ? str(b.email, 300).toLowerCase() : null;
  if (email !== null) checkEmail(email);
  checkAge(c, b);
  if (await overLimit(c, "signup", c.ip, SIGNUPS_PER_IP_PER_HOUR, 3600)) fail(429, "Too many new accounts from here. Please try again later.");
  const taken = await c.env.DB.prepare("SELECT 1 FROM users WHERE username = ?").bind(username).first();
  if (taken) fail(409, "That username is taken.");
  if (email) await emailFree(c, email);
  const salt = randomHex(16);
  const hash = await hashPassword(b.password, salt);
  const res = await c.env.DB.prepare("INSERT INTO users (username, email, pass_hash, pass_salt, bio, created) VALUES (?, ?, ?, ?, '', ?)")
    .bind(username, email, hash, salt, c.now)
    .run();
  await note(c, "signup", c.ip);
  const id = res.meta?.last_row_id;
  const supporter = await earlySupporter(c, id);
  const token = await newSession(c, id);
  return c.reply(201, { token, user: { username, bio: "", created: c.now, email: email || "", supporter, avatar: null, has_password: true, discord: null } });
}

// The first EARLY_SUPPORTERS accounts are Pulse's early supporters (badge, Founders theme,
// name in the app). More can be added by hand later (see README).
async function earlySupporter(c, id) {
  const early = await c.env.DB.prepare("UPDATE users SET supporter = 1 WHERE id = ? AND (SELECT COUNT(*) FROM users) <= ?").bind(id, EARLY_SUPPORTERS).run();
  return (early.meta?.changes || 0) > 0;
}

async function login(c) {
  const b = await body(c);
  const username = str(b.username, 300).toLowerCase(); // or an email address
  const password = typeof b.password === "string" ? b.password : "";
  const key = `${username}|${c.ip}`;
  if (await overLimit(c, "login", key, FAILED_LOGINS_PER_15_MIN, 900)) fail(429, "Too many tries. Please wait 15 minutes.");
  const u = username ? await findUser(c, username) : null;
  // The same work either way, so timing doesn't tell whether a username exists.
  const hash = await hashPassword(password.slice(0, 200), u ? u.pass_salt : "00000000000000000000000000000000");
  if (!u || !sameText(hash, u.pass_hash)) {
    await note(c, "login", key);
    fail(401, "Wrong username or password.");
  }
  const token = await newSession(c, u.id);
  return c.reply(200, { token, user: ownUser(u, c) });
}

async function logout(c) {
  const u = await auth(c);
  await c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(u.token_hash).run();
  return c.reply(200, { ok: true });
}

async function me(c) {
  const u = await auth(c);
  const lists = await c.env.DB.prepare("SELECT id, name, count, cover, updated FROM playlists WHERE user_id = ? ORDER BY updated DESC").bind(u.id).all();
  return c.reply(200, { user: ownUser(u, c), playlists: lists.results || [] });
}

async function updateMe(c) {
  const u = await auth(c);
  const b = await body(c);
  const bio = str(b.bio, 300);
  await c.env.DB.prepare("UPDATE users SET bio = ? WHERE id = ?").bind(bio, u.id).run();
  return c.reply(200, { user: { ...ownUser(u, c), bio } });
}

async function changePassword(c) {
  const u = await auth(c);
  const b = await body(c);
  const row = await c.env.DB.prepare("SELECT pass_hash, pass_salt FROM users WHERE id = ?").bind(u.id).first();
  // An account made with Discord has no password yet: it can add one without an old one.
  if (row.pass_hash && !sameText(await hashPassword(String(b.old || "").slice(0, 200), row.pass_salt), row.pass_hash)) fail(401, "Your current password is wrong.");
  checkPassword(b.new, u.username);
  const salt = randomHex(16);
  await c.env.DB.prepare("UPDATE users SET pass_hash = ?, pass_salt = ? WHERE id = ?").bind(await hashPassword(b.new, salt), salt, u.id).run();
  // Signed out everywhere else.
  await c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?").bind(u.id, u.token_hash).run();
  return c.reply(200, { ok: true, user: { ...ownUser(u, c), has_password: true } });
}

async function changeEmail(c) {
  const u = await auth(c);
  const b = await body(c);
  const row = await c.env.DB.prepare("SELECT pass_hash, pass_salt FROM users WHERE id = ?").bind(u.id).first();
  // A password too, so someone with only your session can't point resets at themselves.
  if (!row.pass_hash) fail(400, "Add a password first. Then you can change your email.");
  if (!sameText(await hashPassword(String(b.password || "").slice(0, 200), row.pass_salt), row.pass_hash)) fail(401, "That password is wrong.");
  const email = str(b.email, 300).toLowerCase();
  checkEmail(email);
  await emailFree(c, email, u.id);
  await c.env.DB.prepare("UPDATE users SET email = ? WHERE id = ?").bind(email, u.id).run();
  await c.env.DB.prepare("DELETE FROM resets WHERE user_id = ?").bind(u.id).run();
  return c.reply(200, { user: { ...ownUser(u, c), email } });
}

// Forgot password, step 1: email a code to the account's address. The reply is the same
// whether or not the account exists, so this can't be used to find out who has one.
async function resetStart(c) {
  const b = await body(c);
  const who = str(b.who, 300).toLowerCase();
  if (!who) fail(400, "Enter your username or email address.");
  if (!mailReady(c.env)) fail(503, "Password reset isn't set up on the server yet.");
  if (await overLimit(c, "reset", c.ip, RESET_MAILS_PER_IP_PER_HOUR, 3600)) fail(429, "Too many codes asked for from here. Please try again later.");
  await note(c, "reset", c.ip);
  const sent = { ok: true, message: "If that account has an email address, a code is on its way. Check your spam folder if it doesn't arrive in a minute." };
  const u = await findUser(c, who);
  if (!u || !u.email) return c.reply(200, sent);
  if (await overLimit(c, "reset-user", String(u.id), RESET_MAILS_PER_ACCOUNT_PER_HOUR, 3600)) return c.reply(200, sent);
  await note(c, "reset-user", String(u.id));
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
  await c.env.DB.prepare("INSERT OR REPLACE INTO resets (user_id, code_hash, expires, tries) VALUES (?, ?, ?, 0)")
    .bind(u.id, await sha256(`${u.id}:${code}`), c.now + RESET_MINUTES * 60)
    .run();
  const text = `Hi @${u.username},\n\nYour Pulse code is ${code}\n\nEnter it in Pulse to choose a new password. It works for ${RESET_MINUTES} minutes.\n\nIf you didn't ask for this, you can ignore this email: your password hasn't changed.`;
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:440px;margin:auto;padding:24px;color:#1b1a20">
<p style="margin:0 0 16px">Hi @${u.username},</p>
<p style="margin:0 0 8px">Your Pulse code is</p>
<p style="font-size:32px;font-weight:700;letter-spacing:6px;margin:0 0 16px;color:#6d28d9">${code}</p>
<p style="margin:0 0 16px">Enter it in Pulse to choose a new password. It works for ${RESET_MINUTES} minutes.</p>
<p style="margin:0;color:#6b6880;font-size:13px">If you didn't ask for this, you can ignore this email: your password hasn't changed.</p></div>`;
  // Where the request came from, so the owner can tell if it wasn't them.
  const cf = c.request.cf || {};
  const place = [cf.city, cf.region, cf.country].filter(Boolean).join(", ") || "an unknown location";
  const when = new Date(c.now * 1000).toUTCString();
  await sendMail(c.env, u.email, `${code} is your Pulse code`, text, html, { username: u.username, code, minutes: String(RESET_MINUTES), ip: c.ip, location: place, time: when });
  return c.reply(200, sent);
}

// Forgot password, step 2: the code and a new password. Signs you in.
async function resetFinish(c) {
  const b = await body(c);
  const who = str(b.who, 300).toLowerCase();
  const code = str(b.code, 20).replace(/\s/g, "");
  if (await overLimit(c, "reset-check", c.ip, RESET_CHECKS_PER_IP_PER_15_MIN, 900)) fail(429, "Too many tries. Please wait 15 minutes.");
  await note(c, "reset-check", c.ip);
  const expired = "That code has expired. Ask for a new one.";
  const u = who ? await findUser(c, who) : null;
  const row = u ? await c.env.DB.prepare("SELECT code_hash, expires, tries FROM resets WHERE user_id = ?").bind(u.id).first() : null;
  if (!row || row.expires < c.now) fail(400, expired);
  if (!/^\d{6}$/.test(code) || !sameText(await sha256(`${u.id}:${code}`), row.code_hash)) {
    if (row.tries + 1 >= RESET_TRIES) {
      await c.env.DB.prepare("DELETE FROM resets WHERE user_id = ?").bind(u.id).run();
      fail(400, "Too many wrong codes. Ask for a new one.");
    }
    await c.env.DB.prepare("UPDATE resets SET tries = tries + 1 WHERE user_id = ?").bind(u.id).run();
    fail(400, "That code is wrong.");
  }
  checkPassword(b.password, u.username);
  const salt = randomHex(16);
  const db = c.env.DB;
  await db.batch([
    db.prepare("UPDATE users SET pass_hash = ?, pass_salt = ? WHERE id = ?").bind(await hashPassword(b.password, salt), salt, u.id),
    db.prepare("DELETE FROM resets WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(u.id), // signed out everywhere
  ]);
  const token = await newSession(c, u.id);
  return c.reply(200, { token, user: ownUser(u, c) });
}

// ---------------------------------------------------------------- Sign in with Discord
//
// The app and the website do the same thing: pick a secret (the "verifier") and send its
// hash to /auth/start, open the Discord address that comes back, and wait. Discord sends
// the person back to /auth/discord/callback, the only place that talks to Discord. That
// sends the browser on to the app (a port on this computer) or the website with a one-time
// ticket, and the app or website swaps ticket + verifier for the answer (/auth/claim). The
// ticket only reaches the browser that finished the Discord sign-in, and the verifier only
// the one that started it, so someone can't start a sign-in and hand the link to somebody
// else to get into their account. Needs the Worker secrets DISCORD_CLIENT_ID and
// DISCORD_CLIENT_SECRET. An account is never joined to a Discord account just because the
// emails match: only when you're signed in and ask for it (mode "link").
const OAUTH_MINUTES = 10;
const DISCORD_STARTS_PER_IP_PER_HOUR = 30;

const discordReady = (env) => !!(env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET);
const discordRedirect = (c) => `${new URL(c.request.url).origin}/auth/discord/callback`;

async function authStart(c) {
  const b = await body(c);
  if (b.provider !== "discord") fail(400, "That sign-in isn't available.");
  if (!discordReady(c.env)) fail(503, "Sign in with Discord isn't set up yet.");
  if (typeof b.challenge !== "string" || !/^[0-9a-f]{64}$/.test(b.challenge)) fail(400, "Couldn't start that. Please update Pulse.");
  const link = b.mode === "link";
  const u = link ? await auth(c) : null;
  // Where the browser goes afterwards: the website that asked (only Pulse's own pages), or
  // the app, listening on a port on this computer.
  const origin = c.request.headers.get("Origin") || "";
  const allowed = c.env.DEV_ORIGIN ? [...ALLOWED_ORIGINS, c.env.DEV_ORIGIN] : ALLOWED_ORIGINS;
  let back;
  if (origin) {
    if (!allowed.includes(origin)) fail(403, "Not allowed from a website.");
    back = `${origin}/account/#discord=`;
  } else {
    const port = b.port;
    if (!Number.isInteger(port) || port < 1024 || port > 65535) fail(400, "Couldn't start that. Please update Pulse.");
    back = `http://127.0.0.1:${port}/pulse-auth?ticket=`;
  }
  if (await overLimit(c, "oauth", c.ip, DISCORD_STARTS_PER_IP_PER_HOUR, 3600)) fail(429, "Too many tries. Please try again later.");
  await note(c, "oauth", c.ip);
  await c.env.DB.prepare("DELETE FROM oauth WHERE created < ?").bind(c.now - 3600).run();
  const state = randomHex(16);
  await c.env.DB.prepare("INSERT INTO oauth (state, challenge, kind, user_id, back, created) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(state, b.challenge, link ? "link" : "login", u ? u.id : null, back, c.now)
    .run();
  const q = new URLSearchParams({ client_id: c.env.DISCORD_CLIENT_ID, response_type: "code", redirect_uri: discordRedirect(c), scope: "identify email", state, prompt: "none" });
  return c.reply(200, { url: `https://discord.com/oauth2/authorize?${q}` });
}

// Where Discord sends the browser. Always ends by sending it on with a ticket, whatever happened.
async function discordCallback(c) {
  const url = new URL(c.request.url);
  const state = str(url.searchParams.get("state"), 64);
  const row = await c.env.DB.prepare("SELECT * FROM oauth WHERE state = ? AND status = 'waiting' AND created >= ?").bind(state, c.now - OAUTH_MINUTES * 60).first();
  if (!row) {
    return new Response(
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>That sign-in expired</title><body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#0d0d0f;color:#ededed;font:16px system-ui,sans-serif;text-align:center"><div><h1 style="font-size:22px;margin:0 0 8px">That sign-in expired</h1><p style="color:#9a9a9a;margin:0">Go back to Pulse and try again.</p></div>',
      { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'", "X-Frame-Options": "DENY" } },
    );
  }
  const finish = async (status, extra = {}) => {
    const f = { found_user: null, discord_id: null, discord_name: null, discord_email: null, message: null, ...extra };
    const ticket = randomHex(24);
    await c.env.DB.prepare("UPDATE oauth SET status = ?, ticket_hash = ?, found_user = ?, discord_id = ?, discord_name = ?, discord_email = ?, message = ? WHERE state = ?")
      .bind(status, await sha256(ticket), f.found_user, f.discord_id, f.discord_name, f.discord_email, f.message, state)
      .run();
    return new Response(null, { status: 302, headers: { Location: row.back + ticket, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
  };
  const code = url.searchParams.get("code");
  if (!code) return finish("error", { message: "You cancelled the sign in with Discord." });
  let me;
  try {
    const t = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: c.env.DISCORD_CLIENT_ID, client_secret: c.env.DISCORD_CLIENT_SECRET, grant_type: "authorization_code", code, redirect_uri: discordRedirect(c) }),
    }).then((r) => r.json());
    if (!t.access_token) throw new Error("no token");
    me = await fetch("https://discord.com/api/users/@me", { headers: { Authorization: `Bearer ${t.access_token}` } }).then((r) => r.json());
    if (!me || !/^\d{5,25}$/.test(String(me.id))) throw new Error("no user");
  } catch {
    return finish("error", { message: "Discord didn't answer. Please try again." });
  }
  const id = String(me.id);
  const name = str(me.global_name || me.username, 40) || "Discord user";
  const owner = await c.env.DB.prepare("SELECT id FROM users WHERE discord_id = ?").bind(id).first();
  if (row.kind === "link") {
    if (owner && owner.id !== row.user_id) return finish("error", { message: "That Discord account is already joined to another Pulse account." });
    await c.env.DB.prepare("UPDATE users SET discord_id = ?, discord_name = ? WHERE id = ?").bind(id, name, row.user_id).run();
    return finish("linked");
  }
  if (owner) {
    await c.env.DB.prepare("UPDATE users SET discord_name = ? WHERE id = ?").bind(name, owner.id).run();
    return finish("signin", { found_user: owner.id });
  }
  // Only a verified address is kept, and only to send password-reset codes to.
  const email = me.verified === true && typeof me.email === "string" ? me.email.trim().toLowerCase() : null;
  return finish("new", { discord_id: id, discord_name: name, discord_email: email, message: str(me.username, 40).toLowerCase() });
}

// The row for a ticket and its verifier, or null if either is wrong or it's too old.
async function oauthRow(c, b) {
  const ok = typeof b.ticket === "string" && /^[0-9a-f]{48}$/.test(b.ticket) && typeof b.verifier === "string" && /^[0-9a-f]{32,128}$/.test(b.verifier);
  const row = ok ? await c.env.DB.prepare("SELECT * FROM oauth WHERE ticket_hash = ?").bind(await sha256(b.ticket)).first() : null;
  if (!row || row.created < c.now - OAUTH_MINUTES * 60) return null;
  return sameText(await sha256(b.verifier), row.challenge) ? row : null;
}
const oauthDone = (c, row) => c.env.DB.prepare("DELETE FROM oauth WHERE state = ?").bind(row.state).run();

// Is this address one a new Pulse account could use?
async function usableEmail(c, email) {
  if (!email) return false;
  return !(await c.env.DB.prepare("SELECT 1 FROM users WHERE email = ?").bind(email).first());
}

// How the Discord sign-in went: signed_in, linked, new (pick a username) or error.
async function authClaim(c) {
  const row = await oauthRow(c, await body(c));
  if (!row) return c.reply(200, { status: "expired" });
  if (row.status === "error") {
    await oauthDone(c, row);
    return c.reply(200, { status: "error", message: row.message });
  }
  if (row.status === "new") {
    // A username to start from: their Discord name if it fits and is free.
    let suggested = String(row.message || "").replace(/[^a-z0-9_.]/g, "").replace(/^[._]+|[._]+$/g, "").replace(/\.\.+/g, ".").slice(0, 20);
    try {
      checkUsername(suggested);
      if (await c.env.DB.prepare("SELECT 1 FROM users WHERE username = ?").bind(suggested).first()) suggested = "";
    } catch {
      suggested = "";
    }
    return c.reply(200, { status: "new", discord_name: row.discord_name, suggested, needs_email: !(await usableEmail(c, row.discord_email)) });
  }
  const id = row.status === "linked" ? row.user_id : row.found_user;
  const u = await c.env.DB.prepare("SELECT id, username, email, bio, created, supporter, avatar_v, discord_name, pass_hash != '' AS has_password FROM users WHERE id = ?").bind(id).first();
  await oauthDone(c, row);
  if (!u) return c.reply(200, { status: "expired" });
  if (row.status === "linked") return c.reply(200, { status: "linked", user: ownUser(u, c) });
  return c.reply(200, { status: "signed_in", token: await newSession(c, u.id), user: ownUser(u, c) });
}

// A new Discord person picks a username and gives a birthday. The account has no password;
// they can add one later (POST /me/password).
async function authFinish(c) {
  const b = await body(c);
  const row = await oauthRow(c, b);
  if (!row || row.status !== "new") fail(400, "That sign-in expired. Please start again.");
  if (row.back.startsWith("http") && !row.back.startsWith("http://127.0.0.1") && b.agree !== true) fail(400, "Please agree to the Terms of Service and Privacy Policy.");
  const username = str(b.username, 40).toLowerCase();
  checkUsername(username);
  checkPassword(b.password, username);
  if (!("birthdate" in b)) fail(400, "Enter your birthday.");
  checkAge(c, b);
  if (await overLimit(c, "signup", c.ip, SIGNUPS_PER_IP_PER_HOUR, 3600)) fail(429, "Too many new accounts from here. Please try again later.");
  if (await c.env.DB.prepare("SELECT 1 FROM users WHERE username = ?").bind(username).first()) fail(409, "That username is taken.");
  // Their Discord address if it's verified and free, otherwise one they type.
  let email = (await usableEmail(c, row.discord_email)) ? row.discord_email : null;
  if (!email) {
    email = str(b.email, 300).toLowerCase();
    checkEmail(email);
    await emailFree(c, email);
  }
  const salt = randomHex(16);
  const hash = await hashPassword(b.password, salt);
  let id;
  try {
    const res = await c.env.DB.prepare("INSERT INTO users (username, email, pass_hash, pass_salt, bio, created, discord_id, discord_name) VALUES (?, ?, ?, ?, '', ?, ?, ?)")
      .bind(username, email, hash, salt, c.now, row.discord_id, row.discord_name)
      .run();
    id = res.meta?.last_row_id;
  } catch {
    fail(409, "That Discord account already has a Pulse account. Try signing in again.");
  }
  await note(c, "signup", c.ip);
  await oauthDone(c, row);
  const supporter = await earlySupporter(c, id);
  const token = await newSession(c, id);
  return c.reply(201, { token, user: { username, bio: "", created: c.now, email, supporter, avatar: null, has_password: true, discord: row.discord_name } });
}

// Takes Discord off the account. Only if there's a password to sign in with instead.
async function discordDisconnect(c) {
  const u = await auth(c);
  const b = await body(c);
  const row = await c.env.DB.prepare("SELECT pass_hash, pass_salt FROM users WHERE id = ?").bind(u.id).first();
  if (!row.pass_hash) fail(400, "Add a password first, so you can still sign in.");
  if (!sameText(await hashPassword(String(b.password || "").slice(0, 200), row.pass_salt), row.pass_hash)) fail(401, "That password is wrong.");
  await c.env.DB.prepare("UPDATE users SET discord_id = NULL, discord_name = NULL WHERE id = ?").bind(u.id).run();
  return c.reply(200, { user: { ...ownUser(u, c), discord: null } });
}

async function deleteMe(c) {
  const u = await auth(c);
  const b = await body(c);
  const row = await c.env.DB.prepare("SELECT pass_hash, pass_salt FROM users WHERE id = ?").bind(u.id).first();
  if (!row.pass_hash) {
    // Made with Discord, no password yet: typing the username is the check.
    if (str(b.confirm, 40).toLowerCase() !== u.username) fail(401, "Type your username to confirm.");
  } else if (!sameText(await hashPassword(String(b.password || "").slice(0, 200), row.pass_salt), row.pass_hash)) fail(401, "That password is wrong.");
  const db = c.env.DB;
  await db.batch([
    db.prepare("DELETE FROM oauth WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM reports WHERE playlist_id IN (SELECT id FROM playlists WHERE user_id = ?)").bind(u.id),
    db.prepare("DELETE FROM playlists WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM resets WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM avatars WHERE user_id = ?").bind(u.id),
    db.prepare("DELETE FROM users WHERE id = ?").bind(u.id),
  ]);
  return c.reply(200, { ok: true });
}

// ---------------------------------------------------------------- playlists

function playlistFields(b) {
  const name = str(b.name, 100);
  if (!name) fail(400, "Give the playlist a name.");
  const tracks = cleanTracks(b.tracks);
  if (!tracks.length) fail(400, "There are no songs to share (songs from your computer can't be shared).");
  const cover = tracks.map((t) => t.cover_big || t.cover_small).find(Boolean) || null;
  return { name, description: str(b.description, 300), tracks, cover };
}

async function publish(c) {
  const u = await auth(c);
  const f = playlistFields(await body(c));
  const n = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM playlists WHERE user_id = ?").bind(u.id).first();
  if ((n?.n || 0) >= MAX_PLAYLISTS) fail(400, `You can have up to ${MAX_PLAYLISTS} public playlists.`);
  let id = randomId();
  while (await c.env.DB.prepare("SELECT 1 FROM playlists WHERE id = ?").bind(id).first()) id = randomId();
  await c.env.DB.prepare(
    "INSERT INTO playlists (id, user_id, name, description, tracks, count, cover, created, updated, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)",
  )
    .bind(id, u.id, f.name, f.description, JSON.stringify(f.tracks), f.tracks.length, f.cover, c.now, c.now)
    .run();
  return c.reply(201, { id, count: f.tracks.length });
}

async function ownPlaylist(c, id) {
  const u = await auth(c);
  const row = await c.env.DB.prepare("SELECT id, user_id FROM playlists WHERE id = ?").bind(id).first();
  if (!row) fail(404, "That playlist isn't public anymore.");
  if (row.user_id !== u.id) fail(403, "That's someone else's playlist.");
  return u;
}

async function updatePlaylist(c, id) {
  await ownPlaylist(c, id);
  const f = playlistFields(await body(c));
  await c.env.DB.prepare("UPDATE playlists SET name = ?, description = ?, tracks = ?, count = ?, cover = ?, updated = ? WHERE id = ?")
    .bind(f.name, f.description, JSON.stringify(f.tracks), f.tracks.length, f.cover, c.now, id)
    .run();
  return c.reply(200, { id, count: f.tracks.length });
}

async function deletePlaylist(c, id) {
  await ownPlaylist(c, id);
  const db = c.env.DB;
  await db.batch([db.prepare("DELETE FROM reports WHERE playlist_id = ?").bind(id), db.prepare("DELETE FROM playlists WHERE id = ?").bind(id)]);
  return c.reply(200, { ok: true });
}

async function getPlaylist(c, id) {
  const row = await c.env.DB.prepare(
    "SELECT p.id, p.name, p.description, p.tracks, p.count, p.cover, p.created, p.updated, p.hidden, u.username FROM playlists p JOIN users u ON u.id = p.user_id WHERE p.id = ?",
  )
    .bind(id)
    .first();
  if (!row || row.hidden) fail(404, "That playlist isn't public anymore.");
  const { tracks, hidden, ...rest } = row;
  return c.reply(200, { ...rest, tracks: JSON.parse(tracks) });
}

async function getUser(c, name) {
  const u = await c.env.DB.prepare("SELECT id, username, bio, created, supporter, avatar_v FROM users WHERE username = ?").bind(name.toLowerCase()).first();
  if (!u) fail(404, "There's no one called that.");
  const lists = await c.env.DB.prepare("SELECT id, name, count, cover, updated FROM playlists WHERE user_id = ? AND hidden = 0 ORDER BY updated DESC").bind(u.id).all();
  return c.reply(200, { user: publicUser(u, c), playlists: lists.results || [] });
}

async function searchUsers(c) {
  const q = (new URL(c.request.url).searchParams.get("q") || "").toLowerCase().replace(/[^a-z0-9_.]/g, "").slice(0, 20);
  if (q.length < 2) return c.reply(200, { users: [] });
  const rows = await c.env.DB.prepare("SELECT username, bio, created FROM users WHERE username >= ? AND username < ? ORDER BY username LIMIT 10")
    .bind(q, q + "￿")
    .all();
  return c.reply(200, { users: rows.results || [] });
}

// ---------------------------------------------------------------- profile pictures

// The kind of picture, from its first bytes (never from what the sender says it is).
function pictureType(bytes) {
  const b = (i) => bytes[i];
  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return "image/jpeg";
  if (b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47) return "image/png";
  if (b(0) === 0x52 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x46 && b(8) === 0x57 && b(9) === 0x45 && b(10) === 0x42 && b(11) === 0x50) return "image/webp";
  return null;
}

// Your profile picture: { data: base64 } of a JPEG, PNG or WebP picture, up to MAX_AVATAR.
async function setAvatar(c) {
  const u = await auth(c);
  const b = await body(c);
  if (await overLimit(c, "avatar", String(u.id), AVATAR_CHANGES_PER_HOUR, 3600)) fail(429, "Too many picture changes. Please try again later.");
  let bytes;
  try {
    bytes = Uint8Array.from(atob(String(b.data || "")), (ch) => ch.charCodeAt(0));
  } catch {
    fail(400, "That picture couldn't be read.");
  }
  if (!bytes.length) fail(400, "That picture couldn't be read.");
  if (bytes.length > MAX_AVATAR) fail(413, "That picture is too big.");
  const type = pictureType(bytes);
  if (!type) fail(400, "Profile pictures can be JPEG, PNG or WebP.");
  await note(c, "avatar", String(u.id));
  const db = c.env.DB;
  await db.batch([
    db.prepare("INSERT OR REPLACE INTO avatars (user_id, type, data, updated) VALUES (?, ?, ?, ?)").bind(u.id, type, String(b.data), c.now),
    db.prepare("UPDATE users SET avatar_v = ? WHERE id = ?").bind(c.now, u.id),
  ]);
  return c.reply(200, { user: ownUser({ ...u, avatar_v: c.now }, c) });
}

async function removeAvatar(c) {
  const u = await auth(c);
  const db = c.env.DB;
  await db.batch([db.prepare("DELETE FROM avatars WHERE user_id = ?").bind(u.id), db.prepare("UPDATE users SET avatar_v = 0 WHERE id = ?").bind(u.id)]);
  return c.reply(200, { user: ownUser({ ...u, avatar_v: 0 }, c) });
}

// The picture itself, for the app and the website. Its address changes with every new
// picture, so it can be cached for a long time.
async function getAvatar(c, name) {
  const row = await c.env.DB.prepare("SELECT a.type, a.data FROM avatars a JOIN users u ON u.id = a.user_id WHERE u.username = ?").bind(name.toLowerCase()).first();
  if (!row) fail(404, "No picture.");
  const bytes = Uint8Array.from(atob(row.data), (ch) => ch.charCodeAt(0));
  return new Response(bytes, {
    status: 200,
    headers: {
      ...c.cors,
      "Content-Type": row.type,
      "Cache-Control": "public, max-age=86400",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
    },
  });
}

// How many of the first accounts become early supporters on their own.
const EARLY_SUPPORTERS = 100;

// Early supporters, oldest account first: thanked by name in the app.
async function supporters(c) {
  const rows = await c.env.DB.prepare("SELECT username FROM users WHERE supporter = 1 ORDER BY created LIMIT 500").all();
  return c.reply(200, { supporters: (rows.results || []).map((r) => r.username) });
}

// Song fixes: real lengths for songs the catalog lists as a 30-second clip, and the video
// to play for songs that keep finding the wrong one. Read-only here; added in Cloudflare.
async function songFixes(c) {
  const ids = [...new Set((new URL(c.request.url).searchParams.get("ids") || "").split(","))]
    .map((s) => s.trim())
    .filter((s) => /^[a-z]+:[\w.-]{1,64}$/i.test(s))
    .slice(0, 100);
  const fixes = {};
  if (ids.length) {
    const rows = await c.env.DB.prepare(`SELECT id, duration, video FROM song_fixes WHERE id IN (${ids.map(() => "?").join(",")})`)
      .bind(...ids)
      .all();
    for (const r of rows.results || []) {
      const fix = {};
      if (Number.isInteger(r.duration) && r.duration > 0) fix.duration = r.duration;
      if (r.video && /^[\w-]{6,20}$/.test(r.video)) fix.video = r.video;
      if (Object.keys(fix).length) fixes[r.id] = fix;
    }
  }
  return c.reply(200, { fixes });
}

async function report(c) {
  const b = await body(c);
  const id = str(b.playlist, 20);
  const reason = str(b.reason, 500);
  if (!/^[A-Za-z0-9]{10}$/.test(id)) fail(400, "Which playlist?");
  if (await overLimit(c, "report", c.ip, 20, 3600)) fail(429, "Too many reports. Please try again later.");
  const p = await c.env.DB.prepare("SELECT id FROM playlists WHERE id = ?").bind(id).first();
  if (!p) fail(404, "That playlist isn't public anymore.");
  const reporter = await sha256(`${c.ip}|${id}`);
  await c.env.DB.prepare("INSERT OR IGNORE INTO reports (playlist_id, reporter, reason, at) VALUES (?, ?, ?, ?)").bind(id, reporter, reason, c.now).run();
  await note(c, "report", c.ip);
  // Enough different people reported it: hidden until the owner of Pulse looks at it.
  const n = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM reports WHERE playlist_id = ?").bind(id).first();
  if ((n?.n || 0) >= HIDE_AFTER_REPORTS) await c.env.DB.prepare("UPDATE playlists SET hidden = 1 WHERE id = ?").bind(id).run();
  return c.reply(200, { ok: true });
}

// ---------------------------------------------------------------- TIDAL

// Song details from TIDAL, for songs Deezer doesn't have: the real length, whether it's
// explicit, the ISRC (the recording's own code), the album and its cover. The TIDAL key
// (TIDAL_CLIENT_ID / TIDAL_CLIENT_SECRET) stays here on the server; the app only ever
// sees the song details.
let tidalToken = null; // { token, expires }

async function tidalAuth(env) {
  if (tidalToken && tidalToken.expires > Date.now() + 60_000) return tidalToken.token;
  if (!env.TIDAL_CLIENT_ID || !env.TIDAL_CLIENT_SECRET) fail(503, "TIDAL isn't set up on the server.");
  const r = await fetch("https://auth.tidal.com/v1/oauth2/token", {
    method: "POST",
    headers: { Authorization: "Basic " + btoa(`${env.TIDAL_CLIENT_ID}:${env.TIDAL_CLIENT_SECRET}`), "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials",
  });
  if (!r.ok) {
    console.error("TIDAL sign-in failed", r.status, await r.text());
    fail(502, "Couldn't reach TIDAL.");
  }
  const j = await r.json();
  tidalToken = { token: j.access_token, expires: Date.now() + (j.expires_in || 3600) * 1000 };
  return tidalToken.token;
}

async function tidalGet(env, path) {
  const r = await fetch("https://openapi.tidal.com/v2" + path, {
    headers: { Authorization: `Bearer ${await tidalAuth(env)}`, Accept: "application/vnd.api+json" },
  });
  if (r.status === 401) tidalToken = null;
  if (!r.ok) {
    const why = (await r.text()).slice(0, 300);
    console.error("TIDAL", path, r.status, why);
    fail(502, `TIDAL didn't answer (${path.split("?")[0].split("/")[1]} ${r.status}: ${why.replace(/\s+/g, " ")})`);
  }
  return r.json();
}

// "PT2M36S" -> 156
function isoSeconds(d) {
  const m = String(d || "").match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/);
  if (!m) return 0;
  return Math.round((+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0));
}

async function tidalSearch(c) {
  const url = new URL(c.request.url);
  const q = (url.searchParams.get("q") || "").trim().slice(0, 200);
  const country = /^[A-Z]{2}$/.test(url.searchParams.get("country") || "") ? url.searchParams.get("country") : "US";
  if (!q) fail(400, "Search for something.");
  // The same search from anyone gives the same answer, so it's kept for a day.
  const cacheKey = new Request(`https://pulse-cache/tidal/${country}/${encodeURIComponent(q.toLowerCase())}`);
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const hit = cache && (await cache.match(cacheKey));
  if (hit) return new Response(hit.body, { headers: { ...c.cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });
  if (await overLimit(c, "tidal", c.ip, TIDAL_LOOKUPS_PER_HOUR, 3600)) fail(429, "Too many lookups. Try again in a bit.");
  await note(c, "tidal", c.ip);

  const found = await tidalGet(c.env, `/searchResults?filter[query]=${encodeURIComponent(q)}&countryCode=${country}&include=tracks`);
  const result = Array.isArray(found.data) ? found.data[0] : found.data;
  const ids = (result?.relationships?.tracks?.data || []).map((d) => d.id).slice(0, 10);
  let tracks = [];
  if (ids.length) {
    const doc = await tidalGet(c.env, `/tracks?countryCode=${country}&${ids.map((id) => `filter[id]=${encodeURIComponent(id)}`).join("&")}&include=artists&include=albums`);
    const included = new Map((doc.included || []).map((x) => [`${x.type}:${x.id}`, x]));
    const byId = new Map((doc.data || []).map((t) => [t.id, t]));
    tracks = ids
      .map((id) => byId.get(id))
      .filter(Boolean)
      .map((t) => {
        const a = t.attributes || {};
        const rel = t.relationships || {};
        const artists = (rel.artists?.data || []).map((r) => included.get(`artists:${r.id}`)?.attributes?.name).filter(Boolean);
        const album = (rel.albums?.data || []).map((r) => included.get(`albums:${r.id}`)).find(Boolean);
        return {
          id: t.id,
          title: a.title || "",
          version: a.version || "",
          isrc: a.isrc || "",
          duration: isoSeconds(a.duration),
          explicit: !!a.explicit,
          popularity: typeof a.popularity === "number" ? a.popularity : 0,
          artists,
          album: album?.attributes?.title || "",
        };
      });
  }
  const text = JSON.stringify({ tracks });
  if (cache) await cache.put(cacheKey, new Response(text, { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=86400" } }));
  return new Response(text, { headers: { ...c.cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

// ---------------------------------------------------------------- artist pages

// Deezer sometimes files an artist's songs under a different artist with the same name
// (the real "che" and a pile of other "Che"s). For an artist page, this returns:
//  - the hand-made fixes for that Deezer artist (artist_fixes): releases and songs to add
//    or hide, and whether to skip the TIDAL check;
//  - the songs (ISRC) and releases (UPC barcode) of the same artist on TIDAL, which keeps
//    namesakes apart. The app looks those up on Deezer and adds any the page is missing.
// The TIDAL artist is the one with the same name whose songs share the most titles with
// what Deezer shows on the page (`t`): a namesake with no shared titles is never used.
const normTitle = (s) =>
  String(s || "")
    .toLowerCase()
    .replace(/\s*[([](feat|ft|with|prod)\b[^)\]]*[)\]]/g, "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\$/g, "s")
    .replace(/ø/g, "o")
    .replace(/[^\p{L}\p{N}]/gu, "");

async function artistExtra(c) {
  const url = new URL(c.request.url);
  const artist = url.searchParams.get("artist") || "";
  if (!/^\d{1,15}$/.test(artist)) fail(400, "Which artist?");
  const name = (url.searchParams.get("name") || "").trim().slice(0, 100);
  const country = /^[A-Z]{2}$/.test(url.searchParams.get("country") || "") ? url.searchParams.get("country") : "US";
  const titles = new Set(
    (url.searchParams.get("t") || "")
      .split("|")
      .slice(0, 60)
      .map(normTitle)
      .filter(Boolean),
  );

  // The hand-made fixes: always read, never cached, so a new one shows up at once.
  const out = { add: [], hide: [], tidal: null, tracks: [], albums: [] };
  let skipTidal = false;
  const rows = await c.env.DB.prepare("SELECT item, action FROM artist_fixes WHERE artist = ?").bind(artist).all();
  for (const r of rows.results || []) {
    if (r.action === "notidal") skipTidal = true;
    else if (/^(track|album):\d{1,15}$/.test(r.item || "") && (r.action === "add" || r.action === "hide")) out[r.action].push(r.item);
  }
  if (skipTidal || !name || !titles.size || !c.env.TIDAL_CLIENT_ID) return c.reply(200, out);

  // The TIDAL part is the same for everyone, so it's kept for a day.
  const cacheKey = new Request(`https://pulse-cache/artist-extra/v3/${country}/${artist}`);
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const hit = cache && (await cache.match(cacheKey));
  if (hit) return c.reply(200, { ...out, ...(await hit.json()) });
  if (await overLimit(c, "artist-extra", c.ip, ARTIST_CHECKS_PER_HOUR, 3600)) return c.reply(200, out);
  await note(c, "artist-extra", c.ip);

  let found = { tidal: null, tracks: [], albums: [] };
  try {
    found = await tidalArtistMatch(c.env, name, titles, country);
  } catch (e) {
    // TIDAL being down or slow shouldn't break artist pages: they show Deezer's list.
    if (!(e instanceof Reply)) console.error("artist-extra", e);
    return c.reply(200, out);
  }
  // A match is kept for a day; "no match" only for an hour, so it's soon asked again.
  const keep = found.tidal ? 86400 : 3600;
  if (cache) await cache.put(cacheKey, new Response(JSON.stringify(found), { headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${keep}` } }));
  return c.reply(200, { ...out, ...found });
}

async function tidalArtistMatch(env, name, titles, country) {
  // `why`: when nothing matched, the reason (handy when checking an artist by hand).
  const none = (why) => ({ tidal: null, tracks: [], albums: [], why });
  const search = await tidalGet(env, `/searchResults?filter[query]=${encodeURIComponent(name)}&countryCode=${country}&include=artists`);
  const result = Array.isArray(search.data) ? search.data[0] : search.data;
  const ids = (result?.relationships?.artists?.data || []).map((d) => d.id).slice(0, 10);
  if (!ids.length) return none("TIDAL found no artists for that name");
  // Names: from the search reply when it has them, else asked for.
  let named = (search.included || []).filter((x) => x.type === "artists");
  if (!named.length) named = (await tidalGet(env, `/artists?countryCode=${country}&${ids.map((id) => `filter[id]=${encodeURIComponent(id)}`).join("&")}`)).data || [];
  const want = normTitle(name);
  const candidates = ids.filter((id) => named.some((a) => a.id === id && normTitle(a.attributes?.name) === want)).slice(0, 5);
  if (!candidates.length) return none(`no TIDAL artist named exactly "${name}"`);
  const popularity = (id) => named.find((a) => a.id === id)?.attributes?.popularity || 0;

  let best = null;
  for (const id of candidates) {
    // The first page of each is enough to tell namesakes apart.
    const [tracks, albums] = await Promise.all([tidalArtistItems(env, id, "tracks", country), tidalArtistItems(env, id, "albums", country)]);
    const shared = new Set([...tracks, ...albums].map((x) => normTitle(x.title)).filter((t) => titles.has(t))).size;
    // Most shared titles wins. Equal: TIDAL often lists one artist twice, so the more
    // popular entry is used (a namesake sharing as many titles is very unlikely).
    if (shared > 0 && (!best || shared > best.shared || (shared === best.shared && popularity(id) > popularity(best.id)))) best = { id, shared, tracks, albums };
  }
  if (!best) return none(`${candidates.length} TIDAL artist(s) named "${name}", but none shares a title with the Deezer page`);
  // More of the one that matched, so older releases count too.
  [best.tracks, best.albums] = await Promise.all([tidalArtistItems(env, best.id, "tracks", country, 2), tidalArtistItems(env, best.id, "albums", country, 3)]);
  return {
    tidal: best.id,
    tracks: best.tracks.filter((t) => /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(t.isrc)).map(({ isrc, title }) => ({ isrc, title })).slice(0, 60),
    albums: best.albums.filter((a) => /^\d{8,14}$/.test(a.upc)).map(({ upc, title }) => ({ upc, title })).slice(0, 100),
  };
}

// An artist's songs or releases, with their codes: the first `pages` pages (TIDAL's size).
async function tidalArtistItems(env, id, kind, country, pages = 1) {
  const extra = kind === "tracks" ? "&collapseBy=FINGERPRINT" : "";
  let path = `/artists/${encodeURIComponent(id)}/relationships/${kind}?countryCode=${country}&include=${kind}${extra}`;
  const out = [];
  for (let page = 0; page < pages && path; page++) {
    const doc = await tidalGet(env, path);
    const byId = new Map((doc.included || []).filter((x) => x.type === kind).map((x) => [x.id, x.attributes || {}]));
    for (const d of doc.data || []) {
      const a = byId.get(d.id);
      if (a) out.push({ title: a.title || "", isrc: a.isrc || "", upc: String(a.barcodeId || "") });
    }
    // The next page's link: "/artists/…" or a full address.
    const next = doc.links?.next || "";
    path = next ? next.replace(/^https?:\/\/[^/]+(\/v2)?/, "") : "";
    if (path && !path.startsWith("/")) path = "";
  }
  return out;
}
