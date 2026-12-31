import { test } from 'node:test';
import assert from 'node:assert';
import { GET } from './route.ts';

test('health route returns 200 with expected JSON', async () => {
  const request = new Request('http://localhost/api/health', {
    headers: {
      'x-request-id': 'test-id',
    },
  });

  const response = await GET(request);

  // Verify status code and headers
  assert.strictEqual(response.status, 200);
  assert.strictEqual(response.headers.get('x-request-id'), 'test-id');

  // Verify response body
  const json = await response.json();
  assert.strictEqual(json.ok, true);
  assert.strictEqual(json.service, 'safeguard-guardian-web');
  assert.strictEqual(json.correlationId, 'test-id');
});
