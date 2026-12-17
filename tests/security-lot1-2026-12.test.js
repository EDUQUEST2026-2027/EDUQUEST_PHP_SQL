const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
/** Extrait le bloc `case '<name>':` jusqu'au prochain `case ` de même niveau. */
const caseBlock = (src, name) => {
    const start = src.indexOf(`case '${name}': {`);
    assert.ok(start >= 0, `case ${name} introuvable`);
    const end = src.indexOf('\n    case ', start + 10);
    return src.slice(start, end > 0 ? end : undefined);
};

test('V-02 : verify_pin sans PIN configuré refuse et n\'ouvre jamais le panneau', () => {
    const block = caseBlock(read('api/auth.php'), 'verify_pin');
    const disabled = block.slice(block.indexOf('if (!eq_admin_pin_enabled())'), block.indexOf("$key = 'eq_pin:'"));
    assert.match(disabled, /eq_fail\('Code PIN non configuré/);
    assert.match(disabled, /403/);
    assert.match(disabled, /pin_not_configured/, 'tentative journalisée');
    assert.doesNotMatch(disabled, /admin_panel_ok/);
    assert.match(block, /session_regenerate_id\(true\)[\s\S]*eq_rotate_csrf\(\)/, 'rotation de session et CSRF au succès');
});

test('V-02 : le front ne dépend pas de verify_pin pour ouvrir le panneau sans PIN', () => {
    const admin = read('js/admin.js');
    assert.match(admin, /DB\.getAdminSecurityConfig\(\)\.pinEnabled\) \{\s*const pinCheck = await DB\.verifyAdminPin/);
    assert.match(read('js/db.js'), /action: 'unlock_admin'/);
});

test('V-01 : eq_teacher_trusts_student échoue fermé si la colonne ajoute_par_prof manque', () => {
    const boot = read('includes/bootstrap.php');
    const fn = boot.slice(boot.indexOf('function eq_teacher_trusts_student'));
    const guard = fn.slice(0, fn.indexOf('$found'));
    assert.match(guard, /!eq_column_exists\('classes_membres', 'ajoute_par_prof'\)\) \{\s*return false;/);
});

test('V-01 : save_game_data ne fait plus DELETE global des classes et conserve le marqueur', () => {
    const members = read('api/members.php');
    const block = members.slice(members.indexOf('// 10. Appartenance aux classes'), members.indexOf('$pdo->commit();', members.indexOf('// 10. Appartenance')));
    assert.doesNotMatch(block, /DELETE FROM classes_membres WHERE joueur_id = \?'/, 'plus de suppression de toutes les lignes');
    assert.match(block, /DELETE FROM classes_membres WHERE joueur_id = \? AND classe_id = \?/);
    assert.match(block, /eq_class_member_add\(\$cid, \$uid, true, \$now\)/, 'nouvelle classe ajoutée par l\'admin => ajoute_par_prof = 1');
    assert.doesNotMatch(block, /INSERT IGNORE INTO classes_membres/);
});

test('V-08 : migrate.php vérifie les colonnes critiques et échoue sans exit brutal', () => {
    const mig = read('outils/migrate.php');
    for (const col of ['ajoute_par_prof', 'doit_changer_mdp', 'statut']) {
        assert.match(mig.slice(mig.indexOf('function eq_migrate_critical_columns'), mig.indexOf('function eq_migrate_missing_critical_columns')), new RegExp(`'${col}'`));
    }
    assert.match(mig, /eq_migrate_missing_critical_columns\(\$pdo\);\s*if \(\$missingCritical\) \{\s*\$report\['ok'\] = false;/);
    // Le seul exit est dans le bloc CLI final (jamais dans la fonction appelée par api/catalog.php)
    const fnBody = mig.slice(mig.indexOf('function eq_run_safe_migrations'), mig.indexOf('// Exécution directe en ligne de commande'));
    assert.doesNotMatch(fnBody, /\bexit\s*[;(]/);
    assert.match(mig, /exit\(\$res\['ok'\] \? 0 : 1\)/);
    const deploy = read('.github/workflows/deploy.yml');
    assert.match(deploy, /if ! php outils\/migrate\.php; then[\s\S]*git reset --hard "\$PREVIOUS_COMMIT"[\s\S]*exit 1/);
});

test('V-05 : un enseignant ne traite et ne liste que les signalements de ses questions, sans e-mail élève', () => {
    const q = read('api/questions.php');
    const list = caseBlock(q, 'list_reports');
    assert.match(list, /if \(!\$isFullAdmin\)[\s\S]*qb\.cree_par = \?/);
    assert.match(list, /\$emailCol = ''/);
    const resolve = caseBlock(q, 'resolve_report');
    assert.match(resolve, /!\$isFullAdmin[\s\S]*eq_qapi_can_edit\(\$repQid, false, \$adminEmail\)[\s\S]*eq_fail\([^)]*403\)/);
    assert.match(resolve, /&& eq_qapi_can_edit\(\(int\)\$rep\['question_id'\], \$isFullAdmin, \$adminEmail\)/);
    for (const f of ['js/prof/questions-view.js', 'js/admin/questions-panel.js']) {
        assert.doesNotMatch(read(f), /joueur_email/, `${f} n'utilise pas l'e-mail du signaleur`);
    }
});

test('V-20 : mot de passe d\'un autre admin seulement après reconfirmation ; doit_changer_mdp forcé', () => {
    const m = read('api/members.php');
    assert.match(m, /function eq_members_require_reauth\(/);
    assert.match(m, /password_verify\(\$pw, \$hash\)/);
    assert.match(m, /eq_counter_hit\('eq_admin_reauth:'/);
    const upd = caseBlock(m, 'update');
    assert.match(upd, /\(\$target\['role'\] \?\? ''\) === 'admin'[\s\S]*eq_members_require_reauth\(\$me, \$patch\['confirmPassword'\]/);
    assert.match(upd, /UPDATE joueurs SET password_hash = \?, doit_changer_mdp = 1 WHERE id = \?/);
    const reset = caseBlock(m, 'reset_temp_password');
    assert.match(reset, /\(\$target\['role'\] \?\? ''\) === 'admin'[\s\S]*eq_members_require_reauth\(\$me, \$in\['confirmPassword'\]/);
    assert.match(reset, /doit_changer_mdp = 1/);
    assert.match(read('js/admin.js'), /confirmPassword/);
});

test('Intégration : scénarios du lot 1 exécutés par api-smoke.js', () => {
    const smoke = read('tests/integration/api-smoke.js');
    for (const needle of ['(V-02)', '(V-05)', '(V-20)', '(V-01)']) assert.ok(smoke.includes(needle), needle);
    assert.match(read('tests/integration/seed-accounts.php'), /ci-admin2@example\.test/);
});

test('Lot 3 : déploiement du commit testé, action épinglée par SHA, clé d\'hôte vérifiable (V-07, V-13)', () => {
    const d = read('.github/workflows/deploy.yml');
    assert.match(d, /appleboy\/ssh-action@[0-9a-f]{40}\b/, 'action épinglée par SHA complet');
    assert.doesNotMatch(d, /appleboy\/ssh-action@v/, 'plus d\'étiquette mutable');
    assert.match(d, /fingerprint: \$\{\{ secrets\.ALWAYSDATA_HOST_FINGERPRINT \}\}/);
    assert.match(d, /DEPLOY_SHA: \$\{\{ github\.sha \}\}/);
    assert.match(d, /git reset --hard "\$DEPLOY_SHA"/);
    assert.doesNotMatch(d, /git reset --hard origin\/main/);
    assert.match(d, /if: github\.ref == 'refs\/heads\/main'/);
    assert.match(d, /git reset --hard "\$PREVIOUS_COMMIT"\s*\n\s*clean_dev_files/);
});

test('Lot 2 (V-01) : reprise unique du consentement des inscriptions antérieures', () => {
    const m = read('outils/migrate.php');
    assert.match(m, /migration_v01_consentement_backfill/);
    assert.match(m, /SET cm\.ajoute_par_prof = 1\s+WHERE cm\.ajoute_par_prof = 0\s+AND j\.email NOT LIKE '%@eleves\.eduquest\.invalid'/);
    assert.match(m, /if \(!\$missingCritical\)/, 'reprise seulement si la colonne existe');
    assert.match(m, /beginTransaction\(\)[\s\S]*INSERT INTO configuration_globale[\s\S]*commit\(\)/, 'verrou posé dans la même transaction');
});
