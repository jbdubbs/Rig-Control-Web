# Authentication

RigControl Web requires every browser client to log in before the rig controls, audio, or any other functionality becomes available. Authentication is JWT-based, and all user accounts are managed through the built-in Admin panel.

---

## First Launch — Default Credentials

When the server starts for the first time with no existing user database, it creates a default admin account:

| Field | Value |
|-------|-------|
| Callsign | `ADMIN` |
| Password | `admin` |

You will be forced to choose a new password before you can access any controls. **Change this password immediately** — the default credential is well-known and the server is accessible to anyone who can reach it on your network.

---

## Logging In

When you open RigControl Web in a browser, the login screen appears automatically. Enter your callsign (case-insensitive — it is normalized to upper-case internally) and password, then press **Login** or hit Enter.

If the login succeeds and your account requires a password change, the password-change dialog appears next. You must complete the change before accessing the dashboard.

A valid login issues a JWT token stored in `localStorage`. The token is valid for **7 days**. On reconnect (e.g. after a page refresh or a network drop), the stored token is sent automatically and the dashboard loads without re-entering credentials if the token is still valid.

---

## Roles

| Role | Capabilities |
|------|-------------|
| **admin** | Full access to all controls and the Admin panel in General Settings |
| **regular** | Full access to all rig controls, audio, and video; no Admin panel |

Both roles have identical access to the radio controls, audio, and spots features.

---

## Logging Out

Open the header **menu** (☰) and choose **Sign out**. Your JWT token is removed from `localStorage` and the login screen appears immediately.

---

## Admin Panel

The **Admin** tab is available in General Settings for users with the `admin` role. It is organized into several sections:

### Users

Lists all registered user accounts with their callsign, role, and whether a forced password change is pending.

| Action | Description |
|--------|-------------|
| **Add User** | Create a new account. Specify callsign, initial password, and role. The callsign is normalized to upper-case. |
| **Reset Password** | Set a new temporary password for any user. The user will be required to change it on next login. |
| **Change Role** | Toggle a user between `admin` and `regular`. |
| **Clear Preferences** | Wipe the user's `localStorage` layout and panel state on their next login (or immediately if they are currently connected). Useful when a layout becomes corrupted or you want to restore defaults for a user. |
| **Delete User** | Permanently remove the account. All active sessions for that user are immediately kicked. You cannot delete your own account. |

### Active Sessions

Lists all currently authenticated connections with their callsign, role, IP address, and connection time.

**Force Logout** disconnects a specific session. The affected client is sent an `auth:kicked` event and returns to the login screen.

**Limit each user to one active session** (checkbox, off by default) lets an account be signed in on only one browser or app at a time. When another browser, device or the desktop app signs in with the password, the older one is signed out and shown "You were signed out because this account is signed in on another device." Tabs of the same browser share one session, so they never sign each other out. Admin accounts are exempt. Turning the option on immediately signs out all but the newest session of each regular user. A signed-out client cannot rejoin from its saved login while another device holds the session; it must sign in again.

### Audit Log

A timestamped log of authentication events (newest first). Events recorded:

| Event | When |
|-------|------|
| `login_success` | Successful login |
| `login_failed` | Failed login attempt (bad credentials or non-existent user) |
| `logout` | User-initiated logout |
| `force_logout` | Admin-forced session termination |
| `session_replaced` | A new login signed out an older session (single-session limit) |
| `single_session_changed` | Admin turned the single-session limit on or off |
| `update_checks_changed` | Admin turned automatic update checks on or off |
| `password_changed` | Successful password change (the forced change at first login or after an admin reset) |
| `user_created` | Admin created a new user |
| `user_deleted` | Admin deleted a user |
| `user_modified` | Admin changed a user's role or reset their password |
| `preferences_cleared` | Admin cleared a user's stored preferences |
| `lockout_cleared` | Admin manually unlocked a locked-out callsign |
| `factory_reset` | Factory reset executed |
| `port_changed` | Server port changed (`old -> new`) |

Each entry shows its full date and time. The audit log is capped at the most recent 1000 entries. The log defaults to showing the 50 most recent; use the limit input to request more.

### Lockouts

Displays callsigns that are currently locked out due to repeated failed login or password-change attempts.

**Unlock** clears the rate-limit counter for a callsign immediately, restoring login access without waiting for the 15-minute window to expire.

### Software Updates

The server checks GitHub for a newer release of RigControl Web about 30 seconds after it starts and then once a day. Only admins are told: when a newer release exists, a blue notice ("RigControl Web v1.x.y is available") appears in the app header with a **View release** link, and the **Software Updates** section shows the same link and the time of the last check. Release pages list the download for every platform; the app does not download or install anything itself.

- **Dismiss** the header notice with its X. It stays hidden, per admin account and per browser, until a release newer than the one you dismissed comes out. The **Software Updates** section keeps showing the update either way.
- **Check now** runs a check immediately (at most once a minute).
- **Disable update checks** stops all checks, removes the notice and saves the choice on the server. The server then makes no requests to GitHub for this purpose. Use it on air-gapped installs.

Checks use GitHub's public API (`api.github.com`, unauthenticated) and need outbound HTTPS from the server. A failed check (no internet, rate limit) never affects the app; the section shows the last error. Regular users never see update notices.

### System Info

Shows the application version, server uptime, Node.js version, and TLS certificate expiry date.

### Change Server Port

The Danger Zone's **Change Server Port** moves the HTTPS server off the default 3000 (range 1024-65535). The server re-binds immediately, saves the choice to `server-config.json` in its data directory, and drops existing connections. The Electron app follows to the new port automatically. Browsers treat the new port as a new site: reload at the new address, accept the certificate warning again, and sign in again (saved layouts are stored per address). The TLS certificate needs no change since it covers IPs, not ports. You must open the new port in your firewall (the Windows installer only adds a rule for 3000) and, for Docker with `-p` mappings, update the mapping. If the `RCW_PORT` environment variable is set it takes precedence and the control is locked.

### Header Text

Shows a short line of text (up to 50 characters, for example the radio name and location) in the middle of the app header for **every** user. Type it in the **Header Text** section and click **Apply**; leave it empty to remove it. It stays on one line and is cut off with an ellipsis if it does not fit. In the collapsed header a status notice (such as an SWR trip or a powered-down radio) temporarily takes its place, and the text returns when the notice clears. Control and invisible characters are stripped.

### Factory Reset

Deletes the user database (`users.json`) and rotates the JWT secret (`auth.json`). All currently connected sessions are kicked immediately (including yours). The server re-creates the default `ADMIN / admin` account. You must type `RESET` in the confirmation field and click **Factory Reset** to proceed.

> **Warning:** This action is irreversible. All user accounts and their preference namespaces are permanently deleted.

---

## Resetting Accounts on Reinstall

User accounts (`users.json`), the JWT secret (`auth.json`), the audit log (`audit.json`), and your settings (`settings.json`) are stored in the application's data directory, **outside** the program folder:

| Platform | Data directory |
|----------|----------------|
| Windows | `%APPDATA%\RigControl Web` |
| Linux | `~/.config/RigControl Web` |
| macOS | `~/Library/Application Support/RigControl Web` |

Because this directory lives outside the installed program, it **survives a normal uninstall/reinstall**. This is why, after reinstalling, your previous login still works and old settings reappear.

To reset login accounts and settings, use one of these approaches:

- **In-app (any platform):** Log in with the existing admin account and use the Admin panel's [Factory Reset](#factory-reset), or reset individual passwords.
- **Windows uninstaller:** When you uninstall RigControl Web, the uninstaller asks **"Also delete RigControl Web user data (saved settings and login accounts)?"** Choose **Yes** to remove the data directory along with the app. The prompt defaults to **No**, so your data is preserved across an upgrade unless you explicitly opt in.
- **Manual:** With the app fully closed, delete the platform data directory listed above.

After the data is removed, the next launch reseeds the default `ADMIN` / `admin` account (with a forced password change), exactly as on first launch.

---

## Rate Limiting

The server enforces rate limits to resist brute-force attacks:

| Limit | Threshold | Window |
|-------|-----------|--------|
| Login failures per IP | 5 attempts | 15 minutes |
| Login failures per callsign | 10 attempts | 15 minutes |
| Password-change failures per callsign | 5 attempts | 15 minutes |

When a rate limit is reached, the login form shows a countdown timer. The IP-based limit is a flood guard; the callsign-based limit is designed to survive proxies (where all clients share the same source IP) and can be cleared by an admin from the Lockouts section.

Timing-safe password comparison is used for all failed-user lookups to prevent user enumeration via response timing.

---

## Per-User Preferences

Each user's layout configuration and panel collapse state is stored in `localStorage` under a key namespace prefixed with their upper-case callsign (e.g. `W1AW:grid-layout-v1`). This means multiple users sharing the same browser will each have their own independent layout.

When an admin clears a user's preferences, the server sends an `auth:preferences-cleared` event to any currently connected sessions for that user, which triggers an immediate `localStorage` wipe and page reload. If the user is not currently connected, the cleared timestamp is stored in `users.json` and the wipe is applied on their next login.
