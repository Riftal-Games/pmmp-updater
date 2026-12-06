'use strict';

// The layout rule and its conditions i to v, under the steward's ruling on #10,
// issuecomment-7465303526 section 1. BDS numbers blocks in FNV-1 64 order of their names,
// each block's states contiguous and the full product of its property values, the first
// property in its order varying fastest. Ints ascend, bools go 0 then 1, and a string
// property's values stand in the one order our file gives that property.
//
// derive() gives a changed block's states that BDS did not keep the IDs the rule gives them,
// only while i and iv hold for the whole run, and only for a block ii decides and iii admits.
// With control it derives nothing, since the ruling scopes derivation to 1.26.70, and runs
// v's leave-out on every block of our file instead. A derived state is not inherited: item d
// stands, and nothing here fills an ID from our order.
//
// A state is a compound as leveldb.nbt yields it. `sent` holds [state, ID] for each state BDS
// kept. `firsts` maps a state's key to BDS's first update at each slot the pack placed it at,
// in every pass, as { id, where, how }. A first update is never an ID, only ii's test.

const samples = require('./samples');
const delta = require('./blocks-delta');

// 8! orders, the most ii tries for one block. One block of our file has 8 varying properties.
const MOST = 8;
const LETTERS = { 1: 'b', 3: 'i', 8: 's' };
const entry = (m, k, make) => m.get(k) || m.set(k, make()).get(k);
const byHash = (x, y) => {
	const [a, b] = [samples.fnv1(x), samples.fnv1(y)];
	return a < b ? -1 : a > b ? 1 : 0;
};

function parse(c) {
	const key = delta.key(c);
	const get = (k) => c.find((x) => x[0] === k)[2];
	const props = get('states').map(([k, t, v]) => [k, LETTERS[t], v]);
	return { key, name: get('name'), props, of: new Map(props.map(([k, , v]) => [k, v])) };
}

const perms = (a) => (a.length <= 1 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map((r) => [x, ...r])));

// Each string property's values in the one order our file's blocks give them. A block lists
// a property's values in the order they first appear, which is the order its layout varies
// them in. Two blocks that order two values both ways break iv; values no block orders
// against each other leave the property without one order, which only ii's strict use needs.
function stringOrders(blocks, breaks) {
	const graphs = new Map();
	for (const { states } of blocks.values()) {
		const seen = new Map();
		for (const s of states) for (const [k, t, v] of s.props) if (t === 's' && !entry(seen, k, () => []).includes(v)) seen.get(k).push(v);
		for (const [k, vs] of seen) {
			const g = entry(graphs, k, () => new Map());
			vs.forEach((v, i) => {
				entry(g, v, () => new Set());
				if (i) g.get(vs[i - 1]).add(v);
			});
		}
	}
	const out = new Map();
	for (const [k, g] of graphs) {
		const before = new Map([...g.keys()].map((v) => [v, 0]));
		for (const next of g.values()) for (const v of next) before.set(v, before.get(v) + 1);
		const [ready, order] = [[...g.keys()].filter((v) => !before.get(v)), []];
		let unique = true;
		while (ready.length) {
			if (ready.length > 1) unique = false;
			const v = ready.shift();
			order.push(v);
			for (const n of g.get(v)) if (before.set(n, before.get(n) - 1).get(n) === 0) ready.push(n);
		}
		if (order.length < g.size) breaks.push(`our file orders the values of ${k} two ways`);
		out.set(k, { rank: new Map(order.map((v, i) => [v, i])), unique });
	}
	return out;
}

// A block's properties, each with its type and its values in the rule's order, or why it
// has none. strict asks for the one order our file gives a string property's values.
function valuesOf(states, strings, strict) {
	const names = (s) => s.props.map(([k]) => k).sort().join();
	if (states.some((s) => names(s) !== names(states[0]))) return 'its states do not all have the same properties';
	const m = new Map();
	for (const s of states) {
		for (const [k, t, v] of s.props) {
			const e = entry(m, k, () => ({ t, vs: [] }));
			if (e.t !== t) return `its ${k} has two tag types`;
			if (!e.vs.includes(v)) e.vs.push(v);
		}
	}
	for (const [k, e] of m) {
		if (e.t !== 's') {
			e.vs.sort((x, y) => x - y);
			continue;
		}
		const order = strings.get(k);
		const lacking = e.vs.find((v) => !order?.rank.has(v));
		if (lacking !== undefined) return `its ${k} value ${JSON.stringify(lacking)} has no place in our file's order of ${k}`;
		if (strict && e.vs.length > 1 && !order.unique) return `our file gives the values of ${k} no one order`;
		e.vs.sort((x, y) => order.rank.get(x) - order.rank.get(y));
	}
	return m;
}

const varying = (values) => [...values].filter(([, e]) => e.vs.length > 1).map(([k]) => k);
const schemaOf = (values) => [...values].map(([k, e]) => `${k}=${e.t}:${e.vs.map((v) => JSON.stringify(v)).join('/')}`).sort().join(' ');

function offset(values, order, s) {
	let [at, step] = [0, 1];
	for (const k of order) {
		const { vs } = values.get(k);
		at += vs.indexOf(s.of.get(k)) * step;
		step *= vs.length;
	}
	return at;
}

// The keys of a block's states in ID order, its first property in order varying fastest.
function layout(name, values, order) {
	let combos = [[]];
	for (const k of order) combos = values.get(k).vs.flatMap((v) => combos.map((c) => [...c, [k, values.get(k).t, v]]));
	const fixed = [...values].filter(([k]) => !order.includes(k)).map(([k, e]) => [k, e.t, e.vs[0]]);
	return combos.map((c) => samples.stateKey({ name, states: [...c, ...fixed] }));
}

// iv: our file against the rule, and each block's order and schema for ii.
function ourLayout(base) {
	const [breaks, blocks] = [[], new Map()];
	let last = null;
	base.map(parse).forEach((s, id) => {
		if (s.name !== last && blocks.has(s.name)) breaks.push(`${s.name} is not contiguous, and resumes at ${id}`);
		entry(blocks, s.name, () => ({ states: [] })).states.push(s);
		last = s.name;
	});
	const names = [...blocks.keys()];
	for (let i = 1; i < names.length; i++) if (byHash(names[i - 1], names[i]) >= 0) breaks.push(`${names[i]} follows ${names[i - 1]}, out of FNV-1 64 order`);
	const strings = stringOrders(blocks, breaks);
	const schemas = new Map();
	for (const [n, b] of blocks) {
		const values = valuesOf(b.states, strings, false);
		if (typeof values === 'string') {
			breaks.push(`${n}: ${values}`);
			continue;
		}
		b.order = varying(values).map((k) => [k, b.states.findIndex((s) => s.of.get(k) !== b.states[0].of.get(k))]).sort((x, y) => x[1] - y[1]).map(([k]) => k);
		b.schema = schemaOf(values);
		const want = layout(n, values, b.order);
		if (want.length !== b.states.length || want.some((k, i) => k !== b.states[i].key)) breaks.push(`${n} is not the full product of its values in one property order`);
		entry(entry(schemas, b.schema, () => new Map()), b.order.join(), () => []).push(n);
	}
	for (const [schema, orders] of schemas) if (orders.size > 1) breaks.push(`the blocks of schema ${schema} stand in ${orders.size} orders: ${[...orders].map(([o, ns]) => `${o} (${ns.join(' ')})`).join(', ')}`);
	return { breaks, blocks, strings };
}

// ii for one block: its states, the IDs BDS kept some of them at, its first ID, and the
// orders of the other blocks of our file with its schema.
function decide(states, kept, start, strings, peers, firsts) {
	const values = valuesOf(states, strings, true);
	if (typeof values === 'string') return { why: values };
	const vary = varying(values);
	if (vary.length > MOST) return { why: `${vary.length} of its properties vary, more orders than ii tries` };
	const all = perms(vary);
	const at = (order, s) => start + offset(values, order, s);
	const fits = all.filter((o) => kept.every(([s, id]) => at(o, s) === id));
	const out = { values, at, fits: fits.length, of: all.length };
	if (fits.length === 1) return { ...out, order: fits[0], branch: 'one order fits' };
	if (!fits.length) return { ...out, why: 'no order puts its kept states at their IDs' };
	const orders = new Set(peers(schemaOf(values)).map((o) => o.join()));
	if (orders.size !== 1) return { ...out, why: orders.size ? `the other blocks of its schema stand in ${orders.size} orders` : 'no other block of our file has its schema' };
	const order = fits.find((o) => orders.has(o.join()));
	if (!order) return { ...out, why: `its schema's order ${[...orders][0]} is not among those that fit` };
	const keys = new Set(kept.map(([s]) => s.key));
	let confirmed = 0;
	for (const s of states.filter((x) => !keys.has(x.key))) {
		const fs = firsts.get(s.key) || [];
		if (!fs.length) return { ...out, why: `BDS sent no first update at ${s.key} to confirm its schema's order` };
		const off = fs.find((f) => f.id !== at(order, s));
		if (off) return { ...out, why: `BDS's first update at ${s.key}, ${off.where} by ${off.how}, is ${off.id ?? 'none'}, and its schema's order gives ${at(order, s)}` };
		confirmed += fs.length;
	}
	return { ...out, order, branch: `its schema's order, confirmed by ${confirmed} first updates` };
}

const peersOf = (ours, except) => (schema) => [...ours.blocks].filter(([n, b]) => n !== except && b.schema === schema).map(([, b]) => b.order);

// v: every block of our file with more than one state, its order decided again by ii from
// the states BDS kept in this run as if our file did not give it, against our file.
function leaveOut(ours, now, kept, start, firsts) {
	const r = { blocks: 0, one: 0, schema: 0, undecided: [], disagree: [] };
	for (const [n, b] of ours.blocks) {
		if (b.states.length < 2) continue;
		r.blocks++;
		const k = kept.get(n) || [];
		const d = !now.has(n) ? { why: 'it is not in the new palette' } : !k.length ? { why: 'BDS kept none of its states' } : decide(now.get(n), k, start.get(n), ours.strings, peersOf(ours, n), firsts);
		if (!d.order) {
			r.undecided.push(`${n}: ${d.why}`);
			continue;
		}
		r[d.branch === 'one order fits' ? 'one' : 'schema']++;
		const got = layout(n, d.values, d.order);
		if (got.length !== b.states.length || got.some((key, j) => key !== b.states[j].key)) r.disagree.push(`${n}: ii gives ${d.order.join(',')} by ${d.branch}, and our file differs, ours ${b.order ? b.order.join(',') : 'in no one order'}`);
	}
	return r;
}

function derive({ base, newPalette, changed, sent, firsts = new Map(), control = false }) {
	const ours = ourLayout(base);
	const [now, compounds, i] = [new Map(), new Map(), []];
	for (const c of newPalette) {
		const s = parse(c);
		if (compounds.has(s.key)) continue;
		compounds.set(s.key, c);
		entry(now, s.name, () => []).push(s);
	}
	const start = new Map();
	let next = 0;
	for (const n of [...now.keys()].sort(byHash)) {
		start.set(n, next);
		next += now.get(n).length;
		const sizes = new Map();
		for (const s of now.get(n)) for (const [k, t, v] of s.props) entry(sizes, k, () => new Set()).add(`${t}:${v}`);
		if ([...sizes.values()].reduce((a, x) => a * x.size, 1) !== now.get(n).length || now.get(n).some((s) => s.props.length !== sizes.size)) i.push(`the new palette's ${n} is not the full product of its values`);
	}
	const index = new Map();
	for (const b of ours.blocks.values()) b.states.forEach((s, j) => index.set(s.key, j));
	const kept = new Map();
	for (const [c, id] of sent) {
		const s = parse(c);
		if (!compounds.has(s.key)) {
			i.push(`${s.key} was kept at ${id}, and the new palette does not hold it`);
			continue;
		}
		// A state kept at several slots at one ID is one kept state; at two IDs, no order fits it.
		const list = entry(kept, s.name, () => []);
		if (!list.some(([x, at]) => x.key === s.key && at === id)) list.push([s, id]);
		if (changed.has(s.name)) continue;
		const want = index.has(s.key) ? start.get(s.name) + index.get(s.key) : null;
		if (want !== id) i.push(`${s.key} was kept at ${id}, and the rule gives it ${want ?? 'no ID'}`);
	}

	const blocks = [];
	for (const n of control ? [] : [...changed].sort()) {
		const [states, k] = [now.get(n) || [], kept.get(n) || []];
		const b = { name: n, states: states.length, kept: k.length, derived: [] };
		blocks.push(b);
		if (!states.length) b.why = 'it has no state in the new palette';
		else if (!k.length) b.why = 'iii, BDS kept none of its states';
		else Object.assign(b, decide(states, k, start.get(n), ours.strings, peersOf(ours, n), firsts));
		if (b.fits === 0) i.push(`${n}: ${b.why}`);
	}
	const derived = [];
	for (const b of blocks.filter((x) => x.order)) {
		const keys = new Set(kept.get(b.name).map(([s]) => s.key));
		const unkept = now.get(b.name).filter((s) => !keys.has(s.key));
		if (!unkept.length) b.why = 'BDS kept every state, so none is derived';
		else if (i.length || ours.breaks.length) b.why = 'nothing is derived while i or iv does not hold';
		else {
			for (const s of unkept) {
				b.derived.push({ state: s.key, id: b.at(b.order, s) });
				derived.push([compounds.get(s.key), b.at(b.order, s)]);
			}
		}
	}
	const v = control ? leaveOut(ours, now, kept, start, firsts) : null;
	return { i, iv: ours.breaks, blocks, derived, v, holds: !v || (!i.length && !ours.breaks.length && !v.disagree.length), fails: v ? v.disagree.length > 0 : false };
}

function render(d) {
	const part = (label, xs, what) => [xs.length ? `${label}: ${what} (${xs.length})` : `${label}: holds`, ...xs.map((s) => `  ${s}`)];
	const lines = [
		...part('i, every kept state at the layout rule\'s ID', d.i, 'BROKEN, so nothing is derived'),
		...part('iv, our file laid out by the rule', d.iv, 'BROKEN, so nothing is derived'),
	];
	if (!d.v) {
		lines.push(`derived, by changed block: ${d.derived.length} states`);
		for (const b of d.blocks) {
			const how = b.fits === undefined ? '' : `, ${b.fits} of ${b.of} orders fit`;
			const by = b.branch ? `, ii decided by ${b.branch}: ${b.order.join(',')}` : '';
			lines.push(`  ${b.name}: ${b.derived.length ? `derived ${b.derived.length}` : 'not derived'}, ${b.kept} of ${b.states} kept${how}${by}${b.why ? `; ${b.why}` : ''}`);
			for (const s of b.derived) lines.push(`    derived ${s.state} at ${s.id}`);
		}
		lines.push('v, control leave-out: not in this run; a derived state stands only with v holding in the 1.26.63.1 control at this tool head');
		return lines.join('\n');
	}
	const { v } = d;
	const verdict = v.disagree.length ? 'MISMATCH' : d.holds ? 'holds' : 'not shown, as i or iv does not hold';
	lines.push(`v, control leave-out: ${verdict}, ${v.blocks} blocks of more than one state: ${v.one} by one order, ${v.schema} by their schema's order, ${v.undecided.length} undecided, ${v.disagree.length} disagree`);
	lines.push(...v.disagree.map((s) => `  disagrees ${s}`), ...v.undecided.map((s) => `  undecided ${s}`));
	return lines.join('\n');
}

module.exports = { ourLayout, derive, render };
