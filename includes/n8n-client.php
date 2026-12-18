<?php
/* =============================================================================
   N8N-CLIENT.PHP — EDUQUEST v3.3.0 — Client SERVEUR n8n & Multi-IA factorisé
   -----------------------------------------------------------------------------
   Remplace intégralement l'ancien connecteur Make par un client n8n moderne,
   sécurisé anti-SSRF et partagé entre :
     - `api/ai.php`        (génération temps réel en quiz + validation distante)
     - `api/questions.php` (génération par lots depuis le panneau admin → SQL)

   FONCTIONNALITÉS :
   - En-tête HTTP secret configurable en admin (ex. `X-N8N-Token` ou `Authorization`).
   - Support complet des réponses n8n unitaires (`{ lesson }` / objet direct) et
     par lots (`{ questions: [...] }` / `{ lessons: [...] }` / tableau JSON).
   - Validation stricte des 6 formats de quiz EDUQUEST (`qcm`, `vrai_faux`,
     `reponse_courte`, `texte_a_trous`, `texte_a_choix`, `drag_and_drop`).
   - Alias silencieux `make_webhook` → `n8n_webhook` pour zéro rupture sur bases v2.
   ============================================================================= */

declare(strict_types=1);

/**
 * Protection anti-SSRF stricte : n'autorise que les URL HTTPS publiques.
 * Rejette HTTP, localhost, domaines internes (.local/.internal) et IP privées/réservées
 * (y compris après résolution DNS, empêchant l'accès aux métadonnées cloud 169.254.169.254).
 *
 * @param string $url URL du webhook n8n ou endpoint IA
 * @return bool true si l'URL est sûre pour une requête serveur sortante
 */
function eq_n8n_is_safe_url(string $url): bool
{
    return eq_n8n_resolve_safe_url($url) !== null;
}

/**
 * Vrai si l'IP est publique et routable (rejette privé, réservé, loopback, link-local,
 * CGNAT 100.64.0.0/10, IPv6 ULA fc00::/7, link-local fe80::/10 et IPv4 mappées).
 * Revue back 17/12/2026 : rejette aussi 192.0.0.0/24, 198.18.0.0/15 (bancs de test),
 * la multidiffusion (224.0.0.0/4, ff00::/8), fec0::/10 (site-local), 100::/64 (discard),
 * Teredo 2001::/32, et contrôle l'IPv4 embarquée des préfixes de traduction
 * (::a.b.c.d compatible, NAT64 64:ff9b::/96) ; NAT64 local 64:ff9b:1::/48 et 6to4 2002::/16 toujours refusés.
 * Sous PHP 8.2+, FILTER_FLAG_GLOBAL_RANGE s'ajoute à ces contrôles.
 */
function eq_n8n_is_public_ip(string $ip): bool
{
    if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false) {
        return false;
    }
    if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)) {
        $long = ip2long($ip);
        if ($long === false) {
            return false;
        }
        // 100.64.0.0/10 (CGNAT, ex. métadonnées cloud 100.100.100.200)
        if (($long & 0xFFC00000) === (ip2long('100.64.0.0') & 0xFFC00000)) {
            return false;
        }
        // [réseau, masque] : 192.0.0.0/24 (IETF), 198.18.0.0/15 (bancs de test), 224.0.0.0/4 (multidiffusion)
        foreach ([['192.0.0.0', 0xFFFFFF00], ['198.18.0.0', 0xFFFE0000], ['224.0.0.0', 0xF0000000]] as [$net, $mask]) {
            if (($long & $mask) === (ip2long($net) & $mask)) {
                return false;
            }
        }
        return true;
    }
    $bin = @inet_pton($ip);
    if ($bin === false || strlen($bin) !== 16) {
        return false;
    }
    if (defined('FILTER_FLAG_GLOBAL_RANGE') && filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_GLOBAL_RANGE) === false) {
        return false;
    }
    $first = ord($bin[0]);
    if (($first & 0xFE) === 0xFC) {           // fc00::/7 (ULA)
        return false;
    }
    if ($first === 0xFF) {                    // ff00::/8 (multidiffusion)
        return false;
    }
    if ($first === 0xFE && (ord($bin[1]) & 0x80) === 0x80) { // fe80::/10 (link-local) et fec0::/10 (site-local)
        return false;
    }
    $v4At = static fn(int $offset): string => (string)inet_ntop(substr($bin, $offset, 4));
    if (substr($bin, 0, 12) === str_repeat("\0", 10) . "\xFF\xFF") { // ::ffff:a.b.c.d
        return eq_n8n_is_public_ip($v4At(12));
    }
    if (substr($bin, 0, 12) === str_repeat("\0", 12)) {               // ::a.b.c.d (IPv4 compatible, obsolète)
        return false;
    }
    if (substr($bin, 0, 12) === "\x00\x64\xff\x9b" . str_repeat("\0", 8)) { // NAT64 64:ff9b::/96
        return eq_n8n_is_public_ip($v4At(12));
    }
    if (substr($bin, 0, 6) === "\x00\x64\xff\x9b\x00\x01") {  // NAT64 local 64:ff9b:1::/48
        return false;
    }
    if (substr($bin, 0, 2) === "\x20\x02") {                       // 6to4 2002::/16 (obsolète, RFC 7526) : toujours refusé,
        return false;                                              // comme FILTER_FLAG_GLOBAL_RANGE sous PHP 8.4
    }
    if (substr($bin, 0, 4) === "\x20\x01\x00\x00") {             // Teredo 2001::/32
        return false;
    }
    if (substr($bin, 0, 8) === "\x01\x00" . str_repeat("\0", 6)) { // 100::/64 (discard)
        return false;
    }
    return true;
}

/**
 * Valide une URL sortante (HTTPS, hôte public) et retourne l'hôte, le port et les IP
 * résolues (A + AAAA) toutes vérifiées. Les IP servent à épingler la connexion cURL
 * (CURLOPT_RESOLVE) pour neutraliser le DNS rebinding entre la vérification et l'usage.
 *
 * @return array{host: string, port: int, ips: string[]}|null
 */
function eq_n8n_resolve_safe_url(string $url): ?array
{
    $url = trim($url);
    if ($url === '' || strlen($url) > 2048) {
        return null;
    }
    $parts = parse_url($url);
    if (!is_array($parts)) {
        return null;
    }
    if (strtolower((string)($parts['scheme'] ?? '')) !== 'https' || isset($parts['user']) || isset($parts['pass'])) {
        return null;
    }
    $host = strtolower(trim((string)($parts['host'] ?? ''), '[]'));
    $port = (int)($parts['port'] ?? 443);
    if ($host === '' || $host === 'localhost' || str_ends_with($host, '.localhost') || str_ends_with($host, '.local') || str_ends_with($host, '.internal')) {
        return null;
    }
    if (filter_var($host, FILTER_VALIDATE_IP)) {
        return eq_n8n_is_public_ip($host) ? ['host' => $host, 'port' => $port, 'ips' => [$host]] : null;
    }
    $ips = [];
    $records = function_exists('dns_get_record') ? @dns_get_record($host, DNS_A | DNS_AAAA) : false;
    if (is_array($records)) {
        foreach ($records as $rec) {
            if (!empty($rec['ip'])) {
                $ips[] = (string)$rec['ip'];
            } elseif (!empty($rec['ipv6'])) {
                $ips[] = (string)$rec['ipv6'];
            }
        }
    }
    if (!$ips) {
        $v4 = @gethostbynamel($host);
        $ips = is_array($v4) ? $v4 : [];
    }
    if (!$ips) {
        return null;
    }
    foreach ($ips as $ip) {
        if (!eq_n8n_is_public_ip($ip)) {
            return null;
        }
    }
    return ['host' => $host, 'port' => $port, 'ips' => array_values(array_unique($ips))];
}

/** Taille maximale d'une réponse distante IA / n8n (1 Mo). */
const EQ_N8N_MAX_RESPONSE_BYTES = 1048576;

/**
 * Construit les en-têtes d'authentification n8n (en-tête secret configurable en admin).
 * Sanitize strictement le nom d'en-tête et la valeur contre toute injection CRLF.
 *
 * @param array<string, mixed> $provider Configuration du fournisseur
 * @param array<string, mixed> $aiConfig Configuration IA globale
 * @return string[] En-têtes HTTP prêts pour cURL / stream_context
 */
function eq_n8n_auth_headers(array $provider, array $aiConfig = []): array
{
    $headerName = trim((string)($provider['authHeader'] ?? $aiConfig['n8nAuthHeader'] ?? 'X-N8N-Token'));
    $token = trim((string)($provider['authToken'] ?? $provider['apiKey'] ?? ''));
    if ($token === '' && isset($aiConfig['n8nAuthToken'])) {
        // SÉCURITÉ : le jeton n8n GLOBAL n'est envoyé qu'aux webhooks globaux configurés pour lui
        // (sinon un fournisseur ajouté vers une URL tierce le recevrait sans jamais l'avoir saisi).
        $ep = trim((string)($provider['endpoint'] ?? ''));
        $globalHooks = array_filter([
            trim((string)($aiConfig['generateWebhookUrl'] ?? '')),
            trim((string)($aiConfig['validateWebhookUrl'] ?? '')),
        ]);
        if ($ep !== '' && in_array($ep, $globalHooks, true)) {
            $token = trim((string)$aiConfig['n8nAuthToken']);
        }
    }
    if ($token === '' || $token === '__SERVER_SECRET__' || $token === '***') {
        return [];
    }
    // Empêche toute injection d'en-tête HTTP
    $token = str_replace(["\r", "\n"], '', $token);
    if ($headerName === '' || !preg_match('/^[A-Za-z0-9-]{2,64}$/', $headerName)) {
        $headerName = 'X-N8N-Token';
    }
    if (strcasecmp($headerName, 'Authorization') === 0 && stripos($token, 'Bearer ') !== 0 && stripos($token, 'Basic ') !== 0) {
        return ['Authorization: Bearer ' . $token];
    }
    return [$headerName . ': ' . $token];
}

/**
 * Exécute un POST JSON HTTPS sécurisé (anti-SSRF, sans suivi de redirection).
 *
 * @param string   $url       URL HTTPS cible
 * @param array    $payload   Corps JSON à sérialiser
 * @param string[] $headers   En-têtes HTTP additionnels
 * @param int      $timeoutMs Délai maximal en millisecondes (borné à 2..30 s)
 * @return array{ok: bool, status: int, data: ?array, error: ?string}
 */
function eq_n8n_http_post(string $url, array $payload, array $headers = [], int $timeoutMs = 8000): array
{
    $resolved = eq_n8n_resolve_safe_url($url);
    if ($resolved === null) {
        return ['ok' => false, 'status' => 0, 'data' => null, 'error' => 'URL refusée (HTTPS public requis).'];
    }
    $body = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    if (!is_string($body)) {
        return ['ok' => false, 'status' => 0, 'data' => null, 'error' => 'Échec d\'encodage JSON.'];
    }
    $timeoutSec = max(2, min(30, (int)ceil($timeoutMs / 1000)));
    $allHeaders = array_merge([
        'Content-Type: application/json',
        'Accept: application/json',
        'User-Agent: EDUQUEST/3.0.0',
    ], $headers);

    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => $body,
            CURLOPT_HTTPHEADER     => $allHeaders,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT        => $timeoutSec,
            CURLOPT_CONNECTTIMEOUT => min(5, $timeoutSec),
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_PROTOCOLS      => CURLPROTO_HTTPS,
        ]);
        // Épingle l'IP validée (anti DNS rebinding) si l'hôte n'est pas déjà une IP littérale
        if (!filter_var($resolved['host'], FILTER_VALIDATE_IP) && defined('CURLOPT_RESOLVE')) {
            // Toutes les IP validées, IPv4 en premier (repli si l'hôte n'a pas de route IPv6)
            $ips = $resolved['ips'];
            usort($ips, static fn(string $a, string $b): int => (int)str_contains($a, ':') <=> (int)str_contains($b, ':'));
            $pins = array_map(static fn(string $ip): string => str_contains($ip, ':') ? '[' . $ip . ']' : $ip, $ips);
            curl_setopt($ch, CURLOPT_RESOLVE, [$resolved['host'] . ':' . $resolved['port'] . ':' . implode(',', $pins)]);
        }
        // Plafonne la taille de la réponse (anti épuisement mémoire)
        $buffer = '';
        curl_setopt($ch, CURLOPT_WRITEFUNCTION, static function ($chRes, string $chunk) use (&$buffer): int {
            if (strlen($buffer) + strlen($chunk) > EQ_N8N_MAX_RESPONSE_BYTES) {
                return 0; // interrompt le transfert
            }
            $buffer .= $chunk;
            return strlen($chunk);
        });
        $ok = curl_exec($ch);
        $resp = $ok === false ? false : $buffer;
        $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $curlErr = curl_error($ch);
        curl_close($ch);
        if (!is_string($resp) || $code < 200 || $code >= 300) {
            return [
                'ok'     => false,
                'status' => $code,
                'data'   => null,
                'error'  => $curlErr !== '' ? $curlErr : ("HTTP $code reçu du serveur distant."),
            ];
        }
        $decoded = json_decode($resp, true);
        if (!is_array($decoded)) {
            $decoded = eq_n8n_extract_json($resp);
        }
        return [
            'ok'     => is_array($decoded),
            'status' => $code,
            'data'   => is_array($decoded) ? $decoded : null,
            'error'  => is_array($decoded) ? null : 'Réponse JSON invalide.',
        ];
    }

    // Repli sans cURL : connexion épinglée sur l'IP déjà validée (anti DNS rebinding) avec SNI / peer_name + Host
    $ips = $resolved['ips'];
    usort($ips, static fn(string $a, string $b): int => (int)str_contains($a, ':') <=> (int)str_contains($b, ':'));
    $pinnedIp = $ips[0] ?? '';
    if ($pinnedIp === '' || !eq_n8n_is_public_ip($pinnedIp)) {
        return ['ok' => false, 'status' => 0, 'data' => null, 'error' => 'Résolution IP refusée (extension cURL requise).'];
    }
    $parts = parse_url($url);
    $pathAndQuery = (string)($parts['path'] ?? '/');
    if ($pathAndQuery === '') {
        $pathAndQuery = '/';
    }
    if (isset($parts['query']) && $parts['query'] !== '') {
        $pathAndQuery .= '?' . $parts['query'];
    }
    $pinnedHost = str_contains($pinnedIp, ':') ? '[' . $pinnedIp . ']' : $pinnedIp;
    $pinnedUrl = 'https://' . $pinnedHost . ':' . $resolved['port'] . $pathAndQuery;
    $hostHeader = $resolved['host'] . ($resolved['port'] !== 443 ? ':' . $resolved['port'] : '');
    $streamHeaders = array_merge(['Host: ' . $hostHeader], $allHeaders);

    $ctx = stream_context_create([
        'http' => [
            'method'          => 'POST',
            'header'          => implode("\r\n", $streamHeaders),
            'content'         => $body,
            'timeout'         => $timeoutSec,
            'follow_location' => 0,
            'ignore_errors'   => true,
        ],
        'ssl' => [
            'verify_peer'      => true,
            'verify_peer_name' => true,
            'peer_name'        => $resolved['host'],
            'SNI_enabled'      => true,
        ],
    ]);
    $http_response_header = [];
    $resp = @file_get_contents($pinnedUrl, false, $ctx, 0, EQ_N8N_MAX_RESPONSE_BYTES);
    $statusCode = 0;
    if (isset($http_response_header[0]) && preg_match('/^HTTP\/\S+\s+(\d{3})/i', (string)$http_response_header[0], $hm)) {
        $statusCode = (int)$hm[1];
    }
    if (!is_string($resp) || $resp === '' || $statusCode < 200 || $statusCode >= 300) {
        return [
            'ok'     => false,
            'status' => $statusCode,
            'data'   => null,
            'error'  => $statusCode > 0 ? ("HTTP $statusCode reçu du serveur distant.") : 'Aucune réponse du serveur distant.',
        ];
    }
    $decoded = json_decode($resp, true);
    if (!is_array($decoded)) {
        $decoded = eq_n8n_extract_json($resp);
    }
    return [
        'ok'     => is_array($decoded),
        'status' => $statusCode,
        'data'   => is_array($decoded) ? $decoded : null,
        'error'  => is_array($decoded) ? null : 'Réponse JSON invalide.',
    ];
}

/**
 * Extrait un objet ou tableau JSON depuis une réponse texte pouvant contenir
 * des balises Markdown ```json ... ```.
 *
 * @param mixed $raw Réponse brute
 * @return array|null Données décodées ou null
 */
function eq_n8n_extract_json($raw): ?array
{
    if (is_array($raw)) {
        return $raw;
    }
    if (!is_string($raw) || trim($raw) === '') {
        return null;
    }
    $txt = trim($raw);
    if (preg_match('/```(?:json)?\s*([\s\S]*?)```/i', $txt, $m)) {
        $txt = trim($m[1]);
    }
    $decoded = json_decode($txt, true);
    if (is_array($decoded)) {
        return $decoded;
    }
    // Recherche d'un tableau JSON ou objet JSON intégré
    $firstObj = strpos($txt, '{');
    $firstArr = strpos($txt, '[');
    if ($firstArr !== false && ($firstObj === false || $firstArr < $firstObj)) {
        $lastArr = strrpos($txt, ']');
        if ($lastArr !== false && $lastArr > $firstArr) {
            $decoded = json_decode(substr($txt, $firstArr, $lastArr - $firstArr + 1), true);
            if (is_array($decoded)) {
                return $decoded;
            }
        }
    }
    if ($firstObj !== false) {
        $lastObj = strrpos($txt, '}');
        if ($lastObj !== false && $lastObj > $firstObj) {
            $decoded = json_decode(substr($txt, $firstObj, $lastObj - $firstObj + 1), true);
            if (is_array($decoded)) {
                return $decoded;
            }
        }
    }
    return null;
}

/**
 * Charge la configuration IA active (SQL-first) et la liste normalisée des fournisseurs
 * (n8n_webhook, openai_compatible, gemini). Convertit silencieusement `make_webhook` → `n8n_webhook`.
 *
 * @return array{
 *   providers: array<int, array<string, mixed>>,
 *   timeout: int,
 *   strategy: string,
 *   autoSaveGeneratedToSql: bool,
 *   sqlOnlyQuestions: bool,
 *   n8nAuthHeader: string,
 *   n8nAuthToken: string,
 *   aiConfig: array<string, mixed>
 * }
 */
function eq_n8n_get_active_providers(): array
{
    $ai = function_exists('eq_catalog_get_ai_config')
        ? eq_catalog_get_ai_config(true)
        : [];
    if (!$ai && function_exists('eq_get_global_json')) {
        $admin = eq_get_global_json('admin_data');
        $ai = (is_array($admin) && isset($admin['aiConfig']) && is_array($admin['aiConfig'])) ? $admin['aiConfig'] : [];
    }

    $timeout = max(1000, min(30000, (int)($ai['fetchTimeoutMs'] ?? $ai['timeoutMs'] ?? 8000)));
    $strategy = (($ai['selectionStrategy'] ?? 'random') === 'round_robin') ? 'round_robin' : 'random';
    $autoSave = !array_key_exists('autoSaveGeneratedToSql', $ai) || !empty($ai['autoSaveGeneratedToSql']);
    $sqlOnly = !empty($ai['sqlOnlyQuestions']);
    $authHeader = trim((string)($ai['n8nAuthHeader'] ?? 'X-N8N-Token')) ?: 'X-N8N-Token';
    $authToken = trim((string)($ai['n8nAuthToken'] ?? ''));

    $active = [];
    $seen = [];

    if (isset($ai['providers']) && is_array($ai['providers'])) {
        foreach ($ai['providers'] as $p) {
            if (!is_array($p) || (isset($p['enabled']) && $p['enabled'] === false)) {
                continue;
            }
            $type = (string)($p['type'] ?? 'n8n_webhook');
            if ($type === 'make_webhook') {
                $type = 'n8n_webhook';
                $p['type'] = 'n8n_webhook';
            }
            if ($type === 'gemini') {
                $model = preg_replace('/[^a-zA-Z0-9._-]/', '', (string)($p['model'] ?? 'gemini-2.0-flash')) ?: 'gemini-2.0-flash';
                $ep = trim((string)($p['endpoint'] ?? '')) ?: "https://generativelanguage.googleapis.com/v1beta/models/{$model}:generateContent";
                if (empty($p['apiKey']) && empty($p['endpoint'])) {
                    continue;
                }
                $p['endpoint'] = $ep;
                $active[] = $p;
                $seen[$ep] = true;
            } elseif (!empty($p['endpoint'])) {
                $ep = trim((string)$p['endpoint']);
                $p['endpoint'] = $ep;
                $active[] = $p;
                $seen[$ep] = true;
            }
        }
    }

    $genHook = trim((string)($ai['generateWebhookUrl'] ?? ''));
    if ($genHook !== '' && !isset($seen[$genHook])) {
        $active[] = [
            'id'               => 'n8n-default',
            'name'             => 'Workflow IA n8n',
            'type'             => 'n8n_webhook',
            'endpoint'         => $genHook,
            'validateEndpoint' => trim((string)($ai['validateWebhookUrl'] ?? '')),
            'authHeader'       => $authHeader,
            'authToken'        => $authToken,
            'weight'           => 1,
            'enabled'          => true,
        ];
    }

    return [
        'providers'              => $active,
        'timeout'                => $timeout,
        'strategy'               => $strategy,
        'autoSaveGeneratedToSql' => $autoSave,
        'sqlOnlyQuestions'       => $sqlOnly,
        'n8nAuthHeader'          => $authHeader,
        'n8nAuthToken'           => $authToken,
        'aiConfig'               => $ai,
    ];
}

/**
 * Extrait la liste de leçons brutes depuis une réponse n8n/LLM (unitaire ou lot).
 *
 * @param array<string, mixed> $data Données JSON décodées
 * @return array<int, array<string, mixed>> Liste de leçons brutes
 */
function eq_n8n_extract_lessons_list(array $data): array
{
    foreach (['questions', 'lessons', 'items', 'data'] as $listKey) {
        if (isset($data[$listKey]) && is_array($data[$listKey])) {
            $list = array_values(array_filter($data[$listKey], 'is_array'));
            if ($list) {
                return $list;
            }
        }
    }
    if (isset($data['lesson']) && is_array($data['lesson'])) {
        return [$data['lesson']];
    }
    // Tableau séquentiel direct de questions : [ { q: ... }, ... ]
    if (array_keys($data) === range(0, count($data) - 1)) {
        $list = [];
        foreach ($data as $item) {
            if (is_array($item)) {
                $list[] = (isset($item['lesson']) && is_array($item['lesson'])) ? $item['lesson'] : $item;
            }
        }
        if ($list) {
            return $list;
        }
    }
    return [$data];
}

/**
 * Interroge un fournisseur IA (n8n_webhook, openai_compatible ou gemini) pour générer
 * une question (count = 1) ou un lot de questions (count > 1).
 *
 * @param array<string, mixed> $provider  Fournisseur actif issu de eq_n8n_get_active_providers()
 * @param array<string, mixed> $ctx       Contexte pédagogique (subjectId, subjectName, niveau, filiere, chapitre, difficultyTier, avoidQuestions, index, salt)
 * @param int                  $timeoutMs Timeout en millisecondes
 * @param array<string, mixed> $aiConfig  Configuration IA globale (pour l'en-tête secret n8n)
 * @param int                  $count     Nombre de questions souhaitées (1..20)
 * @return array{
 *   lesson: ?array<string, mixed>,
 *   lessons: array<int, array<string, mixed>>,
 *   n8nQuestionId: ?string,
 *   validateEndpoint: string,
 *   authHeaders: string[],
 *   error: ?string
 * }|null
 */
function eq_n8n_invoke_provider(array $provider, array $ctx, int $timeoutMs, array $aiConfig = [], int $count = 1): ?array
{
    $count = max(1, min(20, $count));
    $type = (string)($provider['type'] ?? 'n8n_webhook');
    if ($type === 'make_webhook') {
        $type = 'n8n_webhook';
    }

    $tierLabels = [
        'remediation'       => 'Consolidation (notions fondamentales)',
        'standard'          => 'Standard (niveau attendu du programme officiel)',
        'approfondissement' => 'Approfondissement (défi stimulant)',
    ];
    $tier = (string)($ctx['difficultyTier'] ?? 'standard');
    // Champs issus du client : bornés en nombre et en longueur (anti amplification de coût / injection de prompt)
    $avoid = array_map(
        static fn(string $q): string => eq_str_sub(trim(preg_replace('/[\x00-\x1F\x7F]+/u', ' ', $q) ?? ''), 0, 200),
        array_slice(array_values(array_filter((array)($ctx['avoidQuestions'] ?? []), 'is_string')), -10)
    );
    $avoidBlock = $avoid ? ("\nQuestions déjà posées à NE PAS répéter :\n- " . implode("\n- ", $avoid)) : '';
    $chapter = eq_str_sub(trim((string)($ctx['chapitre'] ?? $ctx['chapter'] ?? '')), 0, 120);
    $chapterBlock = $chapter !== '' ? ("\nChapitre ciblé : " . $chapter) : '';
    $filiere = eq_str_sub(trim((string)($ctx['filiere'] ?? '')), 0, 40);
    $ctx['subjectId'] = eq_str_sub((string)($ctx['subjectId'] ?? ''), 0, 80);
    $ctx['subjectName'] = eq_str_sub((string)($ctx['subjectName'] ?? ''), 0, 80);
    $ctx['niveau'] = eq_str_sub((string)($ctx['niveau'] ?? '6eme'), 0, 30);
    $ctx['niveauBand'] = eq_str_sub((string)($ctx['niveauBand'] ?? 'college'), 0, 20);

    if ($type === 'n8n_webhook') {
        $authHeaders = eq_n8n_auth_headers($provider, $aiConfig);
        $resp = eq_n8n_http_post((string)$provider['endpoint'], [
            'source'         => 'eduquest',
            'version'        => defined('EQ_VERSION') ? EQ_VERSION : '3.3.0',
            'mode'           => $count > 1 ? 'batch' : 'single',
            'count'          => $count,
            'subjectId'      => (string)($ctx['subjectId'] ?? ''),
            'subjectName'    => (string)($ctx['subjectName'] ?? ''),
            'index'          => (int)($ctx['index'] ?? 0),
            'niveau'         => (string)($ctx['niveau'] ?? '6eme'),
            'niveauBand'     => (string)($ctx['niveauBand'] ?? 'college'),
            'filiere'        => $filiere,
            'chapitre'       => $chapter,
            'difficultyTier' => $tier,
            'type'           => (string)($ctx['type'] ?? ''),
            'avoidQuestions' => $avoid,
            'salt'           => (int)($ctx['salt'] ?? 0),
        ], $authHeaders, $timeoutMs);

        if (!$resp['ok'] || !is_array($resp['data'])) {
            return null;
        }
        $data = $resp['data'];
        $lessons = eq_n8n_extract_lessons_list($data);
        return [
            'lesson'           => $lessons[0] ?? null,
            'lessons'          => $lessons,
            'n8nQuestionId'    => isset($data['questionId']) ? (string)$data['questionId'] : null,
            'validateEndpoint' => trim((string)($provider['validateEndpoint'] ?? '')),
            'authHeaders'      => $authHeaders,
            'error'            => null,
        ];
    }

    $formatInstr = $count > 1
        ? "Génère un lot de $count questions pédagogiques distinctes au format JSON : "
          . '{"questions":[{"type":"qcm","title":"...","q":"...","opts":["A","B","C","D"],"correct":0,"exp":"..."}]}.'
        : 'Génère UNE question pédagogique rigoureuse, exacte et adaptée au programme scolaire français. '
          . 'Réponds UNIQUEMENT par un objet JSON valide : '
          . '{"type":"qcm","title":"...","q":"...","opts":["A","B","C","D"],"correct":0,"exp":"Explication claire en 1-2 phrases."}.';

    $system = 'Tu es un enseignant français expert pour le jeu éducatif EDUQUEST. '
        . $formatInstr
        . ' Les 4 options d\'un QCM doivent être distinctes et plausibles, "correct" est l\'indice entier (0..3).';

    $userPrompt = 'Matière : ' . eq_str_sub((string)($ctx['subjectName'] ?? $ctx['subjectId'] ?? 'maths'), 0, 80)
        . "\nClasse : " . eq_str_sub((string)($ctx['niveau'] ?? '6eme'), 0, 30) . ' (' . eq_str_sub((string)($ctx['niveauBand'] ?? 'college'), 0, 20) . ')'
        . ($filiere !== '' ? ("\nFilière : " . eq_str_sub($filiere, 0, 40)) : '')
        . $chapterBlock
        . "\nNiveau de jeu : " . ((int)($ctx['index'] ?? 0) + 1)
        . "\nDifficulté adaptative : " . ($tierLabels[$tier] ?? $tierLabels['standard'])
        . $avoidBlock;

    if ($type === 'openai_compatible') {
        $headers = [];
        $apiKey = trim((string)($provider['apiKey'] ?? ''));
        if ($apiKey !== '' && $apiKey !== '__SERVER_SECRET__' && $apiKey !== '***') {
            $headers[] = 'Authorization: Bearer ' . str_replace(["\r", "\n"], '', $apiKey);
        }
        $resp = eq_n8n_http_post((string)$provider['endpoint'], [
            'model'           => (string)($provider['model'] ?? 'gpt-4o-mini'),
            'temperature'     => 0.75,
            'response_format' => ['type' => 'json_object'],
            'messages'        => [
                ['role' => 'system', 'content' => $system],
                ['role' => 'user', 'content' => $userPrompt],
            ],
        ], $headers, $timeoutMs);
        $content = $resp['data']['choices'][0]['message']['content'] ?? null;
        $parsed = eq_n8n_extract_json($content);
        if (!$parsed) {
            return null;
        }
        $lessons = eq_n8n_extract_lessons_list($parsed);
        return [
            'lesson'           => $lessons[0] ?? null,
            'lessons'          => $lessons,
            'n8nQuestionId'    => null,
            'validateEndpoint' => '',
            'authHeaders'      => [],
            'error'            => null,
        ];
    }

    if ($type === 'gemini') {
        $headers = [];
        $apiKey = trim((string)($provider['apiKey'] ?? ''));
        if ($apiKey !== '' && $apiKey !== '__SERVER_SECRET__' && $apiKey !== '***') {
            $headers[] = 'x-goog-api-key: ' . str_replace(["\r", "\n"], '', $apiKey);
        }
        $resp = eq_n8n_http_post((string)$provider['endpoint'], [
            'system_instruction' => ['parts' => [['text' => $system]]],
            'contents'           => [['role' => 'user', 'parts' => [['text' => $userPrompt]]]],
            'generationConfig'   => [
                'temperature'      => 0.75,
                'responseMimeType' => 'application/json',
            ],
        ], $headers, $timeoutMs);
        $content = $resp['data']['candidates'][0]['content']['parts'][0]['text'] ?? null;
        $parsed = eq_n8n_extract_json($content);
        if (!$parsed) {
            return null;
        }
        $lessons = eq_n8n_extract_lessons_list($parsed);
        return [
            'lesson'           => $lessons[0] ?? null,
            'lessons'          => $lessons,
            'n8nQuestionId'    => null,
            'validateEndpoint' => '',
            'authHeaders'      => [],
            'error'            => null,
        ];
    }

    return null;
}

/**
 * Valide et normalise une leçon renvoyée par n8n ou un fournisseur LLM avant
 * mise en coffre-fort session ou persistance dans `questions_bank`.
 * Prend en charge les 6 formats officiels EDUQUEST.
 *
 * @param array<string, mixed> $lesson             Leçon brute
 * @param int                  $levelIndex         Index de niveau (pour le titre par défaut)
 * @param bool                 $hasRemoteValidator true si un webhook n8n valide la réponse à distance
 * @return array<string, mixed>|null Leçon normalisée ou null si invalide
 */
function eq_n8n_sanitize_lesson(array $lesson, int $levelIndex = 0, bool $hasRemoteValidator = false): ?array
{
    $rawType = strtolower(trim((string)($lesson['type'] ?? 'qcm'))) ?: 'qcm';
    $typeAliases = [
        'vrai-faux' => 'vrai_faux', 'vraifaux' => 'vrai_faux', 'vf' => 'vrai_faux', 'true_false' => 'vrai_faux', 'boolean' => 'vrai_faux',
        'ouvert' => 'reponse_courte', 'open' => 'reponse_courte', 'courte' => 'reponse_courte', 'short' => 'reponse_courte',
        'texte-a-trous' => 'texte_a_trous', 'trous' => 'texte_a_trous', 'fill_blank' => 'texte_a_trous',
        'texte-a-choix' => 'texte_a_choix', 'choix_deroulant' => 'texte_a_choix', 'dropdown' => 'texte_a_choix',
        'drag-and-drop' => 'drag_and_drop', 'association' => 'drag_and_drop', 'matching' => 'drag_and_drop',
    ];
    $type = $typeAliases[$rawType] ?? $rawType;

    $q = trim((string)($lesson['q'] ?? $lesson['enonce'] ?? $lesson['textWithBlanks'] ?? ''));
    if ($q === '' || eq_str_len($q) > 2000) {
        return null;
    }

    $clean = [
        'type'       => $type,
        'title'      => trim((string)($lesson['title'] ?? $lesson['chapitre'] ?? '')) ?: ('Niveau ' . ($levelIndex + 1)),
        'chapter'    => trim((string)($lesson['chapter'] ?? $lesson['chapitre'] ?? '')),
        'difficulty' => function_exists('eq_bank_normalize_difficulty')
            ? eq_bank_normalize_difficulty($lesson['difficulty'] ?? $lesson['difficulte'] ?? 1)
            : max(1, min(3, (int)($lesson['difficulty'] ?? 1))),
        'q'          => $q,
        'hint'       => trim((string)($lesson['hint'] ?? $lesson['indice'] ?? '')),
        'exp'        => trim((string)($lesson['exp'] ?? $lesson['explication'] ?? '')),
    ];

    if ($type === 'qcm') {
        $rawOpts = $lesson['opts'] ?? $lesson['options'] ?? [];
        if (is_string($rawOpts)) {
            $rawOpts = function_exists('eq_bank_list') ? eq_bank_list($rawOpts) : [];
        }
        $opts = is_array($rawOpts)
            ? array_values(array_filter(array_map(static fn($o) => is_scalar($o) ? trim((string)$o) : '', $rawOpts), static fn($o) => $o !== ''))
            : [];
        if (count($opts) < 2 || count(array_unique($opts)) !== count($opts)) {
            return null;
        }
        $clean['opts'] = $opts;
        $rawCorrect = $lesson['correct'] ?? $lesson['bonne_reponse'] ?? null;
        if (is_int($rawCorrect) || (is_string($rawCorrect) && ctype_digit($rawCorrect))) {
            $c = (int)$rawCorrect;
            if ($c < 0 || $c >= count($opts)) {
                return null;
            }
            $clean['correct'] = $c;
        } elseif (is_string($rawCorrect) && trim($rawCorrect) !== '') {
            $found = null;
            foreach ($opts as $i => $opt) {
                if (strtolower(trim($opt)) === strtolower(trim($rawCorrect))) {
                    $found = $i;
                    break;
                }
            }
            if ($found === null && preg_match('/^[A-Za-z]$/', trim($rawCorrect))) {
                $idx = ord(strtoupper(trim($rawCorrect))) - ord('A');
                if ($idx >= 0 && $idx < count($opts)) {
                    $found = $idx;
                }
            }
            if ($found === null) {
                return null;
            }
            $clean['correct'] = $found;
        } elseif (!$hasRemoteValidator) {
            return null;
        }
        return $clean;
    }

    if ($type === 'vrai_faux') {
        $rawCorrect = $lesson['correct'] ?? $lesson['bonne_reponse'] ?? null;
        if (is_bool($rawCorrect)) {
            $clean['correct'] = $rawCorrect;
            return $clean;
        }
        if (is_scalar($rawCorrect)) {
            $s = strtolower(trim((string)$rawCorrect));
            if (in_array($s, ['true', 'vrai', '1', 'oui', 'v'], true)) {
                $clean['correct'] = true;
                return $clean;
            }
            if (in_array($s, ['false', 'faux', '0', 'non', 'f'], true)) {
                $clean['correct'] = false;
                return $clean;
            }
        }
        return null;
    }

    if ($type === 'reponse_courte') {
        $rawAcc = $lesson['accepted'] ?? $lesson['reponses_acceptees'] ?? [];
        if (is_string($rawAcc)) {
            $rawAcc = function_exists('eq_bank_list') ? eq_bank_list($rawAcc) : [$rawAcc];
        }
        $acc = is_array($rawAcc)
            ? array_values(array_filter(array_map(static fn($a) => is_scalar($a) ? trim((string)$a) : '', $rawAcc), static fn($a) => $a !== ''))
            : [];
        if (!empty($lesson['bonne_reponse']) && is_scalar($lesson['bonne_reponse'])) {
            array_unshift($acc, trim((string)$lesson['bonne_reponse']));
        }
        $acc = array_values(array_unique(array_filter($acc)));
        if (!$acc && !$hasRemoteValidator) {
            return null;
        }
        $clean['accepted'] = $acc;
        return $clean;
    }

    if ($type === 'texte_a_trous') {
        $blanksRaw = $lesson['blanks'] ?? null;
        if (!is_array($blanksRaw) || !$blanksRaw) {
            return null;
        }
        $blanks = [];
        foreach ($blanksRaw as $b) {
            $alts = is_array($b)
                ? array_values(array_filter(array_map(static fn($v) => is_scalar($v) ? trim((string)$v) : '', $b)))
                : (is_scalar($b) && trim((string)$b) !== '' ? [trim((string)$b)] : []);
            if ($alts) {
                $blanks[] = $alts;
            }
        }
        if (!$blanks) {
            return null;
        }
        $distractors = is_array($lesson['distractors'] ?? null)
            ? array_values(array_filter(array_map(static fn($v) => is_scalar($v) ? trim((string)$v) : '', $lesson['distractors'])))
            : [];
        $clean['textWithBlanks'] = trim((string)($lesson['textWithBlanks'] ?? $q));
        $clean['blanks'] = $blanks;
        $clean['distractors'] = $distractors;
        return $clean;
    }

    if ($type === 'texte_a_choix') {
        $choicesRaw = $lesson['choices'] ?? null;
        $blanksRaw = $lesson['blanks'] ?? null;
        if (!is_array($choicesRaw) || !is_array($blanksRaw) || count($choicesRaw) === 0 || count($choicesRaw) !== count($blanksRaw)) {
            return null;
        }
        $choices = [];
        foreach ($choicesRaw as $c) {
            if (!is_array($c)) {
                return null;
            }
            $list = array_values(array_filter(array_map(static fn($v) => is_scalar($v) ? trim((string)$v) : '', $c)));
            if (count($list) < 2) {
                return null;
            }
            $choices[] = $list;
        }
        $blanks = [];
        foreach ($blanksRaw as $b) {
            $alts = is_array($b)
                ? array_values(array_filter(array_map(static fn($v) => is_scalar($v) ? trim((string)$v) : '', $b)))
                : (is_scalar($b) && trim((string)$b) !== '' ? [trim((string)$b)] : []);
            if (!$alts) {
                return null;
            }
            $blanks[] = $alts;
        }
        $clean['textWithBlanks'] = trim((string)($lesson['textWithBlanks'] ?? $q));
        $clean['choices'] = $choices;
        $clean['blanks'] = $blanks;
        return $clean;
    }

    if ($type === 'drag_and_drop') {
        $pairsRaw = $lesson['pairs'] ?? null;
        if (!is_array($pairsRaw) || count($pairsRaw) < 2) {
            return null;
        }
        $pairs = [];
        foreach ($pairsRaw as $k => $v) {
            $ks = trim((string)$k);
            $vs = is_scalar($v) ? trim((string)$v) : '';
            if ($ks !== '' && $vs !== '') {
                $pairs[$ks] = $vs;
            }
        }
        if (count($pairs) < 2) {
            return null;
        }
        $clean['items'] = array_keys($pairs);
        $clean['targets'] = array_values($pairs);
        $clean['pairs'] = $pairs;
        return $clean;
    }

    return null;
}
