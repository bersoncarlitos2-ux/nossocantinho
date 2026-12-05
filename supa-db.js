/* Ligação do Nosso Cantinho ao Supabase.
   Imita só o que o app precisa: ref, child, set, update, push, once, on, transaction.
   Os dados ficam numa única linha por casal (código do casal) e o app atualiza a cada 3 segundos. */
(function () {
  var cfg = null, offset = 0, offsetReady = null;
  var cache = {};       // room -> dados mais recentes
  var listeners = [];   // {room, path, cb, errcb, last, started}
  var timer = null, polling = false, pending = false;
  var POLL_MS = 3000;

  function rpc(fn, args) {
    return fetch(cfg.url + '/rest/v1/rpc/' + fn, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': cfg.key, 'Authorization': 'Bearer ' + cfg.key },
      body: JSON.stringify(args || {})
    }).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.text().then(function (t) { return t ? JSON.parse(t) : null; });
    });
  }

  function split(p) { return String(p || '').split('/').filter(function (x) { return x !== ''; }); }
  function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
  function getAt(data, path) {
    var cur = data;
    for (var i = 0; i < path.length; i++) {
      if (cur == null || typeof cur !== 'object') return null;
      cur = cur[path[i]];
    }
    return cur === undefined ? null : cur;
  }
  function snapOf(v) {
    if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0) v = null;
    var val = clone(v === undefined ? null : v);
    return { val: function () { return clone(val); }, exists: function () { return val !== null; } };
  }

  var SV = { TIMESTAMP: { '.sv': 'timestamp' } };
  function resolveSV(v) {
    if (v && typeof v === 'object') {
      if (v['.sv'] === 'timestamp') return Date.now() + offset;
      var out = Array.isArray(v) ? [] : {};
      Object.keys(v).forEach(function (k) { out[k] = resolveSV(v[k]); });
      return out;
    }
    return v === undefined ? null : v;
  }

  function ready() {
    if (!offsetReady) {
      offsetReady = rpc('nc_now').then(function (t) { offset = Number(t) - Date.now(); }).catch(function () { offset = 0; });
    }
    return offsetReady;
  }

  var lastKey = '';
  function newKey() {
    var t = (Date.now() + offset).toString(36);
    while (t.length < 9) t = '0' + t;
    var r = Math.random().toString(36).slice(2, 6);
    while (r.length < 4) r += '0';
    var k = '-' + t + r;
    if (k <= lastKey) k = lastKey.slice(0, -1) + String.fromCharCode(lastKey.charCodeAt(lastKey.length - 1) + 1);
    lastKey = k; return k;
  }

  /* ---------- atualização periódica ---------- */
  function rooms() {
    var seen = {}, out = [];
    listeners.forEach(function (l) { if (!seen[l.room]) { seen[l.room] = 1; out.push(l.room); } });
    return out;
  }
  function dispatch(room) {
    listeners.forEach(function (l) {
      if (l.room !== room) return;
      var s = JSON.stringify(getAt(cache[room], l.path));
      if (!l.started || s !== l.last) {
        l.started = true; l.last = s;
        try { l.cb(snapOf(getAt(cache[room], l.path))); } catch (e) { if (window.console) console.error(e); }
      }
    });
  }
  function poll() {
    if (polling) { pending = true; return Promise.resolve(); }
    var rs = rooms();
    if (!rs.length) return Promise.resolve();
    polling = true;
    return Promise.all(rs.map(function (room) {
      return rpc('nc_get', { p_room: room }).then(function (data) {
        cache[room] = data || {};
        dispatch(room);
      }).catch(function (e) {
        // só avisa se ainda nunca conseguiu ler; depois disso ignora falhas (sem internet)
        listeners.forEach(function (l) {
          if (l.room === room && !l.started && l.errcb) { l.started = true; try { l.errcb(e); } catch (x) {} }
        });
      });
    })).then(function () {
      polling = false;
      if (pending) { pending = false; poll(); }
    });
  }
  function startTimer() {
    if (timer) return;
    timer = setInterval(function () { if (!document.hidden) poll(); }, POLL_MS);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) poll(); });
    window.addEventListener('online', poll);
  }
  function setPollMs(ms) {
    if (ms === POLL_MS) return;
    POLL_MS = ms;
    if (timer) { clearInterval(timer); timer = null; startTimerOnly(); }
  }
  function startTimerOnly() { timer = setInterval(function () { if (!document.hidden) poll(); }, POLL_MS); }

  /* ---------- referência ---------- */
  function Ref(room, path) { this.room = room; this.path = path; this.key = path.length ? path[path.length - 1] : null; }
  Ref.prototype.child = function (p) { return new Ref(this.room, this.path.concat(split(p))); };
  Ref.prototype.set = function (v) {
    var self = this;
    return ready().then(function () {
      return rpc('nc_set', { p_room: self.room, p_path: self.path, p_val: resolveSV(v) });
    }).then(function () { poll(); });
  };
  Ref.prototype.update = function (obj) {
    var self = this, plain = {}, deep = [];
    Object.keys(obj || {}).forEach(function (k) {
      if (k.indexOf('/') >= 0) deep.push(k); else plain[k] = obj[k];
    });
    return ready().then(function () {
      var jobs = [];
      if (Object.keys(plain).length) jobs.push(rpc('nc_update', { p_room: self.room, p_path: self.path, p_patch: resolveSV(plain) }));
      deep.forEach(function (k) { jobs.push(rpc('nc_set', { p_room: self.room, p_path: self.path.concat(split(k)), p_val: resolveSV(obj[k]) })); });
      return Promise.all(jobs);
    }).then(function () { poll(); });
  };
  Ref.prototype.remove = function () { return this.set(null); };
  Ref.prototype.push = function (v) {
    var r = this.child(newKey());
    if (v !== undefined) r.set(v);
    return r;
  };
  Ref.prototype.once = function () {
    var self = this;
    return rpc('nc_get', { p_room: self.room }).then(function (data) {
      cache[self.room] = data || {};
      return snapOf(getAt(cache[self.room], self.path));
    });
  };
  Ref.prototype.on = function (ev, cb, errcb) {
    if (ev !== 'value') return;
    listeners.push({ room: this.room, path: this.path, cb: cb, errcb: errcb, last: null, started: false });
    startTimer();
    poll();
  };
  Ref.prototype.transaction = function (fn, done) {
    var self = this;
    return ready().then(function () { return rpc('nc_get', { p_room: self.room }); }).then(function (data) {
      var cur = getAt(data || {}, self.path);
      var res = fn(clone(cur));
      if (res === undefined) { if (done) done(null, false, snapOf(cur)); return; }
      return rpc('nc_set', { p_room: self.room, p_path: self.path, p_val: resolveSV(res) }).then(function () {
        poll();
        if (done) done(null, true, snapOf(res));
      });
    }).catch(function (e) { try { console.error('NC transaction', e && e.stack || e); } catch (x) {} if (done) done(e, false, snapOf(null)); });
  };

  window.NC_DB = {
    SV: SV,
    setPollMs: setPollMs,
    refresh: function () { return poll(); },
    init: function (c) { cfg = c; ready(); },
    ref: function (p) {
      var parts = split(p);               // 'rooms/<codigo>'
      return new Ref(parts[1] || '', parts.slice(2));
    }
  };
})();
