/* ==========================================================================
   TESTS/CSP-SAFE-ACTIONS.TEST.JS — EDUQUEST
   CSP sans 'unsafe-inline' dans script-src :
   - plus aucun gestionnaire inline `on*=` dans les pages et scripts ;
   - chaque `data-on-*` est accepté par l'interpréteur de js/core/safe-actions.js
     (sans eval) et n'appelle que des fonctions de la liste blanche ;
   - l'interpréteur refuse affectations, fonctions fléchées, `new`, `document.*`.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function walk(dir, ext, out = []) {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = path.join(dir, e.name);
        if (e.isDirectory()) walk(rel, ext, out);
        else if (e.name.endsWith(ext)) out.push(rel);
    }
    return out;
}
const SOURCES = walk('js', '.js')
    .concat(fs.readdirSync(ROOT).filter((f) => f.endsWith('.php')))
    .concat(walk('includes', '.php'))
    .filter((f) => !f.endsWith(path.join('core', 'safe-actions.js')));

/** Charge safe-actions.js dans un bac à sable minimal et renvoie window.EQ. */
function loadSafeActions() {
    const listeners = {};
    const window = { location: { reload() {} } };
    const sandbox = {
        window,
        document: {
            addEventListener(type, fn) { listeners[type] = fn; },
            getElementById: () => null,
        },
        console,
        Event: function Event(t) { this.type = t; },
    };
    window.document = sandbox.document;
    vm.runInNewContext(read('js/core/safe-actions.js'), sandbox);
    return { EQ: window.EQ, window, listeners };
}

/** Valeurs des attributs data-on-* du source, avec les interpolations remplacées par 1. */
function handlerValues() {
    const out = [];
    const re = /data-on-([a-z]+)=(\\?)(["'])/g;
    for (const file of SOURCES) {
        const src = read(file);
        let m;
        while ((m = re.exec(src))) {
            const end = m[2] + m[3];
            let i = re.lastIndex;
            let depth = 0;
            let v = '';
            while (i < src.length) {
                if (src.startsWith('${', i)) { depth++; i += 2; v += '\u0001'; continue; }
                if (depth) { if (src[i] === '}') depth--; i++; continue; }
                if (src.startsWith(end, i) && (m[2] || src[i - 1] !== '\\')) break;
                v += src[i++];
            }
            v = v.replace(/\u0001+/g, '1')
                // concaténation JS dans une chaîne : ' + expr + '
                .replace(/(["'])\s*\+[^+]+\+\s*\1/g, '1')
                .replace(/\\'/g, "'");
            out.push({ file, line: src.slice(0, m.index).split('\n').length, type: m[1], v });
        }
    }
    return out;
}

test('aucun gestionnaire inline on*= ne subsiste (CSP script-src sans unsafe-inline)', () => {
    const re = /\bon(click|change|input|submit|keydown|keyup|error|focus|blur|pointerdown|toggle|load|mouseover|mouseout)=\\?["']/;
    const left = [];
    for (const file of SOURCES) {
        read(file).split('\n').forEach((line, i) => { if (re.test(line)) left.push(file + ':' + (i + 1)); });
    }
    assert.deepEqual(left, []);
});

test('chaque data-on-* est analysable et n\'appelle que des fonctions autorisées', () => {
    const { EQ } = loadSafeActions();
    const values = handlerValues();
    assert.ok(values.length > 300, 'les gestionnaires doivent être trouvés (' + values.length + ')');
    const allowed = /^(Number|String|parseInt|parseFloat|event\.preventDefault|event\.stopPropagation|(window\.)?(ADM|PROF|EQ)\.[\w$]+|window\.TeacherHub\.[\w$]+|window\._[A-Za-z][\w$]*)$/;
    const pathOf = (n) => (n.k === 'id' ? n.v : n.k === 'mem' ? (pathOf(n.o) === null ? null : pathOf(n.o) + '.' + n.p) : null);
    const calls = (n, acc) => {
        if (!n || typeof n !== 'object') return acc;
        if (n.k === 'call') acc.push(pathOf(n.f));
        Object.values(n).forEach((c) => (Array.isArray(c) ? c.forEach((x) => calls(x, acc)) : calls(c, acc)));
        return acc;
    };
    const errors = [];
    for (const h of values) {
        if (!h.v.trim()) continue;
        try {
            const prog = EQ._parse(h.v);
            prog.forEach((st) => calls(st, []).forEach((p) => { if (!allowed.test(p || '')) errors.push(h.file + ':' + h.line + ' appel ' + p); }));
        } catch (e) {
            errors.push(h.file + ':' + h.line + ' « ' + h.v + ' » : ' + e.message);
        }
    }
    assert.deepEqual(errors, []);
});

test('l\'interpréteur exécute un appel autorisé avec this, event et dataset', () => {
    const { EQ, window } = loadSafeActions();
    const seen = [];
    window.ADM = { pick: (...a) => seen.push(a) };
    const el = { value: '7', dataset: { id: 'x' }, checked: true };
    const ev = { type: 'click', target: el, preventDefault() { ev.prevented = true; } };
    EQ._run("ADM.pick('a', Number(this.value) || 0, this.dataset.id, this.checked, { open: true }); event.preventDefault()", el, ev);
    assert.equal(JSON.stringify(seen), JSON.stringify([['a', 7, 'x', true, { open: true }]]));
    assert.equal(ev.prevented, true);
    assert.equal(EQ._run('event.stopPropagation(); ADM.pick(1)', el, ev), true);
});

test('l\'interpréteur refuse ce qui sortirait de la liste blanche', () => {
    const { EQ } = loadSafeActions();
    const el = { value: '' };
    const ev = { type: 'click', target: el, preventDefault() {} };
    for (const bad of [
        "document.getElementById('x').click()",
        "this.value = 'x'",
        'fetch("/api")',
        "window.location.assign('https://evil')",
        "new Event('x')",
        'ADM.x(this.value.split(",").map(s=>s.trim()))',
        'this.constructor.constructor("alert(1)")()',
        "alert(1)",
        "window.eval('1')",
    ]) {
        assert.throws(() => EQ._run(bad, el, ev), (e) => typeof (e && e.message) === 'string', bad);
    }
});

test('safe-actions.js est chargé par eq_head_bridge (toutes les pages) sans eval ni Function', () => {
    const boot = read('includes/bootstrap.php');
    assert.ok((boot.match(/eq_asset\('js\/core\/safe-actions\.js'\)/g) || []).length >= 2);
    const src = read('js/core/safe-actions.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(src, /\beval\s*\(|new\s+Function|Function\s*\(/);
});

test('CSP effective : script-src sans unsafe-inline', () => {
    const boot = read('includes/bootstrap.php');
    assert.match(boot, /"script-src 'self'; "/);
    assert.doesNotMatch(boot, /script-src 'self' 'unsafe-inline'/);
});
