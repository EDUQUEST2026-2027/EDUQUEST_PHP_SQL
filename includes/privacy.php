<?php
/* =============================================================================
   PRIVACY.PHP — EDUQUEST v3.4.0 — Données personnelles : export, effacement, conservation
   -----------------------------------------------------------------------------
   Lot 6 de l'audit du 17/12/2026 (V-09, V-12, V-29, V-43) :
     - clé de compteur HMAC (plus de sha1 non salé de l'e-mail ni de l'IP) ;
     - troncature de l'IP stockée dans les journaux (IPv4 /24, IPv6 /48) ;
     - export des données d'un compte (droit d'accès / portabilité) ;
     - effacement COMPLET d'un compte (routine unique, utilisée par l'admin, par
       « Supprimer mon compte » et par la purge des comptes inactifs) ;
     - conservation : durées réglables dans Admin → Réglages du site, purge
       planifiée avec verrou, aperçu et lancement manuel depuis l'admin.
   Tous les réglages sont des clés de siteConfig (configuration_site).
   ============================================================================= */

declare(strict_types=1);

/** Marqueur qui remplace l'e-mail d'un compte effacé dans les journaux et colonnes de provenance. */
function eq_erased_marker(int $uid): string
{
    return '[compte supprimé #' . $uid . ']';
}

/* ---------------------------------------------------------------------------
   Lecture des réglages (siteConfig, valeurs bornées côté serveur)
   --------------------------------------------------------------------------- */

/** Entier de siteConfig borné à [$min, $max] ; valeur non numérique → $default. */
function eq_privacy_int(string $key, int $default, int $min, int $max): int
{
    $raw = function_exists('eq_site_config') ? eq_site_config($key, $default) : $default;
    if (!is_numeric($raw)) {
        return $default;
    }
    return max($min, min($max, (int)$raw));
}

/** Booléen de siteConfig (absent → $default ; false, 0, "0", "false" → faux). */
function eq_privacy_bool(string $key, bool $default): bool
{
    $raw = function_exists('eq_site_config') ? eq_site_config($key, $default) : $default;
    if ($raw === false || $raw === 0 || $raw === '0' || $raw === 'false') {
        return false;
    }
    if ($raw === true || $raw === 1 || $raw === '1' || $raw === 'true') {
        return true;
    }
    return $default;
}

/** Durée de conservation des journaux de sécurité, en jours (réglage `logRetentionDays`, 30 à 730, 365 par défaut). */
function eq_log_retention_days(): int
{
    return eq_privacy_int('logRetentionDays', EQ_LOG_RETENTION_DAYS, 30, 730);
}

/** Tronquer les adresses IP écrites dans les journaux (réglage `logTruncateIp`, activé par défaut). */
function eq_log_ip_truncation_enabled(): bool
{
    return eq_privacy_bool('logTruncateIp', true);
}

/** Purge des comptes ÉLÈVES inactifs : nombre de mois (réglage `inactiveStudentPurgeMonths`) ; 0 = désactivée. */
function eq_inactive_purge_months(): int
{
    $m = eq_privacy_int('inactiveStudentPurgeMonths', 0, 0, 120);
    return ($m > 0 && $m < 6) ? 6 : $m;
}

/** Durée de conservation des messages enseignants, en jours (réglage `teacherMessageRetentionDays`) ; 0 = illimitée. */
function eq_teacher_message_retention_days(): int
{
    $d = eq_privacy_int('teacherMessageRetentionDays', 0, 0, 3650);
    return ($d > 0 && $d < 30) ? 30 : $d;
}

/* ---------------------------------------------------------------------------
   IP tronquée pour les journaux (V-29)
   --------------------------------------------------------------------------- */

/**
 * Adresse IP telle qu'elle est ÉCRITE dans les journaux : IPv4 tronquée au /24 (a.b.c.0), IPv6 au /48
 * (trois premiers groupes, suivis de « :: »). Sans effet si le réglage est désactivé ou l'IP invalide.
 */
function eq_log_ip(string $ip): string
{
    $ip = trim($ip);
    if ($ip === '' || !eq_log_ip_truncation_enabled()) {
        return $ip;
    }
    if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)) {
        $p = explode('.', $ip);
        return $p[0] . '.' . $p[1] . '.' . $p[2] . '.0';
    }
    $bin = filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) ? @inet_pton($ip) : false;
    if ($bin === false || strlen($bin) !== 16) {
        return $ip;
    }
    // IPv4 mappée (::ffff:a.b.c.d) : on applique le /24 à l'IPv4
    if (substr($bin, 0, 12) === str_repeat("\0", 10) . "\xFF\xFF") {
        $p = explode('.', (string)inet_ntop(substr($bin, 12)));
        return count($p) === 4 ? $p[0] . '.' . $p[1] . '.' . $p[2] . '.0' : $ip;
    }
    return (string)inet_ntop(substr($bin, 0, 6) . str_repeat("\0", 10));
}

/* ---------------------------------------------------------------------------
   Clés de compteurs (V-43) : HMAC avec un secret serveur au lieu de sha1
   --------------------------------------------------------------------------- */

/**
 * Empreinte d'un identifiant (e-mail, IP) pour une clé de `kv_counters`. HMAC-SHA256 tronqué à 40
 * caractères hexadécimaux, avec le secret serveur (hors du dépôt) : la table ne permet plus de retrouver
 * un e-mail ou une IP par dictionnaire. Changer de clé remet les compteurs à zéro (sans conséquence).
 */
function eq_counter_hash(string $value): string
{
    static $secret = null;
    if ($secret === null) {
        $secret = function_exists('eq_remember_secret') ? eq_remember_secret() : '';
        if ($secret === '') {
            $cfg = function_exists('eq_config') ? eq_config() : [];
            $secret = 'eq-ctr|' . (string)($cfg['database'] ?? '') . '|' . (string)($cfg['username'] ?? '') . '|' . (string)($cfg['password'] ?? '');
        }
    }
    return substr(hash_hmac('sha256', 'eq-ctr-v1|' . $value, $secret), 0, 40);
}

/** Incrémente un compteur de $amount (au lieu de 1) ; fenêtre fixée à la création. Renvoie la nouvelle valeur. */
function eq_counter_add(string $key, int $amount, int $windowSeconds): int
{
    $now = time();
    $amount = max(0, $amount);
    try {
        eq_query('DELETE FROM kv_counters WHERE `key` = ? AND expires_at <= ?', [$key, $now]);
        eq_query(
            'INSERT INTO kv_counters (`key`, `value`, expires_at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE `value` = `value` + VALUES(`value`)',
            [$key, $amount, $now + max(1, $windowSeconds)]
        );
        return eq_counter_get($key);
    } catch (Throwable $e) {
        return $amount;
    }
}

/* ---------------------------------------------------------------------------
   Effacement complet d'un compte (V-09)
   --------------------------------------------------------------------------- */

/** Exécute une requête de nettoyage sans jamais interrompre l'effacement (table ou colonne absente). */
function eq_privacy_try(string $sql, array $params = []): int
{
    try {
        return eq_query($sql, $params)->rowCount();
    } catch (Throwable $e) {
        return 0;
    }
}

/**
 * Efface TOUTES les traces d'un compte : ligne `joueurs` (les tables liées partent par ON DELETE CASCADE),
 * signalements, historique de réponses, tables n8n, provenance dans la banque de questions (`cree_par`,
 * `traite_par`), journaux de connexion, e-mail dans `logs_audit.detail`, miroir JSON `admin_audit`,
 * compteurs de limitation liés. Les classes d'un enseignant sont archivées (jamais supprimées) et
 * détachées de lui. Ne gère NI la session NI les cookies : c'est à l'appelant.
 *
 * Reste volontairement hors périmètre : `storage/logs/auth-fallback.log` (journal de secours fichier,
 * écrit seulement si la base est injoignable) est purgé par ancienneté (voir eq_retention_run).
 *
 * @param array<string, mixed> $target Ligne du compte (au minimum id et email)
 * @return array{uid: int, ok: bool}
 * @throws Throwable si la suppression de la ligne `joueurs` échoue (transaction annulée)
 */
function eq_erase_account(array $target): array
{
    $uid = (int)($target['id'] ?? 0);
    $email = strtolower(trim((string)($target['email'] ?? '')));
    if ($uid <= 0) {
        return ['uid' => 0, 'ok' => false];
    }
    $marker = eq_erased_marker($uid);
    $pdo = eq_pdo();

    $pdo->beginTransaction();
    try {
        // Données sans clé étrangère vers joueurs : à supprimer explicitement
        eq_privacy_try('DELETE FROM signalements_questions WHERE joueur_id = ?', [$uid]);
        eq_privacy_try('DELETE FROM questions_historique WHERE user_id = ?', [$uid]);
        if ($email !== '') {
            eq_privacy_try('UPDATE questions_bank SET cree_par = ? WHERE cree_par = ?', [$marker, $email]);
            eq_privacy_try('UPDATE signalements_questions SET traite_par = ? WHERE traite_par = ?', [$marker, $email]);
        }
        // Classes d'un enseignant : conservées mais archivées et détachées (aucun code actif sans responsable)
        eq_privacy_try('UPDATE classes_groupes SET prof_id = NULL, actif = 0, archivee = 1 WHERE prof_id = ?', [$uid]);
        eq_query('DELETE FROM joueurs WHERE id = ?', [$uid]);
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }

    // Tables n8n optionnelles (hors transaction : ne bloquent jamais l'effacement si absentes)
    foreach (['profils', 'questions_historique'] as $n8nTable) {
        try {
            eq_query('DELETE FROM ' . eq_sql_ident($n8nTable) . ' WHERE user_id = ?', [(string)$uid]);
        } catch (Throwable $e) {
            // Table n8n facultative
        }
    }

    if ($email !== '') {
        // Journaux de connexion (par identifiant et par e-mail tenté) + acteur du journal d'audit
        if (function_exists('eq_erase_account_logs')) {
            eq_erase_account_logs($uid, $email);
        }
        // E-mail cité dans le détail d'un journal d'audit (ex. « Note enregistrée pour x@y.fr »)
        eq_privacy_try(
            'UPDATE logs_audit SET detail = REPLACE(detail, ?, ?) WHERE detail LIKE ?',
            [$email, $marker, eq_like_pattern($email)]
        );
        eq_privacy_try(
            'UPDATE logs_audit SET cible = REPLACE(cible, ?, ?) WHERE cible LIKE ?',
            [$email, $marker, eq_like_pattern($email)]
        );
        eq_erase_email_from_audit_mirror($email, $marker);
    }
    eq_erase_account_counters($uid, $email);
    return ['uid' => $uid, 'ok' => true];
}

/** Retire l'e-mail du miroir JSON `configuration_globale.admin_audit` (100 dernières entrées). */
function eq_erase_email_from_audit_mirror(string $email, string $marker): void
{
    try {
        $log = eq_get_global_json('admin_audit');
        if (!is_array($log) || !$log) {
            return;
        }
        $changed = false;
        foreach ($log as &$entry) {
            if (!is_array($entry)) {
                continue;
            }
            foreach (['actor', 'detail'] as $field) {
                if (isset($entry[$field]) && is_string($entry[$field]) && stripos($entry[$field], $email) !== false) {
                    $entry[$field] = $field === 'actor'
                        ? 'compte-supprime'
                        : str_ireplace($email, $marker, $entry[$field]);
                    $changed = true;
                }
            }
        }
        unset($entry);
        if ($changed) {
            eq_set_global('admin_audit', json_encode($log, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
        }
    } catch (Throwable $e) {
        // L'effacement principal a déjà eu lieu
    }
}

/** Supprime les compteurs de limitation (kv_counters) liés à un compte : par e-mail (HMAC et ancien sha1) et par identifiant. */
function eq_erase_account_counters(int $uid, string $email): void
{
    $exact = [
        'eq_prof:' . $uid, 'eq_pin:' . $uid, 'eq_sync:' . $uid,
        'eq_quiz:u_' . $uid, 'eq_quiz_day:u_' . $uid, 'eq_ai:u_' . $uid, 'eq_ai_day:u_' . $uid, 'eq_report:u_' . $uid,
    ];
    $prefixes = ['eq_day_xp:' . $uid . ':', 'eq_day_coins:' . $uid . ':'];
    if ($email !== '') {
        foreach ([eq_counter_hash($email), sha1($email)] as $h) {
            $exact[] = 'eq_login_mailg:' . $h;
            $prefixes[] = 'eq_login_mail:' . $h . ':';
            $prefixes[] = 'eq_login_known:' . $h . ':';
        }
    }
    try {
        $ph = implode(', ', array_fill(0, count($exact), '?'));
        eq_query("DELETE FROM kv_counters WHERE `key` IN ($ph)", $exact);
        foreach ($prefixes as $p) {
            // Préfixes composés de chiffres, de « : » et d'hexadécimal : aucun joker LIKE possible
            eq_query('DELETE FROM kv_counters WHERE `key` LIKE ?', [$p . '%']);
        }
    } catch (Throwable $e) {
        // Table absente
    }
}

/* ---------------------------------------------------------------------------
   Export des données d'un compte (V-12)
   --------------------------------------------------------------------------- */

/**
 * Toutes les données personnelles d'un compte, prêtes à être sérialisées en JSON. Jamais de hash de mot
 * de passe, de jeton « rester connecté » ni de secret. Les notes pédagogiques privées des enseignants
 * ne sont pas incluses (elles restent accessibles sur demande auprès du responsable de traitement).
 *
 * @param array<string, mixed> $user Compte connecté (eq_current_user())
 * @return array<string, mixed>
 */
function eq_export_account_data(array $user): array
{
    $uid = (int)$user['id'];
    $email = strtolower((string)$user['email']);
    $rows = static function (string $sql, array $params = []): array {
        try {
            return eq_query($sql, $params)->fetchAll();
        } catch (Throwable $e) {
            return [];
        }
    };

    $account = $rows(
        'SELECT id, email, username, role, statut, niveau, filiere, xp, coins, streak, max_streak, cree_le, derniere_cnx FROM joueurs WHERE id = ?',
        [$uid]
    )[0] ?? [];

    $data = [
        'exportVersion' => 1,
        'exportedAt'    => gmdate('Y-m-d\TH:i:s\Z'),
        'service'       => 'EduQuest',
        'compte'        => $account,
        'options'       => $rows('SELECT cle, valeur, modifie_le FROM parametres WHERE joueur_id = ? ORDER BY cle LIMIT 500', [$uid]),
        'progression'   => $rows('SELECT matiere, niveau, niveau_num, etoiles, debloque, termine_le, modifie_le FROM progression WHERE joueur_id = ? ORDER BY matiere, niveau, niveau_num LIMIT 20000', [$uid]),
        'quetes'        => $rows('SELECT date_quete, quetes_json, bonus_reclame FROM quetes_journalieres WHERE joueur_id = ? ORDER BY date_quete DESC LIMIT 400', [$uid]),
        'inventaire'    => $rows('SELECT item_id, categorie, quantite, equipe, obtenu_le FROM inventaire WHERE joueur_id = ? ORDER BY item_id LIMIT 1000', [$uid]),
        'donneesJeu'    => $rows('SELECT cle, valeur, modifie_le FROM donnees_joueur WHERE joueur_id = ? ORDER BY cle LIMIT 200', [$uid]),
        'historiqueReponses' => $rows('SELECT question_id, correct, cree_le FROM questions_historique WHERE user_id = ? ORDER BY id DESC LIMIT 20000', [$uid]),
        'classes'       => $rows(
            'SELECT cg.nom, cg.niveau_defaut, cg.annee_scolaire, cm.rejoint_le
             FROM classes_membres cm JOIN classes_groupes cg ON cg.id = cm.classe_id
             WHERE cm.joueur_id = ? ORDER BY cm.rejoint_le DESC LIMIT 500',
            [$uid]
        ),
        'invitationsEnAttente' => $rows(
            'SELECT cg.nom, ci.cree_le FROM classes_invitations ci JOIN classes_groupes cg ON cg.id = ci.classe_id WHERE ci.joueur_id = ? LIMIT 200',
            [$uid]
        ),
        'devoirs'       => $rows(
            'SELECT dm.titre, dm.matiere, dm.niveau, ds.statut, ds.progression_courante, ds.termine_le, ds.modifie_le
             FROM devoirs_suivi ds JOIN devoirs_missions dm ON dm.id = ds.devoir_id
             WHERE ds.joueur_id = ? ORDER BY ds.modifie_le DESC LIMIT 1000',
            [$uid]
        ),
        'messagesRecus' => $rows(
            'SELECT mp.titre, mp.contenu, mp.categorie, mp.cree_le, (mpl.lu_le IS NOT NULL) AS lu, mpl.lu_le
             FROM messages_prof mp
             LEFT JOIN messages_prof_lus mpl ON mpl.message_id = mp.id AND mpl.joueur_id = ?
             WHERE mp.joueur_id = ?
                OR (mp.joueur_id IS NULL AND mp.classe_id IN (SELECT classe_id FROM classes_membres WHERE joueur_id = ?))
             ORDER BY mp.cree_le DESC LIMIT 2000',
            [$uid, $uid, $uid]
        ),
        'signalements'  => $rows(
            'SELECT matiere_id, niveau, question_extrait, motif, commentaire, statut, cree_le, traite_le FROM signalements_questions WHERE joueur_id = ? ORDER BY id DESC LIMIT 1000',
            [$uid]
        ),
        'journauxConnexion' => $rows(
            'SELECT cree_le, evenement, succes, ip, user_agent, raison FROM logs_connexion WHERE joueur_id = ? OR (email_tente = ? AND succes = 1) ORDER BY id DESC LIMIT 2000',
            [$uid, $email]
        ),
        'appareilsConnectes' => $rows(
            'SELECT cree_le, dernier_usage_le, expire_le, user_agent FROM sessions_appareils WHERE joueur_id = ? ORDER BY cree_le DESC LIMIT 100',
            [$uid]
        ),
    ];

    if (in_array((string)$user['role'], ['enseignant', 'admin'], true)) {
        $count = static function (string $sql, array $p) use ($rows): int {
            $r = $rows($sql, $p);
            return $r ? (int)array_values($r[0])[0] : 0;
        };
        $data['enseignant'] = [
            'classesCreees'     => $rows('SELECT nom, niveau_defaut, annee_scolaire, cree_le, archivee FROM classes_groupes WHERE prof_id = ? ORDER BY cree_le DESC LIMIT 500', [$uid]),
            'messagesEnvoyes'   => $count('SELECT COUNT(*) FROM messages_prof WHERE prof_id = ?', [$uid]),
            'devoirsCrees'      => $count('SELECT COUNT(*) FROM devoirs_missions WHERE prof_id = ?', [$uid]),
            'notesRedigees'     => $count('SELECT COUNT(*) FROM notes_enseignant WHERE prof_id = ?', [$uid]),
            'questionsCreees'   => $count('SELECT COUNT(*) FROM questions_bank WHERE cree_par = ?', [$email]),
        ];
    }

    foreach ($data['options'] as &$o) {
        $o['valeur'] = (string)$o['valeur'];
    }
    unset($o);
    return $data;
}

/* ---------------------------------------------------------------------------
   Conservation : aperçu, purge, planification (V-29, V-12)
   --------------------------------------------------------------------------- */

/** Clause SQL (et paramètres) des comptes élèves à purger pour inactivité depuis $months mois. */
function eq_inactive_students_where(int $months): array
{
    $cutoff = date('Y-m-d H:i:s', strtotime('-' . $months . ' months'));
    $sql = "role = 'eleve' AND COALESCE(derniere_cnx, cree_le) < ?"
        . ' AND NOT EXISTS (SELECT 1 FROM parametres p WHERE p.joueur_id = joueurs.id AND p.modifie_le >= ?)';
    $params = [$cutoff, $cutoff];
    if (eq_table_exists('sessions_appareils')) {
        $sql .= ' AND NOT EXISTS (SELECT 1 FROM sessions_appareils s WHERE s.joueur_id = joueurs.id AND s.dernier_usage_le >= ?)';
        $params[] = $cutoff;
    }
    return [$sql, $params];
}

/** Compte, SANS rien supprimer, ce que la purge supprimerait avec les réglages actuels. */
function eq_retention_preview(): array
{
    $logDays = eq_log_retention_days();
    $cutoff = date('Y-m-d H:i:s', time() - $logDays * 86400);
    $count = static function (string $sql, array $p = []): int {
        try {
            return (int)eq_query($sql, $p)->fetchColumn();
        } catch (Throwable $e) {
            return 0;
        }
    };
    $months = eq_inactive_purge_months();
    $msgDays = eq_teacher_message_retention_days();
    $inactive = 0;
    if ($months > 0) {
        [$w, $p] = eq_inactive_students_where($months);
        $inactive = $count("SELECT COUNT(*) FROM joueurs WHERE {$w}", $p);
    }
    return [
        'logRetentionDays'            => $logDays,
        'logsConnexion'               => $count('SELECT COUNT(*) FROM logs_connexion WHERE cree_le < ?', [$cutoff]),
        'logsAudit'                   => $count('SELECT COUNT(*) FROM logs_audit WHERE cree_le < ?', [$cutoff]),
        'inactiveStudentPurgeMonths'  => $months,
        'inactiveStudents'            => $inactive,
        'teacherMessageRetentionDays' => $msgDays,
        'teacherMessages'             => $msgDays > 0
            ? $count('SELECT COUNT(*) FROM messages_prof WHERE cree_le < ?', [date('Y-m-d H:i:s', time() - $msgDays * 86400)])
            : 0,
        'lastRun'                     => eq_get_global_json('retention_last_run'),
    ];
}

/**
 * Exécute la purge de conservation avec les réglages actuels : journaux, comptes élèves inactifs (jamais
 * les enseignants ni les admins), messages enseignants, journal de secours fichier. Au plus 200 comptes par passage.
 *
 * @return array<string, int>
 */
function eq_retention_run(): array
{
    $logDays = eq_log_retention_days();
    $logs = eq_purge_old_logs($logDays);
    $out = [
        'logsConnexion'    => (int)$logs['deletedAuth'],
        'logsAudit'        => (int)$logs['deletedAudit'],
        'inactiveStudents' => 0,
        'teacherMessages'  => 0,
        'fallbackFiles'    => 0,
    ];

    $months = eq_inactive_purge_months();
    if ($months > 0) {
        [$w, $p] = eq_inactive_students_where($months);
        try {
            $rows = eq_query("SELECT id, email FROM joueurs WHERE {$w} ORDER BY id ASC LIMIT 200", $p)->fetchAll();
        } catch (Throwable $e) {
            $rows = [];
        }
        foreach ($rows as $r) {
            try {
                eq_erase_account(['id' => (int)$r['id'], 'email' => (string)$r['email']]);
                $out['inactiveStudents']++;
            } catch (Throwable $e) {
                error_log('[EDUQUEST retention] ' . $e->getMessage());
            }
        }
    }

    $msgDays = eq_teacher_message_retention_days();
    if ($msgDays > 0) {
        $out['teacherMessages'] = eq_privacy_try('DELETE FROM messages_prof WHERE cree_le < ?', [date('Y-m-d H:i:s', time() - $msgDays * 86400)]);
    }

    // Journal de secours fichier : supprimé quand il n'a plus été écrit depuis la durée de conservation
    $dir = dirname(__DIR__) . '/storage/logs';
    foreach (['auth-fallback.log', 'auth-fallback.log.1'] as $f) {
        $path = $dir . '/' . $f;
        if (is_file($path) && (int)@filemtime($path) < time() - $logDays * 86400 && @unlink($path)) {
            $out['fallbackFiles']++;
        }
    }

    try {
        eq_set_global('retention_last_run_ts', (string)time());
        eq_set_global('retention_last_run', json_encode($out + ['at' => gmdate('Y-m-d\TH:i:s\Z')], JSON_UNESCAPED_UNICODE));
    } catch (Throwable $e) {
        // Sans importance
    }
    return $out;
}

/**
 * Purge planifiée sans cron : au plus une fois par 20 h, déclenchée par une connexion (probabiliste) ou
 * par la connexion d'un admin. Un verrou (compteur à fenêtre de 10 minutes) évite les exécutions parallèles.
 */
function eq_retention_maybe_run(): void
{
    try {
        $last = (int)(eq_get_global_raw('retention_last_run_ts') ?? 0);
        if (time() - $last < 20 * 3600) {
            return;
        }
        if (eq_counter_hit('eq_retention_lock', 600) !== 1) {
            return;
        }
        $summary = eq_retention_run();
        if (array_sum($summary) > 0 && function_exists('eq_append_server_audit')) {
            eq_append_server_audit('système', 'retention_purge', 'Purge planifiée : ' . json_encode($summary, JSON_UNESCAPED_UNICODE));
        }
    } catch (Throwable $e) {
        error_log('[EDUQUEST retention] ' . $e->getMessage());
    }
}
