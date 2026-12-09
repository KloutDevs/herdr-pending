#!/usr/bin/env python3
"""Regenerates the screenshots in docs/screenshots/ from demo data.

It runs the real panel in a pseudo-terminal (`script`), replays a few keys, emulates the
terminal output (enough ANSI for this panel) and renders it to PNG with headless Chrome.

    cargo build --release && python3 scripts/screenshots.py

Needs: python3, util-linux `script`, google-chrome/chromium. Uses only demo data
(a temporary HERDR_PENDING_DIR), never your real pending items.
"""
import html
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BIN = os.path.join(ROOT, "target", "release", "herdr-pending")
OUT = os.path.join(ROOT, "docs", "screenshots")


def iso(dt):
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def demo_store():
    now = datetime.now(timezone.utc)
    ago = lambda **kw: iso(now - timedelta(**kw))
    day = lambda n: (datetime.now(timezone(timedelta(hours=-6))) + timedelta(days=n)).strftime("%Y-%m-%d")
    agent = lambda ws, who, pane: {"pane": pane, "workspace": ws[:2], "workspaceLabel": ws, "agent": who}
    items = [
        {"id": 1, "text": "Approve the database migration before I run it on staging", "status": "open",
         "from": agent("api", "claude", "w1:p1"), "createdAt": ago(minutes=12), "priority": "urgent", "blocking": True},
        {"id": 2, "text": "Choose the pricing copy: option A (short) or B (with FAQ)", "status": "open",
         "from": agent("web", "codex", "w2:p1"), "createdAt": ago(hours=3), "due": day(0),
         "thread": [{"by": "user", "text": "which one converts better?", "at": ago(hours=2)},
                    {"by": "agent", "text": "B: +8% in the last test, but A loads faster", "at": ago(hours=1)}]},
        {"id": 3, "text": "Add the STRIPE_KEY secret to the CI environment", "status": "open",
         "from": agent("api", "claude", "w1:p2"), "createdAt": ago(hours=26), "due": day(1)},
        {"id": 4, "text": "Review the PR that splits the auth middleware", "status": "open",
         "from": agent("api", "opencode", "w1:p3"), "createdAt": ago(days=3)},
        {"id": 5, "text": "Rotate the TLS certificate on the edge proxy", "status": "open",
         "from": agent("infra", "claude", "w3:p1"), "createdAt": ago(hours=5), "due": day(4)},
        {"id": 6, "text": "Decide what to do with 40 GB of old Docker volumes", "status": "open",
         "from": agent("infra", "codex", "w3:p2"), "createdAt": ago(days=9)},
        {"id": 7, "text": "Write the release notes for v2.3", "status": "open", "from": "user",
         "createdAt": ago(hours=1), "due": day(2)},
        {"id": 8, "text": "Merge the dependency bumps", "status": "done", "from": agent("api", "claude", "w1:p1"),
         "createdAt": ago(days=1), "doneAt": ago(minutes=30), "note": "go ahead, CI is green"},
    ]
    return {"version": 2, "nextId": 9, "items": items, "archive": []}


# ---------------------------------------------------------------- tiny terminal emulator
def palette(n):
    base = ["#1d1f21", "#cc6666", "#b5bd68", "#f0c674", "#81a2be", "#b294bb", "#8abeb7", "#c5c8c6",
            "#666666", "#d54e53", "#b9ca4a", "#e7c547", "#7aa6da", "#c397d8", "#70c0b1", "#eaeaea"]
    if n < 16:
        return base[n]
    if n < 232:
        n -= 16
        steps = [0, 95, 135, 175, 215, 255]
        return "#%02x%02x%02x" % (steps[n // 36], steps[(n // 6) % 6], steps[n % 6])
    v = 8 + (n - 232) * 10
    return "#%02x%02x%02x" % (v, v, v)


def emulate(data, cols, rows):
    blank = lambda: [(" ", None) for _ in range(cols)]
    screen = [blank() for _ in range(rows)]
    r = c = 0
    style = {}
    i = 0
    text = data.decode("utf-8", "replace")
    while i < len(text):
        ch = text[i]
        if ch == "\x1b" and i + 1 < len(text) and text[i + 1] == "[":
            m = re.match(r"\x1b\[([0-9;?]*)([A-Za-z])", text[i:])
            if not m:
                i += 1
                continue
            params, cmd = m.group(1), m.group(2)
            i += len(m.group(0))
            if cmd == "H":
                p = [int(x) if x else 1 for x in params.split(";")] if params else [1, 1]
                r, c = min(rows - 1, p[0] - 1), min(cols - 1, (p[1] if len(p) > 1 else 1) - 1)
            elif cmd == "J" and params == "2":
                screen = [blank() for _ in range(rows)]
            elif cmd == "m":
                codes = [int(x) for x in params.split(";") if x] or [0]
                k = 0
                while k < len(codes):
                    x = codes[k]
                    if x == 0:
                        style = {}
                    elif x == 1:
                        style["b"] = True
                    elif x == 2:
                        style["d"] = True
                    elif x == 4:
                        style["u"] = True
                    elif x == 38 and k + 2 < len(codes):
                        style["fg"] = palette(codes[k + 2])
                        k += 2
                    k += 1
            elif cmd == "h" and params == "?1049":
                screen = [blank() for _ in range(rows)]
            continue
        i += 1
        if ch == "\r":
            c = 0
        elif ch == "\n":
            r = min(rows - 1, r + 1)
        elif ch >= " ":
            if c < cols:
                screen[r][c] = (ch, dict(style) if style else None)
            c += 1
    return screen


# Glyphs that common monospace fonts lack; swapped only in the picture.
FALLBACK = str.maketrans({"⏸": "‖", "⏺": "●", "⎿": "└"})


def to_html(screen):
    out = []
    for row in screen:
        line = []
        for ch, st in row:
            if not st:
                line.append(html.escape(ch))
                continue
            css = []
            if st.get("fg"):
                css.append("color:" + st["fg"])
            if st.get("b"):
                css.append("font-weight:700")
            if st.get("d"):
                css.append("opacity:.6")
            if st.get("u"):
                css.append("text-decoration:underline")
            line.append('<span style="%s">%s</span>' % (";".join(css), html.escape(ch)))
        out.append("".join(line))
    return "\n".join(out).translate(FALLBACK)


def capture(store_dir, keys, cols, rows, workspace="w1"):
    env = dict(os.environ, HERDR_PENDING_DIR=store_dir, HERDR_BIN_PATH="/bin/false", HERDR_WORKSPACE_ID=workspace,
               TERM="xterm-256color", PENDING_TZ="America/Managua")
    # Keys are typed with pauses; the process is then killed so the last frame stays on screen.
    feed = "sleep 1; " + "".join("printf %s; sleep 0.6; " % subprocess.list2cmdline([k]) for k in keys) + "sleep 1"
    cmd = "stty cols %d rows %d; exec %s panel" % (cols, rows, BIN)
    p = subprocess.run("(%s) | timeout 6 script -qfc %s /dev/null" % (feed, subprocess.list2cmdline([cmd])),
                       shell=True, env=env, capture_output=True)
    return emulate(p.stdout, cols, rows)


AGENT = """<span class="dim">~/code/api</span> <span class="acc">❯</span> claude
<span class="dim">●</span> The migration adds a NOT NULL column to <b>orders</b>.
  It locks the table for ~40 s on staging. I need your
  approval before running it.

<span class="acc">⏺</span> Bash(pending add --urgent --blocking "Approve the
       database migration before I run it on staging")
  ⎿  1
  ⎿  Pendiente bloqueante: espera la respuesta; herdr te
     avisará cuando el usuario lo resuelva.

<span class="dim">●</span> Waiting for your answer in the pending panel…
"""


def render(name, screen, cols, rows, context=False):
    cell_w, cell_h = 8.43, 19
    panel_w = int(cols * cell_w) + 28
    agent_w = 520 if context else 0
    width, height = panel_w + agent_w + 48, int(rows * cell_h) + 92
    left = '<div class="pane agent"><pre>%s</pre></div>' % AGENT.translate(FALLBACK) if context else ""
    doc = """<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#0b0d12;font-family:'JetBrains Mono','DejaVu Sans Mono',monospace;font-size:14px}
.win{position:absolute;inset:16px;border-radius:10px;background:#16181d;box-shadow:0 10px 40px #000a;overflow:hidden;border:1px solid #2a2d35}
.bar{height:34px;display:flex;align-items:center;gap:8px;padding:0 14px;background:#1d2027;color:#8b93a1;font-size:12px}
.dot{width:12px;height:12px;border-radius:50%%}
.body{display:flex;height:calc(100%% - 34px)}
.pane{padding:12px 14px;box-sizing:border-box}
.agent{width:%dpx;border-right:1px solid #2a2d35;color:#c5c8c6}
pre{margin:0;line-height:%dpx;white-space:pre;color:#d7dae0}
.dim{color:#6b7280}.acc{color:#5fafff}
</style><div class="win"><div class="bar"><span class="dot" style="background:#ff5f57"></span><span class="dot" style="background:#febc2e"></span><span class="dot" style="background:#28c840"></span><span style="margin-left:10px">herdr · api</span></div>
<div class="body">%s<div class="pane"><pre>%s</pre></div></div></div>""" % (agent_w, cell_h, left, to_html(screen))
    tmp = tempfile.mkdtemp()
    page = os.path.join(tmp, "shot.html")
    with open(page, "w") as f:
        f.write(doc)
    chrome = shutil.which("google-chrome") or shutil.which("chromium") or shutil.which("chromium-browser")
    if not chrome:
        sys.exit("google-chrome or chromium is required")
    target = os.path.join(OUT, name)
    subprocess.run([chrome, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=2",
                    "--window-size=%d,%d" % (width, height), "--screenshot=" + target, "file://" + page],
                   check=True, capture_output=True)
    shutil.rmtree(tmp)
    print("wrote", os.path.relpath(target, ROOT))


def main():
    if not os.path.exists(BIN):
        sys.exit("build first: cargo build --release")
    os.makedirs(OUT, exist_ok=True)
    store = tempfile.mkdtemp()
    try:
        def fresh():
            with open(os.path.join(store, "pending.json"), "w") as f:
                json.dump(demo_store(), f)

        # The workspace label is resolved through herdr; with no herdr the panel opens on "Todos".
        fresh()
        render("panel-context.png", capture(store, ["1"], 62, 26), 62, 26, context=True)
        fresh()
        render("panel-all.png", capture(store, [], 78, 30), 78, 30)
        fresh()
        render("panel-reply.png", capture(store, ["j", "r", "B then; keep the FAQ short"], 78, 30), 78, 30)
        fresh()
        render("panel-history.png", capture(store, ["c", "v"], 78, 16), 78, 16)
    finally:
        shutil.rmtree(store)


if __name__ == "__main__":
    main()
