/* =============================================================================
   TESTS/PROJECT-INTEGRITY.TEST.JS — EDUQUEST v3.3.0
   Suite maîtresse d'intégrité globale : source de vérité fiable sur l'état
   réel du projet (SQL, PHP, JS, panneau admin, sécurité, PWA et assets).

   CONTRÔLES AUTOMATISÉS :
   1. Parité 1-à-1 des 29 tables canoniques entre sql/schema.sql, includes/db.php
      (`eq_db_health`) et outils/diagnostic.php ; absence de tables/vues mortes
      (`sessions_persistantes`, `lecons_manuelles`, vues inutilisées) et du
      doublon `creation_tables.txt`.
   2. Sécurité du cookie persistant HMAC-SHA256 stateless (`EDUQUEST_REM`) :
      clé serveur `remember_secret` jamais exposée dans `state.php`, vérification
      `hash_equals`, rejet des comptes suspendus et isolation du panneau admin.
   3. Intégrité statique du panneau admin : chaque appel `ADM.<methode>(` et
      chaque `ADM.tab('<id>')` dans `js/admin.js` et `js/admin/*.js` cible une
      méthode / un onglet réellement défini.
   4. Non-régression ergonomie admin : centrage automatique de la rubrique active
      dans la barre latérale (`centerActiveSidebarItem`) et protection complète
      anti-autofill gestionnaire de mots de passe sur tous les champs de recherche.
   5. Intégrité de l'ensemble des fichiers JS (`node --check`), PHP (`php -l` si
      disponible), JSON (`package.json`, `manifest.webmanifest`), routes `api/*.php`,
      protections `.htaccess` et pré-cache `service-worker.js`.

   EXÉCUTION : node --test tests/project-integrity.test.js
   ============================================================================= */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function walkFiles(dir, ext, out = []) {
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            walkFiles(full, ext, out);
        } else if (entry.isFile() && entry.name.endsWith(ext)) {
            out.push(full);
        }
    }
    return out;
}

function extractPhpStringArray(source, varName) {
    const startIdx = source.indexOf(`$${varName} = [`);
    assert.ok(startIdx !== -1, `Tableau PHP $${varName} introuvable`);
    const endIdx = source.indexOf('];', startIdx);
    assert.ok(endIdx !== -1, `Fin du tableau PHP $${varName} introuvable`);
    const block = source.slice(startIdx, endIdx);
    return [...block.matchAll(/'([a-z0-9_]+)'/g)].map(m => m[1]);
}

test('SQL : parité stricte entre sql/schema.sql, includes/db.php et outils/diagnostic.php (aucune table/vue morte)', () => {
    const schema = read('sql/schema.sql');
    const dbPhp = read('includes/db.php');
    const diagPhp = read('outils/diagnostic.php');
    const migratePhp = read('outils/migrate.php');

    // Extraction automatique des tables canoniques depuis sql/schema.sql
    const schemaTables = [...schema.matchAll(/CREATE TABLE IF NOT EXISTS\s+`?([a-z0-9_]+)`?/gi)].map(m => m[1]);
    assert.equal(schemaTables.length, 32, `sql/schema.sql doit définir exactement 32 tables actives (dont classes_invitations, lot 4, sessions_appareils, lot 5, et csp_rapports, lot 8) (trouvé : ${schemaTables.length})`);
    assert.equal(new Set(schemaTables).size, schemaTables.length, 'Aucune table ne doit être dupliquée dans sql/schema.sql');

    // Aucune vue SQL inutilisée ni table obsolète
    assert.doesNotMatch(schema, /CREATE\s+(?:OR\s+REPLACE\s+)?VIEW/i, 'Aucune vue SQL inutilisée ne doit subsister dans sql/schema.sql');
    for (const obsolete of ['sessions_persistantes', 'lecons_manuelles']) {
        assert.ok(!schemaTables.includes(obsolete), `Table obsolète ${obsolete} encore présente dans sql/schema.sql`);
    }
    assert.equal(fs.existsSync(path.join(ROOT, 'creation_tables.txt')), false, 'Le doublon creation_tables.txt ne doit plus exister');

    // Parité exacte avec eq_db_health() et outils/diagnostic.php
    const healthTables = extractPhpStringArray(dbPhp, 'expected');
    const diagTables = extractPhpStringArray(diagPhp, 'site');

    assert.deepEqual([...healthTables].sort(), [...schemaTables].sort(), 'includes/db.php ($expected) doit correspondre exactement à sql/schema.sql');
    assert.deepEqual([...diagTables].sort(), [...schemaTables].sort(), 'outils/diagnostic.php ($site) doit correspondre exactement à sql/schema.sql');

    // Nettoyage automatique sûr dans outils/migrate.php
    assert.match(migratePhp, /DROP TABLE IF EXISTS `sessions_persistantes`/);
    assert.match(migratePhp, /DROP TABLE IF EXISTS `lecons_manuelles`/);
    assert.match(migratePhp, /DROP VIEW IF EXISTS/);
});

test('Sessions persistantes HMAC stateless : sécurité, révocation et secret jamais exposé', () => {
    const boot = read('includes/bootstrap.php');
    const state = read('includes/state.php');
    const members = read('api/members.php');

    assert.doesNotMatch(boot, /sessions_persistantes/, 'includes/bootstrap.php ne doit plus utiliser sessions_persistantes');
    assert.doesNotMatch(members, /sessions_persistantes/, 'api/members.php ne doit plus référencer sessions_persistantes');

    const restoreIdx = boot.indexOf('function eq_try_restore_remember_session(');
    const currentIdx = boot.indexOf('function eq_current_user(');
    assert.ok(restoreIdx !== -1 && currentIdx > restoreIdx, 'eq_try_restore_remember_session introuvable');
    const restoreFn = boot.slice(restoreIdx, currentIdx);

    assert.match(restoreFn, /hash_hmac\('sha256'/);
    assert.match(restoreFn, /hash_equals\(/);
    assert.match(restoreFn, /'suspendu'/);
    assert.match(restoreFn, /unset\(\$_SESSION\['admin_panel_ok'\]/);
    assert.doesNotMatch(state, /remember_secret/, 'La clé serveur remember_secret ne doit jamais être lue/exposée par includes/state.php');
});

test('Panneau admin : chaque appel ADM.<methode>() et ADM.tab() cible une méthode et un onglet existants', () => {
    const adminJs = read('js/admin.js');
    const admBlockStart = adminJs.indexOf('const ADM = {');
    const admBlockEnd = adminJs.indexOf('window.ADM =', admBlockStart);
    assert.ok(admBlockStart !== -1 && admBlockEnd > admBlockStart, 'Bloc const ADM = { ... } introuvable dans js/admin.js');

    const admBlock = adminJs.slice(admBlockStart, admBlockEnd);
    const definedMethods = new Set(
        [...admBlock.matchAll(/^\s{8}(?:async\s+)?([a-zA-Z0-9_]+)\s*\(/gm)].map(m => m[1])
    );
    assert.ok(definedMethods.size >= 40, `Trop peu de méthodes ADM extraites (${definedMethods.size})`);

    const tabsStart = adminJs.indexOf('const TABS = [');
    const tabsEnd = adminJs.indexOf('const NAV_GROUPS', tabsStart);
    assert.ok(tabsStart !== -1 && tabsEnd > tabsStart, 'Tableau TABS introuvable dans js/admin.js');
    const validTabs = new Set(
        [...adminJs.slice(tabsStart, tabsEnd).matchAll(/\{\s*id:\s*'([a-z0-9_]+)'/g)].map(m => m[1])
    );
    assert.ok(validTabs.size >= 12, `Trop peu d'onglets TABS extraits (${validTabs.size})`);

    const adminFiles = [
        path.join(ROOT, 'js', 'admin.js'),
        ...walkFiles(path.join(ROOT, 'js', 'admin'), '.js'),
    ];

    const missingMethods = [];
    const invalidTabs = [];
    for (const file of adminFiles) {
        const src = fs.readFileSync(file, 'utf8');
        const relPath = path.relative(ROOT, file).replace(/\\/g, '/');
        for (const m of src.matchAll(/\bADM\.([a-zA-Z0-9_]+)\s*\(/g)) {
            if (!definedMethods.has(m[1])) {
                missingMethods.push(`${relPath}: ADM.${m[1]}()`);
            }
        }
        for (const m of src.matchAll(/\bADM\.tab\(\s*'([a-z0-9_]+)'\s*\)/g)) {
            if (!validTabs.has(m[1])) {
                invalidTabs.push(`${relPath}: ADM.tab('${m[1]}')`);
            }
        }
    }

    assert.deepEqual(missingMethods, [], `Appels ADM.* inexistants : ${missingMethods.join(', ')}`);
    assert.deepEqual(invalidTabs, [], `Appels ADM.tab() vers des onglets inexistants : ${invalidTabs.join(', ')}`);
});

test('Panneau admin : centrage automatique de la barre latérale et anti-autofill sur tous les champs de recherche', () => {
    const adminJs = read('js/admin.js');
    const qPanel = read('js/admin/questions-panel.js');
    const logsPanel = read('js/admin/logs-panel.js');
    const memberModal = read('js/admin/member-data-modal.js');

    // 1. Centrage automatique de la rubrique active dans #admSidebarNav
    assert.match(adminJs, /function centerActiveSidebarItem\(\)/, 'centerActiveSidebarItem() doit exister');
    const centerCalls = (adminJs.match(/centerActiveSidebarItem\(\)/g) || []).length;
    assert.ok(centerCalls >= 4, `centerActiveSidebarItem() doit être appelé au rendu, au toggle mobile et au filtre (${centerCalls} trouvé(s))`);

    // 2. Tous les champs de recherche/filtre doivent être typés type="search" et bloqués contre les gestionnaires de mots de passe
    const searchChecks = [
        { file: 'js/admin.js', src: adminJs, id: 'admNavSearch', requireReadonly: true },
        { file: 'js/admin.js', src: adminJs, id: 'admSubjectSearch', requireReadonly: false },
        { file: 'js/admin/questions-panel.js', src: qPanel, id: 'admQFiltSearch', requireReadonly: true },
        { file: 'js/admin/logs-panel.js', src: logsPanel, id: 'admLogIp', requireReadonly: true },
        { file: 'js/admin/logs-panel.js', src: logsPanel, id: 'admLogEmail', requireReadonly: true },
        { file: 'js/admin/logs-panel.js', src: logsPanel, id: 'admLogQ', requireReadonly: true },
        { file: 'js/admin/logs-panel.js', src: logsPanel, id: 'admAudActeur', requireReadonly: true },
        { file: 'js/admin/logs-panel.js', src: logsPanel, id: 'admAudAction', requireReadonly: true },
        { file: 'js/admin/logs-panel.js', src: logsPanel, id: 'admAudQ', requireReadonly: true },
        { file: 'js/admin/member-data-modal.js', src: memberModal, id: 'admMdSubSearch', requireReadonly: false },
        { file: 'js/admin/member-data-modal.js', src: memberModal, id: 'admMdBadgeSearch', requireReadonly: false },
        { file: 'js/admin/member-data-modal.js', src: memberModal, id: 'admMdShopSearch', requireReadonly: false },
    ];

    for (const { file, src, id, requireReadonly } of searchChecks) {
        const tagMatch = src.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`, 's'));
        assert.ok(tagMatch, `Champ <input id="${id}"> introuvable dans ${file}`);
        const tag = tagMatch[0];
        assert.match(tag, /type="search"/, `${id} (${file}) doit avoir type="search"`);
        assert.match(tag, /autocomplete="off"/, `${id} (${file}) doit avoir autocomplete="off"`);
        assert.match(tag, /data-lpignore="true"/, `${id} (${file}) doit bloquer LastPass/gestionnaires`);
        assert.match(tag, /data-1p-ignore="true"/, `${id} (${file}) doit bloquer 1Password`);
        assert.match(tag, /data-bwignore="true"/, `${id} (${file}) doit bloquer Bitwarden`);
        if (requireReadonly) {
            assert.match(tag, /readonly\s+onfocus="this\.removeAttribute\('readonly'\)"/, `${id} (${file}) doit utiliser readonly levé au focus contre l'autofill agressif`);
        }
    }

    // 3. Le champ code portail ne doit pas inciter le navigateur à remplir le champ précédent comme e-mail
    const gateTagMatch = adminJs.match(/<input[^>]*id="admGateCode"[^>]*>/s);
    assert.ok(gateTagMatch, 'Champ #admGateCode introuvable');
    assert.match(gateTagMatch[0], /autocomplete="new-password"/, '#admGateCode doit utiliser autocomplete="new-password"');
});

test('API PHP, protections .htaccess, assets PWA et JSON du projet sont complets et valides', () => {
    // 1. Toutes les routes API suivent le contrat strict
    const apiFiles = walkFiles(path.join(ROOT, 'api'), '.php');
    assert.ok(apiFiles.length >= 12, 'Routes API manquantes');
    for (const file of apiFiles) {
        const src = fs.readFileSync(file, 'utf8');
        const relPath = path.relative(ROOT, file).replace(/\\/g, '/');
        assert.match(src, /declare\s*\(\s*strict_types\s*=\s*1\s*\)\s*;/, `${relPath} doit déclarer strict_types=1`);
        assert.match(src, /bootstrap\.php/, `${relPath} doit charger includes/bootstrap.php`);
        assert.doesNotMatch(src, /\b(var_dump|print_r)\s*\(/, `${relPath} ne doit contenir aucun appel de debug`);
    }

    // 2. Dossiers internes protégés par .htaccess
    for (const dir of ['includes', 'sql', 'outils', 'storage', 'tests']) {
        assert.ok(fs.existsSync(path.join(ROOT, dir, '.htaccess')), `${dir}/.htaccess manquant`);
    }

    // 3. Tous les fichiers pré-cachés par service-worker.js existent sur disque
    const sw = read('service-worker.js');
    const swAssets = [...sw.matchAll(/'([^']+\.(?:js|css|svg|png|jpg|jpeg|webp|woff2|webmanifest))'/g)].map(m => m[1]);
    assert.ok(swAssets.length > 0, 'Liste pré-cache service-worker.js vide');
    for (const asset of swAssets) {
        const clean = asset.replace(/^\.\//, '').split('?')[0];
        if (!clean || clean.startsWith('http')) continue;
        assert.ok(fs.existsSync(path.join(ROOT, clean)), `Asset pré-caché manquant dans service-worker.js : ${clean}`);
    }

    // 4. package.json & manifest.webmanifest valides et script check-project branché
    const pkg = JSON.parse(read('package.json'));
    const manifest = JSON.parse(read('manifest.webmanifest'));
    assert.ok(pkg.scripts && pkg.scripts.check && pkg.scripts.check.includes('check-project.js'), 'package.json doit utiliser tests/check-project.js');
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length > 0, 'manifest.webmanifest doit déclarer des icônes');
});

test('Vérification syntaxique exhaustive (100 % des fichiers JS + PHP si disponible)', () => {
    const jsFiles = [
        ...walkFiles(path.join(ROOT, 'js'), '.js'),
        ...walkFiles(path.join(ROOT, 'outils'), '.js'),
        path.join(ROOT, 'service-worker.js'),
    ];
    for (const file of jsFiles) {
        const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
        assert.equal(res.status, 0, `Erreur syntaxique JS dans ${path.relative(ROOT, file)}: ${res.stderr}`);
    }

    const phpProbe = spawnSync('php', ['-v'], { encoding: 'utf8' });
    if (!phpProbe.error && phpProbe.status === 0) {
        const phpFiles = [
            ...fs.readdirSync(ROOT).filter(f => f.endsWith('.php')).map(f => path.join(ROOT, f)),
            ...walkFiles(path.join(ROOT, 'api'), '.php'),
            ...walkFiles(path.join(ROOT, 'includes'), '.php'),
            ...walkFiles(path.join(ROOT, 'outils'), '.php'),
        ];
        for (const file of phpFiles) {
            const res = spawnSync('php', ['-l', file], { encoding: 'utf8' });
            assert.equal(res.status, 0, `Erreur syntaxique PHP dans ${path.relative(ROOT, file)}: ${res.stderr || res.stdout}`);
        }
    }
});
