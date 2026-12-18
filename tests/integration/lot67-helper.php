<?php
/* =============================================================================
   TESTS/INTEGRATION/LOT67-HELPER.PHP — Aide de test (lots 6 et 7, RGPD)
   -----------------------------------------------------------------------------
   Lit ou prépare, dans la base de TEST, ce qu'aucune API ne montre :
     - restes d'un compte effacé (signalements, journaux, miroir d'audit, compteurs) ;
     - vieillissement artificiel d'un compte (purge des comptes inactifs) ;
     - adresse IP stockée dans la dernière ligne de journal.
   Appelé par tests/integration/api-smoke.js avec les variables EDUQUEST_DB_*.

   Usage : php tests/integration/lot67-helper.php leftovers <id> <email@example.test>
           php tests/integration/lot67-helper.php age       <email@example.test>
           php tests/integration/lot67-helper.php exists    <email@example.test>
           php tests/integration/lot67-helper.php lastip    <email@example.test>
           php tests/integration/lot67-helper.php counterkeys
           php tests/integration/lot67-helper.php tokenage  <email@example.test> <jours>
           php tests/integration/lot67-helper.php tokeninfo <email@example.test>
           php tests/integration/lot67-helper.php param     <email@example.test> <clé>
   Ne jamais lancer sur la base de production.
   ============================================================================= */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require dirname(__DIR__, 2) . '/includes/bootstrap.php';

$mode = (string)($argv[1] ?? '');
$a = (string)($argv[2] ?? '');
$b = strtolower(trim((string)($argv[3] ?? '')));
$testMail = static function (string $e): void {
    if (!str_ends_with($e, '@example.test')) {
        fwrite(STDERR, "Comptes de test @example.test uniquement\n");
        exit(2);
    }
};
$count = static fn(string $sql, array $p = []): int => (int)eq_query($sql, $p)->fetchColumn();

switch ($mode) {
    case 'leftovers': {
        $uid = (int)$a;
        $testMail($b);
        $like = eq_like_pattern($b);
        $mirror = (string)eq_get_global_raw('admin_audit');
        $h = eq_counter_hash($b);
        echo json_encode([
            'joueurs'        => $count('SELECT COUNT(*) FROM joueurs WHERE id = ? OR email = ?', [$uid, $b]),
            'signalements'   => $count('SELECT COUNT(*) FROM signalements_questions WHERE joueur_id = ?', [$uid]),
            'historique'     => $count('SELECT COUNT(*) FROM questions_historique WHERE user_id = ?', [$uid]),
            'logsConnexion'  => $count('SELECT COUNT(*) FROM logs_connexion WHERE joueur_id = ? OR email_tente = ?', [$uid, $b]),
            'auditDetail'    => $count('SELECT COUNT(*) FROM logs_audit WHERE detail LIKE ? OR acteur = ? OR cible LIKE ?', [$like, $b, $like]),
            'auditMirror'    => substr_count(strtolower($mirror), $b),
            'compteurs'      => $count('SELECT COUNT(*) FROM kv_counters WHERE `key` LIKE ? OR `key` LIKE ?', ['eq_login%:' . $h . '%', 'eq_login%:' . sha1($b) . '%']),
            'questionsPar'   => $count('SELECT COUNT(*) FROM questions_bank WHERE cree_par = ?', [$b]),
            'questionsMarquees' => $count('SELECT COUNT(*) FROM questions_bank WHERE cree_par = ?', ['[compte supprimé #' . $uid . ']']),
        ]);
        break;
    }
    case 'age': {
        $testMail($a);
        eq_query("UPDATE joueurs SET cree_le = '2020-01-01 00:00:00', derniere_cnx = '2020-01-01 00:00:00' WHERE email = ?", [$a]);
        eq_query("UPDATE parametres SET modifie_le = '2020-01-01 00:00:00' WHERE joueur_id IN (SELECT id FROM joueurs WHERE email = ?)", [$a]);
        eq_query("UPDATE sessions_appareils SET dernier_usage_le = '2020-01-01 00:00:00' WHERE joueur_id IN (SELECT id FROM joueurs WHERE email = ?)", [$a]);
        echo json_encode(['ok' => true]);
        break;
    }
    case 'exists': {
        $testMail($a);
        echo json_encode(['count' => $count('SELECT COUNT(*) FROM joueurs WHERE email = ?', [$a])]);
        break;
    }
    case 'lastip': {
        $testMail($a);
        $row = eq_query('SELECT ip FROM logs_connexion WHERE email_tente = ? ORDER BY id DESC LIMIT 1', [$a])->fetch();
        echo json_encode(['ip' => $row ? (string)$row['ip'] : null]);
        break;
    }
    case 'counterkeys': {
        $keys = eq_query("SELECT `key` FROM kv_counters WHERE `key` LIKE 'eq_login%' OR `key` LIKE 'eq_reg_ip:%'")->fetchAll(PDO::FETCH_COLUMN);
        echo json_encode(['keys' => $keys]);
        break;
    }
    case 'tokenage': {
        // I7 : vieillit les jetons « rester connecté » d'un compte de test (a = e-mail, b = jours depuis la connexion d'origine)
        $testMail($a);
        $days = max(0, (int)$b);
        eq_query(
            'UPDATE sessions_appareils SET cree_le = ?, expire_le = ? WHERE joueur_id IN (SELECT id FROM joueurs WHERE email = ?)',
            [date('Y-m-d H:i:s', time() - $days * 86400), date('Y-m-d H:i:s', time() + 3600), $a]
        );
        echo json_encode(['ok' => true]);
        break;
    }
    case 'tokeninfo': {
        $testMail($a);
        $row = eq_query(
            'SELECT cree_le, expire_le FROM sessions_appareils WHERE joueur_id IN (SELECT id FROM joueurs WHERE email = ?) ORDER BY id DESC LIMIT 1',
            [$a]
        )->fetch();
        echo json_encode(['creeLe' => $row ? strtotime((string)$row['cree_le']) : null, 'expireLe' => $row ? strtotime((string)$row['expire_le']) : null, 'now' => time()]);
        break;
    }
    case 'param': {
        // Valeur d'un paramètre de jeu (`parametres`) d'un compte de test, null si absent
        $testMail($a);
        $v = eq_query('SELECT p.valeur FROM parametres p JOIN joueurs j ON j.id = p.joueur_id WHERE j.email = ? AND p.cle = ? LIMIT 1', [$a, (string)($argv[3] ?? '')])->fetchColumn();
        echo json_encode(['value' => $v === false ? null : (string)$v]);
        break;
    }
    default:
        fwrite(STDERR, "Mode inconnu\n");
        exit(2);
}
