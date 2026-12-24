// The parts of the browser version only JavaScript can reach: WebGL, touch, keys, pads, sound and the family's locked files.
// Everything about the fight itself is C# (Game.cs); each frame it hands over one block of numbers, read here by the same places.
const AT = { eye: 16, counts: 20, sway: 24, bones: 36, room: 64 * 12 };
AT.shots = AT.bones + 2 * AT.room; AT.dots = AT.shots + 20; AT.mostDots = 160; AT.hud = AT.dots + AT.mostDots * 8; AT.all = AT.hud + 8;
const $ = id => document.getElementById(id);
const build = new URL(import.meta.url).search;      // a number for every build (Program.cs): the page's own style may be an old one the browser kept
if (build) document.querySelector('link[rel=stylesheet]').href = 'css/app.css' + build;

// ---------------------------------------------------------------- the family's files

let lock = null, keys = null;       // locked files: see tools/Fight.Lock

async function get(name, cache) {
	const file = keys ? await secret(name) : name;
	const r = await fetch('data/' + file, { cache: cache || 'default' });
	if (!r.ok) throw new Error('Could not fetch part of the game (' + r.status + ')');
	const all = await r.arrayBuffer();
	return keys ? crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12) }, keys.key, all.slice(12)) : all;
}

const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
async function secret(name) {
	const n = new TextEncoder().encode(name), all = new Uint8Array(32 + n.length);
	all.set(keys.names); all.set(n, 32);
	return hex(await crypto.subtle.digest('SHA-256', all)).slice(0, 32) + '.bin';
}

async function unlock(bits) {
	keys = { key: await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['decrypt']), names: bits.slice(32, 64) };
	try { await get('index.json'); } catch { keys = null; return false; }
	const from = async what => new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array([...bits, ...new TextEncoder().encode(what)])));
	meeting = { key: await crypto.subtle.importKey('raw', await from('together key'), 'AES-GCM', false, ['encrypt', 'decrypt']), place: hex(await from('together place')).slice(0, 32) };
	return true;
}
let meeting = null;
/// What the family's phones find each other with (together.js); null for the copy at home, which has no lock
export const family = () => meeting;

export async function open(password) {
	const r = await fetch('data/lock.json', { cache: 'no-cache' }).catch(() => null);
	const isLock = r && r.ok && (r.headers.get('content-type') || '').includes('json');
	lock = isLock ? await r.json() : null;
	if (!lock || lock.open) return '';
	if (!globalThis.crypto?.subtle) return 'This page has to be opened with https';
	const kept = localStorage.getItem('fk-key');
	if (password === null || password === undefined) {
		if (!kept) return 'password';
		return await unlock(Uint8Array.from(atob(kept), c => c.charCodeAt(0))) ? '' : 'password';
	}
	const salt = Uint8Array.from(atob(lock.salt), c => c.charCodeAt(0));
	const from = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
	const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: lock.rounds }, from, 512));
	if (!await unlock(bits)) return 'password';
	try { localStorage.setItem('fk-key', btoa(String.fromCharCode(...bits))); } catch { }
	return '';
}

// Who and what is in the game: always asked for anew (a few hundred bytes where nothing has changed), so that people hear of somebody new at once (News.cs)
let known = '';
const now = async () => new TextDecoder().decode(await get('index.json', 'no-cache'));
export const index = async () => known = await now();
export async function newer() { let n; try { n = await now(); } catch { return ''; } if (n === known) return ''; return known = n; }
export async function again() {
	const parts = ['./', 'css/app.css' + build, import.meta.url, new URL('together.js' + build, import.meta.url)];
	try { for (const r of await Promise.all(parts.map(p => fetch(p, { cache: 'reload' })))) { if (!r.ok) return; await r.arrayBuffer(); } } catch { return; }
	location.reload();
	await new Promise(() => { });       // (until the page is gone)
}
export const keep = (name, value) => { try { localStorage.setItem('fk-' + name, value); } catch { } };
export const kept = name => { try { return localStorage.getItem('fk-' + name); } catch { return null; } };

// ---------------------------------------------------------------- WebGL

const canvas = $('stage');
const gl = canvas.getContext('webgl2', { antialias: true, stencil: true, alpha: false, powerPreference: 'high-performance' });
canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); setTimeout(() => location.reload(), 300); });

const LIGHT = `
uniform vec3 uAmbient, uSun, uSunAt, uBack, uBackAt, uEye; uniform bool uPhoto;
vec3 film(vec3 c) {      // Godot's filmic tone mapping, so that both versions show the same colours
	const float A = 0.88, B = 0.60, C = 0.10, D = 0.20, E = 0.01, F = 0.30;
	vec3 t = ((c * (A * c + C * B) + D * E) / (c * (A * c + B) + D * F)) - E / F;
	float w = ((A + C * B) + D * E) / ((A + B) + D * F) - E / F;
	return t / w;
}
vec4 show(vec3 c, float a) { c = clamp(uPhoto ? c : film(c), 0.0, 1.0); return vec4(mix(c * 12.92, 1.055 * pow(max(c, 0.0031308), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)), a); }
`;
const HEAD = '#version 300 es\nprecision highp float;\nprecision highp int;\n';
const BONES = `
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNor; layout(location=2) in float aSway; layout(location=3) in vec2 aUv;
layout(location=4) in uvec4 aBone; layout(location=5) in vec4 aWeight;
uniform highp sampler2D uBones; uniform int uSide; uniform mat4 uView; uniform vec3 uLo, uSize, uSway;
mat3x4 bone(uint b) { int x = int(b) * 3; return mat3x4(texelFetch(uBones, ivec2(x, uSide), 0), texelFetch(uBones, ivec2(x + 1, uSide), 0), texelFetch(uBones, ivec2(x + 2, uSide), 0)); }
mat3x4 skin() { return bone(aBone.x) * aWeight.x + bone(aBone.y) * aWeight.y + bone(aBone.z) * aWeight.z + bone(aBone.w) * aWeight.w; }
`;
const program = (vs, fs) => {
	const p = gl.createProgram();
	for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
		const s = gl.createShader(type);
		gl.shaderSource(s, HEAD + src); gl.compileShader(s);
		if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
		gl.attachShader(p, s);
	}
	gl.linkProgram(p);
	if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
	const u = {};
	for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name] = gl.getUniformLocation(p, a.name); }
	return { p, u };
};

const people = program(BONES + `
uniform vec2 uULo, uUSize; out vec3 vNor, vAt; out vec2 vUv;
void main() { mat3x4 m = skin(); vAt = vec4(uLo + aPos * uSize, 1.0) * m + uSway * aSway; vNor = vec4(aNor, 0.0) * m; vUv = uULo + aUv * uUSize; gl_Position = uView * vec4(vAt, 1.0); }`,
	LIGHT + `
in vec3 vNor, vAt; in vec2 vUv; uniform sampler2D uTex; out vec4 o;
vec3 rest;       // the light that is not multiplied by the colour
vec3 lit(vec3 n, vec3 v, vec3 l, vec3 light, vec3 c) {     // toon_light.gdshaderinc
	float ndl = dot(n, l), energy = clamp(dot(light, vec3(0.333)), 0.0, 1.0), soft = 0.12 * mix(4.0, 1.0, energy);
	float on = smoothstep(0.12 - soft, 0.12 + soft, ndl);
	on = mix(clamp(ndl, 0.0, 1.0), on, smoothstep(-0.3, 0.2, dot(l, v)));
	float form = mix(0.6, 1.0, clamp(ndl, 0.0, 1.0)), rim = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 3.0) * smoothstep(-0.2, 0.3, ndl);
	rest += light * (rim * 0.3 * c + smoothstep(0.93, 0.97, dot(n, normalize(l + v))) * on * 0.015);
	return light * mix(vec3(1.0, 0.476, 0.420) * 0.22, vec3(0.8 * form), on);
}
void main() {
	vec3 n = normalize(gl_FrontFacing ? vNor : -vNor), v = normalize(uEye - vAt), c = texture(uTex, vUv).rgb;
	rest = vec3(0.0);
	vec3 l = uAmbient + lit(n, v, uSunAt, uSun, c) + lit(n, v, uBackAt, uBack, c);
	o = show(c * l + rest, 1.0);
}`);
const shadow = program(BONES + `uniform vec3 uSunAt;
void main() { vec3 p = vec4(uLo + aPos * uSize, 1.0) * skin() + uSway * aSway; p -= uSunAt * (max(p.y, 0.0) / uSunAt.y); gl_Position = uView * vec4(p.x, 0.012, p.z, 1.0); }`,
	`out vec4 o; void main() { o = vec4(0.03, 0.04, 0.09, 0.42); }`);
const place_ = program(`
layout(location=0) in vec4 aPos; layout(location=1) in vec3 aNor; layout(location=2) in vec4 aCol; layout(location=3) in vec2 aUv;
uniform mat4 uView, uModel; uniform vec3 uLo, uSize; out vec3 vNor; out vec4 vCol; out vec2 vUv; out float vLit;
void main() { vec3 p = (uModel * vec4(uLo + aPos.xyz * uSize, 1.0)).xyz; vNor = mat3(uModel) * aNor; vCol = vec4(pow(aCol.rgb, vec3(2.2)), aCol.a); vUv = aUv; vLit = aPos.w; gl_Position = uView * vec4(p, 1.0); }`,
	LIGHT + `
in vec3 vNor; in vec4 vCol; in vec2 vUv; in float vLit; uniform sampler2D uTex; uniform bool uHasTex; out vec4 o;
void main() {
	vec3 n = normalize(vNor), c = vCol.rgb; if (uHasTex) c *= texture(uTex, vUv).rgb;
	vec3 l = uAmbient + uSun * max(dot(n, uSunAt), 0.0) + uBack * max(dot(n, uBackAt), 0.0);
	o = show(c * mix(vec3(1.0), l, vLit), vCol.a);
}`);
const sky = program(`out float vY; void main() { vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0); vY = p.y; gl_Position = vec4(p, 0.9999, 1.0); }`,
	LIGHT + `in float vY; uniform vec3 uTop, uLow; out vec4 o; void main() { o = show(mix(uLow, uTop, smoothstep(-0.1, 1.6, vY)), 1.0); }`);
const dots = program(`layout(location=0) in vec4 aAt; layout(location=1) in vec4 aCol; uniform mat4 uView; uniform float uTall; out vec4 vCol;
void main() { gl_Position = uView * vec4(aAt.xyz, 1.0); gl_PointSize = max(1.0, aAt.w * uTall / gl_Position.w); vCol = aCol; }`,
	`in vec4 vCol; out vec4 o; void main() { vec2 p = gl_PointCoord - 0.5; if (dot(p, p) > 0.25) discard; o = vCol; }`);

const boneTex = gl.createTexture();
gl.bindTexture(gl.TEXTURE_2D, boneTex);
gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, 192, 2);
for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
const dotBuf = gl.createBuffer(), dotVao = gl.createVertexArray();
gl.bindVertexArray(dotVao); gl.bindBuffer(gl.ARRAY_BUFFER, dotBuf); gl.bufferData(gl.ARRAY_BUFFER, AT.mostDots * 32, gl.DYNAMIC_DRAW);
gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 32, 0); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 16);
const skyVao = gl.createVertexArray();
gl.bindVertexArray(null);

const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
async function picture(bytes, repeat) {
	const img = await createImageBitmap(new Blob([bytes], { type: 'image/webp' }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
	const t = gl.createTexture();
	gl.bindTexture(gl.TEXTURE_2D, t);
	gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
	gl.generateMipmap(gl.TEXTURE_2D);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
	const wrap = repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
	if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 4);
	img.close();
	return t;
}

/// A .fkm file on the graphics card
async function model(name, skinned) {
	const all = await get(name), size = new DataView(all).getInt32(0, true), base = 4 + size;
	const words = new TextDecoder().decode(new Uint8Array(all, 4, size)), info = JSON.parse(words);
	const parts = await Promise.all(info.meshes.map(async m => {
		const tex = m.picture ? await picture(new Uint8Array(all, base + m.picture[0], m.picture[1]), skinned || m.repeat) : null;
		const vao = gl.createVertexArray(), vb = gl.createBuffer(), ib = gl.createBuffer(), lists = {};
		gl.bindVertexArray(vao);
		gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array(all, base + m.verts, m.count * 24), gl.STATIC_DRAW);
		const a = (i, n, type, norm, at) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, type, norm, 24, at); };
		if (skinned) {
			a(0, 3, gl.UNSIGNED_SHORT, true, 0); a(1, 3, gl.BYTE, true, 8); a(2, 1, gl.UNSIGNED_BYTE, true, 11); a(3, 2, gl.UNSIGNED_SHORT, true, 12); a(5, 4, gl.UNSIGNED_BYTE, true, 20);
			gl.enableVertexAttribArray(4); gl.vertexAttribIPointer(4, 4, gl.UNSIGNED_BYTE, 24, 16);
		} else { a(0, 4, gl.UNSIGNED_SHORT, true, 0); a(1, 3, gl.BYTE, true, 8); a(2, 4, gl.UNSIGNED_BYTE, true, 12); a(3, 2, gl.FLOAT, false, 16); }
		let n = 0;
		for (const k in m.lists) n += m.lists[k][1];
		const ix = new Uint16Array(n);
		let at = 0;
		for (const k in m.lists) { const [from, count] = m.lists[k]; ix.set(new Uint16Array(all.slice(base + from, base + from + count * 2)), at); lists[k] = [at * 2, count]; at += count; }
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ix, gl.STATIC_DRAW);
		gl.bindVertexArray(null);
		return { vao, vb, ib, tex, lists, lo: m.lo, size: m.size, ulo: m.ulo, usize: m.usize, repeat: m.repeat };
	}));
	return { words, info, parts };
}
function drop(m) { for (const p of m?.parts || []) { gl.deleteVertexArray(p.vao); gl.deleteBuffer(p.vb); gl.deleteBuffer(p.ib); if (p.tex) gl.deleteTexture(p.tex); } }

const sides = [{ on: {}, cover: '' }, { on: {}, cover: '' }], things = [null, null];
let scene = null;

export async function wear(side, slot, file) {
	const m = file ? await model(file, true) : null;
	drop(sides[side].on[slot]);
	sides[side].on[slot] = m;
	return m ? m.words : '';
}
export function cover(side, outfit) { sides[side].cover = outfit; }
export async function place(file) { const m = await model(file + '.fkm', false); drop(scene); scene = m; }
export async function thing(side, file) { const m = await model(file, false); drop(things[side]); things[side] = m; }

const floats = new Float32Array(AT.all), raw = new Uint8Array(floats.buffer);
const ONE = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), turned = new Float32Array(ONE);

function light(g) {
	const s = scene.info, u = g.u;
	gl.uniform3fv(u.uAmbient, s.ambient); gl.uniform3fv(u.uSun, s.sun); gl.uniform3fv(u.uSunAt, s.sunAt); gl.uniform3fv(u.uBack, s.back); gl.uniform3fv(u.uBackAt, s.backAt);
	gl.uniform1i(u.uPhoto, s.photo ? 1 : 0);
	if (u.uEye) gl.uniform3f(u.uEye, floats[AT.eye], floats[AT.eye + 1], floats[AT.eye + 2]);
}

function solid(m, at) {
	const u = place_.u;
	gl.uniformMatrix4fv(u.uModel, false, at);
	for (const p of m.parts) {
		gl.uniform3fv(u.uLo, p.lo); gl.uniform3fv(u.uSize, p.size); gl.uniform1i(u.uHasTex, p.tex ? 1 : 0);
		if (p.tex) gl.bindTexture(gl.TEXTURE_2D, p.tex);
		gl.bindVertexArray(p.vao);
		const [from, n] = p.lists[''];
		gl.drawElements(gl.TRIANGLES, n, gl.UNSIGNED_SHORT, from);
	}
}

function bodies(g, view, look) {
	gl.useProgram(g.p);
	gl.uniformMatrix4fv(g.u.uView, false, view); gl.uniform1i(g.u.uBones, 1);
	if (look) { light(g); gl.uniform1i(g.u.uTex, 0); } else gl.uniform3fv(g.u.uSunAt, scene.info.sunAt);
	for (let i = 0; i < 2; i++) {
		gl.uniform1i(g.u.uSide, i);
		for (const slot in sides[i].on) {
			const m = sides[i].on[slot], k = AT.sway + i * 6 + (slot === 'outfit' ? 3 : 0);
			if (!m) continue;
			if (slot === 'hair' || slot === 'outfit' || m.info.loose) gl.uniform3f(g.u.uSway, floats[k], floats[k + 1], floats[k + 2]); else gl.uniform3f(g.u.uSway, 0, 0, 0);
			for (const p of m.parts) {
				const [from, n] = p.lists[sides[i].cover] || p.lists[''] || [0, 0];
				if (!n) continue;
				gl.uniform3fv(g.u.uLo, p.lo); gl.uniform3fv(g.u.uSize, p.size);
				if (look) { gl.uniform2fv(g.u.uULo, p.ulo); gl.uniform2fv(g.u.uUSize, p.usize); gl.bindTexture(gl.TEXTURE_2D, p.tex); }
				gl.bindVertexArray(p.vao);
				gl.drawElements(gl.TRIANGLES, n, gl.UNSIGNED_SHORT, from);
			}
		}
	}
}

// a sharp picture where the phone keeps up, a softer one where it does not
let scale = Math.min(devicePixelRatio || 1, 2), slow = 0, seen = 0;
export const stats = { frame: 0, work: 0, get scale() { return scale; } };
function size() {
	const w = Math.max(1, Math.round(canvas.clientWidth * scale)), h = Math.max(1, Math.round(canvas.clientHeight * scale));
	if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
}

export function draw(memory) {
	memory.copyTo(raw);
	if (!scene) return;
	size();
	const view = floats.subarray(0, 16);
	gl.viewport(0, 0, canvas.width, canvas.height);
	gl.disable(gl.CULL_FACE); gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.disable(gl.BLEND); gl.frontFace(gl.CW);
	gl.clear(gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT | gl.COLOR_BUFFER_BIT);
	gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, boneTex);
	gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 192, 2, gl.RGBA, gl.FLOAT, floats, AT.bones);
	gl.activeTexture(gl.TEXTURE0);

	gl.useProgram(sky.p); gl.depthMask(false); gl.uniform1i(sky.u.uPhoto, 0); gl.uniform3fv(sky.u.uTop, scene.info.skyTop); gl.uniform3fv(sky.u.uLow, scene.info.skyLow);
	gl.bindVertexArray(skyVao); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.depthMask(true);

	gl.useProgram(place_.p); light(place_); gl.uniformMatrix4fv(place_.u.uView, false, view); gl.uniform1i(place_.u.uTex, 0);
	if (scene.info.photo) { gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE); }
	solid(scene, ONE);

	gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE);
	gl.enable(gl.STENCIL_TEST); gl.stencilFunc(gl.EQUAL, 0, 255); gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR); gl.depthMask(false);
	bodies(shadow, view, false);
	gl.disable(gl.STENCIL_TEST); gl.disable(gl.BLEND); gl.depthMask(true);
	bodies(people, view, true);

	const shots = floats[AT.counts], spots = floats[AT.counts + 1];
	if (shots) {
		gl.useProgram(place_.p);
		for (let i = 0; i < shots; i++) {
			const k = AT.shots + i * 5, c = Math.cos(floats[k + 4]), s = Math.sin(floats[k + 4]), m = things[floats[k]];
			turned[0] = c; turned[1] = s; turned[4] = -s; turned[5] = c; turned[12] = floats[k + 1]; turned[13] = floats[k + 2]; turned[14] = floats[k + 3];
			if (m) solid(m, turned);
		}
	}
	if (spots) {
		gl.useProgram(dots.p); gl.uniformMatrix4fv(dots.u.uView, false, view); gl.uniform1f(dots.u.uTall, canvas.height * floats[5] * 0.5);
		gl.bindVertexArray(dotVao); gl.bindBuffer(gl.ARRAY_BUFFER, dotBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, floats, AT.dots, spots * 8);
		gl.drawArrays(gl.POINTS, 0, spots);
	}
	gl.bindVertexArray(null);
	hud();
}

// ---------------------------------------------------------------- words and bars

let shown = {};
function set(id, what, value) {
	const key = id + what, e = $(id);
	if (!e || (shown[key] === value && e._k === key + value)) return;
	shown[key] = value; e._k = key + value;
	if (what === 'text') e.textContent = value; else if (what === 'class') e.className = value; else e.style[what] = value;
}
function hud() {
	if (!$('clock')) return;
	for (let i = 0; i < 2; i++) {
		const k = AT.hud + i * 3, h = floats[k];
		const life = $('life' + i), lag = $('lag' + i), t = `scaleX(${h.toFixed(3)})`, l = `scaleX(${floats[k + 1].toFixed(3)})`, c = h > 0.5 ? 'good' : h > 0.25 ? 'fair' : 'poor';
		if (life._t !== t) { life._t = t; life.style.transform = t; }
		if (life._c !== c) { life._c = c; life.className = c; }
		if (lag._t !== l) { lag._t = l; lag.style.transform = l; }
		set('won' + i + 'a', 'class', floats[k + 2] > 1 ? 'on' : 'off'); set('won' + i + 'b', 'class', floats[k + 2] > 0 ? 'on' : 'off');
	}
	set('clock', 'text', String(floats[AT.hud + 6]));
}

const words = $('words');
let sayTimer = 0;
export function say(big, small, seconds, red) {
	clearTimeout(sayTimer);
	$('say')?.remove();
	if (!big) return;
	const d = document.createElement('div');
	d.id = 'say'; d.className = (red ? 'red' : '') + (big.length > 18 ? ' long' : '');
	d.append(Object.assign(document.createElement('b'), { textContent: big }), Object.assign(document.createElement('small'), { textContent: small }));
	words.append(d);
	if (seconds) sayTimer = setTimeout(() => d.remove(), seconds * 1000 + 200);
}
export function word(text, x, y, big, turn) {
	const d = document.createElement('div');
	d.className = big ? 'pow big' : 'pow'; d.textContent = text;
	d.style.left = x * 100 + '%'; d.style.top = y * 100 + '%'; d.style.setProperty('--turn', turn + 'deg');
	d.addEventListener('animationend', () => d.remove());
	words.append(d);
}
export function combo(side, hits) {
	document.querySelector('.combo.s' + side)?.remove();
	const d = document.createElement('div');
	d.className = 'combo s' + side; d.textContent = hits + ' HITS!';
	d.addEventListener('animationend', () => d.remove());
	words.append(d);
}

// ---------------------------------------------------------------- touch, keys and pads

const B = { left: 1, right: 2, up: 4, down: 8, punch: 16, power: 32, kick: 64, powerkick: 128, block: 256, special: 512, throw: 16 | 64 };
const held = [new Set(), new Set()];
const KEYS = [
	{ KeyA: 1, KeyD: 2, KeyW: 4, KeyS: 8, KeyF: 16, KeyG: 64, KeyR: 32, KeyT: 128, KeyH: 512, Space: 256 },
	{ ArrowLeft: 1, ArrowRight: 2, ArrowUp: 4, ArrowDown: 8, KeyJ: 16, KeyK: 64, KeyU: 32, KeyI: 128, KeyO: 512, KeyL: 256, Numpad4: 16, Numpad1: 64, Numpad5: 32, Numpad2: 128, Numpad6: 512, Numpad0: 256 }];
let screen = '';
addEventListener('keydown', e => { for (const i of [0, 1]) if (KEYS[i][e.code]) { held[i].add(e.code); if (screen === 'fight') e.preventDefault(); } if (e.code === 'Escape') document.querySelector('.pause')?.click(); });
addEventListener('keyup', e => { for (const i of [0, 1]) held[i].delete(e.code); });

const pads = $('pads'), stick = $('stick'), knob = $('knob');
let stickId = null, stickAt = [0, 0], stickBits = 0;
const fingers = new Map();      // finger -> the button it is on
function touching() { document.body.classList.add('touch'); }
if (matchMedia('(pointer: coarse)').matches) touching();
addEventListener('touchstart', touching, { once: true, passive: true });

function aim(x, y) {
	const r = stick.clientWidth * 0.36, dx = x - stickAt[0], dy = y - stickAt[1], d = Math.hypot(dx, dy), k = d > r ? r / d : 1;
	knob.style.transform = `translate(${dx * k}px, ${dy * k}px)`;
	stickBits = 0;
	if (d < r * 0.38) return;
	const a = Math.atan2(-dy, dx) * 180 / Math.PI;      // eight ways; up needs a clearer push, so that walking does not jump
	if (Math.abs(a) < 62) stickBits |= B.right;
	if (Math.abs(a) > 118) stickBits |= B.left;
	if (a > 38 && a < 142 && d > r * 0.6) stickBits |= B.up;
	if (a < -28 && a > -152) stickBits |= B.down;
}
const under = e => document.elementFromPoint(e.clientX, e.clientY)?.closest?.('[data-b]') || null;
function press(id, el) {
	const was = fingers.get(id);
	if (was === el) return;
	fingers.set(id, el);
	if (was && ![...fingers.values()].includes(was)) was.classList.remove('on');
	el?.classList.add('on');
}
pads.addEventListener('pointerdown', e => {
	e.preventDefault(); wake();
	const b = under(e);
	if (b) { press(e.pointerId, b); return; }
	if (e.clientX < innerWidth * 0.5 && stickId === null) {
		stickId = e.pointerId;
		// the stick comes to the thumb
		const s = stick.clientWidth / 2, x = Math.max(s, Math.min(e.clientX, innerWidth * 0.5 - s)), y = Math.max(s, Math.min(e.clientY, innerHeight - s));
		stickAt = [x, y]; stick.style.left = x - s + 'px'; stick.style.top = y - s + 'px'; stick.classList.add('on');
		aim(e.clientX, e.clientY);
	} else fingers.set(e.pointerId, null);
});
addEventListener('pointermove', e => { if (e.pointerId === stickId) aim(e.clientX, e.clientY); else if (fingers.has(e.pointerId)) press(e.pointerId, under(e)); });
function lift(e) {
	if (e.pointerId === stickId) { stickId = null; stickBits = 0; knob.style.transform = ''; stick.classList.remove('on'); stick.style.left = stick.style.top = ''; }
	else if (fingers.has(e.pointerId)) { press(e.pointerId, null); fingers.delete(e.pointerId); }
}
addEventListener('pointerup', lift); addEventListener('pointercancel', lift);
// (not where something is typed: Paste is in that menu)
for (const t of ['gesturestart', 'contextmenu', 'dblclick']) addEventListener(t, e => { if (screen !== 'locked' && !e.target.closest?.('input')) e.preventDefault(); });
// PASTE beside the password: some phones never show their own menu for it. The browser may ask first, or show a bubble that has to be tapped.
if (!navigator.clipboard?.readText) document.body.classList.add('nopaste');
addEventListener('click', async e => {
	const button = e.target.closest?.('[data-paste]');
	if (!button) return;
	const box = $(button.dataset.paste), hint = button.closest('form').querySelector('.hint');
	let text = null;
	try { text = (await navigator.clipboard.readText()).trim(); } catch { }
	hint.hidden = !!text;
	hint.textContent = text === null ? 'The browser did not allow that. Press and hold in the box and choose Paste, or type it.' : 'Nothing has been copied yet.';
	if (!text) { box.focus(); return; }
	box.value = text;
	box.dispatchEvent(new Event('input', { bubbles: true }));
});

function buttons() {
	const out = [stickBits, 0];
	for (const el of fingers.values()) if (el) out[0] |= B[el.dataset.b];
	for (const i of [0, 1]) for (const k of held[i]) out[i] |= KEYS[i][k];
	let i = 0;
	for (const p of navigator.getGamepads?.() || []) {
		if (!p || i > 1) continue;
		const map = [64, 128, 16, 32, 256, 512, 256, 256, 0, 0, 0, 0, 4, 8, 1, 2];
		p.buttons.forEach((b, n) => { if (b.pressed) out[i] |= map[n] || 0; });
		const [x, y] = p.axes;
		out[i] |= (x < -0.5 ? 1 : x > 0.5 ? 2 : 0) | (y < -0.6 ? 4 : y > 0.5 ? 8 : 0);
		i++;
	}
	return out[0] | out[1] << 16;
}
export const pressed = buttons;     // for the tests

export function mode(name) {
	screen = name;
	document.body.dataset.screen = name;
	if (name !== 'fight') { stickBits = 0; for (const b of fingers.values()) b?.classList.remove('on'); fingers.clear(); }
	if (name === 'select' || name === 'title') say('', '', 0, false);
}
export function buzz(ms) { try { navigator.vibrate?.(ms); } catch { } }
document.addEventListener('visibilitychange', () => { if (document.hidden && screen === 'fight') document.querySelector('.pause:not(.both)')?.click(); });

// ---------------------------------------------------------------- sound

let ctx = null, sheet = null, list = {};
const bufs = {};
export async function sounds(names) { list = JSON.parse(names); sheet = await get('sounds.bin'); }
function wake() {        // phones allow sound only from a touch on
	if (!ctx) { const A = globalThis.AudioContext || globalThis.webkitAudioContext; if (A) ctx = new A(); }
	if (ctx && ctx.state !== 'running') ctx.resume();
}
addEventListener('pointerdown', wake); addEventListener('keydown', wake); addEventListener('touchend', wake);
export function sound(name, volume, rate) {
	if (!ctx || ctx.state !== 'running' || !sheet || !list[name]) return;
	if (!bufs[name]) {
		const [from, size] = list[name], s = new Int16Array(sheet.slice(from, from + size)), b = ctx.createBuffer(1, s.length, 22050), d = b.getChannelData(0);
		for (let i = 0; i < s.length; i++) d[i] = s[i] / 32768;
		bufs[name] = b;
	}
	const n = ctx.createBufferSource(), g = ctx.createGain();
	n.buffer = bufs[name]; n.playbackRate.value = rate; g.gain.value = volume;
	n.connect(g).connect(ctx.destination); n.start();
}

// ---------------------------------------------------------------- the clock

export function start(frame) {
	let last = performance.now();
	const tick = now => {
		requestAnimationFrame(tick);
		const ms = now - last, before = performance.now();
		last = now;
		frame(ms, buttons(), canvas.clientWidth / Math.max(canvas.clientHeight, 1));
		stats.work += (performance.now() - before - stats.work) * 0.05;
		if (ms < 200) stats.frame += (ms - stats.frame) * 0.05;
		slow = ms > 21 && ms < 200 && !document.hidden ? slow + 1 : Math.max(0, slow - 0.5);
		if (slow > 60 && scale > 1) { scale = Math.max(1, scale * 0.8); slow = 0; }
	};
	requestAnimationFrame(tick);
}
globalThis.fk = { stats, pressed, B };
