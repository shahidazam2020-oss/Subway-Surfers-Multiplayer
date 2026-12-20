// Thin WebSocket client: connect with timeout, ping/latency, automatic resume after drops.
export function serverUrl(saved) {
  let u = (saved || window.SERVER_URL || '').trim();
  if (!u) u = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host;
  return u.replace(/^http/, 'ws');
}

export class Net {
  constructor() {
    this.ws = null; this.url = ''; this.rtt = 0; this.session = null; this.status = 'offline';
    this.onmsg = () => {}; this.onstatus = () => {};
    this._pingT = 0; this._retry = 0; this._manual = false;
  }
  _set(s) { this.status = s; this.onstatus(s); }
  open(url) {
    this.url = url; this._manual = false;
    return new Promise((resolve, reject) => {
      this._set('connecting');
      let ws;
      try { ws = new WebSocket(url); } catch (e) { this._set('offline'); return reject(new Error('Invalid server address.')); }
      const timer = setTimeout(() => { ws.close(); reject(new Error('Server did not respond. Check the address and that the server is running.')); }, 7000);
      ws.onopen = () => { clearTimeout(timer); this.ws = ws; this._wire(ws); this._set('online'); resolve(); };
      ws.onerror = () => { clearTimeout(timer); this._set('offline'); reject(new Error(location.protocol === 'https:' && url.startsWith('ws:') ? 'Browsers block insecure ws:// from https pages. Use a wss:// server.' : 'Could not reach the server.')); };
    });
  }
  _wire(ws) {
    ws.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'pong') { this.rtt = Math.round(performance.now() - m.c); return; }
      this.onmsg(m);
    };
    clearInterval(this._pingT);
    this._pingT = setInterval(() => this.send({ t: 'ping', c: performance.now() }), 2000);
    ws.onclose = () => {
      clearInterval(this._pingT);
      if (this._manual) return this._set('offline');
      if (this.session) this._reconnect(); else this._set('offline');
    };
  }
  async _reconnect() {
    this._set('reconnecting');
    const end = Date.now() + 25000;
    while (Date.now() < end && !this._manual) {
      await new Promise((r) => setTimeout(r, 1500));
      try {
        await this.open(this.url);
        this.send({ t: 'resume', code: this.session.code, token: this.session.token });
        return;
      } catch { this._set('reconnecting'); }
    }
    this.session = null; this._set('offline');
    this.onmsg({ t: 'err', msg: 'Connection lost. Could not rejoin the room.', fatal: true });
  }
  send(o) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }
  close() { this._manual = true; this.session = null; clearInterval(this._pingT); try { this.ws?.close(); } catch { /* ignore */ } this._set('offline'); }
}
