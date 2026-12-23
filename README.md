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

## Metrics

Each run appends timings for startup and every API call to `~/.local/state/mr-canvas/metrics.jsonl`. The first call of each kind per run is marked cold, since it pays the TypeScript warm-up. To summarise them:

```bash
mr-canvas stats      # last 30 days
mr-canvas stats 7
```
