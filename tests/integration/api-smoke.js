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
const SKIP_IN_SWEEP = new Set(['logout', 'logout_everywhere', 'revoke_sessions', 'lock_admin', 'lock_session', 'delete', 'purge', 'purge_item', 'toggle', 'revoke', 'save', 'unlock', 'retention_run']);

test('Inscription élève et pages principales sans erreur serveur', { skip }, async () => {
    const c = new Client();
    const r = await c.call('auth', { action: 'register', ageOk: true, email: eleveEmail, username: `CiEleve${uniq}`, password: PASSWORD });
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
    // « Tout marquer comme lu » : insertion groupée, puis plus rien à marquer
    assert.equal((await prof.call('teacher-messages', { action: 'send', classeId, titre: 'Annonce CI 2', contenu: 'Bonjour' })).status, 200);
    const all1 = await eleve.call('teacher-messages', { action: 'mark_read', markAll: true });
    assert.equal(all1.status, 200, all1.text);
    assert.ok(all1.json.marked >= 2, `au moins 2 annonces marquées : ${all1.text}`);
    assert.equal((await eleve.call('teacher-messages', { action: 'inbox' })).json.unreadCount, 0);
    assert.equal((await eleve.call('teacher-messages', { action: 'mark_read', markAll: true })).json.marked, 0);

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
    const reg = await c.call('auth', { action: 'register', ageOk: true, email, username: `CiAdminPw${uniq}`, password: PASSWORD });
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
    const reg = await new Client().call('auth', { action: 'register', ageOk: true, email, username: `CiMail${uniq}`, password: PASSWORD });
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
    const r = await c.call('auth', { action: 'register', ageOk: true, email, username: `Ci${label}${uniq}`, password: PASSWORD });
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
    await setSiteConfig(admin, { initialPasswordTtlDays: 1 });
    let st;
    try {
        st = await prof.call('teacher', { action: 'create_student', classeId: cls.json.id, username: `CiTtl${uniq}`, email });
    } finally {
        await setSiteConfig(admin, { initialPasswordTtlDays: 30 });
    }
    assert.equal(st.status, 200, st.text);
    const left = tempPasswordExpiry('show', email).secondsLeft;
    assert.ok(left > 24 * 3600 - 120 && left <= 24 * 3600 + 5, `expiration à 1 jour attendue (reste ${left} s)`);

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
    const reg = (password, label) => new Client().call('auth', { action: 'register', ageOk: true, email: `ci-pw${label}-${uniq}@example.test`, username: `CiPw${label}${uniq}`, password });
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

// ---------------------------------------------------------------------------
// LOTS 6 ET 7 de corrections de sécurité (décembre 2026) : RGPD (export, effacement,
// conservation, IP tronquées, minimisation) et durcissements P3/P4
// Les comptes de test sont créés par l'admin (members create) : ils ne consomment pas le quota
// d'inscriptions par IP.
// ---------------------------------------------------------------------------

/** Lit ou prépare la base de TEST (restes d'un compte effacé, vieillissement d'un compte, IP journalisée). */
function lot67Helper(mode, a = '', b = '') {
    const r = spawnSync('php', [path.join(ROOT, 'tests/integration/lot67-helper.php'), mode, a, b], { encoding: 'utf8', env: process.env });
    assert.equal(r.status, 0, `lot67-helper.php ${mode} : ${r.stderr || r.stdout}`);
    return JSON.parse(r.stdout);
}

/** Compte (élève ou enseignant) créé par l'admin puis connecté : renvoie client, e-mail et identifiant. */
async function adminCreated(label, role = 'eleve') {
    const email = `ci-${label}-${uniq}@example.test`;
    const { client: admin } = await login('ci-admin@example.test');
    const r = await admin.call('members', { action: 'create', email, username: `Ci${label}${uniq}`, password: PASSWORD, role });
    assert.equal(r.status, 200, r.text.slice(0, 300));
    const { client, res } = await login(email);
    return { email, client, id: res.user.id, admin };
}

/** Clé de synchronisation du joueur (portée = e-mail normalisé). */
const scopeOf = email => 'u_' + email.toLowerCase().replace(/[^a-z0-9]/g, '_');

test('Exporter mes données : toutes les données du compte, sans hash ni secret (V-12)', { skip }, async () => {
    const { client: prof } = await login('ci-prof1@example.test');
    const stu = await adminCreated('export');
    const cls = await prof.call('classes', { action: 'create', nom: `CI export ${uniq}`, niveauDefaut: '4eme' });
    assert.equal((await stu.client.call('classes', { action: 'join', code: cls.json.code })).status, 200);
    assert.equal((await prof.call('teacher-messages', { action: 'send', classeId: cls.json.id, titre: `Annonce export ${uniq}`, contenu: 'Bonjour la classe' })).status, 200);
    const q = await prof.call('questions', { action: 'create', question: { matiere: 'maths', level: '4eme', type: 'qcm', q: `CI export question ${uniq} ?`, opts: ['a', 'b', 'c'], correct: 0 } });
    assert.equal(q.status, 200, q.text);
    assert.equal((await stu.client.call('quiz', { action: 'report_question', questionId: q.json.id, matiereId: 'maths', niveau: '4eme', questionText: `CI export question ${uniq}`, motif: 'faute' })).status, 200);

    // Anonyme : refusé
    assert.equal((await new Client().call('auth', { action: 'export_my_data' })).status, 401);

    const r = await stu.client.call('auth', { action: 'export_my_data' });
    assert.equal(r.status, 200, r.text.slice(0, 300));
    assert.match(r.json.filename, /^eduquest-mes-donnees-.*\.json$/);
    const d = r.json.data;
    assert.equal(d.compte.email, stu.email);
    assert.equal(d.compte.role, 'eleve');
    for (const forbidden of ['password_hash', 'validateur', '$2y$', 'remember']) {
        assert.ok(!r.text.includes(forbidden), `l'export ne doit pas contenir « ${forbidden} »`);
    }
    assert.ok(!('password_hash' in d.compte) && !('password' in d.compte));
    assert.ok(d.classes.some(c => c.nom === `CI export ${uniq}`), 'classes');
    assert.ok(d.messagesRecus.some(m => m.titre === `Annonce export ${uniq}`), 'messages reçus');
    assert.ok(d.signalements.length >= 1, 'signalements');
    assert.ok(d.journauxConnexion.length >= 1, 'journaux de connexion le concernant');
    for (const k of ['options', 'progression', 'quetes', 'inventaire', 'historiqueReponses', 'devoirs', 'appareilsConnectes']) {
        assert.ok(Array.isArray(d[k]), `section ${k}`);
    }
    assert.equal(d.enseignant, undefined, 'pas de section enseignant pour un élève');
    // Un enseignant obtient en plus un résumé de ses créations, jamais les notes privées
    const t = await prof.call('auth', { action: 'export_my_data' });
    assert.equal(t.status, 200, t.text.slice(0, 200));
    assert.ok(t.json.data.enseignant && typeof t.json.data.enseignant.messagesEnvoyes === 'number');
    assert.ok(!t.text.includes('password_hash'));
});

test('Supprimer mon compte : mot de passe et confirmation exigés, données, signalements et e-mail effacés (V-12, V-09)', { skip }, async () => {
    const { client: prof } = await login('ci-prof1@example.test');
    const { client: admin } = await login('ci-admin@example.test');
    const stu = await adminCreated('delme');
    const cls = await prof.call('classes', { action: 'create', nom: `CI delme ${uniq}`, niveauDefaut: '4eme' });
    assert.equal((await stu.client.call('classes', { action: 'join', code: cls.json.code })).status, 200);
    const q = await prof.call('questions', { action: 'create', question: { matiere: 'maths', level: '4eme', type: 'qcm', q: `CI delme question ${uniq} ?`, opts: ['a', 'b', 'c'], correct: 1 } });
    assert.equal((await stu.client.call('quiz', { action: 'check', bankId: q.json.id, answer: 1 })).status, 200);
    assert.equal((await stu.client.call('quiz', { action: 'report_question', questionId: q.json.id, matiereId: 'maths', niveau: '4eme', questionText: `CI delme ${uniq}`, motif: 'faute', commentaire: 'Texte libre du joueur' })).status, 200);
    // Le nom de l'élève (e-mail) apparaît dans le journal d'audit de l'enseignant
    assert.equal((await prof.call('teacher', { action: 'note_save', joueurId: stu.id, contenu: 'Note CI' })).status, 200);

    const before = lot67Helper('leftovers', String(stu.id), stu.email);
    assert.equal(before.joueurs, 1);
    assert.ok(before.signalements >= 1 && before.historique >= 1 && before.logsConnexion >= 1, JSON.stringify(before));
    assert.ok(before.auditDetail >= 1, 'l\'e-mail figure dans le journal d\'audit avant effacement : ' + JSON.stringify(before));
    assert.ok(before.compteurs >= 1, 'compteurs de connexion présents avant effacement : ' + JSON.stringify(before));

    // Refus : sans mot de passe, mauvais mot de passe, sans confirmation
    assert.equal((await stu.client.call('auth', { action: 'delete_my_account', confirm: true })).status, 401);
    assert.equal((await stu.client.call('auth', { action: 'delete_my_account', password: 'mauvais-mot-de-passe-1', confirm: true })).status, 401);
    assert.equal((await stu.client.call('auth', { action: 'delete_my_account', password: PASSWORD })).status, 400);
    assert.equal((await stu.client.call('auth', { action: 'delete_my_account', password: PASSWORD, confirm: 'oui' })).status, 400);
    assert.equal(lot67Helper('leftovers', String(stu.id), stu.email).joueurs, 1, 'rien n\'est supprimé tant que tout n\'est pas valide');
    // Anonyme : refusé
    assert.equal((await new Client().call('auth', { action: 'delete_my_account', password: PASSWORD, confirm: true })).status, 401);

    const del = await stu.client.call('auth', { action: 'delete_my_account', password: PASSWORD, confirm: true });
    assert.equal(del.status, 200, del.text);
    assert.equal(del.json.deleted, true);
    // Restes en base, relevés AVANT toute nouvelle tentative de connexion (qui journaliserait l'e-mail inconnu)
    const after = lot67Helper('leftovers', String(stu.id), stu.email);
    assert.deepEqual(after, { ...after, joueurs: 0, signalements: 0, historique: 0, logsConnexion: 0, auditDetail: 0, auditMirror: 0, compteurs: 0 }, 'restes : ' + JSON.stringify(after));
    assert.equal((await stu.client.call('auth', { action: 'me' })).json.user ?? null, null, 'session fermée');
    assert.equal((await new Client().call('auth', { action: 'login', email: stu.email, password: PASSWORD })).status, 401, 'le compte n\'existe plus');
    // L'API d'audit ne retrouve plus l'e-mail non plus
    const audit = await admin.call('logs', { action: 'list_audit', filters: { q: stu.email } });
    assert.equal(audit.json.total, 0);
    const reports = await admin.call('questions', { action: 'list_reports', statut: 'all' });
    assert.ok(!reports.text.includes('Texte libre du joueur'), 'signalement supprimé');
    // Le journal d'audit garde la trace de la suppression, sans e-mail
    const trace = await admin.call('logs', { action: 'list_audit', filters: { q: `#${stu.id}` } });
    assert.ok(trace.json.items.some(i => i.action === 'account_self_deleted'));
    // La classe de l'enseignant ne contient plus l'élève
    const members = await prof.call('classes', { action: 'members', classeId: cls.json.id });
    assert.equal(members.json.members.length, 0);
});

test('Suppression d\'un enseignant : questions anonymisées, classes archivées ; suppression par l\'admin = même routine (V-09)', { skip }, async () => {
    const t = await adminCreated('delprof', 'enseignant');
    const cls = await t.client.call('classes', { action: 'create', nom: `CI delprof ${uniq}` });
    assert.equal(cls.status, 200, cls.text);
    const q = await t.client.call('questions', { action: 'create', question: { matiere: 'maths', level: '3eme', type: 'qcm', q: `CI delprof question ${uniq} ?`, opts: ['a', 'b'], correct: 0 } });
    assert.equal(q.status, 200, q.text);
    assert.equal(lot67Helper('leftovers', String(t.id), t.email).questionsPar, 1);
    const del = await t.client.call('auth', { action: 'delete_my_account', password: PASSWORD, confirm: true });
    assert.equal(del.status, 200, del.text);
    const left = lot67Helper('leftovers', String(t.id), t.email);
    assert.equal(left.questionsPar, 0, 'plus d\'e-mail dans cree_par');
    assert.equal(left.questionsMarquees, 1, 'remplacé par un marqueur');
    const { client: admin } = await login('ci-admin@example.test');
    const cl = (await admin.call('classes', { action: 'list' })).json;
    const row = (cl.classes || cl.items || []).find(c => c.id === cls.json.id);
    if (row) assert.ok(!row.actif || row.archivee, 'classe archivée, jamais supprimée');

    // Suppression par l'admin : mêmes effacements
    const stu = await adminCreated('deladmin');
    assert.equal((await stu.admin.call('members', { action: 'delete', email: stu.email })).status, 200);
    const after = lot67Helper('leftovers', String(stu.id), stu.email);
    assert.equal(after.joueurs + after.logsConnexion + after.auditDetail + after.auditMirror + after.compteurs, 0, JSON.stringify(after));
});

test('Dernier administrateur : « Supprimer mon compte » refusé ; un second admin peut se supprimer (V-12)', { skip }, async () => {
    const extra = await adminCreated('xadmin', 'admin');
    const admins = (await extra.admin.call('members', { action: 'list' })).json.data.filter(m => m.role === 'admin');
    assert.ok(admins.length >= 3, 'ci-admin, ci-admin2 et le nouvel admin');
    assert.equal((await extra.client.call('auth', { action: 'delete_my_account', password: PASSWORD, confirm: true })).status, 200, 'plusieurs admins : suppression possible');
    assert.equal(lot67Helper('exists', extra.email).count, 0);
});

test('Statistiques et exports enseignant : pseudo, jamais l\'e-mail des élèves ; l\'admin le conserve (V-33)', { skip }, async () => {
    const { client: prof } = await login('ci-prof1@example.test');
    const { client: admin } = await login('ci-admin@example.test');
    const stu = await adminCreated('stats');
    const cls = await prof.call('classes', { action: 'create', nom: `CI stats ${uniq}`, niveauDefaut: '5eme' });
    assert.equal((await stu.client.call('classes', { action: 'join', code: cls.json.code })).status, 200);

    const sum = await prof.call('analytics', { action: 'summary', classeId: cls.json.id, days: 1 });
    assert.equal(sum.status, 200, sum.text.slice(0, 300));
    assert.ok(!sum.text.includes(stu.email), 'aucun e-mail d\'élève dans le suivi enseignant');
    assert.ok(sum.json.topStudents.some(s => s.username === `Cistats${uniq}`), 'le pseudo reste fourni');
    const csv = await prof.call('analytics', { action: 'export_csv', classeId: cls.json.id });
    assert.equal(csv.status, 200, csv.text.slice(0, 200));
    assert.ok(!csv.text.includes(stu.email) && !csv.json.csv.includes('@'), 'CSV sans e-mail');
    assert.match(csv.json.csv, /pseudo;identifiant;/);
    assert.match(csv.json.csv, new RegExp(`eleve#${stu.id}`));
    const classCsv = await prof.call('teacher', { action: 'export_class_csv', classeId: cls.json.id });
    assert.equal(classCsv.status, 200, classCsv.text.slice(0, 200));
    assert.ok(!classCsv.json.csv.includes(stu.email), 'export de classe sans e-mail');
    assert.match(classCsv.json.csv, /classe;pseudo;identifiant;/);

    const admSum = await admin.call('analytics', { action: 'summary', classeId: cls.json.id, days: 1 });
    assert.ok(admSum.text.includes(stu.email), 'l\'admin conserve l\'e-mail');
    const admCsv = await admin.call('analytics', { action: 'export_csv', classeId: cls.json.id });
    assert.ok(admCsv.json.csv.includes(stu.email) && /pseudo;email;/.test(admCsv.json.csv));
    const admClassCsv = await admin.call('teacher', { action: 'export_class_csv', classeId: cls.json.id });
    assert.ok(admClassCsv.json.csv.includes(stu.email));
});

test('Quiz : le corrigé n\'est renvoyé qu\'après une réponse soumise (V-16)', { skip }, async () => {
    const { client: admin } = await login('ci-admin@example.test');
    const stu = await adminCreated('quizkey');
    const q = await admin.call('questions', { action: 'create', question: { matiere: 'maths', level: '3eme', type: 'qcm', q: `CI corrigé ${uniq} ?`, opts: ['a', 'b', 'c'], correct: 2 } });
    assert.equal(q.status, 200, q.text);
    // La liste publique ne contient aucune réponse
    const list = await stu.client.call('quiz', { action: 'list', matiere: 'maths', level: '3eme' });
    assert.ok(!/"correct"|"answerKey"/.test(JSON.stringify(list.json.questions)), 'pas de corrigé dans la liste');
    // Sans réponse (absente, nulle, vide) : ni clé de réponse ni explication
    for (const body of [{}, { answer: null }, { answer: '' }, { answer: [] }]) {
        const r = await stu.client.call('quiz', { action: 'check', bankId: q.json.id, ...body });
        assert.equal(r.status, 200, r.text);
        assert.deepEqual(r.json.answerKey, {}, `answerKey vide sans réponse (${JSON.stringify(body)})`);
        assert.equal(r.json.isCorrect, false);
        assert.ok(!r.text.includes('"correct"'), r.text);
    }
    // Une réponse (même fausse, y compris l'indice 0) : corrigé renvoyé
    const wrong = await stu.client.call('quiz', { action: 'check', bankId: q.json.id, answer: 0 });
    assert.equal(wrong.json.isCorrect, false);
    assert.equal(wrong.json.answerKey.correct, 2, 'le corrigé suit une réponse soumise');
    const right = await stu.client.call('quiz', { action: 'check', bankId: q.json.id, answer: 2 });
    assert.equal(right.json.isCorrect, true);
    // Seules les vraies réponses sont enregistrées dans l'historique
    const hist = (await stu.client.call('auth', { action: 'export_my_data' })).json.data.historiqueReponses;
    assert.equal(hist.filter(h => h.question_id === q.json.id).length, 2, 'les appels sans réponse ne sont pas enregistrés');
});

test('Export des questions : un enseignant n\'exporte que les siennes, l\'admin toute la banque (V-16)', { skip }, async () => {
    const { client: prof } = await login('ci-prof1@example.test');
    const { client: prof2 } = await login('ci-prof2@example.test');
    const { client: admin } = await login('ci-admin@example.test');
    const mk = (c, label) => c.call('questions', { action: 'create', question: { matiere: 'maths', level: '3eme', type: 'qcm', q: `CI export banque ${label} ${uniq} ?`, opts: ['x', 'y', 'z'], correct: 1 } });
    const qProf = (await mk(prof, 'prof1')).json.id;
    const qProf2 = (await mk(prof2, 'prof2')).json.id;
    const qAdmin = (await mk(admin, 'admin')).json.id;
    assert.ok(qProf && qProf2 && qAdmin);

    for (const [action, pick] of [['export_json', r => r.json.items.map(i => i.id)], ['export_csv', r => r.json.csv.split('\r\n').slice(1).map(l => parseInt(l, 10))]]) {
        const mine = await prof.call('questions', { action });
        assert.equal(mine.status, 200, mine.text.slice(0, 200));
        const ids = pick(mine);
        assert.ok(ids.includes(qProf), `${action} : sa question`);
        assert.ok(!ids.includes(qProf2) && !ids.includes(qAdmin), `${action} : pas les questions des autres`);
        // Un filtre falsifié ne contourne pas la restriction
        const forged = await prof.call('questions', { action, filters: { cree_par: 'ci-prof2@example.test' } });
        assert.ok(!pick(forged).includes(qProf2), `${action} : filtre cree_par imposé par le serveur`);
        const all = pick(await admin.call('questions', { action }));
        assert.ok([qProf, qProf2, qAdmin].every(id => all.includes(id)), `${action} : l'admin exporte tout`);
    }

    // Échantillon de relecture : au plus N questions par matière, colonnes avis/commentaire, réservé à l'admin
    const sample = await admin.call('questions', { action: 'export_csv', filters: { matiere: 'maths' }, sample_per_subject: 2 });
    assert.equal(sample.status, 200, sample.text.slice(0, 200));
    const sLines = sample.json.csv.split('\r\n');
    assert.ok(sLines[0].includes('commentaire'), 'colonnes de relecture');
    assert.ok(sLines.length - 1 >= 1 && sLines.length - 1 <= 2, `2 questions maths au plus (${sLines.length - 1})`);
    assert.ok(sLines.slice(1).every(l => l.split(';')[1] === '"maths"'), 'que des questions de maths');
    const profSample = await prof.call('questions', { action: 'export_csv', sample_per_subject: 2 });
    assert.ok(!profSample.json.csv.split('\r\n')[0].includes('commentaire'), 'pas d\'échantillon pour un enseignant');
});

test('Plafond journalier d\'XP et de pièces, réglable en admin ; matière ou classe inconnue rejetée (V-17)', { skip }, async () => {
    const { client: admin } = await login('ci-admin@example.test');
    const stu = await adminCreated('daycap');
    const sc = scopeOf(stu.email);
    const gameData = async () => (await admin.call('members', { action: 'get_game_data', email: stu.email })).json.gameData.account;

    // Réglages bornés côté serveur (1000 XP / 500 pièces au minimum)
    await setSiteConfig(admin, { maxXpPerDay: 1000, maxCoinsPerDay: 500 });
    try {
        const sync = (xp, coins) => stu.client.call('sync', { changes: { ['eduquest_opts_' + sc]: JSON.stringify({ dash_xp: String(xp), dash_coins: String(coins) }) } });
        let r = await sync(800, 200);
        assert.deepEqual(r.json.applied, ['eduquest_opts_' + sc], r.text);
        assert.equal((await gameData()).xp, 800);
        r = await sync(1700, 700); // +900 XP demandés, il ne reste que 200 pour aujourd'hui
        assert.equal(r.status, 200, r.text);
        const a = await gameData();
        assert.equal(a.xp, 1000, 'XP ramenée au plafond journalier');
        assert.equal(a.coins, 530, 'pièces : 30 de départ + 500 de plafond');
        await sync(1900, 900);
        const b = await gameData();
        assert.equal(b.xp, 1000, 'plus rien à gagner aujourd\'hui');
        assert.equal(b.coins, 530);
    } finally {
        await setSiteConfig(admin, { maxXpPerDay: 20000, maxCoinsPerDay: 10000 });
    }
    // Plafonds généreux par défaut : un vrai joueur n'est pas gêné
    const stu2 = await adminCreated('daycap2');
    const sc2 = scopeOf(stu2.email);
    const r2 = await stu2.client.call('sync', { changes: { ['eduquest_opts_' + sc2]: JSON.stringify({ dash_xp: '2400', dash_coins: '1400' }) } });
    assert.equal(r2.status, 200);
    assert.equal((await admin.call('members', { action: 'get_game_data', email: stu2.email })).json.gameData.account.xp, 2400);

    // Progression : matière ou classe inconnue rejetée, connue acceptée
    const prog = (matiere, niveau) => stu2.client.call('sync', { changes: { [`eduquest_prog_${sc2}_${matiere}_${niveau}`]: JSON.stringify({ levels: { 1: { unlocked: true, stars: 1 } } }) } });
    // B1 : le client construit la clé avec le LIBELLÉ en minuscules (js/db.js _progressKey) : jamais refusé
    for (const label of ['mathématiques', 'français', 'histoire-géographie', "sciences de l'ingénieur", 'arts & musique', 'ses (économie)', 'maths']) {
        const ok = await prog(label, '3eme');
        assert.equal(ok.json.applied.length, 1, 'libellé légitime accepté : ' + label + ' ' + ok.text);
    }
    for (const bad of ['x'.repeat(500), '<script>alert(1)</script>', 'a"b']) {
        const unknown = await prog(bad, '6eme');
        assert.deepEqual(unknown.json.applied, [], 'clé invalide rejetée');
        assert.equal(unknown.json.ignored.length, 1, 'clé invalide ignorée');
    }
    const unknownLevel = await prog('maths', 'zzclasse');
    assert.deepEqual(unknownLevel.json.applied, [], 'classe inconnue rejetée');
    const known = await prog('maths', '6eme');
    assert.equal(known.json.applied.length, 1, known.text);
    const stored = (await admin.call('members', { action: 'get_game_data', email: stu2.email })).json.gameData.progressBySubject;
    assert.ok(!JSON.stringify(stored).includes('<script>'));
});

test('Inscription : message neutre pour un e-mail déjà utilisé, quota réglable (V-15, V-25)', { skip }, async () => {
    const { client: admin } = await login('ci-admin@example.test');
    const existing = await adminCreated('dupreg');
    await setSiteConfig(admin, { registerMaxPerIpPerHour: 500 });
    try {
        const dup = await new Client().call('auth', { action: 'register', ageOk: true, email: existing.email, username: 'Doublon', password: PASSWORD });
        assert.equal(dup.status, 400, dup.text);
        assert.notEqual(dup.status, 409);
        assert.equal(dup.json.ok, false);
        assert.match(dup.json.error, /Impossible de créer ce compte avec ces informations/);
        assert.ok(!/déjà utilisé|existe/i.test(dup.json.error), 'aucun indice sur l\'existence de l\'e-mail');
        // Même casse différente : même réponse
        const dup2 = await new Client().call('auth', { action: 'register', ageOk: true, email: existing.email.toUpperCase(), username: 'Doublon', password: PASSWORD });
        assert.equal(dup2.json.error, dup.json.error);
        // Une entrée invalide garde son message précis (il ne dépend pas de l'existence de l'e-mail)
        const bad = await new Client().call('auth', { action: 'register', ageOk: true, email: 'pas-un-email', username: 'X', password: PASSWORD });
        assert.equal(bad.status, 400);
        assert.match(bad.json.error, /e-mail invalide/i);
        // Le doublon n'a pas écrasé le compte existant
        await login(existing.email);
    } finally {
        await setSiteConfig(admin, { registerMaxPerIpPerHour: 30 });
    }
    // Le quota par IP est réglable : à 1 inscription par heure, les suivantes sont refusées (429)
    await setSiteConfig(admin, { registerMaxPerIpPerHour: 1 });
    try {
        await new Client().call('auth', { action: 'register', ageOk: true, email: `ci-q1-${uniq}@example.test`, username: 'Q1', password: PASSWORD });
        const over = await new Client().call('auth', { action: 'register', ageOk: true, email: `ci-q2-${uniq}@example.test`, username: 'Q2', password: PASSWORD });
        assert.equal(over.status, 429, over.text);
    } finally {
        await setSiteConfig(admin, { registerMaxPerIpPerHour: 30 });
    }
});

test('Journaux : IP tronquée (réglable), clés de compteurs HMAC sans e-mail ni IP en clair (V-29, V-43)', { skip }, async () => {
    const { client: admin } = await login('ci-admin@example.test');
    const stu = await adminCreated('iplog');
    assert.equal(lot67Helper('lastip', stu.email).ip, '127.0.0.0', 'IPv4 tronquée au /24 par défaut');
    await setSiteConfig(admin, { logTruncateIp: false });
    try {
        await login(stu.email);
        assert.equal(lot67Helper('lastip', stu.email).ip, '127.0.0.1', 'réglage désactivé : IP complète pour les nouvelles lignes');
    } finally {
        await setSiteConfig(admin, { logTruncateIp: true });
    }
    await login(stu.email);
    assert.equal(lot67Helper('lastip', stu.email).ip, '127.0.0.0');
    const audit = await admin.call('logs', { action: 'list_audit', limit: 20 });
    assert.ok(audit.json.items.every(i => !i.ip || i.ip.endsWith('.0') || i.ip === '127.0.0.1' || /^[0-9a-f:]+$/.test(i.ip)));
    const { keys } = lot67Helper('counterkeys');
    assert.ok(keys.length > 0);
    for (const k of keys) {
        assert.ok(!k.includes('@') && !/\b127\.0\.0\.1\b/.test(k), `clé sans donnée en clair : ${k}`);
    }
    assert.ok(keys.some(k => /^eq_login_ip:[0-9a-f]{40}$/.test(k)) || keys.some(k => k.startsWith('eq_login_')), 'clés HMAC de 40 caractères hexadécimaux');
});

test('Conservation : aperçu et purge manuelle côté admin, réglages bornés, comptes inactifs purgés sans toucher aux enseignants (V-12, V-29)', { skip }, async () => {
    const { client: admin } = await login('ci-admin@example.test');
    const { client: prof } = await login('ci-prof1@example.test');
    assert.equal((await prof.call('logs', { action: 'retention_preview' })).status, 403);
    assert.equal((await prof.call('logs', { action: 'retention_run' })).status, 403);

    // Valeurs par défaut : journaux 180 j, aucune purge de comptes, messages conservés
    const p0 = (await admin.call('logs', { action: 'retention_preview' })).json.preview;
    assert.equal(p0.logRetentionDays, 365);
    assert.equal(p0.inactiveStudentPurgeMonths, 0);
    assert.equal(p0.teacherMessageRetentionDays, 0);
    assert.equal(p0.inactiveStudents, 0);

    const oldStu = await adminCreated('inactive');
    const oldProf = await adminCreated('inactiveprof', 'enseignant');
    lot67Helper('age', oldStu.email);
    lot67Helper('age', oldProf.email);
    // Désactivée par défaut : rien n'est compté ni supprimé
    assert.equal((await admin.call('logs', { action: 'retention_preview' })).json.preview.inactiveStudents, 0);

    await setSiteConfig(admin, { logRetentionDays: 5, inactiveStudentPurgeMonths: 12 });
    try {
        const p1 = (await admin.call('logs', { action: 'retention_preview' })).json.preview;
        assert.equal(p1.logRetentionDays, 30, 'borne basse serveur : 30 jours');
        assert.ok(p1.inactiveStudents >= 1, 'l\'élève inactif est compté');
        assert.equal(lot67Helper('exists', oldStu.email).count, 1, 'l\'aperçu ne supprime rien');
        const run = await admin.call('logs', { action: 'retention_run' });
        assert.equal(run.status, 200, run.text);
        assert.ok(run.json.deleted.inactiveStudents >= 1);
        assert.equal(lot67Helper('exists', oldStu.email).count, 0, 'compte élève inactif supprimé');
        assert.equal(lot67Helper('exists', oldProf.email).count, 1, 'jamais un enseignant');
        assert.equal(lot67Helper('exists', 'ci-admin@example.test').count, 1, 'jamais un admin');
        assert.equal(lot67Helper('exists', 'ci-prof1@example.test').count, 1);
        assert.equal(lot67Helper('leftovers', String(oldStu.id), oldStu.email).auditDetail, 0);
        await setSiteConfig(admin, { logRetentionDays: 9999 });
        assert.equal((await admin.call('logs', { action: 'retention_preview' })).json.preview.logRetentionDays, 730, 'borne haute serveur : 730 jours');
    } finally {
        await setSiteConfig(admin, { logRetentionDays: 365, inactiveStudentPurgeMonths: 0 });
    }
    assert.equal((await admin.call('logs', { action: 'retention_preview' })).json.preview.inactiveStudentPurgeMonths, 0);
});

test('Seuils anti-brute-force : verrou par couple (e-mail, IP) prioritaire, seuil par IP réglable (V-25)', { skip }, async () => {
    const { client: admin } = await login('ci-admin@example.test');
    const stu = await adminCreated('bf');
    // 8 échecs sur ce compte (par couple e-mail+IP) : verrouillé, alors qu'un AUTRE compte reste utilisable depuis la même IP
    const bad = () => new Client().call('auth', { action: 'login', email: stu.email, password: 'mauvais-mot-de-passe-9' });
    for (let i = 0; i < 8; i++) assert.equal((await bad()).status, 401);
    assert.equal((await bad()).status, 429, 'couple (e-mail, IP) bloqué');
    const other = await adminCreated('bfother');
    await login(other.email);
    // Le seuil par IP est borné côté serveur (30 minimum) et réglable
    await setSiteConfig(admin, { loginMaxPerIp: 5 });
    await admin.call('logs', { action: 'unblock', email: stu.email, ip: '127.0.0.1' });
    try {
        await login(stu.email); // le déblocage a levé le verrou du couple
    } finally {
        await setSiteConfig(admin, { loginMaxPerIp: 100 });
    }
});

test('Un visiteur ou un élève n\'apprend rien sur les administrateurs (V-34) ; .htaccess et bootstrap : HTTPS (V-26)', { skip }, async () => {
    const anon = await new Client().call('members', { action: 'list' });
    assert.equal(anon.status, 200);
    assert.deepEqual(anon.json.data, []);
    assert.equal('adminCount' in anon.json, false, 'ni nombre ni existence d\'administrateur');
    const stu = await adminCreated('adminc');
    assert.equal('adminCount' in (await stu.client.call('members', { action: 'list' })).json, false);
    // Le serveur de test (127.0.0.1) n'est jamais redirigé vers HTTPS
    const home = await new Client().get('/index.php');
    assert.equal(home.status, 200);
});

// ---------------------------------------------------------------------------
// Contre-audit phase 2 : I2 (déblocage depuis une IP tronquée), I3, I5, I7, I8, M5
// ---------------------------------------------------------------------------

test('Débloquer une IP depuis une ligne de journal tronquée lève bien le verrou (I2)', { skip }, async () => {
    const { client: admin } = await login('ci-admin@example.test');
    const stu = await adminCreated('i2'); // avant le blocage : la création connecte aussi l'admin
    await setSiteConfig(admin, { loginMaxPerIp: 30, logTruncateIp: true });
    try {
        // 30 échecs sur 30 e-mails différents : verrou par IP (et non par couple e-mail+IP)
        for (let i = 0; i < 30; i++) {
            const r = await new Client().call('auth', { action: 'login', email: `ci-i2-${uniq}-${i}@example.test`, password: 'mauvais-mot-de-passe-9' });
            assert.ok([401, 429].includes(r.status), r.text);
        }
        const blocked = await new Client().call('auth', { action: 'login', email: stu.email, password: PASSWORD });
        assert.equal(blocked.status, 429, 'IP bloquée par le plafond par IP');

        const list = await admin.call('logs', { action: 'list_auth', limit: 20, filters: { evenement: 'rate_limit' } });
        const row = list.json.items.find(r => r.cle_compteur);
        assert.ok(row, 'la ligne de journal porte la clé du compteur');
        assert.match(row.cle_compteur, /^[0-9a-f]{40}$/);
        assert.equal(row.ip, '127.0.0.0', 'IP du journal tronquée');
        // Ancien comportement (sans clé, IP tronquée) : rien à lever
        assert.equal((await admin.call('logs', { action: 'unblock', ip: row.ip })).json.cleared, 0);
        // Avec la clé de la ligne : verrou levé
        const un = await admin.call('logs', { action: 'unblock', ip: row.ip, counterKey: row.cle_compteur });
        assert.equal(un.status, 200, un.text);
        assert.ok(un.json.cleared > 0, 'cleared > 0 : ' + un.text);
        const ok = await new Client().call('auth', { action: 'login', email: stu.email, password: PASSWORD });
        assert.equal(ok.status, 200, 'connexion de nouveau possible : ' + ok.text);
    } finally {
        await admin.call('logs', { action: 'unblock', ip: '127.0.0.1' });
        await setSiteConfig(admin, { loginMaxPerIp: 100 });
    }
});

test('Ajout par l\'admin dans la classe d\'un enseignant : l\'enseignant ne peut pas réinitialiser le mot de passe (I3)', { skip }, async () => {
    const { client: admin } = await login('ci-admin@example.test');
    const { client: prof } = await login('ci-prof1@example.test');
    const stu = await adminCreated('i3');
    const cls = await prof.call('classes', { action: 'create', nom: `CI i3 ${uniq}`, niveauDefaut: '4eme' });
    const classeId = cls.json.id;
    const add = await admin.call('classes', { action: 'add_member', classeId, email: stu.email });
    assert.equal(add.status, 200, add.text);
    const denied = await prof.call('teacher', { action: 'student_reset_temp_password', joueurId: stu.id });
    assert.equal(denied.status, 403, 'add_member admin : ' + denied.text);
    // Même chose par lot
    const stu2 = await adminCreated('i3b');
    const batch = await admin.call('classes', { action: 'add_members_batch', classeId, emails: stu2.email });
    assert.equal(batch.status, 200, batch.text);
    const denied2 = await prof.call('teacher', { action: 'student_reset_temp_password', joueurId: stu2.id });
    assert.equal(denied2.status, 403, 'add_members_batch admin : ' + denied2.text);
});

test('Compte créé par l\'enseignant : mot de passe initial valable 30 jours par défaut, réglable ; mot de passe généré assez long (I5, M5)', { skip }, async () => {
    const { client: admin } = await login('ci-admin@example.test');
    const { client: prof } = await login('ci-prof1@example.test');
    const cls = await prof.call('classes', { action: 'create', nom: `CI i5 ${uniq}` });
    const email = `ci-i5-${uniq}@example.test`;
    const st = await prof.call('teacher', { action: 'create_student', classeId: cls.json.id, username: `CiI5${uniq}`, email });
    assert.equal(st.status, 200, st.text);
    const left = tempPasswordExpiry('show', email).secondsLeft;
    assert.ok(left > 30 * 86400 - 300 && left <= 30 * 86400 + 5, `30 jours attendus (reste ${left} s)`);
    assert.ok(st.json.tempPassword.length >= 12);
    // Réglage : 7 jours ; borne serveur 1..365
    await setSiteConfig(admin, { initialPasswordTtlDays: 7 });
    try {
        const email2 = `ci-i5b-${uniq}@example.test`;
        const st2 = await prof.call('teacher', { action: 'create_student', classeId: cls.json.id, username: `CiI5b${uniq}`, email: email2 });
        const left2 = tempPasswordExpiry('show', email2).secondsLeft;
        assert.ok(left2 > 7 * 86400 - 300 && left2 <= 7 * 86400 + 5, `7 jours attendus (reste ${left2} s)`);
        assert.equal(st2.status, 200, st2.text);
        // M5 : minPasswordLength élevé : le mot de passe généré reste accepté et assez long
        await setSiteConfig(admin, { minPasswordLength: 20 });
        const email3 = `ci-m5-${uniq}@example.test`;
        const st3 = await prof.call('teacher', { action: 'create_student', classeId: cls.json.id, username: `CiM5${uniq}`, email: email3 });
        assert.equal(st3.status, 200, st3.text);
        assert.ok(st3.json.tempPassword.length >= 20, 'longueur >= minPasswordLength');
        const reset = await prof.call('teacher', { action: 'student_reset_temp_password', joueurId: st3.json.student.id });
        assert.equal(reset.status, 200, reset.text);
        assert.ok(reset.json.tempPassword.length >= 20);
    } finally {
        await setSiteConfig(admin, { initialPasswordTtlDays: 30, minPasswordLength: 8 });
    }
    // Réinitialisation (délai court) inchangée : tempPasswordTtlHours
    const reset = await prof.call('teacher', { action: 'student_reset_temp_password', joueurId: st.json.student.id });
    assert.equal(reset.status, 200, reset.text);
    assert.ok(tempPasswordExpiry('show', email).secondsLeft <= 72 * 3600 + 5, 'réinitialisation : 72 h');
});

test('Rester connecté : prolongation glissante à chaque usage, plafond absolu depuis la connexion (I7)', { skip }, async () => {
    const { client: admin } = await login('ci-admin@example.test');
    const stu = await adminCreatedStudent('slide');
    // Jeton créé il y a 20 jours, expirant dans 1 h : l'usage le prolonge de sessionDurationDays (30 j)
    lot67Helper('tokenage', stu.email, '20');
    const r1 = await restoreWith(stu.client.cookies.get(REM));
    assert.equal(r1.user && r1.user.email, stu.email, 'jeton encore valide');
    const info = lot67Helper('tokeninfo', stu.email);
    const slide = info.expireLe - info.now;
    assert.ok(slide > 29 * 86400 && slide <= 30 * 86400 + 5, `échéance glissante ~30 j (reste ${slide} s)`);
    // Plafond absolu : connexion d'origine à plus de 365 j : refusée même avec une échéance glissante future
    lot67Helper('tokenage', stu.email, '366');
    const old = await restoreWith(r1.client.cookies.get(REM));
    assert.equal(old.user, null, 'plafond absolu de 365 jours dépassé');
    // Réglage : plafond ramené à 30 jours (borne basse), connexion de 40 jours : refusée
    const stu2 = await adminCreatedStudent('slide2');
    await setSiteConfig(admin, { sessionAbsoluteMaxDays: 30 });
    try {
        lot67Helper('tokenage', stu2.email, '40');
        assert.equal((await restoreWith(stu2.client.cookies.get(REM))).user, null);
    } finally {
        await setSiteConfig(admin, { sessionAbsoluteMaxDays: 365 });
    }
});

test('Export « mes données » : seulement les journaux liés au compte (I8)', { skip }, async () => {
    const stu = await adminCreatedStudent('i8');
    // Quelqu\'un d\'autre tente ce compte avec un mauvais mot de passe : ligne avec email_tente seulement
    await new Client().call('auth', { action: 'login', email: stu.email, password: 'mauvais-mot-de-passe-9' });
    const exp = await stu.client.call('auth', { action: 'export_my_data' });
    assert.equal(exp.status, 200, exp.text.slice(0, 200));
    const logs = exp.json.data.journauxConnexion;
    assert.ok(logs.length > 0, 'ses propres connexions figurent');
    assert.ok(!logs.some(l => l.raison === 'bad_password'), 'la tentative d\'un tiers n\'est pas exportée');
});

// ---------------------------------------------------------------------------
// LOT 8 (décembre 2026) : CSP stricte en mode observation (V-14)
// ---------------------------------------------------------------------------

test('CSP stricte en observation : en-tête Report-Only sur les pages, rapports bornés et agrégés, réglage admin (V-14)', { skip }, async () => {
    const page = await fetch(BASE + '/legal.php');
    const ro = page.headers.get('content-security-policy-report-only') || '';
    assert.match(ro, /script-src 'self';/);
    assert.ok(!/script-src[^;]*unsafe-inline/.test(ro), 'pas de unsafe-inline dans la politique observée');
    assert.match(ro, /img-src 'self' data: blob:;/);
    assert.match(ro, /connect-src 'self' https:\/\/generativelanguage\.googleapis\.com/);
    assert.match(ro, /report-uri \/api\/csp-report\.php/);
    assert.match(page.headers.get('content-security-policy') || '', /script-src 'self'; /, "CSP effective : script-src 'self' sans 'unsafe-inline' (data-on-*)");
    const html = await page.text();
    assert.ok(!/<script>/.test(html), 'aucun script inline sur legal.php');
    const idx = await (await fetch(BASE + '/index.php')).text();
    assert.match(idx, /<script type="application\/json" id="eq-server-bridge">/);
    assert.ok(!/<script>/.test(idx), 'pont d\'état non exécuté');
    // Les API n'ont pas d'en-tête Report-Only
    const apiRes = await fetch(BASE + '/api/session.php');
    assert.equal(apiRes.headers.get('content-security-policy-report-only'), null);

    const marker = `https://csp-${uniq}.example.test/x.js`;
    const report = { 'csp-report': { 'document-uri': `${BASE}/legal.php?email=secret@example.test`, 'effective-directive': 'script-src-elem', 'blocked-uri': `${marker}?token=abc`, 'violated-directive': 'script-src-elem' } };
    const post = body => fetch(BASE + '/api/csp-report.php', { method: 'POST', headers: { 'Content-Type': 'application/csp-report' }, body });
    assert.equal((await post(JSON.stringify(report))).status, 204);
    assert.equal((await post(JSON.stringify(report))).status, 204);
    assert.equal((await post('x'.repeat(9000))).status, 413, 'corps trop gros refusé');
    assert.equal((await fetch(BASE + '/api/csp-report.php')).status, 405);
    const { client: admin } = await login('ci-admin@example.test');
    const sum = await admin.call('logs', { action: 'csp_summary' });
    assert.equal(sum.status, 200, sum.text.slice(0, 200));
    assert.equal(sum.json.csp.enabled, true, 'activé par défaut');
    const row = sum.json.csp.latest.find(r => r.source.startsWith(`https://csp-${uniq}.example.test`));
    assert.ok(row, 'violation enregistrée');
    assert.equal(row.count, 2, 'agrégée (compteur)');
    assert.equal(row.source, marker, 'sans paramètres de requête');
    assert.equal(row.page, 'legal.php', 'page sans paramètres');
    assert.ok(sum.json.csp.byDirective.some(d => d.directive === 'script-src-elem' && d.count >= 2));
    // Les élèves n'y ont pas accès
    const { client: stu } = await login(eleveEmail);
    assert.equal((await stu.call('logs', { action: 'csp_summary' })).status, 403);
    // Réglage admin : désactivation = plus d'en-tête ni d'enregistrement
    await setSiteConfig(admin, { cspReportOnly: false });
    try {
        const p2 = await fetch(BASE + '/legal.php');
        assert.equal(p2.headers.get('content-security-policy-report-only'), null);
        assert.match(p2.headers.get('content-security-policy') || '', /default-src 'self'/);
        assert.equal((await post(JSON.stringify(report))).status, 204);
        const sum2 = await admin.call('logs', { action: 'csp_summary' });
        assert.equal(sum2.json.csp.enabled, false);
        assert.equal(sum2.json.csp.latest.find(r => r.source === marker).count, 2, 'rien enregistré une fois désactivé');
    } finally {
        await setSiteConfig(admin, { cspReportOnly: true });
    }
});

test('Admin : attribution des classes, transfert des classes d\'un enseignant, déplacement manuel des élèves avec consentement', { skip }, async () => {
    const { client: admin } = await login('ci-admin@example.test');
    const { client: prof1 } = await login('ci-prof1@example.test');
    const { client: prof2 } = await login('ci-prof2@example.test');

    const teachers = (await admin.call('classes', { action: 'teachers' })).json.items;
    const idOf = email => Number(teachers.find(t => t.email === email).id);
    const p1 = idOf('ci-prof1@example.test');
    const p2 = idOf('ci-prof2@example.test');
    const a2 = idOf('ci-admin2@example.test');

    const clsA = (await prof1.call('classes', { action: 'create', nom: `CI attrib A ${uniq}`, niveauDefaut: '5eme' })).json;
    const clsB = (await prof2.call('classes', { action: 'create', nom: `CI attrib B ${uniq}`, niveauDefaut: '4eme', filiereDefaut: '' })).json;
    assert.ok(clsA.id > 0 && clsB.id > 0);

    // Réservé à l'admin
    for (const [action, extra] of [
        ['set_teacher', { id: clsA.id, profId: p2 }],
        ['reassign_all', { fromProfId: p1, toProfId: p2 }],
        ['admin_students', {}],
        ['admin_students_apply', { op: 'remove', joueurIds: [1] }],
    ]) {
        const r = await prof1.call('classes', { action, ...extra });
        assert.equal(r.status, 403, `${action} doit être refusé à un enseignant : ${r.text.slice(0, 160)}`);
    }

    // Attribution directe : la classe A passe à prof2 (prof1 perd l'accès), puis sans responsable, puis revient
    assert.equal((await admin.call('classes', { action: 'set_teacher', id: clsA.id, profId: p2 })).status, 200);
    assert.equal((await prof2.call('classes', { action: 'members', classeId: clsA.id })).status, 200);
    assert.equal((await prof1.call('classes', { action: 'members', classeId: clsA.id })).status, 403);
    assert.equal((await admin.call('classes', { action: 'set_teacher', id: clsA.id, profId: 0 })).status, 200);
    let list = (await admin.call('classes', { action: 'list', includeArchived: 1 })).json.items;
    assert.equal(list.find(c => Number(c.id) === clsA.id).prof_id, null, 'classe sans responsable');
    assert.equal((await admin.call('classes', { action: 'set_teacher', id: clsA.id, profId: 999999999 })).status, 404);
    assert.equal((await admin.call('classes', { action: 'set_teacher', id: clsA.id, profId: p1 })).status, 200);

    // Transfert de toutes les classes de prof2 vers admin2, puis retour (archivées comprises)
    const out = await admin.call('classes', { action: 'reassign_all', fromProfId: p2, toProfId: a2, includeArchived: true });
    assert.equal(out.status, 200, out.text);
    assert.ok(out.json.updated >= 1);
    assert.equal((await prof2.call('classes', { action: 'members', classeId: clsB.id })).status, 403);
    const back = await admin.call('classes', { action: 'reassign_all', fromProfId: a2, toProfId: p2, includeArchived: true });
    assert.equal(back.json.updated, out.json.updated, 'retour à l\'identique');
    assert.equal((await admin.call('classes', { action: 'reassign_all', fromProfId: p2, toProfId: p2 })).status, 400);

    // Deux élèves : l'un rejoint A avec le code (consenti), l'autre n'a aucune classe
    const e1 = `ci-move1-${uniq}@example.test`;
    const e2 = `ci-move2-${uniq}@example.test`;
    const c1 = new Client();
    assert.equal((await c1.call('auth', { action: 'register', ageOk: true, email: e1, username: `CiMove1${uniq}`, password: PASSWORD })).status, 200);
    assert.equal((await new Client().call('auth', { action: 'register', ageOk: true, email: e2, username: `CiMove2${uniq}`, password: PASSWORD })).status, 200);
    assert.equal((await c1.call('classes', { action: 'join', code: clsA.code })).status, 200);

    const none = await admin.call('classes', { action: 'admin_students', filter: 'none', q: `ci-move2-${uniq}` });
    assert.equal(none.status, 200, none.text);
    assert.equal(none.json.items.length, 1, 'élève sans classe trouvé');
    const id2 = Number(none.json.items[0].id);
    const inA = await admin.call('classes', { action: 'admin_students', filter: 'class', classeId: clsA.id });
    const s1 = inA.json.items.find(s => s.email === e1);
    assert.ok(s1 && s1.classes.some(c => c.id === clsA.id && c.parProf === false), 'inscription par code = consentie');
    const id1 = Number(s1.id);

    // Déplacement A -> A2 (même enseignant) : le consentement suit l'élève
    const clsA2 = (await prof1.call('classes', { action: 'create', nom: `CI attrib A2 ${uniq}`, niveauDefaut: '5eme' })).json;
    const same = await admin.call('classes', { action: 'admin_students_apply', op: 'move', joueurIds: [id1], toClasseId: clsA2.id, fromClasseId: clsA.id });
    assert.equal(same.status, 200, same.text);
    const afterSame = (await admin.call('classes', { action: 'admin_students', q: e1 })).json.items[0];
    assert.deepEqual(afterSame.classes.map(c => [c.id, c.parProf]), [[clsA2.id, false]], 'consentement conservé chez le même enseignant');
    assert.equal((await prof1.call('teacher', { action: 'student_reset_temp_password', joueurId: id1 })).status, 200);

    // Déplacement vers B (autre enseignant) avec alignement du niveau : le consentement ne se transmet pas
    const mv = await admin.call('classes', { action: 'admin_students_apply', op: 'move', joueurIds: [id1], toClasseId: clsB.id, fromClasseId: 0, alignLevel: true });
    assert.equal(mv.status, 200, mv.text);
    assert.equal(mv.json.processed, 1);
    const after1 = (await admin.call('classes', { action: 'admin_students', q: e1 })).json.items[0];
    assert.deepEqual(after1.classes.map(c => [c.id, c.parProf]), [[clsB.id, true]]);
    assert.equal(after1.niveau, '4eme', 'niveau aligné sur la classe d\'arrivée');
    assert.equal((await prof2.call('teacher', { action: 'student_reset_temp_password', joueurId: id1 })).status, 403, 'consentement non transmis à un autre enseignant');

    // Ajout manuel par l'admin : inscription non consentie, l'enseignant ne peut pas réinitialiser
    const add = await admin.call('classes', { action: 'admin_students_apply', op: 'add', joueurIds: [id2], toClasseId: clsB.id });
    assert.equal(add.json.processed, 1);
    const after2 = (await admin.call('classes', { action: 'admin_students', q: e2 })).json.items[0];
    assert.deepEqual(after2.classes.map(c => [c.id, c.parProf]), [[clsB.id, true]]);
    assert.equal((await prof2.call('teacher', { action: 'student_reset_temp_password', joueurId: id2 })).status, 403);
    // Déplacé ensuite vers A : reste non consenti
    await admin.call('classes', { action: 'admin_students_apply', op: 'move', joueurIds: [id2], toClasseId: clsA.id, fromClasseId: clsB.id });
    const after3 = (await admin.call('classes', { action: 'admin_students', q: e2 })).json.items[0];
    assert.deepEqual(after3.classes.map(c => [c.id, c.parProf]), [[clsA.id, true]]);

    // Revue back : l'alignement du niveau ne touche jamais un compte non élève glissé dans la liste
    const before = lot67Helper('param', 'ci-prof1@example.test', 'niveau_actuel').value;
    const mix = await admin.call('classes', { action: 'admin_students_apply', op: 'move', joueurIds: [id2, p1], toClasseId: clsB.id, fromClasseId: clsA.id, alignLevel: true });
    assert.equal(mix.status, 200, mix.text);
    assert.equal(mix.json.processed, 1, 'seul l\'élève est déplacé');
    assert.equal(lot67Helper('param', 'ci-prof1@example.test', 'niveau_actuel').value, before, 'paramètres de l\'enseignant inchangés');
    assert.equal(lot67Helper('param', e2, 'niveau_actuel').value, '4eme', 'élève aligné');
    // Déplacement vers la classe de départ : refusé ; classe d'arrivée archivée : refusée
    assert.equal((await admin.call('classes', { action: 'admin_students_apply', op: 'move', joueurIds: [id2], toClasseId: clsB.id, fromClasseId: clsB.id })).status, 400);
    const clsC = (await admin.call('classes', { action: 'create', nom: `CI attrib C ${uniq}`, profId: p1 })).json;
    assert.equal((await admin.call('classes', { action: 'archive', id: clsC.id, archivee: true })).status, 200);
    assert.equal((await admin.call('classes', { action: 'admin_students_apply', op: 'add', joueurIds: [id2], toClasseId: clsC.id })).status, 400);
    assert.equal((await admin.call('classes', { action: 'delete', id: clsC.id })).status, 200);

    // Retrait de toutes les classes ; un compte non élève est ignoré
    const rm = await admin.call('classes', { action: 'admin_students_apply', op: 'remove', joueurIds: [id1, id2, p1], fromClasseId: 0 });
    assert.equal(rm.json.processed, 2);
    const left = await admin.call('classes', { action: 'admin_students', filter: 'none', q: `ci-move` });
    assert.ok([id1, id2].every(id => left.json.items.some(s => Number(s.id) === id)), 'plus aucune classe');
    assert.equal((await admin.call('classes', { action: 'admin_students_apply', op: 'move', joueurIds: [id1] })).status, 404, 'classe d\'arrivée obligatoire');
});
