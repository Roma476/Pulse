import worker from "./worker.js";
import { makeD1 } from "./d1.mjs";
import assert from "node:assert/strict";
const outbox = [];
const env = { DB: makeD1(), MAIL_HOOK: (m) => outbox.push(m) };
let ip = "1.1.1.1";
async function call(method, path, body, { token, origin } = {}) {
  const headers = { "CF-Connecting-IP": ip };
  if (token) headers.Authorization = "Bearer " + token;
  if (origin) headers.Origin = origin;
  const r = await worker.fetch(new Request("https://acc.example" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env);
  return { status: r.status, data: await r.json() };
}
let r, n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

r = await call("GET", "/"); ok(r.status === 200 && r.data.ok, "alive");
// signup rules
for (const [u, p, want] of [["ab", "password1", 400], ["Bad Name", "password1", 400], ["admin", "password1", 400], [".joe", "password1", 400], ["joe", "short", 400], ["joe", "xxjoexx123", 400]])
  { r = await call("POST", "/signup", { username: u, password: p, email: u.replace(/\W/g, "") + "@example.com" }); ok(r.status === want, `signup ${u}/${p} -> ${r.status} ${r.data.error}`); }
r = await call("POST", "/signup", { username: "nomail", password: "correct horse", email: "" }); ok(r.status === 400 && /email/.test(r.data.error), "email required");
ip = "1.1.1.2";
r = await call("POST", "/signup", { username: "oldapp", password: "correct horse" }); ok(r.status === 201 && r.data.user.email === "", "Pulse 1.0 (sends no email) can still sign up");
r = await call("POST", "/signup", { username: "oldapp2", password: "correct horse" }); ok(r.status === 201, "more than one account without an email");
r = await call("GET", "/me", undefined, { token: r.data.token }); ok(r.data.user.email === "", "and the app is told it has none");
ip = "1.1.1.1";
r = await call("POST", "/signup", { username: "nomail", password: "correct horse", email: "not-an-email" }); ok(r.status === 400, "email checked");
// age: 13 and older only; the birthday isn't stored
{
  const now = new Date();
  const ymd = (yearsAgo, dayShift = 0) => { const d = new Date(Date.UTC(now.getUTCFullYear() - yearsAgo, now.getUTCMonth(), now.getUTCDate() + dayShift)); return d.toISOString().slice(0, 10); };
  r = await call("POST", "/signup", { username: "kid12", password: "correct horse", email: "kid12@example.com", birthdate: ymd(13, 1) }); ok(r.status === 403 && /13/.test(r.data.error), "12 (13 tomorrow) is refused");
  r = await call("POST", "/signup", { username: "teen13", password: "correct horse", email: "teen13@example.com", birthdate: ymd(13) }); ok(r.status === 201, "13 today is fine");
  r = await call("POST", "/signup", { username: "baddate", password: "correct horse", email: "bad@example.com", birthdate: "2001-02-30" }); ok(r.status === 400, "not a real date");
  r = await call("POST", "/signup", { username: "future", password: "correct horse", email: "fut@example.com", birthdate: ymd(-1) }); ok(r.status === 400, "a future birthday");
  const row = await env.DB.prepare("SELECT * FROM users WHERE username = 'teen13'").first();
  ok(!Object.keys(row).some((k) => /birth/.test(k)) && !Object.values(row).includes(ymd(13)), "birthday not stored");
  const strict = { ...env, REQUIRE_BIRTHDATE: "1" };
  const res = await worker.fetch(new Request("https://acc.example/signup", { method: "POST", body: JSON.stringify({ username: "oldapp3", password: "correct horse", email: "o3@example.com" }) }), strict);
  ok(res.status === 400 && /Update/.test((await res.json()).error), "with REQUIRE_BIRTHDATE, apps that don't ask are told to update");
}
r = await call("POST", "/signup", { username: "Mercy_1", password: "correct horse", email: " Mercy@Example.com " }); ok(r.status === 201 && /^[0-9a-f]{64}$/.test(r.data.token) && r.data.user.username === "mercy_1" && r.data.user.email === "mercy@example.com", "signup ok, lowercased");
const tok = r.data.token;
r = await call("POST", "/signup", { username: "mercy_1", password: "another one", email: "x@example.com" }); ok(r.status === 409, "taken");
r = await call("POST", "/signup", { username: "mercy_2", password: "another one", email: "MERCY@example.com" }); ok(r.status === 409 && /email/.test(r.data.error), "email used once");
// nothing secret stored in the clear
const row = env.DB.raw.prepare("SELECT * FROM users").get(); ok(row.pass_hash.length === 64 && !JSON.stringify(row).includes("correct horse"), "password hashed");
ok(!env.DB.raw.prepare("SELECT token_hash FROM sessions").all().some(s => s.token_hash === tok), "only token hash stored");
// login
r = await call("POST", "/login", { username: "mercy_1", password: "wrong pass" }); ok(r.status === 401 && r.data.error === "Wrong username or password.", "wrong password");
r = await call("POST", "/login", { username: "nobody", password: "wrong pass" }); ok(r.status === 401 && r.data.error === "Wrong username or password.", "same message for unknown user");
r = await call("POST", "/login", { username: "MERCY_1", password: "correct horse" }); ok(r.status === 200 && r.data.token !== tok, "login ok");
const tok2 = r.data.token;
r = await call("POST", "/login", { username: "Mercy@Example.com", password: "correct horse" }); ok(r.status === 200 && r.data.user.username === "mercy_1", "login with email");
r = await call("GET", "/me", undefined, { token: tok }); ok(r.data.user.email === "mercy@example.com", "me shows own email");
r = await call("GET", "/me", undefined, { token: tok }); ok(r.status === 200 && r.data.user.username === "mercy_1", "me");
r = await call("GET", "/me", undefined, { token: "f".repeat(64) }); ok(r.status === 401, "bad token");
r = await call("GET", "/me"); ok(r.status === 401, "no token");
r = await call("PUT", "/me", { bio: "  hi there  " }, { token: tok }); ok(r.data.user.bio === "hi there", "bio");
// websites can't change things
r = await call("POST", "/login", { username: "mercy_1", password: "correct horse" }, { origin: "https://evil.example" }); ok(r.status === 403, "no website writes");
r = await call("GET", "/users/mercy_1", undefined, { origin: "https://mercy123xz.github.io" }); ok(r.status === 200, "website can read");
r = await call("POST", "/login", { username: "mercy_1", password: "correct horse" }, { origin: "https://mercy123xz.github.io" }); ok(r.status === 200 && r.data.token, "Pulse's website can sign in");
r = await call("GET", "/me", undefined, { token: r.data.token, origin: "https://mercy123xz.github.io" }); ok(r.status === 200, "and use the account");
// sign-up on the website: Turnstile, the Terms and a birthday
{
  const web = { origin: "https://listen2pulse.github.io" };
  const form = { username: "webby", password: "web password", email: "w@example.com", birthdate: "2000-05-05", agree: true, turnstile: "tok" };
  r = await call("POST", "/signup", form, web); ok(r.status === 503 && /app/.test(r.data.error), "closed until TURNSTILE_SECRET is set");
  env.TURNSTILE_SECRET = "secret";
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("turnstile")) return new Response(JSON.stringify({ success: init.body.get("response") === "good" && init.body.get("secret") === "secret" }));
    return realFetch(url, init);
  };
  r = await call("POST", "/signup", form, web); ok(r.status === 403 && /anti-spam/.test(r.data.error), "a failed Turnstile check is refused");
  r = await call("POST", "/signup", { ...form, turnstile: "good", agree: false }, web); ok(r.status === 400 && /Terms/.test(r.data.error), "must agree to the Terms");
  const { birthdate, ...noBirthday } = form;
  r = await call("POST", "/signup", { ...noBirthday, turnstile: "good" }, web); ok(r.status === 400 && /birthday/.test(r.data.error), "the website always asks for a birthday");
  r = await call("POST", "/signup", { ...form, turnstile: "good", birthdate: "2020-01-01" }, web); ok(r.status === 403 && /13/.test(r.data.error), "under 13 refused on the website too");
  r = await call("POST", "/signup", { ...form, turnstile: "good" }, web); ok(r.status === 201 && r.data.user.username === "webby", "sign-up on the website");
  r = await call("POST", "/login", { username: "webby", password: "web password" }); ok(r.status === 200, "and that account works in the app");
  globalThis.fetch = realFetch;
  delete env.TURNSTILE_SECRET;
}
r = await worker.fetch(new Request("https://acc.example/login", { method: "OPTIONS", headers: { Origin: "https://mercy123xz.github.io" } }), env);
ok(r.status === 204 && r.headers.get("Access-Control-Allow-Origin") === "https://mercy123xz.github.io" && /Authorization/.test(r.headers.get("Access-Control-Allow-Headers")) && /DELETE/.test(r.headers.get("Access-Control-Allow-Methods")), "the website may send sign-ins");
r = await worker.fetch(new Request("https://acc.example/login", { method: "OPTIONS", headers: { Origin: "https://listen2pulse.github.io" } }), env);
ok(r.headers.get("Access-Control-Allow-Origin") === "https://listen2pulse.github.io", "the new website address is allowed too");
r = await worker.fetch(new Request("https://acc.example/login", { method: "OPTIONS", headers: { Origin: "https://evil.example" } }), env);
ok(r.headers.get("Access-Control-Allow-Origin") !== "https://evil.example", "other websites aren't");
// publish
const tracks = [
  { id: "dz:1", title: "Get Away", duration: 100, artist: { id: "141771412", name: "OsamaSon", picture: "https://cdn-images.dzcdn.net/images/artist/x/56x56.jpg" }, album: { id: "9", title: "psykotic" }, cover_small: "https://cdn-images.dzcdn.net/images/cover/a/56x56.jpg", cover_big: "https://evil.example/track.png", explicit: true, featured: [], secret: "x" },
  { id: "local:C:\\Users\\me\\Music\\a.mp3", title: "private", duration: 1, artist: { id: "", name: "" } },
  { id: "yt:abc", title: "Song", duration: 90, artist: { id: "", name: "Someone" }, cover_big: "https://i.ytimg.com/vi/abc/hqdefault.jpg" },
];
r = await call("POST", "/playlists", { name: "Rage", tracks }, { token: tok }); ok(r.status === 201 && /^[A-Za-z0-9]{10}$/.test(r.data.id) && r.data.count === 2, "publish, local song dropped");
const pid = r.data.id;
r = await call("GET", "/playlists/" + pid); ok(r.status === 200 && r.data.username === "mercy_1" && r.data.tracks.length === 2, "public read");
ok(r.data.tracks[0].cover_big === null && r.data.tracks[0].cover_small.includes("dzcdn") && r.data.tracks[0].secret === undefined, "pictures only from music services, extra fields dropped");
ok(r.data.cover === "https://cdn-images.dzcdn.net/images/cover/a/56x56.jpg", "cover from first allowed picture");
ok(!JSON.stringify(r.data).includes("Users\\\\me"), "no file paths");
r = await call("POST", "/playlists", { name: "only local", tracks: [tracks[1]] }, { token: tok }); ok(r.status === 400, "nothing shareable");
r = await call("POST", "/playlists", { name: "x", tracks: Array(2001).fill(tracks[0]) }, { token: tok }); ok(r.status === 400, "too many songs");
r = await call("POST", "/playlists", { name: "Rage", tracks }); ok(r.status === 401, "publish needs sign in");
// someone else
ip = "2.2.2.2";
r = await call("POST", "/signup", { username: "other", password: "second pass 1", email: "other@example.com" }); const other = r.data.token;
r = await call("PUT", "/playlists/" + pid, { name: "mine now", tracks }, { token: other }); ok(r.status === 403, "can't edit others");
r = await call("DELETE", "/playlists/" + pid, undefined, { token: other }); ok(r.status === 403, "can't delete others");
r = await call("PUT", "/playlists/" + pid, { name: "Rage 2", tracks: [tracks[0]] }, { token: tok2 }); ok(r.status === 200 && r.data.count === 1, "owner updates from other session");
r = await call("GET", "/users/MERCY_1"); ok(r.status === 200 && r.data.playlists.length === 1 && r.data.playlists[0].name === "Rage 2" && r.data.user.bio === "hi there", "profile");
ok(!("pass_hash" in r.data.user) && !("id" in r.data.user) && !("email" in r.data.user), "profile shows nothing private");
r = await call("GET", "/search?q=mer"); ok(r.data.users.length === 1 && r.data.users[0].username === "mercy_1", "user search");
// reports: three different people hide it, the same one can't count twice
for (const a of ["3.3.3.3", "3.3.3.3", "4.4.4.4"]) { ip = a; r = await call("POST", "/report", { playlist: pid, reason: "spam" }); ok(r.status === 200, "report"); }
r = await call("GET", "/playlists/" + pid); ok(r.status === 200, "two reporters: still up");
ip = "5.5.5.5"; await call("POST", "/report", { playlist: pid, reason: "spam" });
r = await call("GET", "/playlists/" + pid); ok(r.status === 404, "three reporters: hidden");
// rate limits
ip = "6.6.6.6";
for (let i = 0; i < 10; i++) await call("POST", "/login", { username: "other", password: "nope nope" });
r = await call("POST", "/login", { username: "other", password: "second pass 1" }); ok(r.status === 429, "login limited after 10 misses");
ip = "7.7.7.7";
for (let i = 0; i < 5; i++) { r = await call("POST", "/signup", { username: "bulk" + i, password: "bulk pass 1", email: `bulk${i}@example.com` }); ok(r.status === 201, "signup " + i); }
r = await call("POST", "/signup", { username: "bulk9", password: "bulk pass 1", email: "bulk9@example.com" }); ok(r.status === 429, "signup limited per IP");
// password change signs out other sessions
r = await call("POST", "/me/password", { old: "wrong", new: "new password 2" }, { token: tok }); ok(r.status === 401, "old password checked");
r = await call("POST", "/me/password", { old: "correct horse", new: "new password 2" }, { token: tok }); ok(r.status === 200, "password changed");
r = await call("GET", "/me", undefined, { token: tok2 }); ok(r.status === 401, "other session signed out");
r = await call("GET", "/me", undefined, { token: tok }); ok(r.status === 200, "this session kept");
// change email: needs the password, can't take someone else's
r = await call("PUT", "/me/email", { email: "new@example.com", password: "wrong" }, { token: tok }); ok(r.status === 401, "email change needs password");
r = await call("PUT", "/me/email", { email: "other@example.com", password: "new password 2" }, { token: tok }); ok(r.status === 409, "email taken");
r = await call("PUT", "/me/email", { email: "New@Example.com", password: "new password 2" }, { token: tok }); ok(r.status === 200 && r.data.user.email === "new@example.com", "email changed");
// forgot password
ip = "9.9.9.9";
outbox.length = 0;
r = await call("POST", "/reset/start", { who: "nobody" }); ok(r.status === 200 && outbox.length === 0, "unknown account: same reply, no mail");
r = await call("POST", "/reset/start", { who: "MERCY_1" }); ok(r.status === 200 && outbox.length === 1 && outbox[0].to === "new@example.com", "code mailed");
let code = outbox[0].subject.slice(0, 6); ok(/^\d{6}$/.test(code) && outbox[0].text.includes(code), "six-digit code");
ok(outbox[0].params.code === code && outbox[0].params.username === "mercy_1" && outbox[0].params.minutes === "15", "values for an EmailJS template");
ok(outbox[0].params.ip === "9.9.9.9" && outbox[0].params.location && outbox[0].params.time, "where and when the reset was asked for");
ok(!JSON.stringify(env.DB.raw.prepare("SELECT * FROM resets").all()).includes(code), "only the code's hash stored");
const wrong = code === "000000" ? "111111" : "000000";
r = await call("POST", "/reset/finish", { who: "mercy_1", code: wrong, password: "reset pass 3" }); ok(r.status === 400 && r.data.error === "That code is wrong.", "wrong code");
r = await call("POST", "/reset/finish", { who: "new@example.com", code, password: "short" }); ok(r.status === 400 && /8/.test(r.data.error), "new password checked");
r = await call("POST", "/reset/finish", { who: "new@example.com", code: code.slice(0, 3) + " " + code.slice(3), password: "reset pass 3" }); ok(r.status === 200 && /^[0-9a-f]{64}$/.test(r.data.token), "reset ok, signed in");
const tok4 = r.data.token;
r = await call("GET", "/me", undefined, { token: tok }); ok(r.status === 401, "reset signs out everywhere else");
r = await call("POST", "/reset/finish", { who: "mercy_1", code, password: "reset pass 4" }); ok(r.status === 400 && /expired/.test(r.data.error), "code works once");
outbox.length = 0;
await call("POST", "/reset/start", { who: "mercy_1" }); code = outbox[0].subject.slice(0, 6);
for (let i = 0; i < 5; i++) r = await call("POST", "/reset/finish", { who: "mercy_1", code: code === "000000" ? "111111" : "000000", password: "reset pass 4" });
ok(r.data.error === "Too many wrong codes. Ask for a new one.", "5 wrong codes and it's gone");
r = await call("POST", "/reset/finish", { who: "mercy_1", code, password: "reset pass 4" }); ok(r.status === 400, "right code no longer works");
// (2 codes mailed to this account so far this hour)
ip = "9.9.9.10"; outbox.length = 0;
await call("POST", "/reset/start", { who: "mercy_1" });
r = await call("POST", "/reset/start", { who: "mercy_1" }); ok(r.status === 200 && outbox.length === 1, "3 mails per account per hour (and the reply doesn't say)");
for (let i = 0; i < 3; i++) await call("POST", "/reset/start", { who: "other" });
r = await call("POST", "/reset/start", { who: "other" }); ok(r.status === 429, "5 asks per address per hour");
const noMail = { DB: env.DB };
r = await worker.fetch(new Request("https://acc.example/reset/start", { method: "POST", headers: { "CF-Connecting-IP": "10.0.0.1" }, body: JSON.stringify({ who: "mercy_1" }) }), noMail);
ok(r.status === 503, "says so when mail isn't set up");
r = await call("POST", "/login", { username: "mercy_1", password: "reset pass 3" }); ok(r.status === 200, "new password works");
// logout, delete
r = await call("POST", "/logout", undefined, { token: tok4 }); r = await call("GET", "/me", undefined, { token: tok4 }); ok(r.status === 401, "logged out");
ip = "8.8.8.8"; r = await call("POST", "/login", { username: "mercy_1", password: "reset pass 3" }); const tok3 = r.data.token;
r = await call("DELETE", "/me", { password: "nope" }, { token: tok3 }); ok(r.status === 401, "delete needs password");
r = await call("DELETE", "/me", { password: "reset pass 3" }, { token: tok3 }); ok(r.status === 200, "deleted");
ok(env.DB.raw.prepare("SELECT COUNT(*) n FROM playlists").get().n === 0 && env.DB.raw.prepare("SELECT COUNT(*) n FROM reports").get().n === 0, "playlists and reports gone");
r = await call("GET", "/users/mercy_1"); ok(r.status === 404, "profile gone");
// early supporters
ip = "10.1.1.1";
r = await call("POST", "/signup", { username: "earlybird", password: "correct horse", email: "early@example.com" });
const early = r.data.token;
await call("POST", "/signup", { username: "latecomer", password: "correct horse", email: "late@example.com" });
// Fewer than 100 accounts so far: new ones are early supporters on their own.
r = await call("GET", "/users/latecomer"); ok(r.data.user.supporter === true, "the first 100 accounts are supporters");
env.DB.raw.exec("UPDATE users SET supporter = 0 WHERE username = 'latecomer'");
env.DB.raw.exec("UPDATE users SET supporter = 1 WHERE username = 'earlybird'");
r = await call("GET", "/supporters"); ok(r.status === 200 && r.data.supporters.includes("earlybird") && !r.data.supporters.includes("latecomer"), "supporters listed");
r = await call("GET", "/users/earlybird"); ok(r.data.user.supporter === true, "badge on the profile");
r = await call("GET", "/users/latecomer"); ok(r.data.user.supporter === false, "no badge for others");
r = await call("GET", "/me", undefined, { token: early }); ok(r.data.user.supporter === true, "the app is told you're a supporter");
// profile pictures
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6]).toString("base64");
r = await call("PUT", "/me/avatar", { data: Buffer.from("<svg onload=alert(1)>").toString("base64") }, { token: early }); ok(r.status === 400, "only real pictures");
r = await call("PUT", "/me/avatar", { data: Buffer.alloc(300000, 0xff).toString("base64") }, { token: early }); ok(r.status === 413 || r.status === 400, "too big");
r = await call("PUT", "/me/avatar", { data: jpeg }); ok(r.status === 401, "signed in only");
r = await call("PUT", "/me/avatar", { data: jpeg }, { token: early }); ok(r.status === 200 && /\/avatars\/earlybird\?v=\d+$/.test(r.data.user.avatar), "picture saved");
r = await call("GET", "/users/earlybird"); ok(r.data.user.avatar && r.data.user.avatar.includes("/avatars/earlybird"), "others see the picture");
let pic = await worker.fetch(new Request("https://acc.example/avatars/earlybird"), env);
ok(pic.status === 200 && pic.headers.get("Content-Type") === "image/jpeg" && (await pic.arrayBuffer()).byteLength === 10 && pic.headers.get("X-Content-Type-Options") === "nosniff", "picture served as a JPEG");
r = await call("GET", "/users/latecomer"); ok(r.data.user.avatar === null, "no picture, no address");
r = await call("DELETE", "/me/avatar", undefined, { token: early }); ok(r.status === 200 && r.data.user.avatar === null, "picture removed");
pic = await worker.fetch(new Request("https://acc.example/avatars/earlybird"), env); ok(pic.status === 404, "and gone");
// Past 100 accounts: no more automatic supporters.
for (let i = 0; i < 100; i++) env.DB.raw.exec(`INSERT INTO users (username, email, pass_hash, pass_salt, bio, created) VALUES ('filler${i}', NULL, 'x', 'x', '', 1)`);
ip = "10.9.9.9";
r = await call("POST", "/signup", { username: "number101", password: "correct horse", email: "n101@example.com" });
ok(r.status === 201 && r.data.user.supporter === false, "account 101+ isn't automatically a supporter");
// song fixes
env.DB.raw.exec("INSERT INTO song_fixes (id, duration, video, note) VALUES ('dz:1', 227, NULL, 'clip'), ('dz:2', NULL, 'abcDEF12345', 'wrong video'), ('dz:3', NULL, NULL, 'empty')");
r = await call("GET", "/fixes?ids=dz:1,dz:2,dz:3,dz:4,bad id,dz:1");
ok(r.status === 200 && r.data.fixes["dz:1"].duration === 227 && r.data.fixes["dz:2"].video === "abcDEF12345" && !r.data.fixes["dz:3"] && !r.data.fixes["dz:4"], "song fixes");
r = await call("GET", "/fixes"); ok(r.status === 200 && Object.keys(r.data.fixes).length === 0, "no ids, no fixes");
// artist pages: hand-made fixes, and the same artist on TIDAL
{
  env.DB.raw.exec("INSERT INTO artist_fixes (artist, item, action, note) VALUES ('111', 'track:5', 'add', 'x'), ('111', 'album:6', 'hide', 'x'), ('111', 'bad', 'add', 'x'), ('222', '*', 'notidal', 'x')");
  r = await call("GET", "/artist-extra?artist=111&name=che&t=Matches");
  ok(r.status === 200 && r.data.add.join() === "track:5" && r.data.hide.join() === "album:6" && r.data.tidal === null, "artist fixes, without TIDAL set up");
  r = await call("GET", "/artist-extra?artist=abc"); ok(r.status === 400, "artist must be a Deezer number");
  // A TIDAL with two artists called "che": one shares titles with the Deezer page.
  env.TIDAL_CLIENT_ID = "id"; env.TIDAL_CLIENT_SECRET = "secret";
  const realFetch = globalThis.fetch;
  let calls = 0;
  const art = (id, name) => ({ id, type: "artists", attributes: { name } });
  const tracksOf = { t1: [["Matches (feat. Tezzus)", "USAAA2600001"], ["Gourmet", "USAAA2600002"], ["KickAss (Pull Up Pls)", "USAAA2600003"]], t2: [["Some Polka", "DEBBB9900001"]] };
  const albumsOf = { t1: [["RichPhønks", "198000000001"], ["KickAss (Pull Up Pls)", "198000000002"]], t2: [["Polka Hits", "400000000001"]] };
  globalThis.fetch = async (url) => {
    const u = String(url); calls++;
    const json = (o) => new Response(JSON.stringify(o));
    if (u.includes("auth.tidal.com")) return json({ access_token: "tok", expires_in: 3600 });
    if (u.includes("/searchResults")) return json({ data: [{ relationships: { artists: { data: [{ id: "t2" }, { id: "t1" }, { id: "t3" }] } } }], included: [art("t1", "che"), art("t2", "Che"), art("t3", "Cheeky")] });
    const m = u.match(/\/artists\/(\w+)\/relationships\/(tracks|albums)/);
    if (m) {
      // Two items a page, with a link to the next page, like TIDAL.
      const all = (m[2] === "tracks" ? tracksOf : albumsOf)[m[1]] || [];
      const from = +(u.match(/page\[cursor\]=(\d+)/)?.[1] || 0);
      const list = all.slice(from, from + 2);
      const next = from + 2 < all.length ? `/artists/${m[1]}/relationships/${m[2]}?countryCode=US&include=${m[2]}&page[cursor]=${from + 2}` : undefined;
      return json({ data: list.map((_, i) => ({ id: `${m[1]}${m[2]}${from + i}` })), included: list.map(([title, code], i) => ({ id: `${m[1]}${m[2]}${from + i}`, type: m[2], attributes: m[2] === "tracks" ? { title, isrc: code } : { title, barcodeId: code } })), links: { next } });
    }
    return new Response("{}", { status: 404 });
  };
  r = await call("GET", "/artist-extra?artist=333&name=che&t=" + encodeURIComponent("KickAss (Pull Up Pls)|Something Else"));
  ok(r.status === 200 && r.data.tidal === "t1" && r.data.tracks.map((t) => t.isrc).includes("USAAA2600001") && r.data.albums.some((a) => a.upc === "198000000001"), "picks the che who shares titles, and returns their songs and releases");
  ok(!r.data.tracks.some((t) => t.isrc.startsWith("DE")), "never the namesake's songs");
  ok(r.data.tracks.some((t) => t.isrc === "USAAA2600003") && r.data.albums.length === 2, "follows TIDAL's next pages");
  r = await call("GET", "/artist-extra?artist=444&name=che&t=Nothing%20In%20Common");
  ok(r.status === 200 && r.data.tidal === null && r.data.tracks.length === 0 && /none shares a title/.test(r.data.why), "no shared titles: nothing added, and says why");
  const before = calls;
  r = await call("GET", "/artist-extra?artist=222&name=che&t=Matches");
  ok(r.data.tidal === null && calls === before, "notidal skips the TIDAL check");
  globalThis.fetch = async () => new Response("down", { status: 500 });
  r = await call("GET", "/artist-extra?artist=555&name=che&t=Matches");
  ok(r.status === 200 && r.data.tidal === null, "TIDAL down: the page still works");
  globalThis.fetch = realFetch;
  delete env.TIDAL_CLIENT_ID; delete env.TIDAL_CLIENT_SECRET;
}
// Sign in with Discord
{
  const realFetch = globalThis.fetch;
  const people = {
    c1: { id: "1001000000000000", username: "cooldude", global_name: "Cool Dude", email: "cool@example.com", verified: true },
    c2: { id: "1002000000000000", username: "noverify", global_name: null, email: "nv@example.com", verified: false },
    c3: { id: "1003000000000000", username: "clash", global_name: "Clash", email: "pw@example.com", verified: true },
    c4: { id: "1004000000000000", username: "admin", global_name: "Admin", email: "a4@example.com", verified: true },
    c5: { id: "1005000000000000", username: "linker", global_name: "Linker", email: "l5@example.com", verified: true },
    c6: { id: "1006000000000000", username: "plain", global_name: "Plain", email: "p6@example.com", verified: true },
  };
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.endsWith("/oauth2/token")) { const code = new URLSearchParams(init.body).get("code"); return people[code] ? new Response(JSON.stringify({ access_token: code })) : new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }); }
    if (u.endsWith("/users/@me")) return new Response(JSON.stringify(people[init.headers.Authorization.slice(7)]));
    return new Response("{}", { status: 404 });
  };
  ip = "9.9.9.6";
  r = await call("POST", "/signup", { username: "pwuser", password: "correct horse", email: "pw@example.com" }); ok(r.status === 201, "an ordinary account for the link tests");
  const tok = r.data.token;
  ip = "9.9.9.9";
  r = await call("POST", "/auth/start", { provider: "discord" }); ok(r.status === 503, "no Discord keys: not set up");
  env.DISCORD_CLIENT_ID = "123"; env.DISCORD_CLIENT_SECRET = "shh";
  const sha = async (x) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(x)))].map((v) => v.toString(16).padStart(2, "0")).join("");
  const start = async (extra = {}, opts) => {
    const verifier = [...crypto.getRandomValues(new Uint8Array(32))].map((v) => v.toString(16).padStart(2, "0")).join("");
    const x = await call("POST", "/auth/start", { provider: "discord", challenge: await sha(verifier), ...(opts?.origin ? {} : { port: 41234 }), ...extra }, opts);
    ok(x.status === 200, "start " + JSON.stringify(x.data));
    return { verifier, url: new URL(x.data.url), ticket: "" };
  };
  // Discord sending the browser back; the server sends it on with a ticket.
  const callback = async (s, code) => {
    const r = await worker.fetch(new Request(`https://acc.example/auth/discord/callback?state=${s.url.searchParams.get("state")}${code ? "&code=" + code : "&error=access_denied"}`, { headers: { "CF-Connecting-IP": ip } }), env);
    const t = (r.headers.get("Location") || "").split(/ticket=|#discord=/)[1]; if (t) s.ticket = t;
    return r;
  };
  const poll = (s) => call("POST", "/auth/claim", { ticket: s.ticket, verifier: s.verifier });
  r = await call("POST", "/auth/start", { provider: "github" }); ok(r.status === 400, "only Discord");
  let s = await start();
  ok(s.url.host === "discord.com" && s.url.searchParams.get("redirect_uri") === "https://acc.example/auth/discord/callback" && s.url.searchParams.get("scope") === "identify email" && s.url.searchParams.get("client_id") === "123", "Discord address is right");
  ok((await poll(s)).data.status === "expired", "nothing to claim before Discord answers");
  r = await call("POST", "/auth/start", { provider: "discord", challenge: await sha("x") }); ok(r.status === 400, "the app has to say which port");
  r = await call("POST", "/auth/start", { provider: "discord", challenge: await sha("x"), port: 80 }); ok(r.status === 400, "and not a low one");
  r = await call("POST", "/auth/start", { provider: "discord", port: 41234 }); ok(r.status === 400, "and send its verifier");
  r = await call("POST", "/auth/claim", { ticket: "0".repeat(48), verifier: "0".repeat(64) }); ok(r.data.status === "expired", "unknown ticket");
  r = await callback({ url: new URL("https://x/?state=nope") }, "c1"); ok(r.status === 200 && /expired/.test(await r.text()), "unknown state");
  r = await callback({ url: new URL("https://x/?state=nope") }, "c1"); ok(r.status === 200 && /expired/.test(await r.text()), "unknown state");
  r = await callback(s, "c1"); ok(r.status === 302 && r.headers.get("Location").startsWith("http://127.0.0.1:41234/pulse-auth?ticket=") && s.ticket.length === 48, "the app's browser is sent to its own port with a ticket");
  { const other = await start(); const t = s.ticket; r = await call("POST", "/auth/claim", { ticket: t, verifier: other.verifier }); ok(r.data.status === "expired", "the ticket is no good without the starter's verifier (a link handed to somebody else)"); }
  r = await callback(s, "c1"); ok(/expired/.test(await r.text()), "a state works once");
  r = await poll(s); ok(r.data.status === "new" && r.data.suggested === "cooldude" && r.data.discord_name === "Cool Dude" && r.data.needs_email === false, "new person: suggested username, verified email is enough");
  // finishing
  const fin = (extra) => call("POST", "/auth/finish", { ticket: s.ticket, verifier: s.verifier, password: "a long password", ...extra });
  const bd = new Date(); const ymd = (y) => `${bd.getUTCFullYear() - y}-${String(bd.getUTCMonth() + 1).padStart(2, "0")}-${String(bd.getUTCDate()).padStart(2, "0")}`;
  r = await fin({ username: "cooldude" }); ok(r.status === 400 && /birthday/.test(r.data.error), "birthday needed");
  r = await fin({ username: "cooldude", birthdate: ymd(12) }); ok(r.status === 403, "under 13 refused");
  r = await fin({ username: "admin", birthdate: ymd(20) }); ok(r.status === 400, "username rules apply");
  r = await fin({ username: "pwuser", birthdate: ymd(20) }); ok(r.status === 409, "taken username");
  r = await fin({ username: "cooldude", birthdate: ymd(20), password: "" }); ok(r.status === 400 && /password/i.test(r.data.error), "a password is needed");
  r = await fin({ username: "cooldude", birthdate: ymd(20), password: "cooldude99" }); ok(r.status === 400 && /username/.test(r.data.error), "password rules apply");
  r = await fin({ username: "cooldude", birthdate: ymd(20) }); ok(r.status === 201 && r.data.user.has_password === true && r.data.user.discord === "Cool Dude" && r.data.user.email === "cool@example.com", "account made with a password");
  const cool = r.data.token;
  r = await fin({ username: "cooldude2", birthdate: ymd(20) }); ok(r.status === 400, "the sign-in is used up");
  const row = env.DB.raw.prepare("SELECT * FROM users WHERE username = 'cooldude'").get();
  ok(row.pass_hash.length === 64 && row.discord_id === "1001000000000000" && !JSON.stringify(row).includes("shh") && !JSON.stringify(row).includes("a long password"), "password hashed, Discord id kept");
  r = await call("POST", "/login", { username: "cooldude", password: "a long password" }); ok(r.status === 200, "the password works right away");
  // From here the account is made passwordless by hand: the server still copes with one (no old password needed, delete by username).
  env.DB.raw.exec("UPDATE users SET pass_hash = '' WHERE username = 'cooldude'");
  r = await call("GET", "/me", undefined, { token: cool }); ok(r.data.user.has_password === false && r.data.user.discord === "Cool Dude", "me says no password");
  r = await call("POST", "/login", { username: "cooldude", password: "anything long" }); ok(r.status === 401, "no password sign-in yet");
  r = await call("POST", "/login", { username: "cooldude", password: "" }); ok(r.status === 401, "empty password never works");
  r = await call("PUT", "/me/email", { email: "new@example.com", password: "" }, { token: cool }); ok(r.status === 400 && /password first/.test(r.data.error), "email change needs a password first");
  r = await call("DELETE", "/me/discord", { password: "x" }, { token: cool }); ok(r.status === 400 && /password first/.test(r.data.error), "can't remove Discord without a password");
  // adding a password
  r = await call("POST", "/me/password", { new: "cooldude99" }, { token: cool }); ok(r.status === 400 && /username/.test(r.data.error), "password rules apply");
  r = await call("POST", "/me/password", { new: "short" }, { token: cool }); ok(r.status === 400, "too short");
  r = await call("POST", "/me/password", { new: "a long password" }, { token: cool }); ok(r.status === 200 && r.data.user.has_password === true, "password added with no old one");
  r = await call("POST", "/login", { username: "cooldude", password: "a long password" }); ok(r.status === 200 && r.data.user.has_password === true, "now password sign-in works too");
  r = await call("POST", "/me/password", { new: "another long one" }, { token: cool }); ok(r.status === 401, "once it has a password, the old one is needed");
  r = await call("POST", "/me/password", { old: "a long password", new: "another long one" }, { token: cool }); ok(r.status === 200, "and then it changes as before");
  // signing in again with Discord
  s = await start(); await callback(s, "c1"); r = await poll(s);
  ok(r.data.status === "signed_in" && /^[0-9a-f]{64}$/.test(r.data.token) && r.data.user.username === "cooldude", "Discord sign-in for the same person");
  r = await poll(s); ok(r.data.status === "expired", "the sign-in key is handed out once");
  // cancelled, and a Discord that doesn't answer
  s = await start(); r = await callback(s, null); ok(r.status === 302 && s.ticket, "cancelling still sends the browser back");
  r = await poll(s); ok(r.data.status === "error" && /cancelled/.test(r.data.message), "app is told"); 
  s = await start(); await callback(s, "bad"); r = await poll(s); ok(r.data.status === "error" && /Discord/.test(r.data.message), "Discord refusing the code");
  // no verified email: asks for one. An address that's taken is never matched to its owner.
  ip = "9.9.9.8";
  s = await start(); await callback(s, "c2"); r = await poll(s); ok(r.data.status === "new" && r.data.suggested === "noverify" && r.data.needs_email === true, "unverified Discord email isn't used");
  r = await fin({ username: "noverify", birthdate: ymd(20) }); ok(r.status === 400 && /email/.test(r.data.error), "asks for an email");
  r = await fin({ username: "noverify", birthdate: ymd(20), email: "pw@example.com" }); ok(r.status === 409 && /email/.test(r.data.error), "an email in use is refused");
  r = await fin({ username: "noverify", birthdate: ymd(20), email: "typed@example.com" }); ok(r.status === 201 && r.data.user.email === "typed@example.com", "typed email works");
  s = await start(); await callback(s, "c3"); r = await poll(s);
  ok(r.data.status === "new" && r.data.needs_email === true, "Discord email that matches another account is not used, and the account is not joined");
  r = await fin({ username: "clash", birthdate: ymd(20), email: "clash@example.com" }); ok(r.status === 201 && r.data.user.username === "clash", "gets its own account");
  s = await start(); await callback(s, "c4"); r = await poll(s); ok(r.data.suggested === "", "a Discord name that isn't allowed isn't suggested");
  // joining Discord to an account you're signed in to
  ip = "9.9.9.7";
  r = await call("POST", "/auth/start", { provider: "discord", mode: "link", challenge: await sha("x"), port: 41234 }); ok(r.status === 401, "link needs you signed in");
  s = await start({ mode: "link" }, { token: tok }); await callback(s, "c1"); r = await poll(s);
  ok(r.data.status === "error" && /already joined/.test(r.data.message), "a Discord account can't be on two Pulse accounts");
  s = await start({ mode: "link" }, { token: tok }); await callback(s, "c5"); r = await poll(s);
  ok(r.data.status === "linked" && r.data.user.username === "pwuser" && r.data.user.discord === "Linker", "linked");
  r = await call("GET", "/me", undefined, { token: tok }); ok(r.data.user.discord === "Linker" && r.data.user.has_password === true, "me shows it");
  r = await call("GET", "/users/pwuser"); ok(!JSON.stringify(r.data).includes("Linker") && !JSON.stringify(r.data).includes("1005000000000000"), "Discord is never public");
  s = await start(); await callback(s, "c5"); r = await poll(s); ok(r.data.status === "signed_in" && r.data.user.username === "pwuser", "and now signs in to that account");
  r = await call("DELETE", "/me/discord", { password: "wrong one" }, { token: tok }); ok(r.status === 401, "removing Discord needs the password");
  r = await call("DELETE", "/me/discord", { password: "correct horse" }, { token: tok }); ok(r.status === 200 && r.data.user.discord === null, "removed");
  s = await start(); await callback(s, "c5"); r = await poll(s); ok(r.data.status === "new", "after removing, that Discord is a new person again");
  // the website: sent back to itself, only from Pulse's own pages
  s = await start({}, { origin: "https://listen2pulse.pages.dev" });
  r = await callback(s, "c6"); ok(r.status === 302 && r.headers.get("Location") === "https://listen2pulse.pages.dev/account/#discord=" + s.ticket, "website goes back to its account page");
  r = await call("POST", "/auth/start", { provider: "discord" }, { origin: "https://evil.example" }); ok(r.status === 403, "other websites can't start one");
  r = await call("POST", "/auth/finish", { ticket: s.ticket, verifier: s.verifier, username: "plain", birthdate: ymd(20) }); ok(r.status === 400 && /agree/.test(r.data.error), "website needs the Terms ticked");
  r = await call("POST", "/auth/finish", { ticket: s.ticket, verifier: s.verifier, username: "plain", password: "a long password", birthdate: ymd(20), agree: true }, { origin: "https://listen2pulse.pages.dev" }); ok(r.status === 201, "website account made");
  const plain = r.data.token;
  // deleting an account that has no password
  env.DB.raw.exec("UPDATE users SET pass_hash = '' WHERE username = 'plain'");
  r = await call("DELETE", "/me", { password: "x" }, { token: plain }); ok(r.status === 401 && /username/.test(r.data.error), "needs the username typed");
  r = await call("DELETE", "/me", { confirm: "PLAIN" }, { token: plain }); ok(r.status === 200, "deleted");
  ok(!env.DB.raw.prepare("SELECT 1 FROM users WHERE username = 'plain'").get(), "gone");
  // old rows are cleared, and a stale one stops working
  s = await start(); env.DB.raw.prepare("UPDATE oauth SET created = created - 700").run(); r = await poll(s); ok(r.data.status === "expired", "10 minutes and it's over");
  globalThis.fetch = realFetch; delete env.DISCORD_CLIENT_ID; delete env.DISCORD_CLIENT_SECRET;
}
// junk
r = await worker.fetch(new Request("https://acc.example/signup", { method: "POST", body: "{nope" }), env); ok(r.status === 400, "bad json");
r = await call("GET", "/nothing"); ok(r.status === 404, "404");
console.log(`all ${n} server checks passed`);
