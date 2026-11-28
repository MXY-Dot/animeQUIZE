// Минимальный MQTT 3.1.1 клиент поверх WebSocket — только то, что нужно игре:
// connect, subscribe, publish (QoS 0), ping. ~3 КБ вместо ~300 КБ у mqtt.js.
// Сообщения идут через публичный брокер, поэтому работают через любую мобильную сеть
// (в отличие от прямого WebRTC, который часто не пробивает NAT операторов).
class MiniMqtt {
  constructor(url, clientId) {
    this.url = url;
    this.clientId = clientId;
    this.onmessage = () => {};
    this.onclose = () => {};
    this.ws = null;
    this.buf = new Uint8Array(0);
    this.pingTimer = null;
    this.packetId = 1;
  }

  static enc = new TextEncoder();
  static dec = new TextDecoder();

  static varint(n) {
    const out = [];
    do {
      let b = n % 128;
      n = Math.floor(n / 128);
      if (n > 0) b |= 128;
      out.push(b);
    } while (n > 0);
    return out;
  }

  static str(s) {
    const b = MiniMqtt.enc.encode(s);
    const out = new Uint8Array(2 + b.length);
    out[0] = b.length >> 8; out[1] = b.length & 255;
    out.set(b, 2);
    return out;
  }

  static concat(...parts) {
    const arrs = parts.map(p => p instanceof Uint8Array ? p : Uint8Array.from(p));
    const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
    let o = 0;
    for (const a of arrs) { out.set(a, o); o += a.length; }
    return out;
  }

  static packet(first, body) {
    return MiniMqtt.concat([first], MiniMqtt.varint(body.length), body);
  }

  connect(timeout = 10000) {
    return new Promise((ok, fail) => {
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        err ? fail(err) : ok();
      };
      const timer = setTimeout(() => { done(new Error('брокер не ответил')); this.close(); }, timeout);
      let ws;
      try { ws = new WebSocket(this.url, 'mqtt'); } catch (e) { return done(e); }
      this.ws = ws;
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => {
        const body = MiniMqtt.concat(MiniMqtt.str('MQTT'), [4, 0x02, 0, 60], MiniMqtt.str(this.clientId));
        ws.send(MiniMqtt.packet(0x10, body)); // CONNECT, clean session, keepalive 60 с
      };
      ws.onmessage = e => this.receive(new Uint8Array(e.data), done);
      ws.onerror = () => done(new Error('нет связи с брокером'));
      ws.onclose = () => {
        clearInterval(this.pingTimer);
        done(new Error('соединение закрыто'));
        if (this.ws === ws) { this.ws = null; this.onclose(); }
      };
    });
  }

  receive(chunk, onConnack) {
    this.buf = MiniMqtt.concat(this.buf, chunk);
    for (;;) {
      if (this.buf.length < 2) return;
      // длина пакета — varint с позиции 1
      let len = 0, mul = 1, i = 1, b;
      do {
        if (i >= this.buf.length) return; // заголовок ещё не пришёл целиком
        b = this.buf[i++];
        len += (b & 127) * mul;
        mul *= 128;
      } while (b & 128);
      if (this.buf.length < i + len) return; // тело ещё не пришло целиком
      const type = this.buf[0] >> 4;
      const flags = this.buf[0] & 15;
      const body = this.buf.subarray(i, i + len);
      this.buf = this.buf.slice(i + len);

      if (type === 2) { // CONNACK
        if (body[1] === 0) {
          this.pingTimer = setInterval(() => this.raw([0xC0, 0]), 25000);
          onConnack();
        } else onConnack(new Error('брокер отклонил подключение (' + body[1] + ')'));
      } else if (type === 3) { // PUBLISH
        const tl = (body[0] << 8) | body[1];
        const topic = MiniMqtt.dec.decode(body.subarray(2, 2 + tl));
        const qos = (flags >> 1) & 3;
        const payload = MiniMqtt.dec.decode(body.subarray(2 + tl + (qos ? 2 : 0)));
        try { this.onmessage(topic, payload); } catch (e) { console.error(e); }
      }
      // SUBACK (9), PINGRESP (13) — ничего делать не нужно
    }
  }

  raw(bytes) {
    if (this.ws?.readyState === 1) this.ws.send(bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes));
  }

  subscribe(topic) {
    const id = this.packetId++;
    this.raw(MiniMqtt.packet(0x82, MiniMqtt.concat([id >> 8, id & 255], MiniMqtt.str(topic), [0])));
  }

  publish(topic, text) {
    if (this.ws?.readyState !== 1) return false;
    this.raw(MiniMqtt.packet(0x30, MiniMqtt.concat(MiniMqtt.str(topic), MiniMqtt.enc.encode(text))));
    return true;
  }

  close() {
    clearInterval(this.pingTimer);
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try { if (ws.readyState === 1) ws.send(Uint8Array.from([0xE0, 0])); } catch {}
      try { ws.close(); } catch {}
    }
  }
}
