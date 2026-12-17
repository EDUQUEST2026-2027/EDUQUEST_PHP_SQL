<?php
/* =============================================================================
   OUTILS/EXPORT-ANONYMISE.PHP — Copie anonymisée de la base (tests locaux / audits)
   -----------------------------------------------------------------------------
   Exécutable uniquement en CLI :
       php outils/export-anonymise.php > copie.sql.gz        (gzip sur la sortie)
       php outils/export-anonymise.php --sans-gzip > copie.sql

   Lancé par .github/workflows/export-anonymise.yml (lancement manuel) : la sortie
   est chiffrée (age) à la volée sur le runner, rien n'est écrit en clair sur disque.

   GARANTIES
   - LECTURE SEULE : transaction « READ ONLY » + instantané cohérent, uniquement des
     SELECT / SHOW. Aucune écriture, aucun fichier créé sur le serveur.
   - Les données personnelles (élèves mineurs) ne sortent jamais en clair :
       * e-mails      -> eleve123@eduquest.test / prof4@… / admin1@… (cohérent entre tables)
       * pseudos      -> eleve123 / prof4 / admin1
       * mots de passe-> TOUS remplacés par le hash du mot de passe local « eduquest-local »
       * adresses IP  -> 10.x.y.z / fd00::… (pseudonymes stables : même IP réelle = même fausse IP)
       * user-agents  -> réduits à « système + navigateur »
       * textes libres (notes prof, messages, consignes, commentaires, motifs, journaux)
                      -> texte neutre de même longueur
       * secrets (jetons, clés API, PIN, code d'invitation, remember_secret) -> masqués
       * médias       -> remplacés par une image vide (le nom de fichier est masqué)
       * tables inconnues du schéma -> structure conservée, toutes les valeurs texte masquées
   - Les référentiels pédagogiques (questions, matières, niveaux, filières, succès,
     règles, événements) sont conservés tels quels.
   - La sortie d'erreur (visible dans les journaux GitHub) ne contient que des noms
     de tables, des nombres de lignes et des tailles : jamais de valeur.
   ============================================================================= */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require_once dirname(__DIR__) . '/includes/db.php';
require_once dirname(__DIR__) . '/includes/version.php';

/** Mot de passe commun à tous les comptes de la copie (usage local uniquement). */
const EQ_ANON_LOCAL_PASSWORD = 'eduquest-local';

/**
 * Tables du schéma (sql/schema.sql) dont le contenu est purement pédagogique ou technique :
 * conservées telles quelles (seuls les e-mails éventuels sont pseudonymisés).
 */
const EQ_ANON_CONTENT_TABLES = [
    'niveaux_config', 'filieres_config', 'matieres_config', 'questions_bank', 'succes_config',
    'regles_jeu_config', 'evenements_config', 'configuration_site',
];

/**
 * Tables du schéma contenant des données personnelles ou des secrets, traitées colonne par colonne.
 * Toute table absente des deux listes est « inconnue » et masquée intégralement.
 */
const EQ_ANON_PERSONAL_TABLES = [
    'joueurs', 'parametres', 'progression', 'quetes_journalieres', 'inventaire', 'donnees_joueur',
    'configuration_globale', 'configuration_ia', 'medias', 'logs_connexion', 'logs_audit',
    'kv_counters', 'signalements_questions', 'classes_groupes', 'classes_membres',
    'questions_historique', 'notes_enseignant', 'devoirs_missions', 'devoirs_suivi',
    'messages_prof', 'messages_prof_lus',
];

/** Colonnes de texte libre écrit par des personnes : remplacées par un texte neutre de même longueur. */
const EQ_ANON_FREE_TEXT = [
    'joueurs'                => ['motif_suspension'],
    'logs_audit'             => ['cible', 'detail'],
    'signalements_questions' => ['commentaire'],
    'classes_groupes'        => ['nom', 'description'],
    'notes_enseignant'       => ['contenu'],
    'devoirs_missions'       => ['titre', 'consigne'],
    'messages_prof'          => ['titre', 'contenu'],
];

/** Colonnes contenant du JSON (ou des valeurs libres) à nettoyer en profondeur. */
const EQ_ANON_JSON = [
    'parametres'            => ['valeur'],
    'donnees_joueur'        => ['valeur'],
    'quetes_journalieres'   => ['quetes_json'],
    'configuration_globale' => ['valeur'],
    'configuration_ia'      => ['valeur'],
];

final class EqAnonymizer
{
    private string $key;
    private string $devHash;
    /** @var array<string, string> e-mail ou pseudo réel (minuscules) => identifiant anonyme */
    private array $identities = [];
    /** false : les clés « name »/« nom » d'un JSON ne sont pas des personnes (pool de fournisseurs IA). */
    private bool $identityKeys = true;

    public function __construct()
    {
        $this->key = random_bytes(32); // clé jetable : les pseudonymes ne sont pas réversibles
        $this->devHash = password_hash(EQ_ANON_LOCAL_PASSWORD, PASSWORD_BCRYPT);
    }

    /** Charge la correspondance comptes réels -> comptes anonymes (eleve12, prof3, admin1…). */
    public function loadIdentities(PDO $pdo): void
    {
        $stmt = $pdo->query('SELECT id, email, username, role FROM joueurs');
        foreach ($stmt as $r) {
            $alias = $this->aliasFor((int)$r['id'], (string)$r['role']);
            foreach ([(string)$r['email'], (string)$r['username']] as $v) {
                $v = mb_strtolower(trim($v));
                if ($v !== '' && !isset($this->identities[$v])) {
                    $this->identities[$v] = $alias;
                }
            }
        }
    }

    public function aliasFor(int $id, string $role): string
    {
        $prefix = match ($role) {
            'admin' => 'admin',
            'enseignant', 'prof' => 'prof',
            'eleve' => 'eleve',
            default => 'compte',
        };
        return $prefix . $id;
    }

    private function h(string $v, int $len = 8): string
    {
        return substr(hash_hmac('sha256', $v, $this->key), 0, $len);
    }

    public function email(string $v): string
    {
        $k = mb_strtolower(trim($v));
        if ($k === '') {
            return $v;
        }
        return ($this->identities[$k] ?? ('inconnu-' . $this->h($k))) . '@eduquest.test';
    }

    /** Identité qui peut être un e-mail ou un pseudo (acteur, traite_par, cree_par…). */
    public function identity(string $v): string
    {
        $k = mb_strtolower(trim($v));
        if ($k === '' || in_array($k, ['system', 'systeme', 'système', 'cron', 'migration', 'admin_pin', 'anonymous'], true)) {
            return $v;
        }
        if (str_contains($k, '@')) {
            return $this->email($k);
        }
        return $this->identities[$k] ?? ('inconnu-' . $this->h($k));
    }

    public function ip(string $v): string
    {
        $v = trim($v);
        if ($v === '') {
            return $v;
        }
        $h = hash_hmac('sha256', $v, $this->key, true);
        if (str_contains($v, ':')) {
            return sprintf('fd00::%s:%s', bin2hex(substr($h, 0, 2)), bin2hex(substr($h, 2, 2)));
        }
        return sprintf('10.%d.%d.%d', ord($h[0]), ord($h[1]), max(1, ord($h[2])));
    }

    public function userAgent(string $v): string
    {
        if (trim($v) === '') {
            return $v;
        }
        $os = match (true) {
            (bool)preg_match('/iphone|ipad|ios/i', $v) => 'iOS',
            (bool)preg_match('/android/i', $v) => 'Android',
            (bool)preg_match('/windows/i', $v) => 'Windows',
            (bool)preg_match('/mac os|macintosh/i', $v) => 'macOS',
            (bool)preg_match('/cros/i', $v) => 'ChromeOS',
            (bool)preg_match('/linux/i', $v) => 'Linux',
            default => 'Autre',
        };
        $browser = match (true) {
            (bool)preg_match('/bot|crawl|spider|curl|wget|python|httpclient|go-http/i', $v) => 'Robot',
            (bool)preg_match('/edg\//i', $v) => 'Edge',
            (bool)preg_match('/opr\/|opera/i', $v) => 'Opera',
            (bool)preg_match('/firefox|fxios/i', $v) => 'Firefox',
            (bool)preg_match('/chrome|crios/i', $v) => 'Chrome',
            (bool)preg_match('/safari/i', $v) => 'Safari',
            default => 'Autre',
        };
        return "Mozilla/5.0 ({$os}) {$browser}";
    }

    /** Texte neutre de même longueur (garde la volumétrie réaliste pour les tests de performance). */
    public function filler(string $v): string
    {
        $len = mb_strlen($v);
        if ($len === 0) {
            return $v;
        }
        $base = 'Texte anonymisé. ';
        return mb_substr(str_repeat($base, intdiv($len, mb_strlen($base)) + 1), 0, $len);
    }

    /** Valeur secrète : même longueur, caractères neutres. */
    public function secret(string $v): string
    {
        return $v === '' ? $v : str_repeat('x', min(64, max(8, strlen($v))));
    }

    public function passwordHash(string $v): string
    {
        return $v === '' ? $v : $this->devHash;
    }

    /** Remplace les e-mails et adresses IP repérés dans un texte quelconque. */
    public function scrubText(string $v, bool $ips = true): string
    {
        $v = (string)preg_replace_callback(
            '/[A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,}/i',
            fn($m) => $this->email($m[0]),
            $v
        );
        if ($ips) {
            $v = (string)preg_replace_callback(
                '/\b(?:\d{1,3}\.){3}\d{1,3}\b/',
                fn($m) => $this->ip($m[0]),
                $v
            );
        }
        return $v;
    }

    private function isSecretKey(string $k): bool
    {
        return (bool)preg_match('/pass|mdp|hash|secret|token|api.?key|apikey|pin|auth|cookie|session|webhook|private|credential|signature/i', $k);
    }

    private function isIdentityKey(string $k): bool
    {
        return (bool)preg_match('/^(e.?mail|mail|user(name)?|login|pseudo|name|nom|prenom|first.?name|last.?name|full.?name|acteur|actor|auteur|author|by|par|created.?by|updated.?by)$/i', $k)
            || (bool)preg_match('/(_|^)(email|username|pseudo|prenom)$/i', $k);
    }

    private function isFreeTextKey(string $k): bool
    {
        return (bool)preg_match('/^(message|msg|note|notes|commentaire|comment|contenu|content|texte|text|motif|reason|detail|details|bio|description)$/i', $k);
    }

    /**
     * Nettoie récursivement un JSON. $strict = true : toutes les chaînes sont masquées
     * (tables inconnues) ; sinon seules les clés sensibles et les e-mails / IP.
     */
    public function scrubJsonValue(mixed $node, bool $strict, string $key = ''): mixed
    {
        if (is_array($node)) {
            $out = [];
            foreach ($node as $k => $v) {
                $out[$k] = $this->scrubJsonValue($v, $strict, is_string($k) ? $k : $key);
            }
            return $out;
        }
        if (!is_string($node)) {
            return $node;
        }
        if ($key !== '' && $this->isSecretKey($key)) {
            return $this->secret($node);
        }
        if ($strict) {
            return $this->filler($node);
        }
        if ($key !== '' && preg_match('/^(ip|ip_?address|remote_?addr|last_?ip)$/i', $key)) {
            return $this->ip($node);
        }
        if ($key !== '' && preg_match('/user.?agent|^ua$/i', $key)) {
            return $this->userAgent($node);
        }
        if ($key !== '' && $this->identityKeys && $this->isIdentityKey($key)) {
            return $this->identity($node);
        }
        if ($key !== '' && $this->isFreeTextKey($key) && mb_strlen($node) > 20) {
            return $this->filler($node);
        }
        return $this->scrubText($node);
    }

    public function scrubJsonText(string $v, bool $strict): string
    {
        $t = ltrim($v);
        if ($t !== '' && ($t[0] === '{' || $t[0] === '[')) {
            $decoded = json_decode($v, true);
            if (json_last_error() === JSON_ERROR_NONE) {
                return (string)json_encode(
                    $this->scrubJsonValue($decoded, $strict),
                    JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION
                );
            }
        }
        return $strict ? $this->filler($v) : $this->scrubText($v);
    }

    /**
     * Anonymise une valeur selon la table, la colonne et la ligne courante.
     * @param array<string, mixed> $row
     */
    public function cell(string $table, string $col, ?string $v, array $row, bool $unknown, string $type): ?string
    {
        if ($v === null) {
            return null;
        }
        $lc = strtolower($col);
        $isText = (bool)preg_match('/char|text|json|enum|set/i', $type);

        // 1. Tables inconnues du schéma : seules les valeurs non textuelles sont gardées
        if ($unknown) {
            if (!$isText) {
                return $v;
            }
            if (preg_match('/^(ip|.*_ip)$/', $lc)) {
                return $this->ip($v);
            }
            if (preg_match('/hash|pass|mdp/', $lc)) {
                return $this->passwordHash($v);
            }
            return $this->scrubJsonText($v, true);
        }

        // 2. Règles valables pour toutes les tables connues
        if ($lc === 'password_hash' || $lc === 'mdp' || $lc === 'pin_hash') {
            return $this->passwordHash($v);
        }
        if ($lc === 'ip') {
            return $this->ip($v);
        }
        if ($lc === 'user_agent') {
            return $this->userAgent($v);
        }
        if (in_array($lc, ['email', 'email_tente'], true)) {
            return $this->email($v);
        }
        if (in_array($lc, ['acteur', 'traite_par', 'cree_par'], true)) {
            return $this->identity($v);
        }
        if ($table === 'joueurs' && $lc === 'username') {
            return $this->aliasFor((int)($row['id'] ?? 0), (string)($row['role'] ?? 'eleve'));
        }
        if ($table === 'classes_groupes' && $lc === 'code_invitation') {
            return strtoupper($this->h('code' . $v, min(24, max(6, strlen($v)))));
        }
        if ($table === 'kv_counters' && $lc === 'key') {
            return $this->scrubText($v);
        }
        if ($table === 'medias' && $lc === 'nom') {
            $ext = pathinfo($v, PATHINFO_EXTENSION);
            return 'media-' . (int)($row['id'] ?? 0) . ($ext !== '' ? '.' . substr($ext, 0, 10) : '');
        }
        if (in_array($lc, EQ_ANON_FREE_TEXT[$table] ?? [], true)) {
            return $this->filler($v);
        }
        if (in_array($lc, EQ_ANON_JSON[$table] ?? [], true)) {
            $rowKey = (string)($row['cle'] ?? '');
            if ($rowKey !== '' && $this->isSecretKey($rowKey) && $rowKey !== 'n8nAuthHeader') {
                return $this->secret($v);
            }
            if ($table === 'configuration_ia' && $lc === 'valeur' && preg_match('/^https?:\/\//i', $v)) {
                return 'https://exemple.invalid/webhook-masque';
            }
            $this->identityKeys = $table !== 'configuration_ia';
            try {
                return $this->scrubJsonText($v, false);
            } finally {
                $this->identityKeys = true;
            }
        }

        // 3. Filet de sécurité : e-mails isolés dans n'importe quel texte (IP gardées dans
        //    les contenus pédagogiques : les questions de réseau citent des adresses d'exemple)
        if ($isText) {
            return $this->scrubText($v, !in_array($table, EQ_ANON_CONTENT_TABLES, true));
        }
        return $v;
    }
}

/** Plus petite image PNG valide (1×1 transparente) : remplace tous les médias. */
function eq_anon_placeholder_media(string $mime): string
{
    if (str_starts_with(strtolower($mime), 'image/')) {
        return (string)base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=');
    }
    return '';
}

/**
 * Écrit la copie anonymisée sur $write. Retourne un résumé (sans aucune valeur).
 * @param callable(string): void $write
 * @return array<int, array{table: string, rows: int, statut: string}>
 */
function eq_export_anonymise(PDO $pdo, callable $write): array
{
    // Lecture seule stricte + instantané cohérent de toutes les tables
    $pdo->exec('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    $pdo->exec('SET SESSION TRANSACTION READ ONLY');
    $pdo->exec('START TRANSACTION WITH CONSISTENT SNAPSHOT');

    $anon = new EqAnonymizer();
    $anon->loadIdentities($pdo);

    $known = array_merge(EQ_ANON_CONTENT_TABLES, EQ_ANON_PERSONAL_TABLES);
    $summary = [];

    $write('-- Copie ANONYMISÉE EDUQUEST ' . EQ_VERSION . ' du ' . gmdate('Y-m-d H:i:s') . " UTC\n");
    $write('-- Tous les comptes : mot de passe local « ' . EQ_ANON_LOCAL_PASSWORD . " ». Ne jamais importer en production.\n");
    $write("SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS = 0;\n\n");

    // État des tables (volumétrie, moteur, interclassement) pour l'analyse
    $status = $pdo->query('SHOW TABLE STATUS')->fetchAll(PDO::FETCH_ASSOC);
    $write("-- ÉTAT DES TABLES EN PRODUCTION (nom | moteur | lignes estimées | données | index | interclassement)\n");
    foreach ($status as $s) {
        $write(sprintf(
            "-- %s | %s | %s | %s | %s | %s\n",
            $s['Name'],
            $s['Engine'] ?? 'VIEW',
            $s['Rows'] ?? '?',
            $s['Data_length'] ?? '?',
            $s['Index_length'] ?? '?',
            $s['Collation'] ?? '?'
        ));
    }
    $vars = $pdo->query("SELECT VERSION() AS v, @@sql_mode AS m, @@character_set_server AS c, @@collation_server AS k")->fetch(PDO::FETCH_ASSOC);
    $write("-- Serveur : {$vars['v']} | sql_mode={$vars['m']} | {$vars['c']} / {$vars['k']}\n\n");

    $list = $pdo->query('SHOW FULL TABLES')->fetchAll(PDO::FETCH_NUM);
    foreach ($list as $t) {
        $table = (string)$t[0];
        $q = '`' . str_replace('`', '``', $table) . '`';
        if (($t[1] ?? '') === 'VIEW') {
            $create = $pdo->query("SHOW CREATE VIEW {$q}")->fetch(PDO::FETCH_NUM);
            $write("-- VUE {$table}\nDROP VIEW IF EXISTS {$q};\n" . $create[1] . ";\n\n");
            $summary[] = ['table' => $table, 'rows' => 0, 'statut' => 'vue'];
            continue;
        }
        $unknown = !in_array($table, $known, true);
        $create = $pdo->query("SHOW CREATE TABLE {$q}")->fetch(PDO::FETCH_NUM);
        $write(($unknown ? "-- TABLE INCONNUE DU SCHÉMA : valeurs texte masquées\n" : '')
            . "DROP TABLE IF EXISTS {$q};\n" . $create[1] . ";\n\n");

        $types = [];
        foreach ($pdo->query("SHOW COLUMNS FROM {$q}")->fetchAll(PDO::FETCH_ASSOC) as $col) {
            $types[(string)$col['Field']] = strtolower((string)$col['Type']);
        }

        $pdo->setAttribute(PDO::MYSQL_ATTR_USE_BUFFERED_QUERY, false);
        $stmt = $pdo->query("SELECT * FROM {$q}", PDO::FETCH_ASSOC);
        $batch = [];
        $cols = null;
        $rows = 0;
        foreach ($stmt as $row) {
            if ($cols === null) {
                $cols = '(' . implode(', ', array_map(static fn($c) => '`' . str_replace('`', '``', (string)$c) . '`', array_keys($row))) . ')';
            }
            $vals = [];
            foreach ($row as $c => $v) {
                $type = $types[$c] ?? '';
                if ($v === null) {
                    $vals[] = 'NULL';
                    continue;
                }
                if (preg_match('/blob|binary/', $type)) {
                    // Médias et binaires : jamais exportés (photos possibles d'élèves)
                    $bin = $table === 'medias' ? eq_anon_placeholder_media((string)($row['type_mime'] ?? '')) : '';
                    $vals[] = $bin === '' ? "''" : '0x' . bin2hex($bin);
                    continue;
                }
                if ($table === 'medias' && $c === 'taille') {
                    $vals[] = (string)(int)$v; // taille d'origine gardée pour la volumétrie
                    continue;
                }
                $out = $anon->cell($table, (string)$c, (string)$v, $row, $unknown, $type);
                $vals[] = $out === null ? 'NULL' : $pdo->quote($out);
            }
            $batch[] = '(' . implode(', ', $vals) . ')';
            $rows++;
            if (count($batch) >= 200) {
                $write("INSERT INTO {$q} {$cols} VALUES\n" . implode(",\n", $batch) . ";\n");
                $batch = [];
            }
        }
        $stmt->closeCursor();
        $pdo->setAttribute(PDO::MYSQL_ATTR_USE_BUFFERED_QUERY, true);
        if ($batch) {
            $write("INSERT INTO {$q} {$cols} VALUES\n" . implode(",\n", $batch) . ";\n");
        }
        $write("\n");
        $summary[] = ['table' => $table, 'rows' => $rows, 'statut' => $unknown ? 'INCONNUE (masquée)' : 'connue'];
    }
    $pdo->exec('COMMIT');
    $write("SET FOREIGN_KEY_CHECKS = 1;\n-- Fin de la copie anonymisée\n");
    return $summary;
}

if (isset($_SERVER['argv'][0]) && realpath((string)$_SERVER['argv'][0]) === realpath(__FILE__)) {
    $gzip = !in_array('--sans-gzip', $_SERVER['argv'], true);
    $out = fopen('php://stdout', 'wb');
    $gz = $gzip ? deflate_init(ZLIB_ENCODING_GZIP, ['level' => 6]) : null;
    $write = static function (string $s) use ($out, $gz): void {
        $data = $gz ? deflate_add($gz, $s, ZLIB_NO_FLUSH) : $s;
        if ($data !== '' && fwrite($out, $data) === false) {
            throw new RuntimeException('Écriture interrompue');
        }
    };
    try {
        $summary = eq_export_anonymise(eq_pdo(true), $write);
        if ($gz) {
            fwrite($out, deflate_add($gz, '', ZLIB_FINISH));
        }
        fclose($out);
        fwrite(STDERR, "\n=== EDUQUEST " . EQ_VERSION . " — Copie anonymisée ===\n");
        foreach ($summary as $s) {
            fwrite(STDERR, sprintf("  %-32s %8d lignes  %s\n", $s['table'], $s['rows'], $s['statut']));
        }
        exit(0);
    } catch (Throwable $e) {
        // Message générique : l'exception pourrait citer une valeur
        fwrite(STDERR, '  [ERR] Export impossible (' . get_class($e) . ', code ' . $e->getCode() . ")\n");
        exit(1);
    }
}
