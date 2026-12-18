/* =============================================================================
   TESTS/REVUE-BACK-2026-12.TEST.JS — Revue back-end du 17/12/2026
   -----------------------------------------------------------------------------
   - Anti-SSRF n8n / IA : plages non publiques refusées (exécuté en PHP si présent).
   - Pilotage admin des classes (`admin_students_apply`) : alignement réservé aux
     comptes élèves vérifiés, classe archivée refusée, requêtes groupées.
   - Messagerie enseignant : « tout marquer comme lu » en une insertion groupée.
   ============================================================================= */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Anti-SSRF : eq_n8n_is_public_ip refuse les plages non publiques et les préfixes de traduction', () => {
    if (spawnSync('php', ['-v']).status !== 0) return;
    const refused = [
        '127.0.0.1', '10.0.0.1', '169.254.169.254', '100.100.100.200', '0.0.0.0',
        '192.0.0.170', '198.18.0.1', '224.0.0.1', '239.255.255.250',
        '::1', '::', '::127.0.0.1', '::ffff:127.0.0.1', 'fd00::1', 'fe80::1', 'fec0::1', 'ff02::1',
        '64:ff9b::7f00:1', '64:ff9b::a9fe:a9fe', '64:ff9b:1::1', '2002:7f00:1::', '2002:a9fe:a9fe::1', '2002:808:808::1',
        '2001::1', '100::1',
    ];
    const allowed = ['8.8.8.8', '1.1.1.1', '2606:4700::1111', '2001:4860::8888', '64:ff9b::808:808'];
    const code = `require ${JSON.stringify(path.join(ROOT, 'includes', 'n8n-client.php'))};
        $out = [];
        foreach (json_decode($argv[1], true) as $ip) { $out[$ip] = eq_n8n_is_public_ip($ip); }
        echo json_encode($out);`;
    const r = spawnSync('php', ['-r', code, '--', JSON.stringify([...refused, ...allowed])], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const res = JSON.parse(r.stdout);
    for (const ip of refused) assert.equal(res[ip], false, `${ip} doit être refusée`);
    for (const ip of allowed) assert.equal(res[ip], true, `${ip} doit rester autorisée`);
});

test('admin_students_apply : alignement limité aux élèves vérifiés, classe archivée refusée, lectures groupées', () => {
    const src = read('api/classes.php');
    const block = src.slice(src.indexOf("case 'admin_students_apply'"), src.indexOf('default:', src.indexOf("case 'admin_students_apply'")));
    assert.match(block, /SELECT id FROM joueurs WHERE id IN \(\{\$place\}\) AND role = 'eleve'/, 'rôles lus en une requête');
    assert.match(block, /FROM classes_membres WHERE joueur_id IN \(\{\$placeE\}\)/, 'inscriptions lues en une requête');
    assert.match(block, /foreach \(\$eleveIds as \$sid\) \{\s*eq_class_align_student\(\$toCls, \$sid, \$now\);/, 'alignement des seuls élèves');
    assert.doesNotMatch(block, /foreach \(\$ids as \$sid\)/, 'plus de boucle sur les identifiants bruts');
    assert.match(block, /!empty\(\$toCls\['archivee'\]\)/, 'classe d\'arrivée archivée refusée');
    assert.match(block, /\$fromId === \$toId/, 'déplacement vers la classe de départ refusé');
});

test('Messagerie enseignant : « tout marquer comme lu » sans requête par message', () => {
    const src = read('api/teacher-messages.php');
    const block = src.slice(src.indexOf("if (!empty($in['markAll']))"), src.indexOf("$messageId = (int)($in['messageId']"));
    assert.doesNotMatch(block, /foreach \(\$ids as \$mid\) \{\s*eq_query/, 'pas d\'INSERT par message');
    assert.match(block, /INSERT IGNORE INTO messages_prof_lus \(message_id, joueur_id, lu_le\) VALUES ' \. implode/);
});
