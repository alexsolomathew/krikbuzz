import ws from 'k6/ws';
import http from 'k6/http';
import { check } from 'k6';

const BASE_HTTP = __ENV.BASE_HTTP || 'http://localhost:4000';
const BASE_WS = __ENV.BASE_WS || 'ws://localhost:4000';

export const options = {
  stages: [
    { duration: '15s', target: 100 },
    { duration: '20s', target: 500 },
    { duration: '20s', target: 1000 },
    { duration: '10s', target: 0 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.05'],
  },
};

export default function () {
  const m = http.get(`${BASE_HTTP}/api/matches`);
  check(m, { 'matches ok': (r) => r.status === 200 });

  const res = ws.connect(`${BASE_WS}/ws?matchId=demo&since=0`, {}, (socket) => {
    socket.setTimeout(() => socket.close(), 10000);
  });
  check(res, { 'ws connected 101': (r) => r && r.status === 101 });
}
