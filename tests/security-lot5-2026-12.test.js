/* =============================================================================
   TESTS/SECURITY-LOT5-2026-12.TEST.JS — Lot 5 de l'audit du 17/12/2026
   -----------------------------------------------------------------------------
   Vérifications statiques (le comportement est exécuté dans
   tests/integration/api-smoke.js) :
     V-06 jetons « rester connecté » révocables (table sessions_appareils,
          rotation, expiration absolue, déconnexion de tous les appareils),
     V-21 politique des nouveaux mots de passe (8 caractères, liste intégrée,
          72 octets, promotion admin),
     V-22 amorçage du premier admin par script CLI, clair refusé ensuite,
     V-23 ancien format de PIN sh2_ refusé seul.
   ============================================================================= */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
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

test('V-06 : table sessions_appareils additive (schéma, migration, santé, diagnostic)', () => {
    const schema = read('sql/schema.sql');
    const m = schema.match(/CREATE TABLE IF NOT EXISTS sessions_appareils \(([\s\S]*?)\) ENGINE=InnoDB/);
    assert.ok(m, 'table sessions_appareils absente de sql/schema.sql');
    for (const col of ['joueur_id', 'selecteur', 'validateur_hash', 'validateur_prec_hash', 'rotation_le', 'empreinte_mdp', 'cree_le', 'dernier_usage_le', 'expire_le', 'user_agent']) {
        assert.match(m[1], new RegExp(`\\n\\s+${col}\\s`), `colonne ${col} manquante`);
    }
    assert.match(m[1], /FOREIGN KEY \(joueur_id\) REFERENCES joueurs\(id\) ON DELETE CASCADE/);
    assert.match(m[1], /UNIQUE KEY uq_sessions_appareils_selecteur \(selecteur\)/);
    assert.match(m[1], /INDEX idx_sessions_appareils_expire \(expire_le\)/);
    assert.ok(schema.indexOf('CREATE TABLE IF NOT EXISTS sessions_appareils') > schema.indexOf('CREATE TABLE IF NOT EXISTS joueurs'));
    // Colonne de génération : dans le schéma ET dans les migrations additives
    assert.match(schema, /generation_sessions INT\s+NOT NULL DEFAULT 0/);
    const migrate = read('outils/migrate.php');
    assert.match(migrate, /'generation_sessions' => 'ADD COLUMN `generation_sessions` INT NOT NULL DEFAULT 0'/);
    assert.match(migrate, /SHOW TABLES LIKE 'sessions_appareils'/);
    // Le nom diffère de l'ancienne table supprimée par la migration (aucune perte)
    assert.doesNotMatch(schema, /sessions_persistantes/);
    assert.match(read('includes/db.php'), /'sessions_appareils',/);
    assert.match(read('outils/diagnostic.php'), /'sessions_appareils',/);
});

test('V-06 : cookie selecteur:validateur, empreinte SHA-256 en base, hash_equals, rotation, prolongation glissante et plafond absolu', () => {
    const boot = read('includes/bootstrap.php');
    const create = fnBlock(boot, 'eq_remember_create_token');
    assert.match(create, /random_bytes\(12\)/);
    assert.match(create, /random_bytes\(32\)/);
    assert.match(create, /eq_remember_validator_hash\(\$validator\)/, 'seule l\'empreinte du validateur est stockée');
    assert.match(create, /\$selector \. ':' \. \$validator/);
    assert.match(create, /eq_str_sub\([^;]*0, 160\)/, 'user-agent tronqué');
    assert.match(fnBlock(boot, 'eq_remember_validator_hash'), /hash\('sha256'/);

    const restore = fnBlock(boot, 'eq_remember_restore_token');
    assert.match(restore, /hash_equals\(\(string\)\$row\['validateur_hash'\], \$presented\)/);
    assert.match(restore, /SET validateur_prec_hash = validateur_hash, validateur_hash = \?/, 'rotation du validateur');
    assert.match(restore, /WHERE id = \? AND validateur_hash = \?/, 'rotation conditionnelle (concurrence)');
    assert.match(restore, /EQ_REMEMBER_GRACE_SECONDS/);
    assert.match(restore, /remember_token_replay/, 'rejeu journalisé et jeton supprimé');
    assert.match(restore, /expire_le/);
    assert.match(restore, /eq_session_absolute_max_seconds\(\)/, 'plafond absolu depuis la connexion d\'origine');
    assert.match(restore, /eq_session_lifetime_seconds\(\)/, 'prolongation glissante à chaque usage');
    assert.match(restore, /'suspendu'/);
    assert.match(restore, /empreinte_mdp/);
    // I7 : l'échéance glisse à chaque rotation mais ne dépasse jamais cree_le + sessionAbsoluteMaxDays
    assert.match(restore, /dernier_usage_le = \?, expire_le = \?/);
    assert.match(restore, /min\(\$now \+ eq_session_lifetime_seconds\(\), \$createdTs \+ eq_session_absolute_max_seconds\(\)\)/);
    const absFn = fnBlock(boot, 'eq_session_absolute_max_seconds');
    assert.match(absFn, /eq_site_config\('sessionAbsoluteMaxDays', 365\)/);
    assert.match(absFn, /min\(730, max\(30,/);
    assert.match(read('js/admin-store.js'), /_parseIntPreserveZero\(values\.sessionAbsoluteMaxDays, cur\.sessionAbsoluteMaxDays \?\? 365, 30, 730\)/);
    assert.match(read('js/admin.js'), /id="admSiteSessionAbsDays" min="30" max="730"/);

    const fin = fnBlock(boot, 'eq_remember_finalize_restore');
    assert.match(fin, /session_regenerate_id\(true\)/);
    assert.match(fin, /eq_rotate_csrf\(\)/);
    assert.match(fin, /unset\(\$_SESSION\['admin_panel_ok'\], \$_SESSION\['pin_ok'\]/, 'jamais le panneau admin');
    assert.doesNotMatch(fin, /\$_SESSION\['admin_panel_ok'\]\s*=/);
    assert.doesNotMatch(fin, /\$_SESSION\['pin_ok'\]\s*=/);
    assert.match(fin, /\$_SESSION\['auth_at'\] = \$authAt/);
});

test('V-06 : compatibilité (table absente = ancien cookie HMAC) et ancien cookie accepté une seule fois', () => {
    const boot = read('includes/bootstrap.php');
    const issue = fnBlock(boot, 'eq_issue_remember_cookie');
    assert.match(issue, /if \(eq_remember_table_ready\(\)\)/);
    assert.match(issue, /hash_hmac\('sha256', "v2\|/, 'repli HMAC conservé sans la table');
    const legacy = fnBlock(boot, 'eq_remember_restore_legacy');
    assert.match(legacy, /hash_equals\(\$expected, \$sig\)/);
    assert.match(legacy, /eq_counter_hit\(\$usedKey/, 'marqueur posé avant la conversion');
    assert.match(legacy, /eq_remember_create_token\(\$uid, \(string\)\$row\['password_hash'\], \$expTs\)/, 'échéance d\'origine conservée');
    assert.match(legacy, /\$gen > 0/, 'refusé après « déconnecter tous les appareils »');
    const restore = fnBlock(boot, 'eq_try_restore_remember_session');
    assert.match(restore, /eq_remember_restore_legacy\(\$raw\)/);
});

test('V-06 : révocation à la déconnexion, au changement de mot de passe, à la suspension et aux réinitialisations', () => {
    const boot = read('includes/bootstrap.php');
    const auth = read('api/auth.php');
    const members = read('api/members.php');
    const teacher = read('api/teacher.php');

    assert.match(fnBlock(boot, 'eq_remember_forget_current'), /DELETE FROM sessions_appareils WHERE selecteur = \?/);
    const revokeAll = fnBlock(boot, 'eq_revoke_all_devices');
    assert.match(revokeAll, /DELETE FROM sessions_appareils WHERE joueur_id = \?/);
    assert.match(revokeAll, /generation_sessions = generation_sessions \+ 1/);
    const clear = fnBlock(boot, 'eq_clear_remember_cookie');
    assert.match(clear, /eq_remember_forget_current\(\)/);
    assert.match(clear, /eq_revoke_all_devices\(\$uid\)/);
    // Sessions ouvertes : génération et expiration absolue contrôlées à chaque requête
    const cur = fnBlock(boot, 'eq_current_user');
    assert.match(cur, /\$_SESSION\['sess_gen'\]/);
    assert.match(cur, /\(time\(\) - \$authAt\) > eq_session_absolute_max_seconds\(\)/);
    // Purge des jetons expirés (à la connexion + probabiliste)
    assert.match(fnBlock(boot, 'eq_remember_purge_expired'), /mt_rand\(1, 100\)/);
    assert.match(fnBlock(boot, 'eq_issue_remember_cookie'), /eq_remember_purge_expired\(\$uid\)/);

    assert.match(caseBlock(auth, 'logout'), /eq_clear_remember_cookie\(/);
    const everywhere = caseBlock(auth, 'logout_everywhere');
    assert.match(everywhere, /eq_revoke_all_devices\(\$uid, true\)/);
    assert.match(everywhere, /session_regenerate_id\(true\)/);
    assert.match(caseBlock(auth, 'profile'), /eq_clear_remember_cookie\(\(int\)\$user\['id'\], true\)/);
    const success = fnBlock(auth, 'eq_auth_success');
    assert.match(success, /\$_SESSION\['auth_at'\] = time\(\)/);
    assert.match(success, /\$_SESSION\['sess_gen'\] = \$gen/);

    assert.match(caseBlock(members, 'suspend'), /eq_revoke_all_devices\(\$uid\)/);
    assert.match(caseBlock(members, 'reset_temp_password'), /eq_revoke_all_devices\(\$uid\)/);
    assert.match(caseBlock(members, 'update'), /eq_revoke_all_devices\(\$uid\)/);
    const rv = caseBlock(members, 'revoke_sessions');
    assert.match(rv, /eq_require_admin_api\(\)/);
    assert.match(rv, /eq_revoke_all_devices\(\$uid, \$isSelf\)/);
    assert.match(caseBlock(teacher, 'student_reset_temp_password'), /eq_revoke_all_devices\(\$joueurId\)/);
});

test('V-06 : boutons « Déconnecter tous mes appareils » (profil joueur) et fiche membre (admin), réglage de durée', () => {
    const index = read('index.php');
    const app = ['js/app.js', 'js/pages/home-auth-options.js', 'js/pages/map-page.js', 'js/pages/dashboard-page.js'].map(read).join('\n');
    const admin = read('js/admin.js');
    assert.match(index, /id="logoutAllBtn"/);
    assert.match(app, /action: 'logout_everywhere'/);
    assert.match(admin, /data-on-click="ADM\.revokeMemberSessions\(this\.dataset\.email\)"/);
    assert.match(admin, /async revokeMemberSessions\(email\)/);
    assert.match(admin, /action: 'revoke_sessions', email/);
    assert.match(admin, /id="admSiteSessionDays" min="1" max="365"/);
    assert.match(read('js/admin-store.js'), /sessionDurationDays: 30,/);
    // Le balayage « charge vide » de l'intégration ne doit pas déconnecter ses propres clients
    const smoke = read('tests/integration/api-smoke.js');
    assert.match(smoke, /'logout_everywhere'/);
    assert.match(smoke, /'revoke_sessions'/);
});

test('V-21 : politique des nouveaux mots de passe, liste intégrée, 72 octets, réglage admin 6..64 (défaut 8)', () => {
    const acc = read('includes/accounts.php');
    assert.match(acc, /const EQ_PASSWORD_DEFAULT_MIN_LEN = 8;/);
    assert.match(acc, /const EQ_PASSWORD_MAX_BYTES = 72;/);
    assert.match(acc, /const EQ_PASSWORD_MAX_LEN = 128;/, 'les comptes existants se connectent toujours');
    assert.match(fnBlock(acc, 'eq_min_password_length'), /min\(EQ_PASSWORD_MIN_LEN_CAP, max\(EQ_PASSWORD_MIN_LEN, \(int\)\$raw\)\)/);
    const policy = fnBlock(acc, 'eq_password_policy_error');
    assert.match(policy, /strlen\(\$password\) > EQ_PASSWORD_MAX_BYTES/);
    assert.match(policy, /eq_password_is_common\(\$password\)/);
    assert.match(policy, /eq_validate_admin_password\(\$password\)/);
    assert.match(fnBlock(acc, 'eq_create_account'), /eq_password_policy_error\(\$password/);
    assert.match(fnBlock(acc, 'eq_check_password'), /strlen\(\$password\) > EQ_PASSWORD_MAX_LEN/);

    // Liste intégrée : ~100 entrées en minuscules, sans le mot de passe de la CI
    const list = [...read('includes/common-passwords.php').matchAll(/'([^']+)'/g)].map(m => m[1]);
    assert.ok(list.length >= 90 && list.length <= 200, `liste de ~100 mots de passe (${list.length})`);
    assert.ok(list.every(p => p === p.toLowerCase()), 'entrées en minuscules');
    assert.ok(!list.includes('cionly-passw0rd-2026!'));
    assert.ok(list.includes('azerty123') && list.includes('motdepasse'));

    assert.match(fnBlock(read('includes/bootstrap.php'), 'eq_validate_admin_password'), /EQ_PASSWORD_MAX_BYTES/);
    assert.match(caseBlock(read('api/auth.php'), 'profile'), /eq_password_policy_error\(\$pw, \(string\)\$user\['role'\]\)/);
    const upd = caseBlock(read('api/members.php'), 'update');
    assert.match(upd, /eq_password_policy_error\(\$pw, \$effectiveRole\)/);
    assert.match(upd, /\$effectiveRole === 'admin' && \(\$target\['role'\] \?\? ''\) !== 'admin'[\s\S]*doit_changer_mdp = 1/, 'promotion admin => changement imposé');

    // Réglage pilotable depuis le panneau admin
    const store = read('js/admin-store.js');
    assert.match(store, /minPasswordLength: 8,/);
    assert.match(store, /_parseIntPreserveZero\(values\.minPasswordLength, cur\.minPasswordLength \?\? 8, 6, 64\)/);
    assert.match(read('js/admin.js'), /id="admSiteMinPwLen" min="6" max="64" value="\$\{siteCfg\.minPasswordLength \?\? 8\}"/);
    assert.match(['js/app.js', 'js/pages/home-auth-options.js', 'js/pages/map-page.js', 'js/pages/dashboard-page.js'].map(read).join('\n'), /parseInt\(getSiteConfigSafe\(\)\.minPasswordLength, 10\) \|\| 8/);
    // Relèvement unique de l'ancien défaut enregistré (6 -> 8), verrouillé
    const migrate = read('outils/migrate.php');
    assert.match(migrate, /migration_v21_min_password_length/);
    assert.match(migrate, /cle = 'minPasswordLength' AND TRIM\(valeur\) = '6'/);
});

test('V-22 : script CLI create-admin, clair accepté seulement pendant l\'amorçage, documentation', () => {
    const cli = read('outils/create-admin.php');
    assert.match(cli, /if \(PHP_SAPI !== 'cli'\) \{\s*http_response_code\(404\);/);
    assert.match(cli, /password_hash\(\$password, PASSWORD_DEFAULT\)/);
    assert.match(cli, /stty -echo/);
    assert.match(cli, /--password-stdin/);
    assert.doesNotMatch(cli, /require[^;]*bootstrap\.php/, 'aucune session HTTP en CLI');
    const acc = read('includes/accounts.php');
    const chk = fnBlock(acc, 'eq_check_password');
    assert.match(chk, /if \(!eq_plaintext_bootstrap_allowed\(\)\)/);
    assert.match(chk, /plaintext_password_refused/);
    assert.match(fnBlock(acc, 'eq_plaintext_bootstrap_allowed'), /role = 'admin'/);
    assert.match(read('sql/schema.sql'), /php outils\/create-admin\.php/);
    assert.match(read('docs/REPRISE_ET_DEPLOIEMENT.md'), /outils\/create-admin\.php/);
    assert.match(read('README.md'), /outils\/create-admin\.php/);
    assert.match(read('outils/.htaccess'), /Require all denied|Deny from all/i);
});

test('V-23 : PIN sh2_ refusé seul, converti en PBKDF2 au déverrouillage par mot de passe + PIN', () => {
    const auth = read('api/auth.php');
    const verify = fnBlock(auth, 'eq_verify_js_hash');
    assert.match(verify, /\$kind === 'sh2' && \(\$allowLegacy \|\| !function_exists\('hash_pbkdf2'\)\)/);
    const vp = caseBlock(auth, 'verify_pin');
    assert.match(vp, /eq_admin_pin_is_legacy\(\)/);
    assert.match(vp, /pinReconfigureRequired/);
    assert.ok(vp.indexOf('eq_admin_pin_is_legacy()') < vp.indexOf('eq_verify_js_hash('), 'refus avant toute vérification');
    const ua = caseBlock(auth, 'unlock_admin');
    assert.match(ua, /eq_verify_js_hash\(\$pin, \(string\)\(\$sec\['pinHash'\] \?\? ''\), \$pinLegacy\)/);
    assert.match(ua, /eq_upgrade_legacy_pin\(\$pin, \$email\)/);
    assert.match(fnBlock(auth, 'eq_upgrade_legacy_pin'), /'pbkdf2_' \. bin2hex\(\$salt\) \. '_' \. hash_pbkdf2\('sha256', \$pin, \$salt, 100000, 64\)/);
});
