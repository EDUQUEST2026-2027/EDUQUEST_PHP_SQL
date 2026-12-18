/* =============================================================================
   TESTS/PHP-SQL-AUDIT.TEST.JS — EDUQUEST v3.4.0
   Audit automatisé PHP 8.2+, SQL strict MariaDB 10.4.32, sécurité API & contrats JS-PHP :
   1. Contrôle syntaxique `php -l` sur tous les fichiers PHP + parité statique SQL <-> PHP.
   2. Tests unitaires PHP CLI déterministes (sans BDD, error_reporting(E_ALL) strict).
   3. Tests d'intégration réels contre MariaDB 10.4.32 en mode strict
      (STRICT_TRANS_TABLES,STRICT_ALL_TABLES,ONLY_FULL_GROUP_BY) et serveur HTTP PHP.
   4. Contrats JS-PHP (`js/admin/questions-panel.js` & `index.php`).

   EXÉCUTION : node --test tests/php-sql-audit.test.js
   ============================================================================= */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const vm = require('node:vm');
const { spawn, execFileSync, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function resolvePhpBin() {
    const xamppPhp = 'C:\\xampp\\php\\php.exe';
    if (process.platform === 'win32' && fs.existsSync(xamppPhp)) {
        return xamppPhp;
    }
    return 'php';
}

function resolveMariaDbBins() {
    if (process.platform === 'win32') {
        const binDir = 'C:\\xampp\\mysql\\bin';
        const mysqld = path.join(binDir, 'mysqld.exe');
        const mysql = path.join(binDir, 'mysql.exe');
        const installDb = path.join(binDir, 'mysql_install_db.exe');
        const mysqladmin = path.join(binDir, 'mysqladmin.exe');
        if ([mysqld, mysql, installDb, mysqladmin].every(p => fs.existsSync(p))) {
            return { mysqld, mysql, installDb, mysqladmin };
        }
    }
    return null;
}

const PHP_BIN = resolvePhpBin();
const MARIA_BINS = resolveMariaDbBins();

function collectPhpFiles(dir = ROOT, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            collectPhpFiles(full, out);
        } else if (entry.name.endsWith('.php')) {
            out.push(full);
        }
    }
    return out.sort();
}

function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = addr && typeof addr === 'object' ? addr.port : 0;
            srv.close(() => resolve(port));
        });
    });
}

function killProcTree(proc) {
    if (!proc || !proc.pid) return;
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    try { proc.kill(); } catch (_) {}
    if (process.platform === 'win32') {
        try { spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', timeout: 3000 }); } catch (_) {}
    }
}

async function waitForExit(proc, timeoutMs = 4000) {
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
    await new Promise((resolve) => {
        const timer = setTimeout(resolve, timeoutMs);
        proc.once('exit', () => {
            clearTimeout(timer);
            resolve();
        });
    });
}

async function waitForPort(port, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const ok = await new Promise((resolve) => {
            const sock = net.connect({ host: '127.0.0.1', port }, () => {
                sock.destroy();
                resolve(true);
            });
            sock.on('error', () => {
                sock.destroy();
                resolve(false);
            });
        });
        if (ok) return;
        await new Promise(r => setTimeout(r, 150));
    }
    throw new Error(`Port 127.0.0.1:${port} non prêt après ${timeoutMs}ms`);
}

function runPhpScript(phpBody, envOverrides = {}) {
    const prelude = `
error_reporting(E_ALL);
set_error_handler(static function (int $severity, string $message, string $file, int $line): bool {
    if (!(error_reporting() & $severity)) {
        return false;
    }
    throw new ErrorException($message, 0, $severity, $file, $line);
});
`;
    const tmpFile = path.join(os.tmpdir(), `eq-php-unit-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.php`);
    fs.writeFileSync(tmpFile, `<?php\ndeclare(strict_types=1);\n${prelude}\n${phpBody}\n`, 'utf8');
    try {
        const res = spawnSync(PHP_BIN, ['-d', 'display_errors=1', '-d', 'error_reporting=E_ALL', tmpFile], {
            cwd: ROOT,
            env: { ...process.env, ...envOverrides },
            encoding: 'utf8',
            timeout: 20000,
        });
        return res;
    } finally {
        try { fs.unlinkSync(tmpFile); } catch (_) {}
    }
}

class HttpJar {
    constructor(baseUrl) {
        this.baseUrl = baseUrl;
        this.cookies = new Map();
    }

    _cookieHeader() {
        return Array.from(this.cookies.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
    }

    _storeCookies(headers) {
        const rawList = typeof headers.getSetCookie === 'function'
            ? headers.getSetCookie()
            : (headers.get('set-cookie') ? [headers.get('set-cookie')] : []);
        for (const raw of rawList) {
            const first = String(raw).split(';')[0];
            const eqIdx = first.indexOf('=');
            if (eqIdx > 0) {
                const name = first.slice(0, eqIdx).trim();
                const val = first.slice(eqIdx + 1).trim();
                if (val === 'deleted' || val === '') {
                    this.cookies.delete(name);
                } else {
                    this.cookies.set(name, val);
                }
            }
        }
    }

    async request(relPath, opts = {}) {
        const headers = { ...(opts.headers || {}) };
        const ck = this._cookieHeader();
        if (ck) headers['Cookie'] = ck;
        const res = await fetch(`${this.baseUrl}/${relPath}`, {
            method: opts.method || 'GET',
            headers,
            body: opts.body,
            redirect: 'manual',
        });
        this._storeCookies(res.headers);
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch (_) {}
        return { status: res.status, headers: res.headers, text, json };
    }

    async bootstrapSession() {
        const res = await this.request('index.php');
        assert.equal(res.status, 200, 'index.php doit répondre 200');
        // Lot 8 (V-14) : l'état est un bloc JSON non exécuté lu par js/core/server-bridge.js
        const m = res.text.match(/<script type="application\/json" id="eq-server-bridge">([\s\S]*?)<\/script>/);
        assert.ok(m, 'EDUQUEST_SERVER doit être présent dans index.php');
        const srv = JSON.parse(m[1]);
        this.csrf = srv.csrf;
        return srv;
    }

    async postJson(relPath, payload, customHeaders = {}) {
        const headers = {
            'Content-Type': 'application/json',
            ...customHeaders,
        };
        if (this.csrf && !('X-CSRF-Token' in headers)) {
            headers['X-CSRF-Token'] = this.csrf;
        }
        const res = await this.request(relPath, {
            method: 'POST',
            headers,
            body: JSON.stringify(payload),
        });
        if (res.json && typeof res.json.csrf === 'string' && res.json.csrf) {
            this.csrf = res.json.csrf;
        }
        return res;
    }
}

/* =============================================================================
   1. CONTRÔLE SYNTAXIQUE PHP & PARITÉ STATIQUE SQL <-> PHP
   ============================================================================= */

test.describe('Audit statique PHP & SQL (php -l et parité schéma)', () => {
    test('Tous les fichiers PHP du dépôt passent php -l sans erreur ni warning', () => {
        const phpFiles = collectPhpFiles();
        assert.ok(phpFiles.length >= 34, `Au moins 34 fichiers PHP attendus, trouvé ${phpFiles.length}`);
        for (const file of phpFiles) {
            const res = spawnSync(PHP_BIN, ['-l', file], { encoding: 'utf8' });
            assert.equal(res.status, 0, `php -l a échoué sur ${path.relative(ROOT, file)}:\n${res.stdout}\n${res.stderr}`);
            assert.doesNotMatch(`${res.stdout}\n${res.stderr}`, /PHP (Warning|Notice|Deprecated|Fatal|Parse)/i);
        }
    });

    test('sql/schema.sql définit exactement 32 tables, 0 vue, et les requêtes PHP correspondent au schéma', () => {
        const sql = read('sql/schema.sql');
        assert.equal((sql.match(/CREATE\s+(?:OR\s+REPLACE\s+)?VIEW/gi) || []).length, 0, 'Aucune vue SQL ne doit exister');

        const schemaTables = {};
        const createRe = /CREATE TABLE IF NOT EXISTS\s+`?([a-zA-Z0-9_]+)`?\s*\(([\s\S]*?)\)\s*ENGINE=/g;
        let m;
        while ((m = createRe.exec(sql)) !== null) {
            const cols = new Set();
            for (const line of m[2].split(/\r?\n/)) {
                const t = line.trim();
                if (!t || t.startsWith('--') || /^(PRIMARY|UNIQUE|INDEX|KEY|CONSTRAINT|FOREIGN)\b/i.test(t)) continue;
                const cm = t.match(/^`?([a-zA-Z0-9_]+)`?\s+[A-Z]/i);
                if (cm) cols.add(cm[1].toLowerCase());
            }
            schemaTables[m[1].toLowerCase()] = cols;
        }
        assert.equal(Object.keys(schemaTables).length, 32, 'sql/schema.sql doit définir exactement 32 tables (dont classes_invitations, lot 4, sessions_appareils, lot 5, et csp_rapports, lot 8)');

        const optionalN8n = new Set(['profils', 'questions_historique']);
        const systemTables = new Set(['information_schema', 'tables', 'columns', 'dual']);
        const badTables = [];
        const badCols = [];

        for (const file of collectPhpFiles()) {
            const rel = path.relative(ROOT, file).replace(/\\/g, '/');
            const txt = fs.readFileSync(file, 'utf8');

            const callRe = /(?:eq_query|->prepare|->query|->exec)\(\s*(['"])([\s\S]*?)\1/g;
            while ((m = callRe.exec(txt)) !== null) {
                const q = m[2].split(/ON\s+DUPLICATE\s+KEY\s+UPDATE/i)[0];
                const tRe = /\b(?:FROM|JOIN|INSERT\s+(?:IGNORE\s+)?INTO|UPDATE)\s+`?([a-zA-Z_][a-zA-Z0-9_]*)`?/gi;
                let tm;
                while ((tm = tRe.exec(q)) !== null) {
                    const t = tm[1].toLowerCase();
                    if (rel === 'outils/migrate.php' && t === 'lecons_manuelles') continue;
                    if (!schemaTables[t] && !optionalN8n.has(t) && !systemTables.has(t)) {
                        badTables.push(`${rel}:${t}`);
                    }
                }
                const insRe = /\bINSERT\s+(?:IGNORE\s+)?INTO\s+`?([a-zA-Z_][a-zA-Z0-9_]*)`?\s*\(([^)]+)\)/gi;
                while ((tm = insRe.exec(q)) !== null) {
                    const t = tm[1].toLowerCase();
                    if (!schemaTables[t]) continue;
                    for (const rawCol of tm[2].split(',')) {
                        const c = rawCol.trim().replace(/`/g, '').toLowerCase();
                        if (c && !schemaTables[t].has(c)) {
                            badCols.push(`${rel}:${t}.${c}`);
                        }
                    }
                }
            }

            const fnRe = /(?:eq_table_exists|eq_upsert|eq_column_exists)\(\s*['"]([a-zA-Z0-9_]+)['"]/g;
            while ((m = fnRe.exec(txt)) !== null) {
                const t = m[1].toLowerCase();
                if (rel === 'outils/migrate.php' && t === 'lecons_manuelles') continue;
                if (!schemaTables[t] && !optionalN8n.has(t) && !systemTables.has(t)) {
                    badTables.push(`${rel}:${t}`);
                }
            }

            const colCheckRe = /eq_column_exists\(\s*['"]([a-zA-Z0-9_]+)['"]\s*,\s*['"]([a-zA-Z0-9_]+)['"]\s*\)/g;
            while ((m = colCheckRe.exec(txt)) !== null) {
                const t = m[1].toLowerCase();
                const c = m[2].toLowerCase();
                if (schemaTables[t] && !schemaTables[t].has(c)) {
                    badCols.push(`${rel}:${t}.${c}`);
                }
            }
        }

        assert.deepEqual(badTables, [], 'Tables référencées par PHP inconnues de sql/schema.sql');
        assert.deepEqual(badCols, [], 'Colonnes référencées par PHP absentes de sql/schema.sql');
    });
});

/* =============================================================================
   2. TESTS UNITAIRES PHP CLI (SANS BDD, E_ALL STRICT)
   ============================================================================= */

test.describe('Tests unitaires PHP CLI (sans base de données)', () => {
    test('eq_csv_cell() neutralise toutes les formules et contournements par espaces initiaux', () => {
        const res = runPhpScript(`
            require ${JSON.stringify(path.join(ROOT, 'includes', 'bootstrap.php'))};
            $cases = [
                ['=SUM(A1:A2)', '"\\'=SUM(A1:A2)"'],
                ['+1+1', '"\\'+1+1"'],
                ['-2+3', '"\\'-2+3"'],
                ['@cmd', '"\\'@cmd"'],
                ["\\t=1", '"\\'' . chr(9) . '=1"'],
                ["\\n=1", '"\\'' . chr(10) . '=1"'],
                ['|calc', '"\\'|calc"'],
                ['%20', '"\\'%20"'],
                [' =cmd', '"\\' =cmd"'],
                ["  \\t+cmd", '"\\'  ' . chr(9) . '+cmd"'],
                ["\\r\\n-1", '"\\'' . chr(10) . '-1"'],
                ['Bonjour "Alice"', '"Bonjour ""Alice"""'],
                ['', '""'],
                [null, '""'],
                [42, '"42"'],
            ];
            foreach ($cases as [$in, $exp]) {
                $got = eq_csv_cell($in);
                if ($got !== $exp) {
                    fwrite(STDERR, "Mismatch: got=$got exp=$exp\\n");
                    exit(2);
                }
            }
            echo "OK";
        `);
        assert.equal(res.status, 0, res.stderr || res.stdout);
        assert.equal(res.stdout.trim(), 'OK');
    });

    test('eq_n8n_auth_headers() ignore "***" et "__SERVER_SECRET__" et formate correctement les vrais jetons', () => {
        const res = runPhpScript(`
            require ${JSON.stringify(path.join(ROOT, 'includes', 'n8n-client.php'))};
            if (eq_n8n_auth_headers(['authToken' => '***']) !== []) exit(2);
            if (eq_n8n_auth_headers(['apiKey' => '***']) !== []) exit(3);
            if (eq_n8n_auth_headers(['authToken' => '__SERVER_SECRET__']) !== []) exit(4);
            if (eq_n8n_auth_headers([
                'endpoint' => 'https://n8n.example.com/hook',
                'authToken' => '',
            ], [
                'generateWebhookUrl' => 'https://n8n.example.com/hook',
                'n8nAuthToken' => '***',
            ]) !== []) exit(5);
            if (eq_n8n_auth_headers(['authToken' => 'secret-tok', 'authHeader' => 'X-N8N-Token']) !== ['X-N8N-Token: secret-tok']) exit(6);
            if (eq_n8n_auth_headers(['apiKey' => 'sk-123', 'authHeader' => 'Authorization']) !== ['Authorization: Bearer sk-123']) exit(7);
            echo "OK";
        `);
        assert.equal(res.status, 0, res.stderr || res.stdout);
        assert.equal(res.stdout.trim(), 'OK');
    });

    test('eq_input() rejette un corps JSON malformé en HTTP 400 lorsque Content-Type est application/json', async () => {
        const tmpRouter = path.join(os.tmpdir(), `eq-json-test-${process.pid}-${Date.now()}.php`);
        fs.writeFileSync(tmpRouter, `<?php
declare(strict_types=1);
error_reporting(E_ALL);
require ${JSON.stringify(path.join(ROOT, 'includes', 'bootstrap.php'))};
$in = eq_input();
eq_json(['ok' => true, 'in' => $in]);
`, 'utf8');
        const port = await getFreePort();
        const srv = spawn(PHP_BIN, ['-S', `127.0.0.1:${port}`, tmpRouter], {
            cwd: ROOT,
            stdio: 'ignore',
        });
        srv.unref();
        try {
            await waitForPort(port, 8000);
            const resp = await fetch(`http://127.0.0.1:${port}/test`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '{"broken": ',
            });
            assert.equal(resp.status, 400);
            const data = await resp.json();
            assert.equal(data.ok, false);
            assert.match(data.error, /JSON invalide/i);
        } finally {
            killProcTree(srv);
            await waitForExit(srv, 2000);
            try { fs.unlinkSync(tmpRouter); } catch (_) {}
        }
    });
});

/* =============================================================================
   3. TESTS D'INTÉGRATION MARIADB 10.4.32 STRICT MODE + ENDPOINTS PHP
   ============================================================================= */

test.describe('Intégration MariaDB 10.4.32 strict mode (ONLY_FULL_GROUP_BY) & endpoints PHP', {
    skip: MARIA_BINS ? false : 'Binaires MariaDB (C:\\xampp\\mysql\\bin) absents sur cet environnement',
}, () => {
    let tmpDir = '';
    let dataDir = '';
    let phpErrLog = '';
    let dbPort = 0;
    let httpPort = 0;
    let mysqldProc = null;
    let phpProc = null;
    let dbEnv = {};
    let baseUrl = '';
    let seeded = {};

    test.before(async () => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eduquest-db-audit-'));
        dataDir = path.join(tmpDir, 'data');
        phpErrLog = path.join(tmpDir, 'php-errors.log');
        dbPort = await getFreePort();
        httpPort = await getFreePort();
        baseUrl = `http://127.0.0.1:${httpPort}`;

        // 1. Initialisation d'un datadir MariaDB isolé sous os.tmpdir()
        execFileSync(MARIA_BINS.installDb, [`--datadir=${dataDir}`, '--silent'], {
            encoding: 'utf8',
            timeout: 30000,
        });

        // 2. Démarrage de mysqld.exe en mode strict + ONLY_FULL_GROUP_BY
        mysqldProc = spawn(MARIA_BINS.mysqld, [
            '--no-defaults',
            `--datadir=${dataDir}`,
            `--port=${dbPort}`,
            '--bind-address=127.0.0.1',
            '--sql-mode=STRICT_TRANS_TABLES,STRICT_ALL_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_AUTO_CREATE_USER,NO_ENGINE_SUBSTITUTION,ONLY_FULL_GROUP_BY',
            '--console',
        ], {
            stdio: 'ignore',
        });
        mysqldProc.unref();
        await waitForPort(dbPort, 20000);

        // 3. Création de la base de test et import de sql/schema.sql en mode strict
        execFileSync(MARIA_BINS.mysql, [
            '-h', '127.0.0.1',
            '-P', String(dbPort),
            '-u', 'root',
            '-e', 'CREATE DATABASE eduquest_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;',
        ], { encoding: 'utf8', timeout: 15000 });

        const schemaSql = read('sql/schema.sql');
        execFileSync(MARIA_BINS.mysql, [
            '-h', '127.0.0.1',
            '-P', String(dbPort),
            '-u', 'root',
            '--default-character-set=utf8mb4',
            'eduquest_test',
        ], { input: schemaSql, encoding: 'utf8', timeout: 30000 });

        dbEnv = {
            EDUQUEST_DB_HOST: '127.0.0.1',
            EDUQUEST_DB_PORT: String(dbPort),
            EDUQUEST_DB_NAME: 'eduquest_test',
            EDUQUEST_DB_USER: 'root',
            EDUQUEST_DB_PASS: '',
            EDUQUEST_DEBUG: '0',
        };

        // 4. Vérification des comptes de test (admin, enseignant, 2 élèves) + seeds
        const seedRes = runPhpScript(`
            require ${JSON.stringify(path.join(ROOT, 'includes', 'bootstrap.php'))};
            $mode = (string)eq_query('SELECT @@SESSION.sql_mode')->fetchColumn();
            if (!str_contains($mode, 'ONLY_FULL_GROUP_BY') || !str_contains($mode, 'STRICT_ALL_TABLES')) {
                fwrite(STDERR, "Mode strict absent: $mode\\n");
                exit(2);
            }
            $counts = [
                'tables' => count(eq_pdo()->query('SHOW TABLES')->fetchAll(PDO::FETCH_COLUMN)),
                'configuration_ia' => (int)eq_query('SELECT COUNT(*) FROM configuration_ia')->fetchColumn(),
                'configuration_site' => (int)eq_query('SELECT COUNT(*) FROM configuration_site')->fetchColumn(),
                'filieres_config' => (int)eq_query('SELECT COUNT(*) FROM filieres_config')->fetchColumn(),
                'matieres_config' => (int)eq_query('SELECT COUNT(*) FROM matieres_config')->fetchColumn(),
                'niveaux_config' => (int)eq_query('SELECT COUNT(*) FROM niveaux_config')->fetchColumn(),
            ];
            $now = eq_now();
            $users = [
                ['admin@eduquest.test', 'AdminTest', password_hash('AdminPass123!', PASSWORD_DEFAULT), 'admin', 'terminale', 'generale', 100, 100],
                ['prof@eduquest.test', 'ProfTest', password_hash('ProfPass123!', PASSWORD_DEFAULT), 'enseignant', '6eme', 'generale', 0, 30],
                ['eleve1@eduquest.test', 'Eleve1', password_hash('ElevePass123!', PASSWORD_DEFAULT), 'eleve', '6eme', 'generale', 50, 100],
                ['eleve2@eduquest.test', 'Eleve2', password_hash('ElevePass123!', PASSWORD_DEFAULT), 'eleve', '3eme', 'generale', 80, 100],
            ];
            $ids = [];
            foreach ($users as [$email, $uname, $hash, $role, $niv, $fil, $xp, $coins]) {
                eq_query(
                    'INSERT INTO joueurs (email, username, password_hash, role, statut, niveau, filiere, xp, coins, cree_le) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                    [$email, $uname, $hash, $role, 'actif', $niv, $fil, $xp, $coins, $now]
                );
                $ids[$role === 'eleve' ? $uname : $role] = (int)eq_pdo()->lastInsertId();
            }
            // Seed un média PNG 1x1 valide pour les tests media.php
            $png1x1 = base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=');
            eq_query('INSERT INTO medias (nom, type_mime, taille, donnees, joueur_id, cree_le) VALUES (?, ?, ?, ?, ?, ?)', [
                'seed.png', 'image/png', strlen($png1x1), $png1x1, $ids['admin'], $now,
            ]);
            $mediaId = (int)eq_pdo()->lastInsertId();
            echo json_encode(['counts' => $counts, 'ids' => $ids, 'mediaId' => $mediaId]);
        `, dbEnv);
        assert.equal(seedRes.status, 0, seedRes.stderr || seedRes.stdout);
        seeded = JSON.parse(seedRes.stdout);

        // 5. Démarrage du serveur HTTP PHP (outils/dev-router.php) avec error_log dédié
        phpProc = spawn(PHP_BIN, [
            '-S', `127.0.0.1:${httpPort}`,
            '-d', 'error_reporting=E_ALL',
            '-d', 'log_errors=On',
            '-d', `error_log=${phpErrLog}`,
            'outils/dev-router.php',
        ], {
            cwd: ROOT,
            env: { ...process.env, ...dbEnv },
            stdio: 'ignore',
        });
        phpProc.unref();
        await waitForPort(httpPort, 10000);
    });

    test.after(async () => {
        if (phpProc) {
            killProcTree(phpProc);
            await waitForExit(phpProc, 2000);
        }
        if (mysqldProc) {
            try {
                execFileSync(MARIA_BINS.mysqladmin, ['-h', '127.0.0.1', '-P', String(dbPort), '-u', 'root', 'shutdown'], {
                    timeout: 5000,
                });
            } catch (_) {}
            await waitForExit(mysqldProc, 3000);
            killProcTree(mysqldProc);
        }
        await new Promise(r => setTimeout(r, 200));
        if (tmpDir) {
            try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
        }
    });

    test('Schéma strict : 32 tables et comptes initiaux conformes', () => {
        assert.deepEqual(seeded.counts, {
            tables: 32,
            configuration_ia: 11,
            configuration_site: 7,
            filieres_config: 19,
            matieres_config: 47,
            niveaux_config: 9,
        });
    });

    test('eq_save_progress() bloque le saut N-1 même avec stars:0 pour un élève', () => {
        const res = runPhpScript(`
            require ${JSON.stringify(path.join(ROOT, 'includes', 'bootstrap.php'))};
            $uid = ${(seeded.ids.Eleve1 | 0)};
            // Tentative de déblocage des niveaux 1, 2, 3 avec stars: 0
            $ok = eq_save_progress($uid, 'maths', '6eme', json_encode([
                'levels' => [
                    '1' => ['unlocked' => true, 'stars' => 0],
                    '2' => ['unlocked' => true, 'stars' => 0],
                    '3' => ['unlocked' => true, 'stars' => 0],
                ],
            ]), false, false);
            if (!$ok) exit(2);
            $rows = eq_query('SELECT niveau_num, etoiles FROM progression WHERE joueur_id = ? AND matiere = ? AND niveau = ? ORDER BY niveau_num', [$uid, 'maths', '6eme'])->fetchAll();
            if (count($rows) !== 1 || (int)$rows[0]['niveau_num'] !== 1) {
                fwrite(STDERR, 'Niveaux 2/3 illégalement débloqués: ' . json_encode($rows));
                exit(3);
            }
            // Après réussite du niveau 1 (stars: 2), le niveau 2 devient légitimement débloquable
            eq_save_progress($uid, 'maths', '6eme', json_encode([
                'levels' => [
                    '1' => ['unlocked' => true, 'stars' => 2],
                    '2' => ['unlocked' => true, 'stars' => 0],
                ],
            ]), false, false);
            $rows2 = eq_query('SELECT niveau_num, etoiles FROM progression WHERE joueur_id = ? AND matiere = ? AND niveau = ? ORDER BY niveau_num', [$uid, 'maths', '6eme'])->fetchAll();
            if (count($rows2) !== 2) {
                fwrite(STDERR, 'Niveau 2 non débloqué après réussite N1: ' . json_encode($rows2));
                exit(4);
            }
            echo "OK";
        `, dbEnv);
        assert.equal(res.status, 0, res.stderr || res.stdout);
        assert.equal(res.stdout.trim(), 'OK');
    });

    test('eq_reset_progress() utilise eq_starting_coins() au lieu de 30 en dur', () => {
        const res = runPhpScript(`
            require ${JSON.stringify(path.join(ROOT, 'includes', 'bootstrap.php'))};
            $uid = ${(seeded.ids.Eleve2 | 0)};
            eq_set_global('admin_data', json_encode(['rewards' => ['startingCoins' => 75]]));
            eq_reset_progress($uid);
            $coins = (int)eq_query('SELECT coins FROM joueurs WHERE id = ?', [$uid])->fetchColumn();
            $paramCoins = (string)eq_query("SELECT valeur FROM parametres WHERE joueur_id = ? AND cle = 'dash_coins'", [$uid])->fetchColumn();
            if ($coins !== 75 || $paramCoins !== '75') {
                fwrite(STDERR, "Attendu 75, obtenu coins=$coins param=$paramCoins");
                exit(2);
            }
            eq_set_global('admin_data', json_encode(['rewards' => ['startingCoins' => 30]]));
            echo "OK";
        `, dbEnv);
        assert.equal(res.status, 0, res.stderr || res.stdout);
        assert.equal(res.stdout.trim(), 'OK');
    });

    test('eq_save_options() autorise gain+achat légitime dans la même sync et bloque le contournement multi-achats à 1 pièce', () => {
        const res = runPhpScript(`
            require ${JSON.stringify(path.join(ROOT, 'includes', 'bootstrap.php'))};
            $uid = ${(seeded.ids.Eleve1 | 0)};
            eq_query('UPDATE joueurs SET xp = 0, coins = 100 WHERE id = ?', [$uid]);
            eq_query("DELETE FROM inventaire WHERE joueur_id = ? AND categorie = 'article'", [$uid]);

            // 1. Cas légitime : gain d'XP (+50) + achat d'un thème (cost ~80..150, solde résultant cohérent <= oldCoins + maxEarned - cost)
            $costs = eq_shop_item_costs();
            $cyberCost = $costs['theme-cyber'] ?? 80;
            $ok = eq_save_options($uid, json_encode([
                'dash_xp' => '50',
                'dash_coins' => (string)(100 + 20 - $cyberCost),
                'dash_ownedSkins' => json_encode(['default', 'theme-cyber']),
            ]), false, false);
            if (!$ok) exit(2);
            $inv = eq_query("SELECT item_id FROM inventaire WHERE joueur_id = ? AND categorie = 'article'", [$uid])->fetchAll(PDO::FETCH_COLUMN);
            if (!in_array('theme-cyber', $inv, true)) {
                fwrite(STDERR, 'Achat légitime refusé: ' . json_encode($inv));
                exit(3);
            }

            // 2. Contournement : tente d'acheter 2 articles payants (total > 100) en ne perdant qu'1 pièce (coins = oldCoins - 1)
            $curCoins = (int)eq_query('SELECT coins FROM joueurs WHERE id = ?', [$uid])->fetchColumn();
            eq_save_options($uid, json_encode([
                'dash_xp' => '50',
                'dash_coins' => (string)max(0, $curCoins - 1),
                'dash_ownedSkins' => json_encode(['default', 'theme-cyber', 'theme-neon', 'theme-ocean']),
            ]), false, false);
            $inv2 = eq_query("SELECT item_id FROM inventaire WHERE joueur_id = ? AND categorie = 'article'", [$uid])->fetchAll(PDO::FETCH_COLUMN);
            if (in_array('theme-neon', $inv2, true) || in_array('theme-ocean', $inv2, true)) {
                fwrite(STDERR, 'Contournement 1 pièce toléré: ' . json_encode($inv2));
                exit(4);
            }
            echo "OK";
        `, dbEnv);
        assert.equal(res.status, 0, res.stderr || res.stdout);
        assert.equal(res.stdout.trim(), 'OK');
    });

    test('eq_api_init() vérifie CSRF AVANT eq_is_admin() sans muter $_SESSION sur requête forgée', () => {
        const res = runPhpScript(`
            require ${JSON.stringify(path.join(ROOT, 'includes', 'bootstrap.php'))};
            $_SERVER['REQUEST_METHOD'] = 'POST';
            $_SESSION['uid'] = ${(seeded.ids.admin | 0)};
            $_SESSION['admin_panel_ok'] = true;
            $_SESSION['admin_last_active'] = 1; // expiré si eq_is_admin() était appelé
            $_SESSION['csrf'] = 'real-csrf-token';
            register_shutdown_function(static function (): void {
                if (empty($_SESSION['admin_panel_ok'])) {
                    fwrite(STDERR, "SESSION_MUTATED_BEFORE_CSRF\\n");
                }
            });
            ob_start();
            eq_api_init();
        `, dbEnv);
        // eq_fail(..., 419) appelle exit(0) après avoir émis le JSON
        assert.equal(res.status, 0, res.stderr);
        assert.doesNotMatch(res.stderr, /SESSION_MUTATED_BEFORE_CSRF/);
        const json = JSON.parse(res.stdout);
        assert.equal(json.ok, false);
        assert.match(json.error, /Session expirée/i);
    });

    test('includes/questions.php & includes/catalog.php : import_file, niveau sans cycle, masque *** et soft-delete badges', () => {
        const res = runPhpScript(`
            require ${JSON.stringify(path.join(ROOT, 'includes', 'bootstrap.php'))};
            // 1. eq_bank_lesson_to_row() préserve source = 'import_file'
            $row = eq_bank_lesson_to_row([
                'type' => 'vrai_faux',
                'q' => 'La Terre tourne autour du Soleil.',
                'correct' => true,
            ], ['matiere' => 'svt', 'level' => '6eme', 'source' => 'import_file']);
            if (!$row || $row['source'] !== 'import_file') {
                fwrite(STDERR, 'source import_file perdu: ' . json_encode($row));
                exit(2);
            }

            // 2. eq_catalog_save_level() sans clé 'cycle' n'émet aucun warning (error_handler strict actif)
            $savedLvl = eq_catalog_save_level(['id' => 'lvl_nocycle', 'label' => 'Niveau Sans Cycle', 'band' => 'college']);
            if (!$savedLvl) exit(3);
            eq_catalog_delete_level('lvl_nocycle');

            // 3. eq_catalog_get_ai_config() filtre '***' dans configuration_ia.providers
            eq_upsert('configuration_ia', [
                'cle' => 'providers',
                'valeur' => json_encode([['id' => 'p-mask', 'type' => 'openai_compatible', 'endpoint' => 'https://api.example.com', 'apiKey' => '***', 'authToken' => '***']]),
                'modifie_par_admin' => 1,
                'modifie_le' => eq_now(),
            ], ['cle']);
            eq_set_global('admin_data', json_encode(['aiConfig' => ['adaptiveMode' => true]]));
            eq_catalog_reset_cache();
            $aiCfg = eq_catalog_get_ai_config(true, false);
            $p0 = $aiCfg['providers'][0] ?? [];
            if (($p0['apiKey'] ?? null) !== '' || ($p0['authToken'] ?? null) !== '') {
                fwrite(STDERR, 'Masque *** non filtré: ' . json_encode($p0));
                exit(4);
            }

            // 4. eq_catalog_sync_from_admin_data() soft-delete les badges custom retirés
            eq_catalog_sync_from_admin_data([
                'badges' => [
                    'customs' => [
                        ['id' => 'cb_keep', 'name' => 'Badge Gardé', 'desc' => 'D', 'icon' => 'star', 'cat' => 'general', 'cond' => ['type' => 'xp', 'val' => 10]],
                        ['id' => 'cb_drop', 'name' => 'Badge Supprimé', 'desc' => 'D', 'icon' => 'star', 'cat' => 'general', 'cond' => ['type' => 'xp', 'val' => 20]],
                    ],
                ],
            ]);
            eq_catalog_sync_from_admin_data([
                'badges' => [
                    'customs' => [
                        ['id' => 'cb_keep', 'name' => 'Badge Gardé', 'desc' => 'D', 'icon' => 'star', 'cat' => 'general', 'cond' => ['type' => 'xp', 'val' => 10]],
                    ],
                ],
            ]);
            $keepRow = eq_query("SELECT supprime, actif FROM succes_config WHERE id = 'cb_keep'")->fetch();
            $dropRow = eq_query("SELECT supprime, actif FROM succes_config WHERE id = 'cb_drop'")->fetch();
            if (!$keepRow || (int)$keepRow['supprime'] !== 0 || !$dropRow || (int)$dropRow['supprime'] !== 1 || (int)$dropRow['actif'] !== 0) {
                fwrite(STDERR, 'Soft-delete badge incorrect: keep=' . json_encode($keepRow) . ' drop=' . json_encode($dropRow));
                exit(5);
            }
            echo "OK";
        `, dbEnv);
        assert.equal(res.status, 0, res.stderr || res.stdout);
        assert.equal(res.stdout.trim(), 'OK');
    });

    test('Endpoints HTTP PHP réels : classes, questions export_csv (6 types), catalog stdClass, analytics, auth, members, media, upload', async () => {
        const adminJar = new HttpJar(baseUrl);
        const profJar = new HttpJar(baseUrl);
        const eleve1Jar = new HttpJar(baseUrl);
        const eleve2Jar = new HttpJar(baseUrl);

        await adminJar.bootstrapSession();
        const adminLogin = await adminJar.postJson('api/auth.php', {
            action: 'login',
            email: 'admin@eduquest.test',
            password: 'AdminPass123!',
        });
        assert.equal(adminLogin.status, 200);
        assert.equal(adminLogin.json.ok, true);
        assert.equal(adminLogin.json.adminPanelUnlocked, true);

        await profJar.bootstrapSession();
        const profLogin = await profJar.postJson('api/auth.php', {
            action: 'login',
            email: 'prof@eduquest.test',
            password: 'ProfPass123!',
        });
        assert.equal(profLogin.status, 200);
        assert.equal(profLogin.json.ok, true);

        await eleve1Jar.bootstrapSession();
        const e1Login = await eleve1Jar.postJson('api/auth.php', {
            action: 'login',
            email: 'eleve1@eduquest.test',
            password: 'ElevePass123!',
        });
        assert.equal(e1Login.status, 200);

        await eleve2Jar.bootstrapSession();
        const e2Login = await eleve2Jar.postJson('api/auth.php', {
            action: 'login',
            email: 'eleve2@eduquest.test',
            password: 'ElevePass123!',
        });
        assert.equal(e2Login.status, 200);

        // A. eq_input() HTTP 400 sur JSON malformé
        const badJson = await profJar.request('api/auth.php', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-CSRF-Token': profJar.csrf,
            },
            body: '{bad_json',
        });
        assert.equal(badJson.status, 400);
        assert.equal(badJson.json.ok, false);

        // B. api/classes.php : create, join, list (ONLY_FULL_GROUP_BY), update (>50 chars niveauDefaut)
        const clsProfCreate = await profJar.postJson('api/classes.php', {
            action: 'create',
            nom: 'Classe Prof 6eA',
            niveauDefaut: '6eme',
            filiereDefaut: 'generale',
        });
        assert.equal(clsProfCreate.status, 200);
        assert.equal(clsProfCreate.json.ok, true);
        const classAId = clsProfCreate.json.id;

        const clsAdminCreate = await adminJar.postJson('api/classes.php', {
            action: 'create',
            nom: 'Classe Admin 3eB',
            niveauDefaut: '3eme',
            filiereDefaut: 'generale',
        });
        assert.equal(clsAdminCreate.status, 200);
        const classBId = clsAdminCreate.json.id;

        const join1 = await eleve1Jar.postJson('api/classes.php', { action: 'join', code: clsProfCreate.json.code });
        assert.equal(join1.status, 200);
        const join2 = await eleve2Jar.postJson('api/classes.php', { action: 'join', code: clsAdminCreate.json.code });
        assert.equal(join2.status, 200);

        const clsList = await profJar.postJson('api/classes.php', { action: 'list' });
        assert.equal(clsList.status, 200, `classes.php list a échoué: ${clsList.text}`);
        assert.equal(clsList.json.ok, true);
        assert.equal(clsList.json.items.length, 1);
        assert.equal(Number(clsList.json.items[0].nb_eleves), 1);

        const clsUpdate = await profJar.postJson('api/classes.php', {
            action: 'update',
            id: classAId,
            nom: 'Classe Prof 6eA Modifiée',
            niveauDefaut: 'x'.repeat(80), // > 50 chars : doit être nettoyé au lieu de planter en mode strict
            filiereDefaut: 'generale',
        });
        assert.equal(clsUpdate.status, 200, clsUpdate.text);
        assert.equal(clsUpdate.json.ok, true);

        // C. api/questions.php : création des 6 formats + injection CSV + export_csv
        const qPayloads = [
            { matiere: 'maths', level: '6eme', type: 'qcm', q: '=SUM(1,2) Combien font 2+2 ?', opts: ['3', '4', '5', '6'], correct: 1, exp: '+check' },
            { matiere: 'maths', level: '6eme', type: 'vrai_faux', q: '7 est premier', correct: true },
            { matiere: 'maths', level: '6eme', type: 'reponse_courte', q: 'Capitale France ?', accepted: ['Paris', 'paris'] },
            { matiere: 'maths', level: '6eme', type: 'texte_a_trous', textWithBlanks: 'Le ciel est ___', q: 'Le ciel est ___', blanks: [['bleu']], distractors: ['vert', 'rouge'] },
            { matiere: 'maths', level: '6eme', type: 'texte_a_choix', textWithBlanks: 'L eau bout à ___ degrés', q: 'L eau bout à ___ degrés', choices: [['100', '50']], blanks: [['100']] },
            { matiere: 'maths', level: '6eme', type: 'drag_and_drop', q: 'Associer pays et capitale', pairs: { France: 'Paris', Italie: 'Rome' } },
        ];
        const createdQIds = [];
        for (const qp of qPayloads) {
            const cr = await adminJar.postJson('api/questions.php', { action: 'create', question: qp });
            assert.equal(cr.status, 200, `Échec création question ${qp.type}: ${cr.text}`);
            createdQIds.push(cr.json.id);
        }
        const expRes = await adminJar.postJson('api/questions.php', { action: 'export_csv', filters: { matiere: 'maths', level: '6eme' } });
        assert.equal(expRes.status, 200);
        assert.equal(expRes.json.ok, true);
        assert.equal(expRes.json.count, 6);
        const csvLines = expRes.json.csv.split('\r\n');
        assert.equal(csvLines.length, 7);
        assert.ok(expRes.json.csv.includes('"\'=SUM(1,2) Combien font 2+2 ?"'), 'eq_csv_cell doit neutraliser =SUM');
        assert.ok(expRes.json.csv.includes('"\'+check"'), 'eq_csv_cell doit neutraliser +check');
        assert.ok(expRes.json.csv.includes('"3 | 4 | 5 | 6";"4"'), 'QCM options & réponse formatées');
        assert.ok(expRes.json.csv.includes('"vrai_faux";"7 est premier";"";"vrai"'), 'vrai_faux formaté');
        assert.ok(expRes.json.csv.includes('"reponse_courte";"Capitale France ?";"";"Paris | paris"'), 'reponse_courte formatée');
        assert.ok(expRes.json.csv.includes('"vert | rouge";"[[""bleu""]]"'), 'texte_a_trous formaté');
        assert.ok(expRes.json.csv.includes('"[[""100"",""50""]]";"[[""100""]]"'), 'texte_a_choix formaté');
        assert.ok(expRes.json.csv.includes('"France | Italie";"{""France"":""Paris"",""Italie"":""Rome""}"'), 'drag_and_drop formaté');

        // D. api/catalog.php : save_site_config et save_ai_config préservent les objets `{}` dans admin_data
        const seedBlob = runPhpScript(`
            require ${JSON.stringify(path.join(ROOT, 'includes', 'bootstrap.php'))};
            eq_set_global('admin_data', json_encode([
                'subjects' => ['overrides' => new stdClass(), 'customs' => []],
                'shop' => ['overrides' => new stdClass(), 'customs' => []],
                'badges' => ['overrides' => new stdClass(), 'customs' => []],
                'credits' => new stdClass(),
            ]));
            echo "OK";
        `, dbEnv);
        assert.equal(seedBlob.status, 0);

        const saveSite = await adminJar.postJson('api/catalog.php', {
            action: 'save_site_config',
            config: { siteTitle: 'EDUQUEST Audit' },
        });
        assert.equal(saveSite.status, 200);
        const saveAi = await adminJar.postJson('api/catalog.php', {
            action: 'save_ai_config',
            config: { adaptiveMode: true, fetchTimeoutMs: 9000 },
        });
        assert.equal(saveAi.status, 200);

        const checkBlob = runPhpScript(`
            require ${JSON.stringify(path.join(ROOT, 'includes', 'bootstrap.php'))};
            $raw = (string)eq_query("SELECT valeur FROM configuration_globale WHERE cle = 'admin_data'")->fetchColumn();
            if (!str_contains($raw, '"overrides":{}') || !str_contains($raw, '"credits":{}')) {
                fwrite(STDERR, "Corruption [] au lieu de {}: $raw\\n");
                exit(2);
            }
            echo "OK";
        `, dbEnv);
        assert.equal(checkBlob.status, 0, checkBlob.stderr);

        // E. api/analytics.php : hardQuestions scoped à la classe/enseignant
        const qAId = createdQIds[0];
        const qBId = createdQIds[1];
        const seedHist = runPhpScript(`
            require ${JSON.stringify(path.join(ROOT, 'includes', 'bootstrap.php'))};
            // Crée questions_historique (table facultative n8n) pour tester le filtre
            eq_pdo()->exec('CREATE TABLE IF NOT EXISTS questions_historique (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT NOT NULL,
                question_id INT NOT NULL,
                correct TINYINT(1) NOT NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
            $e1 = ${(seeded.ids.Eleve1 | 0)};
            $e2 = ${(seeded.ids.Eleve2 | 0)};
            $qA = ${qAId};
            $qB = ${qBId};
            eq_query('INSERT INTO questions_historique (user_id, question_id, correct) VALUES (?, ?, 0), (?, ?, 0), (?, ?, 0), (?, ?, 0)', [
                $e1, $qA, $e1, $qA, $e2, $qB, $e2, $qB,
            ]);
            echo "OK";
        `, dbEnv);
        assert.equal(seedHist.status, 0, seedHist.stderr);

        const profAnalytics = await profJar.postJson('api/analytics.php', {
            action: 'summary',
            classeId: classAId,
        });
        assert.equal(profAnalytics.status, 200, profAnalytics.text);
        const hqIds = profAnalytics.json.hardQuestions.map(q => Number(q.id));
        assert.ok(hqIds.includes(qAId), 'hardQuestions doit inclure la question de Classe A');
        assert.ok(!hqIds.includes(qBId), 'hardQuestions ne doit pas fuiter les questions d’une autre classe');

        // F. api/auth.php profile : enseignant soumis à eq_validate_admin_password
        const weakProfPw = await profJar.postJson('api/auth.php', {
            action: 'profile',
            patch: { password: 'weak', currentPassword: 'ProfPass123!' },
        });
        assert.equal(weakProfPw.status, 400);
        const digitsProfPw = await profJar.postJson('api/auth.php', {
            action: 'profile',
            patch: { password: '12345678', currentPassword: 'ProfPass123!' },
        });
        assert.equal(digitsProfPw.status, 400);
        const strongProfPw = await profJar.postJson('api/auth.php', {
            action: 'profile',
            patch: { password: 'NewProf99!', currentPassword: 'ProfPass123!' },
        });
        assert.equal(strongProfPw.status, 200, strongProfPw.text);
        assert.equal(strongProfPw.json.ok, true);

        // G. api/members.php : garde-fou promote_batch classe introuvable + sync parametres + gate enseignant
        const missingClassProm = await profJar.postJson('api/members.php', {
            action: 'promote_batch',
            classeId: 999999,
            toNiveau: '5eme',
        });
        assert.equal(missingClassProm.status, 404);

        const validProm = await profJar.postJson('api/members.php', {
            action: 'promote_batch',
            classeId: classAId,
            toNiveau: '5eme',
        });
        assert.equal(validProm.status, 200, validProm.text);
        assert.equal(validProm.json.promoted, 1);

        const checkPromSync = runPhpScript(`
            require ${JSON.stringify(path.join(ROOT, 'includes', 'bootstrap.php'))};
            $e1 = ${(seeded.ids.Eleve1 | 0)};
            $niv = (string)eq_query('SELECT niveau FROM joueurs WHERE id = ?', [$e1])->fetchColumn();
            $pNiv = (string)eq_query("SELECT valeur FROM parametres WHERE joueur_id = ? AND cle = 'niveau_actuel'", [$e1])->fetchColumn();
            if ($niv !== '5eme' || $pNiv !== '5eme') {
                fwrite(STDERR, "Désync niveau=$niv parametres=$pNiv");
                exit(2);
            }
            echo "OK";
        `, dbEnv);
        assert.equal(checkPromSync.status, 0, checkPromSync.stderr);

        // Active site_gate admin_only -> enseignant bloqué (503) sur api/members.php
        const gateOn = await adminJar.postJson('api/gate.php', {
            action: 'toggle',
            enabled: true,
        });
        assert.equal(gateOn.status, 200);
        const gateMode = await adminJar.postJson('api/gate.php', {
            action: 'save',
            enabled: true,
            mode: 'admin_only',
        });
        assert.equal(gateMode.status, 200);

        const profGateBlocked = await profJar.postJson('api/members.php', { action: 'list' });
        assert.equal(profGateBlocked.status, 503);
        assert.equal(profGateBlocked.json.gateLocked, true);

        // H. media.php : autorise l'admin valide, puis bloque pwfp mismatch et admin suspendu
        const mediaId = seeded.mediaId;
        const mOk = await adminJar.request(`media.php?id=${mediaId}`);
        assert.equal(mOk.status, 200);
        assert.equal(mOk.headers.get('content-type'), 'image/png');

        // Invalidation pwfp (changement de password_hash en base) -> l'ancien cookie admin doit recevoir 503
        runPhpScript(`
            require ${JSON.stringify(path.join(ROOT, 'includes', 'bootstrap.php'))};
            eq_query('UPDATE joueurs SET password_hash = ? WHERE id = ?', [password_hash('ChangedAdmin99!', PASSWORD_DEFAULT), ${(seeded.ids.admin | 0)}]);
        `, dbEnv);
        const mPwfpMismatch = await adminJar.request(`media.php?id=${mediaId}`);
        assert.equal(mPwfpMismatch.status, 503, 'media.php doit rejeter un cookie pwfp périmé');

        // Re-login admin puis suspension -> media.php doit aussi répondre 503
        const adminReLogin = await adminJar.postJson('api/auth.php', {
            action: 'login',
            email: 'admin@eduquest.test',
            password: 'ChangedAdmin99!',
        });
        assert.equal(adminReLogin.status, 200);
        runPhpScript(`
            require ${JSON.stringify(path.join(ROOT, 'includes', 'bootstrap.php'))};
            eq_query("UPDATE joueurs SET statut = 'suspendu' WHERE id = ?", [${(seeded.ids.admin | 0)}]);
        `, dbEnv);
        const mSuspended = await adminJar.request(`media.php?id=${mediaId}`);
        assert.equal(mSuspended.status, 503, 'media.php doit bloquer un admin suspendu');

        // Réactive admin et désactive site_gate pour tester api/upload.php
        runPhpScript(`
            require ${JSON.stringify(path.join(ROOT, 'includes', 'bootstrap.php'))};
            eq_query("UPDATE joueurs SET statut = 'actif' WHERE id = ?", [${(seeded.ids.admin | 0)}]);
        `, dbEnv);
        const adminReLogin2 = await adminJar.postJson('api/auth.php', {
            action: 'login',
            email: 'admin@eduquest.test',
            password: 'ChangedAdmin99!',
        });
        assert.equal(adminReLogin2.status, 200);

        // I. api/upload.php : rejette octets invalides / polyglot PNG corrompu, accepte PNG valide
        const badUpload = await adminJar.postJson('api/upload.php', {
            imageDataUrl: 'data:image/png;base64,' + Buffer.from('not-a-valid-png-payload').toString('base64'),
            filename: 'bad.png',
        });
        assert.equal(badUpload.status, 400);
        assert.equal(badUpload.json.ok, false);

        const polyglotPng = Buffer.concat([
            Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
            Buffer.from('<?php echo "polyglot"; ?>'),
        ]);
        const polyUpload = await adminJar.postJson('api/upload.php', {
            imageDataUrl: 'data:image/png;base64,' + polyglotPng.toString('base64'),
            filename: 'poly.png',
        });
        assert.equal(polyUpload.status, 400);
        assert.equal(polyUpload.json.ok, false);

        const goodUpload = await adminJar.postJson('api/upload.php', {
            imageDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
            filename: 'ok.png',
        });
        assert.equal(goodUpload.status, 200, goodUpload.text);
        assert.equal(goodUpload.json.ok, true);
        assert.ok(Number(goodUpload.json.id) >= 1);

        // J. Vérifie l'absence totale de Warning / Notice / Fatal dans le log PHP du serveur HTTP
        if (fs.existsSync(phpErrLog)) {
            const errTxt = fs.readFileSync(phpErrLog, 'utf8');
            assert.doesNotMatch(
                errTxt,
                /PHP (Warning|Notice|Deprecated|Fatal error|Parse error)|Uncaught /i,
                `Erreurs/avertissements PHP détectés dans error_log:\n${errTxt}`
            );
        }

        // K. Vérifie que media.php gère HTTPS derrière proxy privé
        const mediaPhpSrc = read('media.php');
        assert.match(mediaPhpSrc, /HTTP_X_FORWARDED_PROTO/);
        assert.match(mediaPhpSrc, /FILTER_FLAG_NO_PRIV_RANGE\s*\|\s*FILTER_FLAG_NO_RES_RANGE/);
    });
});

/* =============================================================================
   4. CONTRATS JS-PHP (questions-panel.js & index.php)
   ============================================================================= */

test.describe('Contrats JS-PHP (questions-panel.js & index.php)', () => {
    test('js/admin/questions-panel.js : SOURCES import_file, paliers, labels filières, rowToDraft & CSV vrai_faux', async () => {
        const panelSrc = read('js/admin/questions-panel.js');
        assert.match(panelSrc, /id:\s*'import_file'/);
        assert.match(panelSrc, /value="remediation"/);
        assert.match(panelSrc, /value="approfondissement"/);
        assert.match(panelSrc, /fi\.label \|\| fi\.name \|\| fi\.id/);

        // Test d'exécution réel dans node:vm pour rowToDraft() et handleFileImport() vrai_faux
        const elements = new Map();
        const makeEl = (id) => {
            if (!elements.has(id)) {
                elements.set(id, {
                    id,
                    value: '',
                    innerHTML: '',
                    files: [],
                    listeners: {},
                    querySelectorAll() { return []; },
                    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
                });
            }
            return elements.get(id);
        };
        const posted = [];
        const apiMock = {
            esc: (s) => String(s ?? ''),
            fmtDate: (d) => String(d ?? ''),
            isSqlMode: () => true,
            toast() {},
            async post(ep, payload) {
                posted.push({ ep, payload });
                if (payload.action === 'list') {
                    return {
                        ok: true,
                        total: 2,
                        stats: { total: 2, active: 2, n8n: 0, manual: 2 },
                        items: [
                            { id: 101, matiere: 'maths', level: '6eme', type: 'vrai_faux', enonce: '2+2=4', bonne_reponse: 'vrai', actif: true, lesson: { type: 'vrai_faux', q: '2+2=4', correct: 1 } },
                            { id: 102, matiere: 'maths', level: '6eme', type: 'vrai_faux', enonce: '2+2=5', bonne_reponse: 'faux', actif: true, lesson: { type: 'vrai_faux', q: '2+2=5', correct: 0 } },
                        ],
                    };
                }
                if (payload.action === 'reports_list') return { ok: true, items: [], openCount: 0 };
                if (payload.action === 'import_file') return { ok: true, inserted: payload.items.length, duplicates: 0, rejected: 0 };
                return { ok: true };
            },
        };
        const rootEl = makeEl('admQuestionsRoot');
        rootEl.querySelectorAll = (sel) => {
            if (sel === '[data-q-edit]') {
                return [
                    { getAttribute: () => '101', addEventListener(ev, fn) { (this._l ||= {})[ev] = fn; } },
                    { getAttribute: () => '102', addEventListener(ev, fn) { (this._l ||= {})[ev] = fn; } },
                ];
            }
            return [];
        };

        let capturedEditBtns = [];
        const origRootQsa = rootEl.querySelectorAll;
        rootEl.querySelectorAll = (sel) => {
            const res = origRootQsa(sel);
            if (sel === '[data-q-edit]') capturedEditBtns = res;
            return res;
        };

        class FakeFileReader {
            readAsText(file) {
                this.result = file._content;
                if (typeof this.onload === 'function') this.onload();
            }
        }
        const win = {
            EduAdminApi: apiMock,
            dispatchEvent() {},
        };
        const ctx = vm.createContext({
            window: win,
            document: { getElementById: (id) => makeEl(id) },
            AdminStore: {
                listEditable: () => [{ id: 'maths', name: 'Maths' }],
                getDefaultSubjects: () => [],
                getLevels: () => [{ id: '6eme', label: '6e' }],
                getFilieres: () => [{ id: 'generale', label: 'Voie Générale' }],
                getAiConfig: () => ({ providers: [] }),
            },
            FileReader: FakeFileReader,
            confirm: () => true,
            CustomEvent: function (name, opts) { return { name, ...opts }; },
            console, Array, Object, String, Number, Boolean, JSON, Math, Date, Set, Map,
        });
        vm.runInContext(panelSrc, ctx);
        win.EduAdminQuestionsPanel.mount(true);
        await new Promise(r => setTimeout(r, 30));

        // 1. rowToDraft : correct=1 (vrai) -> vfAnswer='0', correct=0 (faux) -> vfAnswer='1'
        assert.equal(capturedEditBtns.length, 2);
        capturedEditBtns[0]._l.click();
        assert.match(rootEl.innerHTML, /<option value="0" selected>Vrai<\/option>/, 'lesson.correct === 1 doit présélectionner Vrai (0)');
        capturedEditBtns[1]._l.click();
        assert.match(rootEl.innerHTML, /<option value="1" selected>Faux<\/option>/, 'lesson.correct === 0 doit présélectionner Faux (1)');

        // 2. Import CSV vrai_faux : vrai/1/true -> 1, faux/0/false -> 0
        const impInput = makeEl('admQImportFile');
        assert.ok(impInput.listeners.change && impInput.listeners.change.length > 0);
        impInput.files = [{
            name: 'test-vf.csv',
            _content: [
                'matiere;level;type;enonce;options;reponse',
                'maths;6eme;vrai_faux;Q1 vrai;;vrai',
                'maths;6eme;vrai_faux;Q2 un;;1',
                'maths;6eme;vrai_faux;Q3 true;;true',
                'maths;6eme;vrai_faux;Q4 faux;;faux',
                'maths;6eme;vrai_faux;Q5 zero;;0',
                'maths;6eme;vrai_faux;Q6 false;;false',
            ].join('\n'),
        }];
        impInput.listeners.change[0]();
        await new Promise(r => setTimeout(r, 30));

        const impPost = posted.find(p => p.payload && p.payload.action === 'import_file');
        assert.ok(impPost, 'import_file doit être envoyé');
        assert.deepEqual(
            JSON.parse(JSON.stringify(impPost.payload.items.map(it => [it.q, it.correct]))),
            [
                ['Q1 vrai', 1],
                ['Q2 un', 1],
                ['Q3 true', 1],
                ['Q4 faux', 0],
                ['Q5 zero', 0],
                ['Q6 false', 0],
            ]
        );
    });

    test('index.php, dashboard.php et admin.php affichent 19 filières et bac_pro_ciel / bts_ciel sans option ciel héritée', () => {
        const indexPhp = read('index.php');
        const dashPhp = read('dashboard.php');
        const adminPhp = read('admin.php');
        assert.match(indexPhp, /19 filières/);
        assert.match(dashPhp, /19 filières/);
        assert.match(adminPhp, /19 filières/);
        assert.match(indexPhp, /<option value="bac_pro_ciel">/);
        assert.match(indexPhp, /<option value="bts_ciel">/);
        assert.doesNotMatch(indexPhp, /<option value="ciel">/);
    });
});
