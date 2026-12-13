// Reads the merge queue on a timer and keeps it in the shared state, where the tab bar (badge)
// and the Merge queue panel read it. It lives in the tab bar mod because that copy is always on
// screen. One read at a time: `mergequeue json` talks to GitHub, and the plugin already spaces
// its own calls; a slow read never piles up behind itself.
import { exec, shared, setShared } from "herdr";
import { KEY, SCHEMA, DEFAULT_REFRESH, FIND_AND_RUN, parseQueue, explainFailure } from "./mergequeue-source.js";

export function readQueue() {
  const s = shared(KEY);
  return s && s.schema === SCHEMA ? s : { schema: SCHEMA, data: null, fetched_ms: 0, error: null, loading: false };
}

const write = (patch) => {
  const next = { ...readQueue(), ...patch };
  if (JSON.stringify(next) !== JSON.stringify(readQueue())) setShared(KEY, next);
};

export class MergeQueue {
  constructor() { this.config = null; this.busy = false; this.at = 0; }

  // Called every second by the tab bar; reads when the refresh interval has passed (or `force`).
  async tick(cx, force = false) {
    const c = this.config;
    if (!c || c.mergequeue === false || this.busy) return;
    const every = Math.max(10, Number(c.mergequeue_refresh) || DEFAULT_REFRESH) * 1000;
    if (!force && Date.now() - this.at < every) return;
    this.busy = true; this.at = Date.now();
    write({ loading: true });
    cx?.notify?.();
    try {
      const r = await exec("sh", ["-c", FIND_AND_RUN, "mergequeue", c.mergequeue_bin || ""], { timeout: 90000 });
      const data = parseQueue(r.stdout);
      if (data) write({ data, fetched_ms: Date.now(), error: data.error ? { kind: "error", text: String(data.error) } : null, loading: false });
      else write({ error: explainFailure(r.stderr, r.code), loading: false });
    } catch (e) {
      // It could not even start. The last data stays on screen, with the reason.
      write({ error: { kind: "error", text: String(e?.message ?? e) }, loading: false });
    } finally { this.busy = false; cx?.notify?.(); }
  }

  refresh(cx) { return this.tick(cx, true); }
}
