import http from 'node:http';

let refunds = 0;
const server = http.createServer((request, response) => {
  const isRefund = request.method === 'POST' && /^\/voucher-order\/[1-9]\d*\/refund$/.test(request.url ?? '');
  const index = isRefund ? ++refunds : 0;
  if (isRefund) console.log(`refund_request=${index}`);
  const upstream = http.request({
    hostname: 'dianping-java',
    port: 8081,
    method: request.method,
    path: request.url,
    headers: request.headers,
  }, received => {
    if (index === 2 && received.statusCode === 200) {
      received.resume();
      received.on('end', () => {
        console.log('fault=second_refund_response_dropped_after_java');
        response.destroy();
      });
      received.on('error', () => response.destroy());
      return;
    }
    response.writeHead(received.statusCode ?? 502, received.headers);
    received.pipe(response);
  });
  upstream.on('error', () => {
    if (response.headersSent) response.destroy();
    else { response.writeHead(502); response.end(); }
  });
  request.on('error', () => upstream.destroy());
  request.pipe(upstream);
});
server.listen(8081, '0.0.0.0', () => console.log('fault_proxy_ready'));
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => server.close());
