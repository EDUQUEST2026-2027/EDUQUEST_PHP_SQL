/* =============================================================================
   TESTS/TOTP.TEST.JS — EDUQUEST v3.4.0
   Suite unitaire : double authentification admin (includes/totp.php).

   CAS COUVERTS :
   1. Vecteurs officiels de la RFC 6238 (SHA-1, 6 chiffres) et aller-retour base32.
   2. Anti-rejeu : un compteur déjà utilisé est refusé ; décalage d'horloge de ±30 s toléré.
   3. Le panneau ne s'ouvre pas à la connexion ni par le PIN seul quand la 2FA est active.

   EXÉCUTION : node --test tests/totp.test.js (nécessite php en ligne de commande)
   ============================================================================= */

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
let hasPhp = true;
try { execFileSync('php', ['-v'], { stdio: 'ignore' }); } catch { hasPhp = false; }

function php(code) {
    return execFileSync('php', ['-r', `require ${JSON.stringify(path.join(ROOT, 'includes/totp.php'))}; ${code}`], { encoding: 'utf8' }).trim();
}

test('RFC 6238 : vecteurs de test SHA-1 et base32', { skip: !hasPhp && 'php absent' }, () => {
    const out = php('$s = eq_base32_encode("12345678901234567890");'
        + 'echo $s, " ", eq_totp_code($s, intdiv(59, 30)), " ", eq_totp_code($s, intdiv(1111111109, 30)), " ",'
        + 'eq_totp_code($s, intdiv(1234567890, 30)), " ", (eq_base32_decode($s) === "12345678901234567890" ? "ok" : "ko");');
    assert.equal(out, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ 287082 081804 005924 ok');
});

test('anti-rejeu et tolérance d\'horloge', { skip: !hasPhp && 'php absent' }, () => {
    const out = php('$s = eq_base32_encode("12345678901234567890"); $c = eq_totp_code($s, 1);'
        + 'var_export([eq_totp_verify($s, $c, null, 59), eq_totp_verify($s, $c, 1, 59), eq_totp_verify($s, $c, null, 75), eq_totp_verify($s, $c, null, 200), eq_totp_verify($s, "12a456", null, 59)]);');
    assert.equal(out.replace(/\s+/g, ' '), "array ( 0 => 1, 1 => NULL, 2 => 1, 3 => NULL, 4 => NULL, )");
});

test('la 2FA active bloque l\'ouverture du panneau sans code', () => {
    const auth = fs.readFileSync(path.join(ROOT, 'api/auth.php'), 'utf8');
    assert.match(auth, /\$totpRequired = \$user && \$role === 'admin' && eq_totp_enabled/);
    assert.match(auth, /!\$pinRequired && !\$totpRequired\)/, 'la connexion n\'ouvre pas le panneau');
    assert.match(auth, /eq_totp_check_user\(\(int\)\$user\['id'\], \$totp\)/, 'unlock_admin exige le code');
    assert.match(auth, /Double authentification activée : déverrouillez avec mot de passe et code/, 'verify_pin refuse');
});

test('admin.php charge totp-panel.js + qr-svg.js et expose la carte TOTP dans Réglages et Système', () => {
    const adminPhp = fs.readFileSync(path.join(ROOT, 'admin.php'), 'utf8');
    const adminJs = fs.readFileSync(path.join(ROOT, 'js/admin.js'), 'utf8');
    const totpJs = fs.readFileSync(path.join(ROOT, 'js/admin/totp-panel.js'), 'utf8');
    assert.match(adminPhp, /js\/prof\/qr-svg\.js/, 'admin.php doit charger qr-svg.js pour le QR code TOTP');
    assert.match(adminPhp, /js\/admin\/totp-panel\.js/, 'admin.php doit charger totp-panel.js');
    assert.match(adminJs, /EduAdminTotp\.renderCard\(\)/, 'la carte TOTP est affichée dans Réglages');
    assert.match(adminJs, /EduAdminTotp\.bind\(\)/, 'la carte TOTP est initialisée dans Réglages');
    assert.match(totpJs, /data-totp-act="setup"/, 'bouton d\'activation TOTP présent');
    assert.match(totpJs, /data-totp-act="disable"/, 'bouton de désactivation TOTP présent');
});
