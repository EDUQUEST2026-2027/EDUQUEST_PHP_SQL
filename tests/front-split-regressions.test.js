/* =============================================================================
   TESTS/FRONT-SPLIT-REGRESSIONS.TEST.JS — EDUQUEST v3.3.1
   Garde-fous contre les régressions du découpage modulaire v3.4 (fe085c0) de
   css/style.css → css/pages/*.css et de js/app.js → js/pages/*.js.

   CAS COUVERTS :
   1. index.php, dashboard.php et map.php chargent les 5 feuilles css/pages/
      dans l'ordre exact des @import de css/style.css. Des règles sont partagées
      entre pages (.modal-overlay dans map.css sert aux modales de connexion et
      d'options d'index.php ; .dash-option-btn/.dash-btn-* de dashboard.css
      servent au quiz de map.php) : en omettre une casse la mise en page.
   2. Chaque page de jeu charge js/app.js APRÈS ses scripts js/pages/*.js, et
      aucune déclaration globale de premier niveau n'est dupliquée entre les
      scripts d'une même page (SyntaxError « already been declared »).
   3. Toutes les feuilles et scripts découpés sont précachés par le service worker.
   4. Refonte UI admin/prof (9450891) : le tiroir de navigation mobile et les
      modales d'admin.php passent au-dessus de la barre collante, et prof.php
      repasse en une colonne sur mobile.

   EXÉCUTION : node --test tests/front-split-regressions.test.js
   ============================================================================= */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const GAME_PAGES = ['index.php', 'dashboard.php', 'map.php'];

/** Feuilles css/pages/ dans l'ordre des @import de css/style.css. */
function styleImportOrder() {
    return [...read('css/style.css').matchAll(/@import url\("\.\/(pages\/[\w-]+\.css)"\)/g)].map(m => 'css/' + m[1]);
}

/** Scripts locaux d'une page, dans l'ordre de chargement. */
function pageScripts(page) {
    return [...read(page).matchAll(/<script[^>]*\bsrc="(?:<\?= eq_asset\(')?([^'"?]+)/g)].map(m => m[1]);
}

test('les pages de jeu chargent toutes les feuilles css/pages/ dans l\'ordre de style.css', () => {
    const order = styleImportOrder();
    assert.equal(order.length, 5, 'css/style.css doit importer les 5 feuilles découpées');
    for (const page of GAME_PAGES) {
        const linked = [...read(page).matchAll(/eq_asset\('(css\/pages\/[\w-]+\.css)'\)/g)].map(m => m[1]);
        assert.deepEqual(linked, order, `${page} doit charger ${order.join(', ')} dans cet ordre`);
    }
});

test('les règles partagées entre pages restent atteignables', () => {
    // .modal-overlay (modales d'index.php) et .dash-option-btn (quiz de map.php) vivent dans
    // des feuilles « d'une autre page » : la page qui les utilise doit charger cette feuille.
    assert.match(read('css/pages/map.css'), /^\.modal-overlay \{/m);
    assert.match(read('index.php'), /class="modal-overlay"/);
    assert.match(read('index.php'), /eq_asset\('css\/pages\/map\.css'\)/);
    assert.match(read('css/pages/dashboard.css'), /^\.dash-option-btn \{/m);
    assert.match(read('map.php'), /eq_asset\('css\/pages\/dashboard\.css'\)/);
});

test('js/app.js est chargé après les scripts js/pages/ et sans doublon de globale', () => {
    const declRe = /^(?:async\s+)?(?:function\s*\*?\s*([A-Za-z_$][\w$]*)|(?:const|let|class)\s+([A-Za-z_$][\w$]*))/gm;
    for (const page of GAME_PAGES) {
        const scripts = pageScripts(page);
        const appIdx = scripts.indexOf('js/app.js');
        assert.ok(appIdx >= 0, `${page} doit charger js/app.js`);
        scripts.forEach((s, i) => {
            if (s.startsWith('js/pages/')) assert.ok(i < appIdx, `${page} : ${s} doit précéder js/app.js`);
        });
        const seen = new Map();
        for (const s of scripts) {
            for (const m of read(s).matchAll(declRe)) {
                const name = m[1] || m[2];
                assert.ok(!seen.has(name), `${page} : « ${name} » déclaré à la fois dans ${seen.get(name)} et ${s}`);
                seen.set(name, s);
            }
        }
    }
});

test('le service worker précache les feuilles et scripts découpés', () => {
    const sw = read('service-worker.js');
    const files = [...styleImportOrder(), ...fs.readdirSync(path.join(ROOT, 'js/pages'))
        .filter(f => ['home-auth-options.js', 'map-page.js', 'dashboard-page.js'].includes(f))
        .map(f => 'js/pages/' + f)];
    for (const f of files) assert.ok(sw.includes(`'${f}'`), `CORE_PRECACHE_URLS doit contenir ${f}`);
});

test('admin.php : #admApp ne crée pas de contexte d\'empilement sous la barre collante', () => {
    const css = read('css/admin.css');
    // « body>* { z-index: 1 } » enfermait le tiroir .adm-sidebar (z-index 10060) sous .adm-top (z-index 20)
    assert.match(css, /body>\*\s*\{[^}]*z-index:\s*1;/);
    assert.match(css, /body>\.adm-main\s*\{\s*z-index:\s*auto;\s*\}/);
    assert.ok(css.indexOf('body>.adm-main') > css.indexOf('body>* {'), 'la dérogation doit suivre la règle body>*');
});

test('prof.php : la grille repasse en une colonne sous 900 px après la refonte', () => {
    const css = read('css/prof.css');
    const desktop = css.lastIndexOf('grid-template-columns: 264px minmax(0, 1fr);');
    assert.ok(desktop > 0, 'règle bureau de la refonte attendue');
    const lastMobile = css.lastIndexOf('@media (max-width: 900px)');
    assert.ok(lastMobile > desktop, 'un bloc mobile doit suivre la règle bureau');
    const block = css.slice(lastMobile);
    assert.match(block, /\.prf-layout\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\);\s*\}/);
});

test('fiche élève : les listes de matières de l\'onglet Aide sont filtrées sur le niveau et la filière de l\'élève', () => {
    const js = read('js/prof/student-drawer.js');
    const body = js.slice(js.indexOf('function renderHelpTab'), js.indexOf('function', js.indexOf('function renderHelpTab') + 30));
    assert.match(body, /allowedNiveaux/);
    assert.match(body, /allowedFilieres/);
    assert.match(body, /const subjects = fitting\.length \? fitting : allSubjects;/);
});
