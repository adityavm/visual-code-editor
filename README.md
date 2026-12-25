# mr-canvas

Review a GitLab MR on an infinite canvas: every changed file is a card, context expands on demand, and clicking a name opens its definition in a linked box.

## Setup

Needs Node 24+, an authenticated `glab`, and git 2.40+.

```bash
pnpm install
pnpm build
ln -s "$PWD/server/cli.ts" ~/.local/bin/mr-canvas
```

Any directory on your `PATH` works in place of `~/.local/bin`. pnpm 11 has no `pnpm link --global`.

## Use

Run inside the repo the MR belongs to:

```bash
mr-canvas 22638
```

It opens `http://127.0.0.1:<port>` in your browser. Ctrl-C stops it. Pass `--no-open` to skip the browser, and set `PORT` to pin the port.

- Drag cards by their header. Scroll or two-finger swipe pans the canvas, and pinch or Cmd-scroll zooms.
- Files marked `gitlab-generated`, `linguist-generated` or `binary` in `.gitattributes` start as collapsed pills. Click a generated one to expand it.
- Click a name in TS/JS code to open its definition. The first lookup unpacks the head commit into your temp dir and loads TypeScript, which takes up to a minute. After that, lookups are instant.
- Right-click a name for Go to definition or Find references. References search the whole repo, so the first search loads every project file and is slow. Click a file in the references box to open it.
- Dashed lines join a usage to its definition when both are visible in different cards. They appear once TypeScript has loaded.
- TS, JS and JSON are syntax highlighted (Rosé Pine). Other files are plain.
- Tick Reviewed on a card to collapse it. This is saved in `~/.local/state/mr-canvas/`, and a file is unticked again if a later push changes its diff.
- Hover a line and click `+` to comment. Comments and replies post to the MR as you.

The MR is loaded once at startup. Restart to pick up new pushes.

## Explore a codebase

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/code-canvas-dark.png">
  <img alt="code-canvas showing server/track.ts and server/sessions.ts from this repo, with a folded function, a bookmark note and dashed links from imports to their definitions" src="docs/code-canvas-light.png">
</picture>

`code-canvas` is the same canvas for reading code rather than reviewing an MR. Link it next to `mr-canvas` and run it inside any repo:

```bash
ln -s "$PWD/server/explore.ts" ~/.local/bin/code-canvas
code-canvas
```

It reads your working tree, so edits show up when you come back to the page.

- Cards show `git diff` status against HEAD: added and removed lines, with +/− counts in the header. Changes vs master (top right) opens every file changed since the branch left master, diffed against that point; generated and binary files are skipped.
- `⌘P` opens a fuzzy file picker. Solid lines join open files that import each other; dashed lines join usages to visible definitions.
- Click ▾ in a file's header to collapse it to its title bar; its links stay, attached to the header.
- Click a line number, then shift-click another to select the lines between them, and Bookmark them with a note. The note floats left of the file, next to the first bookmarked line. Drag it anywhere; it stays tied to its line. `⌘B` toggles the bookmarks panel.
- Drag a line's gold dot onto a line in another file to connect them with a comment. Click any link to highlight it and the files it joins. Double-click a connection to edit or delete it.
- Bookmarks and connections follow their lines as files change, like vim marks. If a line is deleted, the mark moves to the nearest line and is flagged.
- Sessions keep their own open files, layout, bookmarks and connections. Start, switch, rename and delete them from the header; Delete asks first. A session with no bookmarks or connections is throwaway: it is dropped when you switch away or start `code-canvas` again.
- Edit opens the file in neovim in a new Rex tab: in the session `code-canvas` was started from, or else the one Rex is showing. The first run checks whether the `rex` CLI runs on this machine and saves the answer to `~/.local/state/mr-canvas/setup.json`; where it doesn't (for example, blocked by an allowlister), Edit drives the Rex app through AppleScript, and the first click asks macOS to let it control Rex. Run `code-canvas --setup` to check again.
- TypeScript loads every project file at start, which takes a few minutes and several GB on a large monorepo.

State lives in `~/.local/state/mr-canvas/explore-*.json`.

## Metrics

Each run appends timings for startup and every API call to `~/.local/state/mr-canvas/metrics.jsonl`. The first call of each kind per run is marked cold, since it pays the TypeScript warm-up. To summarise them:

```bash
mr-canvas stats      # last 30 days
mr-canvas stats 7
```
