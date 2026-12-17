export class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function readJson(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new RequestError(415, '请提交 JSON');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4096) throw new RequestError(413, '请求过大');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {}
  throw new RequestError(400, '参数格式无效');
}

export function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
