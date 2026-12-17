const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Ajout par e-mail : marqueur ajoute_par_prof dans le schéma et la migration', () => {
    assert.match(read('sql/schema.sql'), /ajoute_par_prof TINYINT\(1\) NOT NULL DEFAULT 0/);
    assert.match(read('outils/migrate.php'), /'classes_membres' => \[\s*'ajoute_par_prof'/);
});

test('Toutes les inscriptions en classe passent par les helpers qui gèrent l\'origine', () => {
    for (const file of ['api/classes.php', 'api/teacher.php']) {
        assert.doesNotMatch(read(file), /INSERT IGNORE INTO classes_membres/, `${file} doit utiliser eq_class_member_add / eq_class_member_copy`);
    }
    const classes = read('api/classes.php');
    assert.match(classes, /eq_class_member_add\(\(int\)\$cls\['id'\], \(int\)\$user\['id'\], false\)/, 'join par code = inscription consentie');
    assert.match(classes, /eq_class_member_add\(\$classeId, \$studentId, !eq_is_admin\(\$staff\)/, 'add_member par un enseignant = ajout par e-mail');
    assert.match(classes, /eq_class_member_copy\(\$fromClasseId, \$toClasseId/);
});

test('Mot de passe temporaire refusé à l\'enseignant pour un élève ajouté par e-mail', () => {
    const teacher = read('api/teacher.php');
    const block = teacher.slice(teacher.indexOf("case 'student_reset_temp_password'"));
    assert.match(block, /eq_teacher_trusts_student\(\$staffId, \$joueurId\)/);
    assert.match(read('includes/bootstrap.php'), /function eq_teacher_trusts_student/);
});

test('doit_changer_mdp appliqué côté serveur et côté interface', () => {
    const boot = read('includes/bootstrap.php');
    assert.match(boot, /function eq_enforce_password_change/);
    assert.match(boot, /eq_enforce_password_change\(\);\s*\}/, 'appelé à la fin de eq_api_init()');
    assert.match(boot, /js\/core\/force-password\.js/);
    assert.ok(fs.existsSync(path.join(ROOT, 'js/core/force-password.js')));
    assert.match(read('api/auth.php'), /différent du mot de passe temporaire/);
});

test('Banque de questions : un enseignant ne touche qu\'à ses propres questions', () => {
    const q = read('api/questions.php');
    assert.match(q, /function eq_qapi_can_edit/);
    for (const act of ['update', 'delete', 'toggle']) {
        const start = q.indexOf(`case '${act}':`);
        const end = q.indexOf('case ', start + 6);
        assert.match(q.slice(start, end), /eq_qapi_can_edit\(/, `${act} doit vérifier le propriétaire`);
    }
    assert.match(q, /eq_qgen:/, 'quota de génération IA pour les enseignants');
});

test('prof.php renvoie les non-enseignants vers l\'accueil', () => {
    assert.match(read('prof.php'), /header\('Location: index\.php'/);
});

test('Anti-énumération : quota quotidien d\'e-mails vérifiables par enseignant', () => {
    assert.match(read('includes/bootstrap.php'), /function eq_teacher_consume_email_lookups/);
    const classes = read('api/classes.php');
    assert.match(classes, /eq_teacher_consume_email_lookups\(\$staff, 1\)/, 'add_member');
    assert.match(classes, /eq_teacher_consume_email_lookups\(\$staff, count\(\$emailList\)\)/, 'add_members_batch');
    assert.match(read('api/teacher.php'), /eq_teacher_consume_email_lookups\(\$staff, 1\)/, 'create_student');
});

test('Création de compte par l\'enseignant : e-mail facultatif, identifiant généré en .invalid', () => {
    const teacher = read('api/teacher.php');
    assert.match(teacher, /@eleves\.eduquest\.invalid/);
    assert.match(teacher, /'generatedLogin' => \$generatedLogin/);
    assert.doesNotMatch(read('js/prof/class-detail-view.js'), /if \(!username \|\| !email\) return;/);
});

test('Pilotage admin des classes : actions réservées à l\'admin, consentement conservé lors d\'un déplacement', () => {
    const classes = read('api/classes.php');
    for (const action of ['set_teacher', 'reassign_all', 'admin_students', 'admin_students_apply']) {
        const block = classes.slice(classes.indexOf(`case '${action}'`));
        assert.match(block.slice(0, 700), /eq_tools_require_admin_staff\(\)/, `${action} doit être réservé à l'admin`);
    }
    const apply = classes.slice(classes.indexOf("case 'admin_students_apply'"));
    assert.match(apply, /eq_class_member_add\(\$toId, \$sid, true, \$now\)/, 'ajout par l\'admin = inscription non consentie');
    assert.match(apply, /eq_class_member_add\(\$toId, \$sid, !\$consented, \$now\)/, 'déplacement = origine conservée');
    assert.match(apply, /beginTransaction/);
    assert.match(read('admin.php'), /js\/admin\/students-classes-panel\.js/);
    const panel = read('js/admin/classes-panel.js');
    assert.match(panel, /data-cls-setprof/);
    assert.match(panel, /action: 'reassign_all'/);
});
