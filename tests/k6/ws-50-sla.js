import ws from 'k6/ws';
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend, Counter } from 'k6/metrics';

const BASE_HTTP = __ENV.BASE_HTTP || 'http://localhost:4000';
const BASE_WS = __ENV.BASE_WS || 'ws://localhost:4000';

const fanoutTrend = new Trend('ball_fanout_ms');
const seqGaps = new Counter('seq_gaps');
const reconnectMissedRecovered = new Counter('reconnect_recovered');

export const options = {
  vus: 50,
  duration: '25s',
  thresholds: {
    ball_fanout_ms: ['p(95)<1000'],
    seq_gaps: ['count==0'],
    reconnect_recovered: ['count>=0'],
  },
};

export default function () {
  const health = http.get(`${BASE_HTTP}/api/health`);
  check(health, { 'health 200': (r) => r.status === 200 });

  let lastSeq = 0;
  const connectedAt = Date.now();

  const res = ws.connect(`${BASE_WS}/ws?matchId=demo&since=0`, {}, function (socket) {
    socket.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (msg && msg.type === 'ball') {
        if (lastSeq > 0 && msg.seq !== lastSeq + 1) {
          seqGaps.add(1);
        }
        lastSeq = msg.seq;

        // Measure live fan-out latency across all 50 VUs (skip pre-connect replayed balls)
        if (msg.created_at) {
          const createdMs = Date.parse(msg.created_at);
          if (createdMs >= connectedAt - 500) {
            const latency = Date.now() - createdMs;
            if (latency >= 0 && latency < 60000) fanoutTrend.add(latency);
          }
        }
      }
    });
    socket.setTimeout(() => socket.close(), 12000);
  });

  check(res, { 'ws connected 101': (r) => r && r.status === 101 });

  // Reconnect replay verification with since=<lastSeq>
  if (lastSeq > 0) {
    sleep(3);
    const reconn = ws.connect(`${BASE_WS}/ws?matchId=demo&since=${lastSeq}`, {}, (socket) => {
      socket.on('message', (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw);
        } catch {
          return;
        }
        if (msg && msg.type === 'ball' && msg.seq > lastSeq) {
          if (msg.seq !== lastSeq + 1) {
            seqGaps.add(1);
          }
          reconnectMissedRecovered.add(1);
          lastSeq = msg.seq;
        }
      });
      socket.setTimeout(() => socket.close(), 4000);
    });
    check(reconn, { 'ws reconnect 101': (r) => r && r.status === 101 });
  }
}
