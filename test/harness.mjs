'use strict';
/* Local protocol test for the SensiDose party core (src/party.js).
   Runs in plain Node — no Cloudflare anything. Fake peers collect the
   JSON strings the Party would send them; we assert the exact message
   flow the web client is built against.
   Run:  node test/harness.mjs     (or: npm test)                     */
import { Party } from '../src/party.js';

let failures = 0;
function check(label, cond) {
  if (cond) { console.log('  ok  ' + label); }
  else { failures++; console.log('  FAIL ' + label); }
}
function eq(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

let clock = 1000;
const party = new Party(() => clock);

function connect() {
  const inbox = [];
  const id = party.addPeer((raw) => inbox.push(JSON.parse(raw)));
  return { id, inbox };
}
const ofType = (peer, t) => peer.inbox.filter((m) => m.t === t);
const lastOf = (peer, t) => ofType(peer, t).slice(-1)[0];

console.log('— join, presence, joined —');
const host = connect();
const g1 = connect();
party.handleMessage(host.id, { t: 'join', name: 'Rich', host: true });
party.handleMessage(g1.id, { t: 'join', name: 'Maya' });
check('host got a joined announcement for the guest', ofType(host, 'joined').some((m) => m.name === 'Maya'));
check('joiner is not told they joined themselves', !ofType(g1, 'joined').some((m) => m.name === 'Maya'));
check('presence lists host with host:true', eq(lastOf(g1, 'presence'), { t: 'presence', users: [{ name: 'Rich', host: true }, { name: 'Maya', host: false }] }));
const g2 = connect();
party.handleMessage(g2.id, { t: 'join', name: 'Jay' });
check('existing guests got joined for Jay', ofType(g1, 'joined').some((m) => m.name === 'Jay'));
check('host got joined for Jay', ofType(host, 'joined').some((m) => m.name === 'Jay'));
check('presence now lists 3 users', lastOf(g2, 'presence').users.length === 3);

console.log('— second host claim is refused —');
const g3 = connect();
party.handleMessage(g3.id, { t: 'join', name: 'FakeHost', host: true });
check('second host:true stays a guest', lastOf(g3, 'presence').users.find((u) => u.name === 'FakeHost').host === false);
party.removePeer(g3.id);

console.log('— host state broadcasts, guest state is ignored —');
host.inbox.length = 0; g1.inbox.length = 0; g2.inbox.length = 0;
party.handleMessage(host.id, { t: 'state', index: 3, playing: true, time: 42.5, trackId: 'abc123' });
const st = lastOf(g1, 'state');
check('guest received host state', !!st);
check('state fields relayed exactly', st && st.index === 3 && st.playing === true && st.time === 42.5 && st.trackId === 'abc123');
check('state carries serverTs from the server clock', st && st.serverTs === 1000);
check('host does not get its own state echoed', ofType(host, 'state').length === 0);
party.handleMessage(g1.id, { t: 'state', index: 9, playing: false, time: 1, trackId: 'nope' });
check('guest state ignored (no broadcast)', ofType(g2, 'state').length === 1 && lastOf(g2, 'state').index === 3);

console.log('— request-state relays through the host —');
host.inbox.length = 0; g1.inbox.length = 0;
party.handleMessage(g1.id, { t: 'request-state' });
check('host received need-state', ofType(host, 'need-state').length === 1);
clock = 2000;
party.handleMessage(host.id, { t: 'state', index: 3, playing: true, time: 47.5, trackId: 'abc123' });
check('host answer reached the requester with fresh serverTs', lastOf(g1, 'state').time === 47.5 && lastOf(g1, 'state').serverTs === 2000);

console.log('— late joiner catches up instantly —');
const g4 = connect();
party.handleMessage(g4.id, { t: 'join', name: 'Late' });
check('late joiner got cached state on join', !!lastOf(g4, 'state') && lastOf(g4, 'state').trackId === 'abc123');
party.removePeer(g4.id);

console.log('— leave, left, host seat re-opens —');
party.removePeer(g1.id);
check('remaining peers got left for Maya', ofType(g2, 'left').some((m) => m.name === 'Maya'));
party.removePeer(host.id);
check('remaining peers got left for Rich', ofType(g2, 'left').some((m) => m.name === 'Rich'));
check('presence after host left shows no host', lastOf(g2, 'presence').users.every((u) => u.host === false));
g2.inbox.length = 0;
party.handleMessage(g2.id, { t: 'request-state' });
check('request-state with no host answers from cache', !!lastOf(g2, 'state') && lastOf(g2, 'state').trackId === 'abc123');
const host2 = connect();
party.handleMessage(host2.id, { t: 'join', name: 'Rich', host: true });
check('reconnected host re-claims the seat', lastOf(host2, 'presence').users.find((u) => u.name === 'Rich').host === true);
host2.inbox.length = 0; g2.inbox.length = 0;
party.handleMessage(host2.id, { t: 'state', index: 0, playing: true, time: 0, trackId: 'xyz' });
check('new host drives the room', !!lastOf(g2, 'state') && lastOf(g2, 'state').trackId === 'xyz');

console.log('— junk in, nothing breaks —');
party.handleMessage(host2.id, { t: 'bogus' });
party.handleMessage(host2.id, null);
party.handleMessage('nobody', { t: 'join', name: 'Ghost' });
const stray = connect();
party.handleMessage(stray.id, { t: 'state', index: 1, playing: true, time: 1, trackId: 'early' });
check('state before join is ignored', ofType(g2, 'state').filter((m) => m.trackId === 'early').length === 0);
party.removePeer(stray.id);
check('unjoined disconnect broadcasts nothing', ofType(g2, 'left').length === 0);

console.log(failures === 0 ? '\nALL CHECKS PASSED' : '\n' + failures + ' CHECK(S) FAILED');
process.exit(failures === 0 ? 0 : 1);
