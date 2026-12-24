// Two phones of the family find each other and pass messages (what they say is Together.cs's business).
// At home they meet at the PC that lends the game (tools/Fight.Home). On the internet they meet at public message services, which see only
// scrambled bytes: the key and the meeting place's name come from the family password. As soon as they can they talk straight to each other (WebRTC);
// until then, and wherever a network does not let them, messages keep going by way of the meeting place.
const { family } = await import('./stage.js' + new URL(import.meta.url).search);      // (the same one Program.cs loads, not another)

// Free ones for light use; either will do. every: ms between a fight's messages (measured 2026-12-23: the second drops what comes faster than ten a second)
const SERVICES = [{ at: 'wss://broker.hivemq.com:8884/mqtt', every: 38 }, { at: 'wss://broker.emqx.io:8084/mqtt', every: 110 }];
const STUN = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];      // tells a phone its own address on the internet
const now = () => performance.now();
const random = () => [...crypto.getRandomValues(new Uint8Array(8))].map(x => x.toString(16).padStart(2, '0')).join('');
const utf = new TextEncoder(), plain = new TextDecoder();

let state = 'off', me = '', you = '', host = false, version = '';
let name = '', want = '', hereAt = 0, theirs = '', matchedAt = 0, heardAt = 0, heardAny = false;
let lines = [], timer = 0, awake = null;
let got = [], seen = new Set();
const others = new Map();       // everybody else who is there: id -> { name, same (the same copy of the game), busy, want, at }

// ---------------------------------------------------------------- the meeting place

/// A line to a message service (MQTT 3.1.1, only what is needed of it) or to the PC at home
function line(url, topic, every) {
	const l = { ready: false, shut: false, every, sentAt: 0, waiting: {} }, say = b => { try { if (w.readyState === 1 && w.bufferedAmount < 200000) w.send(b); } catch { } };
	const str = s => { const b = utf.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
	const pack = (head, body) => { const size = []; let n = body.length; do { let d = n & 127; n >>= 7; size.push(n ? d | 128 : d); } while (n); const p = new Uint8Array(1 + size.length + body.length); p[0] = head; p.set(size, 1); p.set(body, 1 + size.length); return p; };
	let w = null, left = new Uint8Array(0), ping = 0;
	const open = () => {
		if (l.shut) return;
		try { w = topic ? new WebSocket(url, 'mqtt') : new WebSocket(url); } catch { setTimeout(open, 3000); return; }
		w.binaryType = 'arraybuffer'; left = new Uint8Array(0);
		w.onopen = () => { if (topic) say(pack(0x10, [...str('MQTT'), 4, 2, 0, 60, ...str('fk' + random())])); else l.ready = true; };
		w.onclose = () => { l.ready = false; clearInterval(ping); if (!l.shut) setTimeout(open, 1500 + Math.random() * 1500); };
		w.onmessage = e => { if (topic) packets(new Uint8Array(e.data)); else if (typeof e.data === 'string') hearAll(utf.encode(e.data), l); };
	};
	const packets = b => {      // one frame can hold several packets, or part of one
		const all = new Uint8Array(left.length + b.length); all.set(left); all.set(b, left.length);
		let at = 0;
		while (all.length - at >= 2) {
			let size = 0, k = 1, more = true;
			for (; more && at + k < all.length && k < 5; k++) { size |= (all[at + k] & 127) << 7 * (k - 1); more = all[at + k] > 127; }
			if (more || at + k + size > all.length) break;
			packet(all[at] >> 4, all.subarray(at + k, at + k + size)); at += k + size;
		}
		left = all.slice(at);
	};
	const packet = (kind, b) => {
		if (kind === 2 && b[1] === 0) { say(pack(0x82, [0, 1, ...str(topic), 0])); clearInterval(ping); ping = setInterval(() => say(new Uint8Array([0xc0, 0])), 25000); }
		else if (kind === 9) l.ready = true;
		else if (kind === 3) hearAll(b.slice(2 + (b[0] << 8 | b[1])), l);
	};
	l.send = b => { if (l.ready) say(topic ? pack(0x30, [...str(topic), ...b]) : plain.decode(b)); };
	l.close = () => { l.shut = true; l.ready = false; clearInterval(ping); try { w?.close(); } catch { } };
	open();
	return l;
}

async function post(kind, data, to = you, on = lines) {
	const f = family();
	let b = utf.encode(JSON.stringify({ i: random(), f: me, t: to, k: kind, d: data }));
	if (f) {
		const iv = crypto.getRandomValues(new Uint8Array(12)), c = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, f.key, b));
		b = new Uint8Array(12 + c.length); b.set(iv); b.set(c, 12);
	}
	for (const l of on) l.send(b);
}

async function hearAll(b, l) {
	try {
		const f = family();
		if (f) b = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.slice(0, 12) }, f.key, b.slice(12)));
		const m = JSON.parse(plain.decode(b));
		if (!lines.includes(l)) return;      // the last bit of a line that is being given up: who left meanwhile would be missed
		if (m.f === me || (m.t && m.t !== me) || seen.has(m.i)) return;
		seen.add(m.i);
		if (seen.size > 2000) seen = new Set([...seen].slice(1000));
		heard(m);
	} catch { }     // somebody else's noise
}

// ---------------------------------------------------------------- who with whom

// Each phone says every second who it is and whom it wants to fight. Two who want each other are a pair, and nobody else is
const clean = s => String(s ?? '').replace(/[\u0000-\u001f|]/g, ' ').trim().slice(0, 16) || 'Somebody';
function here() { hereAt = now(); post('here', { v: version, n: name, b: state === 'on' ? 1 : 0, w: want }, ''); }

function heard(m) {
	if (m.k === 'here') {
		const d = m.d && typeof m.d === 'object' ? m.d : {};
		others.set(m.f, { name: clean(d.n), same: d.v === version, busy: !!d.b, want: d.w, at: now() });
		agree();
	} else if (m.k === 'off') {
		others.delete(m.f);
		if (state === 'on' && m.f === you) gone(); else if (want === m.f) want = '';
	} else if (m.t === me) {
		if (state === 'looking' && want === m.f && m.k !== 'bye') match(m.f);       // (it heard of the match first)
		if (state !== 'on' || m.f !== you) { if (m.k === 'm' || m.k === 'offer') post('bye', '', m.f); }        // it thinks we are a pair: we are not
		else if (m.k === 'bye') { if (heardAny) gone(); else back(); }
		else if (m.k === 'm') take(Uint8Array.from(atob(m.d), c => c.charCodeAt(0)));
		else if (m.k === 'offer' || m.k === 'answer' || m.k === 'ice') signal(m.k, m.d).catch(() => { });
	}
}

function agree() { const o = others.get(want); if (state === 'looking' && o?.same && o.want === me) match(want); }
function back() { hang(); you = want = ''; state = 'looking'; }

function match(who) {
	you = want = who; host = me < who; state = 'on'; theirs = others.get(who)?.name || 'Somebody'; heardAny = false; matchedAt = heardAt = now(); got = [];
	here();
	if (host) direct();
}

function take(b) { heardAny = true; heardAt = now(); got.push(b); if (got.length > 300) got.shift(); }

/// Everybody hears that this one is no longer there (it comes back to the list as a new one); so does a partner who was only asleep, on waking
function gone() { state = 'gone'; close(true); hang(); clearInterval(timer); sleepy(); }
function close(tell) { const was = lines; lines = []; if (tell) post('off', '', '', was); setTimeout(() => was.forEach(l => l.close()), tell ? 600 : 0); }

function look() {       // a few times a second
	const t = now();
	for (const [id, o] of others) if (t - o.at > 6000) others.delete(id);
	const o = others.get(want);
	if (state === 'looking' && want && (!o || o.busy && o.want !== me)) want = '';       // gone, or fighting somebody else
	if (t - hereAt > (state === 'on' ? 2400 : 900)) here();
	if (state === 'looking') return;
	if (!heardAny && t - matchedAt > 9000) back();       // they were gone already
	else if (state === 'on' && t - heardAt > 30000) gone();
	else if (state === 'on' && host && pc && t - triedAt > 6000 && (pc.connectionState === 'failed' || t - heardAt > 3000)) direct();
}

// ---------------------------------------------------------------- straight to each other

let pc = null, talk = null, early = [], triedAt = 0, trying = '';
function hang() { try { talk?.close(); pc?.close(); } catch { } pc = talk = null; early = []; }
function channel(c) { c.binaryType = 'arraybuffer'; talk = c; c.onmessage = e => { if (talk === c) take(new Uint8Array(e.data)); }; }
function begin(id) {
	hang();
	if (!globalThis.RTCPeerConnection) return null;
	trying = id; triedAt = now();
	const p = pc = new RTCPeerConnection({ iceServers: family() ? STUN : [] });
	p.onicecandidate = e => { if (e.candidate && pc === p) post('ice', { id, c: e.candidate.toJSON() }); };
	return p;
}
async function direct() {
	const p = begin(random());
	if (!p) return;
	channel(p.createDataChannel('fight', { ordered: false, maxRetransmits: 0 }));
	await p.setLocalDescription(await p.createOffer());
	post('offer', { id: trying, s: p.localDescription.sdp });
}
async function signal(kind, d) {
	if (kind === 'offer' && !host) {
		const kept = early.filter(c => c.id === d.id), p = begin(d.id);
		if (!p) return;
		p.ondatachannel = e => channel(e.channel);
		await p.setRemoteDescription({ type: 'offer', sdp: d.s });
		await p.setLocalDescription(await p.createAnswer());
		post('answer', { id: d.id, s: p.localDescription.sdp });
		for (const c of [...kept, ...early.splice(0)]) if (c.id === d.id) await p.addIceCandidate(c.c).catch(() => { });
	} else if (kind === 'answer' && host && d.id === trying && pc) {
		await pc.setRemoteDescription({ type: 'answer', sdp: d.s });
		for (const c of early.splice(0)) if (c.id === d.id) await pc.addIceCandidate(c.c).catch(() => { });
	} else if (kind === 'ice') {
		if (pc && pc.remoteDescription && d.id === trying) await pc.addIceCandidate(d.c).catch(() => { }); else early.push(d);
	}
}

// ---------------------------------------------------------------- for Together.cs

async function wakeful() { try { awake = await navigator.wakeLock?.request('screen'); if (state === 'off') sleepy(); } catch { } }     // the screen stays on while waiting
function sleepy() { awake?.release().catch(() => { }); awake = null; }
document.addEventListener('visibilitychange', () => { if (!document.hidden && (state === 'on' || state === 'looking')) wakeful(); });

export function find(v, n) {
	leave();
	version = v; name = clean(n); me = random(); state = 'looking'; want = ''; hereAt = 0; others.clear(); seen = new Set(); got = [];
	const f = family(), home = new URL('together', document.baseURI);
	home.protocol = home.protocol.replace('http', 'ws');
	lines = f ? SERVICES.map(s => line(s.at, 'fk/' + f.place, s.every)) : [line(home.href, '', 12)];
	lookedAt = now();
	timer = setInterval(look, 400);
	wakeful();
}
let lookedAt = 0;

export function leave() {
	close(state !== 'off');
	hang(); clearInterval(timer); got = []; state = 'off'; you = ''; sleepy();
}
addEventListener('pagehide', () => { if (state !== 'off') post('off', '', ''); });

/// Asks somebody for a fight, or says yes to somebody who asks; the same one again takes it back
export function pick(id) { if (state !== 'looking') return; want = want === id ? '' : id; agree(); if (state === 'looking') here(); }

/// Who is there, a line each: id|name|other (another copy of the game), busy, asks (wants to fight us), asked (by us) or free
export function lobby() {
	const names = {};
	return [...others].map(([id, o]) => {
		const n = names[o.name] = (names[o.name] || 0) + 1;
		return `${id}|${o.name}${n > 1 ? ' ' + n : ''}|${!o.same ? 'other' : o.want === me && !o.busy ? 'asks' : o.busy ? 'busy' : want === id ? 'asked' : 'free'}`;
	}).join('\n');
}

const straight = () => talk?.readyState === 'open';
export function status() {
	if (state === 'looking') return !lines.some(l => l.ready) && now() - lookedAt > 6000 ? 'looking|trouble' : 'looking';
	return state === 'on' ? `on|${host ? 'host' : 'guest'}|${straight() ? 'direct' : 'relay'}|${Math.round(now() - heardAt)}|${theirs}` : state;
}

export function send(bytes) {
	if (state !== 'on') return;
	const b = new Uint8Array(bytes);
	if (straight()) {
		try { if (talk.bufferedAmount < 20000) talk.send(b); } catch { }
		if (now() - heardAt < 1500) return;      // else by the other way too, until something is heard again
	}
	for (const l of lines) {
		l.waiting[b[0]] = b;                 // each message says all that matters, so only the newest of a kind has to go
		if (!l.ready || now() - l.sentAt < l.every) continue;      // it goes with one of the next: there is one every frame
		l.sentAt = now();
		for (const k in l.waiting) post('m', btoa(String.fromCharCode(...l.waiting[k])), you, [l]);
		l.waiting = {};
	}
}
export const hear = () => got.length ? got.shift() : null;
globalThis.fkt = { status, relayOnly() { hang(); triedAt = now() + 1e9; } };       // for the tests
