'use strict';
/* =====================================================================
   SENSIDOSE — LISTENING PARTY core logic (no Cloudflare APIs here).
   src/index.js is only the shell (WebSocketPair in, JSON strings out);
   this class is the whole protocol, so test/harness.mjs can drive it
   in plain Node with fake send callbacks — same split as sea-snake's
   arena.js / index.js.

   Protocol (JSON messages, short "t" tag):
     client → server
       { t:"join", name, host?:true }        announce yourself; host:true
                                             claims the host seat if free
       { t:"state", index, playing, time, trackId }
                                             HOST ONLY — anyone else's
                                             state is ignored
       { t:"request-state" }                 ask for the current state
     server → clients
       { t:"presence", users:[{name, host}] }  full roster, on any change
       { t:"state", index, playing, time, trackId, serverTs }
                                             host state, broadcast on
                                             change + in reply to
                                             request-state
       { t:"joined", name }                  someone walked in
       { t:"left", name }                    someone walked out
       { t:"need-state" }                    server → host only: a guest
                                             asked, please send state

   Rules: one host per room (the host seat can be re-claimed after the
   host leaves — V1 has no automatic host migration). The last known
   host state is kept so late joiners and request-state can be answered
   even between host updates. Empty rooms just idle.
   ===================================================================== */

export class Party {
  constructor(now) {
    this.now = typeof now === 'function' ? now : Date.now;
    this.peers = new Map();   /* id -> { send, name, host, joined } */
    this.hostId = null;
    this.lastState = null;    /* { index, playing, time, trackId } */
    this.nextId = 1;
  }

  addPeer(send) {
    const id = 'p' + (this.nextId++);
    this.peers.set(id, { send, name: 'Guest', host: false, joined: false });
    return id;
  }

  removePeer(id) {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    if (!peer.joined) return;
    if (this.hostId === id) this.hostId = null;   /* seat opens; no migration */
    this.broadcast({ t: 'left', name: peer.name });
    this.broadcastPresence();
  }

  roster() {
    const users = [];
    for (const p of this.peers.values()) {
      if (p.joined) users.push({ name: p.name, host: p.host });
    }
    return users;
  }

  sendTo(peer, obj) {
    try { peer.send(JSON.stringify(obj)); } catch (e) { /* socket gone */ }
  }

  broadcast(obj, exceptId) {
    const raw = JSON.stringify(obj);
    for (const [pid, p] of this.peers) {
      if (pid === exceptId || !p.joined) continue;
      try { p.send(raw); } catch (e) { /* socket gone */ }
    }
  }

  broadcastPresence() {
    this.broadcast({ t: 'presence', users: this.roster() });
  }

  stateMessage() {
    if (!this.lastState) return null;
    return {
      t: 'state',
      index: this.lastState.index,
      playing: this.lastState.playing,
      time: this.lastState.time,
      trackId: this.lastState.trackId,
      serverTs: this.now()
    };
  }

  handleMessage(id, m) {
    const peer = this.peers.get(id);
    if (!peer || !m || typeof m.t !== 'string') return;

    if (m.t === 'join') {
      const wasJoined = peer.joined;
      peer.name = String(m.name || 'Guest').slice(0, 24) || 'Guest';
      peer.joined = true;
      /* Claim the host seat only if it is free. A second host:true
         while a host is present is just a guest. A repeat join with
         host:true after the seat opened (reconnect) re-claims it. */
      if (m.host === true && this.hostId === null) {
        this.hostId = id;
        peer.host = true;
      } else if (this.hostId === id) {
        peer.host = true;
      }
      if (!wasJoined) this.broadcast({ t: 'joined', name: peer.name }, id);
      this.broadcastPresence();
      /* Late joiner catch-up: hand them the last known state at once. */
      const s = this.stateMessage();
      if (s && this.hostId !== id) this.sendTo(peer, s);
      return;
    }

    if (!peer.joined) return;   /* everything else requires a join first */

    if (m.t === 'state') {
      if (id !== this.hostId) return;   /* only the host drives playback */
      this.lastState = {
        index: m.index | 0,
        playing: !!m.playing,
        time: Number(m.time) || 0,
        trackId: String(m.trackId || '')
      };
      const out = this.stateMessage();
      if (out) this.broadcast(out, id);
      return;
    }

    if (m.t === 'request-state') {
      if (id === this.hostId) return;   /* the host IS the state */
      const host = this.hostId !== null ? this.peers.get(this.hostId) : null;
      if (host) {
        /* Ask the host for a fresh state; its next state message is
           broadcast to everyone, which answers the requester too. */
        this.sendTo(host, { t: 'need-state' });
      } else {
        /* No host connected — answer from the last known state. */
        const s = this.stateMessage();
        if (s) this.sendTo(peer, s);
      }
      return;
    }
    /* unknown message types are ignored */
  }
}
