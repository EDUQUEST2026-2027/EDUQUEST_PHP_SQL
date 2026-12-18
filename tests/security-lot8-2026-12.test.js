/* =============================================================================
   TESTS/SECURITY-LOT8-2026-12.TEST.JS — Lot 8 de l'audit du 17/12/2026
   -----------------------------------------------------------------------------
   V-14 : CSP stricte en mode observation (Report-Only) + point de collecte
          api/csp-report.php, scripts inline sortis des pages PHP.
   (La double authentification TOTP des admins est livrée par la PR #13 et
   testée dans ses propres suites.)
   Le comportement HTTP complet est exécuté dans tests/integration/api-smoke.js.
   ============================================================================= */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const fnBlock = (src, name) => {
    const start = src.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `fonction ${name} introuvable`);
    return src.slice(start, src.indexOf('\n}\n', start));
};


test("V-14 : CSP effective script-src 'self' (data-on-*), Report-Only stricte en plus (pages HTML seulement), réglage admin", () => {
    const boot = read('includes/bootstrap.php');
    assert.ok(boot.includes(`. "script-src 'self'; "`), "CSP effective sans 'unsafe-inline' (gestionnaires data-on-*)");
    assert.match(boot, /header_remove\('Content-Security-Policy-Report-Only'\);/);
    assert.match(boot, /eq_csp_send_report_only_header\(\);/);
    const csp = read('includes/csp.php');
    const policy = fnBlock(csp, 'eq_csp_report_only_policy');
    assert.match(policy, /"script-src 'self'; "/);
    assert.doesNotMatch(policy, /script-src[^"]*unsafe-inline/, 'aucun unsafe-inline dans script-src observé');
    assert.match(policy, /"img-src 'self' data: blob:; "/);
    assert.match(policy, /"connect-src 'self' " \. implode\(' ', eq_csp_connect_hosts\(\)\)/);
    assert.match(policy, /'report-uri ' \. eq_csp_report_path\(\)/);
    assert.match(csp, /eq_privacy_bool\('cspReportOnly', true\)/);
    assert.match(csp, /str_contains\(\$script, '\/api\/'\)/);
    const ep = read('api/csp-report.php');
    assert.match(ep, /const EQ_STATELESS_ENDPOINT = true;/);
    assert.match(ep, /EQ_CSP_MAX_BODY/);
    assert.match(ep, /eq_counter_hit\(\$ipKey, 60\) > EQ_CSP_MAX_PER_IP_MINUTE/);
    assert.match(boot, /!defined\('EQ_STATELESS_ENDPOINT'\) && session_status\(\)/);
    assert.match(read('api/logs.php'), /case 'csp_summary'/);
    assert.match(read('js/admin/csp-panel.js'), /cspReportOnly/);
    assert.match(read('sql/schema.sql'), /CREATE TABLE IF NOT EXISTS csp_rapports \(/);
});

test('V-14 : plus aucun <script> inline exécuté dans les pages PHP (données en JSON non exécuté ou data-)', () => {
    const files = ['index.php', 'dashboard.php', 'map.php', 'admin.php', 'prof.php', 'credits.php', 'legal.php', 'media.php', 'includes/gate.php', 'includes/bootstrap.php'];
    for (const f of files) {
        const src = read(f);
        const tags = src.match(/<script\b[^>]*>/g) || [];
        for (const tag of tags) {
            assert.ok(/\ssrc=/.test(tag) || /type="application\/json"/.test(tag), `${f} : script inline ${tag}`);
        }
    }
    const boot = read('includes/bootstrap.php');
    assert.match(boot, /<script type="application\/json" id="eq-server-bridge">' \. \$json/);
    assert.doesNotMatch(boot, /window\.EDUQUEST_SERVER = ' \./);
    assert.match(read('js/core/server-bridge.js'), /window\.EDUQUEST_SERVER = data;/);
    assert.match(read('includes/gate.php'), /data-csrf="<\?= \$csrfAttr \?>"/);
    assert.match(read('js/pages/gate-page.js'), /getAttribute\('data-csrf'\)/);
    for (const [page, js] of [['credits.php', 'js/pages/credits-page.js'], ['legal.php', 'js/pages/legal-page.js']]) {
        assert.ok(read(page).includes(`<script src="<?= eq_asset('${js}') ?>"></script>`), page);
    }
    const sw = read('service-worker.js');
    assert.match(sw, /const CACHE_NAME = 'eduquest-cache-v3\.4\.0';/);
    assert.match(sw, /'js\/core\/server-bridge\.js'/);
    const doc = read('docs/SECURITE.md');
    assert.match(doc, /Content-Security-Policy-Report-Only/);
    assert.match(doc, /js\/core\/safe-actions\.js/);
});
