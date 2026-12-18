/* =============================================================================
   TESTS/SECURITY-LOT6-7-2026-12.TEST.JS — Lots 6 et 7 de l'audit du 17/12/2026
   -----------------------------------------------------------------------------
   Vérifications statiques (le comportement est exécuté dans
   tests/integration/api-smoke.js) :
     Lot 6 : V-09 effacement complet, V-10/V-11 politique de confidentialité,
             V-12 export et suppression par l'utilisateur, V-29 conservation et
             IP tronquées, V-30 purge locale à la déconnexion, V-33/V-18 minimisation.
     Lot 7 : V-15 inscription neutre, V-16 corrigé et export, V-17 plafond
             journalier et catalogue, V-25 seuils, V-26 HTTPS, V-31 quota IA,
             V-34, V-35, V-43 HMAC, V-47, V-48.
   ============================================================================= */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const fnBlock = (src, name) => {
    const start = src.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `fonction ${name} introuvable`);
    return src.slice(start, src.indexOf('\n}\n', start));
};
const caseBlock = (src, name) => {
    const start = src.indexOf(`case '${name}'`);
    assert.ok(start >= 0, `case '${name}' introuvable`);
    const next = src.indexOf('\n    case \'', start + 10);
    return src.slice(start, next > 0 ? next : undefined);
};

const NEW_SETTINGS = {
    logRetentionDays: '365',
    logTruncateIp: 'true',
    inactiveStudentPurgeMonths: '0',
    teacherMessageRetentionDays: '0',
    maxXpPerDay: '20000',
    maxCoinsPerDay: '10000',
    aiDailyGlobalQuota: '2000',
    loginMaxPerIp: '100',
    registerMaxPerIpPerHour: '30',
};

test('Réglages du lot 6-7 : défauts, bornes serveur, panneau admin et enregistrement', () => {
    const store = read('js/admin-store.js');
    const admin = read('js/admin.js');
    const priv = read('includes/privacy.php');
    for (const [key, def] of Object.entries(NEW_SETTINGS)) {
        assert.match(store, new RegExp(`\\b${key}: ${def},`), `valeur par défaut de ${key} dans admin-store.js`);
        assert.match(store, new RegExp(`\\b${key}[,:]`), `${key} conservé par saveSiteConfig`);
        assert.ok(admin.includes(`siteCfg.${key}`), `${key} affiché dans le panneau admin`);
        assert.match(admin, new RegExp(`\\b${key}\\b[^\\n]*(,|\\n)`), `${key} envoyé à l'enregistrement`);
    }
    // Bornes serveur
    assert.match(priv, /eq_privacy_int\('logRetentionDays', EQ_LOG_RETENTION_DAYS, 30, 730\)/);
    assert.match(priv, /eq_privacy_int\('inactiveStudentPurgeMonths', 0, 0, 120\)/);
    assert.match(priv, /eq_privacy_bool\('logTruncateIp', true\)/);
    assert.match(read('includes/security-log.php'), /const EQ_LOG_RETENTION_DAYS = 365;/);
    assert.match(read('includes/state.php'), /eq_privacy_int\('maxXpPerDay', 20000, 1000, 1000000\)/);
    assert.match(read('includes/state.php'), /eq_privacy_int\('maxCoinsPerDay', 10000, 500, 1000000\)/);
    assert.match(read('api/ai.php'), /eq_privacy_int\('aiDailyGlobalQuota', EQ_AI_GLOBAL_DAILY_DEFAULT, 0, 100000\)/);
    assert.match(read('api/auth.php'), /eq_privacy_int\('loginMaxPerIp', EQ_LOGIN_MAX_PER_IP, 30, 1000\)/);
    assert.match(read('api/auth.php'), /eq_privacy_int\('registerMaxPerIpPerHour', EQ_REGISTER_MAX_PER_IP, 1, 500\)/);
});

test('V-12 : export et suppression de son propre compte (api/auth.php)', () => {
    const auth = read('api/auth.php');
    const exp = auth.slice(auth.indexOf("case 'export_my_data'"), auth.indexOf("case 'delete_my_account'"));
    assert.match(exp, /eq_export_account_data\(\$user\)/);
    assert.match(exp, /Aucune session active\./);
    const del = auth.slice(auth.indexOf("case 'delete_my_account'"), auth.indexOf("case 'verify_pin'"));
    assert.match(del, /eq_check_password\(\$pw, /, 'mot de passe actuel exigé');
    assert.match(del, /\(\$in\['confirm'\] \?\? null\) !== true/, 'confirmation explicite exigée');
    assert.match(del, /Impossible de supprimer le dernier administrateur\./);
    assert.match(del, /eq_erase_account\(\$user\)/, 'routine d\'effacement commune');
    assert.match(del, /session_regenerate_id\(true\)/);
    assert.ok(del.indexOf('eq_check_password') < del.indexOf("'confirm'"), 'le mot de passe est vérifié avant tout autre refus');
    // L'export ne contient jamais de secret
    const exportFn = fnBlock(read('includes/privacy.php'), 'eq_export_account_data');
    assert.ok(!/password_hash|validateur|selecteur|empreinte_mdp/.test(exportFn), 'aucun hash ni jeton dans l\'export');
    assert.match(exportFn, /sessions_appareils/);
    for (const section of ['progression', 'historiqueReponses', 'classes', 'messagesRecus', 'signalements', 'journauxConnexion']) {
        assert.ok(exportFn.includes(`'${section}'`), `section ${section}`);
    }
    // Interface
    const index = read('index.php');
    assert.match(index, /id="exportMyDataBtn"/);
    assert.match(index, /id="deleteMyAccountBtn"/);
    const app = ['js/app.js', 'js/pages/home-auth-options.js', 'js/pages/map-page.js', 'js/pages/dashboard-page.js'].map(read).join('\n');
    assert.match(app, /action: 'export_my_data'/);
    assert.match(app, /action: 'delete_my_account', password, confirm: true/);
});

test('V-09 : une seule routine d\'effacement complète, utilisée par l\'admin, l\'utilisateur et la purge', () => {
    const priv = read('includes/privacy.php');
    const erase = fnBlock(priv, 'eq_erase_account');
    for (const frag of [
        'DELETE FROM joueurs WHERE id = ?',
        'DELETE FROM signalements_questions WHERE joueur_id = ?',
        'DELETE FROM questions_historique WHERE user_id = ?',
        'UPDATE questions_bank SET cree_par = ? WHERE cree_par = ?',
        'UPDATE signalements_questions SET traite_par = ? WHERE traite_par = ?',
        'UPDATE logs_audit SET detail = REPLACE(detail, ?, ?)',
        'eq_erase_email_from_audit_mirror(',
        'eq_erase_account_counters(',
        'eq_erase_account_logs(',
        "'profils', 'questions_historique'",
    ]) {
        assert.ok(erase.includes(frag), `eq_erase_account : ${frag}`);
    }
    assert.match(priv, /\[compte supprimé #/);
    assert.match(erase, /UPDATE classes_groupes SET prof_id = NULL, actif = 0, archivee = 1/, 'classes archivées, jamais supprimées');
    assert.match(fnBlock(priv, 'eq_erase_email_from_audit_mirror'), /admin_audit/);
    const members = caseBlock(read('api/members.php'), 'delete');
    assert.match(members, /eq_erase_account\(\$target\)/);
    assert.ok(!members.includes('DELETE FROM joueurs'), 'plus de requête de suppression dupliquée dans api/members.php');
    assert.match(fnBlock(priv, 'eq_retention_run'), /eq_erase_account\(/);
    // Tables liées par clé étrangère : conservées en CASCADE
    const schema = read('sql/schema.sql');
    for (const t of ['sessions_appareils', 'classes_invitations']) {
        const m = schema.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${t} \\(([\\s\\S]*?)\\) ENGINE`));
        assert.match(m[1], /FOREIGN KEY \(joueur_id\) REFERENCES joueurs\(id\) ON DELETE CASCADE/, t);
    }
});

test('V-29/V-12 : conservation planifiée (verrou), purge manuelle et aperçu côté admin', () => {
    const priv = read('includes/privacy.php');
    const maybe = fnBlock(priv, 'eq_retention_maybe_run');
    assert.match(maybe, /20 \* 3600/, 'au plus une fois par 20 h');
    assert.match(maybe, /eq_counter_hit\('eq_retention_lock', 600\) !== 1/, 'verrou');
    const run = fnBlock(priv, 'eq_retention_run');
    assert.match(run, /role = 'eleve'|eq_inactive_students_where/, 'comptes élèves uniquement');
    assert.match(fnBlock(priv, 'eq_inactive_students_where'), /role = 'eleve'/);
    assert.ok(!/enseignant|'admin'/.test(fnBlock(priv, 'eq_inactive_students_where')), 'jamais enseignants ni admins');
    assert.match(priv, /LIMIT 200/, 'volume borné par passage');
    assert.match(fnBlock(priv, 'eq_inactive_purge_months'), /eq_privacy_int\('inactiveStudentPurgeMonths', 0,/, 'désactivée par défaut');
    // Déclenchement : écritures de journal (probabiliste) et connexion d'un admin
    assert.match(read('includes/security-log.php'), /mt_rand\(1, 25\) === 1 && function_exists\('eq_retention_maybe_run'\)/);
    assert.match(read('api/auth.php'), /if \(\$role === 'admin'\) \{\s*eq_retention_maybe_run\(\);/);
    // API et interface
    const logs = read('api/logs.php');
    assert.match(logs, /case 'retention_preview'/);
    assert.match(logs, /case 'retention_run'/);
    assert.ok(logs.indexOf("eq_is_admin($admin)") < logs.indexOf("case 'retention_run'"), 'réservé aux admins');
    const panel = read('js/admin/logs-panel.js');
    assert.match(panel, /data-log-act="retention"/);
    assert.match(panel, /action: 'retention_preview'/);
    assert.match(panel, /action: 'retention_run'/);
    // Index additifs
    for (const idx of ['idx_log_cnx_joueur', 'idx_sig_joueur', 'idx_qbank_cree_par', 'idx_msgprof_cree']) {
        assert.ok(read('outils/migrate.php').includes(idx), `${idx} dans migrate.php`);
        assert.ok(read('sql/schema.sql').includes(idx), `${idx} dans schema.sql`);
    }
});

test('V-29 : IP tronquée dans les nouvelles lignes de journal (IPv4 /24, IPv6 /48)', () => {
    const log = read('includes/security-log.php');
    assert.match(log, /\$ip = substr\(function_exists\('eq_log_ip'\) \? eq_log_ip\(\$ip\) : \$ip, 0, 45\);/);
    assert.match(log, /function_exists\('eq_log_ip'\) \? eq_log_ip\(eq_client_ip\(\)\) : eq_client_ip\(\)/, 'journal d\'audit aussi');
    const fn = fnBlock(read('includes/privacy.php'), 'eq_log_ip');
    assert.match(fn, /\.0'/);
    assert.match(fn, /substr\(\$bin, 0, 6\)/, '/48 = 6 octets');
});

test('V-43 : clés de compteurs en HMAC avec un secret serveur, plus de sha1 d\'e-mail ni d\'IP', () => {
    for (const f of ['api/auth.php', 'api/gate.php', 'api/classes.php', 'api/quiz.php', 'api/ai.php', 'includes/security-log.php']) {
        assert.ok(!/sha1\(\$email\)|sha1\(\$ipBucket\)|sha1\(eq_client_ip_bucket\(\)\)|sha1\(\$mail\)|sha1\(eq_ip_bucket_of/.test(read(f)), `${f} : plus de sha1 d'identifiant`);
    }
    const fn = fnBlock(read('includes/privacy.php'), 'eq_counter_hash');
    assert.match(fn, /hash_hmac\('sha256'/);
    assert.match(fn, /eq_remember_secret\(\)/);
    assert.match(read('api/auth.php'), /'eq_login_mail:' \. eq_counter_hash\(\$email\) \. ':' \. eq_counter_hash\(\$ipBucket\)/);
});

test('V-33/V-18 : pseudo au lieu de l\'e-mail pour les enseignants ; cree_par pseudonymisé', () => {
    const an = read('api/analytics.php');
    assert.match(an, /\$showEmail = eq_is_admin\(\$staff\);/);
    assert.match(an, /unset\(\$stRow\['email'\]\)/);
    assert.match(an, /'email'     => \$showEmail \? \(string\)\$s\['email'\] : null/);
    assert.match(an, /\$showEmail \? 'email' : 'identifiant'/);
    assert.match(read('api/teacher.php'), /\$csvShowEmail = eq_is_admin\(\$staff\);/);
    const ai = read('api/ai.php');
    assert.match(ai, /'eleve#' \. \(int\)\$user\['id'\]/);
    assert.ok(!/'cree_par'\s*=>\s*\$user \? \(string\)\$user\['email'\]/.test(ai));
    assert.match(read('outils/migrate.php'), /CONCAT\('eleve#', j\.id\)/, 'migration additive et idempotente');
});

test('V-30 : la copie locale est purgée à la déconnexion même si la synchronisation échoue', () => {
    const db = read('js/db.js');
    const out = db.slice(db.indexOf('async function logout()'), db.indexOf('function getCurrentUser()'));
    assert.match(out, /if \(leaving && leaving\.email\) \{/);
    assert.ok(!/if \(flushed && res && res\.ok && leaving/.test(out), 'plus de condition sur la réussite de la synchronisation');
    assert.match(out, /_purgeLocalScope\(_scopeForEmail\(leaving\.email\), true\)/);
    assert.ok(out.indexOf('EduSync.flush()') < out.indexOf('_purgeLocalScope'), 'une tentative de synchronisation précède la purge');
});

test('V-10/V-11 : politique de confidentialité corrigée et complétée, information à l\'inscription', () => {
    const legal = read('legal.php');
    assert.ok(!legal.includes('Aucun service tiers n\'est sollicité'), 'affirmation fausse retirée');
    assert.ok(!/fonts\.googleapis|fonts\.gstatic/.test(legal));
    for (const frag of ['Journaux de sécurité', 'logs_connexion', 'Services d\'intelligence artificielle et n8n', 'Exporter mes données', 'Supprimer mon compte', 'eq_log_retention_days()', 'Destinataires et sous-traitants']) {
        assert.ok(legal.includes(frag), `legal.php : ${frag}`);
    }
    // Informations fournies par le propriétaire (18/12/2026) : pas de DPO désigné, n8n auto-hébergé par l'équipe
    assert.ok(!legal.includes('[À COMPLÉTER'), 'plus aucun marqueur « à compléter »');
    assert.match(legal, /aucun DPO n'a été désigné à ce jour/);
    assert.match(legal, /auto-hébergé par l'équipe du projet/);
    // Responsable et contact fournis par le propriétaire (17/12/2026)
    assert.match(legal, /<b>Responsable de traitement<\/b> : EDUQUEST \(/);
    assert.match(legal, /mailto:contact@eduquest\.alwaysdata\.net/);
    // Bases légales et règle des moins de 15 ans rédigées (article 45 de la loi Informatique et Libertés)
    assert.match(legal, /<b>consentement<\/b> \(article 6\.1\.a\)/);
    assert.match(legal, /<b>intérêt légitime<\/b> \(article 6\.1\.f\)/);
    assert.match(legal, /article 45 de la loi Informatique et\s+Libertés/);
    assert.match(legal, /lycée Saint-Félix-La Salle/);
    const index = read('index.php');
    assert.match(index, /id="regPrivacyNotice"[\s\S]*?href="legal\.php#confidentialite"/);
    // Plus aucun appel aux polices Google dans les pages et feuilles de style
    for (const f of ['index.php', 'dashboard.php', 'map.php', 'admin.php', 'prof.php', 'legal.php', 'credits.php', 'css/fonts.css', 'service-worker.js']) {
        assert.ok(!/fonts\.googleapis|fonts\.gstatic/.test(read(f)), `${f} : aucun appel à Google Fonts`);
    }
});

test('V-15 : inscription sans oracle sur l\'existence d\'un e-mail', () => {
    const reg = read('api/auth.php');
    const block = reg.slice(reg.indexOf("case 'register'"), reg.indexOf("case 'logout'"));
    assert.match(block, /Impossible de créer ce compte avec ces informations\. Si vous avez déjà un compte, connectez-vous\./);
    assert.ok(!/eq_fail\(\$res, \$res === 'Cet e-mail est déjà utilisé\.' \? 409 : 400\)/.test(block), 'plus de 409');
    assert.match(block, /password_hash\(/, 'coût bcrypt payé aussi pour un doublon');
});

test('V-16 : corrigé après réponse seulement ; export limité aux questions de l\'enseignant', () => {
    const quiz = caseBlock(read('api/quiz.php'), 'check');
    assert.match(quiz, /\$hasAnswer = /);
    assert.ok(quiz.indexOf('$hasAnswer') < quiz.indexOf('INSERT INTO questions_historique'), 'rien n\'est enregistré sans réponse');
    assert.match(quiz, /'answerKey'   => new stdClass\(\)/);
    const ai = caseBlock(read('api/ai.php'), 'validate');
    assert.match(ai, /noAnswer/);
    assert.ok(ai.indexOf('noAnswer') < ai.indexOf("unset($_SESSION['ai_pending'][$qid])"), 'question non consommée sans réponse');
    const q = read('api/questions.php');
    for (const a of ['export_csv', 'export_json']) {
        const b = caseBlock(q, a);
        assert.match(b, /if \(!\$isFullAdmin\) \{\s*\$filters\['cree_par'\] = eq_normalize_email\(\$adminEmail\);/, a);
    }
    assert.match(read('includes/questions.php'), /\$where\[\] = 'cree_par = \?';/);
    // Le client lit la clé de réponse seulement après la correction
    assert.match(read('js/core/quiz-session.js'), /attempt\.lesson = Object\.assign\(\{\}, attempt\.lesson, \(result && result\.answerKey\) \|\| \{\}\)/);
});

test('V-17 : plafond journalier ; matière et classe validées contre le catalogue', () => {
    const st = read('includes/state.php');
    assert.match(st, /eq_counter_add\('eq_day_xp:' \. \$uid \. ':' \. \$dayKey/);
    assert.match(st, /eq_counter_add\('eq_day_coins:'/);
    assert.match(st, /if \(!\$isGuestMigration\) \{\s*\$dayKey = date\('Ymd'\);/);
    const prog = fnBlock(st, 'eq_save_progress');
    assert.match(prog, /!\$isAdmin && !eq_progress_target_known\(\$matiere, \$niveau\)/);
    const known = fnBlock(st, 'eq_progress_target_known');
    assert.match(known, /eq_catalog_get_levels\(true\)/);
    assert.match(known, /\\p\{L\}/, 'matière : contrôle de format (le client envoie le libellé en minuscules)');
    assert.match(known, /!\$levels/, 'catalogue vide : repli sur le format seul');
    assert.match(prog, /EQ_MAX_PROGRESS_ROWS/, 'plafond de lignes par compte');
});

test('V-31 : quota IA global et nombre de fournisseurs essayés limité', () => {
    const ai = read('api/ai.php');
    assert.match(ai, /eq_counter_hit\('eq_ai_day_global:' \. gmdate\('Ymd'\), 86400\) > \$globalQuota/);
    assert.match(ai, /const EQ_AI_MAX_PROVIDER_ATTEMPTS = 2;/);
    assert.match(ai, /\+\+\$attempts > EQ_AI_MAX_PROVIDER_ATTEMPTS/);
    assert.match(ai, /\$globalQuota > 0/, '0 = illimité');
});

test('V-25 : seuils de blocage — couple (e-mail, IP) prioritaire, plafond par IP relevé et réglable', () => {
    const auth = read('api/auth.php');
    assert.match(auth, /const EQ_LOGIN_MAX_PER_IP = 100;/);
    assert.match(auth, /const EQ_REGISTER_MAX_PER_IP = 30;/);
    assert.match(auth, /\$cntMail >= \$maxPerEmail \|\| \$cntIp >= \$maxPerIp/);
    assert.match(auth, /loginMaxAttempts/);
    assert.match(auth, /> eq_privacy_int\('registerMaxPerIpPerHour', EQ_REGISTER_MAX_PER_IP, 1, 500\)/);
});

test('V-26 : HTTPS imposé sans risque de boucle ni de blocage en local', () => {
    const boot = read('includes/bootstrap.php');
    const fn = fnBlock(boot, 'eq_enforce_https') + fnBlock(boot, 'eq_https_redirect_target');
    assert.match(fn, /PHP_SAPI === 'cli-server'/, 'serveur PHP intégré exclu');
    assert.match(fn, /'localhost'/);
    assert.match(fn, /FILTER_VALIDATE_IP/, 'adresses IP exclues');
    assert.match(fn, /\.test'/);
    assert.match(fn, /\$viaProxy && \$fwd !== 'http'/, 'garde anti-boucle derrière un proxy sans en-tête');
    assert.match(fn, /forceHttps/, 'désactivable');
    assert.match(boot, /\neq_enforce_https\(\);\n/);
    assert.ok(boot.indexOf('\neq_enforce_https();') < boot.indexOf('session_start();'), 'avant le démarrage de session');
    const ht = read('.htaccess');
    assert.match(ht, /RewriteCond %\{HTTP:X-Forwarded-Proto\} =http \[NC\]/);
    assert.match(ht, /RewriteRule \^ https:\/\/%\{HTTP_HOST\}%\{REQUEST_URI\} \[R=301,L,NE\]/);
    assert.ok(!/__Host-/.test(boot + read('api/auth.php')), 'préfixe __Host- non utilisé (déconnecterait tout le monde)');
});

test('V-34, V-35, V-47, V-48 : durcissements informationnels', () => {
    const members = read('api/members.php');
    assert.match(members, /eq_json\(\['ok' => true, 'data' => \[\]\]\);/, 'plus d\'adminCount pour un anonyme');
    assert.match(members, /LIMIT " \. EQ_MEMBERS_LIST_MAX/);
    assert.match(members, /ORDER BY j\.id LIMIT ' \. EQ_MEMBERS_LIST_MAX/);
    const llms = read('llms.txt');
    for (const word of ['HMAC', 'remember_secret', 'brute', 'CSRF', 'SSRF', 'admin_panel_ok', 'pin_ok']) {
        assert.ok(!llms.includes(word), `llms.txt ne décrit plus « ${word} »`);
    }
    for (const f of ['includes/accounts.php', 'includes/questions.php']) {
        assert.match(read(f), /class_exists\('Normalizer'\) && function_exists\('normalizer_normalize'\)/, f);
    }
});

test('Aucune dépendance ajoutée ; tests d\'intégration du lot présents', () => {
    const pkg = JSON.parse(read('package.json'));
    assert.deepEqual(Object.keys(pkg.dependencies || {}), []);
    // Seule dépendance de développement admise : Playwright pour les tests navigateur (CI, jamais en production)
    assert.deepEqual(Object.keys(pkg.devDependencies || {}), ['@playwright/test']);
    const smoke = read('tests/integration/api-smoke.js');
    for (const title of ['Exporter mes données', 'Supprimer mon compte', 'Statistiques et exports enseignant', 'Quiz : le corrigé', 'Export des questions', 'Plafond journalier', 'message neutre', 'Conservation']) {
        assert.ok(smoke.includes(title), `scénario d'intégration : ${title}`);
    }
    assert.ok(fs.existsSync(path.join(ROOT, 'tests/integration/lot67-helper.php')));
});

test('I1 : décision de redirection HTTPS exécutée en PHP (aucune boucle possible)', () => {
    const { spawnSync } = require('node:child_process');
    if (spawnSync('php', ['-v']).status !== 0) return;
    const src = fnBlock(read('includes/bootstrap.php'), 'eq_https_redirect_target') + '\n}\n';
    const run = (server, cfg = {}) => {
        const code = src + `\necho json_encode(eq_https_redirect_target(json_decode($argv[1], true), json_decode($argv[2], true)));`;
        const r = spawnSync('php', ['-r', code, '--', JSON.stringify(server), JSON.stringify(cfg)], { encoding: 'utf8' });
        assert.equal(r.status, 0, r.stderr);
        return JSON.parse(r.stdout);
    };
    const base = { HTTP_HOST: 'eduquest.example.org', REQUEST_URI: '/index.php?x=1', REQUEST_METHOD: 'GET', REMOTE_ADDR: '203.0.113.9' };
    assert.equal(run({ ...base, REMOTE_ADDR: '10.0.0.2' }), null, 'proxy privé sans en-tête : pas de redirection');
    assert.equal(run({ ...base, REMOTE_ADDR: '10.0.0.2', HTTP_X_FORWARDED_PROTO: 'http' }), 'https://eduquest.example.org/index.php?x=1');
    assert.equal(run({ ...base, REMOTE_ADDR: '10.0.0.2', HTTP_X_FORWARDED_PROTO: 'https' }), null);
    assert.equal(run({ ...base, REMOTE_ADDR: '100.64.0.1', HTTP_X_FORWARDED_PROTO: 'https' }), null, 'CGNAT + https');
    assert.equal(run({ ...base, HTTP_X_FORWARDED_PROTO: 'https' }), null, 'IP publique + https : pas de boucle');
    assert.equal(run({ ...base, HTTP_X_FORWARDED_SSL: 'on' }), null);
    assert.equal(run({ ...base, HTTP_X_FORWARDED_SCHEME: 'https' }), null);
    assert.equal(run({ ...base, HTTPS: 'on' }), null);
    assert.equal(run({ ...base, SERVER_PORT: '443' }), null);
    assert.equal(run({ ...base, REQUEST_SCHEME: 'https' }), null);
    const direct = { ...base };
    assert.equal(run(direct), 'https://eduquest.example.org/index.php?x=1', 'http clair en GET');
    assert.equal(run({ ...direct, REQUEST_METHOD: 'HEAD' }), 'https://eduquest.example.org/index.php?x=1');
    assert.equal(run({ ...direct, REQUEST_METHOD: 'POST' }), null, 'POST http : rien');
    assert.equal(run({ ...direct, REQUEST_URI: '/api/auth.php?action=me' }), null, 'jamais pour /api/');
    assert.equal(run({ ...direct, HTTP_HOST: 'localhost:8080' }), null);
    assert.equal(run(direct, { forceHttps: false }), null, 'réglage forceHttps');
});
