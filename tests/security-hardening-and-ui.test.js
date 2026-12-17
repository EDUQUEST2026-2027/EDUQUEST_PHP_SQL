/* =============================================================================
   TESTS/SECURITY-HARDENING-AND-UI.TEST.JS — EDUQUEST v3.3.0
   Suite de durcissement sécurité, intégration mode serveur PHP et anti-débordement UI.

   MODULES & FICHIERS TESTÉS :
   - .htaccess, .gitignore, service-worker.js
   - js/quiz-engine.js, js/question-bank.js, js/admin-store.js, js/ai-provider.js,
     js/server-sync.js, js/db.js, js/app.js
   - css/style.css, css/quests.css, css/admin.css, css/global.css, credits.php, legal.php

   CAS COUVERTS :
   1. Règles `.htaccess` (blocage répertoires internes, archives, en-têtes sécurité)
      et exclusions sensibles dans `.gitignore`.
   2. Anti-triche fail-closed sur `QuizEngine.grade` (rejet `null`/`undefined`) et
      préservation intacte des questions `serverValidated` dans `QuestionBank.extend`.
   3. Blocage XSS `data:image/svg+xml` et masquage de `__SERVER_SECRET__` à l'export.
   4. Politique de cache sûre du Service Worker (no-store, private, pages PHP dynamiques).
   5. Validation serveur `AiProvider` (`api/ai.php`, `api/quiz.php`, CSRF, fail-closed)
      et refus d'usurpation admin localStorage via `DB.verifyAdminSession` + `EduSync`.
   6. Correctifs `app.js` et règles CSS anti-débordement des titres longs sur toutes pages.

   EXÉCUTION : node --test tests/security-hardening-and-ui.test.js
   ============================================================================= */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

/**
 * Lit un fichier du dépôt en UTF-8 depuis la racine du projet.
 * @param {string} rel - Chemin relatif depuis la racine.
 * @returns {string} Contenu texte du fichier.
 */
function read(rel) {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

/**
 * Crée un stockage mémoire minimal conforme à Web Storage (`localStorage`/`sessionStorage`)
 * pour injecter dans les contextes `node:vm`.
 * @returns {Storage} Mock isolé de stockage clé/valeur.
 */
function makeMemoryStorage() {
    const map = new Map();
    return {
        get length() { return map.size; },
        key(i) { return Array.from(map.keys())[i] ?? null; },
        getItem(k) { return map.has(k) ? map.get(k) : null; },
        setItem(k, v) { map.set(String(k), String(v)); },
        removeItem(k) { map.delete(String(k)); },
        clear() { map.clear(); },
    };
}

/**
 * Évalue `js/quiz-engine.js` dans un bac à sable `node:vm` vierge.
 * @returns {Object} Objet global `QuizEngine` fraîchement instancié.
 */
function loadQuizEngine() {
    const ctx = vm.createContext({
        console,
        Math,
        Array,
        Object,
        Number,
        String,
        Boolean,
        Set,
        Map,
    });
    vm.runInContext(read('js/quiz-engine.js'), ctx);
    return vm.runInContext('QuizEngine', ctx);
}

/**
 * Évalue `js/question-bank.js` dans un bac à sable `node:vm` vierge.
 * @returns {Object} Objet global `QuestionBank` fraîchement instancié.
 */
function loadQuestionBank() {
    const ctx = vm.createContext({
        console,
        Math,
        Array,
        Object,
        Number,
        String,
        Boolean,
        Set,
        Map,
    });
    vm.runInContext(read('js/question-bank.js'), ctx);
    return vm.runInContext('QuestionBank', ctx);
}

test('.htaccess bloque les fichiers sensibles, archives et dossiers internes', () => {
    const htaccess = read('.htaccess');
    assert.match(htaccess, /Options\s+-Indexes/i);
    assert.match(htaccess, /includes\|outils\|sql\|storage\|tests\|docs\|node_modules/i);
    assert.match(htaccess, /creation_tables\\\.txt/i);
    assert.match(htaccess, /backup-avant-php\\\.zip/i);
    assert.match(htaccess, /sql\|sqlite\|db\|zip/i);
    assert.match(htaccess, /X-Content-Type-Options/i);
    assert.match(htaccess, /X-Frame-Options/i);
});

test('.gitignore protège les configurations locales et fichiers sensibles', () => {
    const gitignore = read('.gitignore');
    assert.match(gitignore, /includes\/config\.local\.json/);
    assert.match(gitignore, /includes\/config\.local\.php/);
    assert.match(gitignore, /\.env/);
    assert.match(gitignore, /\.DS_Store/);
    assert.match(gitignore, /\*\.zip/);
});

test('QuizEngine.grade rejette null/undefined lorsque question.correct est absent (anti-triche)', () => {
    const qe = loadQuizEngine();
    assert.equal(qe.grade({ type: 'qcm', q: 'Test', opts: ['A', 'B'], correct: null }, null), false);
    assert.equal(qe.grade({ type: 'qcm', q: 'Test', opts: ['A', 'B'] }, undefined), false);
    assert.equal(qe.grade({ type: 'qcm', q: 'Test', opts: ['A', 'B'], correct: 1 }, 1), true);
    assert.equal(qe.grade({ type: 'qcm', q: 'Test', opts: ['A', 'B'], correct: 1 }, 0), false);

    assert.equal(qe.grade({ type: 'vrai_faux', q: 'Test', correct: null }, null), false);
    assert.equal(qe.grade({ type: 'vrai_faux', q: 'Test' }, undefined), false);
    assert.equal(qe.grade({ type: 'vrai_faux', q: 'Test', correct: true }, true), true);
    assert.equal(qe.grade({ type: 'vrai_faux', q: 'Test', correct: false }, false), true);
    assert.equal(qe.grade({ type: 'vrai_faux', q: 'Test', correct: true }, false), false);
});

test('QuestionBank.extend préserve intactes les questions serverValidated (sans mélanger ni inventer correct=0)', () => {
    const qb = loadQuestionBank();
    const subject = {
        id: 'maths',
        name: 'Mathématiques',
        lessons: [
            {
                type: 'qcm',
                title: 'Question SQL sécurisée',
                q: 'Combien font 6 x 7 ?',
                opts: ['40', '42', '44', '48'],
                correct: null,
                serverValidated: true,
                bankId: 77,
            },
        ],
    };
    const extended = qb.extend(subject, 5, '6eme');
    const first = extended.lessons[0];
    assert.equal(first.serverValidated, true);
    assert.equal(first.bankId, 77);
    assert.equal(first.correct, null);
    assert.deepEqual(first.opts, ['40', '42', '44', '48']);
});

test('data:image/svg+xml est rejeté dans AdminStore, app.js et admin.js', () => {
    const appSrc = ['js/app.js', 'js/pages/home-auth-options.js', 'js/pages/map-page.js', 'js/pages/dashboard-page.js'].map(read).join('\n');
    const adminSrc = read('js/admin.js');
    const storeSrc = read('js/admin-store.js');

    assert.doesNotMatch(appSrc, /data:image\/[^;\n]*svg\\\+xml/i);
    assert.doesNotMatch(adminSrc, /data:image\/[^;\n]*svg\\\+xml/i);
    assert.doesNotMatch(storeSrc, /data:image\/[^;\n]*svg\\\+xml/i);

    const ls = makeMemoryStorage();
    const ctx = vm.createContext({ localStorage: ls, console, Math, Date, JSON, Set, Map, Array, Object, Number, String, Boolean });
    vm.runInContext(storeSrc, ctx);
    const AdminStore = vm.runInContext('AdminStore', ctx);

    const savedSvg = AdminStore.saveShopItem({
        id: 'test-svg-xss',
        name: 'Avatar XSS',
        category: 'avatar',
        cost: 10,
        img: 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIi8+',
    });
    assert.equal(savedSvg.ok, true);
    const items = AdminStore.getShopItems([]);
    const found = items.find(i => i.id === 'test-svg-xss');
    assert.ok(found);
    assert.equal(found.img, '');

    // Vérifie aussi que exportJson masque __SERVER_SECRET__ même avec includeSecrets: true
    AdminStore.saveAiConfig({
        providers: [{ id: 'p1', name: 'Test', type: 'openai_compatible', endpoint: 'https://api.openai.com/v1/chat/completions', apiKey: '__SERVER_SECRET__', enabled: true }],
    });
    const exported = JSON.parse(AdminStore.exportJson({ includeSecrets: true }));
    assert.equal(exported.aiConfig.providers[0].apiKey, '');
});

test('Service Worker ne met jamais en cache les réponses no-store/private ni les pages PHP', () => {
    const sw = read('service-worker.js');
    assert.match(sw, /credentials:\s*'omit'/);
    assert.match(sw, /no-store/);
    assert.match(sw, /private/);
    assert.match(sw, /isDynamicPhpPage|\\\.php\$/i);
    assert.match(sw, /MEDIA_CACHE_NAME/);
    assert.match(sw, /isCacheableResponse\(response,\s*reqUrl\.pathname\)/);
    assert.doesNotMatch(sw, /'credits\.php'/);
});

test('AiProvider en mode serveur PHP valide les réponses sur api/quiz.php et api/ai.php (fail-closed)', async () => {
    const calls = [];
    const fetchMock = async (url, opts) => {
        calls.push({ url, opts, body: JSON.parse(opts.body) });
        if (url.endsWith('quiz.php')) {
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    ok: true,
                    isCorrect: true,
                    explanation: 'Bravo depuis PHP',
                    answerKey: { correct: 1, exp: 'Bravo depuis PHP' },
                }),
            };
        }
        if (url.endsWith('ai.php')) {
            const payload = JSON.parse(opts.body);
            if (payload.action === 'fetch') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        ok: true,
                        questionId: 'ai_deadbeef',
                        providerId: 'srv-1',
                        providerName: 'Gemini Serveur',
                        lesson: {
                            type: 'qcm',
                            title: 'Question IA',
                            q: 'Capitale de la France ?',
                            opts: ['Lyon', 'Paris', 'Marseille', 'Nice'],
                            serverValidated: true,
                            aiQuestionId: 'ai_deadbeef',
                        },
                    }),
                };
            }
            if (payload.action === 'validate') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        ok: true,
                        isCorrect: false,
                        explanation: 'C est Paris !',
                        answerKey: { correct: 1, exp: 'C est Paris !' },
                    }),
                };
            }
        }
        return { ok: false, status: 500, json: async () => ({ ok: false, error: 'boom' }) };
    };

    const win = {
        EDUQUEST_SERVER: { apiBase: 'api/', csrf: 'csrf-tok-123', hasServerAi: true },
        EduSync: { csrf: 'csrf-tok-123' },
    };
    const ctx = vm.createContext({
        window: win,
        globalThis: win,
        fetch: fetchMock,
        AbortController,
        setTimeout,
        clearTimeout,
        console,
        Math,
        Date,
        JSON,
        Set,
        Map,
        Array,
        Object,
        Number,
        String,
        Boolean,
    });
    vm.runInContext(read('js/quiz-engine.js'), ctx);
    vm.runInContext(read('js/ai-provider.js'), ctx);
    const AiProvider = win.AiProvider;
    assert.ok(AiProvider, 'AiProvider chargé');

    assert.equal(AiProvider.isConfigured(), true);

    // 1. fetchQuestion passe par api/ai.php et ne reçoit aucun champ correct
    const fetched = await AiProvider.fetchQuestion('geo', 0, '6eme');
    assert.equal(fetched.source, 'ai');
    assert.equal(fetched.questionId, 'ai_deadbeef');
    assert.equal(fetched.lesson.correct, undefined);
    assert.equal(calls[0].url, 'api/ai.php');
    assert.equal(calls[0].opts.headers['X-CSRF-Token'], 'csrf-tok-123');

    // 2. submitAnswer sur question IA passe par api/ai.php action=validate
    const aiVerdict = await AiProvider.submitAnswer(fetched.questionId, fetched.lesson, 0);
    assert.equal(aiVerdict.isCorrect, false);
    assert.equal(aiVerdict.answerKey.correct, 1);
    assert.equal(calls[1].url, 'api/ai.php');
    assert.equal(calls[1].body.action, 'validate');

    // 3. submitAnswer sur question questions_bank passe par api/quiz.php action=check
    const bankLesson = { type: 'qcm', q: '6x7 ?', opts: ['40', '42'], serverValidated: true, bankId: 42 };
    const bankVerdict = await AiProvider.submitAnswer(null, bankLesson, 1);
    assert.equal(bankVerdict.isCorrect, true);
    assert.equal(bankVerdict.explanation, 'Bravo depuis PHP');
    assert.equal(calls[2].url, 'api/quiz.php');
    assert.equal(calls[2].body.bankId, 42);

    // 4. Fail-closed si quiz.php est indisponible
    ctx.fetch = async () => ({ ok: false, status: 500, json: async () => ({ ok: false }) });
    const failClosed = await AiProvider.submitAnswer(null, bankLesson, 1);
    assert.equal(failClosed.isCorrect, false);
});

test('DB.verifyAdminSession en mode serveur PHP refuse une usurpation localStorage', () => {
    const ls = makeMemoryStorage();
    const ss = makeMemoryStorage();
    const win = {
        localStorage: ls,
        sessionStorage: ss,
        EDUQUEST_SERVER: {
            apiBase: 'api/',
            csrf: 'csrf-test',
            user: { email: 'eleve@eduquest.local', username: 'Eleve', role: 'eleve' },
            state: {},
            generatedAt: Date.now(),
        },
        addEventListener() {},
    };
    const doc = { addEventListener() {}, visibilityState: 'visible' };
    const ctx = vm.createContext({
        window: win,
        document: doc,
        localStorage: ls,
        sessionStorage: ss,
        console,
        Date,
        Math,
        JSON,
        Object,
        Array,
        String,
        Number,
        Boolean,
        Set,
        Map,
        setTimeout,
        clearTimeout,
    });
    vm.runInContext(read('js/server-sync.js'), ctx);
    vm.runInContext(read('js/db.js'), ctx);
    const DB = vm.runInContext('DB', ctx);

    // Tentative de falsification en console : on force role="admin" dans localStorage
    ls.setItem('eduquest_session', JSON.stringify({
        token: 'php-session',
        server: true,
        email: 'eleve@eduquest.local',
        username: 'Eleve',
        role: 'admin',
    }));
    // Tentative de mutation de EduSync.user (doit être un clone)
    const u = win.EduSync.user;
    u.role = 'admin';
    assert.equal(win.EduSync.user.role, 'eleve');

    const check = DB.verifyAdminSession();
    assert.equal(check.ok, false);
    assert.equal(check.reason, 'invalid_account');
});

test('Bugs app.js corrigés : pas de filiereObj non déclaré et garde anti-triche sur .star-choice', () => {
    const appSrc = ['js/app.js', 'js/pages/home-auth-options.js', 'js/pages/map-page.js', 'js/pages/dashboard-page.js'].map(read).join('\n');
    assert.doesNotMatch(appSrc, /const trackSuffix = filiereObj \?/);
    assert.match(appSrc, /let currentFiliereObj = null;/);
    assert.match(appSrc, /carteSubject && Array\.isArray\(carteSubject\.lessons\) && carteSubject\.lessons\[currentModalLevel - 1\]/);
});

test('Règles CSS anti-débordement pour les titres longs présentes sur toutes les pages', () => {
    const styleCss = ['css/style.css', 'css/pages/home-modals.css', 'css/pages/map.css', 'css/pages/dashboard.css', 'css/pages/game-components.css', 'css/pages/responsive-skills.css'].map(read).join('\n');
    const questsCss = read('css/quests.css');
    const adminCss = read('css/admin.css');
    const globalCss = read('css/global.css');
    const creditsPhp = read('credits.php');
    const legalPhp = read('legal.php');

    assert.match(styleCss, /\.map-header h1[\s\S]*?-webkit-line-clamp:\s*2/);
    assert.match(styleCss, /\.dash-subject-card h3[\s\S]*?overflow-wrap:\s*break-word/);
    assert.match(styleCss, /\.dash-hud-title-badge[\s\S]*?max-width:\s*min\(260px,\s*100%\)/);
    assert.match(styleCss, /\.dash-shop-title-preview[\s\S]*?max-width:\s*100%/);
    assert.match(styleCss, /\.dash-user-greeting-text[\s\S]*?text-overflow:\s*ellipsis/);
    assert.match(styleCss, /@media \(max-width: 1280px\) and \(min-width: 681px\)/);

    assert.match(questsCss, /\.quest-title[\s\S]*?overflow-wrap:\s*break-word/);
    assert.match(adminCss, /\.adm-subject-item \.name[\s\S]*?overflow-wrap:\s*break-word/);
    assert.match(globalCss, /overflow-x:\s*clip/);
    assert.match(creditsPhp, /\.creator-name[\s\S]*?overflow-wrap:\s*break-word/);
    assert.match(legalPhp, /\.legal-card h2[\s\S]*?overflow-wrap:\s*break-word/);
});
