const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Schéma SQL & migrations push-safe v3.1 : nouvelles tables et colonnes additives', () => {
    const schema = read('sql/schema.sql');
    const mirror = read('creation_tables.txt');
    const migrate = read('outils/migrate.php');

    assert.equal(schema, mirror, 'creation_tables.txt doit rester synchronisé avec sql/schema.sql');
    for (const tbl of ['signalements_questions', 'classes_groupes', 'classes_membres', 'evenements_config']) {
        assert.match(schema, new RegExp(`CREATE TABLE IF NOT EXISTS ${tbl}`), `Table ${tbl} manquante dans sql/schema.sql`);
    }
    for (const col of ['statut', 'motif_suspension', 'doit_changer_mdp']) {
        assert.match(schema, new RegExp(`\\b${col}\\b`), `Colonne joueurs.${col} manquante dans sql/schema.sql`);
        assert.match(migrate, new RegExp(`'${col}'`), `Migration additive joueurs.${col} manquante dans outils/migrate.php`);
    }
});

test('RBAC Enseignant & gestion fine des comptes côté PHP', () => {
    const boot = read('includes/bootstrap.php');
    const auth = read('api/auth.php');
    const members = read('api/members.php');

    assert.match(boot, /function eq_normalize_role/);
    assert.match(boot, /function eq_is_teacher/);
    assert.match(boot, /function eq_user_can/);
    assert.match(boot, /function eq_require_capability/);
    assert.match(auth, /account_suspended/);
    assert.match(auth, /doit_changer_mdp\s*=\s*0/);
    assert.match(members, /case 'suspend':/);
    assert.match(members, /case 'reset_temp_password':/);
    assert.match(members, /case 'promote_batch':/);
});

test('Lot 1 : Corbeille/Restauration, Snapshot JSON sans secrets & Import/Export CSV/JSON', () => {
    const catApi = read('api/catalog.php');
    const qApi = read('api/questions.php');
    const sysPanel = read('js/admin/system-panel.js');
    const qPanel = read('js/admin/questions-panel.js');

    assert.match(catApi, /case 'list_trash':/);
    assert.match(catApi, /case 'restore_item':/);
    assert.match(catApi, /case 'purge_item':/);
    assert.match(catApi, /case 'export_snapshot':/);
    assert.match(catApi, /case 'import_snapshot':/);
    assert.match(catApi, /n8nAuthToken/); // filtre d'exclusion de secrets sur import_snapshot
    assert.match(qApi, /case 'export_csv':/);
    assert.match(qApi, /case 'export_json':/);
    assert.match(qApi, /case 'import_file':/);
    assert.match(sysPanel, /restore_item/);
    assert.match(sysPanel, /export_snapshot/);
    assert.match(qPanel, /export_csv/);
    assert.match(qPanel, /import_file/);
});

test('Lot 2 : Signalements élèves & Suivi pédagogique (Analytics)', () => {
    const quizApi = read('api/quiz.php');
    const qApi = read('api/questions.php');
    const anApi = read('api/analytics.php');
    const anPanel = read('js/admin/analytics-panel.js');
    const appJs = read('js/app.js');

    assert.match(quizApi, /case 'report_question':/);
    assert.match(qApi, /case 'list_reports':/);
    assert.match(qApi, /case 'resolve_report':/);
    assert.match(anApi, /eq_require_capability\('analytics\.view'\)/);
    assert.match(anApi, /case 'export_csv':/);
    assert.match(anPanel, /EduAdminAnalyticsPanel/);
    assert.match(appJs, /window\._dashReportQuestion/);
});

test('Lot 3 & Lot 4 : Classes réelles, Événements planifiés & anti-triche serveur', () => {
    const clsApi = read('api/classes.php');
    const clsPanel = read('js/admin/classes-panel.js');
    const evPanel = read('js/admin/events-panel.js');
    const catalog = read('includes/catalog.php');
    const state = read('includes/state.php');
    const adminJs = read('js/admin.js');
    const adminPhp = read('admin.php');

    assert.match(clsApi, /case 'join':/);
    assert.match(clsApi, /case 'regen_code':/);
    assert.match(clsPanel, /EduAdminClassesPanel/);
    assert.match(evPanel, /EduAdminEventsPanel/);
    assert.match(catalog, /function eq_catalog_get_active_events/);
    assert.match(state, /eq_catalog_get_active_events/);
    assert.match(adminJs, /TEACHER_ALLOWED_TABS/);
    assert.match(adminJs, /openStudentPreview/);
    assert.match(adminPhp, /analytics-panel\.js/);
    assert.match(adminPhp, /classes-panel\.js/);
    assert.match(adminPhp, /events-panel\.js/);
});
