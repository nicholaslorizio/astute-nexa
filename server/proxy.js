'use strict';
// How many proxies sit in front of the server. NEXA_PROXY_HOPS sets it; NEXA_TRUST_PROXY=1 alone means 1,
// except on Render, where Cloudflare and Render's own proxy make 2 (Render sets RENDER=true).
function proxyHops(env = process.env) {
  if (+env.NEXA_PROXY_HOPS > 0) return Math.floor(+env.NEXA_PROXY_HOPS);
  if (env.NEXA_TRUST_PROXY !== '1') return 0;
  return env.RENDER === 'true' ? 2 : 1;
}

module.exports = { proxyHops };
