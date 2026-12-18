/* ==========================================================================
   JS/CORE/SAFE-ACTIONS.JS — EDUQUEST v3.4.0
   Gestionnaires d'événements déclaratifs compatibles CSP sans 'unsafe-inline'.

   Les attributs inline `onclick="…"` sont bloqués par une CSP `script-src 'self'`.
   Le balisage utilise donc `data-on-<événement>="…"` (ex. `data-on-click`,
   `data-on-change`, `data-on-input`), lu ici par un écouteur unique par type
   d'événement posé sur `document` (phase de capture).

   Le contenu de l'attribut n'est PAS exécuté avec eval()/Function() : il est
   analysé par un mini-interpréteur qui n'accepte qu'un petit sous-ensemble
   d'expressions :
     - littéraux (chaînes, nombres, true/false/null/undefined, objets simples) ;
     - `this` (l'élément porteur de l'attribut) et `event`, lecture de leurs
       propriétés (`this.value`, `this.dataset.id`, `event.key`…) ;
     - opérateurs `! - + === !== == != && || ?:` ;
     - appels limités à une liste blanche : `ADM.*`, `PROF.*`, `EQ.*`,
       `window.TeacherHub.*`, `window._xxx(…)` (fonctions globales du jeu),
       `Number`, `String`, `parseInt`, `parseFloat`,
       `event.preventDefault()` et `event.stopPropagation()`.
   Tout le reste (affectation, `new`, fonctions fléchées, `document.*`…) est
   refusé : ces cas passent par les utilitaires `EQ.*` ci-dessous.

   Propagation : le gestionnaire de l'élément cible s'exécute d'abord, puis ceux
   de ses ancêtres (comme le bouillonnement natif) pour les événements qui
   bouillonnent ; `event.stopPropagation()` arrête ce parcours (et lui seul :
   les écouteurs posés avec addEventListener ne sont pas affectés).
   ========================================================================== */
(function () {
    'use strict';
    if (window.EQ && window.EQ.__safeActions) return;

    /* ---------- Analyse lexicale ---------- */
    const PUNCT = ['===', '!==', '==', '!=', '&&', '||', '(', ')', '{', '}', ',', ';', '.', ':', '?', '!', '+', '-'];

    function tokenize(src) {
        const out = [];
        let i = 0;
        while (i < src.length) {
            const c = src[i];
            if (/\s/.test(c)) { i++; continue; }
            if (c === '"' || c === "'") {
                let j = i + 1;
                let s = '';
                while (j < src.length && src[j] !== c) {
                    if (src[j] === '\\' && j + 1 < src.length) {
                        const n = src[j + 1];
                        s += n === 'n' ? '\n' : n === 't' ? '\t' : n;
                        j += 2;
                    } else {
                        s += src[j++];
                    }
                }
                if (j >= src.length) throw new Error('chaîne non terminée');
                out.push({ t: 'str', v: s });
                i = j + 1;
                continue;
            }
            const num = /^\d+(\.\d+)?/.exec(src.slice(i));
            if (num) { out.push({ t: 'num', v: Number(num[0]) }); i += num[0].length; continue; }
            const id = /^[A-Za-z_$][\w$]*/.exec(src.slice(i));
            if (id) { out.push({ t: 'id', v: id[0] }); i += id[0].length; continue; }
            const p = PUNCT.find(function (x) { return src.startsWith(x, i); });
            if (!p) throw new Error('caractère interdit « ' + c + ' »');
            out.push({ t: 'p', v: p });
            i += p.length;
        }
        return out;
    }

    /* ---------- Analyse syntaxique (descente récursive → arbre) ---------- */
    function parse(src) {
        const tk = tokenize(src);
        let pos = 0;
        const peek = function (v) { return tk[pos] && tk[pos].t === 'p' && tk[pos].v === v; };
        const eat = function (v) {
            if (!peek(v)) throw new Error('« ' + v + ' » attendu');
            pos++;
        };

        function primary() {
            const t = tk[pos++];
            if (!t) throw new Error('expression incomplète');
            if (t.t === 'num' || t.t === 'str') return { k: 'lit', v: t.v };
            if (t.t === 'id') {
                if (t.v === 'true') return { k: 'lit', v: true };
                if (t.v === 'false') return { k: 'lit', v: false };
                if (t.v === 'null') return { k: 'lit', v: null };
                if (t.v === 'undefined') return { k: 'lit', v: undefined };
                return { k: 'id', v: t.v };
            }
            if (t.v === '(') { const e = expr(); eat(')'); return e; }
            if (t.v === '{') {
                const props = [];
                while (!peek('}')) {
                    const key = tk[pos++];
                    if (!key || (key.t !== 'id' && key.t !== 'str')) throw new Error('clé d\'objet invalide');
                    eat(':');
                    props.push([key.v, expr()]);
                    if (!peek('}')) eat(',');
                }
                eat('}');
                return { k: 'obj', props: props };
            }
            throw new Error('jeton inattendu « ' + t.v + ' »');
        }
        function postfix() {
            let n = primary();
            for (;;) {
                if (peek('.')) {
                    pos++;
                    const name = tk[pos++];
                    if (!name || name.t !== 'id') throw new Error('propriété attendue');
                    n = { k: 'mem', o: n, p: name.v };
                } else if (peek('(')) {
                    pos++;
                    const args = [];
                    while (!peek(')')) { args.push(expr()); if (!peek(')')) eat(','); }
                    eat(')');
                    n = { k: 'call', f: n, args: args };
                } else {
                    return n;
                }
            }
        }
        function unary() {
            if (peek('!')) { pos++; return { k: 'not', e: unary() }; }
            if (peek('-')) { pos++; return { k: 'neg', e: unary() }; }
            return postfix();
        }
        function binary(next, ops) {
            return function () {
                let l = next();
                while (tk[pos] && tk[pos].t === 'p' && ops.indexOf(tk[pos].v) !== -1) {
                    const op = tk[pos++].v;
                    l = { k: 'bin', op: op, l: l, r: next() };
                }
                return l;
            };
        }
        const add = binary(unary, ['+']);
        const eq = binary(add, ['===', '!==', '==', '!=']);
        const and = binary(eq, ['&&']);
        const or = binary(and, ['||']);
        function expr() {
            const c = or();
            if (peek('?')) {
                pos++;
                const a = expr();
                eat(':');
                return { k: 'cond', c: c, a: a, b: expr() };
            }
            return c;
        }

        const stmts = [];
        while (pos < tk.length) {
            if (peek(';')) { pos++; continue; }
            stmts.push(expr());
            if (pos < tk.length) eat(';');
        }
        return stmts;
    }

    /* ---------- Évaluation ---------- */
    const BUILTINS = { Number: Number, String: String, parseInt: parseInt, parseFloat: parseFloat };
    const NAMESPACES = ['ADM', 'PROF', 'EQ'];
    const FORBIDDEN = ['__proto__', 'prototype', 'constructor'];

    /** Chemin pointé d'un nœud (`ADM.tab`, `window._dashGoShop`…) ou null. */
    function pathOf(n) {
        if (n.k === 'id') return n.v;
        if (n.k === 'mem') { const b = pathOf(n.o); return b === null ? null : b + '.' + n.p; }
        return null;
    }
    function callAllowed(path) {
        if (!path) return false;
        if (BUILTINS[path]) return true;
        if (path === 'event.preventDefault' || path === 'event.stopPropagation') return true;
        if (/^(ADM|PROF|EQ)\.[\w$]+$/.test(path)) return true;
        if (/^window\.(ADM|PROF|EQ|TeacherHub)\.[\w$]+$/.test(path)) return true;
        return /^window\._[A-Za-z][\w$]*$/.test(path);
    }

    function evaluate(n, ctx) {
        switch (n.k) {
            case 'lit': return n.v;
            case 'obj': {
                const o = {};
                n.props.forEach(function (p) { if (FORBIDDEN.indexOf(p[0]) === -1) o[p[0]] = evaluate(p[1], ctx); });
                return o;
            }
            case 'id':
                if (n.v === 'this') return ctx.el;
                if (n.v === 'event') return ctx.ev;
                if (n.v === 'window') return window;
                if (BUILTINS[n.v]) return BUILTINS[n.v];
                if (NAMESPACES.indexOf(n.v) !== -1) return window[n.v];
                throw new Error('identifiant non autorisé « ' + n.v + ' »');
            case 'mem': {
                if (FORBIDDEN.indexOf(n.p) !== -1) throw new Error('propriété interdite');
                const base = evaluate(n.o, ctx);
                if (base === window && !/^(_[A-Za-z][\w$]*|ADM|PROF|EQ|TeacherHub|EduCookies)$/.test(n.p)) {
                    throw new Error('window.' + n.p + ' non autorisé');
                }
                return base == null ? undefined : base[n.p];
            }
            case 'call': {
                const path = pathOf(n.f);
                if (!callAllowed(path)) throw new Error('appel non autorisé « ' + (path || '?') + ' »');
                const args = n.args.map(function (a) { return evaluate(a, ctx); });
                if (path === 'event.stopPropagation') { ctx.stop = true; return undefined; }
                if (path === 'event.preventDefault') { ctx.ev.preventDefault(); return undefined; }
                const self = n.f.k === 'mem' ? evaluate(n.f.o, ctx) : undefined;
                const fn = evaluate(n.f, ctx);
                if (typeof fn !== 'function') throw new Error(path + ' n\'est pas une fonction');
                return fn.apply(self, args);
            }
            case 'not': return !evaluate(n.e, ctx);
            case 'neg': return -evaluate(n.e, ctx);
            case 'cond': return evaluate(n.c, ctx) ? evaluate(n.a, ctx) : evaluate(n.b, ctx);
            case 'bin': {
                if (n.op === '&&') { const l = evaluate(n.l, ctx); return l ? evaluate(n.r, ctx) : l; }
                if (n.op === '||') { const l = evaluate(n.l, ctx); return l ? l : evaluate(n.r, ctx); }
                const a = evaluate(n.l, ctx);
                const b = evaluate(n.r, ctx);
                switch (n.op) {
                    case '+': return a + b;
                    case '===': return a === b;
                    case '!==': return a !== b;
                    case '==': return a == b; // eslint-disable-line eqeqeq
                    case '!=': return a != b; // eslint-disable-line eqeqeq
                }
            }
        }
        throw new Error('nœud inconnu');
    }

    const cache = new Map();
    function run(src, el, ev) {
        let prog = cache.get(src);
        if (!prog) {
            prog = parse(src);
            if (cache.size > 2000) cache.clear();
            cache.set(src, prog);
        }
        const ctx = { el: el, ev: ev, stop: false };
        for (let i = 0; i < prog.length; i++) {
            const r = evaluate(prog[i], ctx);
            if (r === false && i === prog.length - 1 && ev.type === 'submit') ev.preventDefault();
        }
        return ctx.stop;
    }

    /* ---------- Distribution des événements ---------- */
    const BUBBLING = ['click', 'change', 'input', 'submit', 'keydown', 'keyup', 'pointerdown'];
    const NON_BUBBLING = ['focus', 'blur', 'error', 'load', 'toggle'];

    function dispatch(ev) {
        const attr = 'data-on-' + ev.type;
        let el = ev.target;
        if (!el || el.nodeType !== 1) return;
        const bubbles = BUBBLING.indexOf(ev.type) !== -1;
        while (el && el.nodeType === 1) {
            const src = el.getAttribute(attr);
            if (src) {
                let stop = false;
                try {
                    stop = run(src, el, ev);
                } catch (err) {
                    console.error('[EQ] ' + attr + ' « ' + src.slice(0, 120) + ' » :', err);
                }
                if (stop) return;
            }
            if (!bubbles) return;
            el = el.parentElement;
        }
    }
    BUBBLING.concat(NON_BUBBLING).forEach(function (type) {
        document.addEventListener(type, dispatch, true);
    });

    /* ---------- Utilitaires appelables depuis data-on-* ---------- */
    const byId = function (id) { return document.getElementById(String(id)); };
    window.EQ = Object.assign(window.EQ || {}, {
        __safeActions: true,
        /** Ouvre une modale via sa fonction dédiée si elle existe, sinon en retirant `hidden`. */
        openModal: function (id, fnName) {
            const fn = fnName && window[fnName];
            if (typeof fn === 'function') return fn();
            const el = byId(id);
            if (el) el.hidden = false;
            return undefined;
        },
        hide: function (id) { const el = byId(id); if (el) el.hidden = true; },
        /** Lien « Cookies » : rouvre le bandeau si le module cookies est chargé. */
        cookieReopen: function (ev) {
            if (!window.EduCookies) return;
            if (ev) ev.preventDefault();
            window.dispatchEvent(new Event('eduquest:cookie-reopen'));
        },
        /** Champ anti-remplissage automatique : retire `readonly` au premier focus. */
        unlockReadonly: function (el) { if (el) el.removeAttribute('readonly'); },
        /** Image cassée : la masque, ou remplace son conteneur par un texte de secours. */
        imgFallback: function (el, text) {
            if (!el) return;
            if (text === undefined || text === null || text === '') { el.style.display = 'none'; return; }
            if (el.parentElement) el.parentElement.textContent = String(text);
        },
        setText: function (id, text) { const el = byId(id); if (el) el.textContent = String(text); },
        setValue: function (id, value) { const el = byId(id); if (el) el.value = value; },
        clickId: function (id) { const el = byId(id); if (el) el.click(); },
        reload: function () { window.location.reload(); },
        /** Vrai pour Entrée / Espace (activation clavier d'un élément non bouton) ; empêche le défilement. */
        activateKey: function (ev) {
            if (!ev || (ev.key !== 'Enter' && ev.key !== ' ')) return false;
            ev.preventDefault();
            return true;
        },
        /** Exposé pour les tests. */
        _parse: parse,
        _run: run,
    });
})();
