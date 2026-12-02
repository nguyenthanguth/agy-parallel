# agy-parallel

Run several Google accounts in the [Antigravity CLI](https://antigravity.google) (`agy`) in parallel, one
isolated profile per account, so several `agy` sessions (or `agy -p` jobs) can work at the same time, each on its
own account and its own quota.

agy-parallel is a fork of [agy-switcher](https://github.com/tranquocthong/agy-switcher) (`agyw`) by Tran Quoc
Thong, MIT licensed. The isolation idea, the profile layout and most of the code are his.

## Status

| OS | Account isolation |
|---|---|
| macOS | works (from agy-switcher: an isolated `HOME` without `Library` keeps agy off the global Keychain, so it stores its token in a file inside the profile) |
| Linux | best effort (from agy-switcher: no D-Bus session bus, so agy falls back to file storage) |
| Windows | **not yet**: agy keeps its login in the Windows Credential Manager under the fixed target `gemini:antigravity`, shared by every process of the Windows user whatever `HOME` is. Making each profile keep its own login on Windows is the goal of this fork. |

## Usage

```sh
agy-parallel exec <name> [agy args...]   # run agy as profile <name> (created on first use)
agy-parallel run  <name> [agy args...]   # alias of exec
agy-parallel list                        # profiles and whether each is logged in
agy-parallel remove <name> --yes         # delete a profile (login and history included)
agy-parallel doctor [--fix]              # check every profile is properly isolated
```

The first `exec` of a profile opens agy's login: sign in with that profile's account. Arguments after the name go
to agy as they are, for example `agy-parallel exec work -p "..."`.

## How a profile is laid out

```
~/.agy-parallel/
  homes/<name>/          the HOME agy runs with for profile <name>
    .gemini/             agy's own state for this account (login token where agy stores one in a file)
    <dotfiles>           links to your real .gitconfig, .ssh, .config ... so tools agy runs still find them
  shared/                skills/, hooks/, knowledge/ shared by every profile
```

Conversations, cache and project ids stay per profile (they are bound to the account).

## Build and test

```sh
npm install
npm run build
npm test
```

Node.js 22 or later.

## License

MIT, see [LICENSE](LICENSE).
