<?php
/* =============================================================================
   SECURITY-LOG.PHP — EDUQUEST v3.4.0 — Journalisation connexions & brute-force
   -----------------------------------------------------------------------------
   Enregistre chaque tentative d'authentification (succès ET échec, élève, admin,
   code PIN, inscription, portail tests et blocages HTTP 429) dans la table SQL
   `logs_connexion`, avec repli automatique fichier JSONL (`storage/logs/auth-fallback.log`)
   si MySQL est temporairement inaccessible.
   Fournit aussi l'audit administratif SQL (`logs_audit`), la détection brute-force,
   le déblocage manuel depuis admin.php et la purge de rétention RGPD.
   ============================================================================= */

declare(strict_types=1);

const EQ_AUTH_FALLBACK_LOG_MAX_BYTES = 2097152; // 2 Mo max pour le fichier de secours
const EQ_LOG_RETENTION_DAYS = 365;              // Rétention PAR DÉFAUT des journaux de sécurité (réglage admin logRetentionDays : 30 à 730 jours)

/**
 * Résout l'adresse IP cliente réelle (compatible AlwaysData reverse proxy & local).
 * Ne fait confiance aux en-têtes X-Forwarded-For / X-Real-IP que si REMOTE_ADDR
 * est une IP privée/loopback (reverse proxy hébergeur), afin d'empêcher l'usurpation.
 *
 * @return string Adresse IPv4/IPv6 validée (≤ 45 caractères) ou 'unknown'
 */
function eq_client_ip(): string
{
    $remote = trim((string)($_SERVER['REMOTE_ADDR'] ?? ''));
    $isProxy = $remote !== ''
        && filter_var($remote, FILTER_VALIDATE_IP) !== false
        && filter_var($remote, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false;

    if ($isProxy) {
        // SÉCURITÉ : les proxys AJOUTENT l'IP vue à DROITE de X-Forwarded-For ; les entrées de
        // gauche sont fournies par le client et donc falsifiables. On parcourt la liste de droite
        // à gauche en ignorant les sauts internes (privés/réservés) et on retient la première IP publique.
        if (!empty($_SERVER['HTTP_X_FORWARDED_FOR'])) {
            $hops = array_reverse(array_map('trim', explode(',', (string)$_SERVER['HTTP_X_FORWARDED_FOR'])));
            foreach (array_slice($hops, 0, 10) as $hop) {
                if (filter_var($hop, FILTER_VALIDATE_IP) === false) {
                    break; // entrée malformée : on ne remonte pas plus loin dans une chaîne non fiable
                }
                if (filter_var($hop, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) !== false) {
                    return substr($hop, 0, 45);
                }
            }
        }
        $real = trim((string)($_SERVER['HTTP_X_REAL_IP'] ?? ''));
        if ($real !== '' && filter_var($real, FILTER_VALIDATE_IP) !== false) {
            return substr($real, 0, 45);
        }
    }

    if ($remote !== '' && filter_var($remote, FILTER_VALIDATE_IP) !== false) {
        return substr($remote, 0, 45);
    }
    return 'unknown';
}

/**
 * Clé IP pour la limitation de débit : IPv4 complète, IPv6 agrégée au préfixe /64
 * (un abonné IPv6 dispose d'un /64 entier ; sans agrégation chaque requête aurait sa propre clé).
 */
function eq_client_ip_bucket(): string
{
    return eq_ip_bucket_of(eq_client_ip());
}

/** Bucket de limitation pour une IP donnée (utilisé aussi par le déblocage admin). */
function eq_ip_bucket_of(string $ip): string
{
    if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6)) {
        $bin = @inet_pton($ip);
        // IPv4 mappée (::ffff:a.b.c.d, socket double pile) : on garde l'IPv4 complète
        if ($bin !== false && strlen($bin) === 16 && substr($bin, 0, 12) === str_repeat("\0", 10) . "\xFF\xFF") {
            return (string)inet_ntop(substr($bin, 12));
        }
        if ($bin !== false && strlen($bin) === 16) {
            return bin2hex(substr($bin, 0, 8)) . '::/64';
        }
    }
    return $ip;
}

/**
 * Retourne le User-Agent client nettoyé et tronqué à 255 caractères.
 *
 * @return string User-Agent sans caractères de contrôle
 */
function eq_client_user_agent(): string
{
    $ua = (string)($_SERVER['HTTP_USER_AGENT'] ?? '');
    $ua = (string)preg_replace('/[\x00-\x1F\x7F]+/', ' ', $ua);
    $ua = trim($ua);
    return function_exists('mb_substr') ? mb_substr($ua, 0, 255, 'UTF-8') : substr($ua, 0, 255);
}

/**
 * Écrit un événement de connexion dans le journal de secours fichier (storage/logs/auth-fallback.log)
 * lorsque la table SQL `logs_connexion` est indisponible.
 *
 * @param array<string, mixed> $entry Entrée normalisée
 * @return void
 */
function eq_log_auth_fallback_file(array $entry): void
{
    try {
        $dir = dirname(__DIR__) . '/storage/logs';
        if (!is_dir($dir)) {
            @mkdir($dir, 0750, true);
        }
        $file = $dir . '/auth-fallback.log';
        if (is_file($file) && (int)@filesize($file) > EQ_AUTH_FALLBACK_LOG_MAX_BYTES) {
            @rename($file, $file . '.1');
        }
        $line = json_encode($entry, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) . "\n";
        @file_put_contents($file, $line, FILE_APPEND | LOCK_EX);
    } catch (Throwable $e) {
        // Ne bloque jamais l'authentification
    }
}

/**
 * Journalise toute tentative de connexion / sécurité (succès OU échec) dans `logs_connexion`.
 *
 * Événements standards :
 *   - `login_eleve`, `login_admin`, `register`, `pin_admin`, `gate_unlock`, `rate_limit`, `logout`
 *
 * @param string $event   Code d'événement (≤ 40 car.)
 * @param bool   $success true si la tentative a réussi, false si échec ou blocage
 * @param array{
 *   role?: ?string,
 *   email?: ?string,
 *   userId?: ?int,
 *   reason?: ?string,
 *   counter?: ?int,
 *   ip?: ?string,
 *   userAgent?: ?string
 * } $ctx Contexte enrichi (aucun mot de passe ni jeton ne doit jamais y figurer)
 * @return void
 */
function eq_log_auth_event(string $event, bool $success, array $ctx = []): void
{
    $sub = static fn(string $s, int $len): string => function_exists('mb_substr') ? mb_substr($s, 0, $len, 'UTF-8') : substr($s, 0, $len);

    $cleanEvent = $sub(trim($event) ?: 'unknown', 40);
    $role = isset($ctx['role']) && $ctx['role'] !== '' ? $sub(trim((string)$ctx['role']), 20) : null;
    $email = isset($ctx['email']) && $ctx['email'] !== '' ? $sub(strtolower(trim((string)$ctx['email'])), 191) : null;
    $userId = isset($ctx['userId']) && (int)$ctx['userId'] > 0 ? (int)$ctx['userId'] : null;
    // V-29 : IP tronquée (IPv4 /24, IPv6 /48) dans les nouvelles lignes ; réglage admin logTruncateIp
    $ip = isset($ctx['ip']) && $ctx['ip'] !== '' ? substr(trim((string)$ctx['ip']), 0, 45) : eq_client_ip();
    // I2 : clé du compteur (HMAC de l'IP COMPLÈTE) conservée pour pouvoir débloquer depuis la ligne tronquée
    $counterKey = (function_exists('eq_counter_hash') && filter_var($ip, FILTER_VALIDATE_IP) !== false)
        ? eq_counter_hash(eq_ip_bucket_of($ip)) : null;
    $ip = substr(function_exists('eq_log_ip') ? eq_log_ip($ip) : $ip, 0, 45);
    $ua = isset($ctx['userAgent']) ? $sub(trim((string)$ctx['userAgent']), 255) : eq_client_user_agent();
    $reason = isset($ctx['reason']) && $ctx['reason'] !== '' ? $sub(trim((string)$ctx['reason']), 120) : ($success ? 'ok' : null);
    $counter = isset($ctx['counter']) && $ctx['counter'] !== null ? max(0, (int)$ctx['counter']) : null;
    $now = eq_now();

    try {
        try {
            eq_query(
                'INSERT INTO logs_connexion '
                . '(cree_le, evenement, succes, role_cible, email_tente, joueur_id, ip, user_agent, raison, compteur_fenetre, cle_compteur) '
                . 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [$now, $cleanEvent, $success ? 1 : 0, $role, $email, $userId, $ip, $ua, $reason, $counter, $counterKey]
            );
        } catch (Throwable $e) {
            // Colonne cle_compteur absente (migration non encore passée) : insertion sans la clé
            eq_query(
                'INSERT INTO logs_connexion '
                . '(cree_le, evenement, succes, role_cible, email_tente, joueur_id, ip, user_agent, raison, compteur_fenetre) '
                . 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [$now, $cleanEvent, $success ? 1 : 0, $role, $email, $userId, $ip, $ua, $reason, $counter]
            );
        }
        // RGPD (limitation de conservation) : purge planifiée (au plus une fois par 20 h, avec verrou),
        // déclenchée par ~1 écriture sur 25 ou par la connexion d'un admin ; durées réglables en admin.
        if (mt_rand(1, 25) === 1 && function_exists('eq_retention_maybe_run')) {
            eq_retention_maybe_run();
        }
    } catch (Throwable $e) {
        eq_log_auth_fallback_file([
            'cree_le'          => $now,
            'evenement'        => $cleanEvent,
            'succes'           => $success,
            'role_cible'       => $role,
            'email_tente'      => $email,
            'joueur_id'        => $userId,
            'ip'               => $ip,
            'user_agent'       => $ua,
            'raison'           => $reason,
            'compteur_fenetre' => $counter,
        ]);
    }
}

/**
 * Insère uniquement dans la table SQL `logs_audit` (sans toucher au miroir JSON `admin_audit`).
 *
 * @param string      $actor  Acteur (e-mail admin ou système)
 * @param string      $action Code d'action (ex. question_create, catalog_update, login_admin)
 * @param string      $detail Détail lisible
 * @param string|null $target Cible optionnelle (ex. matiere:maths, question#42)
 * @return void
 */
function eq_log_audit_sql_only(string $actor, string $action, string $detail = '', ?string $target = null): void
{
    $sub = static fn(string $s, int $len): string => function_exists('mb_substr') ? mb_substr($s, 0, $len, 'UTF-8') : substr($s, 0, $len);
    try {
        eq_query(
            'INSERT INTO logs_audit (cree_le, acteur, action, cible, detail, ip) VALUES (?, ?, ?, ?, ?, ?)',
            [
                eq_now(),
                $sub(trim($actor) ?: 'anonyme', 191),
                $sub(trim($action) ?: 'event', 60),
                $target !== null && $target !== '' ? $sub(trim($target), 120) : null,
                $sub(trim($detail), 2000),
                function_exists('eq_log_ip') ? eq_log_ip(eq_client_ip()) : eq_client_ip(),
            ]
        );
    } catch (Throwable $e) {
        // Table logs_audit pas encore migrée : ne bloque jamais l'action principale
    }
}

/**
 * Enregistre une entrée d'audit administratif à la fois dans `logs_audit` (SQL complet)
 * et dans `configuration_globale.admin_audit` (miroir rétrocompatible 100 entrées).
 *
 * @param string      $actor  Acteur (e-mail admin)
 * @param string      $action Code d'action
 * @param string      $detail Détail descriptif
 * @param string|null $target Identifiant de cible optionnel
 * @return void
 */
function eq_log_audit_event(string $actor, string $action, string $detail = '', ?string $target = null): void
{
    eq_log_audit_sql_only($actor, $action, $detail, $target);
    if (function_exists('eq_append_server_audit')) {
        eq_append_server_audit($actor, $action, $detail, false);
    }
}

/**
 * Calcule le résumé brute-force et les KPI de sécurité sur les dernières 24 heures
 * ainsi que les alertes actives sur la fenêtre récente (IP et e-mails sous attaque).
 *
 * @param int $windowMinutes  Fenêtre de détection temps réel en minutes (défaut : 15)
 * @param int $alertThreshold Seuil d'échecs déclenchant une alerte (défaut : 5)
 * @return array{
 *   windowMinutes: int,
 *   alertThreshold: int,
 *   stats24h: array{total: int, successes: int, failures: int, rateLimits: int, uniqueFailIps: int},
 *   suspectIps: array<int, array<string, mixed>>,
 *   suspectEmails: array<int, array<string, mixed>>,
 *   hasActiveAlert: bool
 * }
 */
function eq_bruteforce_summary(int $windowMinutes = 15, int $alertThreshold = 5): array
{
    $windowMinutes = max(5, min(1440, $windowMinutes));
    $alertThreshold = max(2, min(100, $alertThreshold));
    $since24h = date('Y-m-d H:i:s', time() - 86400);
    $sinceWin = date('Y-m-d H:i:s', time() - ($windowMinutes * 60));

    $out = [
        'windowMinutes'  => $windowMinutes,
        'alertThreshold' => $alertThreshold,
        'stats24h'       => [
            'total'         => 0,
            'successes'     => 0,
            'failures'      => 0,
            'rateLimits'    => 0,
            'uniqueFailIps' => 0,
        ],
        'suspectIps'     => [],
        'suspectEmails'  => [],
        'hasActiveAlert' => false,
    ];

    try {
        $kpi = eq_query(
            'SELECT COUNT(*) AS total, '
            . 'SUM(CASE WHEN succes = 1 THEN 1 ELSE 0 END) AS successes, '
            . 'SUM(CASE WHEN succes = 0 THEN 1 ELSE 0 END) AS failures, '
            . "SUM(CASE WHEN evenement = 'rate_limit' OR raison = 'rate_limited' THEN 1 ELSE 0 END) AS rate_limits, "
            . 'COUNT(DISTINCT CASE WHEN succes = 0 THEN ip ELSE NULL END) AS unique_fail_ips '
            . 'FROM logs_connexion WHERE cree_le >= ?',
            [$since24h]
        )->fetch();
        if ($kpi) {
            $out['stats24h'] = [
                'total'         => (int)$kpi['total'],
                'successes'     => (int)$kpi['successes'],
                'failures'      => (int)$kpi['failures'],
                'rateLimits'    => (int)$kpi['rate_limits'],
                'uniqueFailIps' => (int)$kpi['unique_fail_ips'],
            ];
        }

        $ips = eq_query(
            'SELECT ip, COUNT(*) AS failures, COUNT(DISTINCT email_tente) AS emails_targeted, '
            . 'MAX(cree_le) AS last_attempt, MAX(compteur_fenetre) AS max_counter, '
            . 'SUBSTRING_INDEX(GROUP_CONCAT(DISTINCT cle_compteur SEPARATOR \',\'), \',\', 5) AS counter_keys '
            . 'FROM logs_connexion '
            . 'WHERE succes = 0 AND cree_le >= ? '
            . 'GROUP BY ip HAVING COUNT(*) >= ? '
            . 'ORDER BY failures DESC, last_attempt DESC LIMIT 25',
            [$sinceWin, $alertThreshold]
        )->fetchAll();
        foreach ($ips as $r) {
            $out['suspectIps'][] = [
                'ip'             => (string)$r['ip'],
                'failures'       => (int)$r['failures'],
                'emailsTargeted' => (int)$r['emails_targeted'],
                'lastAttempt'    => (string)$r['last_attempt'],
                'maxCounter'     => $r['max_counter'] !== null ? (int)$r['max_counter'] : null,
                'counterKeys'    => (string)($r['counter_keys'] ?? ''),
            ];
        }

        $emails = eq_query(
            'SELECT email_tente, COUNT(*) AS failures, COUNT(DISTINCT ip) AS ips_count, MAX(cree_le) AS last_attempt '
            . 'FROM logs_connexion '
            . "WHERE succes = 0 AND email_tente IS NOT NULL AND email_tente <> '' AND cree_le >= ? "
            . 'GROUP BY email_tente HAVING COUNT(*) >= ? '
            . 'ORDER BY failures DESC, last_attempt DESC LIMIT 25',
            [$sinceWin, $alertThreshold]
        )->fetchAll();
        foreach ($emails as $r) {
            $out['suspectEmails'][] = [
                'email'       => (string)$r['email_tente'],
                'failures'    => (int)$r['failures'],
                'ipsCount'    => (int)$r['ips_count'],
                'lastAttempt' => (string)$r['last_attempt'],
            ];
        }

        $out['hasActiveAlert'] = (count($out['suspectIps']) > 0 || count($out['suspectEmails']) > 0);
    } catch (Throwable $e) {
        // Table non migrée
    }

    return $out;
}

/**
 * Liste paginée et filtrable du journal `logs_connexion` pour le panneau admin.
 *
 * @param array<string, mixed> $filters Filtres optionnels : succes ('0'|'1'), evenement, ip, email, q, sinceHours
 * @param int                  $limit   Nombre de lignes (1..200)
 * @param int                  $offset  Décalage de pagination
 * @return array{items: array<int, array<string, mixed>>, total: int}
 */
function eq_list_auth_logs(array $filters = [], int $limit = 100, int $offset = 0): array
{
    $limit = max(1, min(200, $limit));
    $offset = max(0, $offset);
    $where = [];
    $params = [];

    if (isset($filters['succes']) && ($filters['succes'] === '0' || $filters['succes'] === '1' || is_bool($filters['succes']) || is_int($filters['succes']))) {
        $where[] = 'succes = ?';
        $params[] = ((string)$filters['succes'] === '1' || $filters['succes'] === true || $filters['succes'] === 1) ? 1 : 0;
    }
    if (!empty($filters['evenement']) && is_string($filters['evenement'])) {
        $where[] = 'evenement = ?';
        $params[] = trim($filters['evenement']);
    }
    if (!empty($filters['ip']) && is_string($filters['ip'])) {
        $where[] = 'ip LIKE ?';
        $params[] = eq_like_pattern((string)$filters['ip']);
    }
    if (!empty($filters['email']) && is_string($filters['email'])) {
        $where[] = 'email_tente LIKE ?';
        $params[] = eq_like_pattern(strtolower((string)$filters['email']));
    }
    if (!empty($filters['q']) && is_string($filters['q'])) {
        $q = eq_like_pattern((string)$filters['q']);
        $where[] = '(ip LIKE ? OR email_tente LIKE ? OR raison LIKE ? OR user_agent LIKE ?)';
        array_push($params, $q, $q, $q, $q);
    }
    if (!empty($filters['sinceHours']) && is_numeric($filters['sinceHours'])) {
        $hours = max(1, min(8760, (int)$filters['sinceHours']));
        $where[] = 'cree_le >= ?';
        $params[] = date('Y-m-d H:i:s', time() - ($hours * 3600));
    }

    $whereSql = $where ? (' WHERE ' . implode(' AND ', $where)) : '';
    try {
        $total = (int)eq_query('SELECT COUNT(*) FROM logs_connexion' . $whereSql, $params)->fetchColumn();
        $sql = 'SELECT id, cree_le, evenement, succes, role_cible, email_tente, joueur_id, ip, user_agent, raison, compteur_fenetre, cle_compteur '
            . 'FROM logs_connexion' . $whereSql . ' ORDER BY id DESC LIMIT ' . $limit . ' OFFSET ' . $offset;
        $rows = eq_query($sql, $params)->fetchAll();
        foreach ($rows as &$r) {
            $r['id'] = (int)$r['id'];
            $r['succes'] = (bool)$r['succes'];
            $r['joueur_id'] = $r['joueur_id'] !== null ? (int)$r['joueur_id'] : null;
            $r['compteur_fenetre'] = $r['compteur_fenetre'] !== null ? (int)$r['compteur_fenetre'] : null;
        }
        unset($r);
        return ['items' => $rows, 'total' => $total];
    } catch (Throwable $e) {
        return ['items' => [], 'total' => 0];
    }
}

/**
 * Liste paginée et filtrable du journal d'audit administratif `logs_audit`.
 *
 * @param array<string, mixed> $filters Filtres : action, acteur, q
 * @param int                  $limit   Nombre de lignes (1..200)
 * @param int                  $offset  Décalage de pagination
 * @return array{items: array<int, array<string, mixed>>, total: int}
 */
function eq_list_audit_logs(array $filters = [], int $limit = 100, int $offset = 0): array
{
    $limit = max(1, min(200, $limit));
    $offset = max(0, $offset);
    $where = [];
    $params = [];

    if (!empty($filters['action']) && is_string($filters['action'])) {
        $where[] = 'action = ?';
        $params[] = trim($filters['action']);
    }
    if (!empty($filters['acteur']) && is_string($filters['acteur'])) {
        $where[] = 'acteur LIKE ?';
        $params[] = eq_like_pattern((string)$filters['acteur']);
    }
    if (!empty($filters['q']) && is_string($filters['q'])) {
        $q = eq_like_pattern((string)$filters['q']);
        $where[] = '(acteur LIKE ? OR action LIKE ? OR cible LIKE ? OR detail LIKE ? OR ip LIKE ?)';
        array_push($params, $q, $q, $q, $q, $q);
    }

    $whereSql = $where ? (' WHERE ' . implode(' AND ', $where)) : '';
    try {
        $total = (int)eq_query('SELECT COUNT(*) FROM logs_audit' . $whereSql, $params)->fetchColumn();
        $sql = 'SELECT id, cree_le, acteur, action, cible, detail, ip '
            . 'FROM logs_audit' . $whereSql . ' ORDER BY id DESC LIMIT ' . $limit . ' OFFSET ' . $offset;
        $rows = eq_query($sql, $params)->fetchAll();
        foreach ($rows as &$r) {
            $r['id'] = (int)$r['id'];
        }
        unset($r);
        return ['items' => $rows, 'total' => $total];
    } catch (Throwable $e) {
        return ['items' => [], 'total' => 0];
    }
}

/**
 * Lève les verrous de limitation de débit (kv_counters) pour une IP et/ou un e-mail donné.
 *
 * @param string|null $ip    Adresse IP à débloquer (ou null)
 * @param string|null $email E-mail à débloquer (ou null)
 * @return int Nombre de compteurs supprimés
 */
function eq_clear_bruteforce_lock(?string $ip = null, ?string $email = null, ?string $counterKey = null): int
{
    // Les clés DOIVENT rester alignées sur celles construites dans api/auth.php, api/gate.php,
    // api/ai.php et api/quiz.php (bucket IP : IPv4 complète / préfixe IPv6 /64).
    $keys = [];
    $prefixes = [];
    // I2 : clés HMAC stockées dans le journal (IP tronquée) ; sans clé (anciennes lignes) : comportement d'origine
    $hashes = [];
    foreach (explode(',', (string)$counterKey) as $ck) {
        $ck = strtolower(trim($ck));
        if (preg_match('/^[0-9a-f]{40}$/', $ck) === 1) {
            $hashes[$ck] = true;
        }
    }
    if ($ip !== null && trim($ip) !== '' && !$hashes) {
        $hashes[eq_counter_hash(eq_ip_bucket_of(trim($ip)))] = true;
    }
    foreach (array_keys($hashes) as $h) {
        $keys[] = 'eq_login_ip:' . $h;
        $keys[] = 'eq_cls_join_ip:' . $h;
        $keys[] = 'eq_reg_ip:' . $h;
        $keys[] = 'eq_gate_ip:' . $h;
        $keys[] = 'eq_ai:ip_' . $h;
        $keys[] = 'eq_quiz:ip_' . $h;
        $keys[] = 'eq_quiz_day:ip_' . $h;
        $keys[] = 'eq_gate_global';
    }
    if ($email !== null && trim($email) !== '') {
        $mail = strtolower(trim($email));
        $h = eq_counter_hash($mail);
        $keys[] = 'eq_login_mailg:' . $h;
        $prefixes[] = 'eq_login_mail:' . $h . ':';
        $prefixes[] = 'eq_login_known:' . $h . ':';
        try {
            $uid = eq_query('SELECT id FROM joueurs WHERE email = ?', [$mail])->fetchColumn();
            if ($uid !== false) {
                $keys[] = 'eq_pin:' . (int)$uid;
                $keys[] = 'eq_pin_global';
            }
        } catch (Throwable $e) {
            // Table absente
        }
    }
    if (!$keys && !$prefixes) {
        return 0;
    }
    $deleted = 0;
    try {
        if ($keys) {
            $placeholders = implode(', ', array_fill(0, count($keys), '?'));
            $deleted += eq_query("DELETE FROM kv_counters WHERE `key` IN ($placeholders)", $keys)->rowCount();
        }
        foreach ($prefixes as $p) {
            // Préfixe hexadécimal (sha1) : aucun caractère joker LIKE possible
            $deleted += eq_query('DELETE FROM kv_counters WHERE `key` LIKE ?', [$p . '%'])->rowCount();
        }
    } catch (Throwable $e) {
        // Table absente
    }
    if (isset($_SESSION['eq_rl']) && is_array($_SESSION['eq_rl'])) {
        foreach (array_keys($_SESSION['eq_rl']) as $k) {
            $k = (string)$k;
            if (in_array($k, $keys, true)) {
                unset($_SESSION['eq_rl'][$k]);
                continue;
            }
            foreach ($prefixes as $p) {
                if (str_starts_with($k, $p)) {
                    unset($_SESSION['eq_rl'][$k]);
                }
            }
        }
    }
    return $deleted;
}

/**
 * Purge les journaux antérieurs à N jours (politique de rétention RGPD & optimisation stockage).
 *
 * @param int $days Nombre de jours à conserver (minimum 7, défaut 90)
 * @return array{deletedAuth: int, deletedAudit: int}
 */
function eq_purge_old_logs(int $days = 90): array
{
    $days = max(7, min(3650, $days));
    $cutoff = date('Y-m-d H:i:s', time() - ($days * 86400));
    $deletedAuth = 0;
    $deletedAudit = 0;
    try {
        $deletedAuth = eq_query('DELETE FROM logs_connexion WHERE cree_le < ?', [$cutoff])->rowCount();
    } catch (Throwable $e) {
        // Ignoré si table absente
    }
    try {
        $deletedAudit = eq_query('DELETE FROM logs_audit WHERE cree_le < ?', [$cutoff])->rowCount();
    } catch (Throwable $e) {
        // Ignoré si table absente
    }
    // Clés `auth` / `audit` attendues par api/logs.php et js/admin/logs-panel.js
    return ['auth' => $deletedAuth, 'audit' => $deletedAudit, 'deletedAuth' => $deletedAuth, 'deletedAudit' => $deletedAudit];
}

/**
 * RGPD (droit à l'effacement) : supprime les traces de connexion d'un compte supprimé
 * (par identifiant et par e-mail tenté) et anonymise l'acteur dans le journal d'audit.
 */
function eq_erase_account_logs(int $userId, string $email): void
{
    $email = strtolower(trim($email));
    try {
        eq_query('DELETE FROM logs_connexion WHERE joueur_id = ? OR email_tente = ?', [$userId, $email]);
    } catch (Throwable $e) {
        // Table absente
    }
    try {
        eq_query("UPDATE logs_audit SET acteur = 'compte-supprime', ip = NULL WHERE acteur = ?", [$email]);
    } catch (Throwable $e) {
        // Table absente
    }
}
