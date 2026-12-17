import type { IncomingMessage } from 'node:http';

type RequestWithId = IncomingMessage & { id?: string | number };
type SerializedRequest = {
  id?: string | number;
  method?: string;
  headers?: IncomingMessage['headers'];
  remoteAddress?: string;
  remotePort?: number;
};

// Access logs should retain transport context without recording URL parameters,
// resource IDs, request headers such as X-File-Name, or request bodies.
export function serializeHttpRequest(req: RequestWithId) {
  // pino-http wraps custom serializers and passes its standard serialized
  // request shape here, rather than the original IncomingMessage.
  const serialized = req as unknown as SerializedRequest;
  return {
    id: serialized.id,
    method: serialized.method,
    url: '[REDACTED]',
    headers: {
      host: serialized.headers?.host,
      'user-agent': serialized.headers?.['user-agent'],
      'content-type': serialized.headers?.['content-type'],
      'content-length': serialized.headers?.['content-length'],
    },
    remoteAddress: serialized.remoteAddress,
    remotePort: serialized.remotePort,
  };
}
