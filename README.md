# agy-parallel

Run several Google accounts in the [Antigravity CLI](https://antigravity.google) (`agy`) in parallel, one
isolated profile per account, so several `agy` sessions (or `agy -p` jobs) can work at the same time, each on its
own account and its own quota.

agy-parallel is a fork of [agy-switcher](https://github.com/tranquocthong/agy-switcher) (`agyw`) by Tran Quoc
Thong, MIT licensed. The isolation idea, the profile layout and most of the code are his.

## Status

| OS | Account isolation |
|---|---|
| Windows | **works** (this fork): agy runs as a plain process with a per-profile `HOME`/`USERPROFILE` and `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`, which keeps each profile's login in a file in the profile and off the Windows Credential Manager. `--sandbox` runs agy in an AppContainer instead. See "Windows" below. |
| macOS | works (from agy-switcher: an isolated `HOME` without `Library` keeps agy off the global Keychain, so it stores its token in a file inside the profile) |
| Linux | best effort (from agy-switcher: no D-Bus session bus, so agy falls back to file storage) |

## Usage

```sh
agyp exec <name> [--dir <folder>] [agy args...]   # run agy as profile <name> (alias: run)
agyp list                        # profiles, the account each is logged in as, jobs running on it
agyp remove <name> --yes         # delete a profile (login and history included)
agyp doctor [--fix]              # check every profile is properly isolated

# Windows only
agyp login <name>                # sign a profile in (agy's own screen; it opens the browser)
agyp usage [name]                # quota left per profile: weekly %, 5-hour %, when each refreshes
agyp pick                        # the logged-in profile that is idle and has the most 5-hour quota left
agyp exec <name> --sandbox ...   # run in the profile's AppContainer (also: agyp login <name> --sandbox)
```

On macOS and Linux the first `exec` of a profile opens agy's login. On Windows use `agyp login <name>` first.
Arguments after the name go to agy as they are, for example `agyp exec work -p "..."`.

## Windows

### How profiles are isolated (default, plain mode)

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
`dotnet`, `> nul` and the drive roots all work, there are no ACLs, no drive letters, nothing to undo. Your own login
(the `gemini:antigravity` entry) is neither read nor written by a profile run; `agy usage` outside agyp keeps showing
your main account.

**This is not a security boundary.** A profile is a different login, not a sandbox: agy runs as you, can read your
files, and `--dangerously-skip-permissions` (see below) approves every tool call it makes. Use `--sandbox` for jobs
that should be confined.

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

Plain mode starts agy's own interactive screen with the profile environment. agy opens the sign-in page in your
browser (or shows the URL), you sign in with the account for this profile, and leave agy with `/exit`. There is no time
limit. `agyp list` then shows the account. (`agyp login acc2 --sandbox` is described below.)

### Running jobs

```sh
agyp exec acc2 --dir D:\work\wt1 -p "Fix the failing test" --dangerously-skip-permissions
```

`--dir` is the folder agy works in (a git worktree, say). `agyp exec` blocks until agy ends and passes its exit code on;
with `-p` the answer goes to stdout, so an orchestrator can capture it. Start as many `exec` as you like at once, on the
same or on different profiles; `agyp list`, `usage` and `pick` count the jobs per profile (a file per job in
`~\.agy-parallel\running`; a job that died without cleaning up is recognised by its process being gone).

`--mode auto` is not available on this Windows build ("requires Windows 11 24H2 ... process security
environments"), so an unattended job needs `--dangerously-skip-permissions`, which approves every tool call.

`agyp usage` prints the quota left of each logged-in profile; `agyp pick` prints the best free profile (logged in, no
job running, most 5-hour quota left), so an orchestrator can do `agyp exec $(agyp pick) --dir <worktree> -p ...`. Two
callers asking at the same moment get the same answer until the first one's job has started.

### `--sandbox`: agy in an AppContainer

`agyp exec <name> --sandbox ...` (and `agyp login <name> --sandbox`) runs agy in one AppContainer per profile
(`agyp.<name>`). An AppContainer cannot reach the Credential Manager, your other folders or your SSH keys, so the job
can only write where you allow it. What it costs:

- A small helper, `agyp-ac.exe` (C#, source in `native/agyp-ac.cs`), built by `npm run build` with the `csc.exe` that
  ships with Windows, creates the container, grants it folders and starts agy in it.
- The container gets: read and run on agy's own folder, full control of the profile folder, full control of `--dir` and
  of each `--grant <folder>` (repeatable; `--grant` is refused without `--sandbox`), modify on the NuGet package cache.
  `APPDATA`, `LOCALAPPDATA`, `TEMP`, `TMP` and `DOTNET_CLI_HOME` move into the profile folder too.
- **Window station ACEs.** agy runs every command it is asked to on a desktop of its own, and the container cannot
  create one unless it holds an ACE on your window station (plus an inheritable one that its desktops carry). agyp adds
  them for the container; they last until you log off, and `remove` takes them away.
- **Drive-letter mapping.** The container cannot read the root of `C:` or `D:`, and PowerShell, which agy runs every
  command through, cannot start a program from a folder on a drive it cannot read. So for the length of a run the
  working folder is mapped to a free drive letter (as `subst` does) and agy works at `Z:\`; it reports its files as
  `Z:\x.txt`. If agyp is killed hard the letter stays mapped: `subst Z: /d`.
- **No git.** Git for Windows opens `/dev/null` at start and an AppContainer cannot open the NUL device (`fatal: could
  not open '/dev/null' ... Permission denied`). Anything else that opens NUL (`> nul`) fails the same way; the
  orchestrator must `git add` and `commit` from outside. (For a worktree the main repository's `.git` is also granted.)
- No access to the rest of the disk, `~\.ssh`, `~\.gitconfig` (a copy is put in the profile) or tools that need your
  real profile; add folders with `--grant`.
- Login in the sandbox: agy cannot open a browser from inside the container, so `agyp login <name> --sandbox` starts
  agy in print mode, which prints the sign-in URL and waits **60 seconds** for the authorization code pasted into the
  terminal; agyp copies the URL to `HOME\login-url.txt` and opens it in your browser from outside. The login is the
  same file, so a profile signed in either way works in both modes.

### The login file that vanished

During the first tests the token file of a profile disappeared a few minutes after login. The agy logs of that profile
(`HOME\.gemini\antigravity-cli\log`) point to the cause: one run was an `agy usage` **with that profile's `HOME` but
without `AGY_CLI_FORCE_FILE_TOKEN_STORAGE`** (a control run). It read the Windows Credential Manager (`keyringAuth:
loaded token` with no "Failed to load stored token from keyring" line before it), refreshed the token there and saved it
back to the Credential Manager; most likely agy then removes the file copy it keeps for the other store, which was the
profile's login. This is the best fit of the logs; it was not reproduced. A refresh of an expired token inside the
container was tried and does not remove the file. What agyp does about it:

- every agyp run sets `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` and refuses to start without it;
- after each run agyp keeps a copy of a usable token (one with a refresh token) in
  `~\.agy-parallel\state\<name>\token.bak`, outside the profile folder, and before each run (and in `usage` and `pick`)
  puts it back if the token file is missing (`agyp: the login file of <name> was missing; ...`); the token is only
  copied, never read into a log or printed;
- `agyp doctor` reports a log in the profile that shows a run without the variable.

If the refresh token itself was revoked (you removed the app from your Google account), no copy helps: `agyp login`.

### Other commands

`agyp remove <name> --yes` deletes the profile folder; if the profile was ever run with `--sandbox` it also deletes the
container, takes its permissions off the folders it was granted and removes the window station ACEs. `agyp doctor`
checks the agy version, that your own login entry is there, that each profile's token is there and was never used
without the variable, and, for a profile with a container, that the container holds its grants.

## How a profile is laid out

```
~/.agy-parallel/
  homes/<name>/          the HOME agy runs with for profile <name>
    .gemini/             agy's own state for this account (the login token file)
    AppData/, tmp/       Windows --sandbox only: APPDATA, LOCALAPPDATA and TEMP of the container
    <dotfiles>           macOS/Linux: links to your real .gitconfig, .ssh, .config ... so tools agy runs still find them
                         (Windows: a copy of .gitconfig only)
  shared/                macOS/Linux: skills/, hooks/, knowledge/ shared by every profile
  running/<name>/<pid>   Windows: one file per running job
  state/<name>/          Windows: token.bak, grants.json (--sandbox: folders to take the permissions off on remove)
```

Conversations, cache and project ids stay per profile (they are bound to the account).

## Build and test

```sh
npm install
npm run build        # tsc, then (Windows) compiles the --sandbox helper into dist/native/agyp-ac.exe
npm test
AGYP_IT=1 npm test   # Windows only: also runs the AppContainer integration test (creates and removes a container)
```

Node.js 22 or later. `AGYP_NO_BROWSER=1` stops `agyp login --sandbox` opening the browser (the URL is still written to
`login-url.txt`).

## License

MIT, see [LICENSE](LICENSE).
