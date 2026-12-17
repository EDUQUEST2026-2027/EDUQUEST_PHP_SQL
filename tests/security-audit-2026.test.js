/* =============================================================================
   TESTS/SECURITY-AUDIT-2026.TEST.JS — EDUQUEST v3.3.0
   Non-régression des correctifs de l'audit de sécurité (voir docs/SECURITE.md).

   Tests statiques (lecture du code source) : aucun serveur PHP / MySQL requis.
   Ils échouent si un correctif est retiré ou contourné par une modification future.

   EXÉCUTION : node --test tests/security-audit-2026.test.js
   ============================================================================= */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test.describe('Audit sécurité 2026 — correctifs serveur', () => {
    test('SEC-01 : api/ai.php fetch exige un compte et ne publie pas les questions élèves', () => {
        const ai = read('api/ai.php');
        assert.match(ai, /case 'fetch': \{[\s\S]*?if \(!\$user \|\| !eq_gate_is_allowed\(\$user\)\)/);
        assert.ok(ai.includes("'actif'      => $isAdmin ? 1 : 0"), 'questions générées par un élève : actif=0');
    });

    test('SEC-02 : prompt IA borné (avoidQuestions tronqué à 200 caractères)', () => {
        const n8n = read('includes/n8n-client.php');
        assert.ok(n8n.includes('0, 200)'), 'chaque entrée avoidQuestions doit être tronquée');
    });

    test('SEC-03 : eq_client_ip prend le saut X-Forwarded-For le plus à droite', () => {
        const log = read('includes/security-log.php');
        assert.ok(log.includes('array_reverse(array_map(\'trim\', explode(\',\', (string)$_SERVER[\'HTTP_X_FORWARDED_FOR\'])))'));
        assert.ok(log.includes('function eq_client_ip_bucket()'));
    });

    test('SEC-04 : compteurs anti-force brute incrémentés AVANT vérification', () => {
        const auth = read('api/auth.php');
        const gate = read('api/gate.php');
        const login = auth.slice(auth.indexOf("case 'login':"), auth.indexOf("case 'register':"));
        assert.ok(login.indexOf('eq_counter_hit($keyMail') < login.indexOf('eq_check_password('), 'login : hit avant bcrypt');
        const pin = auth.slice(auth.indexOf("case 'verify_pin':"));
        assert.ok(pin.indexOf('eq_counter_hit($key') < pin.indexOf('eq_verify_js_hash('), 'PIN : hit avant vérification');
        const unlock = gate.slice(gate.indexOf("case 'unlock':"));
        assert.ok(unlock.indexOf('eq_counter_hit($rlKey') < unlock.indexOf('eq_gate_verify_code('), 'gate : hit avant vérification');
        assert.ok(gate.includes("eq_counter_hit('eq_gate_global'"), 'gate : plafond global toutes IP');
    });

    test('SEC-05 : le bouton de déblocage efface les clés réellement utilisées', () => {
        const log = read('includes/security-log.php');
        const auth = read('api/auth.php');
        assert.ok(auth.includes("'eq_login_mail:' . eq_counter_hash($email) . ':'")); // HMAC depuis le lot 6 (V-43)
        assert.ok(log.includes("$prefixes[] = 'eq_login_mail:' . $h . ':';"));
        assert.ok(log.includes("'eq_pin:' . (int)$uid"));
        assert.equal(log.includes("'eq_login_email:'"), false, 'ancienne clé erronée supprimée');
    });

    test('SEC-06 : expiration admin effective sans PIN + PIN versionné + minuteur après CSRF', () => {
        const boot = read('includes/bootstrap.php');
        assert.ok(boot.includes('function eq_admin_pin_version()'));
        assert.ok(boot.includes("$GLOBALS['eq_csrf_verified'] = true;"));
        assert.match(boot, /if \(!empty\(\$GLOBALS\['eq_csrf_verified'\]\)\) \{\s*\$_SESSION\['admin_last_active'\] = \$now;/);
        assert.ok(boot.includes("unset(\$_SESSION['admin_panel_ok'], \$_SESSION['pin_ok'], \$_SESSION['pin_ver'], \$_SESSION['admin_last_active']);"));
    });

    test('SEC-07 : PIN validé → régénération de session + rotation CSRF', () => {
        const auth = read('api/auth.php');
        const pin = auth.slice(auth.indexOf("case 'verify_pin':"));
        assert.ok(pin.includes('session_regenerate_id(true);') && pin.includes('$csrf = eq_rotate_csrf();'));
    });

    test('SEC-08 : mot de passe actuel exigé pour tous les rôles + révocation des sessions', () => {
        const auth = read('api/auth.php');
        const boot = read('includes/bootstrap.php');
        assert.ok(auth.includes('mot de passe actuel exigé pour TOUS les rôles'));
        assert.ok(boot.includes("$_SESSION['pwfp']"), 'empreinte de mot de passe en session');
        assert.ok(read('js/admin.js').includes('DB.updateProfile({ password: pw, currentPassword })'));
    });

    test('SEC-09 : un secret masqué ne suit pas un changement d\'endpoint', () => {
        const state = read('includes/state.php');
        const cat = read('api/catalog.php');
        assert.ok(state.includes('function eq_secret_binding('));
        assert.ok(state.includes('($sameDest && isset($oldKeysById[$pid]))'));
        assert.ok(cat.includes('$sameDest ? (string)($old[\'apiKey\'] ?? \'\') : \'\''));
    });

    test('SEC-10 : anti-SSRF IPv6/CGNAT + épinglage DNS + réponse plafonnée', () => {
        const n8n = read('includes/n8n-client.php');
        assert.ok(n8n.includes('DNS_A | DNS_AAAA'));
        assert.ok(n8n.includes('CURLOPT_RESOLVE'));
        assert.ok(n8n.includes("ip2long('100.64.0.0')"));
        assert.ok(n8n.includes('EQ_N8N_MAX_RESPONSE_BYTES'));
    });

    test('SEC-11 : pas de « pass-the-hash » via le repli mot de passe en clair', () => {
        const acc = read('includes/accounts.php');
        assert.ok(acc.includes('$looksLikeHash'));
        assert.ok(acc.includes("password_hash('eduquest-dummy-'"), 'hash factice au coût courant');
    });

    test('SEC-12 : date des quêtes imposée par le serveur, attempts non vidable', () => {
        const state = read('includes/state.php');
        assert.ok(state.includes('$date = ($clientDate === $yesterday) ? $yesterday : $today;'));
        assert.ok(state.includes("$cle === 'attempts' && (!is_array($decoded) || $decoded === [])"));
    });

    test('SEC-13 : sanitizer admin_data en échec fermé', () => {
        const state = read('includes/state.php');
        assert.match(state, /if \(!\(\$data instanceof stdClass\)\) \{\s*\/\/[^\n]*\n\s*return '\{\}';/);
    });

    test('SEC-14 : PDO sans multi-requêtes, root refusé hors local, handler d\'exception global', () => {
        const db = read('includes/db.php');
        const boot = read('includes/bootstrap.php');
        assert.ok(db.includes('PDO::MYSQL_ATTR_MULTI_STATEMENTS'));
        assert.ok(db.includes('Compte MySQL root refusé hors environnement local.'));
        assert.ok(boot.includes('set_exception_handler('));
        assert.ok(boot.includes('function eq_require_same_origin()'));
    });

    test('SEC-15 : configuration serveur durcie', () => {
        const ht = read('.htaccess');
        assert.ok(ht.includes('RedirectMatch 404'), '.git/.vscode bloqués sans mod_rewrite');
        assert.ok(ht.includes('[F,L,NC]'), 'règles insensibles à la casse');
        assert.ok(fs.existsSync(path.join(ROOT, '.user.ini')));
        assert.match(read('.gitignore'), /\*\.sqlite/);
        const deploy = read('.github/workflows/deploy.yml');
        assert.ok(deploy.includes('contents: read') && deploy.includes('chmod 600'));
        assert.ok(read('outils/dev-router.php').includes("str_contains($path, '\\\\')"));
    });

    test('SEC-16 : RGPD — journaux purgés automatiquement et effacés avec le compte', () => {
        const log = read('includes/security-log.php');
        assert.ok(log.includes('EQ_LOG_RETENTION_DAYS'));
        assert.ok(log.includes('function eq_erase_account_logs('));
        assert.ok(read('api/members.php').includes('eq_erase_account($target)'), 'suppression admin = routine commune');
        assert.ok(read('includes/privacy.php').includes('eq_erase_account_logs($uid'));
        assert.ok(log.includes("'auth' => $deletedAuth"), 'clés attendues par api/logs.php');
    });
});

test.describe('Audit sécurité 2026 — correctifs client', () => {
    test('SEC-17 : le coût des articles est toujours un entier avant rendu HTML', () => {
        const store = read('js/admin-store.js');
        assert.ok(store.includes('cost: _parseIntPreserveZero(c.cost, 0, 0, 999999), _custom: true'));
        const app = read('js/app.js');
        assert.equal(/\$\{s\.cost\} pièces/.test(app), false);
        assert.equal(/\$\{t\.cost\} pièces/.test(app), false);
    });

    test('SEC-18 : la déconnexion purge la copie locale du compte (poste partagé)', () => {
        const db = read('js/db.js');
        assert.ok(db.includes('_purgeLocalScope(_scopeForEmail(leaving.email), true);'));
    });
});
