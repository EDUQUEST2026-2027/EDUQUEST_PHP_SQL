#!/usr/bin/env node
/* =============================================================================
   TESTS/INTEGRATION/API-SMOKE.JS — Tests d'intégration des API PHP
   -----------------------------------------------------------------------------
   Contrairement aux tests de tests/*.test.js (qui lisent le code source), ce
   fichier EXÉCUTE le PHP : il appelle les vraies API d'un serveur lancé sur une
   base MySQL/MariaDB de test, avec sessions, cookies et jetons CSRF.

   Vérifie :
     1. Aucune action d'API ne renvoie d'erreur serveur (5xx) ni de réponse non
        JSON, pour un élève, un enseignant et un admin (charge utile vide).
     2. Le parcours enseignant complet : classe, invitation, tableau de bord,
        fiche élève, note, aide, mission, annonce, export CSV.
     3. Le cloisonnement : un autre enseignant ne voit ni la classe ni l'élève.
     4. Le mot de passe provisoire est signalé puis levé après changement.

   Prérequis (voir .github/workflows/ci.yml) :
     - php outils/migrate.php sur une base de test
     - php tests/integration/seed-accounts.php "$EQ_TEST_PASSWORD"
     - php -S 127.0.0.1:8099 outils/dev-router.php
   Usage : EQ_BASE_URL=http://127.0.0.1:8099 EQ_TEST_PASSWORD=... npm run test:integrationapi-smoke.js
   ============================================================================= */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const BASE = process.env.EQ_BASE_URL || '';
const PASSWORD = process.env.EQ_TEST_PASSWORD || '';
const ROOT = path.resolve(__dirname, '..', '..');
const skip = !BASE || !PASSWORD ? 'EQ_BASE_URL et EQ_TEST_PASSWORD non définis (test d\'intégration ignoré)' : false;

/** Client HTTP minimal avec cookie de session et jeton CSRF. */
class Client {
    constructor() {
        this.cookies = new Map();
        this.csrf = '';
    }

    storeCookies(res) {
        for (const line of res.headers.getSetCookie()) {
            const [pair] = line.split(';');
            const idx = pair.indexOf('=');
            const name = pair.slice(0, idx).trim();
            const value = pair.slice(idx + 1).trim();
            if (value === '' || value === 'deleted') this.cookies.delete(name);
            else this.cookies.set(name, value);
        }
    }

    cookieHeader() {
        return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    }

    async get(url) {
        const res = await fetch(BASE + url, { headers: { Cookie: this.cookieHeader() }, redirect: 'manual' });
        this.storeCookies(res);
        return { status: res.status, text: await res.text() };
    }

    async refreshCsrf() {
        const { text } = await this.get('/api/session.php');
        this.csrf = JSON.parse(text).csrf;
    }

    async call(api, data) {
        if (!this.csrf) await this.refreshCsrf();
        const res = await fetch(`${BASE}/api/${api}.php`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': this.csrf, Cookie: this.cookieHeader() },
            body: JSON.stringify(data),
        });
        this.storeCookies(res);
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch (_) { /* réponse non JSON : signalée par l'appelant */ }
        if (json && typeof json.csrf === 'string' && json.csrf) this.csrf = json.csrf;
        return { status: res.status, json, text };
    }
}

async function login(email, password = PASSWORD) {
    const c = new Client();
    const r = await c.call('auth', { action: 'login', email, password });
    assert.equal(r.status, 200, `Connexion ${email} : ${r.text.slice(0, 200)}`);
    return { client: c, res: r.json };
}

const uniq = Date.now().toString(36);
const eleveEmail = `ci-eleve-${uniq}@example.test`;

/** Liste les actions déclarées dans chaque fichier api/*.php. */
function apiActions() {
    const out = {};
    for (const file of fs.readdirSync(path.join(ROOT, 'api'))) {
        if (!file.endsWith('.php') || file === 'session.php' || file === 'upload.php' || file === 'sync.php') continue;
        const src = fs.readFileSync(path.join(ROOT, 'api', file), 'utf8');
        const acts = new Set([...src.matchAll(/case '([a-z_]+)'/g), ...src.matchAll(/\$action === '([a-z_]+)'/g)].map(m => m[1]));
        out[file.slice(0, -4)] = [...acts];
    }
    return out;
}

// Actions qui changent l'état de session ou suppriment : exclues du balayage « charge vide »
const SKIP_IN_SWEEP = new Set(['logout', 'lock_admin', 'lock_session', 'delete', 'purge', 'purge_item', 'toggle', 'revoke', 'save', 'unlock']);

test('Inscription élève et pages principales sans erreur serveur', { skip }, async () => {
    const c = new Client();
    const r = await c.call('auth', { action: 'register', email: eleveEmail, username: `CiEleve${uniq}`, password: PASSWORD });
    assert.equal(r.status, 200, r.text.slice(0, 300));
    assert.equal(r.json.ok, true);
    for (const page of ['/index.php', '/dashboard.php', '/map.php', '/legal.php', '/credits.php']) {
        const p = await c.get(page);
        assert.equal(p.status, 200, `${page} renvoie ${p.status}`);
    }
});

test('Aucune action d\'API ne renvoie d\'erreur 5xx ni de réponse non JSON', { skip }, async () => {
    const actions = apiActions();
    const accounts = [eleveEmail, 'ci-prof1@example.test', 'ci-admin@example.test'];
    const failures = [];
    for (const email of accounts) {
        const { client } = await login(email);
        for (const [api, acts] of Object.entries(actions)) {
            for (const action of acts) {
                if (SKIP_IN_SWEEP.has(action)) continue;
                const r = await client.call(api, { action });
                if (r.status >= 500 || r.json === null) {
                    failures.push(`${email} ${api}.${action} → ${r.status} ${r.text.slice(0, 120)}`);
                }
            }
        }
    }
    assert.deepEqual(failures, []);
});

test('Parcours enseignant complet et cloisonnement entre enseignants', { skip }, async () => {
    const { client: prof } = await login('ci-prof1@example.test');
    const { client: prof2 } = await login('ci-prof2@example.test');
    const { client: eleve } = await login(eleveEmail);

    const created = await prof.call('classes', { action: 'create', nom: `CI ${uniq}`, niveauDefaut: '3eme', matierePrincipale: 'maths', anneeScolaire: '2026-2027' });
    assert.equal(created.status, 200, created.text);
    const classeId = created.json.id;
    assert.ok(classeId > 0 && created.json.code, 'id et code d\'invitation attendus');

    const join = await eleve.call('classes', { action: 'join', code: created.json.code });
    assert.equal(join.status, 200, join.text);

    const members = await prof.call('classes', { action: 'members', classeId });
    assert.equal(members.status, 200, members.text);
    const student = members.json.members.find(m => m.email === eleveEmail);
    assert.ok(student, 'l\'élève doit apparaître dans la classe');
    const joueurId = student.id;

    for (const [action, extra] of [
        ['overview', {}],
        ['class_dashboard', { classeId }],
        ['student_detail', { joueurId }],
        ['note_save', { joueurId, contenu: 'Note CI' }],
        ['student_help', { joueurId, helpType: 'encourage_bonus', xpBonus: 10, coinsBonus: 5, motif: 'CI' }],
        ['export_class_csv', { classeId }],
    ]) {
        const r = await prof.call('teacher', { action, ...extra });
        assert.equal(r.status, 200, `teacher.${action} : ${r.text.slice(0, 200)}`);
    }

    const devoir = await prof.call('assignments', { action: 'create', classeId, titre: 'Mission CI', matiere: 'maths', niveau: '3eme', objectifType: 'stars_count', objectifCible: 3, dateEcheance: '2099-01-01' });
    assert.equal(devoir.status, 200, devoir.text);
    const mine = await eleve.call('assignments', { action: 'my_assignments' });
    assert.ok(mine.json.assignments.some(a => a.titre === 'Mission CI'), 'l\'élève voit la mission');

    const msg = await prof.call('teacher-messages', { action: 'send', classeId, titre: 'Annonce CI', contenu: 'Bonjour' });
    assert.equal(msg.status, 200, msg.text);
    const inbox = await eleve.call('teacher-messages', { action: 'inbox' });
    assert.ok(inbox.json.messages.some(m => m.titre === 'Annonce CI'), 'l\'élève reçoit l\'annonce');

    // Cloisonnement : un autre enseignant n'a accès ni à la classe ni à l'élève
    assert.equal((await prof2.call('teacher', { action: 'class_dashboard', classeId })).status, 403);
    assert.equal((await prof2.call('teacher', { action: 'student_detail', joueurId })).status, 403);
    assert.equal((await prof2.call('classes', { action: 'members', classeId })).status >= 400, true);
    // Un élève n'a pas accès à l'API enseignant
    assert.equal((await eleve.call('teacher', { action: 'overview' })).status >= 400, true);
});

test('Mot de passe provisoire : signalé à la connexion puis levé après changement', { skip }, async () => {
    const { client: prof } = await login('ci-prof1@example.test');
    const created = await prof.call('classes', { action: 'create', nom: `CI temp ${uniq}`, niveauDefaut: '5eme' });
    const classeId = created.json.id;
    const email = `ci-temp-${uniq}@example.test`;
    const st = await prof.call('teacher', { action: 'create_student', classeId, username: `CiTemp${uniq}`, email });
    assert.equal(st.status, 200, st.text);
    const temp = st.json.tempPassword;
    assert.ok(temp, 'mot de passe provisoire attendu');

    const { client: eleve, res } = await login(email, temp);
    assert.equal(res.mustChangePassword, true, 'la connexion doit signaler le changement obligatoire');

    const newPassword = `${PASSWORD}-Nouveau1`;
    const change = await eleve.call('auth', { action: 'profile', patch: { password: newPassword, currentPassword: temp } });
    assert.equal(change.status, 200, change.text.slice(0, 300));
    const me = await eleve.call('auth', { action: 'me' });
    assert.equal(me.json.user.mustChangePassword, false);
});
