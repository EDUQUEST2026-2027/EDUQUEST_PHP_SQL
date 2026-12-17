/* =============================================================================
   TESTS/SECURITY-LOT4-2026-12.TEST.JS — Lot 4 de l'audit du 17/12/2026
   -----------------------------------------------------------------------------
   Vérifications statiques (le comportement est exécuté dans
   tests/integration/api-smoke.js) :
     V-04 invitation acceptée par l'élève, V-32 join réservé aux élèves,
     V-24 codes de classe aléatoires + limite par IP, V-19 expiration du mot de
     passe temporaire, réglages pilotables depuis le panneau admin.
   ============================================================================= */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const caseBlock = (src, name) => {
    const start = src.indexOf(`case '${name}'`);
    assert.ok(start >= 0, `case '${name}' introuvable`);
    const next = src.indexOf('\n    case \'', start + 10);
    return src.slice(start, next > 0 ? next : undefined);
};
const fnBlock = (src, name) => {
    const start = src.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `fonction ${name} introuvable`);
    return src.slice(start, src.indexOf('\n}\n', start));
};

test('V-04 : table classes_invitations additive (schéma, liste des tables, diagnostic)', () => {
    const schema = read('sql/schema.sql');
    const m = schema.match(/CREATE TABLE IF NOT EXISTS classes_invitations \(([\s\S]*?)\) ENGINE=InnoDB/);
    assert.ok(m, 'table classes_invitations absente de sql/schema.sql');
    assert.match(m[1], /FOREIGN KEY \(classe_id\) REFERENCES classes_groupes\(id\) ON DELETE CASCADE/);
    assert.match(m[1], /FOREIGN KEY \(joueur_id\) REFERENCES joueurs\(id\) ON DELETE CASCADE/);
    assert.match(m[1], /UNIQUE KEY uq_invitation_classe_joueur \(classe_id, joueur_id\)/);
    assert.ok(schema.indexOf('CREATE TABLE IF NOT EXISTS classes_invitations') > schema.indexOf('CREATE TABLE IF NOT EXISTS classes_groupes'));
    assert.match(read('includes/db.php'), /'classes_invitations',/);
    assert.match(read('outils/diagnostic.php'), /'classes_invitations',/);
    // classes_membres n'est pas modifié : les inscriptions existantes restent actives
    assert.doesNotMatch(schema, /statut_invitation/);
});

test('sql/schema.sql : aucun commentaire en fin de ligne n\'ouvre une chaîne (apostrophe isolée, découpage de migrate.php)', () => {
    const bad = read('sql/schema.sql').split(/\r?\n/).filter(l => {
        if (l.trim().startsWith('--') || !l.includes('--')) return false;
        const comment = l.slice(l.indexOf('--'));
        return ((comment.match(/'/g) || []).length % 2) !== 0;
    });
    assert.deepEqual(bad, []);
});

test('V-04 : une invitation en attente ne donne aucun accès (eq_teacher_owns_student et listes sur classes_membres)', () => {
    const boot = read('includes/bootstrap.php');
    const owns = fnBlock(boot, 'eq_teacher_owns_student');
    assert.match(owns, /FROM classes_membres cm/);
    assert.doesNotMatch(owns, /classes_invitations/);
    for (const file of ['api/teacher.php', 'api/teacher-messages.php', 'api/assignments.php', 'api/analytics.php', 'api/members.php']) {
        assert.doesNotMatch(read(file), /classes_invitations/, `${file} ne doit pas lire les invitations en attente comme des inscriptions`);
    }
    // L'enseignant ne reçoit que pseudo + statut
    const pending = fnBlock(boot, 'eq_class_pending_invitations');
    assert.match(pending, /SELECT ci\.id, j\.username, ci\.cree_le/);
    assert.doesNotMatch(pending, /j\.email|j\.xp|j\.niveau/);
    // Échec fermé sans la table : pas d'ajout direct silencieux
    const create = fnBlock(boot, 'eq_class_invitation_create');
    assert.match(create, /if \(!eq_table_exists\('classes_invitations'\)\) \{[\s\S]*?eq_fail\([\s\S]*?, 503\);/);
    // Toute inscription active efface l'invitation (code, compte créé, ajout admin)
    const add = fnBlock(boot, 'eq_class_member_add');
    assert.equal((add.match(/eq_class_invitation_forget\(\$classeId, \$joueurId\)/g) || []).length, 3);
});

test('V-04 : add_member / add_members_batch d\'un enseignant créent une invitation ; l\'admin ajoute directement', () => {
    const classes = read('api/classes.php');
    const single = caseBlock(classes, 'add_member');
    assert.match(single, /if \(!eq_is_admin\(\$staff\) && eq_class_invitations_required\(\)\) \{[\s\S]*?eq_class_invitation_create\(/);
    assert.ok(single.indexOf('eq_class_invitation_create(') < single.indexOf('eq_class_member_add('), 'invitation avant tout ajout direct');
    const batch = caseBlock(classes, 'add_members_batch');
    assert.match(batch, /\$useInvitations = !eq_is_admin\(\$staff\) && eq_class_invitations_required\(\);/);
    assert.match(batch, /if \(\$useInvitations\) \{[\s\S]*?eq_class_invitation_create\([\s\S]*?continue;/);
    // Réponses enseignant
    assert.match(caseBlock(classes, 'members'), /'invitations' => eq_class_pending_invitations\(\$classeId\)/);
    assert.match(read('api/teacher.php'), /'invitations'\s*=> eq_class_pending_invitations\(\$classeId\)/);
});

test('V-04 : l\'élève accepte ou refuse SES invitations ; l\'enseignant peut annuler', () => {
    const classes = read('api/classes.php');
    assert.match(classes, /case 'accept_invitation':\s*case 'decline_invitation': \{/);
    const ans = caseBlock(classes, 'decline_invitation');
    assert.match(ans, /WHERE ci\.id = \? AND ci\.joueur_id = \?/, 'seul l\'élève invité peut répondre');
    assert.match(ans, /eq_class_member_add\(\$classeIdInv, \(int\)\$user\['id'\], false, \$nowAcc\)/);
    assert.match(ans, /eq_class_invitation_forget\(\$classeIdInv, \(int\)\$user\['id'\]\)/);
    assert.match(caseBlock(classes, 'my_classes'), /'invitations' => \$invitations/);
    const cancel = caseBlock(classes, 'cancel_invitation');
    assert.match(cancel, /eq_assert_class_access\(\$staff, \$classeId\)/);
    assert.match(cancel, /DELETE FROM classes_invitations WHERE id = \? AND classe_id = \?/);
    // Comptes créés par l'enseignant : inscription immédiate (inchangé)
    assert.match(caseBlock(read('api/teacher.php'), 'create_student'), /eq_class_member_add\(\$classeId, \$newId, false, \$nowCr\)/);
});

test('V-04 : interfaces élève, enseignant et admin', () => {
    const hub = read('js/features/teacher-hub.js');
    assert.match(hub, /action: accept \? 'accept_invitation' : 'decline_invitation'/);
    assert.match(hub, /state\.invitations = Array\.isArray\(clsRes\.invitations\)/);
    assert.match(hub, /acceptInvitation: acceptInvitation/);
    assert.match(hub, /declineInvitation: declineInvitation/);
    for (const file of ['js/prof/class-detail-view.js', 'js/admin/classes-panel.js']) {
        const src = read(file);
        assert.match(src, /res\.invited/, `${file} : message « invitation envoyée »`);
        assert.match(src, /cancel_invitation/, `${file} : annulation d'invitation`);
        assert.match(src, /invitation envoyée/);
    }
});

test('V-32 : join réservé au rôle élève, vérifié avant toute recherche de code', () => {
    const join = caseBlock(read('api/classes.php'), 'join');
    const roleIdx = join.search(/if \(eq_normalize_role\(\$user\['role'\] \?\? ''\) !== 'eleve'\) \{\s*eq_fail\([^;]*403\);/);
    assert.ok(roleIdx > 0, 'contrôle de rôle manquant');
    assert.ok(roleIdx < join.indexOf('SELECT * FROM classes_groupes'), 'le rôle est vérifié avant la recherche du code');
});

test('V-24 : codes de 8 caractères aléatoires ; limite par compte ET par IP sur join', () => {
    const classes = read('api/classes.php');
    const gen = fnBlock(classes, 'eq_generate_class_code');
    assert.match(gen, /\$chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';/);
    assert.match(gen, /for \(\$i = 0; \$i < 8; \$i\+\+\)/);
    assert.match(gen, /random_int\(0, \$max\)/);
    assert.doesNotMatch(gen, /\$nom\b(?!\s*=)/, 'le nom de la classe ne doit plus servir de préfixe');
    assert.doesNotMatch(gen, /mt_rand|rand\(|bin2hex/);
    const join = caseBlock(classes, 'join');
    assert.match(join, /eq_counter_hit\('eq_cls_join:' \. \(int\)\$user\['id'\], 900\) > 15/, 'limite par compte conservée');
    assert.match(join, /\$joinIpKey = 'eq_cls_join_ip:' \. eq_counter_hash\(eq_client_ip_bucket\(\)\);/);
    assert.match(join, /eq_counter_get\(\$joinIpKey\) >= 40/);
    assert.match(join, /eq_counter_hit\(\$joinIpKey, 900\);\s*eq_fail\('Aucune classe active/);
    // Les anciens codes restent valides : recherche exacte inchangée
    assert.match(join, /WHERE code_invitation = \? AND actif = 1', \[\$code\]/);
});

test('V-19 : colonne d\'expiration additive, non critique, posée par tous les mots de passe temporaires', () => {
    assert.match(read('sql/schema.sql'), /mdp_temp_expire_le DATETIME\s+DEFAULT NULL/);
    const migrate = read('outils/migrate.php');
    assert.match(migrate, /'mdp_temp_expire_le' => 'ADD COLUMN `mdp_temp_expire_le` DATETIME DEFAULT NULL'/);
    assert.doesNotMatch(fnBlock(migrate, 'eq_migrate_critical_columns'), /mdp_temp_expire_le/);

    const teacher = read('api/teacher.php');
    assert.match(caseBlock(teacher, 'create_student'), /eq_temp_password_set_expiry\(\$newId, eq_initial_password_ttl_hours\(\)\)/);
    assert.match(caseBlock(teacher, 'student_reset_temp_password'), /eq_temp_password_set_expiry\(\$joueurId\)/);
    const members = read('api/members.php');
    assert.match(caseBlock(members, 'reset_temp_password'), /eq_temp_password_set_expiry\(\$uid\)/);
    assert.match(caseBlock(members, 'update'), /if \(!empty\(\$patch\['password'\]\)\) \{[\s\S]*?eq_temp_password_set_expiry\(\$uid\)/);

    const boot = read('includes/bootstrap.php');
    // Colonne absente => comportement actuel, sans erreur
    assert.match(fnBlock(boot, 'eq_temp_password_expired'), /!eq_column_exists\('joueurs', 'mdp_temp_expire_le'\)[\s\S]*?return false;/);
    assert.match(fnBlock(boot, 'eq_temp_password_set_expiry'), /eq_column_exists\('joueurs', 'mdp_temp_expire_le'\)/);
    assert.match(fnBlock(boot, 'eq_temp_password_ttl_hours'), /eq_site_config\('tempPasswordTtlHours', 72\)/);
    assert.match(fnBlock(boot, 'eq_temp_password_ttl_hours'), /min\(720, max\(1,/);
});

test('V-19 : connexion refusée après vérification du mot de passe ; expiration effacée au changement', () => {
    const auth = read('api/auth.php');
    const login = caseBlock(auth, 'login');
    const expIdx = login.indexOf('eq_temp_password_expired((int)$row[\'id\'])');
    assert.ok(expIdx > 0, 'contrôle d\'expiration manquant');
    assert.ok(expIdx > login.indexOf('if (!$valid) {'), 'contrôle APRÈS la vérification du mot de passe (pas d\'oracle)');
    assert.ok(expIdx < login.indexOf('eq_auth_success('), 'contrôle AVANT l\'ouverture de session');
    assert.match(login, /Mot de passe temporaire expiré : demandez-en un nouveau/);
    const profile = caseBlock(auth, 'profile');
    assert.match(profile, /if \(eq_temp_password_expired\(\(int\)\$user\['id'\]\)\) \{\s*eq_fail\(/);
    assert.match(profile, /doit_changer_mdp = 0 WHERE id = \?'[^\n]*\n\s*eq_temp_password_clear_expiry\(\(int\)\$user\['id'\]\);/);
});

test('Réglages pilotables depuis le panneau admin (défauts sûrs)', () => {
    const store = read('js/admin-store.js');
    const admin = read('js/admin.js');
    assert.match(store, /teacherEmailAddRequiresConsent: true,/);
    assert.match(store, /tempPasswordTtlHours: 72,/);
    assert.match(store, /teacherEmailAddRequiresConsent: boolOpt\('teacherEmailAddRequiresConsent', true\)/);
    assert.match(store, /_parseIntPreserveZero\(values\.tempPasswordTtlHours, cur\.tempPasswordTtlHours \?\? 72, 1, 720\)/);
    assert.match(admin, /id="admSiteTeacherEmailConsent" \$\{siteCfg\.teacherEmailAddRequiresConsent !== false \? 'checked' : ''\}/);
    assert.match(admin, /id="admSiteTempPwTtl" min="1" max="720" value="\$\{siteCfg\.tempPasswordTtlHours \?\? 72\}"/);
    assert.match(admin, /tempPasswordTtlHours, initialPasswordTtlDays, sessionAbsoluteMaxDays, teacherEmailAddRequiresConsent,/);
    const required = fnBlock(read('includes/bootstrap.php'), 'eq_class_invitations_required');
    assert.match(required, /eq_site_config\('teacherEmailAddRequiresConsent', true\)/, 'activé par défaut');
});
