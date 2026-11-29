// Your Pulse account on the website: sign up, sign in, forgot password, and the account page
// (profile, email, password, public playlists, sign out, delete). Accounts made here are the
// same accounts the app uses. Everything shown is written as text, never as HTML.
//
// Signed in, the key is kept in this browser (localStorage "pulse-session"), and sent to
// the accounts server in a header. Signing out deletes it there and here.
(function () {
  "use strict";
  var ACCOUNTS = "https://pulse-accounts.y0hyotuube.workers.dev";
  try { ACCOUNTS = localStorage.getItem("pulse-dev-accounts") || ACCOUNTS; } catch (e) {} // local testing only
  var KEY = "pulse-session";
  var TURNSTILE_SITE_KEY = "0x4AAAAAAF6OITIxlZXDQjk2"; // the same widget as the Ask box
  // On a local copy (localhost), Cloudflare's test key, which always passes, so the pages can be tried.
  if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) TURNSTILE_SITE_KEY = "1x00000000000000000000AA";
  var NO_SIGNUP = "pulse-no-signup"; // someone said they're under 13 in this browser
  var page = document.getElementById("page");

  // ------------------------------------------------------------------ helpers
  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    for (var k in attrs || {}) {
      if (k === "text") e.textContent = attrs[k];
      else if (k === "class") e.className = attrs[k];
      else if (k.slice(0, 2) === "on") e.addEventListener(k.slice(2), attrs[k]);
      else e.setAttribute(k, attrs[k]);
    }
    (kids || []).forEach(function (c) { if (c) e.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return e;
  }
  function show(nodes, focus) {
    page.textContent = "";
    nodes.forEach(function (n) { if (n) page.appendChild(n); });
    var f = focus && page.querySelector(focus);
    if (f) f.focus();
  }
  function session() {
    try { return JSON.parse(localStorage.getItem(KEY) || "null"); } catch (e) { return null; }
  }
  function setSession(s) {
    try {
      if (s) {
        localStorage.setItem(KEY, JSON.stringify(s));
        localStorage.setItem("pulse-user", s.username); // "Welcome back, @you" on the home page
      } else localStorage.removeItem(KEY);
    } catch (e) {}
  }
  function api(method, path, body) {
    var s = session();
    var headers = { "Content-Type": "application/json" };
    if (s) headers.Authorization = "Bearer " + s.token;
    return fetch(ACCOUNTS + path, { method: method, headers: headers, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (r.ok) return j;
          if (r.status === 401 && j.error === "Please sign in again.") { setSession(null); signIn("You were signed out. Please sign in again."); }
          throw new Error(j.error || "Something went wrong (" + r.status + ").");
        });
      }, function () {
        // A local copy of the site: the real server only answers Pulse's own website.
        if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) throw new Error("This is a local copy of the site, so the real Pulse server won't answer it. Everything up to here works.");
        throw new Error("Couldn't reach Pulse. Check your connection and try again.");
      });
  }
  function field(label, id, type, extra) {
    var input = el("input", Object.assign({ id: id, name: id, type: type || "text" }, extra || {}));
    return [el("label", { for: id, text: label }), input];
  }
  function msg(kind, text) { return el("p", { class: "msg " + kind, role: kind === "bad" ? "alert" : "status", text: text }); }
  // A form whose button shows it's busy, and shows the server's answer underneath.
  function form(children, button, run) {
    var out = el("div");
    var btn = el("button", { class: "main", type: "submit", text: button });
    var f = el("form", { novalidate: "" }, children.concat([el("div", { class: "row" }, [btn]), out]));
    f.addEventListener("submit", function (e) {
      e.preventDefault();
      out.textContent = "";
      btn.disabled = true;
      Promise.resolve()
        .then(function () { return run(f); })
        .then(function (ok) { if (ok) out.appendChild(msg("good", ok)); })
        .catch(function (err) { out.appendChild(msg("bad", err.message)); })
        .then(function () { btn.disabled = false; });
    });
    return f;
  }
  var v = function (f, id) { return f.querySelector("#" + id).value; };
  function need(cond, text) { if (!cond) throw new Error(text); }

  // ------------------------------------------------------------------ Discord
  // Same idea as the app: a secret that stays in this browser (the verifier), its hash sent to
  // the server, Discord, and back here with a one-time ticket in the address (#discord=...).
  // The ticket is only good together with the verifier, so a link someone else started can't
  // sign you in to their account, or them in to yours.
  var VERIFIER = "pulse-discord-verifier";
  function hex(buf) { return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ("0" + b.toString(16)).slice(-2); }).join(""); }
  function discordStart(mode) {
    var verifier = hex(crypto.getRandomValues(new Uint8Array(32)));
    try { sessionStorage.setItem(VERIFIER, verifier); } catch (e) { return Promise.reject(new Error("This browser won't let Pulse remember the sign-in. Turn off private mode and try again.")); }
    return crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)).then(function (h) {
      return api("POST", "/auth/start", { provider: "discord", mode: mode, challenge: hex(h) });
    }).then(function (j) { location.href = j.url; return new Promise(function () {}); });
  }
  function discordButton(text, mode) {
    var out = el("div");
    var b = el("button", { class: "discord", type: "button" });
    // A fixed icon, written once here (never built from anything typed or received).
    b.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="currentColor"><path d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z"/></svg>';
    b.appendChild(document.createTextNode(text));
    b.addEventListener("click", function () {
      out.textContent = "";
      b.disabled = true;
      discordStart(mode).catch(function (err) { out.appendChild(msg("bad", err.message)); b.disabled = false; });
    });
    return el("div", null, [b, out]);
  }
  var orLine = function () { return el("div", { class: "or", text: "or" }); };

  // Back from Discord: swap the ticket for the answer.
  function discordBack(ticket) {
    var verifier = null;
    try { verifier = sessionStorage.getItem(VERIFIER); } catch (e) {}
    history.replaceState(null, "", location.pathname + location.search);
    var retryNote = "That sign-in didn't finish. Please try again.";
    if (!verifier) { if (session()) home(retryNote); else signIn(retryNote); return; }
    show([el("p", { style: "margin-top:2rem", text: "Signing you in…" })]);
    api("POST", "/auth/claim", { ticket: ticket, verifier: verifier }).then(function (j) {
      if (j.status !== "new") { try { sessionStorage.removeItem(VERIFIER); } catch (e) {} }
      if (j.status === "signed_in") return signedIn(j);
      if (j.status === "linked") return home("Discord is connected.");
      if (j.status === "new") return discordNew(ticket, verifier, j);
      var why = j.status === "error" ? j.message : "That sign-in expired. Please try again.";
      if (session()) home(why); else signIn(why);
    }, function (err) { if (session()) home(err.message); else signIn(err.message); });
  }

  // A Discord account with no Pulse account yet: a username, a birthday and the Terms.
  function discordNew(ticket, verifier, j) {
    document.title = "One more step · Pulse";
    var max = new Date().toISOString().slice(0, 10);
    var agree = el("input", { id: "agree", type: "checkbox" });
    if (blocked()) { signUp(); return; }
    show([
      el("h1", { text: "Almost there" }),
      el("p", { text: "You're signed in to Discord as " + j.discord_name + ". Pick a username and a password to finish, so you can sign in with Discord or with your password. Pulse accounts are for people 13 and older; we only use your birthday to check that and don't save it." }),
      el("div", { class: "card" }, [
        form(field("Username", "user", "text", { autocomplete: "username", value: j.suggested || "", maxlength: "20" })
          .concat([el("p", { class: "hint", text: "3–20 letters, numbers, _ or . Anyone can see it." })])
          .concat(j.needs_email ? field("Email", "mail", "email", { autocomplete: "email" }).concat([el("p", { class: "hint", text: "Only for resetting your password. Never shown." })]) : [])
          .concat(field("Birthday", "birth", "date", { autocomplete: "bday", max: max, min: "1900-01-01" }))
          .concat(field("Password", "p1", "password", { autocomplete: "new-password" }))
          .concat(field("Password again", "p2", "password", { autocomplete: "new-password" }))
          .concat([el("label", { class: "check", for: "agree" }, [agree, el("span", {}, ["I agree to the ", el("a", { href: "../terms/", target: "_blank", text: "Terms of Service" }), " and the ", el("a", { href: "../privacy/", target: "_blank", text: "Privacy Policy" }), "."])])]), "Create account", function (f) {
          var user = v(f, "user").trim().toLowerCase(), birth = v(f, "birth");
          need(/^[a-z0-9_.]{3,20}$/.test(user), "Usernames are 3 to 20 letters, numbers, _ or .");
          var mail = j.needs_email ? v(f, "mail").trim().toLowerCase() : "";
          if (j.needs_email) need(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail), "That email address doesn't look right.");
          need(/^\d{4}-\d{2}-\d{2}$/.test(birth), "Enter your birthday.");
          var age = ageOn(birth);
          need(age !== null, "Enter your birthday.");
          if (age < 13) { try { localStorage.setItem(NO_SIGNUP, "1"); } catch (e) {} signUp(); return; }
          var p1 = v(f, "p1");
          need(p1.length >= 8, "Passwords need at least 8 characters.");
          need(p1 === v(f, "p2"), "The two passwords don't match.");
          need(agree.checked, "Please agree to the Terms of Service and Privacy Policy.");
          var body = { ticket: ticket, verifier: verifier, username: user, birthdate: birth, password: p1, agree: true };
          if (j.needs_email) body.email = mail;
          return api("POST", "/auth/finish", body).then(function (r) { try { sessionStorage.removeItem(VERIFIER); } catch (e) {} signedIn(r); }, function (err) {
            if (/13/.test(err.message)) { try { localStorage.setItem(NO_SIGNUP, "1"); } catch (e) {} signUp(); return; }
            throw err;
          });
        }),
      ]),
    ], "#user");
  }

  // ------------------------------------------------------------------ signed out
  function signIn(note) {
    document.title = "Sign in · Pulse";
    show([
      el("h1", { text: "Sign in to Pulse" }),
      el("p", { text: "Manage your profile, email, password and public playlists." }),
      note ? msg("info", note) : null,
      el("div", { class: "card" }, [
        discordButton("Continue with Discord", "login"),
        orLine(),
        form(field("Username or email", "who", "text", { autocomplete: "username" })
          .concat(field("Password", "pass", "password", { autocomplete: "current-password" })), "Sign in", function (f) {
          var who = v(f, "who").trim(), pass = v(f, "pass");
          need(who && pass, "Enter your username or email, and your password.");
          return api("POST", "/login", { username: who, password: pass }).then(signedIn);
        }),
        el("div", { class: "row" }, [el("button", { class: "link", type: "button", text: "Forgot password?", onclick: function () { forgot(); } })]),
      ]),
      el("p", { style: "margin-top:1.2rem" }, ["No account yet? ", el("button", { class: "link", type: "button", text: "Create one", onclick: function () { signUp(); } })]),
    ], "#who");
  }

  // ------------------------------------------------------------------ sign up
  // Two steps, like most sites: the account and the anti-spam check, then your birthday and
  // the Terms. The birthday is only checked (13 and older), never stored.
  var turnstileLoading = null;
  function loadTurnstile() {
    if (!turnstileLoading) {
      turnstileLoading = new Promise(function (ok, fail) {
        var s = el("script", { src: "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit", async: "" });
        s.onload = ok;
        s.onerror = function () { turnstileLoading = null; fail(new Error("The anti-spam check couldn't load. Reload the page and try again.")); };
        document.head.appendChild(s);
      });
    }
    return turnstileLoading;
  }
  // Whole years from a "YYYY-MM-DD" birthday to today, or null for a date in the future.
  function ageOn(birth) {
    var p = birth.split("-").map(Number), now = new Date();
    var y = now.getFullYear(), m = now.getMonth() + 1, d = now.getDate();
    if (p[0] > y || (p[0] === y && (p[1] > m || (p[1] === m && p[2] > d)))) return null;
    var age = y - p[0];
    if (m < p[1] || (m === p[1] && d < p[2])) age--;
    return age > 120 ? null : age;
  }
  function blocked() { try { return localStorage.getItem(NO_SIGNUP) === "1"; } catch (e) { return false; } }
  var tooYoung = "You need to be at least 13 to make a Pulse account.";

  function signUp(saved, note) {
    document.title = "Create an account · Pulse";
    if (blocked()) {
      show([el("h1", { text: "Create a Pulse account" }), msg("bad", tooYoung), el("div", { class: "row" }, [el("a", { class: "b", href: "../", text: "Back to Pulse" })])]);
      return;
    }
    var s = saved || {};
    var token = null;
    var box = el("div", { class: "human", "aria-label": "Anti-spam check" });
    show([
      el("h1", { text: "Create a Pulse account" }),
      el("p", { text: "The same account works in the Pulse app. You need one only to share playlists and have a profile." }),
      note ? msg("bad", note) : null,
      el("div", { class: "card" }, [
        discordButton("Sign up with Discord", "login"),
        orLine(),
        form(field("Username", "user", "text", { autocomplete: "username", value: s.username || "", maxlength: "20" })
          .concat([el("p", { class: "hint", text: "3–20 letters, numbers, _ or . Anyone can see it." })])
          .concat(field("Email", "mail", "email", { autocomplete: "email", value: s.email || "" }))
          .concat([el("p", { class: "hint", text: "Only for resetting your password. Never shown." })])
          .concat(field("Password", "p1", "password", { autocomplete: "new-password" }))
          .concat(field("Password again", "p2", "password", { autocomplete: "new-password" }))
          .concat([box]), "Continue", function (f) {
          var user = v(f, "user").trim().toLowerCase(), mail = v(f, "mail").trim().toLowerCase(), p1 = v(f, "p1"), p2 = v(f, "p2");
          need(/^[a-z0-9_.]{3,20}$/.test(user), "Usernames are 3 to 20 letters, numbers, _ or .");
          need(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail), "That email address doesn't look right.");
          need(p1.length >= 8, "Passwords need at least 8 characters.");
          need(p1 === p2, "The two passwords don't match.");
          need(token, "Please finish the anti-spam check.");
          finishSignUp({ username: user, email: mail, password: p1, turnstile: token });
        }),
      ]),
      el("p", { style: "margin-top:1.2rem" }, ["Have an account? ", el("button", { class: "link", type: "button", text: "Sign in", onclick: function () { signIn(); } })]),
    ], "#user");
    loadTurnstile().then(function () {
      window.turnstile.render(box, {
        sitekey: TURNSTILE_SITE_KEY,
        theme: document.documentElement.dataset.theme === "light" ? "light" : "dark",
        size: "flexible",
        callback: function (t) { token = t; },
        "expired-callback": function () { token = null; },
        "error-callback": function () { token = null; },
      });
    }, function (err) { box.appendChild(msg("bad", err.message)); });
  }

  function finishSignUp(acct) {
    document.title = "One more step · Pulse";
    var max = new Date().toISOString().slice(0, 10);
    var agree = el("input", { id: "agree", type: "checkbox" });
    show([
      el("h1", { text: "One more step" }),
      el("p", { text: "Pulse accounts are for people 13 and older. We only use your birthday to check that; it isn't saved." }),
      el("div", { class: "card" }, [
        form(field("Birthday", "birth", "date", { autocomplete: "bday", max: max, min: "1900-01-01" })
          .concat([el("label", { class: "check", for: "agree" }, [agree, el("span", {}, ["I agree to the ", el("a", { href: "../terms/", target: "_blank", text: "Terms of Service" }), " and the ", el("a", { href: "../privacy/", target: "_blank", text: "Privacy Policy" }), "."])])]), "Create account", function (f) {
          var birth = v(f, "birth");
          need(/^\d{4}-\d{2}-\d{2}$/.test(birth), "Enter your birthday.");
          var age = ageOn(birth);
          need(age !== null, "Enter your birthday.");
          // Checked here first (the server checks again): under 13 can't sign up in this browser.
          if (age < 13) { try { localStorage.setItem(NO_SIGNUP, "1"); } catch (e) {} signUp(); return; }
          need(agree.checked, "Please agree to the Terms of Service and Privacy Policy.");
          return api("POST", "/signup", Object.assign({ birthdate: birth, agree: true }, acct)).then(signedIn, function (err) {
            if (/13/.test(err.message)) { try { localStorage.setItem(NO_SIGNUP, "1"); } catch (e) {} signUp(); return; }
            // The anti-spam pass works once: anything that sends you back gets a new one.
            if (/anti-spam|taken|email/i.test(err.message)) { signUp(acct, err.message); return; }
            throw err;
          });
        }),
      ]),
      el("div", { class: "row" }, [el("button", { class: "link", type: "button", text: "Back", onclick: function () { signUp(acct); } })]),
    ], "#birth");
  }
  function signedIn(j) {
    setSession({ token: j.token, username: j.user.username });
    home();
  }

  function forgot(who) {
    document.title = "Forgot password · Pulse";
    show([
      el("h1", { text: "Forgot your password?" }),
      el("p", { text: "Enter your username or email. We'll email you a 6-digit code to choose a new password." }),
      el("div", { class: "card" }, [
        form(field("Username or email", "who", "text", { autocomplete: "username", value: who || "" }), "Send code", function (f) {
          var w = v(f, "who").trim();
          need(w, "Enter your username or email address.");
          return api("POST", "/reset/start", { who: w }).then(function (j) { reset(w, j.message); });
        }),
        el("div", { class: "row" }, [el("button", { class: "link", type: "button", text: "Back to sign in", onclick: function () { signIn(); } })]),
      ]),
    ], "#who");
  }

  function reset(who, note) {
    document.title = "Choose a new password · Pulse";
    show([
      el("h1", { text: "Choose a new password" }),
      el("p", { text: "Enter the code from the email and a new password. Not in your inbox? Check your spam folder. You'll be signed out everywhere else." }),
      note ? msg("info", note) : null,
      el("div", { class: "card" }, [
        form(field("Code", "code", "text", { inputmode: "numeric", autocomplete: "one-time-code", maxlength: "7" })
          .concat(field("New password", "p1", "password", { autocomplete: "new-password" }))
          .concat(field("New password again", "p2", "password", { autocomplete: "new-password" })), "Set password", function (f) {
          var code = v(f, "code").replace(/\s/g, ""), p1 = v(f, "p1");
          need(/^\d{6}$/.test(code), "Enter the 6-digit code from the email.");
          need(p1.length >= 8, "Passwords need at least 8 characters.");
          need(p1 === v(f, "p2"), "The two passwords don't match.");
          return api("POST", "/reset/finish", { who: who, code: code, password: p1 }).then(signedIn);
        }),
        el("div", { class: "row" }, [el("button", { class: "link", type: "button", text: "Send a new code", onclick: function () { forgot(who); } })]),
      ]),
    ], "#code");
  }

  // ------------------------------------------------------------------ signed in
  function home(note) {
    show([el("p", { style: "margin-top:2rem", text: "Loading your account…" })]);
    api("GET", "/me").then(function (j) { account(j, note); }, function (err) { if (session()) show([msg("bad", err.message), retry()]); });
  }
  function retry() { return el("div", { class: "row" }, [el("button", { type: "button", text: "Try again", onclick: function () { home(); } })]); }

  function account(j, note) {
    var u = j.user;
    document.title = "@" + u.username + " · Pulse";
    var joined = new Date(u.created * 1000).toLocaleDateString(undefined, { month: "long", year: "numeric" });
    var lists = j.playlists || [];

    var listCard = el("div", { class: "card" }, [
      el("h2", { text: "Your public playlists" }),
      lists.length
        ? el("ul", { class: "lists" }, lists.map(function (l) {
            var cover = safePic(l.cover) ? el("img", { src: l.cover, alt: "", loading: "lazy", referrerpolicy: "no-referrer" }) : el("div", { class: "ph" });
            var priv = el("button", { type: "button", text: "Make private" });
            priv.addEventListener("click", function () {
              if (!confirm("Make “" + l.name + "” private? Its link will stop working. It stays in your library in the Pulse app.")) return;
              priv.disabled = true;
              api("DELETE", "/playlists/" + encodeURIComponent(l.id)).then(function () { home("“" + l.name + "” is private now."); }, function (e) { priv.disabled = false; alert(e.message); });
            });
            return el("li", null, [cover, el("div", { class: "t" }, [el("b", { text: l.name }), el("span", { text: l.count + (l.count === 1 ? " song" : " songs") })]),
              el("a", { class: "b", href: "../p.html?id=" + encodeURIComponent(l.id), text: "View" }), priv]);
          }))
        : el("p", { text: "None yet. In the Pulse app, open one of your playlists and press “Make public”." }),
    ]);

    show([
      note ? msg("good", note) : null,
      el("div", { class: "who" }, [el("div", { class: "avatar", "aria-hidden": "true", text: u.username.charAt(0).toUpperCase() }), el("div", null, [
        el("h1", { text: "@" + u.username }),
        el("p", { text: "Joined " + joined }),
      ])]),
      el("div", { class: "row" }, [el("a", { class: "b", href: "../u.html?name=" + encodeURIComponent(u.username), text: "View your profile" }), el("button", { type: "button", text: "Sign out", onclick: signOut })]),

      el("div", { class: "card" }, [
        el("h2", { text: "About you" }),
        el("p", { text: "Shown on your public profile." }),
        form([el("label", { for: "bio", class: "sr", text: "About you" }), (function () { var t = el("textarea", { id: "bio", maxlength: "300" }); t.value = u.bio || ""; return t; })()], "Save", function (f) {
          return api("PUT", "/me", { bio: v(f, "bio").trim() }).then(function () { return "Saved."; });
        }),
      ]),

      el("div", { class: "card" }, [
        el("h2", { text: "Email" }),
        u.email ? el("p", null, ["Reset codes go to ", el("b", { text: u.email }), ". It's never shown to anyone."]) : msg("info", "Your account has no email yet. Add one so you can reset your password."),
        u.has_password ? el("details", null, [el("summary", { text: u.email ? "Change email" : "Add email" }),
          form(field("New email", "email", "email", { autocomplete: "email" }).concat(field("Your password", "epass", "password", { autocomplete: "current-password" })), "Save email", function (f) {
            var e = v(f, "email").trim();
            need(/^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/.test(e), "That email address doesn't look right.");
            need(v(f, "epass"), "Enter your password.");
            return api("PUT", "/me/email", { email: e, password: v(f, "epass") }).then(function () { home("Email saved."); });
          })]) : el("p", { class: "hint", text: "To change it, add a password first (below)." }),
      ]),

      el("div", { class: "card" }, [
        el("h2", { text: u.has_password ? "Password" : "Add a password" }),
        u.has_password ? null : el("p", { text: "You sign in with Discord. A password lets you also sign in with your username or email, here and in the Pulse app." }),
        el("details", u.has_password ? null : { open: "" }, [el("summary", { text: u.has_password ? "Change password" : "Choose a password" }),
          form((u.has_password ? field("Current password", "old", "password", { autocomplete: "current-password" }) : [])
            .concat(field(u.has_password ? "New password" : "Password", "new1", "password", { autocomplete: "new-password" }))
            .concat(field(u.has_password ? "New password again" : "Password again", "new2", "password", { autocomplete: "new-password" })), u.has_password ? "Change password" : "Add password", function (f) {
            need(v(f, "new1").length >= 8, "Passwords need at least 8 characters.");
            need(v(f, "new1") === v(f, "new2"), "The two passwords don't match.");
            var body = { new: v(f, "new1") };
            if (u.has_password) body.old = v(f, "old");
            return api("POST", "/me/password", body).then(function () { if (u.has_password) return "Password changed. You're signed out everywhere else."; home("Password added. You can now sign in with it too."); });
          })]),
      ]),

      el("div", { class: "card" }, [
        el("h2", { text: "Discord" }),
        u.discord
          ? el("p", null, ["Connected as ", el("b", { text: u.discord }), ". You can use it to sign in."])
          : el("p", { text: "Connect Discord to sign in with it. Nothing is posted to Discord, and your Discord name is never shown on Pulse." }),
        u.discord
          ? (u.has_password
              ? el("details", null, [el("summary", { text: "Disconnect Discord" }),
                  form(field("Your password", "dcpass", "password", { autocomplete: "current-password" }), "Disconnect", function (f) {
                    need(v(f, "dcpass"), "Enter your password.");
                    return api("DELETE", "/me/discord", { password: v(f, "dcpass") }).then(function () { home("Discord is disconnected."); });
                  })])
              : el("p", { class: "hint", text: "To disconnect it, add a password first so you can still sign in." }))
          : discordButton("Connect Discord", "link"),
      ]),

      listCard,

      el("div", { class: "card" }, [
        el("h2", { text: "Delete your account" }),
        el("p", { text: "Deletes your account, your public profile and every playlist you made public, right away. Your library in the Pulse app stays. This can't be undone." }),
        el("details", null, [el("summary", { text: "Delete account" }),
          form(u.has_password ? field("Your password", "dpass", "password", { autocomplete: "current-password" }) : field("Type your username to confirm", "dpass", "text", { autocomplete: "off" }), "Delete my account", function (f) {
            need(v(f, "dpass"), u.has_password ? "Enter your password." : "Type your username.");
            if (!confirm("Delete @" + u.username + " for good?")) return;
            return api("DELETE", "/me", u.has_password ? { password: v(f, "dpass") } : { confirm: v(f, "dpass") }).then(function () {
              setSession(null);
              try { localStorage.removeItem("pulse-user"); } catch (e) {}
              signIn("Your account was deleted.");
            });
          })]),
      ]),
    ]);
    [].forEach.call(page.querySelectorAll("button.main"), function (b) { if (b.textContent === "Delete my account") b.classList.add("danger"); });
  }

  function signOut() {
    api("POST", "/logout").catch(function () {}).then(function () {
      setSession(null);
      signIn("You're signed out.");
    });
  }

  function safePic(url) {
    try {
      var u = new URL(url);
      return u.protocol === "https:" && /(^|\.)(dzcdn\.net|ytimg\.com|scdn\.co|mzstatic\.com|sndcdn\.com)$/.test(u.hostname);
    } catch (e) { return false; }
  }

  if (/^#discord=[0-9a-f]{48}$/.test(location.hash)) discordBack(location.hash.slice(9));
  else if (session()) home();
  else if (location.hash === "#signup") signUp();
  else signIn();
})();
