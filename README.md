# agy-parallel

Run several Google accounts in the [Antigravity CLI](https://antigravity.google) (`agy`) in parallel, one
isolated profile per account, so several `agy` sessions (or `agy -p` jobs) can work at the same time, each on its
own account and its own quota.

agy-parallel is a fork of [agy-switcher](https://github.com/tranquocthong/agy-switcher) (`agyw`) by Tran Quoc
Thong, MIT licensed. The isolation idea, the profile layout and most of the code are his.

## Status

| OS | Account isolation |
|---|---|
| Windows | **works** (this fork): each profile runs agy inside its own AppContainer, which cannot reach the Windows Credential Manager, so agy keeps that profile's login in a file in the profile. See "Windows" below. |
| macOS | works (from agy-switcher: an isolated `HOME` without `Library` keeps agy off the global Keychain, so it stores its token in a file inside the profile) |
| Linux | best effort (from agy-switcher: no D-Bus session bus, so agy falls back to file storage) |

## Usage

```sh
agyp exec <name> [--dir <folder>] [agy args...]   # run agy as profile <name> (alias: run)
agyp list                        # profiles, the account each is logged in as, jobs running on it
agyp remove <name> --yes         # delete a profile (login and history included)
agyp doctor [--fix]              # check every profile is properly isolated

# Windows only
agyp login <name>                # sign a profile in (the sign-in page opens in your browser)
agyp usage [name]                # quota left per profile: weekly %, 5-hour %, when each refreshes
agyp pick                        # the logged-in profile that is idle and has the most 5-hour quota left
```

On macOS and Linux the first `exec` of a profile opens agy's login. On Windows use `agyp login <name>` first.
Arguments after the name go to agy as they are, for example `agyp exec work -p "..."`.

## Windows

agy keeps its login in the Windows Credential Manager under one fixed target, `gemini:antigravity`, shared by every
process of your Windows user whatever `HOME` is. A Low-integrity process or a scheduled task still reads it. A process
in an **AppContainer** does not: Credential Manager answers "Access is denied", agy falls back to a file and keeps the
token in `HOME\.gemini\antigravity-cli\antigravity-oauth-token`. So agyp runs agy in one AppContainer per profile
(`agyp.<name>`), with that profile's folder as `HOME`. Your own login, in Credential Manager, is never touched.

### How it works

- A small helper, `agyp-ac.exe` (C#, source in `native/agyp-ac.cs`), is built by `npm run build` with the `csc.exe`
  that ships with Windows (.NET Framework 4); nothing to install. It creates the container, grants it folders and
  starts agy in it, passing on your terminal (or pipes) as agy's stdin, stdout and stderr.
- The container is given: read and run on agy's own folder, full control of the profile folder
  (`~\.agy-parallel\homes\<name>`), full control of `--dir` (and the `--grant` folders), modify on the NuGet
  package cache `~\.nuget\packages` (shared by all profiles), and the right to create desktops on your window station
  (agy runs every command it is asked to on a desktop of its own; this grant lasts until you log off and is repeated
  by the next `exec`). Grants are made once and skipped when already there.
- agy runs with `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `TEMP`, `TMP` and `DOTNET_CLI_HOME` inside the
  profile folder, `NUGET_PACKAGES` at the shared cache, `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` (the login stays in the
  file) and `AGY_CLI_DISABLE_AUTO_UPDATE=1`.
- For the length of a run the working folder is mapped to a free drive letter (as `subst` does). A container cannot
  read the root of `C:` or `D:`, and PowerShell, which agy runs every command through, cannot start a program from a
  folder on a drive it cannot read; the root of a mapped drive is the folder itself. agy therefore reports its files
  as `Z:\x.txt`; the file is in your `--dir`. Several jobs get several letters; the letters are released at the end.
- A git worktree (its `.git` is a file) also gets full control of the main repository's `.git`, which `git status` and
  `commit` in the worktree would need (but see the limit on git below).

### Signing in

```sh
agyp login acc2
```

agy cannot open a browser from inside the container. `agyp login` starts agy in print mode, which prints the sign-in
URL and waits for the authorization code; agyp copies the URL to `HOME\login-url.txt` and opens it in your default
browser from outside the container. Sign in with the account for this profile, copy the code Google shows, paste it in
the terminal and press Enter. agy waits **60 seconds** in this mode; if that is too short, run `agyp login` again. The
login is stored in the profile; `agyp list` then shows the account.

### Running jobs

```sh
agyp exec acc2 --dir D:\work\wt1 -p "Fix the failing test" --dangerously-skip-permissions
```

`--dir` is the folder agy works in (its working folder, and the only place besides the profile folder it may write).
Without `--dir` agy starts in the current folder but may not write there. `--grant <folder>` (repeatable) gives the
container full control of more folders. `agyp exec` blocks until agy ends and passes its exit code on; with `-p` the
answer goes to stdout, so an orchestrator can capture it. Start as many `exec` as you like at once, on the same or on
different profiles; `agyp list`, `usage` and `pick` count the jobs per profile (a file per job in
`~\.agy-parallel\running`; a job that died without cleaning up is recognised by its process being gone).

`--mode auto` is not available on this Windows build ("requires Windows 11 24H2 ... process security
environments"), so an unattended job needs `--dangerously-skip-permissions`, which approves every tool call. The
container is what limits the damage: agy can only write to the profile folder, `--dir`, the `--grant` folders and the
NuGet cache, and has no access to your Credential Manager, your SSH keys or the rest of your profile.

`agyp pick` prints the best free profile, so an orchestrator can do
`agyp exec $(agyp pick) --dir <worktree> -p ...`. Two callers asking at the same moment get the same answer until the
first one's job has started.

### Limits

- **Git does not run inside the container.** Git for Windows opens `/dev/null` at start, and an AppContainer cannot
  open the NUL device (`fatal: could not open '/dev/null' ... Permission denied`). agy can edit files and run
  `dotnet`, `node`, `cmd` and PowerShell commands; the orchestrator does `git add` and `commit` from outside, in the
  worktree. Anything else that opens NUL (`> nul`) fails the same way.
- No access to the rest of the disk: agy cannot read your other projects, `~\.ssh`, `~\.gitconfig` (a copy of it is
  put in the profile once) or tools that need your real profile. Add folders with `--grant`.
- The login of a profile and its history live in `~\.agy-parallel\homes\<name>`; copy that folder to move a profile.
- Built and tried on Windows 11 build 26100 with agy 1.5.22, in a normal (not elevated) terminal.
- If agyp is killed hard (not a normal end or Ctrl+C), the drive letter of that run stays mapped; `subst Z: /d`.

### The login file that vanished

During the first tests the token file of a profile disappeared a few minutes after login, and agy asked to log in
again. The agy logs of that profile (`HOME\.gemini\antigravity-cli\log`) point to the cause: one run, 3 seconds after
the login was checked, was an `agy usage` **outside the container with that profile's `HOME`** (a control run for
comparison). It read the Windows Credential Manager (`keyringAuth: loaded token` with no "Failed to load stored token
from keyring" line before it), refreshed the token there and saved it back to the Credential Manager; most likely agy
then removes the file copy it keeps for the other store, which was the profile's login. This is the best fit of the
logs; it was not reproduced, because doing so means running agy outside the container against your real login. Inside
the container the same refresh path was tried and is safe: an expired token (set hours back, on a copy) was refreshed
and written to the file again, never removed. So the file goes when agy with that `HOME` runs outside the container.
What agyp does about it:

- every agyp run is inside the container, and sets `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` (agy logs "Using file-based
  token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set"), so agy never uses the Credential Manager for the
  login;
- after each run agyp keeps a copy of a usable token (one with a refresh token) in
  `~\.agy-parallel\state\<name>\token.bak`, outside the folder agy can reach, and before each run (and in `usage` and
  `pick`) puts it back if the token file is missing (`agyp: the login file of <name> was missing; ...`); the token is
  only copied, never read into a log or printed;
- `agyp doctor` reports a log in the profile that shows a run outside the container;
- the updater is off inside profiles (`AGY_CLI_DISABLE_AUTO_UPDATE=1`; the container also cannot write to agy's
  folder, so agy logs "skipping update").

If the refresh token itself was revoked (you removed the app from your Google account), no copy helps: `agyp login`.

### Other commands

`agyp remove <name> --yes` also deletes the container, takes its permissions off the folders it was granted, and
removes the profile folder. `agyp doctor` checks that the container exists, holds its grants and may create desktops,
that the token is there, and that no run happened outside the container.

## How a profile is laid out

```
~/.agy-parallel/
  homes/<name>/          the HOME agy runs with for profile <name>
    .gemini/             agy's own state for this account (the login token file)
    AppData/, tmp/       APPDATA, LOCALAPPDATA and TEMP of the profile (Windows)
    <dotfiles>           macOS/Linux: links to your real .gitconfig, .ssh, .config ... so tools agy runs still find them
  shared/                macOS/Linux: skills/, hooks/, knowledge/ shared by every profile
  running/<name>/<pid>   Windows: one file per running job
  state/<name>/          Windows: token.bak, grants.json (folders to take the permissions off on remove)
```

Conversations, cache and project ids stay per profile (they are bound to the account).

## Build and test

```sh
npm install
npm run build        # tsc, then (Windows) compiles the helper into dist/native/agyp-ac.exe
npm test
AGYP_IT=1 npm test   # Windows only: also runs the AppContainer integration test (creates and removes a container)
```

Node.js 22 or later. `AGYP_NO_BROWSER=1` stops `agyp login` opening the browser (the URL is still written to
`login-url.txt`).

## License

MIT, see [LICENSE](LICENSE).
