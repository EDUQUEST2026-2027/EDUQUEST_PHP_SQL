/* =============================================================================
   TESTS/SITE-GATE.TEST.JS — EDUQUEST v2.1.7
   Tests de sécurité et d'intégration du portail d'accès privé (mode tests).

   MODULES & FICHIERS TESTÉS :
   - includes/gate.php, includes/bootstrap.php
   - api/gate.php, api/auth.php, media.php
   - js/admin.js, css/admin.css, creation_tables.txt

   CAS COUVERTS :
   1. Enclenchement côté serveur dans bootstrap.php + exemption stricte d'admin.php.
   2. Sécurité du portail : HTTP 503, noindex/nofollow, codeHash jamais exposé,
      anti-force brute IP, rotation CSRF + session_regenerate_id au déverrouillage,
      blocage des inscriptions/connexions élèves et médias quand le portail est actif.
   3. Interface admin : bandeau de statut rapide sur tous les onglets, carte de
      configuration dans Réglages et actions toggle/save/revoke/clear.

   EXÉCUTION : node --test tests/site-gate.test.js
   ============================================================================= */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test.describe('Portail d\'accès privé (mode tests) — Backend PHP & sécurité', () => {
    test('includes/bootstrap.php charge gate.php, applique eq_gate_enforce() et expose gate dans eq_head_bridge()', () => {
        const boot = read('includes/bootstrap.php');
        assert.ok(boot.includes("require_once __DIR__ . '/gate.php';"), 'bootstrap.php doit charger includes/gate.php');
        assert.ok(boot.includes('eq_gate_enforce();'), 'bootstrap.php doit appeler eq_gate_enforce()');
        assert.ok(boot.includes("'gate'        => eq_gate_public_config("), 'eq_head_bridge doit exposer eq_gate_public_config');
    });

    test('includes/gate.php exempte admin.php, répond en 503 noindex et ne divulgue jamais codeHash', () => {
        const gate = read('includes/gate.php');
        assert.ok(gate.includes("'admin.php'"), 'admin.php doit rester exempté pour éviter tout auto-blocage');
        assert.ok(gate.includes("'api/gate.php'"), 'api/gate.php doit être exempté');
        assert.ok(gate.includes("'api/auth.php'"), 'api/auth.php doit gérer ses propres garde-fous');
        assert.ok(gate.includes('http_response_code(503);'), 'la page portail doit répondre en HTTP 503');
        assert.ok(gate.includes('X-Robots-Tag: noindex, nofollow'), 'la page portail doit bloquer l\'indexation');
        assert.ok(gate.includes("eq_gate_public_config"), 'projection publique présente');
        // Vérifie que eq_gate_public_config retourne hasCode et jamais codeHash
        const pubSection = gate.slice(
            gate.indexOf('function eq_gate_public_config'),
            gate.indexOf('function eq_gate_save_config')
        );
        assert.ok(pubSection.includes("'hasCode'"), 'eq_gate_public_config doit exposer hasCode');
        assert.equal(pubSection.includes("'codeHash' =>"), false, 'eq_gate_public_config ne doit jamais exposer codeHash');
        assert.ok(gate.includes('password_verify('), 'vérification du code en temps constant via password_verify');
        assert.ok(gate.includes('eq_dummy_password_verify('), 'protection anti-timing si aucun code n\'est configuré');
    });

    test('api/gate.php impose CSRF, admin pour toggle/save/revoke et rate-limiting IP pour unlock', () => {
        const apiGate = read('api/gate.php');
        assert.ok(apiGate.includes('eq_api_init();'), 'api/gate.php doit imposer POST + CSRF via eq_api_init()');
        assert.ok(apiGate.includes('eq_require_gate_admin()'), 'les actions d\'administration doivent vérifier eq_is_admin()');
        assert.ok(apiGate.includes('EQ_GATE_RL_MAX_PER_IP'), 'unlock doit appliquer un rate-limit par IP');
        assert.ok(apiGate.includes('password_hash($newCode, PASSWORD_DEFAULT)'), 'le code testeur doit être haché en bcrypt');
        assert.ok(apiGate.includes('session_regenerate_id(true)'), 'unlock doit régénérer l\'ID de session');
        assert.ok(apiGate.includes('eq_rotate_csrf()'), 'unlock doit faire tourner le jeton CSRF');
        assert.ok(apiGate.includes("case 'toggle':"), 'action toggle présente');
        assert.ok(apiGate.includes("case 'save':"), 'action save présente');
        assert.ok(apiGate.includes("case 'revoke':"), 'action revoke présente');
        assert.ok(apiGate.includes("case 'unlock':"), 'action unlock présente');
    });

    test('api/auth.php et media.php bloquent les externes lorsque le portail est actif', () => {
        const auth = read('api/auth.php');
        assert.ok(
            auth.includes('$gateBlocksStudents = eq_gate_is_enabled() && !eq_gate_is_tester_unlocked();')
                && auth.includes('if ($gateBlocksStudents && !($isAdminRow && $valid))'),
            'login élève doit être bloqué quand le portail est actif sans session testeur'
        );
        // Audit 2026-12 : le mot de passe d'un élève n'est jamais vérifié quand le portail est fermé (pas d'oracle)
        assert.ok(
            auth.includes('} elseif ($row && !$gateBlocksStudents) {'),
            'pas de vérification du mot de passe élève quand le portail est fermé'
        );
        assert.ok(auth.includes('if (!eq_gate_is_allowed())'), 'register / profile / me doivent contrôler le portail');

        const media = read('media.php');
        assert.ok(media.includes("'site_gate'"), 'media.php doit vérifier le portail site_gate');
        assert.ok(media.includes('http_response_code(503);'), 'media.php doit renvoyer 503 aux externes quand le portail est actif');
        assert.ok(media.includes("'private, no-store'"), 'media.php ne doit pas mettre en cache public quand le portail est actif');
    });

    test('creation_tables.txt documente site_gate et siteGateEnabled sans nécessiter de migration SQL', () => {
        const sql = read('creation_tables.txt');
        assert.ok(sql.includes("'site_gate'"), 'creation_tables.txt doit mentionner site_gate dans configuration_globale');
        assert.ok(sql.includes("'siteGateEnabled'"), 'creation_tables.txt doit initialiser siteGateEnabled dans configuration_site');
    });
});

test.describe('Portail d\'accès privé — Interface du panneau administrateur', () => {
    test('js/admin.js expose le bandeau rapide, la carte Réglages et les actions toggle/save/revoke/clear', () => {
        const adminJs = read('js/admin.js');
        assert.ok(adminJs.includes('function renderSiteGateBar()'), 'bandeau de statut rapide présent');
        assert.ok(adminJs.includes('function renderSiteGateCard()'), 'carte de configuration dans Réglages présente');
        assert.ok(adminJs.includes('admGateBarWrap'), 'le panneau rend le bandeau sur tous les onglets');
        assert.ok(adminJs.includes('ADM.toggleSiteGate('), 'bouton d\'activation/désactivation en un clic présent');
        assert.ok(adminJs.includes('ADM.saveSiteGate()'), 'action d\'enregistrement présente');
        assert.ok(adminJs.includes('ADM.revokeSiteGate()'), 'action de révocation des testeurs présente');
        assert.ok(adminJs.includes('ADM.generateSiteGateCode()'), 'générateur de code testeur présent');
        assert.ok(adminJs.includes("window.EduSync.apiBase + 'gate.php'"), 'appel de api/gate.php présent');
    });

    test('css/admin.css définit les styles du bandeau et des badges de statut du portail', () => {
        const adminCss = read('css/admin.css');
        assert.ok(adminCss.includes('.adm-gate-bar'), 'style .adm-gate-bar défini');
        assert.ok(adminCss.includes('.adm-gate-bar.is-locked'), 'style d\'alerte portail actif défini');
        assert.ok(adminCss.includes('.adm-gate-status-pill'), 'style de pastille de statut défini');
    });
});
