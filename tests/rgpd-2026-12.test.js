/* Vérification RGPD du 18/12/2026 : accord parental à l'inscription (moins de 15 ans) et nettoyage du code mort. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('Inscription : case « 15 ans ou accord parental » exigée côté navigateur et côté serveur', () => {
    assert.match(read('index.php'), /id="regAgeOk"[^>]*required/);
    const home = read('js/pages/home-auth-options.js');
    assert.match(home, /getElementById\('regAgeOk'\)/);
    assert.match(home, /DB\.register\(email, username, password, \{ ageOk \}\)/);
    assert.match(read('js/db.js'), /ageOk: !!\(consent && consent\.ageOk\)/);
    const auth = read('api/auth.php');
    assert.match(auth, /\(\$in\['ageOk'\] \?\? false\) !== true/);
    assert.match(auth, /'cle'\s*=> 'rgpd_inscription'/);
    // La remise à zéro de la progression garde la preuve de déclaration
    assert.match(read('includes/state.php'), /cle <> 'rgpd_inscription'/);
});

test('Pages : toutes les feuilles CSS et scripts passent par eq_asset() (version + date du fichier)', () => {
    for (const f of ['index.php', 'dashboard.php', 'map.php', 'credits.php', 'legal.php', 'admin.php', 'prof.php']) {
        assert.doesNotMatch(read(f), /\.(js|css)\?v=<\?= eq_e\(EQ_VERSION\) \?>/, f);
    }
});

test('Code mort retiré', () => {
    assert.ok(!fs.existsSync(path.join(__dirname, '..', 'sitemap.xml')), 'sitemap.xml statique (remplacé par sitemap.php)');
    assert.doesNotMatch(read('includes/questions.php'), /function eq_bank_questions\(\)/);
    assert.doesNotMatch(read('includes/bootstrap.php'), /function eq_is_staff\(/);
    assert.doesNotMatch(read('includes/n8n-client.php'), /function eq_n8n_is_safe_url\(/);
    assert.doesNotMatch(read('js/app.js'), /function currentNiveauBand\(/);
});
