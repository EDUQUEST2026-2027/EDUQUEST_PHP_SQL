const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Schéma SQL & migrations push-safe v3.1 : tables canoniques et colonnes additives', () => {
    const schema = read('sql/schema.sql');
    const migrate = read('outils/migrate.php');

    assert.equal(fs.existsSync(path.join(ROOT, 'creation_tables.txt')), false, 'Le doublon creation_tables.txt doit rester supprimé (sql/schema.sql est la source unique)');
    for (const tbl of ['signalements_questions', 'classes_groupes', 'classes_membres', 'evenements_config']) {
        assert.match(schema, new RegExp(`CREATE TABLE IF NOT EXISTS ${tbl}`), `Table ${tbl} manquante dans sql/schema.sql`);
    }
    for (const deadTbl of ['sessions_persistantes', 'lecons_manuelles']) {
        assert.doesNotMatch(schema, new RegExp(`CREATE TABLE IF NOT EXISTS ${deadTbl}`), `Table obsolète ${deadTbl} ne doit plus exister dans sql/schema.sql`);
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
    const appJs = ['js/app.js', 'js/pages/home-auth-options.js', 'js/pages/map-page.js', 'js/pages/dashboard-page.js'].map(read).join('\n');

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

test('Sessions persistantes (30j jeu) & verrouillage panneau admin uniquement (inactivité paramétrable)', () => {
    const schema = read('sql/schema.sql');
    const boot = read('includes/bootstrap.php');
    const auth = read('api/auth.php');
    const sessionApi = read('api/session.php');
    const gate = read('includes/gate.php');
    const indexPhp = read('index.php');
    const syncJs = read('js/server-sync.js');
    const dbJs = read('js/db.js');
    const adminJs = read('js/admin.js');

    // Cookie HttpOnly signé HMAC-SHA256 stateless (aucune table sessions_persistantes) + session PHP 30 jours
    assert.doesNotMatch(schema, /CREATE TABLE IF NOT EXISTS sessions_persistantes/);
    assert.match(schema, /'remember_secret'/);
    assert.match(boot, /const EQ_SESSION_LIFETIME = 2592000;/);
    assert.match(boot, /const EQ_REMEMBER_COOKIE = 'EDUQUEST_REM';/);
    assert.match(boot, /function eq_remember_secret/);
    assert.match(boot, /hash_hmac\('sha256'/);
    assert.match(boot, /hash_equals\(/);
    assert.match(boot, /function eq_issue_remember_cookie/);
    assert.match(boot, /function eq_try_restore_remember_session/);
    assert.match(boot, /function eq_clear_remember_cookie/);

    // eq_is_admin() ne doit JAMAIS détruire la session jeu ($_SESSION['uid']) à expiration
    const isAdminFn = boot.slice(boot.indexOf('function eq_is_admin('), boot.indexOf('function eq_has_admin_role('));
    assert.ok(isAdminFn.length > 50, 'eq_is_admin introuvable');
    assert.match(isAdminFn, /\$_SESSION\['admin_panel_ok'\]/);
    assert.doesNotMatch(isAdminFn, /unset\([^)]*\$_SESSION\['uid'\]/, 'eq_is_admin ne doit jamais unset $_SESSION[uid]');
    assert.doesNotMatch(isAdminFn, /eq_forget_user\(\)/, 'eq_is_admin ne doit jamais oublier la session jeu');

    // Routes auth & session silencieuse
    assert.match(auth, /case 'unlock_admin':/);
    assert.match(auth, /case 'ping_admin':/);
    assert.match(auth, /eq_issue_remember_cookie\(/);
    assert.match(auth, /eq_clear_remember_cookie\(/);
    assert.match(sessionApi, /adminPanelUnlocked/);
    assert.match(gate, /'api\/session\.php'/);

    // index.php garde le bouton Administration visible pour un admin même panneau verrouillé
    assert.match(indexPhp, /eq_has_admin_role\(\$eqIndexUser\)/);

    // JS : récupération automatique 419, conservation rôle enseignant, déverrouillage admin sans logout jeu, sync timeout
    assert.match(syncJs, /async function refreshSession\(\)/);
    assert.match(syncJs, /res\.status === 419/);
    assert.match(syncJs, /u\.role === 'enseignant' \? 'enseignant' : 'eleve'/);
    assert.match(dbJs, /async function unlockAdminPanel\(/);
    assert.match(dbJs, /if \(role === 'enseignant'\) return 'enseignant';/);
    assert.match(dbJs, /action:\s*'ping_admin'/);
    assert.match(adminJs, /async saveAdminTimeout\(\)/);
    assert.match(adminJs, /DB\.unlockAdminPanel\(/);
});

test('Tous les paramètres étendus (sessions, gameplay, économie, sécurité) sont exposés et branchés', () => {
    const GameRules = require('../js/core/game-rules.js');
    const storeJs = read('js/admin-store.js');
    const adminJs = read('js/admin.js');
    const boot = read('includes/bootstrap.php');
    const accounts = read('includes/accounts.php');
    const state = read('includes/state.php');
    const auth = read('api/auth.php');
    const quizApi = read('api/quiz.php');
    const classesApi = read('api/classes.php');
    const appJs = ['js/app.js', 'js/pages/home-auth-options.js', 'js/pages/map-page.js', 'js/pages/dashboard-page.js'].map(read).join('\n');

    // GameRules : plafond combo & bonus sablier paramétrables
    assert.equal(GameRules.getMultiplier(12, 1.0), 1.0);
    assert.equal(GameRules.getMultiplier(12, 4.0), 4.0);
    assert.equal(GameRules.getMultiplier(3, 1.3), 1.3);
    assert.equal(GameRules.getExtraTimeBonusSeconds({ extraTimeBonusSeconds: 45 }), 45);
    assert.equal(GameRules.getExtraTimeBonusSeconds({}), 15);

    // Clés présentes dans AdminStore + Admin UI
    for (const k of [
        'sessionDurationDays', 'chronoUrgentSeconds', 'minPasswordLength', 'loginMaxAttempts',
        'maxXpDeltaPerSync', 'maxCoinsDeltaPerSync', 'allowGuestMode', 'allowClassSwitch',
        'allowClassJoin', 'allowQuestionReporting', 'enableBoosters',
        'showExplanationsAfterAnswer', 'showStreakAndCombo',
        'startingCoins', 'xpPerPlayerLevel', 'extraTimeBonusSeconds',
        'comboMultiplierMax', 'dailyQuestsCount', 'loginQuestXp', 'loginQuestCoins',
    ]) {
        assert.match(storeJs, new RegExp(`\\b${k}\\b`), `Clé ${k} manquante dans admin-store.js`);
        assert.match(adminJs, new RegExp(`\\b${k}\\b`), `Clé ${k} non exposée dans admin.js`);
    }

    // Branchements PHP & App
    assert.match(boot, /function eq_session_lifetime_seconds/);
    assert.match(accounts, /function eq_min_password_length/);
    assert.match(accounts, /function eq_starting_coins/);
    assert.match(state, /maxXpDeltaPerSync/);
    assert.match(state, /maxCoinsDeltaPerSync/);
    assert.match(auth, /loginMaxAttempts/);
    assert.match(quizApi, /allowQuestionReporting/);
    assert.match(classesApi, /allowClassJoin/);
    assert.match(appJs, /allowGuestMode/);
    assert.match(appJs, /allowClassSwitch/);
    assert.match(appJs, /showExplanationsAfterAnswer/);
    assert.match(appJs, /getXpPerLevelSafe/);
    assert.match(appJs, /getStartingCoinsSafe/);
});

test('Édition complète de la progression & du suivi des comptes (hors données personnelles)', () => {
    const membersApi = read('api/members.php');
    const adminJs = read('js/admin.js');

    assert.match(membersApi, /case 'get_game_data':/);
    assert.match(membersApi, /case 'save_game_data':/);
    assert.match(membersApi, /function eq_build_member_game_data/);

    // Vérifie que save_game_data ne touche jamais email, username ou password_hash
    const saveBlock = membersApi.slice(
        membersApi.indexOf("case 'save_game_data':"),
        membersApi.indexOf("case 'delete':")
    );
    assert.ok(saveBlock.length > 200, 'Bloc save_game_data introuvable');
    assert.doesNotMatch(saveBlock, /UPDATE joueurs SET[^;]*\b(email|username|password_hash)\b/i, 'save_game_data ne doit jamais modifier les données personnelles');

    // UI modale multi-onglets extraite dans js/admin/member-data-modal.js et déléguée par admin.js
    const modalJs = read('js/admin/member-data-modal.js');
    assert.match(adminJs, /function renderMemberGameDataModal\(\)/);
    assert.match(adminJs, /async openMemberGameData\(/);
    assert.match(adminJs, /async saveMemberGameData\(/);
    assert.match(modalJs, /Données personnelles protégées/);
    assert.match(modalJs, /window\.EduAdminMemberDataModal/);
});
