#!/usr/bin/env node
import http from 'node:http';

let dropped = false;
const server = http.createServer((request, response) => {
  const upstream = http.request(
    {
      hostname: 'dianping-java',
      port: 8081,
      method: request.method,
      path: request.url,
      headers: request.headers,
    },
    (received) => {
      const chunks = [];
      received.on('data', (chunk) => chunks.push(chunk));
      received.on('end', () => {
        if (
          !dropped &&
          request.method === 'POST' &&
          request.url?.split('?')[0] === '/voucher-order/seckill/202'
        ) {
          dropped = true;
          console.log('fault=drop_after_upstream_response count=1');
          response.destroy();
          return;
        }
        response.writeHead(received.statusCode ?? 502, received.headers);
        response.end(Buffer.concat(chunks));
      });
      received.on('error', () => response.destroy());
    },
  );
  upstream.on('error', () => {
    if (!response.headersSent) response.writeHead(502);
    response.end();
  });
  request.on('error', () => upstream.destroy());
  request.pipe(upstream);
});
server.listen(8081, '0.0.0.0', () => console.log('fault_proxy_ready'));
for (const signal of ['SIGTERM', 'SIGINT'])
  process.once(signal, () => server.close());
