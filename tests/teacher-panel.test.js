/* =============================================================================
   TESTS/TEACHER-PANEL.TEST.JS — EDUQUEST v3.3.0
   Tests automatisés Phase 1 (V1) du Panel Enseignant dédié (prof.php) :
   1. Schéma SQL & migrations additives (questions_historique, notes_enseignant,
      colonnes enrichies de classes_groupes).
   2. Sécurité RBAC & cloisonnement strict par enseignant (bootstrap.php,
      api/teacher.php, api/classes.php, api/analytics.php, api/members.php).
   3. Générateur local de QR Code vectoriel SVG (js/prof/qr-svg.js) : validité
      ISO/IEC 18004 (motifs de détection, timing, module sombre, SVG).
   4. Intégrité de prof.php, css/prof.css, js/prof/*, routage index.php et
      prise en charge du lien direct ?join=CODE côté élève.
   ============================================================================= */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Panel Enseignant V1 : tables SQL, colonnes enrichies et migrations push-safe', () => {
    const schema = read('sql/schema.sql');
    const migrate = read('outils/migrate.php');
    const dbPhp = read('includes/db.php');
    const diagPhp = read('outils/diagnostic.php');

    for (const tbl of ['classes_groupes', 'classes_membres', 'questions_historique', 'notes_enseignant']) {
        assert.match(schema, new RegExp(`CREATE TABLE IF NOT EXISTS ${tbl}\\b`), `Table ${tbl} manquante dans sql/schema.sql`);
        assert.match(dbPhp, new RegExp(`'${tbl}'`), `Table ${tbl} manquante dans includes/db.php`);
        assert.match(diagPhp, new RegExp(`'${tbl}'`), `Table ${tbl} manquante dans outils/diagnostic.php`);
    }

    for (const col of ['matiere_principale', 'description', 'annee_scolaire', 'archivee']) {
        assert.match(schema, new RegExp(`\\b${col}\\b`), `Colonne classes_groupes.${col} manquante dans sql/schema.sql`);
        assert.match(migrate, new RegExp(`'${col}'`), `Migration additive classes_groupes.${col} manquante dans outils/migrate.php`);
    }
});

test('Panel Enseignant V1 : RBAC et cloisonnement strict inter-enseignants côté PHP', () => {
    const boot = read('includes/bootstrap.php');
    const teacherApi = read('api/teacher.php');
    const classesApi = read('api/classes.php');
    const analyticsApi = read('api/analytics.php');
    const membersApi = read('api/members.php');

    // Capacités et garde-fou central d'appartenance élève -> classe du prof
    assert.match(boot, /'teacher\.panel'\s*=>\s*true/);
    assert.match(boot, /'students\.help'\s*=>\s*true/);
    assert.match(boot, /function eq_teacher_owns_student\(/);
    assert.match(boot, /function eq_assert_teacher_student_access\(/);
    assert.match(boot, /!== 'eleve'/, 'eq_assert_teacher_student_access doit interdire toute action sur un compte non-élève');

    // Cloisonnement sans filtre classe dans analytics.php et members.php
    assert.match(analyticsApi, /elseif\s*\(eq_is_teacher\(\$staff\)\)/);
    assert.match(analyticsApi, /cg_own\.prof_id\s*=\s*\?/);
    assert.match(membersApi, /cg\.prof_id\s*=\s*\?/);

    // Actions complètes et sécurisées de api/teacher.php
    assert.match(teacherApi, /eq_api_init\(\)/);
    assert.match(teacherApi, /eq_require_capability\('teacher\.panel'\)/);
    for (const act of [
        'overview',
        'class_dashboard',
        'student_detail',
        'student_help',
        'note_save',
        'note_delete',
        'student_reset_temp_password',
        'export_class_csv',
    ]) {
        assert.match(teacherApi, new RegExp(`case '${act}':`), `Action ${act} manquante dans api/teacher.php`);
    }

    for (const helpType of ['set_adaptive_tier', 'clear_attempts', 'reset_adaptive', 'unlock_level', 'encourage_bonus']) {
        assert.match(teacherApi, new RegExp(`case '${helpType}':`), `Coup de pouce ${helpType} manquant dans api/teacher.php`);
    }

    // Journalisation d'audit et anti-injection CSV
    assert.match(teacherApi, /eq_log_audit_event\(/);
    assert.match(teacherApi, /eq_csv_cell\(/);

    // Nouvelles actions de gestion des classes dans api/classes.php
    assert.match(classesApi, /case 'archive':/);
    assert.match(classesApi, /case 'add_member':/);
});

test('Générateur QR Code SVG local (js/prof/qr-svg.js) : matrice ISO valide et rendu SVG autonome', () => {
    const QrSvg = require('../js/prof/qr-svg.js');

    const url = 'https://eduquest.example.fr/dashboard.php?join=CIEL-4829';
    const mat = QrSvg.buildMatrix(url);
    assert.ok(mat && mat.size >= 25, 'Matrice QR invalide');
    assert.equal(mat.modules.length, mat.size);

    // Vérification des 3 motifs de détection 7×7 dans les coins + module sombre fixe
    const checkFinder = (top, left) => {
        for (let r = 0; r < 7; r++) {
            for (let c = 0; c < 7; c++) {
                const expected = (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4)) ? 1 : 0;
                assert.equal(mat.modules[top + r][left + c], expected, `Finder invalide en (${top + r},${left + c})`);
            }
        }
    };
    checkFinder(0, 0);
    checkFinder(0, mat.size - 7);
    checkFinder(mat.size - 7, 0);
    assert.equal(mat.modules[mat.size - 8][8], 1, 'Module sombre fixe manquant');

    const svg = QrSvg.toSvg(url, 2);
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.match(svg, /<path d="M/);
    assert.equal(QrSvg.toSvg(''), '');
});

test('Interface prof.php, assets dédiés, anti-autofill recherche et lien direct ?join=CODE', () => {
    for (const rel of [
        'prof.php',
        'css/prof.css',
        'js/prof/prof-api.js',
        'js/prof/qr-svg.js',
        'js/prof/classes-view.js',
        'js/prof/class-detail-view.js',
        'js/prof/student-drawer.js',
        'js/prof/prof-app.js',
    ]) {
        assert.ok(fs.existsSync(path.join(ROOT, rel)), `Fichier requis manquant : ${rel}`);
    }

    const profPhp = read('prof.php');
    assert.match(profPhp, /includes\/bootstrap\.php/);
    assert.match(profPhp, /eq_head_bridge\(/);
    assert.match(profPhp, /css\/prof\.css/);
    assert.match(profPhp, /js\/prof\/prof-app\.js/);

    // Protection anti-autofill des gestionnaires de mots de passe dans searchAttrs()
    const profApi = read('js/prof/prof-api.js');
    assert.match(profApi, /type="search"/);
    assert.match(profApi, /data-lpignore="true"/);
    assert.match(profApi, /data-1p-ignore="true"/);
    assert.match(profApi, /data-bwignore="true"/);

    // Routage Espace Enseignant -> prof.php et lien d'invitation ?join=CODE côté élève
    const indexPhp = read('index.php');
    const appJs = ['js/app.js', 'js/pages/home-auth-options.js', 'js/pages/map-page.js', 'js/pages/dashboard-page.js'].map(read).join('\n');
    assert.match(indexPhp, /'prof\.php'/);
    assert.match(appJs, /user\.role === 'enseignant' \? 'prof\.php' : 'admin\.php'/);
    assert.match(appJs, /handleDirectClassJoinLink/);
    assert.match(appJs, /eduquest_pending_join_code/);
});

test('Panel Enseignant V2 : missions ciblées, messagerie pédagogique et hub élève (dashboard.php)', () => {
    const schema = read('sql/schema.sql');
    const dbPhp = read('includes/db.php');
    const diagPhp = read('outils/diagnostic.php');

    for (const tbl of ['devoirs_missions', 'devoirs_suivi', 'messages_prof', 'messages_prof_lus']) {
        assert.match(schema, new RegExp(`CREATE TABLE IF NOT EXISTS ${tbl}\\b`), `Table V2 ${tbl} manquante dans sql/schema.sql`);
        assert.match(dbPhp, new RegExp(`'${tbl}'`), `Table V2 ${tbl} manquante dans includes/db.php`);
        assert.match(diagPhp, new RegExp(`'${tbl}'`), `Table V2 ${tbl} manquante dans outils/diagnostic.php`);
    }

    for (const rel of [
        'api/assignments.php',
        'api/teacher-messages.php',
        'js/prof/assignments-view.js',
        'js/prof/messages-view.js',
        'js/features/teacher-hub.js',
    ]) {
        assert.ok(fs.existsSync(path.join(ROOT, rel)), `Fichier V2 manquant : ${rel}`);
    }

    const asgnApi = read('api/assignments.php');
    const msgApi = read('api/teacher-messages.php');
    assert.match(asgnApi, /eq_api_init\(\)/);
    assert.match(asgnApi, /eq_require_capability\('teacher\.panel'\)/);
    assert.match(asgnApi, /FOR UPDATE/, 'claim_reward doit verrouiller devoirs_suivi en transaction');
    assert.match(msgApi, /eq_api_init\(\)/);
    assert.match(msgApi, /eq_require_capability\('teacher\.panel'\)/);
    assert.match(msgApi, /eq_assert_teacher_student_access\(/);

    const dashPhp = read('dashboard.php');
    const profPhp = read('prof.php');
    assert.match(dashPhp, /js\/features\/teacher-hub\.js/);
    assert.match(profPhp, /js\/prof\/assignments-view\.js/);
    assert.match(profPhp, /js\/prof\/messages-view\.js/);
});

test('Panel Enseignant V3 : gestion avancée des classes, actions groupées, questions intégrées et liberté joueurs', () => {
    const classesApi = read('api/classes.php');
    const teacherApi = read('api/teacher.php');
    const profPhp = read('prof.php');
    const profApp = read('js/prof/prof-app.js');
    const classDetailJs = read('js/prof/class-detail-view.js');
    const teacherHubJs = read('js/features/teacher-hub.js');

    // Nouvelles actions PHP sécurisées & cloisonnées
    for (const act of ['add_members_batch', 'duplicate', 'transfer_member']) {
        assert.match(classesApi, new RegExp(`case '${act}':`), `Action ${act} manquante dans api/classes.php`);
    }
    assert.match(teacherApi, /case 'class_bulk_help':/);
    assert.match(teacherApi, /eq_teacher_assert_class\(/);

    // Vue Questions & Signalements intégrée dans prof.php
    assert.ok(fs.existsSync(path.join(ROOT, 'js/prof/questions-view.js')), 'js/prof/questions-view.js manquant');
    assert.match(profPhp, /js\/prof\/questions-view\.js/);
    assert.match(profApp, /EduProfQuestionsView/);

    // Actions groupées & import par lot dans le suivi de classe
    assert.match(classDetailJs, /add_members_batch/);
    assert.match(classDetailJs, /class_bulk_help/);
    assert.match(classDetailJs, /transfer_member/);

    // Liberté des utilisateurs normaux : masquer si aucune classe/mission/message + pouvoir quitter une classe librement
    assert.match(teacherHubJs, /my_classes/);
    assert.match(teacherHubJs, /action:\s*'leave'/);
    assert.match(teacherHubJs, /if \(asgnCount === 0 && msgCount === 0 && clsCount === 0 && invCount === 0\) return '';/);
});

test('Supervision Admin → Interface Prof : accès direct, attribution prof et cockpit complet dans admin.php', () => {
    const adminPhp = read('admin.php');
    const adminJs = read('js/admin.js');
    const classesPanelJs = read('js/admin/classes-panel.js');
    const classesApi = read('api/classes.php');
    const profApp = read('js/prof/prof-app.js');

    // Accès direct à prof.php depuis le header et le menu latéral admin
    assert.match(adminPhp, /href="prof\.php"/);
    assert.match(adminJs, /href="prof\.php"/);

    // Deep-link prof.php?classe=ID et ?tab=...
    assert.match(profApp, /params\.get\('classe'\)/);
    assert.match(profApp, /params\.get\('tab'\)/);

    // Attribution / réaffectation d'enseignant réservée à l'admin côté PHP
    assert.match(classesApi, /case 'teachers':/);
    assert.match(classesApi, /eq_is_admin\(\$staff\) && !empty\(\$in\['profId'\]\)/);
    assert.match(classesApi, /eq_is_admin\(\$staff\) && array_key_exists\('profId', \$in\)/);

    // Cockpit admin complet : classes, profs, missions & annonces
    assert.match(classesPanelJs, /prof\.php\?classe=/);
    assert.match(classesPanelJs, /assignments\.php/);
    assert.match(classesPanelJs, /teacher-messages\.php/);
    assert.match(classesPanelJs, /add_members_batch/);
    assert.match(classesPanelJs, /transfer_member/);
});

test('Autonomie complète Enseignant & tolérance SQL (zéro crash 500 sur class_dashboard)', () => {
    const teacherApi = read('api/teacher.php');
    const classDetailJs = read('js/prof/class-detail-view.js');
    const studentDrawerJs = read('js/prof/student-drawer.js');

    // Création autonome de compte élève + édition niveau/filière par le prof
    assert.match(teacherApi, /case 'create_student':/);
    assert.match(teacherApi, /eq_create_account\(\$email, \$username, \$tempPw, 'eleve'\)/);
    assert.match(teacherApi, /case 'student_update_level':/);
    assert.match(classDetailJs, /create_student/);
    assert.match(studentDrawerJs, /student_update_level/);

    // Protection contre les schémas partiellement migrés dans class_dashboard & student_detail
    assert.match(teacherApi, /teacher class_dashboard hardQuestions/);
    assert.match(teacherApi, /teacher class_dashboard matrixRows/);
    assert.match(teacherApi, /teacher student_detail failedQuestions/);
    assert.match(teacherApi, /eq_column_exists\('classes_membres', 'rejoint_le'\)/);
});

test('Cohérence Matière × Niveau × Filière : générateur n8n, éditeur SQL, missions et validation serveur', () => {
    const questionsApi = read('api/questions.php');
    const assignmentsApi = read('api/assignments.php');
    const qPanelJs = read('js/admin/questions-panel.js');
    const profApiJs = read('js/prof/prof-api.js');
    const profQJs = read('js/prof/questions-view.js');
    const profAsgnJs = read('js/prof/assignments-view.js');

    assert.match(questionsApi, /function eq_qapi_validate_curriculum\(/);
    assert.match(questionsApi, /eq_qapi_validate_curriculum\(\$matiere, \$level, \$filiere\)/);
    assert.match(assignmentsApi, /n'est pas enseignée au niveau/);
    assert.match(qPanelJs, /getAllowedLevelsForSubject\(state\.gen\.matiere\)/);
    assert.match(qPanelJs, /getAllowedFilieresForSubject\(state\.gen\.matiere, state\.gen\.level\)/);
    assert.match(profApiJs, /getAllowedLevelsForSubject/);
    assert.match(profQJs, /getAllowedLevelsForSubject\(curMat\)/);
    assert.match(profAsgnJs, /getAllowedLevelsForSubject\(curMat\)/);
});
