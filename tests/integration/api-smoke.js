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
     5. Lot 5 : jetons « rester connecté » révocables (rotation, rejeu, déconnexion,
        tous les appareils, changement de mot de passe) et politique de mot de passe.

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
const { spawnSync } = require('node:child_process');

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
const SKIP_IN_SWEEP = new Set(['logout', 'logout_everywhere', 'revoke_sessions', 'lock_admin', 'lock_session', 'delete', 'purge', 'purge_item', 'toggle', 'revoke', 'save', 'unlock']);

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

// ---------------------------------------------------------------------------
// LOT 1 de corrections de sécurité (décembre 2026)
// ---------------------------------------------------------------------------

test('verify_pin sans PIN configuré : refusé et panneau admin non ouvert (V-02)', { skip }, async () => {
    const { client: admin } = await login('ci-admin@example.test');
    const probe = () => admin.call('members', { action: 'get_game_data', email: 'ci-prof1@example.test' });
    assert.equal((await probe()).status, 200, 'panneau ouvert après connexion par mot de passe');
    const lock = await admin.call('auth', { action: 'lock_admin' });
    assert.equal(lock.status, 200, lock.text.slice(0, 200));
    assert.equal((await probe()).status, 403, 'panneau verrouillé après lock_admin');
    const r = await admin.call('auth', { action: 'verify_pin', pin: '' });
    assert.equal(r.status, 403, r.text.slice(0, 300));
    assert.equal(r.json.ok, false);
    assert.match(r.json.error, /PIN non configuré/);
    assert.equal((await probe()).status, 403, 'verify_pin ne doit PAS rouvrir le panneau');
    // Un enseignant et un élève restent refusés
    const { client: prof } = await login('ci-prof1@example.test');
    assert.equal((await prof.call('auth', { action: 'verify_pin', pin: '1234' })).status, 403);
    // Le déverrouillage légitime exige le mot de passe
    const bad = await admin.call('auth', { action: 'unlock_admin', email: 'ci-admin@example.test', password: 'mauvais-mot-de-passe' });
    assert.equal(bad.status, 401);
    const ok = await admin.call('auth', { action: 'unlock_admin', email: 'ci-admin@example.test', password: PASSWORD });
    assert.equal(ok.status, 200, ok.text.slice(0, 300));
    assert.equal((await probe()).status, 200, 'unlock_admin (mot de passe) rouvre le panneau');
});

test('Signalements : un enseignant ne traite que ses questions et ne voit pas l\'e-mail des élèves (V-05)', { skip }, async () => {
    const { client: prof } = await login('ci-prof1@example.test');
    const { client: prof2 } = await login('ci-prof2@example.test');
    const { client: admin } = await login('ci-admin@example.test');
    const { client: eleve } = await login(eleveEmail);
    const mkQ = (c, label) => c.call('questions', { action: 'create', question: { matiere: 'maths', level: '3eme', type: 'qcm', q: `CI signalement ${label} ${uniq} ?`, opts: ['a', 'b', 'c'], correct: 1 } });
    const qProf = await mkQ(prof, 'prof');
    const qAdmin = await mkQ(admin, 'admin');
    assert.equal(qProf.status, 200, qProf.text);
    assert.equal(qAdmin.status, 200, qAdmin.text);
    const report = async (qid, label) => {
        const r = await eleve.call('quiz', { action: 'report_question', questionId: qid, matiereId: 'maths', niveau: '3eme', questionText: `CI signalement ${label} ${uniq}`, motif: 'faute' });
        assert.equal(r.status, 200, r.text);
    };
    await report(qProf.json.id, 'prof');
    await report(qAdmin.json.id, 'admin');

    const mine = await prof.call('questions', { action: 'list_reports', statut: 'all' });
    assert.equal(mine.status, 200, mine.text);
    const mineIds = mine.json.items.map(i => i.question_id);
    assert.ok(mineIds.includes(qProf.json.id), 'le signalement sur sa question doit apparaître');
    assert.ok(!mineIds.includes(qAdmin.json.id), 'le signalement sur la question d\'un autre ne doit pas apparaître');
    for (const item of mine.json.items) {
        assert.ok(!('joueur_email' in item), 'pas d\'e-mail d\'élève pour un enseignant');
    }
    assert.ok(!mine.text.includes(eleveEmail), 'l\'e-mail de l\'élève ne doit fuiter nulle part');
    assert.ok(mine.json.items.some(i => i.joueur_nom), 'le pseudo reste fourni');

    const all = await admin.call('questions', { action: 'list_reports', statut: 'all' });
    const adminItems = all.json.items.filter(i => [qProf.json.id, qAdmin.json.id].includes(i.question_id));
    assert.equal(adminItems.length >= 2, true);
    assert.ok(adminItems.every(i => i.joueur_email === eleveEmail), 'l\'admin conserve l\'e-mail');

    const repAdmin = adminItems.find(i => i.question_id === qAdmin.json.id);
    const repProf = adminItems.find(i => i.question_id === qProf.json.id);
    // Le prof ne peut ni désactiver ni même traiter le signalement d'une question d'autrui
    const bad = await prof.call('questions', { action: 'resolve_report', id: repAdmin.id, decision: 'corrige', disableQuestion: true });
    assert.equal(bad.status, 403, bad.text);
    const bad2 = await prof2.call('questions', { action: 'resolve_report', id: repProf.id, decision: 'ignore', disableQuestion: true });
    assert.equal(bad2.status, 403, bad2.text);
    const still = await admin.call('questions', { action: 'list_reports', statut: 'ouvert' });
    assert.ok(still.json.items.some(i => i.id === repAdmin.id), 'le signalement refusé reste ouvert');
    const listQ = await admin.call('questions', { action: 'list', filters: { search: `CI signalement admin ${uniq}` }, limit: 5 });
    const adminQ = (listQ.json.items || []).find(i => i.id === qAdmin.json.id);
    if (adminQ) assert.notEqual(Number(adminQ.actif), 0, 'la question de l\'admin doit rester active');

    // Sur sa propre question, le prof peut traiter et désactiver
    const okRes = await prof.call('questions', { action: 'resolve_report', id: repProf.id, decision: 'corrige', disableQuestion: true });
    assert.equal(okRes.status, 200, okRes.text);
    assert.equal(okRes.json.disabledQuestionId, qProf.json.id);
    // L'admin peut tout traiter
    const adm = await admin.call('questions', { action: 'resolve_report', id: repAdmin.id, decision: 'ignore', disableQuestion: false });
    assert.equal(adm.status, 200, adm.text);
});

test('Un admin ne touche au mot de passe d\'un autre admin qu\'en reconfirmant le sien ; mot de passe admin => changement forcé (V-20)', { skip }, async () => {
    const { client: admin } = await login('ci-admin@example.test');
    // Sans confirmation : refusé, aucun mot de passe renvoyé
    const r1 = await admin.call('members', { action: 'reset_temp_password', email: 'ci-admin2@example.test' });
    assert.equal(r1.status, 403, r1.text);
    assert.equal(r1.json.tempPassword, undefined);
    assert.equal(r1.json.reauthRequired, true);
    const r2 = await admin.call('members', { action: 'update', email: 'ci-admin2@example.test', patch: { password: `${PASSWORD}-Hack9` } });
    assert.equal(r2.status, 403, r2.text);
    // Mauvaise confirmation : refusé
    const r3 = await admin.call('members', { action: 'reset_temp_password', email: 'ci-admin2@example.test', confirmPassword: `${PASSWORD}-faux` });
    assert.equal(r3.status, 403, r3.text);
    assert.equal(r3.json.tempPassword, undefined);
    // Le second admin se connecte toujours avec l'ancien mot de passe
    await login('ci-admin2@example.test');
    // Avec SA propre confirmation, l'admin peut réinitialiser (fonction conservée) => changement forcé
    const r4 = await admin.call('members', { action: 'reset_temp_password', email: 'ci-admin2@example.test', confirmPassword: PASSWORD });
    assert.equal(r4.status, 200, r4.text);
    assert.ok(r4.json.tempPassword);
    const a2 = new Client();
    const a2Login = await a2.call('auth', { action: 'login', email: 'ci-admin2@example.test', password: r4.json.tempPassword });
    assert.equal(a2Login.status, 200, a2Login.text);
    assert.equal(JSON.stringify(a2Login.json).includes('"mustChangePassword":true'), true, 'le mot de passe temporaire doit être à changer');

    // Élève : reset temporaire et mot de passe fixé => doit_changer_mdp
    const email = `ci-adminpw-${uniq}@example.test`;
    const c = new Client();
    const reg = await c.call('auth', { action: 'register', email, username: `CiAdminPw${uniq}`, password: PASSWORD });
    assert.equal(reg.status, 200, reg.text);
    const tmp = await admin.call('members', { action: 'reset_temp_password', email });
    assert.equal(tmp.status, 200, tmp.text);
    const l1 = await login(email, tmp.json.tempPassword);
    assert.equal(l1.res.mustChangePassword, true);

    const fixed = `${PASSWORD}-Fixe1`;
    const upd = await admin.call('members', { action: 'update', email, patch: { password: fixed } });
    assert.equal(upd.status, 200, upd.text);
    const l2 = await login(email, fixed);
    assert.equal(l2.res.mustChangePassword, true, 'un mot de passe fixé par un admin doit être changé à la connexion');
});

/** Enregistre des réglages du site comme le panneau admin (configuration_site, modifie_par_admin = 1). */
async function setSiteConfig(admin, config) {
    const r = await admin.call('catalog', { action: 'save_site_config', config });
    assert.equal(r.status, 200, r.text.slice(0, 300));
}

test('Élève ajouté par e-mail puis fiche enregistrée par l\'admin : l\'enseignant ne peut toujours pas réinitialiser son mot de passe (V-01)', { skip }, async () => {
    const { client: prof } = await login('ci-prof1@example.test');
    const { client: admin } = await login('ci-admin@example.test');
    const email = `ci-emailadd-${uniq}@example.test`;
    const reg = await new Client().call('auth', { action: 'register', email, username: `CiMail${uniq}`, password: PASSWORD });
    assert.equal(reg.status, 200, reg.text);

    const cls = await prof.call('classes', { action: 'create', nom: `CI email ${uniq}`, niveauDefaut: '4eme' });
    assert.equal(cls.status, 200, cls.text);
    const classeId = cls.json.id;
    // Depuis le lot 4 (V-04), l'ajout direct par e-mail n'existe plus que si l'admin désactive
    // le réglage « acceptation de l'élève » : on le désactive le temps de ce scénario.
    await setSiteConfig(admin, { teacherEmailAddRequiresConsent: false });
    let add;
    try {
        add = await prof.call('classes', { action: 'add_member', classeId, email });
    } finally {
        await setSiteConfig(admin, { teacherEmailAddRequiresConsent: true });
    }
    assert.equal(add.status, 200, add.text);
    assert.equal(add.json.invited, undefined, 'réglage désactivé : ajout direct, pas d\'invitation');
    const members = await prof.call('classes', { action: 'members', classeId });
    const joueurId = members.json.members.find(m => m.email === email).id;
    const denied = await prof.call('teacher', { action: 'student_reset_temp_password', joueurId });
    assert.equal(denied.status, 403, 'refus attendu avant la fiche admin : ' + denied.text);

    // L'admin enregistre la fiche (mêmes classes) : le marqueur doit être conservé
    const save = await admin.call('members', { action: 'save_game_data', email, data: { classIds: [classeId] } });
    assert.equal(save.status, 200, save.text);
    const still = await prof.call('teacher', { action: 'student_reset_temp_password', joueurId });
    assert.equal(still.status, 403, 'l\'enseignant ne doit toujours pas pouvoir réinitialiser : ' + still.text);

    // Ajout dans une nouvelle classe par l'admin : pas de consentement non plus
    const cls2 = await prof.call('classes', { action: 'create', nom: `CI email2 ${uniq}`, niveauDefaut: '4eme' });
    const save2 = await admin.call('members', { action: 'save_game_data', email, data: { classIds: [cls2.json.id] } });
    assert.equal(save2.status, 200, save2.text);
    const still2 = await prof.call('teacher', { action: 'student_reset_temp_password', joueurId });
    assert.equal(still2.status, 403, still2.text);
    // L'admin, lui, peut réinitialiser
    const adm = await admin.call('teacher', { action: 'student_reset_temp_password', joueurId });
    assert.equal(adm.status, 200, adm.text);
});

// ---------------------------------------------------------------------------
// Espace Enseignant piloté depuis l'admin (v3.3.0)
// ---------------------------------------------------------------------------

test('Droits et limites des enseignants réglés en admin, appliqués par le serveur', { skip }, async () => {
    const { client: admin } = await login('ci-admin@example.test');
    const { client: prof } = await login('ci-prof1@example.test');

    // Un enseignant ne peut ni lire ni modifier ces réglages
    assert.equal((await prof.call('catalog', { action: 'get_teacher_policy' })).status, 403);
    assert.equal((await prof.call('catalog', { action: 'save_teacher_policy', policy: { teacherCanSendMessages: true } })).status, 403);

    const initial = await admin.call('catalog', { action: 'get_teacher_policy' });
    assert.equal(initial.status, 200, initial.text);
    const byKey = Object.fromEntries(initial.json.settings.map(s => [s.key, s]));
    assert.equal(byKey.teacherCanSendMessages.value, true, 'tout est autorisé par défaut');
    assert.equal(byKey.teacherMaxBonusXp.value, 200);

    try {
        // Bornes serveur : impossible de dépasser la limite d'origine
        const saved = await admin.call('catalog', { action: 'save_teacher_policy', policy: {
            teacherCanSendMessages: false, teacherMaxBonusXp: 5000, teacherMaxBonusCoins: 7, teacherCanExportCsv: false,
        } });
        assert.equal(saved.status, 200, saved.text);
        const after = Object.fromEntries(saved.json.settings.map(s => [s.key, s.value]));
        assert.equal(after.teacherMaxBonusXp, 200, 'plafond borné à 200');
        assert.equal(after.teacherMaxBonusCoins, 7);
        assert.equal(after.teacherCanSendMessages, false);

        // La vue d'ensemble du prof transmet les réglages pour masquer les boutons
        const ov = await prof.call('teacher', { action: 'overview' });
        assert.equal(ov.status, 200, ov.text);
        assert.equal(ov.json.policy.canSendMessages, false);
        assert.equal(ov.json.policy.canCreateClasses, true);

        const cls = await prof.call('classes', { action: 'create', nom: `CI policy ${uniq}`, niveauDefaut: '4eme' });
        assert.equal(cls.status, 200, cls.text);
        const classeId = cls.json.id;

        const msg = await prof.call('teacher-messages', { action: 'send', classeId, titre: 'Interdit', contenu: 'x' });
        assert.equal(msg.status, 403, msg.text);
        assert.match(msg.json.error, /désactivé/);
        assert.equal((await prof.call('teacher', { action: 'export_class_csv', classeId })).status, 403);

        // L'administrateur n'est jamais limité
        const admMsg = await admin.call('teacher-messages', { action: 'send', classeId, titre: 'Annonce admin CI', contenu: 'ok' });
        assert.equal(admMsg.status, 200, admMsg.text);

        // Plafond de bonus appliqué
        const email = `ci-policy-${uniq}@example.test`;
        const st = await prof.call('teacher', { action: 'create_student', classeId, username: `CiPol${uniq}`, email });
        assert.equal(st.status, 200, st.text);
        const members = await prof.call('classes', { action: 'members', classeId });
        const joueurId = members.json.members.find(m => m.email === email).id;
        const bonus = await prof.call('teacher', { action: 'student_help', joueurId, helpType: 'encourage_bonus', xpBonus: 150, coinsBonus: 90, motif: 'CI' });
        assert.equal(bonus.status, 200, bonus.text);
        assert.equal(bonus.json.awardedXp, 150);
        assert.equal(bonus.json.awardedCoins, 7, 'pièces plafonnées par le réglage admin');

        // Nombre maximal de classes par enseignant
        const lim = await admin.call('catalog', { action: 'save_teacher_policy', policy: { maxClasses: 1 } });
        assert.equal(lim.status, 200, lim.text);
        const over = await prof.call('classes', { action: 'create', nom: `CI policy 2 ${uniq}` });
        assert.equal(over.status, 403, over.text);
        assert.match(over.json.error, /classe\(s\) active\(s\) maximum/);
    } finally {
        const values = {};
        for (const s of initial.json.settings) values[s.key] = s.default;
        const reset = await admin.call('catalog', { action: 'save_teacher_policy', policy: values });
        assert.equal(reset.status, 200, reset.text);
    }
    const msgOk = await prof.call('teacher', { action: 'overview' });
    assert.equal(msgOk.json.policy.canSendMessages, true, 'réglages rétablis');
});

test('Matières alignées sur le programme officiel (SQL)', { skip }, async () => {
    const { client: admin } = await login('ci-admin@example.test');
    const all = await admin.call('catalog', { action: 'get_all' });
    assert.equal(all.status, 200, all.text.slice(0, 200));
    const subjects = all.json.subjectsAll || [];
    const ids = subjects.map(s => s.id);
    for (const id of ['snt', 'ens_sci', 'eps', 'lca']) {
        assert.ok(ids.includes(id), `matière ${id} attendue`);
    }
    const techno = subjects.find(s => s.id === 'techno');
    assert.ok(techno && !techno.allowedNiveaux.includes('6eme'), 'Technologie retirée de la 6e');
});

test('Recalcul des chapitres : lecture, application avec sauvegarde, restauration', { skip }, async () => {
    const { client: admin } = await login('ci-admin@example.test');
    const old = 'Arithmétique et nombres premiers · 3/12';
    const created = await admin.call('questions', { action: 'create', question: {
        matiere: 'maths', level: '3eme', type: 'qcm', chapitre: old,
        q: `Résous l'équation 3x + 6 = 15 (${uniq}). Que vaut x ?`, opts: ['3', '5', '7'], correct: 0,
    } });
    assert.equal(created.status, 200, created.text.slice(0, 200));
    const id = created.json.id;

    const src = await admin.call('questions', { action: 'recalc_chapters_source', source: 'manual', matiere: 'maths', afterId: id - 1, limit: 5 });
    assert.equal(src.status, 200, src.text.slice(0, 200));
    const row = src.json.items.find(r => r.id === id);
    assert.ok(row, 'la question créée doit être lue');
    assert.equal(row.chapitre, old);

    const applied = await admin.call('questions', { action: 'recalc_chapters_apply', changes: [{ id, chapitre: 'Développement, factorisation et équations' }] });
    assert.equal(applied.status, 200, applied.text.slice(0, 200));
    assert.equal(applied.json.updated, 1);
    assert.match(applied.json.backup, /^chapitres-\d{8}-\d{6}-[0-9a-f]{6}\.json$/);

    const after = await admin.call('questions', { action: 'recalc_chapters_source', source: 'manual', afterId: id - 1, limit: 1 });
    assert.equal(after.json.items[0].chapitre, 'Développement, factorisation et équations');

    const restored = await admin.call('questions', { action: 'recalc_chapters_restore', backup: applied.json.backup });
    assert.equal(restored.json.restored, 1);
    const back = await admin.call('questions', { action: 'recalc_chapters_source', source: 'manual', afterId: id - 1, limit: 1 });
    assert.equal(back.json.items[0].chapitre, old);

    // Un enseignant n'a pas accès au recalcul ; un nom de sauvegarde forgé est refusé
    const { client: prof } = await login('ci-prof1@example.test');
    assert.equal((await prof.call('questions', { action: 'recalc_chapters_apply', changes: [{ id, chapitre: 'x' }] })).status, 403);
    assert.equal((await admin.call('questions', { action: 'recalc_chapters_restore', backup: '../../includes/config.local.json' })).status, 400);
});

test('Qualité & système : couverture, contrôle qualité, schéma, sauvegardes, journal d\'erreurs', { skip }, async () => {
    const { client: admin } = await login('ci-admin@example.test');

    const cov = await admin.call('admin-tools', { action: 'coverage' });
    assert.equal(cov.status, 200, cov.text.slice(0, 200));
    assert.ok(Array.isArray(cov.json.cells) && Array.isArray(cov.json.gaps));
    assert.ok(cov.json.gaps.some(g => g.matiere === 'snt'), 'une matière sans question SQL doit apparaître dans les trous');

    // Question défectueuse : chapitre hérité « · n/m » de l'ancien import
    const bad = await admin.call('questions', { action: 'create', question: {
        matiere: 'maths', level: '4eme', type: 'qcm', chapitre: 'Théorème de Pythagore · 2/9',
        q: `CI qualité ${uniq} : combien font 2 + 2 ?`, opts: ['4', '3', '5'], correct: 0,
    } });
    assert.equal(bad.status, 200, bad.text.slice(0, 200));
    const scan = await admin.call('admin-tools', { action: 'quality_scan', matiere: 'maths', level: '4eme', issue: 'chapitre_herite' });
    assert.equal(scan.status, 200, scan.text.slice(0, 200));
    assert.ok(scan.json.items.some(i => i.id === bad.json.id), 'la question défectueuse doit être signalée');

    const dis = await admin.call('admin-tools', { action: 'quality_bulk', op: 'disable', ids: [bad.json.id] });
    assert.equal(dis.json.affected, 1);
    const ch = await admin.call('admin-tools', { action: 'quality_bulk', op: 'chapter', ids: [bad.json.id], chapitre: 'Théorème de Pythagore' });
    assert.equal(ch.json.affected, 1);

    const schema = await admin.call('admin-tools', { action: 'schema_report' });
    assert.equal(schema.status, 200, schema.text.slice(0, 200));
    assert.deepEqual(schema.json.missingTables, []);
    assert.deepEqual(schema.json.columnDiffs, [], 'une base migrée doit correspondre exactement à sql/schema.sql');

    assert.equal((await admin.call('admin-tools', { action: 'backup_create' })).status, 403, 'mot de passe obligatoire');
    const created = await admin.call('admin-tools', { action: 'backup_create', confirmPassword: PASSWORD });
    assert.equal(created.status, 200, created.text.slice(0, 200));
    const list = await admin.call('admin-tools', { action: 'backups_list' });
    assert.ok(list.json.backups.some(b => b.name === created.json.name));
    const dl = await admin.call('admin-tools', { action: 'backup_download', name: created.json.name, confirmPassword: PASSWORD });
    assert.equal(dl.status, 200);
    assert.equal(dl.json, null, 'le téléchargement est un flux binaire');
    assert.equal((await admin.call('admin-tools', { action: 'backup_download', name: '../includes/config.php', confirmPassword: PASSWORD })).status, 404);

    const log = await admin.call('admin-tools', { action: 'error_log', lines: 20 });
    assert.equal(log.status, 200, log.text.slice(0, 200));
    assert.ok(Array.isArray(log.json.lines));

    const { client: prof } = await login('ci-prof1@example.test');
    assert.equal((await prof.call('admin-tools', { action: 'coverage' })).status, 403, 'réservé aux admins');
    await admin.call('admin-tools', { action: 'quality_bulk', op: 'delete', ids: [bad.json.id] });
});

/** Code TOTP (RFC 6238, SHA-1, 30 s, 6 chiffres) calculé comme une application d'authentification. */
function totpCode(secretB32, counter) {
    const crypto = require('node:crypto');
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = '';
    for (const ch of secretB32.replace(/\s+/g, '')) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
    const bytes = [];
    for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
    const msg = Buffer.alloc(8);
    msg.writeUInt32BE(counter, 4);
    const h = crypto.createHmac('sha1', Buffer.from(bytes)).update(msg).digest();
    const o = h[19] & 0x0f;
    const num = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
    return String(num % 1000000).padStart(6, '0');
}

test('Double authentification admin : activation, connexion avec code, anti-rejeu, désactivation', { skip }, async () => {
    const email = 'ci-admin3@example.test';
    const { client: a } = await login(email);
    assert.equal((await a.call('auth', { action: 'totp_status' })).json.enabled, false);
    const setup = await a.call('auth', { action: 'totp_setup' });
    assert.equal(setup.status, 200, setup.text.slice(0, 200));
    assert.match(setup.json.uri, /^otpauth:\/\/totp\/EduQuest/);
    const t = Math.floor(Date.now() / 1000 / 30);
    assert.equal((await a.call('auth', { action: 'totp_enable', code: '000000' })).status, 400);
    const en = await a.call('auth', { action: 'totp_enable', code: totpCode(setup.json.secret, t) });
    assert.equal(en.status, 200, en.text.slice(0, 200));

    // Nouvelle connexion : le jeu s'ouvre, pas le panneau
    const c = new Client();
    const r = await c.call('auth', { action: 'login', email, password: PASSWORD });
    assert.equal(r.status, 200, r.text.slice(0, 200));
    assert.equal(r.json.totpRequired, true);
    assert.equal(r.json.adminPanelUnlocked, false);
    assert.equal((await c.call('admin-tools', { action: 'coverage' })).status, 403, 'panneau fermé sans code');
    assert.equal((await c.call('auth', { action: 'verify_pin', pin: '1234' })).status, 403, 'le PIN seul ne suffit plus');
    const noCode = await c.call('auth', { action: 'unlock_admin', email, password: PASSWORD });
    assert.equal(noCode.status, 401);
    assert.equal(noCode.json.totpRequired, true);
    // Le code de la période t a servi à l'activation : rejoué, il est refusé
    assert.equal((await c.call('auth', { action: 'unlock_admin', email, password: PASSWORD, totp: totpCode(setup.json.secret, t) })).status, 401, 'anti-rejeu');
    const ok = await c.call('auth', { action: 'unlock_admin', email, password: PASSWORD, totp: totpCode(setup.json.secret, t + 1) });
    assert.equal(ok.status, 200, ok.text.slice(0, 200));
    assert.equal((await c.call('admin-tools', { action: 'coverage' })).status, 200, 'panneau ouvert avec le code');

    // Un autre admin la réinitialise (mot de passe exigé), le compte revient à la normale
    const { client: other } = await login('ci-admin4@example.test');
    assert.equal((await other.call('auth', { action: 'totp_disable', email, confirmPassword: 'faux' })).status, 403);
    assert.equal((await other.call('auth', { action: 'totp_disable', email, confirmPassword: PASSWORD })).status, 200);
    const again = await new Client().call('auth', { action: 'login', email, password: PASSWORD });
    assert.equal(again.json.totpRequired, false);
});

test('Mot de passe oublié : demande tracée, visible par l\'admin, mot de passe temporaire puis clôture', { skip }, async () => {
    const anon = new Client();
    const unknown = await anon.call('auth', { action: 'forgot_password', email: `inconnu-${uniq}@example.test` });
    const known = await anon.call('auth', { action: 'forgot_password', email: 'ci-prof2@example.test' });
    assert.equal(unknown.status, 200, unknown.text.slice(0, 200));
    assert.equal(known.status, 200, known.text.slice(0, 200));
    assert.equal(unknown.json.message, known.json.message, 'aucun indice sur l\'existence du compte');

    const { client: admin } = await login('ci-admin@example.test');
    const list = await admin.call('admin-tools', { action: 'reset_requests' });
    const req = list.json.items.find(i => i.email === 'ci-prof2@example.test');
    assert.ok(req, 'la demande doit apparaître dans le panneau');
    const close = await admin.call('admin-tools', { action: 'reset_request_close', cible: req.cible });
    assert.equal(close.status, 200);
    const after = await admin.call('admin-tools', { action: 'reset_requests' });
    assert.ok(!after.json.items.some(i => i.email === 'ci-prof2@example.test'), 'demande close');
    assert.equal((await admin.call('admin-tools', { action: 'reset_request_close', cible: '1 OR 1=1' })).status, 400);
});

test('Questions SQL des pages servies par questions-data.php (cache ETag, sans réponses)', { skip }, async () => {
    const { client: admin } = await login('ci-admin@example.test');
    await admin.call('questions', { action: 'create', question: {
        matiere: 'maths', level: '5eme', type: 'qcm', q: `CI cache ${uniq} : combien font 3 + 4 ?`, opts: ['7', '6', '8'], correct: 0,
    } });
    const page = await admin.get('/map.php?matiere=maths');
    assert.equal(page.status, 200);
    const m = page.text.match(/<script src="(questions-data\.php\?[^"]+)"><\/script>/);
    assert.ok(m, 'map.php doit charger questions-data.php');
    assert.ok(!/"questions":\[\{/.test(page.text), 'plus de questions recopiées dans la page');
    const url = '/' + m[1].replace(/&amp;/g, '&');
    const res = await fetch(BASE + url, { headers: { Cookie: admin.cookieHeader() } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control') || '', /private, max-age=/);
    const etag = res.headers.get('etag');
    const body = await res.text();
    assert.match(body, /^window\.EDUQUEST_SERVER = /);
    assert.ok(body.includes(`CI cache ${uniq}`), 'la question active est servie');
    assert.ok(!/"correct"|"accepted"|"exp"/.test(body), 'aucune bonne réponse ni explication');
    const again = await fetch(BASE + url, { headers: { Cookie: admin.cookieHeader(), 'If-None-Match': etag } });
    assert.equal(again.status, 304, 'revalidation sans retéléchargement');
});

// ---------------------------------------------------------------------------
// LOT 4 de corrections de sécurité (décembre 2026) : consentement de l'élève,
// join réservé aux élèves, codes de classe, expiration du mot de passe temporaire
// ---------------------------------------------------------------------------

/** Lit (show) ou fait expirer (expire) le mot de passe temporaire d'un compte de test, en base. */
function tempPasswordExpiry(mode, email) {
    const r = spawnSync('php', [path.join(ROOT, 'tests/integration/temp-password-expiry.php'), mode, email], { encoding: 'utf8', env: process.env });
    assert.equal(r.status, 0, `temp-password-expiry.php ${mode} : ${r.stderr || r.stdout}`);
    return JSON.parse(r.stdout);
}

async function registerStudent(label) {
    const email = `ci-${label}-${uniq}@example.test`;
    const c = new Client();
    const r = await c.call('auth', { action: 'register', email, username: `Ci${label}${uniq}`, password: PASSWORD });
    assert.equal(r.status, 200, r.text.slice(0, 300));
    return { email, client: c, id: r.json.user.id, username: r.json.user.username };
}

test('Ajout par e-mail = invitation : aucune donnée ni action avant l\'accord de l\'élève, puis accès après acceptation (V-04)', { skip }, async () => {
    const { client: prof } = await login('ci-prof1@example.test');
    const stu = await registerStudent('invite');
    const cls = await prof.call('classes', { action: 'create', nom: `CI invitation ${uniq}`, niveauDefaut: '4eme' });
    assert.equal(cls.status, 200, cls.text);
    const classeId = cls.json.id;

    const add = await prof.call('classes', { action: 'add_member', classeId, email: stu.email, alignLevel: true });
    assert.equal(add.status, 200, add.text);
    assert.equal(add.json.invited, true, 'un compte existant ajouté par e-mail doit recevoir une invitation');
    assert.equal(add.json.invitation.statut, 'en_attente');
    assert.equal(add.json.member, undefined);
    // Second ajout : l'invitation reste unique
    const again = await prof.call('classes', { action: 'add_member', classeId, email: stu.email });
    assert.equal(again.json.invited, true);
    assert.equal(again.json.already, true);

    // L'enseignant voit seulement « invitation envoyée » : pseudo + statut
    const members = await prof.call('classes', { action: 'members', classeId });
    assert.equal(members.status, 200, members.text);
    assert.ok(!members.json.members.some(m => m.email === stu.email), 'pas encore membre');
    assert.equal(members.json.invitations.length, 1);
    assert.deepEqual(Object.keys(members.json.invitations[0]).sort(), ['id', 'inviteLe', 'statut', 'username']);
    assert.equal(members.json.invitations[0].username, stu.username);
    assert.ok(!members.text.includes(stu.email), 'l\'e-mail de l\'élève ne figure pas dans la liste');
    const dash = await prof.call('teacher', { action: 'class_dashboard', classeId });
    assert.equal(dash.status, 200, dash.text);
    assert.equal(dash.json.kpis.totalStudents, 0);
    assert.equal(dash.json.invitations.length, 1);
    assert.ok(!dash.text.includes(stu.email), 'aucune donnée de l\'élève dans le tableau de bord');
    const csv = await prof.call('teacher', { action: 'export_class_csv', classeId });
    assert.ok(!csv.text.includes(stu.email), 'aucune donnée de l\'élève dans l\'export');

    // Aucune action possible sur l'élève tant que l'invitation est en attente
    const joueurId = stu.id;
    for (const [api, payload] of [
        ['teacher', { action: 'student_detail', joueurId }],
        ['teacher', { action: 'student_reset_temp_password', joueurId }],
        ['teacher', { action: 'student_update_level', joueurId, niveau: '3eme' }],
        ['teacher', { action: 'student_help', joueurId, helpType: 'encourage_bonus', xpBonus: 10, coinsBonus: 5, motif: 'CI' }],
        ['teacher', { action: 'note_save', joueurId, contenu: 'Note CI' }],
        ['teacher-messages', { action: 'send', joueurId, classeId, titre: 'Message privé CI', contenu: 'Bonjour' }],
    ]) {
        const r = await prof.call(api, payload);
        assert.equal(r.status, 403, `${api}.${payload.action} doit être refusé avant acceptation : ${r.text.slice(0, 200)}`);
    }
    // Les annonces de classe ne parviennent pas non plus à l'élève invité
    const annonce = await prof.call('teacher-messages', { action: 'send', classeId, titre: `Annonce invitation ${uniq}`, contenu: 'Bonjour' });
    assert.equal(annonce.status, 200, annonce.text);
    const inbox0 = await stu.client.call('teacher-messages', { action: 'inbox' });
    assert.ok(!inbox0.json.messages.some(m => m.titre === `Annonce invitation ${uniq}`), 'pas d\'annonce avant acceptation');

    // L'élève voit l'invitation
    const mine = await stu.client.call('classes', { action: 'my_classes' });
    assert.equal(mine.status, 200, mine.text);
    assert.ok(!mine.json.classes.some(c => c.id === classeId), 'pas encore dans ses classes');
    const inv = mine.json.invitations.find(i => i.classe_id === classeId);
    assert.ok(inv, 'l\'invitation doit apparaître pour l\'élève');
    assert.equal(inv.prof_nom, 'CiProf1');

    // Un autre élève ne peut ni accepter ni refuser cette invitation
    const { client: other } = await login(eleveEmail);
    assert.equal((await other.call('classes', { action: 'accept_invitation', invitationId: inv.id })).status, 404);
    assert.equal((await other.call('classes', { action: 'decline_invitation', invitationId: inv.id })).status, 404);

    // Acceptation : inscription active, l'enseignant voit la fiche
    const acc = await stu.client.call('classes', { action: 'accept_invitation', invitationId: inv.id });
    assert.equal(acc.status, 200, acc.text);
    assert.equal(acc.json.classe.id, classeId);
    const after = await prof.call('classes', { action: 'members', classeId });
    assert.ok(after.json.members.some(m => m.email === stu.email), 'membre après acceptation');
    assert.equal(after.json.invitations.length, 0);
    const detail = await prof.call('teacher', { action: 'student_detail', joueurId });
    assert.equal(detail.status, 200, detail.text.slice(0, 200));
    assert.equal(detail.json.student.niveau, '4eme', 'niveau aligné à l\'acceptation (alignLevel)');
    const msg = await prof.call('teacher-messages', { action: 'send', joueurId, classeId, titre: 'Message privé CI', contenu: 'Bonjour' });
    assert.equal(msg.status, 200, msg.text);
    const mine2 = await stu.client.call('classes', { action: 'my_classes' });
    assert.ok(mine2.json.classes.some(c => c.id === classeId));
    assert.equal(mine2.json.invitations.length, 0);
    // L'invitation n'est plus utilisable
    assert.equal((await stu.client.call('classes', { action: 'accept_invitation', invitationId: inv.id })).status, 404);
});

test('Invitation refusée ou annulée : aucun lien avec l\'enseignant ; import par lot = invitations (V-04)', { skip }, async () => {
    const { client: prof2 } = await login('ci-prof2@example.test');
    const stu = await registerStudent('refus');
    const cls = await prof2.call('classes', { action: 'create', nom: `CI refus ${uniq}` });
    const classeId = cls.json.id;

    const batch = await prof2.call('classes', { action: 'add_members_batch', classeId, emails: `${stu.email}\nci-inconnu-${uniq}@example.test` });
    assert.equal(batch.status, 200, batch.text);
    assert.equal(batch.json.addedCount, 0, 'aucun ajout direct');
    assert.equal(batch.json.invitedCount, 1);
    assert.equal(batch.json.notFound.length, 1);

    const mine = await stu.client.call('classes', { action: 'my_classes' });
    const inv = mine.json.invitations.find(i => i.classe_id === classeId);
    assert.ok(inv);
    const dec = await stu.client.call('classes', { action: 'decline_invitation', invitationId: inv.id });
    assert.equal(dec.status, 200, dec.text);
    const members = await prof2.call('classes', { action: 'members', classeId });
    assert.equal(members.json.members.length, 0);
    assert.equal(members.json.invitations.length, 0, 'invitation supprimée après refus');
    assert.equal((await prof2.call('teacher', { action: 'student_detail', joueurId: stu.id })).status, 403);
    assert.equal((await prof2.call('teacher-messages', { action: 'send', joueurId: stu.id, classeId, titre: 'Privé', contenu: 'Bonjour' })).status, 403);
    assert.equal((await stu.client.call('classes', { action: 'my_classes' })).json.invitations.length, 0);

    // Annulation par l'enseignant
    const re = await prof2.call('classes', { action: 'add_member', classeId, email: stu.email });
    assert.equal(re.json.invited, true);
    const pend = await prof2.call('classes', { action: 'members', classeId });
    const { client: prof1 } = await login('ci-prof1@example.test');
    assert.ok((await prof1.call('classes', { action: 'cancel_invitation', classeId, invitationId: pend.json.invitations[0].id })).status >= 400, 'un autre enseignant ne peut pas annuler');
    const cancel = await prof2.call('classes', { action: 'cancel_invitation', classeId, invitationId: pend.json.invitations[0].id });
    assert.equal(cancel.status, 200, cancel.text);
    assert.equal((await stu.client.call('classes', { action: 'my_classes' })).json.invitations.length, 0);

    // Rejoindre par code reste immédiat (et efface une éventuelle invitation en attente)
    await prof2.call('classes', { action: 'add_member', classeId, email: stu.email });
    const join = await stu.client.call('classes', { action: 'join', code: cls.json.code });
    assert.equal(join.status, 200, join.text);
    const m2 = await prof2.call('classes', { action: 'members', classeId });
    assert.ok(m2.json.members.some(m => m.email === stu.email));
    assert.equal(m2.json.invitations.length, 0);

    // L'admin ajoute directement (pas d'invitation)
    const { client: admin } = await login('ci-admin@example.test');
    const viaAdmin = await admin.call('classes', { action: 'add_member', classeId, email: eleveEmail });
    assert.equal(viaAdmin.status, 200, viaAdmin.text);
    assert.equal(viaAdmin.json.invited, undefined);
    assert.ok((await prof2.call('classes', { action: 'members', classeId })).json.members.some(m => m.email === eleveEmail));
});

test('join réservé aux élèves (V-32) ; nouveaux codes de classe à 8 caractères aléatoires (V-24)', { skip }, async () => {
    const { client: prof } = await login('ci-prof1@example.test');
    const { client: prof2 } = await login('ci-prof2@example.test');
    const { client: admin } = await login('ci-admin@example.test');
    const cls = await prof.call('classes', { action: 'create', nom: `Classe Code ${uniq}` });
    const codeRe = /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/;
    assert.match(cls.json.code, codeRe, 'nouveau code : 8 caractères aléatoires sans caractères ambigus');
    assert.ok(!cls.json.code.startsWith('CLAS'), 'le nom de la classe n\'entre plus dans le code');
    const regen = await prof.call('classes', { action: 'regen_code', id: cls.json.id });
    assert.match(regen.json.code, codeRe);
    const dup = await prof.call('classes', { action: 'duplicate', id: cls.json.id });
    assert.match(dup.json.code, codeRe);

    for (const c of [prof2, admin]) {
        const r = await c.call('classes', { action: 'join', code: regen.json.code });
        assert.equal(r.status, 403, r.text);
    }
    const members = await prof.call('classes', { action: 'members', classeId: cls.json.id });
    assert.equal(members.json.members.length, 0, 'ni enseignant ni admin inscrit');

    // Un élève rejoint, y compris en tapant le code sans tiret
    const { client: stuClient } = await login(eleveEmail);
    const join = await stuClient.call('classes', { action: 'join', code: regen.json.code.replace('-', '').toLowerCase() });
    assert.equal(join.status, 200, join.text);
    assert.equal(join.json.classe.id, cls.json.id);
});

test('Mot de passe temporaire : expiration réglable par l\'admin, connexion refusée une fois expiré (V-19)', { skip }, async () => {
    const { client: admin } = await login('ci-admin@example.test');
    const { client: prof } = await login('ci-prof1@example.test');
    const cls = await prof.call('classes', { action: 'create', nom: `CI ttl ${uniq}` });
    const email = `ci-ttl-${uniq}@example.test`;
    await setSiteConfig(admin, { tempPasswordTtlHours: 5 });
    let st;
    try {
        st = await prof.call('teacher', { action: 'create_student', classeId: cls.json.id, username: `CiTtl${uniq}`, email });
    } finally {
        await setSiteConfig(admin, { tempPasswordTtlHours: 72 });
    }
    assert.equal(st.status, 200, st.text);
    const left = tempPasswordExpiry('show', email).secondsLeft;
    assert.ok(left > 5 * 3600 - 120 && left <= 5 * 3600 + 5, `expiration à 5 h attendue (reste ${left} s)`);

    // Avant expiration : connexion acceptée (changement obligatoire)
    const before = await login(email, st.json.tempPassword);
    assert.equal(before.res.mustChangePassword, true);

    // Après expiration : refus clair, sans ouvrir de session
    tempPasswordExpiry('expire', email);
    const c = new Client();
    const r = await c.call('auth', { action: 'login', email, password: st.json.tempPassword });
    assert.equal(r.status, 403, r.text.slice(0, 300));
    assert.equal(r.json.tempPasswordExpired, true);
    assert.match(r.json.error, /expiré/);
    assert.equal((await c.call('auth', { action: 'me' })).json.user ?? null, null, 'aucune session ouverte');
    // Une session ouverte avant l'expiration ne peut plus s'en servir pour fixer le mot de passe
    const late = await before.client.call('auth', { action: 'profile', patch: { password: `${PASSWORD}-Tard1`, currentPassword: st.json.tempPassword } });
    assert.equal(late.status, 403, late.text.slice(0, 300));
    // Un mauvais mot de passe reste « incorrect » (pas d'oracle sur l'expiration)
    const bad = await new Client().call('auth', { action: 'login', email, password: 'pas-le-bon-1' });
    assert.equal(bad.status, 401);

    // Nouveau mot de passe temporaire (72 h par défaut) : la connexion refonctionne
    const reset = await prof.call('teacher', { action: 'student_reset_temp_password', joueurId: st.json.student.id });
    assert.equal(reset.status, 200, reset.text);
    const left72 = tempPasswordExpiry('show', email).secondsLeft;
    assert.ok(left72 > 72 * 3600 - 120 && left72 <= 72 * 3600 + 5, `72 h par défaut (reste ${left72} s)`);
    const again = await login(email, reset.json.tempPassword);
    const change = await again.client.call('auth', { action: 'profile', patch: { password: `${PASSWORD}-Final1`, currentPassword: reset.json.tempPassword } });
    assert.equal(change.status, 200, change.text.slice(0, 300));
    assert.equal(tempPasswordExpiry('show', email).expiresAt, null, 'expiration effacée après le choix d\'un mot de passe définitif');
    await login(email, `${PASSWORD}-Final1`);

    // Chemins admin : reset_temp_password et mot de passe fixé posent aussi l'expiration
    const adm = await admin.call('members', { action: 'reset_temp_password', email });
    assert.equal(adm.status, 200, adm.text);
    assert.ok(tempPasswordExpiry('show', email).secondsLeft > 0);
    await admin.call('members', { action: 'update', email, patch: { password: `${PASSWORD}-Fixe2` } });
    tempPasswordExpiry('expire', email);
    assert.equal((await new Client().call('auth', { action: 'login', email, password: `${PASSWORD}-Fixe2` })).status, 403);
});

// ---------------------------------------------------------------------------
// LOT 5 de corrections de sécurité (décembre 2026) : jetons « rester connecté »
// révocables (V-06) et politique des nouveaux mots de passe (V-21)
// ---------------------------------------------------------------------------

const REM = 'EDUQUEST_REM';
const REM_FORMAT = /^[a-f0-9]{24}:[a-f0-9]{64}$/;

/** Valeur du cookie persistant telle que PHP la lit (setcookie encode « : » en %3A). */
const remOf = c => decodeURIComponent(c.cookies.get(REM) || '');

/**
 * Compte élève créé par l'admin (même politique de mot de passe que l'inscription, sans consommer
 * le quota de 10 inscriptions par IP et par heure), puis connecté : renvoie aussi son client.
 */
async function adminCreatedStudent(label) {
    const email = `ci-${label}-${uniq}@example.test`;
    const { client: admin } = await login('ci-admin@example.test');
    const r = await admin.call('members', { action: 'create', email, username: `Ci${label}${uniq}`, password: PASSWORD, role: 'eleve' });
    assert.equal(r.status, 200, r.text.slice(0, 300));
    const { client } = await login(email);
    return { email, client };
}

/** Nouveau navigateur sans cookie de session PHP, avec seulement le cookie persistant donné. */
function deviceWithRem(rem) {
    const c = new Client();
    c.cookies.set(REM, rem);
    return c;
}

/** Ouvre une session à partir du seul cookie persistant ; renvoie l'utilisateur (ou null) et le client. */
async function restoreWith(rem) {
    const c = deviceWithRem(rem);
    const { text } = await c.get('/api/session.php');
    const json = JSON.parse(text);
    c.csrf = json.csrf;
    return { client: c, user: json.user };
}

test('Rester connecté : nouveau format, restauration avec rotation du validateur, rejeu refusé, déconnexion (V-06)', { skip }, async () => {
    const stu = await adminCreatedStudent('rem');
    const rem0 = stu.client.cookies.get(REM);
    assert.match(remOf(stu.client), REM_FORMAT, 'cookie persistant au nouveau format selecteur:validateur');
    assert.doesNotMatch(rem0, /^v2:/);

    // Nouvelle session (sans cookie PHP) : restaurée, validateur tourné, nouvel identifiant de session
    const r1 = await restoreWith(rem0);
    assert.equal(r1.user && r1.user.email, stu.email, 'session restaurée depuis le cookie persistant');
    const rem1 = r1.client.cookies.get(REM);
    assert.match(remOf(r1.client), REM_FORMAT);
    assert.notEqual(rem1, rem0, 'le validateur doit tourner à chaque restauration');
    assert.equal(remOf(r1.client).split(':')[0], decodeURIComponent(rem0).split(':')[0], 'même sélecteur (même appareil)');
    assert.equal((await r1.client.call('auth', { action: 'me' })).json.user.email, stu.email);
    // Le cookie ne restaure jamais le panneau admin
    assert.equal((await r1.client.call('auth', { action: 'me' })).json.adminPanelUnlocked, false);

    // Rejeu : après une nouvelle rotation, le validateur d'origine (deux générations) est refusé
    const r2 = await restoreWith(rem1);
    assert.equal(r2.user && r2.user.email, stu.email);
    const rem2 = r2.client.cookies.get(REM);
    assert.notEqual(rem2, rem1);
    const replay = await restoreWith(rem0);
    assert.equal(replay.user, null, 'ancien validateur rejoué : refusé');
    // Le rejeu d'un validateur périmé est traité comme un vol : le jeton de l'appareil est supprimé
    assert.equal((await restoreWith(rem2)).user, null, 'jeton supprimé après rejeu');

    // Déconnexion : le cookie persistant de l'appareil est révoqué en base
    const { client: dev } = await login(stu.email);
    const remDev = dev.cookies.get(REM);
    assert.match(remOf(dev), REM_FORMAT);
    const out = await dev.call('auth', { action: 'logout' });
    assert.equal(out.status, 200, out.text);
    assert.equal(dev.cookies.has(REM), false, 'cookie effacé du navigateur');
    assert.equal((await restoreWith(remDev)).user, null, 'cookie copié avant la déconnexion : refusé');
});

test('Déconnecter tous mes appareils, changement de mot de passe, admin : tous les cookies persistants refusés (V-06)', { skip }, async () => {
    const stu = await adminCreatedStudent('remall');
    const a = await login(stu.email);
    const b = await login(stu.email);
    const remA = a.client.cookies.get(REM);
    const remB = b.client.cookies.get(REM);
    assert.ok(remA && remB && remA !== remB, 'un jeton par appareil');

    const res = await stu.client.call('auth', { action: 'logout_everywhere' });
    assert.equal(res.status, 200, res.text);
    assert.ok(res.json.revokedDevices >= 3, `tous les jetons du compte supprimés (${res.json.revokedDevices})`);
    for (const rem of [remA, remB]) {
        assert.equal((await restoreWith(rem)).user, null, 'cookie persistant d\'un autre appareil refusé');
    }
    // Les sessions PHP déjà ouvertes sur les autres appareils sont fermées aussi
    assert.equal((await a.client.call('auth', { action: 'me' })).json.user, null);
    assert.equal((await b.client.call('auth', { action: 'me' })).json.user, null);
    // L'appareil courant reste connecté, avec un jeton neuf
    assert.equal((await stu.client.call('auth', { action: 'me' })).json.user.email, stu.email);
    const remHere = stu.client.cookies.get(REM);
    assert.match(remOf(stu.client), REM_FORMAT);
    assert.equal((await restoreWith(remHere)).user.email, stu.email);

    // Changement de mot de passe : les jetons des autres appareils tombent
    const c = await login(stu.email);
    const remC = c.client.cookies.get(REM);
    const newPw = `${PASSWORD}-Rem5`;
    const ch = await stu.client.call('auth', { action: 'profile', patch: { password: newPw, currentPassword: PASSWORD } });
    assert.equal(ch.status, 200, ch.text.slice(0, 300));
    assert.equal((await restoreWith(remC)).user, null, 'cookie persistant refusé après changement de mot de passe');
    assert.equal((await c.client.call('auth', { action: 'me' })).json.user, null, 'session ouverte fermée');
    assert.equal((await stu.client.call('auth', { action: 'me' })).json.user.email, stu.email, 'l\'appareil qui change le mot de passe reste connecté');

    // Admin : « déconnecter tous ses appareils » depuis la fiche membre, et suspension
    const d = await login(stu.email, newPw);
    const remD = d.client.cookies.get(REM);
    const { client: admin } = await login('ci-admin@example.test');
    const rv = await admin.call('members', { action: 'revoke_sessions', email: stu.email });
    assert.equal(rv.status, 200, rv.text);
    assert.equal((await restoreWith(remD)).user, null, 'jeton révoqué par l\'admin');
    assert.equal((await d.client.call('auth', { action: 'me' })).json.user, null);
    // Un élève ou un enseignant ne peut pas révoquer les appareils d'un autre compte
    const { client: prof } = await login('ci-prof1@example.test');
    assert.equal((await prof.call('members', { action: 'revoke_sessions', email: stu.email })).status, 403);

    const e = await login(stu.email, newPw);
    const remE = e.client.cookies.get(REM);
    assert.equal((await admin.call('members', { action: 'suspend', email: stu.email, suspend: true })).status, 200);
    assert.equal((await admin.call('members', { action: 'suspend', email: stu.email, suspend: false })).status, 200);
    assert.equal((await restoreWith(remE)).user, null, 'la réactivation ne fait pas revivre les anciens appareils');
    await login(stu.email, newPw);
});

test('Politique des nouveaux mots de passe : 8 caractères, mots de passe courants refusés, 72 octets max ; comptes existants inchangés (V-21)', { skip }, async () => {
    const reg = (password, label) => new Client().call('auth', { action: 'register', email: `ci-pw${label}-${uniq}@example.test`, username: `CiPw${label}${uniq}`, password });
    // Inscription publique : 2 essais seulement (le quota de 10 inscriptions par IP et par heure est
    // partagé avec le reste du fichier, balayage « charge vide » compris)
    const short = await reg('Abcdef7', 'short');
    assert.equal(short.status, 400, short.text);
    assert.match(short.json.error, /au moins 8 caractères/);
    const common = await reg('motdepasse123', 'common');
    assert.equal(common.status, 400, common.text);
    assert.match(common.json.error, /trop courant/);
    // Même politique pour les comptes créés par l'admin (eq_create_account)
    const { client: admin } = await login('ci-admin@example.test');
    const create = (password, label) => admin.call('members', { action: 'create', email: `ci-pwa${label}-${uniq}@example.test`, username: `CiPwa${label}${uniq}`, password, role: 'eleve' });
    // Le mot de passe de test de la CI respecte la politique (il sert aussi aux inscriptions ci-dessus)
    const ok = await create(PASSWORD, 'ok');
    assert.equal(ok.status, 200, ok.text.slice(0, 300));
    const commonCase = await create('Password123', 'commoncase');
    assert.equal(commonCase.status, 400, 'comparaison insensible à la casse : ' + commonCase.text);
    const long = await create('a1'.repeat(37), 'long');
    assert.equal(long.status, 400, long.text);
    assert.match(long.json.error, /72 octets/);

    // Changement depuis le profil : même politique
    const stu = await adminCreatedStudent('pwpol');
    const weak = await stu.client.call('auth', { action: 'profile', patch: { password: '12345678', currentPassword: PASSWORD } });
    assert.equal(weak.status, 400, weak.text);

    // Promotion en admin : changement de mot de passe imposé à la prochaine connexion
    const promo = await adminCreatedStudent('promo');
    const up = await admin.call('members', { action: 'update', email: promo.email, patch: { role: 'admin' } });
    assert.equal(up.status, 200, up.text);
    const l = await login(promo.email);
    assert.equal(l.res.mustChangePassword, true, 'un compte promu admin doit choisir un nouveau mot de passe');
    await admin.call('members', { action: 'update', email: promo.email, patch: { role: 'eleve' } });
});

test('outils/create-admin.php : refusé hors CLI-arguments valides, crée un admin haché qui se connecte (V-22)', { skip }, async () => {
    const email = `ci-cliadmin-${uniq}@example.test`;
    const run = (args, input) => spawnSync('php', [path.join(ROOT, 'outils/create-admin.php'), ...args], { encoding: 'utf8', env: process.env, input });
    const weak = run([email, 'CiCli', '--password-stdin'], 'motdepasse1\n');
    assert.notEqual(weak.status, 0, 'mot de passe faible refusé');
    const ok = run([email, 'CiCli', '--password-stdin'], `${PASSWORD}\n`);
    assert.equal(ok.status, 0, ok.stderr || ok.stdout);
    const { res } = await login(email);
    assert.equal(res.role, 'admin');
    assert.equal(res.mustChangePassword, false);
});

/** Situation héritée préparée en base de TEST (ancien cookie HMAC, ancien PIN sh2_). */
function lot5Helper(mode, arg = '') {
    const r = spawnSync('php', [path.join(ROOT, 'tests/integration/lot5-helper.php'), mode, arg], { encoding: 'utf8', env: process.env });
    assert.equal(r.status, 0, `lot5-helper.php ${mode} : ${r.stderr || r.stdout}`);
    return JSON.parse(r.stdout);
}

test('Ancien cookie HMAC (avant le lot 5) : accepté une seule fois puis converti au nouveau format (V-06)', { skip }, async () => {
    const stu = await adminCreatedStudent('legacyrem');
    const { cookie } = lot5Helper('v2cookie', stu.email);
    assert.match(cookie, /^v2:/);
    const first = await restoreWith(cookie);
    assert.equal(first.user && first.user.email, stu.email, 'pas de déconnexion des élèves au déploiement');
    assert.match(remOf(first.client), REM_FORMAT, 'converti au nouveau format révocable');
    assert.equal((await restoreWith(cookie)).user, null, 'l\'ancien cookie ne sert qu\'une fois');
    assert.equal((await restoreWith(first.client.cookies.get(REM))).user.email, stu.email, 'le jeton converti fonctionne');
    // Après « déconnecter tous mes appareils », un ancien cookie HMAC du compte est refusé
    const other = lot5Helper('v2cookie', stu.email).cookie;
    await stu.client.call('auth', { action: 'logout_everywhere' });
    assert.equal((await restoreWith(other)).user, null);
});

test('Ancien PIN admin sh2_ : refusé seul (verify_pin), converti en PBKDF2 au déverrouillage par mot de passe + PIN (V-23)', { skip }, async () => {
    lot5Helper('legacypin', '4321');
    try {
        const { client: admin, res } = await login('ci-admin@example.test');
        assert.equal(res.pinRequired, true);
        const v = await admin.call('auth', { action: 'verify_pin', pin: '4321' });
        assert.equal(v.status, 403, v.text);
        assert.equal(v.json.pinReconfigureRequired, true);
        assert.match(v.json.error, /ancien format/);
        assert.equal((await admin.call('members', { action: 'get_game_data', email: 'ci-prof1@example.test' })).status, 403, 'panneau toujours verrouillé');
        const bad = await admin.call('auth', { action: 'unlock_admin', email: 'ci-admin@example.test', password: PASSWORD, pin: '0000' });
        assert.equal(bad.status, 401, bad.text);
        assert.equal(lot5Helper('pinformat').format, 'sh2');
        const ok = await admin.call('auth', { action: 'unlock_admin', email: 'ci-admin@example.test', password: PASSWORD, pin: '4321' });
        assert.equal(ok.status, 200, ok.text.slice(0, 300));
        assert.equal(ok.json.pinUpgraded, true);
        assert.equal(lot5Helper('pinformat').format, 'pbkdf2', 'PIN converti en PBKDF2 côté serveur');
        // Le même PIN fonctionne ensuite au format PBKDF2, y compris seul après une nouvelle connexion
        const again = await login('ci-admin@example.test');
        const v2 = await again.client.call('auth', { action: 'verify_pin', pin: '4321' });
        assert.equal(v2.status, 200, v2.text.slice(0, 300));
    } finally {
        lot5Helper('clearpin');
    }
});
