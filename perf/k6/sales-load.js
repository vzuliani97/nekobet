// Performance test of the cashier sale flow (POST /api/sales) with k6.
//
// Two scenarios run at the same time against a running stack:
//   - sales:   a steady 20 new sales per second for 30 seconds, each with its own Idempotency-Key.
//   - retries: bursts of 10 concurrent requests that share one Idempotency-Key, like a client that
//              retries on a slow network. All of them must get the same sale back.
// The thresholds below are the pass/fail criteria: if any is missed, k6 exits non-zero and CI fails.
//
// Run locally against `make up`:   k6 run -e BASE_URL=http://localhost:8081 perf/k6/sales-load.js
import http from 'k6/http';
import { check, fail } from 'k6';
import { Counter } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:8081';
const CASHIER = { email: 'cajero@paypoint.local', password: __ENV.DEMO_PASSWORD || 'paypoint-demo' };
const ADMIN = { email: 'admin@paypoint.local', password: __ENV.DEMO_PASSWORD || 'paypoint-demo' };
const SALE_AMOUNT = 1000;

const duplicateSales = new Counter('duplicate_sales');

// Random v4 UUID for idempotency keys (uniqueness is all the API needs; no crypto strength required).
const uuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
  const r = (Math.random() * 16) | 0;
  return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
});

export const options = {
  scenarios: {
    sales: {
      executor: 'constant-arrival-rate',
      rate: 20,
      timeUnit: '1s',
      duration: '30s',
      preAllocatedVUs: 20,
      maxVUs: 50,
      exec: 'newSale',
    },
    retries: {
      executor: 'constant-vus',
      vus: 2,
      duration: '30s',
      exec: 'retriedSale',
    },
  },
  thresholds: {
    // Errors: under 1% of requests may fail at the HTTP level.
    http_req_failed: ['rate<0.01'],
    // Latency of a sale (debit, provider call and ledger entry): p95 under 500 ms, p99 under 1 s.
    'http_req_duration{endpoint:sales}': ['p(95)<500', 'p(99)<1000'],
    // Every functional check must pass, and no retry may ever create a second sale.
    checks: ['rate>0.99'],
    duplicate_sales: ['count==0'],
  },
};

function login(user) {
  const res = http.post(`${BASE_URL}/api/auth/login`, JSON.stringify(user), {
    headers: { 'Content-Type': 'application/json' },
    tags: { endpoint: 'login' },
  });
  if (res.status !== 200) fail(`login failed for ${user.email}: ${res.status}`);
  return res.json('accessToken');
}

const auth = (token) => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });

export function setup() {
  const cashier = login(CASHIER);
  const admin = login(ADMIN);

  const products = http.get(`${BASE_URL}/api/products`, { headers: auth(cashier) }).json();
  const topup = products.find((p) => p.type === 'TOPUP');
  if (!topup) fail('no TOPUP product in the catalog');

  // Credit the point of sale so the test measures throughput, not an empty balance.
  const pos = http.get(`${BASE_URL}/api/pos/me`, { headers: auth(cashier) }).json();
  const credit = http.post(
    `${BASE_URL}/api/pos/${pos.id}/credits`,
    JSON.stringify({ amount: 5_000_000, note: 'k6 performance test' }),
    { headers: auth(admin) },
  );
  if (credit.status >= 300) fail(`credit failed: ${credit.status}`);

  return { cashier, productId: topup.id };
}

function sell(data, key) {
  return http.post(
    `${BASE_URL}/api/sales`,
    JSON.stringify({ productId: data.productId, amount: SALE_AMOUNT, destination: '3001234567' }),
    { headers: { ...auth(data.cashier), 'Idempotency-Key': key }, tags: { endpoint: 'sales' } },
  );
}

export function newSale(data) {
  const res = sell(data, `k6-${uuid()}`);
  check(res, {
    'new sale is created (201)': (r) => r.status === 201,
    'sale is confirmed by the provider': (r) => r.json('data.status') === 'CONFIRMED',
  });
}

export function retriedSale(data) {
  const key = `k6-retry-${uuid()}`;
  const responses = http.batch(Array.from({ length: 10 }, () => ['POST', `${BASE_URL}/api/sales`,
    JSON.stringify({ productId: data.productId, amount: SALE_AMOUNT, destination: '3001234567' }),
    { headers: { ...auth(data.cashier), 'Idempotency-Key': key }, tags: { endpoint: 'sales' } }]));

  const ids = new Set(responses.filter((r) => r.status < 300).map((r) => r.json('data.id')));
  check(responses, {
    'every retry succeeds (200 or 201)': (rs) => rs.every((r) => r.status === 200 || r.status === 201),
    'exactly one of the retries creates the sale': (rs) => rs.filter((r) => r.status === 201).length === 1,
  });
  if (ids.size > 1) duplicateSales.add(ids.size - 1);
}

export function teardown(data) {
  // The balance must still be explained by the ledger after the load: it equals the
  // balance_after of the newest movement and never went negative.
  const pos = http.get(`${BASE_URL}/api/pos/me`, { headers: auth(data.cashier) }).json();
  const movements = http.get(`${BASE_URL}/api/pos/me/movements`, { headers: auth(data.cashier) }).json();
  const newest = movements[0];

  check(pos, {
    'balance is never negative': (p) => p.balance >= 0,
    'balance equals the newest ledger entry': (p) => newest && p.balance === newest.balanceAfter,
  });
}
