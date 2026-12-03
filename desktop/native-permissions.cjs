// Native plugins get audio capture only while hosted by the authenticated ATB
// shell. This grants no desktop IPC, camera capture or arbitrary-origin access.
function nativeAudioPermission({ owner, shell, nativeOrigins, requestingUrl, permission, mediaTypes, mediaType }) {
  if (!owner || !shell || permission !== 'media') return false;
  try { const page=new URL(owner.getURL()),expected=new URL(shell);if(page.origin!==expected.origin||page.pathname!==expected.pathname)return false; } catch { return false; }
  const types = mediaTypes || (mediaType ? [mediaType] : []);
  if (!types.length || types.some(type => type !== 'audio')) return false;
  try { const url = new URL(requestingUrl); return url.protocol === 'https:' && url.hostname === '127.0.0.1' && nativeOrigins.has(url.origin); } catch { return false; }
}
module.exports = { nativeAudioPermission };
