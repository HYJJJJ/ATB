import {realpath, open} from 'node:fs/promises';
import path from 'node:path';
import {readRaster} from '../companion-feed.js';

// The desktop helper receives only raster data, never direct file access.
export async function readPetLocalImage(source, workspace, signal) {
  signal.throwIfAborted();
  if (typeof source !== 'string' || source.length > 2048 || /[\x00-\x1f]/.test(source) || /^(?:[a-z][\w+.-]*:|[\\/]{2})/i.test(source.replace(/^[a-z]:[\\/]/i, ''))) throw Error('图片路径无效');
  const root = await realpath(workspace), target = await realpath(path.resolve(root, source));
  const relative = path.relative(root, target);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw Error('图片必须位于当前账户工作目录');
  const mime = {'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif'}[path.extname(target).toLowerCase()];
  if (!mime) throw Error('仅支持 PNG、JPEG、WebP、GIF 图片');
  const file = await open(target, 'r');
  try {
    const limit = 2 * 1024 * 1024, stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) throw Error('图片过大或为空（上限2MB）');
    const buffer = Buffer.alloc(Math.min(stat.size + 1, limit + 1));
    let length = 0;
    while (length < buffer.length) {
      signal.throwIfAborted();
      const {bytesRead} = await file.read(buffer, length, buffer.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    signal.throwIfAborted();
    return readRaster(buffer.subarray(0, length), mime);
  } finally { await file.close(); }
}
