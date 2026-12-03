# agy-parallel

Run several Google accounts in the [Antigravity CLI](https://antigravity.google) (`agy`) in parallel, one
isolated profile per account, so several `agy` sessions (or `agy -p` jobs) can work at the same time, each on its
own account and its own quota.

agy-parallel is a fork of [agy-switcher](https://github.com/tranquocthong/agy-switcher) (`agyw`) by Tran Quoc
Thong, MIT licensed. The isolation idea, the profile layout and most of the code are his.

## Status

| OS | Account isolation |
|---|---|
| Windows | **works** (this fork): agy runs as a plain process with a per-profile `HOME`/`USERPROFILE` and `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`, which keeps each profile's login in a file in the profile and off the Windows Credential Manager. See "Windows" below. |
| macOS | works (from agy-switcher: an isolated `HOME` without `Library` keeps agy off the global Keychain, so it stores its token in a file inside the profile) |
| Linux | best effort (from agy-switcher: no D-Bus session bus, so agy falls back to file storage) |

## Install

```sh
npm install -g agy-parallel
```

Node.js 22 or later, and agy itself (`agy` on `PATH`, or under `%LOCALAPPDATA%\agy\bin` on Windows). The command is
`agyp`.

## Usage

```sh
agyp exec <name> [--dir <folder>] [agy args...]   # run agy as profile <name> (alias: run)
agyp list                        # profiles, the account each is logged in as, jobs running on it
agyp remove <name> --yes         # delete a profile (login and history included)
agyp doctor [--fix]              # check every profile is properly isolated
agyp app [--port N] [--no-open]  # a local page: profiles, quota, sign in, remove

# Windows only
agyp login <name>                # sign a profile in (agy's own screen; it opens the browser)
agyp logout <name>               # sign a profile out; its history is kept (agy's /logout alone is undone by agyp's backup)
agyp usage [name]                # quota left per profile: weekly %, 5-hour %, when each refreshes, and its model
agyp pick                        # the logged-in profile that is idle and has the most 5-hour quota left
```

On macOS and Linux the first `exec` of a profile opens agy's login. On Windows use `agyp login <name>` first.
Arguments after the name go to agy as they are, for example `agyp exec work -p "..."`.

## Windows

### How profiles are isolated

agy keeps its login in the Windows Credential Manager under one fixed target, `gemini:antigravity`, shared by every
process of your Windows user whatever `HOME` is. agy also has an environment variable that tells it to keep the login
in a file instead: `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` (agy logs "Using file-based token storage because
AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set"). The file is `HOME\.gemini\antigravity-cli\antigravity-oauth-token`. So
`agyp exec <name>` starts agy as an ordinary process of yours with

- `HOME` and `USERPROFILE` set to the profile folder `~\.agy-parallel\homes\<name>` (agy looks there for `.gemini`),
- `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`, so agy ignores the Credential Manager login and uses the profile's file,
- `AGY_CLI_DISABLE_AUTO_UPDATE=1`, so a profile run never replaces agy,
- `NUGET_PACKAGES` at your real package cache (moving `USERPROFILE` would otherwise move NuGet's default),
- your working folder: `--dir <folder>` if given, else the current folder.

Everything else of your environment is yours: your real `PATH`, `APPDATA`, `TEMP`, drives and tools. `git`, PowerShell,
`dotnet`, `> nul` and the drive roots all work, and nothing is left to undo. Your own login
(the `gemini:antigravity` entry) is neither read nor written by a profile run; `agy usage` outside agyp keeps showing
your main account.

**This is not a security boundary.** A profile is a different login, not a sandbox: agy runs as you, can read your
files, and `--dangerously-skip-permissions` (see below) approves every tool call it makes.

**The variable is agy-internal.** `AGY_CLI_FORCE_FILE_TOKEN_STORAGE` is not documented by Google; it may change or go in
a later agy. agyp was tried with agy **1.5.22**. `agyp doctor` runs `agy --version` and warns when it differs. agyp
also refuses to start agy for a profile unless the variable (and the profile `HOME` and `USERPROFILE`) is set in the
environment it is about to use, and `doctor` checks that your own `gemini:antigravity` entry is still listed by
`cmdkey /list` (report only; agyp never touches it). After an agy update, check once: `agy usage` shows your main
account, `agyp usage` shows the profiles.

### Signing in

```sh
agyp login acc2
```

This starts agy's own interactive screen with the profile environment. agy opens the sign-in page in your
browser (or shows the URL), you sign in with the account for this profile, and leave agy with `/exit`. There is no time
limit. `agyp list` then shows the account.

### Running jobs

```sh
agyp exec acc2 --dir D:\work\wt1 -p "Fix the failing test" --dangerously-skip-permissions
```

`--dir` is the folder agy works in (a git worktree, say). `agyp exec` blocks until agy ends and passes its exit code on;
with `-p` the answer goes to stdout, so an orchestrator can capture it. Start as many `exec` as you like at once, on the
same or on different profiles; `agyp list`, `usage` and `pick` count the jobs per profile (a file per job in
`~\.agy-parallel\running`; a job that died without cleaning up is recognised by its process being gone).

agy's own `--mode auto` (agy's sandbox, nothing to do with agyp) needs Windows 11 24H2 with the August 2026 update;
on an older build agy refuses it ("requires Windows 11 24H2 ... process security environments") and falls back, so
an unattended job uses `--dangerously-skip-permissions`, which approves every tool call.

`agyp usage` prints the quota left of each logged-in profile; `agyp pick` prints the best free profile (logged in, no
job running, most 5-hour quota left), so an orchestrator can do `agyp exec $(agyp pick) --dir <worktree> -p ...`. Two
callers asking at the same moment get the same answer until the first one's job has started.

### The login file that vanished

During the first tests the token file of a profile disappeared a few minutes after login. The agy logs of that profile
(`HOME\.gemini\antigravity-cli\log`) point to the cause: one run was an `agy usage` **with that profile's `HOME` but
without `AGY_CLI_FORCE_FILE_TOKEN_STORAGE`** (a control run). It read the Windows Credential Manager (`keyringAuth:
loaded token` with no "Failed to load stored token from keyring" line before it), refreshed the token there and saved it
back to the Credential Manager; most likely agy then removes the file copy it keeps for the other store, which was the
profile's login. This is the best fit of the logs; it was not reproduced. What agyp does about it:

- every agyp run sets `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` and refuses to start without it;
- after each run agyp keeps a copy of a usable token (one with a refresh token) in
  `~\.agy-parallel\state\<name>\token.bak`, outside the profile folder, and before each run (and in `usage` and `pick`)
  puts it back if the token file is missing (`agyp: the login file of <name> was missing; ...`); the token is only
  copied, never read into a log or printed;
- `agyp doctor` reports a log in the profile that shows a run without the variable.

If the refresh token itself was revoked (you removed the app from your Google account), no copy helps: `agyp login`.

### The profiles page

```sh
agyp app
```

starts a small web server on `127.0.0.1` (a free port, or `--port N`), prints its address
`http://127.0.0.1:<port>/?t=<token>` and opens it in your browser (`--no-open` only prints it). It runs until
Ctrl+C. The page has one row per profile: the account it is logged in as, the jobs running on it, and the weekly and
5-hour quota left as bars with the time each refreshes. The list shows at once; the quota of each row follows when agy
answers (a few seconds per profile), and the page refreshes itself every 5 minutes or when you click Refresh.

- **Login** (on a row, or "Add profile" with a new name) opens a new console window running `agyp login <name>`.
  Sign in there as usual; the page notices the login and shows the account. The window stays open afterwards so you can
  read its last line; close it when done.
- **Remove** asks you to type the profile name again, and is refused while a job is running on the profile.

The page is for you alone: the server listens on `127.0.0.1` only, every request must carry the token of this run
(a new one each time, so an old address stops working), requests with another `Host` are refused (against DNS
rebinding), actions are POST only, and no other site is allowed to call it. Login tokens never leave the profile
folders; the page sees only the account e-mail. Off Windows the page lists the profiles but, like the CLI, has no
usage or login.

### Other commands

`agyp remove <name> --yes` deletes the profile folder and its `state` folder. `agyp doctor` checks the agy version,
that your own login entry is there, and that each profile's token is there and was never used without the variable.

## How a profile is laid out

```
~/.agy-parallel/
  homes/<name>/          the HOME agy runs with for profile <name>
    .gemini/             agy's own state for this account (the login token file)
    <dotfiles>           macOS/Linux: links to your real .gitconfig, .ssh, .config ... so tools agy runs still find them
                         (Windows: a copy of .gitconfig only)
  shared/                macOS/Linux: skills/, hooks/, knowledge/ shared by every profile
  running/<name>/<pid>   Windows: one file per running job
  state/<name>/          Windows: token.bak, the copy of the login kept after each run
```

Conversations, cache and project ids stay per profile (they are bound to the account).

## Build and test

```sh
npm install
npm run build
npm test
```

Node.js 22 or later.

## Releasing

Set `version` in `package.json`, commit, then publish a GitHub release tagged `v<version>` (for example `v0.1.1`).
The `Publish to npm` workflow builds, tests and publishes it through npm trusted publishing, with no token.

## License

MIT, see [LICENSE](LICENSE).
