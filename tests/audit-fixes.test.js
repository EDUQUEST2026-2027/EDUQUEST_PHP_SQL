/* =============================================================================
   TESTS/AUDIT-FIXES.TEST.JS — EDUQUEST v3.3.0
   Suite de non-régression issue de l'audit complet multi-appareils & sécurité.

   MODULES & FICHIERS TESTÉS :
   - js/core/icons.js, js/quiz-engine.js, js/admin-store.js, js/core/skills-summary.js
   - js/db.js, js/app.js, js/admin.js, js/core/audio-manager.js
   - Pages PHP, includes/state.php, includes/bootstrap.php, css/*.css,
     robots.txt et manifest.webmanifest

   CAS COUVERTS :
   1. Intégrité des appels d'icônes SVG et existence sur disque des assets référencés.
   2. Alignement PHP/JS : articles gratuits `EQ_FREE_STARTER_ITEMS`, reset complet
      membre local, gestion `media.php?id=`, thèmes/progression dans `app.js`,
      synchronisation audio et `#optionsNiveauHint`.
   3. Responsive multi-appareils (320px → 1440px) : grille `.dash-vf-row`,
      `.audio-toggle-fab` dans `admin.css`, `@media (max-width: 420px)`,
      radar SVG élargi (360×286), CSP, `robots.txt` et `manifest.webmanifest`.

   EXÉCUTION : node --test tests/audit-fixes.test.js
   ============================================================================= */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

/**
 * Lit un fichier du dépôt en UTF-8 depuis la racine du projet.
 * @param {string} rel - Chemin relatif depuis la racine du dépôt.
 * @returns {string} Contenu texte brut du fichier.
 */
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const Icons = require('../js/core/icons.js');
const QuizEngine = require('../js/quiz-engine.js');
const AdminStore = require('../js/admin-store.js');
const SkillsSummary = require('../js/core/skills-summary.js');

test.describe('Intégrité globale des icônes SVG & ressources sur disque', () => {
    test('tous les appels eqIcon / EduIcons.svg / iconHtml / ico référencent une icône existante', () => {
        const valid = new Set(Icons.names());
        const files = [
            'js/app.js', 'js/admin.js', 'js/quiz-engine.js',
            'js/core/audio-manager.js', 'js/core/skills-summary.js',
            'js/core/quiz-timer.js', 'js/cookies.js',
            'index.php', 'dashboard.php', 'map.php', 'admin.php', 'credits.php', 'legal.php',
        ];
        const invalid = [];
        for (const f of files) {
            const txt = read(f);
            const re = /(?:eqIcon|EduIcons\.svg|iconHtml|ico)\(\s*['"]([a-zA-Z0-9_-]+)['"]/g;
            let m;
            while ((m = re.exec(txt))) {
                if (!valid.has(m[1])) {
                    const line = txt.slice(0, m.index).split('\n').length;
                    invalid.push(`${f}:${line} -> ${m[1]}`);
                }
            }
        }
        assert.deepEqual(invalid, [], `Icônes SVG inconnues détectées :\n${invalid.join('\n')}`);
    });

    test('tous les scripts, feuilles CSS et images référencés dans les pages PHP existent sur disque', () => {
        const pages = ['index.php', 'dashboard.php', 'map.php', 'admin.php', 'credits.php', 'legal.php'];
        const missing = [];
        for (const page of pages) {
            const html = read(page);
            const re = /(?:src|href)=["']((?:css|js|Image|fonts|Musique)\/[^"'?#]+)(?:[?#][^"']*)?["']/g;
            let m;
            while ((m = re.exec(html))) {
                const rel = m[1];
                if (!fs.existsSync(path.join(ROOT, rel))) {
                    missing.push(`${page} -> ${rel}`);
                }
            }
        }
        assert.deepEqual(missing, [], `Ressources manquantes :\n${missing.join('\n')}`);
    });
});

test.describe('Cohérence PHP / JS & correctifs fonctionnels', () => {
    test('tous les articles gratuits (cost: 0) de la boutique sont autorisés dans includes/state.php', () => {
        const freeItems = AdminStore.getShopItems()
            .filter(it => Number(it.cost) === 0)
            .map(it => it.id);
        const statePhp = read('includes/state.php');
        const match = statePhp.match(/const\s+EQ_FREE_STARTER_ITEMS\s*=\s*\[([^\]]+)\]/);
        assert.ok(match, 'Constante EQ_FREE_STARTER_ITEMS introuvable');
        const phpFree = Array.from(match[1].matchAll(/'([^']+)'/g)).map(m => m[1]);
        for (const id of freeItems) {
            assert.ok(phpFree.includes(id), `L'article gratuit "${id}" manque dans EQ_FREE_STARTER_ITEMS`);
        }
    });

    test('DB.updateLocalMemberData({ resetProgress: true }) réinitialise aussi dash_progress et dash_total_score', () => {
        const store = new Map();
        global.localStorage = {
            get length() { return store.size; },
            key(i) { return Array.from(store.keys())[i] ?? null; },
            getItem(k) { return store.has(k) ? store.get(k) : null; },
            setItem(k, v) { store.set(k, String(v)); },
            removeItem(k) { store.delete(k); },
            clear() { store.clear(); },
        };
        delete require.cache[require.resolve('../js/db.js')];
        const DB = require('../js/db.js');

        const email = 'eleve.reset@test.local';
        store.set('eduquest_local_users', JSON.stringify([
            { email, username: 'EleveTest', password: 'pbkdf2_00_00', role: 'eleve' },
        ]));
        const scope = 'u_eleve_reset_test_local';
        store.set('eduquest_opts_' + scope, JSON.stringify({
            dash_xp: '420',
            dash_coins: '180',
            dash_badges: '["first_step"]',
            dash_progress: '{"maths":3}',
            dash_total_score: '1500',
        }));

        const res = DB.updateLocalMemberData(email, { resetProgress: true });
        assert.equal(res.ok, true);
        const opts = JSON.parse(store.get('eduquest_opts_' + scope));
        assert.equal(opts.dash_xp, '0');
        assert.equal(opts.dash_coins, '30');
        assert.equal(opts.dash_badges, '[]');
        assert.equal(opts.dash_progress, '{}');
        assert.equal(opts.dash_total_score, '0');
    });

    test('js/admin.js ne préfixe pas les images media.php?id= par Image/ile/', () => {
        const adminJs = read('js/admin.js');
        assert.match(adminJs, /media\\\.php\\\?/);
    });

    test('js/app.js restaure applyShopThemeColor(), actualise carteSubject et synchronise DB.saveProgress', () => {
        const appJs = ['js/app.js', 'js/pages/home-auth-options.js', 'js/pages/map-page.js', 'js/pages/dashboard-page.js'].map(read).join('\n');
        assert.match(appJs, /root\.style\.removeProperty\('--c-gold'\);\s*applyShopThemeColor\(\);/);
        assert.match(appJs, /carteSubject\s*=\s*refreshedSubject;/);
        assert.match(appJs, /DB\.saveProgress\(subjectObj\.name,\s*curNiv/);
        assert.match(appJs, /panelLogin\.addEventListener\('submit',\s*handleClassicLogin\)/);
        assert.match(appJs, /getElementById\('loginEmail'\)/);
        assert.match(appJs, /getElementById\('loginPassword'\)/);
        assert.match(appJs, /panelRegister\.addEventListener\('submit',\s*handleRegisterSubmit\)/);
        assert.match(appJs, /getElementById\('regEmail'\)/);
        assert.match(appJs, /getElementById\('regUsername'\)/);
        assert.match(appJs, /getElementById\('regPassword'\)/);
        assert.match(appJs, /getElementById\('regConfirm'\)/);
    });

    test('index.php contient #optionsNiveauHint et AudioManager synchronise aussi la coupure du son', () => {
        const indexPhp = read('index.php');
        assert.ok(indexPhp.includes('id="optionsNiveauHint"'));
        const audioJs = read('js/core/audio-manager.js');
        assert.match(audioJs, /else if \(musCb\)\s*\{\s*musCb\.checked = false;/);
    });
});

test.describe('Responsive multi-appareils (320px → 1440px), Vrai/Faux & Radar SVG', () => {
    test('QuizEngine.renderBody(vrai_faux) utilise une grille .dash-vf-row sans espace parasite', () => {
        const html = QuizEngine.renderBody({ type: 'vrai_faux', q: 'Test', correct: true });
        assert.ok(html.startsWith('<div class="dash-vf-row"><button'));
        assert.ok(html.includes('</button><button'));
        assert.ok(html.endsWith('</button></div>'));
    });

    test('CSS inclut les correctifs multi-appareils (legal.php audio FAB, .dash-tabs wrap, 320px compact)', () => {
        const adminCss = read('css/admin.css');
        assert.ok(adminCss.includes('.audio-toggle-fab'), 'css/admin.css doit styler .audio-toggle-fab pour legal.php');

        const styleCss = ['css/style.css', 'css/pages/home-modals.css', 'css/pages/map.css', 'css/pages/dashboard.css', 'css/pages/game-components.css', 'css/pages/responsive-skills.css'].map(read).join('\n');
        assert.match(styleCss, /\.dash-tabs\s*\{[^}]*flex-wrap:\s*wrap;/);
        assert.ok(styleCss.includes('.dash-vf-row'), 'css/style.css doit définir la grille .dash-vf-row');
        assert.ok(styleCss.includes('@media (max-width: 420px)'), 'css/style.css doit gérer les smartphones 320-420px');

        const globalCss = read('css/global.css');
        assert.match(globalCss, /fadeOut 0\.5s ease 2\.5s forwards;/);
        assert.match(globalCss, /\.admin-panel-link\s*\{[^}]*z-index:\s*500;/);
    });

    test('Radar SVG de SkillsSummary dispose d’un viewBox élargi (360×286) évitant toute coupure de label', () => {
        const res = SkillsSummary.compute({ xp: 250, subjects: [{ id: 'maths', name: 'Maths', totalLevels: 5, completedLevels: 2, starsEarned: 5 }] });
        const svg = SkillsSummary.renderRadarSvg(res.pillars);
        assert.ok(svg.includes('viewBox="0 0 360 286"'));
    });

    test('CSP, robots.txt et manifest.webmanifest sont complets et à jour', () => {
        const boot = read('includes/bootstrap.php');
        assert.ok(boot.includes("worker-src 'self'"));
        assert.ok(boot.includes("manifest-src 'self'"));

        const robots = read('robots.txt');
        assert.ok(robots.includes('Disallow: /api/'));
        for (const secret of ['/includes/', '/outils/', '/admin.php', '/tests/', '/docs/', '/package.json', '/js/admin.js', '/creation_tables.txt']) {
            assert.ok(!robots.includes(secret), `robots.txt ne doit pas révéler ${secret} (déjà bloqué par .htaccess)`);
        }

        const manifest = JSON.parse(read('manifest.webmanifest'));
        assert.ok(manifest.description.includes('47 matières officielles'));
    });

    test('Crédits : AdminStore détecte QuotaExceededError et rollback proprement lors de saveCredits', () => {
        const before = AdminStore.getCredits();
        const origSetItem = global.localStorage.setItem;
        try {
            global.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
            const res = AdminStore.saveCredits({
                team: before.team.map((m, i) => i === 1 ? { ...m, avatar: 'media.php?id=999' } : m),
            });
            assert.equal(res.ok, false, 'saveCredits doit signaler l’échec de stockage local');
            assert.ok(res.error && res.error.length > 0);
            assert.equal(AdminStore.getCredits().team[1].avatar, before.team[1].avatar, 'L’état mémoire doit être restauré après échec');
        } finally {
            global.localStorage.setItem = origSetItem;
        }
    });

    test('Crédits : admin.js compresse, auto-sauvegarde et flush immédiatement vers MySQL ; upload.php auto-crée medias', () => {
        const adminJs = read('js/admin.js');
        assert.ok(adminJs.includes('compressTeamAvatar(file)'), 'admin.js doit compresser les avatars côté client');
        assert.ok(adminJs.includes('await ADM.creditsSave({ silentSuccess: true })'), 'handleTeamImageUpload doit auto-sauvegarder après import');
        assert.ok(adminJs.includes('await window.EduSync.flush()'), 'creditsSave doit forcer le flush serveur immédiat');
        assert.ok(adminJs.includes("syncRes.ignored.includes('eduquest_admin_data')"), 'creditsSave doit détecter un refus serveur');

        const syncJs = read('js/server-sync.js');
        assert.ok(syncJs.includes('return { ok: true, applied, ignored }'), 'server-sync.js doit retourner applied et ignored');

        const uploadPhp = read('api/upload.php');
        assert.ok(uploadPhp.includes('CREATE TABLE IF NOT EXISTS medias'), 'api/upload.php doit auto-créer la table medias si absente');
    });

    test('Production serveur & mobile : compression HTTP, cache statique, WOFF2 seul, touch-action et saveData', () => {
        const htaccess = read('.htaccess');
        assert.ok(htaccess.includes('mod_brotli.c') && htaccess.includes('mod_deflate.c'), '.htaccess doit activer Brotli et GZIP');
        assert.ok(htaccess.includes('mod_expires.c') && htaccess.includes('immutable'), '.htaccess doit configurer le cache statique');
        assert.ok(htaccess.includes('CHANGELOG\\.md'), '.htaccess doit bloquer CHANGELOG.md');

        const boot = read('includes/bootstrap.php');
        assert.ok(boot.includes("ob_start('ob_gzhandler')"), 'bootstrap.php doit activer la compression GZIP PHP de secours');

        const styleCss = ['css/style.css', 'css/pages/home-modals.css', 'css/pages/map.css', 'css/pages/dashboard.css', 'css/pages/game-components.css', 'css/pages/responsive-skills.css'].map(read).join('\n');
        assert.ok(!styleCss.includes('Silkscreen-Regular.ttf'), 'Les doublons .ttf ne doivent plus être référencés');
        assert.ok(styleCss.includes('Silkscreen-Regular.woff2'), 'Silkscreen-Regular.woff2 doit rester chargé');
        assert.ok(!fs.existsSync(path.join(ROOT, 'fonts', 'Silkscreen-Regular.ttf')), 'Silkscreen-Regular.ttf doit être supprimé');
        assert.ok(!fs.existsSync(path.join(ROOT, 'backup-avant-php.zip')), 'backup-avant-php.zip doit être supprimé');

        const globalCss = read('css/global.css');
        assert.ok(globalCss.includes('touch-action: manipulation'), 'global.css doit supprimer le délai tactile mobile');
        assert.ok(globalCss.includes('min-height: 100dvh'), 'global.css doit supporter 100dvh sur mobile');

        const appJs = ['js/app.js', 'js/pages/home-auth-options.js', 'js/pages/map-page.js', 'js/pages/dashboard-page.js'].map(read).join('\n');
        assert.ok(appJs.includes('navigator.connection.saveData'), 'app.js doit respecter le mode Économie de données mobile');

        assert.ok(fs.existsSync(path.join(ROOT, 'docs', 'REPRISE_ET_DEPLOIEMENT.md')), 'Guide de reprise externe présent');
    });

    test('Optimisations avancées SQL, PWA, batterie/GPU et nettoyage test.html', () => {
        const membersPhp = read('api/members.php');
        assert.ok(membersPhp.includes('LEFT JOIN parametres'), 'api/members.php doit éliminer le N+1 via LEFT JOIN');

        const statePhp = read('includes/state.php');
        assert.ok(statePhp.includes('eq_global_cache'), 'includes/state.php doit mettre en cache configuration_globale par requête');
        assert.ok(statePhp.includes('existingArticleEquipped'), 'eq_save_options doit faire une mise à jour différentielle de inventaire');

        const swJs = read('service-worker.js');
        assert.ok(swJs.includes('PRECACHE_CONCURRENCY') && swJs.includes('runWithConcurrency'), 'service-worker.js doit limiter la concurrence du précachage');

        const globalCss = read('css/global.css');
        assert.ok(globalCss.includes('body.tab-hidden'), 'global.css doit mettre en pause les animations en onglet masqué');

        const styleCss = ['css/style.css', 'css/pages/home-modals.css', 'css/pages/map.css', 'css/pages/dashboard.css', 'css/pages/game-components.css', 'css/pages/responsive-skills.css'].map(read).join('\n');
        assert.ok(styleCss.includes('content-visibility: auto'), 'style.css doit utiliser content-visibility: auto sur les grandes grilles');

        const appJs = ['js/app.js', 'js/pages/home-auth-options.js', 'js/pages/map-page.js', 'js/pages/dashboard-page.js'].map(read).join('\n');
        assert.ok(appJs.includes("classList.toggle('tab-hidden'"), 'app.js doit basculer body.tab-hidden sur visibilitychange');

        assert.ok(!fs.existsSync(path.join(ROOT, 'test.html')), 'L’ancien test.html redondant doit être supprimé');
    });

    test('createEnvironment ne provoque jamais de récursion infinie sous prefers-reduced-motion ou saveData', () => {
        const appJs = ['js/app.js', 'js/pages/home-auth-options.js', 'js/pages/map-page.js', 'js/pages/dashboard-page.js'].map(read).join('\n');
        assert.ok(appJs.includes('function isEnvironmentSuppressedByDevice()'));
        assert.ok(appJs.includes('let _creatingEnvironment = false;'));
        assert.ok(appJs.includes('applyParticulesSetting(true);'));
        assert.ok(appJs.includes('applyEcoModeSetting(true);'));
    });

    test('Anti-cache & upload photos crédits : lastInsertId avant audit, CSRF FormData, flush sérialisé et assets versionnés', () => {
        // 1. api/upload.php capture lastInsertId() AVANT eq_append_server_audit() et gère le repli JSON + sans FK
        const uploadPhp = read('api/upload.php');
        const idxLastId = uploadPhp.indexOf('lastInsertId()');
        const idxAudit = uploadPhp.indexOf('eq_append_server_audit(');
        assert.ok(idxLastId > 0 && idxAudit > idxLastId, 'api/upload.php doit lire lastInsertId() AVANT eq_append_server_audit()');
        assert.ok(uploadPhp.includes('imageDataUrl'), 'api/upload.php doit supporter le repli JSON base64');
        assert.ok(uploadPhp.includes('INDEX idx_medias_joueur'), 'api/upload.php doit prévoir le repli sans FK si moteur incompatible');

        // 2. js/admin.js envoie le CSRF dans FormData et rejette media.php?id=0
        const adminJs = read('js/admin.js');
        assert.ok(adminJs.includes("form.append('csrf', window.EduSync.csrf)"), 'admin.js doit joindre csrf au FormData');
        assert.ok(adminJs.includes('media\\.php\\?id=[1-9]\\d*'), 'admin.js doit exiger un id média >= 1');

        // 3. js/server-sync.js sérialise les flush() concurrents et invalide le cache AdminStore
        const syncJs = read('js/server-sync.js');
        assert.ok(syncJs.includes('inFlightFlush'), 'server-sync.js doit attendre un flush déjà en vol au lieu d’échouer');
        assert.ok(syncJs.includes('AdminStore.invalidateCache()'), 'server-sync.js doit invalider le cache AdminStore après applyState');

        // 4. .htaccess ne met plus CSS/JS en cache 7 jours et les 6 pages PHP versionnent leurs assets (?v=)
        const htaccess = read('.htaccess');
        assert.ok(!htaccess.includes('max-age=604800'), '.htaccess ne doit plus imposer un cache disque de 7 jours sur CSS/JS');
        assert.ok(htaccess.includes('max-age=0, must-revalidate'), '.htaccess doit revalider CSS/JS immédiatement');
        for (const page of ['index.php', 'dashboard.php', 'map.php', 'admin.php', 'credits.php', 'legal.php']) {
            const pageHtml = read(page);
            assert.ok(
                pageHtml.includes('?v=<?= eq_e(EQ_VERSION) ?>') || pageHtml.includes('eq_asset('),
                `${page} doit versionner ses CSS/JS avec EQ_VERSION ou eq_asset()`
            );
        }

        // 5. Service Worker force cache: 'no-cache' sur le code applicatif
        const swJs = read('service-worker.js');
        assert.ok(swJs.includes("cache: 'no-cache'"), 'service-worker.js doit revalider les fichiers applicatifs sans servir un cache disque périmé');
    });

    test('Retrait complet de l’authentification Google (HTML, CSS, JS et icônes)', () => {
        const indexPhp = read('index.php');
        assert.ok(!indexPhp.includes('googleLogin'), 'index.php ne doit plus contenir le bouton #googleLogin');
        assert.ok(!indexPhp.includes('google-login-button'), 'index.php ne doit plus référencer .google-login-button');
        assert.ok(!indexPhp.includes('login-separator'), 'index.php ne doit plus contenir le séparateur - OU -');

        const styleCss = ['css/style.css', 'css/pages/home-modals.css', 'css/pages/map.css', 'css/pages/dashboard.css', 'css/pages/game-components.css', 'css/pages/responsive-skills.css'].map(read).join('\n');
        assert.ok(!styleCss.includes('.google-login-button'), 'style.css ne doit plus définir .google-login-button');
        assert.ok(!styleCss.includes('.login-separator'), 'style.css ne doit plus définir .login-separator');

        const appJs = ['js/app.js', 'js/pages/home-auth-options.js', 'js/pages/map-page.js', 'js/pages/dashboard-page.js'].map(read).join('\n');
        assert.ok(!appJs.includes('googleLogin'), 'app.js ne doit plus référencer googleLogin');
    });

    test('Persistance matières & filières (Allemand / BTS CIEL) : auto-réparation overrides=[] et flush serveur', () => {
        const { setupTestEnv } = require('./test-helper');
        setupTestEnv();
        const Curriculum = require('../js/core/curriculum');
        globalThis.Curriculum = Curriculum;
        delete require.cache[require.resolve('../js/admin-store')];
        const AdminStore = require('../js/admin-store');

        // 1. Simule un état déjà corrompu par un ancien json_decode(..., true) -> json_encode() PHP
        localStorage.setItem('eduquest_admin_data', JSON.stringify({
            v: 1,
            siteConfig: null,
            aiConfig: null,
            levels: null,
            filieres: null,
            quests: null,
            subjects: { overrides: [], customs: [] },
            credits: [],
            shop: { overrides: [], customs: [] },
            rewards: null,
            badges: { overrides: [], customs: [] },
        }));
        AdminStore.invalidateCache();

        // 2. Restreint Allemand à Voie Générale & HLP/LLCE uniquement (sans BTS CIEL ni Bac Pro CIEL)
        const saved = AdminStore.saveSubjectMeta('allemand', {
            allowedFilieres: ['generale', 'hlp_llce'],
        });
        assert.equal(saved.ok, true);

        // 3. Recharge complètement depuis localStorage (simule rechargement de page / dashboard élève)
        AdminStore.invalidateCache();
        const rawStored = JSON.parse(localStorage.getItem('eduquest_admin_data'));
        assert.ok(rawStored && rawStored.subjects && !Array.isArray(rawStored.subjects.overrides), 'subjects.overrides doit être sérialisé en objet JSON {}');
        assert.deepEqual(rawStored.subjects.overrides.allemand.allowedFilieres, ['generale', 'hlp_llce']);

        const effective = AdminStore.applyOverrides([{ id: 'allemand', name: 'Allemand', icon: 'Image/ile/allemand.svg', lessons: [] }]);
        const allemand = effective.find(s => s.id === 'allemand');
        assert.ok(allemand, 'Allemand doit être présent dans le catalogue');
        assert.equal(AdminStore.isSubjectAllowedForNiveau(allemand, 'bts1', 'bts_ciel'), false, 'BTS CIEL 1 ne doit plus avoir accès à Allemand');
        assert.equal(AdminStore.isSubjectAllowedForNiveau(allemand, 'bts2', 'bts_ciel'), false, 'BTS CIEL 2 ne doit plus avoir accès à Allemand');
        assert.equal(AdminStore.isSubjectAllowedForNiveau(allemand, '2nde', 'bac_pro_ciel'), false, 'Bac Pro CIEL ne doit plus avoir accès à Allemand');
        assert.equal(AdminStore.isSubjectAllowedForNiveau(allemand, '2nde', 'generale'), true, 'Voie Générale doit conserver accès à Allemand');

        // 4. Vérifie la réparation côté PHP (stdClass), la limite 4 Mo en sync admin et le flush admin.js
        const statePhp = read('includes/state.php');
        assert.ok(statePhp.includes('function eq_normalize_admin_data_objects('), 'includes/state.php doit normaliser les objets admin_data');
        assert.ok(statePhp.includes('json_decode($rawJson, false)'), 'eq_sanitize_admin_data_for_client doit décoder en stdClass pour préserver {}');
        assert.ok(statePhp.includes('json_decode($value, false)'), 'eq_save_admin_key doit décoder en stdClass pour préserver {}');

        const bootPhp = read('includes/bootstrap.php');
        assert.ok(bootPhp.includes("$GLOBALS['eq_api_max_bytes'] = $limit;"), 'eq_api_init doit mémoriser la limite admin pour eq_input()');

        const syncPhp = read('api/sync.php');
        assert.ok(syncPhp.includes('EQ_MAX_API_BYTES_ADMIN'), 'api/sync.php doit appliquer la limite admin de 4 Mo à eq_input()');

        const adminJs = read('js/admin.js');
        assert.ok(adminJs.includes('async function flushAdminToServer()'), 'admin.js doit centraliser le flush serveur immédiat');
    });

    test('QuestionBank.extend — variants non-énumérable : JSON.stringify(lessons) et JSON.stringify(lesson.variants) sans boucle circulaire', () => {
        const { setupTestEnv } = require('./test-helper');
        setupTestEnv();
        const Curriculum = require('../js/core/curriculum');
        globalThis.Curriculum = Curriculum;
        const QuestionExpander = require('../js/core/question-expander');
        globalThis.QuestionExpander = QuestionExpander;
        delete require.cache[require.resolve('../js/question-bank')];
        const QuestionBank = require('../js/question-bank');

        const ext = QuestionBank.extend({ id: 'maths', name: 'Mathématiques', lessons: [] }, 10, '6eme');
        assert.ok(Array.isArray(ext.lessons) && ext.lessons.length === 10);
        // Déclenche explicitement le getter lazy `variants` puis vérifie JSON.stringify sur les leçons ET sur variants
        assert.equal(ext.lessons[0].variants.length, 3);
        assert.doesNotThrow(() => JSON.stringify(ext.lessons), 'JSON.stringify(ext.lessons) ne doit jamais lever de TypeError circulaire');
        assert.doesNotThrow(() => JSON.stringify(ext.lessons[0]), 'JSON.stringify(lesson) ne doit jamais lever de TypeError circulaire');
        assert.doesNotThrow(() => JSON.stringify(ext.lessons[0].variants), 'JSON.stringify(lesson.variants) ne doit jamais lever de TypeError circulaire');
    });

    test('DB.register — conserve et migre la progression invité vers le nouveau compte puis nettoie la portée guest', async () => {
        const { setupTestEnv } = require('./test-helper');
        setupTestEnv();
        delete require.cache[require.resolve('../js/db')];
        const DB = require('../js/db');

        // 1. Le joueur joue sans compte (portée guest)
        assert.equal(DB.getCurrentUser(), null);
        DB.setNiveau('bts1');
        DB.setFiliere('bts_ciel');
        DB.saveOption('dash_xp', '240');
        DB.saveOption('dash_coins', '95');
        await DB.saveProgress('maths', 'bts1', {
            levels: {
                1: { unlocked: true, stars: 3 },
                2: { unlocked: true, stars: 2 },
                3: { unlocked: true, stars: 0 },
            },
        });
        DB.addBooster('boost-shield', 2);
        DB.recordLevelVictory();
        DB.saveDailyQuests({ date: '2026-12-03', quests: [{ id: 'q1', progress: 2 }] });

        // 2. Création de compte : doit migrer toute la progression invité
        const reg = await DB.register('neo@ecole.fr', 'Néo', 'secret123');
        assert.equal(reg.ok, true);
        assert.equal(reg.migratedGuest, true);
        assert.equal(DB.getNiveau(), 'bts1');
        assert.equal(DB.getFiliere(), 'bts_ciel');
        assert.equal(DB.getOption('dash_xp'), '240');
        assert.equal(DB.getOption('dash_coins'), '95');
        const prog = await DB.loadProgress('maths', 'bts1');
        assert.equal(prog.levels[1].stars, 3);
        assert.equal(prog.levels[2].stars, 2);
        assert.equal(DB.getBoosters()['boost-shield'], 2);
        assert.equal(DB.getStreak(), 1);
        assert.equal(DB.getDailyQuests().date, '2026-12-03');

        // 3. Déconnexion : la portée guest a été nettoyée (plus de doublon résiduel)
        await DB.logout();
        assert.equal(DB.getCurrentUser(), null);
        assert.equal(DB.getOption('dash_xp'), null);
        assert.equal(await DB.loadProgress('maths', 'bts1'), null);

        // 4. Reconnexion au compte : toute la progression migrée est bien présente
        const log = await DB.login('neo@ecole.fr', 'secret123');
        assert.equal(log.ok, true);
        assert.equal(DB.getOption('dash_xp'), '240');
        assert.equal((await DB.loadProgress('maths', 'bts1')).levels[2].stars, 2);

        // 5. Contrats PHP pour la fenêtre de migration invité unique à l'inscription
        const authPhp = read('api/auth.php');
        assert.ok(authPhp.includes('eq_guest_migration_uid'), 'api/auth.php doit armer la fenêtre de migration invité à l’inscription');
        const syncPhp = read('api/sync.php');
        assert.ok(syncPhp.includes('$isGuestMigration'), 'api/sync.php doit transmettre et consommer la fenêtre de migration invité');
        const statePhp = read('includes/state.php');
        assert.ok(statePhp.includes('ksort($levelsRaw, SORT_NUMERIC)'), 'eq_save_progress doit trier les niveaux par indice numérique');
    });
});
