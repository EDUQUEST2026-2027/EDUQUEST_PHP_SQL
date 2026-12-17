/* =============================================================================
   TESTS/PROGRAMME-ET-PILOTAGE-2026.TEST.JS — EDUQUEST v3.3.0
   1. Matières alignées sur les programmes officiels (rentrée 2026) :
      Technologie retirée de la 6e, SNT, Enseignement scientifique, EPS, LCA.
   2. Migration de données unique, sauvegardée et non destructive.
   3. Sauvegarde SQL complète avant chaque déploiement.
   4. Droits & limites de l'Espace Enseignant pilotés depuis l'admin.
   ============================================================================= */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const Curriculum = require(path.join(ROOT, 'js', 'core', 'curriculum.js'));

const NEW_SUBJECTS = ['snt', 'ens_sci', 'eps', 'lca'];

test.describe('Programme officiel 2026', () => {
    test('Technologie n\'est plus proposée en 6e (arrêté du 7 avril 2023), mais reste de la 5e à la 3e', () => {
        assert.deepEqual([...Curriculum.getSubject('techno').allowedNiveaux], ['5eme', '4eme', '3eme']);
        assert.equal(Curriculum.isSubjectAllowed('techno', '6eme'), false);
        assert.equal(Curriculum.isSubjectAllowed('techno', '5eme'), true);
        assert.match(read('sql/schema.sql'), /\('techno', 'Technologie', 'Image\/ile\/technologie\.svg', 'college', '\["5eme","4eme","3eme"\]'/);
    });

    test('Les 4 enseignements ajoutés sont présents partout (référentiel, SQL, dashboard, îles, admin)', () => {
        const schema = read('sql/schema.sql');
        const app = read('js/app.js');
        const admin = read('js/admin.js');
        for (const id of NEW_SUBJECTS) {
            const s = Curriculum.getSubject(id);
            assert.ok(s, `${id} dans Curriculum.SUBJECTS`);
            assert.ok(Curriculum.PROGRAMS[id], `${id} dans Curriculum.PROGRAMS`);
            assert.match(schema, new RegExp(`\\('${id}', '`), `${id} amorcé dans sql/schema.sql`);
            assert.match(app, new RegExp(`id: "${id}"`), `${id} dans RAW_DASH_SUBJECTS`);
            assert.ok(fs.existsSync(path.join(ROOT, 'Image', 'ile', `${id}.svg`)), `île ${id}.svg`);
            assert.match(admin, new RegExp(`Image/ile/${id}\\.svg`), `${id} dans le choix d'icônes admin`);
        }
        assert.equal(Curriculum.validateCurriculum().ok, true);
    });

    test('Bons niveaux et bonnes voies pour chaque nouvel enseignement', () => {
        assert.equal(Curriculum.isSubjectAllowed('snt', '2nde', 'generale'), true);
        assert.equal(Curriculum.isSubjectAllowed('snt', '1ere', 'generale'), false);
        assert.equal(Curriculum.isSubjectAllowed('snt', '2nde', 'bac_pro_ciel'), false, 'SNT est un enseignement de 2nde GT');
        assert.equal(Curriculum.isSubjectAllowed('ens_sci', '1ere', 'sciences_spe'), true);
        assert.equal(Curriculum.isSubjectAllowed('ens_sci', 'terminale', 'hlp_llce'), true);
        assert.equal(Curriculum.isSubjectAllowed('ens_sci', '1ere', 'stmg'), false, 'tronc commun de la voie générale uniquement');
        assert.equal(Curriculum.isSubjectAllowed('eps', '6eme'), true);
        assert.equal(Curriculum.isSubjectAllowed('eps', 'terminale', 'bac_pro_assp'), true);
        assert.equal(Curriculum.isSubjectAllowed('eps', 'bts1', 'bts_sio'), false);
        assert.equal(Curriculum.isSubjectAllowed('lca', '6eme'), false, 'LCA commence en 5e');
        assert.equal(Curriculum.isSubjectAllowed('lca', '5eme'), true);
        assert.equal(Curriculum.isSubjectAllowed('lca', '1ere', 'stmg'), false);
        // Les maths de l'épreuve anticipée de 1re sont dans l'enseignement scientifique
        assert.ok(Curriculum.getProgramChapters('ens_sci', '1ere').some(c => /épreuve anticipée/.test(c.label)));
    });
});

test.describe('Données SQL : migration sûre et sauvegardes', () => {
    test('Migration unique, verrouillée, avec copie de sauvegarde et respect des choix admin', () => {
        const migrate = read('outils/migrate.php');
        assert.match(migrate, /migration_programme_officiel_2026_12/);
        assert.match(migrate, /sauvegarde_matieres_20261217/);
        const block = migrate.slice(migrate.indexOf('2 quater.'), migrate.indexOf('// 3. Index additifs'));
        assert.match(block, /modifie_par_admin = 0/, 'une ligne modifiée en admin ne doit jamais être réécrite');
        assert.match(block, /beginTransaction/);
        assert.match(block, /rollBack/);
        assert.doesNotMatch(block, /\bDELETE\b|\bDROP\b|\bTRUNCATE\b/i, 'aucune suppression de données');
        // La sauvegarde est écrite AVANT la mise à jour
        assert.ok(block.indexOf('sauvegarde_matieres_20261217') < block.indexOf('UPDATE matieres_config'));
    });

    test('Le déploiement sauvegarde la base avant la migration et s\'arrête si la sauvegarde échoue', () => {
        const deploy = read('.github/workflows/deploy.yml');
        const iBackup = deploy.indexOf('php outils/sauvegarde.php');
        const iMigrate = deploy.indexOf('php outils/migrate.php');
        assert.ok(iBackup > 0 && iBackup < iMigrate, 'sauvegarde avant migrate.php');
        assert.match(deploy.slice(iBackup, iMigrate), /exit 1/);
        assert.match(read('.gitignore'), /^storage\/backups\/$/m, 'les sauvegardes ne sont jamais versionnées');
        assert.match(read('storage/.htaccess'), /Require all denied/, 'storage/ interdit en HTTP');
    });

    test('outils/sauvegarde.php : CLI uniquement, fichier en 600, rotation et écriture atomique', () => {
        // La fonction de sauvegarde vit dans includes/backup.php (partagée avec le panneau admin)
        const src = read('outils/sauvegarde.php') + read('includes/backup.php');
        assert.match(src, /PHP_SAPI !== 'cli'/);
        assert.match(src, /chmod\(\$file, 0600\)/);
        assert.match(src, /\.part/);
        assert.match(src, /--keep=/);
        assert.match(src, /MYSQL_ATTR_USE_BUFFERED_QUERY, false/, 'lecture en flux des grosses tables');
    });
});

test.describe('Espace Enseignant piloté depuis l\'admin', () => {
    const policySrc = read('includes/teacher-policy.php');
    const flags = [...policySrc.matchAll(/'teacher(Can[A-Za-z]+)'\s*=>\s*\['bool', true/g)].map(m => m[1].charAt(0).toLowerCase() + m[1].slice(1));

    test('Chaque autorisation est appliquée par une route API', () => {
        assert.equal(flags.length, 10);
        const apis = ['classes', 'teacher', 'assignments', 'teacher-messages', 'questions'].map(f => read(`api/${f}.php`)).join('\n');
        for (const flag of flags) {
            assert.match(apis, new RegExp(`eq_teacher_policy_require\\(\\$(staff|admin), '${flag}'\\)`), `${flag} doit être vérifié côté serveur`);
        }
    });

    test('Les défauts reproduisent le comportement historique et les plafonds ne dépassent jamais l\'origine', () => {
        for (const [key, def, max] of [['MaxBonusXp', 200, 200], ['MaxBonusCoins', 100, 100], ['MissionMaxXp', 500, 500], ['MissionMaxCoins', 250, 250], ['EmailLookupsPerDay', 200, 200]]) {
            assert.match(policySrc, new RegExp(`'teacher${key}'\\s*=>\\s*\\['int', ${def}, 0, ${max},`), key);
        }
        assert.match(read('api/assignments.php'), /eq_teacher_policy_cap\(\$staff, 'missionMaxXp', 500\)/);
        assert.match(read('api/teacher.php'), /eq_teacher_policy_cap\(\$staff, 'maxBonusXp', 200\)/);
        assert.match(read('includes/bootstrap.php'), /eq_teacher_policy_cap\(\$staff, 'emailLookupsPerDay', EQ_TEACHER_EMAIL_LOOKUPS_PER_DAY\)/);
    });

    test('Conversion et bornes des valeurs (PHP)', { skip: !hasPhp() && 'php absent' }, () => {
        const code = `
            function eq_is_admin($u) { return !empty($u['admin']); }
            function eq_fail($m, $c) { throw new RuntimeException($c . ':' . $m); }
            $cfg = [];
            function eq_site_config($k, $d) { global $cfg; return array_key_exists($k, $cfg) ? $cfg[$k] : $d; }
            require ${JSON.stringify(path.join(ROOT, 'includes', 'teacher-policy.php'))};
            $out = [];
            $out['defaults'] = eq_teacher_policy();
            $cfg = ['teacherCanSendMessages' => 'false', 'teacherMaxBonusXp' => '9999', 'teacherMaxClasses' => '-4', 'teacherMissionMaxCoins' => 'abc'];
            $out['custom'] = eq_teacher_policy();
            $out['capTeacher'] = eq_teacher_policy_cap(['admin' => false], 'maxBonusXp', 150);
            $out['capAdmin'] = eq_teacher_policy_cap(['admin' => true], 'maxBonusXp', 150);
            try { eq_teacher_policy_require(['admin' => false], 'canSendMessages'); $out['blocked'] = false; } catch (RuntimeException $e) { $out['blocked'] = $e->getMessage(); }
            eq_teacher_policy_require(['admin' => true], 'canSendMessages');
            $out['strip'] = array_keys(eq_teacher_policy_strip(['title' => 'x', 'teacherCanSendMessages' => false]));
            echo json_encode($out);
        `;
        const out = JSON.parse(execFileSync('php', ['-r', code], { encoding: 'utf8' }));
        assert.equal(out.defaults.canSendMessages, true);
        assert.equal(out.defaults.maxBonusXp, 200);
        assert.equal(out.defaults.maxClasses, 0);
        assert.equal(out.custom.canSendMessages, false);
        assert.equal(out.custom.maxBonusXp, 200, 'borné à 200');
        assert.equal(out.custom.maxClasses, 0, 'borné à 0');
        assert.equal(out.custom.missionMaxCoins, 250, 'valeur invalide → défaut');
        assert.equal(out.capTeacher, 150, 'jamais au-delà du plafond de la route');
        assert.equal(out.capAdmin, 150);
        assert.match(String(out.blocked), /^403:.*désactivé/);
        assert.deepEqual(out.strip, ['title'], 'les réglages enseignants ne passent jamais par le blob admin_data');
    });

    test('Les réglages ne transitent jamais par le blob admin_data et sont réservés aux admins', () => {
        assert.match(read('includes/catalog.php'), /eq_teacher_policy_strip\(\$adminData\['siteConfig'\]\)/);
        const cat = read('api/catalog.php');
        assert.match(cat, /case 'save_teacher_policy'/);
        assert.match(cat, /eq_log_audit_event\(\$adminEmail, 'teacher_policy_save'/);
        assert.match(cat, /if \(!\$admin \|\| !eq_is_admin\(\$admin\)\)/);
    });

    test('prof.php masque les fonctions désactivées et admin.php charge la carte de réglages', () => {
        const prof = read('js/prof/prof-app.js');
        for (const flag of flags) {
            assert.match(prof, new RegExp(`${flag}: \\[`), `sélecteurs à masquer pour ${flag}`);
        }
        assert.match(prof, /Désactivé par l\\'administrateur/);
        assert.match(read('admin.php'), /js\/admin\/teacher-policy-panel\.js/);
        assert.match(read('js/admin.js'), /EduAdminTeacherPolicy\.renderShell\(\)/);
    });
});

function hasPhp() {
    try {
        execFileSync('php', ['-v'], { stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}

test.describe('Corrections du bilan de tests en production (17/12/2026)', () => {
    test('les titres de séquence affichent le libellé du chapitre, jamais « [object Object] »', () => {
        const app = read('js/app.js');
        const src = app.match(/function _seqLabel\(t\) \{[\s\S]*?\n\}/);
        assert.ok(src, '_seqLabel() doit exister dans js/app.js');
        const seqLabel = new Function(src[0] + '\nreturn _seqLabel;')();
        const chapters = Curriculum.getProgramChapters('maths', '2nde');
        assert.equal(typeof chapters[0], 'object', 'getProgramChapters renvoie des objets { id, label }');
        assert.equal(seqLabel(chapters[0]), chapters[0].label);
        assert.equal(seqLabel('Déjà un texte'), 'Déjà un texte');
        assert.equal(seqLabel(null), '');
        assert.match(app, /const seqTitle = seqCount > 0 \? _seqLabel\(seqTitles\[seqIdx - 1\]\) : '';/);
        assert.doesNotMatch(app, /\(\$\{lMeta\.lessonOrder\}\/\$\{lMeta\.sequenceTotal\}\)`\s*\n\s*: `Niveau/,
            'l\'info-bulle de la carte ne doit plus afficher « (undefined/undefined) »');
    });

    test('prof.php reçoit la liste des matières (portée « menu » du catalogue)', () => {
        const catalog = read('includes/catalog.php');
        const menu = catalog.match(/if \(\$scope === 'menu'\) \{[\s\S]*?\];/);
        assert.ok(menu, 'bloc de portée menu introuvable');
        assert.match(menu[0], /'subjects'\s*=>\s*eq_catalog_get_subjects\(false\)/);
        assert.match(read('prof.php'), /eq_head_bridge\(false, null, null, 'menu'\)/);
    });
});
