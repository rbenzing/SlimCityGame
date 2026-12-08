# Branching

`main` is the only long-lived branch; everything else is a short-lived
feature branch merged into it. Beyond that, there is little to report, and
this document says so rather than inventing a convention.

## What is real

- Feature work happens on a branch off `main` and merges back into it.
  Recent branch names from this repository's history: `parking-on-lot`,
  `render-polish`, `road-shadows`, `save-stats`, `start-menu`,
  `tree-shadows`, `turn-centerline`, `turn-markings-all-tiers`,
  `feat/night-lighting-and-audio`.
- `release-please` maintains its own rolling branch
  (`release-please--branches--main--components--slimcity`) automatically —
  never create or push to it by hand.
- `ci.yml` runs on every push to `main` and every PR targeting `main`
  (`typecheck`, `lint`, `test`, `build`); there is no branch-protection
  config file in this repository to check against, so whether merges are
  actually gated on CI passing is a GitHub repository setting, not
  something visible in source.

## Worktrees and leftovers

`[R-process-014]`. Agents share one machine and one repository, so each
leaves nothing behind.

- A worktree lives in `.claude/worktrees/<name>` (git-ignored), never beside
  the repository.
- Every file an agent makes for itself (logs, pid files, backups, scratch
  scripts, frames) goes in its worktree's `.scratch/` folder. Nothing goes in
  `C:\GIT`, the user's tree or the shared `%TEMP%`.
- Before it reports, an agent stops every process it started: dev servers,
  test watchers, browsers, and shells left waiting on input. It stops each
  one by PID, after reading that PID's command line, and never by name.
- Once its work merges, or is dropped, the worktree, its local branch,
  `.scratch/` and the tickets and PR bodies written for it are removed, and
  the shared test worktree is reset to `main`.
- An agent removes only what its own session made. If a process or file it
  did not start is in the way, it asks instead.

## What is not real — no invented convention

**There is no enforced branch-naming scheme.** Most branch names above are
plain kebab-case descriptions of the work (`road-shadows`,
`turn-centerline`); exactly one uses a `type/` prefix
(`feat/night-lighting-and-audio`), and nothing in `CONTRIBUTING.md` or any
CI config requires or checks a prefix. Don't assume `feat/`, `fix/`, etc.
are required — pick a short, descriptive branch name; a `type/` prefix is
fine but not obligatory.

Contrast this with [commits.md](commits.md): commit _message_ prefixes
(`feat:`, `fix:`, …) are load-bearing — release-please parses them to
compute the next version. Branch names are not parsed by anything.
