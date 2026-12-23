// External 50-client TLS WebSocket SLA probe (works with Node.js 22+ built-in WebSocket, no k6 needed).
// Usage: node tests/ws-50-external.mjs [https-base-url] [wss-base-url]
const HTTP_URL = process.argv[2] || process.env.BASE_HTTP || 'https://krickbizz.duckdns.org';
const WS_URL = process.argv[3] || process.env.BASE_WS || HTTP_URL.replace(/^http/, 'ws');
const CLIENTS = Number(process.env.CLIENTS || 50);
const DURATION_MS = Number(process.env.DURATION_MS || 15000);

const t0 = Date.now();
const hr = await fetch(`${HTTP_URL}/api/health`);
const rtt = Date.now() - t0;
const srvDate = Date.parse(hr.headers.get('date') || '');
const clockOffsetMs = Number.isFinite(srvDate) ? srvDate + rtt / 2 - Date.now() : 0;
console.log(`health=${hr.status} rtt=${rtt}ms approxClockOffsetMs=${Math.round(clockOffsetMs)}`);

const arrivalBySeq = new Map();
let connected = 0;
let connectErrors = 0;
let seqGaps = 0;
const lastSeqs = new Array(CLIENTS).fill(0);
const sockets = [];
const testStartServer = Date.now() + clockOffsetMs;

await new Promise((resolve) => {
  for (let i = 0; i < CLIENTS; i += 1) {
    const ws = new WebSocket(`${WS_URL}/ws?matchId=demo&since=0`);
    sockets.push(ws);
    ws.addEventListener('open', () => {
      connected += 1;
    });
    ws.addEventListener('error', () => {
      connectErrors += 1;
    });
    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg?.type !== 'ball') return;
      if (lastSeqs[i] > 0 && msg.seq !== lastSeqs[i] + 1) seqGaps += 1;
      lastSeqs[i] = msg.seq;
      const createdMs = msg.created_at ? Date.parse(msg.created_at) : 0;
      if (createdMs >= testStartServer + 2000) {
        if (!arrivalBySeq.has(msg.seq)) arrivalBySeq.set(msg.seq, []);
        arrivalBySeq.get(msg.seq).push(Date.now());
      }
    });
  }
  setTimeout(() => {
    for (const s of sockets) {
      try {
        s.close();
      } catch {
        // ignore close errors
      }
    }
    resolve();
  }, DURATION_MS);
});

const spreads = [];
for (const times of arrivalBySeq.values()) {
  if (times.length < Math.ceil(CLIENTS * 0.8)) continue;
  times.sort((a, b) => a - b);
  spreads.push(times[times.length - 1] - times[0]);
}

console.log(
  JSON.stringify(
    {
      target: WS_URL,
      clients: CLIENTS,
      connected,
      connectErrors,
      seqGaps,
      completeBallsBroadcast: spreads.length,
      fanoutSpreadMs: {
        avg: spreads.length ? Math.round(spreads.reduce((a, b) => a + b, 0) / spreads.length) : null,
        max: spreads.length ? Math.max(...spreads) : null,
      },
    },
    null,
    2
  )
);

if (connectErrors > 0 || seqGaps > 0 || connected < CLIENTS) {
  process.exit(1);
}
