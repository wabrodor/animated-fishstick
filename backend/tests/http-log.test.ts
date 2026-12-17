import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { serializeHttpRequest } from '../http-log.js';

describe('HTTP request log privacy', () => {
  it('keeps transport context while omitting URLs, identifiers, and user-controlled headers', () => {
    const req = {
      id: 'synthetic-request-id',
      method: 'GET',
      url: '/api/v1/patients/synthetic-patient-id?search=private-value',
      headers: {
        host: 'localhost',
        authorization: 'Bearer synthetic-secret',
        cookie: 'synthetic-cookie',
        'x-file-name': 'synthetic-patient-name.pdf',
        'content-type': 'application/json',
        'content-length': '12',
        'user-agent': 'synthetic-test-agent',
      },
      remoteAddress: '127.0.0.1',
      remotePort: 12345,
    } as unknown as IncomingMessage & { id: string };

    const serialized = serializeHttpRequest(req);
    const logged = JSON.stringify(serialized);

    expect(serialized).toMatchObject({ id: 'synthetic-request-id', method: 'GET', url: '[REDACTED]' });
    expect(logged).not.toContain('synthetic-patient-id');
    expect(logged).not.toContain('private-value');
    expect(logged).not.toContain('synthetic-secret');
    expect(logged).not.toContain('synthetic-cookie');
    expect(logged).not.toContain('synthetic-patient-name.pdf');
  });
});
