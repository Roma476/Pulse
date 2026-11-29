//! Pulse accounts: signing in, publishing playlists, public profiles.
//!
//! Talks to the accounts server (server/ in the repo, a Cloudflare Worker). The sign-in
//! key is kept in its own file in Pulse's data folder (not in library backups) and sent
//! only to that server. Your password is sent once to sign in and never stored.

use crate::deezer::Track;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::Mutex;

/// The accounts server. Empty until it's set up (see server/README.md); online
/// features stay hidden until then.
const ACCOUNTS_URL: &str = "https://pulse-accounts.y0hyotuube.workers.dev";

/// Where public links point: the website's page for a playlist or a profile.
pub const SITE: &str = "https://listen2pulse.github.io/";

pub(crate) fn base() -> String {
    // Developer check: PULSE_DEBUG_ACCOUNTS points Pulse at a test server.
    std::env::var("PULSE_DEBUG_ACCOUNTS").unwrap_or_else(|_| ACCOUNTS_URL.to_string()).trim_end_matches('/').to_string()
}

/// Are online features set up in this build?
pub fn available() -> bool {
    !base().is_empty()
}

/// You, signed in.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Session {
    pub token: String,
    pub username: String,
    /// Where a code goes if you forget your password ("" if none was added yet).
    #[serde(default)]
    pub email: String,
    /// One of Pulse's early supporters: a badge, the Founders theme and a thank-you.
    #[serde(default)]
    pub supporter: bool,
    /// False for an account made with Discord that hasn't added a password yet.
    #[serde(default = "yes")]
    pub has_password: bool,
    /// The Discord name joined to this account, if any.
    #[serde(default)]
    pub discord: Option<String>,
}

fn yes() -> bool {
    true
}

/// A public profile.
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
#[serde(default)]
pub struct User {
    pub username: String,
    pub bio: String,
    pub created: u64,
    /// One of Pulse's early supporters (shown as a badge).
    pub supporter: bool,
    /// The address of their profile picture, if they have one.
    pub avatar: Option<String>,
}

/// A public playlist, as listed on a profile.
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
#[serde(default)]
pub struct Listed {
    pub id: String,
    pub name: String,
    pub count: u64,
    pub cover: Option<String>,
    pub updated: u64,
}

impl Listed {
    /// As a card in a grid of playlists (the id says it's a Pulse playlist).
    pub fn info(&self, owner: &str) -> crate::deezer::PlaylistInfo {
        crate::deezer::PlaylistInfo {
            id: format!("{PREFIX}{}", self.id),
            title: self.name.clone(),
            picture: self.cover.clone(),
            creator: owner.to_string(),
            nb_tracks: self.count,
        }
    }
}

/// Pulse playlist ids in a list of playlists start with this.
pub const PREFIX: &str = "pulse:";

/// A profile and its public playlists.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Profile {
    pub user: User,
    pub playlists: Vec<Listed>,
}

/// A public playlist with its songs.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Public {
    pub id: String,
    pub name: String,
    pub description: String,
    pub username: String,
    pub cover: Option<String>,
    pub created: u64,
    pub updated: u64,
    pub tracks: Vec<Track>,
}

impl Public {
    pub fn info(&self) -> crate::deezer::PlaylistInfo {
        crate::deezer::PlaylistInfo {
            id: format!("{PREFIX}{}", self.id),
            title: self.name.clone(),
            picture: self.cover.clone(),
            creator: self.username.clone(),
            nb_tracks: self.tracks.len() as u64,
        }
    }
}

// ---------------------------------------------------------------- the saved session

fn session_file() -> PathBuf {
    crate::settings::data_dir().join("account.json")
}

static SESSION: Mutex<Option<Option<Session>>> = Mutex::new(None);

/// Who's signed in on this computer.
pub fn session() -> Option<Session> {
    let mut s = SESSION.lock().unwrap();
    if s.is_none() {
        let read = std::fs::read(session_file()).ok().and_then(|b| serde_json::from_slice(&b).ok());
        *s = Some(read);
    }
    s.clone().flatten()
}

fn set_session(new: Option<Session>) {
    match &new {
        Some(s) => {
            let _ = std::fs::create_dir_all(crate::settings::data_dir());
            let _ = std::fs::write(session_file(), serde_json::to_vec(s).unwrap_or_default());
        }
        None => {
            let _ = std::fs::remove_file(session_file());
        }
    }
    *SESSION.lock().unwrap() = Some(new);
}

// ---------------------------------------------------------------- calls

/// One request to the server. The server's own message comes back on failure
/// ("That username is taken."). A 401 on a signed-in call means the session ended.
fn call(method: &str, path: &str, body: Option<Value>, signed_in: bool) -> Result<Value, String> {
    let url = format!("{}{path}", base());
    if base().is_empty() {
        return Err("Online features aren't set up in this version of Pulse.".into());
    }
    let token = if signed_in { Some(session().ok_or("Please sign in first.")?.token) } else { None };
    let agent = crate::net::api();
    let auth = token.map(|t| format!("Bearer {t}"));
    let result = match (method, body) {
        ("GET", _) => {
            let mut r = agent.get(&url).config().http_status_as_error(false).build();
            if let Some(a) = &auth {
                r = r.header("Authorization", a);
            }
            r.call()
        }
        ("DELETE", None) => {
            let mut r = agent.delete(&url).config().http_status_as_error(false).build();
            if let Some(a) = &auth {
                r = r.header("Authorization", a);
            }
            r.call()
        }
        (m, body) => {
            let body = body.unwrap_or(json!({}));
            let mut r = match m {
                "PUT" => agent.put(&url),
                "DELETE" => agent.delete(&url).force_send_body(),
                _ => agent.post(&url),
            }
            .config()
            .http_status_as_error(false)
            .build();
            if let Some(a) = &auth {
                r = r.header("Authorization", a);
            }
            r.send_json(&body)
        }
    };
    let mut resp = result.map_err(crate::net::friendly_error)?;
    let status = resp.status().as_u16();
    let text = resp.body_mut().with_config().limit(8 * 1024 * 1024).read_to_string().map_err(|e| format!("Couldn't read the reply ({e})"))?;
    let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    if (200..300).contains(&status) {
        return Ok(v);
    }
    let message =
        v.get("error").and_then(Value::as_str).map(str::to_owned).unwrap_or_else(|| format!("The accounts server returned an error (HTTP {status})."));
    // The session ended (not just a wrong password, which is a 401 too).
    if status == 401 && signed_in && message == "Please sign in again." {
        set_session(None);
    }
    Err(message)
}

/// Song fixes for these song ids (see `crate::fixes`). Songs without one aren't listed.
pub fn song_fixes(ids: &[String]) -> Result<std::collections::HashMap<String, crate::fixes::Fix>, String> {
    let v = call("GET", &format!("/fixes?ids={}", crate::net::encode(&ids.join(","))), None, false)?;
    parse(v.get("fixes").cloned().unwrap_or(Value::Null))
}

/// What Pulse's server knows about an artist page Deezer gets wrong: songs and releases
/// added or hidden by hand ("track:<Deezer number>", "album:<Deezer number>"), and the same
/// artist's songs (ISRC) and releases (UPC) on TIDAL. See server/README.md.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct ArtistExtra {
    pub add: Vec<String>,
    pub hide: Vec<String>,
    pub tracks: Vec<ExtraTrack>,
    pub albums: Vec<ExtraAlbum>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct ExtraTrack {
    pub isrc: String,
    pub title: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct ExtraAlbum {
    pub upc: String,
    pub title: String,
}

/// `titles`: the songs and releases Deezer shows on the page, so the server can tell which
/// artist of that name on TIDAL is this one.
pub fn artist_extra(artist_id: &str, name: &str, titles: &[String]) -> Result<ArtistExtra, String> {
    if cfg!(test) {
        return Ok(ArtistExtra::default());
    }
    let mut t = String::new();
    for title in titles.iter().map(|s| s.replace('|', " ")) {
        if t.len() + title.len() > 1500 {
            break;
        }
        if !t.is_empty() {
            t.push('|');
        }
        t.push_str(&title);
    }
    let path = format!("/artist-extra?artist={}&name={}&t={}", crate::net::encode(artist_id), crate::net::encode(name), crate::net::encode(&t));
    parse(call("GET", &path, None, false)?)
}

fn parse<T: for<'de> Deserialize<'de>>(v: Value) -> Result<T, String> {
    serde_json::from_value(v).map_err(|_| "The accounts server sent something Pulse couldn't read.".to_string())
}

fn signed_in_as(v: &Value) -> Result<Session, String> {
    let token = v.get("token").and_then(Value::as_str).ok_or("No sign-in key came back.")?.to_string();
    let username = v.pointer("/user/username").and_then(Value::as_str).unwrap_or_default().to_string();
    let email = v.pointer("/user/email").and_then(Value::as_str).unwrap_or_default().to_string();
    let supporter = v.pointer("/user/supporter").and_then(Value::as_bool).unwrap_or(false);
    let has_password = v.pointer("/user/has_password").and_then(Value::as_bool).unwrap_or(true);
    let discord = v.pointer("/user/discord").and_then(Value::as_str).map(str::to_owned);
    let s = Session { token, username, email, supporter, has_password, discord };
    set_session(Some(s.clone()));
    Ok(s)
}

/// `birthdate` is "YYYY-MM-DD" (see `parse_birthday`). The server checks the age too, and
/// doesn't keep the birthday.
pub fn sign_up(username: &str, email: &str, password: &str, birthdate: &str) -> Result<Session, String> {
    let v = call("POST", "/signup", Some(json!({ "username": username.trim(), "email": email.trim(), "password": password, "birthdate": birthdate })), false)?;
    signed_in_as(&v)
}

// ---------------------------------------------------------------- age

/// Accounts are for people 13 and older.
pub const MIN_AGE: u32 = 13;
pub const TOO_YOUNG: &str = "You need to be at least 13 to make a Pulse account.";

/// A birthday as typed: day, month and year with `/`, `.`, `-` or spaces between, month first
/// if `month_first` (English: 4/25/2010), otherwise day first (25/4/2010). "2010-04-25" works
/// either way. Returns (year, month, day) if it's a real date.
pub fn parse_birthday(text: &str, month_first: bool) -> Option<(i32, u32, u32)> {
    let parts: Vec<u32> = text.split(|c: char| matches!(c, '/' | '.' | '-' | ' ')).filter(|p| !p.is_empty()).map(|p| p.parse().ok()).collect::<Option<_>>()?;
    let [a, b, c] = parts[..] else { return None };
    let (y, m, d) = if a > 999 { (a, b, c) } else if month_first { (c, a, b) } else { (c, b, a) };
    let y = i32::try_from(y).ok().filter(|y| *y > 999)?;
    (1..=12).contains(&m).then_some(())?;
    (1..=days_in_month(y, m)).contains(&d).then_some((y, m, d))
}

fn days_in_month(y: i32, m: u32) -> u32 {
    match m {
        2 if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

/// Whole years from `birth` to `today`. None for a birthday in the future or over 120 years ago.
pub fn age_on(birth: (i32, u32, u32), today: (i32, u32, u32)) -> Option<u32> {
    if birth > today {
        return None;
    }
    let mut age = today.0 - birth.0;
    if (today.1, today.2) < (birth.1, birth.2) {
        age -= 1;
    }
    u32::try_from(age).ok().filter(|a| *a <= 120)
}

/// Today's date (UTC), as (year, month, day).
pub fn today() -> (i32, u32, u32) {
    let days = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() / 86_400).unwrap_or(0) as i64;
    // Days since 1970-01-01 to a calendar date (Howard Hinnant's civil_from_days).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    ((yoe + era * 400 + i64::from(m <= 2)) as i32, m, d)
}

/// Someone said they're under 13 on this computer: sign-up stays closed here, so trying again
/// with an older birthday doesn't work.
fn no_signup_file() -> std::path::PathBuf {
    crate::settings::data_dir().join("no-signup")
}
pub fn signup_blocked() -> bool {
    no_signup_file().exists()
}

/// Checks a typed birthday before signing up. Ok: "YYYY-MM-DD" for the server.
pub fn check_birthday(text: &str, month_first: bool) -> Result<String, &'static str> {
    if signup_blocked() {
        return Err(TOO_YOUNG);
    }
    let Some(birth) = parse_birthday(text, month_first) else { return Err("Enter your birthday.") };
    match age_on(birth, today()) {
        None => Err("Enter your birthday."),
        Some(age) if age < MIN_AGE => {
            let _ = std::fs::write(no_signup_file(), "");
            Err(TOO_YOUNG)
        }
        Some(_) => Ok(format!("{:04}-{:02}-{:02}", birth.0, birth.1, birth.2)),
    }
}

/// `username` can also be the account's email address.
pub fn sign_in(username: &str, password: &str) -> Result<Session, String> {
    let v = call("POST", "/login", Some(json!({ "username": username.trim(), "password": password })), false)?;
    signed_in_as(&v)
}

/// Signs out here (and tells the server, if it can be reached).
pub fn sign_out() {
    let _ = call("POST", "/logout", None, true);
    set_session(None);
}

/// Asks the server who you are (in case your email was changed on another computer).
pub fn refresh() -> Result<Session, String> {
    let v = call("GET", "/me", None, true)?;
    let mut s = session().ok_or("Please sign in first.")?;
    s.email = v.pointer("/user/email").and_then(Value::as_str).unwrap_or_default().to_string();
    s.supporter = v.pointer("/user/supporter").and_then(Value::as_bool).unwrap_or(false);
    s.has_password = v.pointer("/user/has_password").and_then(Value::as_bool).unwrap_or(true);
    s.discord = v.pointer("/user/discord").and_then(Value::as_str).map(str::to_owned);
    set_session(Some(s.clone()));
    Ok(s)
}

/// Pulse's early supporters (usernames, earliest first), thanked by name in Settings.
pub fn supporters() -> Result<Vec<String>, String> {
    let v = call("GET", "/supporters", None, false)?;
    parse(v.get("supporters").cloned().unwrap_or(Value::Null))
}

/// Adds or changes the email that password-reset codes go to.
pub fn set_email(email: &str, password: &str) -> Result<(), String> {
    call("PUT", "/me/email", Some(json!({ "email": email.trim(), "password": password })), true)?;
    if let Some(mut s) = session() {
        s.email = email.trim().to_lowercase();
        set_session(Some(s));
    }
    Ok(())
}

/// Forgot password, step 1: emails a code to the account (`who`: username or email).
/// Returns the server's message.
pub fn reset_start(who: &str) -> Result<String, String> {
    let v = call("POST", "/reset/start", Some(json!({ "who": who.trim() })), false)?;
    Ok(v.get("message").and_then(Value::as_str).unwrap_or("A code is on its way.").to_string())
}

/// Forgot password, step 2: the code from the email and a new password. Signs you in.
pub fn reset_finish(who: &str, code: &str, password: &str) -> Result<Session, String> {
    let v = call("POST", "/reset/finish", Some(json!({ "who": who.trim(), "code": code.trim(), "password": password })), false)?;
    signed_in_as(&v)
}

/// Roughly an email address (the server checks properly).
pub fn valid_email(e: &str) -> bool {
    let e = e.trim();
    match e.split_once('@') {
        Some((a, b)) => {
            !a.is_empty() && !e.contains(char::is_whitespace) && !b.contains('@') && b.split('.').count() >= 2 && b.split('.').all(|p| !p.is_empty())
        }
        None => false,
    }
}

/// Your profile picture, for others to see: the picture file on this PC, made into a small
/// square JPEG (256×256) first. Only the picture goes up, never its file name or details.
pub fn set_avatar(picture: &std::path::Path) -> Result<(), String> {
    use base64::Engine;
    let img = image::open(picture).map_err(|e| format!("Couldn't read the picture ({e})"))?;
    let side = img.width().min(img.height());
    let square = img.crop_imm((img.width() - side) / 2, (img.height() - side) / 2, side, side);
    let small = square.resize_exact(256, 256, image::imageops::FilterType::Lanczos3).to_rgb8();
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 85).encode_image(&small).map_err(|e| e.to_string())?;
    let data = base64::engine::general_purpose::STANDARD.encode(&jpeg);
    call("PUT", "/me/avatar", Some(json!({ "data": data })), true).map(|_| ())
}

/// Takes your profile picture off your public profile.
pub fn remove_avatar() -> Result<(), String> {
    call("DELETE", "/me/avatar", None, true).map(|_| ())
}

pub fn set_bio(bio: &str) -> Result<(), String> {
    call("PUT", "/me", Some(json!({ "bio": bio })), true).map(|_| ())
}

/// An empty `old` adds a password to an account made with Discord, which has none yet.
pub fn change_password(old: &str, new: &str) -> Result<(), String> {
    let body = if old.is_empty() { json!({ "new": new }) } else { json!({ "old": old, "new": new }) };
    call("POST", "/me/password", Some(body), true)?;
    refresh().map(|_| ())
}

/// Deletes your account and everything you published. With no password on the account
/// (made with Discord), `password` is the username typed to confirm.
pub fn delete_account(password: &str) -> Result<(), String> {
    let key = if session().is_some_and(|s| !s.has_password) { "confirm" } else { "password" };
    call("DELETE", "/me", Some(json!({ key: password })), true)?;
    set_session(None);
    Ok(())
}

// ---------------------------------------------------------------- Discord

/// A Discord person with no Pulse account yet: they pick a username and give a birthday
/// (`discord_finish`).
#[derive(Debug, Clone, Default)]
pub struct DiscordNew {
    ticket: String,
    verifier: String,
    pub suggested: String,
    /// Discord gave no usable email: one has to be typed.
    pub needs_email: bool,
}

pub enum Discord {
    Done(Session),
    New(DiscordNew),
}

static DISCORD_CANCEL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Stops `discord` waiting.
pub fn discord_cancel() {
    DISCORD_CANCEL.store(true, std::sync::atomic::Ordering::Relaxed);
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Signs in with Discord, or (`link`, signed in) joins Discord to this account. `open` is
/// given the Discord address to open in the browser. Discord sends the browser back to a port
/// on this computer with a one-time ticket; it only works together with a secret that never
/// leaves this function (see server/worker.js). Err("") means it was cancelled.
pub fn discord(link: bool, open: impl FnOnce(&str)) -> Result<Discord, String> {
    use std::io::{Read, Write};
    use std::sync::atomic::Ordering::Relaxed;
    let listener = std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| format!("Couldn't open a local port for Discord ({e})."))?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let verifier = hex(&rand::random::<[u8; 32]>());
    let challenge = { use sha2::{Digest, Sha256}; hex(&Sha256::digest(verifier.as_bytes())) };
    let mode = if link { "link" } else { "login" };
    let v = call("POST", "/auth/start", Some(json!({ "provider": "discord", "mode": mode, "challenge": challenge, "port": port })), link)?;
    open(v.get("url").and_then(Value::as_str).ok_or("No Discord address came back.")?);
    DISCORD_CANCEL.store(false, Relaxed);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(600);
    let ticket = loop {
        if DISCORD_CANCEL.load(Relaxed) {
            return Err(String::new());
        }
        if std::time::Instant::now() > deadline {
            return Err("Discord took too long. Please try again.".into());
        }
        match listener.accept() {
            Ok((mut sock, _)) => {
                let _ = sock.set_nonblocking(false);
                let _ = sock.set_read_timeout(Some(std::time::Duration::from_secs(2)));
                let mut buf = [0u8; 2048];
                let n = sock.read(&mut buf).unwrap_or(0);
                let first = String::from_utf8_lossy(&buf[..n]).lines().next().unwrap_or("").to_string();
                let page = "<!doctype html><meta charset=utf-8><title>Pulse</title><body style=\"margin:0;display:grid;place-items:center;min-height:100vh;background:#0d0d0f;color:#ededed;font:16px system-ui,sans-serif\"><p>You're done. You can close this tab and go back to Pulse.</p>";
                let _ = write!(sock, "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{page}", page.len());
                // Anything else (a favicon request) is ignored.
                if let Some(t) = first.split("ticket=").nth(1).map(|t| t.chars().take_while(char::is_ascii_hexdigit).collect::<String>()).filter(|t| t.len() == 48) {
                    break t;
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(std::time::Duration::from_millis(200)),
            Err(e) => return Err(format!("Couldn't wait for Discord ({e}).")),
        }
    };
    let v = call("POST", "/auth/claim", Some(json!({ "ticket": ticket, "verifier": verifier })), false)?;
    let text = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
    match v.get("status").and_then(Value::as_str) {
        Some("signed_in") => signed_in_as(&v).map(Discord::Done),
        Some("linked") => refresh().map(Discord::Done),
        Some("new") => Ok(Discord::New(DiscordNew {
            ticket,
            verifier,
            suggested: text("suggested"),
            needs_email: v.get("needs_email").and_then(Value::as_bool).unwrap_or(true),
        })),
        Some("error") => Err(text("message")),
        _ => Err("That sign-in expired. Please try again.".into()),
    }
}

/// Makes the account for a new Discord person. `birthdate` as for `sign_up`.
pub fn discord_finish(n: &DiscordNew, username: &str, email: &str, birthdate: &str, password: &str) -> Result<Session, String> {
    let mut b = json!({ "ticket": n.ticket, "verifier": n.verifier, "username": username.trim(), "birthdate": birthdate, "password": password });
    if n.needs_email {
        b["email"] = json!(email.trim());
    }
    signed_in_as(&call("POST", "/auth/finish", Some(b), false)?)
}

/// Takes Discord off the account (it needs a password to sign in with instead).
pub fn discord_disconnect(password: &str) -> Result<(), String> {
    call("DELETE", "/me/discord", Some(json!({ "password": password })), true)?;
    refresh().map(|_| ())
}

/// Songs that can be published: not the ones on your computer (their ids hold file paths).
pub fn shareable(tracks: &[Track]) -> Vec<&Track> {
    tracks.iter().filter(|t| !crate::local::is_local(&t.id)).collect()
}

/// Publishes a playlist; returns its public id.
pub fn publish(name: &str, tracks: &[Track]) -> Result<String, String> {
    let v = call("POST", "/playlists", Some(json!({ "name": name, "tracks": shareable(tracks) })), true)?;
    v.get("id").and_then(Value::as_str).map(str::to_owned).ok_or_else(|| "No playlist id came back.".into())
}

/// Updates a published playlist (after you changed it).
pub fn update(id: &str, name: &str, tracks: &[Track]) -> Result<(), String> {
    call("PUT", &format!("/playlists/{id}"), Some(json!({ "name": name, "tracks": shareable(tracks) })), true).map(|_| ())
}

/// Makes a playlist private again (removes the public copy).
pub fn unpublish(id: &str) -> Result<(), String> {
    call("DELETE", &format!("/playlists/{id}"), None, true).map(|_| ())
}

pub fn playlist(id: &str) -> Result<Public, String> {
    check_id(id)?;
    parse(call("GET", &format!("/playlists/{id}"), None, false)?)
}

pub fn profile(username: &str) -> Result<Profile, String> {
    if !valid_username(username) {
        return Err("There's no one called that.".into());
    }
    parse(call("GET", &format!("/users/{}", username.to_lowercase()), None, false)?)
}

/// Usernames that start with `q` (up to 10).
pub fn search(q: &str) -> Vec<User> {
    let q: String = q.to_lowercase().chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '.').take(20).collect();
    if q.len() < 2 || !available() {
        return vec![];
    }
    call("GET", &format!("/search?q={q}"), None, false)
        .ok()
        .and_then(|v| v.get("users").cloned())
        .and_then(|u| serde_json::from_value(u).ok())
        .unwrap_or_default()
}

pub fn report(id: &str, reason: &str) -> Result<(), String> {
    check_id(id)?;
    call("POST", "/report", Some(json!({ "playlist": id, "reason": reason })), false).map(|_| ())
}

fn check_id(id: &str) -> Result<(), String> {
    if id.len() == 10 && id.chars().all(|c| c.is_ascii_alphanumeric()) { Ok(()) } else { Err("That playlist link isn't right.".into()) }
}

pub fn valid_username(u: &str) -> bool {
    (1..=20).contains(&u.len()) && u.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.')
}

// ---------------------------------------------------------------- links

pub fn playlist_link(id: &str) -> String {
    format!("{SITE}p.html?id={id}")
}

pub fn profile_link(username: &str) -> String {
    format!("{SITE}u.html?name={username}")
}

/// What a pasted link points at.
#[derive(Debug, PartialEq)]
pub enum Link {
    Playlist(String),
    Profile(String),
}

/// Reads a Pulse playlist or profile link ("…/Pulse/p.html?id=AbCdEfGh23", "…/u.html?name=mercy").
pub fn read_link(text: &str) -> Option<Link> {
    let t = text.trim();
    // Today's site, the old one (mercy123xz.github.io/Pulse/, still shared around) and the old test domain.
    if !t.contains("listen2pulse.github.io") && !t.contains("/Pulse/") && !t.contains("pulse.is-a.software") {
        return None;
    }
    let query = t.split_once('?')?.1.split('#').next().unwrap_or("");
    for pair in query.split('&') {
        match pair.split_once('=') {
            Some(("id", v)) if check_id(v).is_ok() && t.contains("/p.html") => return Some(Link::Playlist(v.to_string())),
            Some(("name", v)) if valid_username(v) && t.contains("/u.html") => return Some(Link::Profile(v.to_lowercase())),
            _ => {}
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_saved_sessions_have_a_password() {
        let s: Session = serde_json::from_str(r#"{"token":"t","username":"joe"}"#).unwrap();
        assert!(s.has_password && s.discord.is_none());
    }

    #[test]
    fn reads_pulse_links() {
        assert_eq!(read_link("https://mercy123xz.github.io/Pulse/p.html?id=AbCdEfGh23"), Some(Link::Playlist("AbCdEfGh23".into())));
        assert_eq!(read_link(" https://mercy123xz.github.io/Pulse/u.html?name=Mercy_1#x "), Some(Link::Profile("mercy_1".into())));
        assert_eq!(read_link("https://listen2pulse.github.io/u.html?name=Mercy_1"), Some(Link::Profile("mercy_1".into())));
        assert_eq!(read_link(&playlist_link("Zz23456789")), Some(Link::Playlist("Zz23456789".into())));
        assert_eq!(read_link(&profile_link("joe")), Some(Link::Profile("joe".into())));
        assert_eq!(read_link("https://mercy123xz.github.io/Pulse/p.html?id=short"), None);
        assert_eq!(read_link("https://example.com/p.html?id=AbCdEfGh23"), None);
        assert_eq!(read_link("osamason"), None);
    }

    #[test]
    fn songs_on_your_computer_are_never_published() {
        let local = Track { id: "local:C:\\Users\\me\\Music\\a.mp3".into(), title: "a".into(), ..Default::default() };
        let online = Track { id: "dz:1".into(), title: "b".into(), ..Default::default() };
        let list = [local, online];
        let out = shareable(&list);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].id, "dz:1");
    }

    /// The whole flow against a running server: `node server/serve.mjs`, then
    /// `PULSE_DEBUG_ACCOUNTS=http://127.0.0.1:8787 cargo test online_flow -- --ignored`.
    #[test]
    #[ignore]
    fn online_flow() {
        let dir = std::env::temp_dir().join(format!("pulse-online-{}", std::process::id()));
        unsafe { std::env::set_var("PULSE_DATA_DIR", &dir) };
        let name = format!("t{}", std::process::id());
        let mail = format!("{name}@example.com");
        assert!(sign_up(&name, "", "a good password", "2000-01-01").unwrap_err().contains("email"));
        let s = sign_up(&name, &format!("  {}  ", mail.to_uppercase()), "a good password", "2000-01-01").unwrap();
        assert_eq!((s.username.as_str(), s.email.as_str()), (name.as_str(), mail.as_str()));
        assert_eq!(session().unwrap(), s, "kept for next time");
        assert!(dir.join("account.json").is_file());
        let song = |id: &str, title: &str| {
            let mut t = Track { id: id.into(), title: title.into(), duration: 100, ..Default::default() };
            t.artist.name = "OsamaSon".into();
            t.cover_big = Some("https://cdn-images.dzcdn.net/images/cover/x/500x500.jpg".into());
            t
        };
        let tracks =
            vec![song("dz:1", "Get Away"), Track { id: "local:C:\\me\\a.mp3".into(), title: "mine".into(), ..Default::default() }, song("dz:2", "Blonde")];
        let id = publish("Rage", &tracks).unwrap();
        let p = playlist(&id).unwrap();
        assert_eq!((p.name.as_str(), p.username.as_str(), p.tracks.len()), ("Rage", name.as_str(), 2));
        assert_eq!(p.tracks[1].title, "Blonde");
        assert_eq!(p.cover.as_deref(), Some("https://cdn-images.dzcdn.net/images/cover/x/500x500.jpg"));
        update(&id, "Rage 2", &tracks[..1]).unwrap();
        assert_eq!(playlist(&id).unwrap().tracks.len(), 1);
        set_bio("hi").unwrap();
        let prof = profile(&name).unwrap();
        assert_eq!((prof.user.bio.as_str(), prof.playlists.len(), prof.playlists[0].name.as_str()), ("hi", 1, "Rage 2"));
        assert!(search(&name[..3]).iter().any(|u| u.username == name));
        assert_eq!(sign_in(&name, "wrong password").unwrap_err(), "Wrong username or password.");
        assert_eq!(sign_up(&name, "x@example.com", "a good password", "2000-01-01").unwrap_err(), "That username is taken.");
        assert_eq!(sign_in(&mail, "a good password").unwrap().username, name, "sign in with email");
        let mail2 = format!("{name}.2@example.com");
        assert_eq!(set_email(&mail2, "wrong password").unwrap_err(), "That password is wrong.");
        set_email(&mail2, "a good password").unwrap();
        assert_eq!(refresh().unwrap().email, mail2);
        // Forgot password: the local server keeps the email it would have sent.
        assert!(reset_start(&name).unwrap().contains("code"));
        let sent: Value = crate::net::api().get(&format!("{}/__mail", base())).call().unwrap().body_mut().read_json().unwrap();
        assert_eq!(sent["to"], mail2.as_str());
        let code = sent["subject"].as_str().unwrap()[..6].to_string();
        let wrong = if code == "000000" { "111111" } else { "000000" };
        assert_eq!(reset_finish(&name, wrong, "reset password 1").unwrap_err(), "That code is wrong.");
        let s = reset_finish(&mail2, &code, "reset password 1").unwrap();
        assert_eq!((s.username.as_str(), s.email.as_str()), (name.as_str(), mail2.as_str()));
        change_password("reset password 1", "a newer password").unwrap();
        unpublish(&id).unwrap();
        assert_eq!(playlist(&id).unwrap_err(), "That playlist isn't public anymore.");
        report(&"A".repeat(10), "x").unwrap_err();
        delete_account("a newer password").unwrap();
        assert!(session().is_none() && !dir.join("account.json").exists(), "signed out and forgotten");
        assert_eq!(profile(&name).unwrap_err(), "There's no one called that.");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn birthdays_and_ages() {
        assert_eq!(parse_birthday("4/25/2010", true), Some((2010, 4, 25)));
        assert_eq!(parse_birthday("25.4.2010", false), Some((2010, 4, 25)));
        assert_eq!(parse_birthday("2010-04-25", false), Some((2010, 4, 25)));
        assert_eq!(parse_birthday("2/30/2010", true), None);
        assert_eq!(parse_birthday("2/29/2012", true), Some((2012, 2, 29)));
        assert_eq!(parse_birthday("25/4/2010", true), None);
        assert_eq!(parse_birthday("hello", true), None);
        assert_eq!(age_on((2010, 4, 25), (2023, 4, 24)), Some(12));
        assert_eq!(age_on((2010, 4, 25), (2023, 4, 25)), Some(13));
        assert_eq!(age_on((2030, 1, 1), (2023, 4, 25)), None);
        let (y, m, d) = today();
        assert!(y >= 2026 && (1..=12).contains(&m) && (1..=31).contains(&d));
    }
}
