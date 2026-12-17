'use strict';
/* =====================================================================
   SENSIDOSE — LISTENING PARTY server (Cloudflare Worker + Durable
   Object), modeled on sea-snake-live. This file is only the shell:
   sockets in, JSON strings out. All protocol logic lives in party.js.

   Routes:
     GET /               → tiny status page (text)
     GET /health         → { ok:true, service:"sensidose-live" }
     GET /party/<CODE>   → WebSocket upgrade into the party named CODE
     GET /ws?party=<CODE>→ same room, query-string form

   One Durable Object per party code. Room state (roster, host seat,
   last known playback state) lives in the object; empty rooms idle.
   ===================================================================== */
import { Party } from './party.js';

export class PartyRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.party = new Party();
    this.sockets = new Map();   /* peerId -> WebSocket */
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('SensiDose party room — connect a WebSocket here.', { status: 426 });
    }
    const pair = new WebSocketPair();
    const client = pair[0], server = pair[1];
    server.accept();

    const id = this.party.addPeer((raw) => {
      try { server.send(raw); } catch (e) { /* socket closing */ }
    });
    this.sockets.set(id, server);

    server.addEventListener('message', (event) => {
      let m;
      try { m = JSON.parse(event.data); } catch (e) { return; }
      try { this.party.handleMessage(id, m); } catch (e) { /* never let one bad message kill the room */ }
    });

    let dropped = false;
    const drop = () => {
      if (dropped) return;
      dropped = true;
      this.sockets.delete(id);
      this.party.removePeer(id);
    };
    server.addEventListener('close', drop);
    server.addEventListener('error', drop);

    return new Response(null, { status: 101, webSocket: client });
  }
}

function partyCode(raw) {
  if (!raw) return null;
  const code = String(raw).toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
  return code || null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/health') {
      return Response.json({ ok: true, service: 'sensidose-live' });
    }
    if (url.pathname === '/') {
      return new Response('sensidose-live — SensiDose listening party server. Connect a WebSocket at /party/<CODE>.', {
        headers: { 'content-type': 'text/plain' }
      });
    }

    let code = null;
    const match = url.pathname.match(/^\/party\/([^/]+)\/?$/);
    if (match) code = partyCode(match[1]);
    else if (url.pathname === '/ws') code = partyCode(url.searchParams.get('party'));

    if (code) {
      const stub = env.PARTY_ROOM.get(env.PARTY_ROOM.idFromName(code));
      return stub.fetch(request);
    }

    return new Response('not found', { status: 404 });
  }
};
