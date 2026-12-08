<?php
/* =============================================================================
   OUTILS/DEV-ROUTER.PHP — EDUQUEST v3.0.0 — Routeur pour `php -S` (dev local)
   -----------------------------------------------------------------------------
   Reproduit en développement local les règles de sécurité et de redirection
   du fichier `.htaccess` (qui n'est pas interprété par `php -S`) :
     - Bloque le path traversal (`..`) et les fichiers/dossiers cachés (.git, .env…)
     - Bloque les dossiers internes (includes/, outils/, tests/, docs/, node_modules/)
     - Bloque les archives, dumps SQL et fichiers de configuration dev
     - Redirige les anciennes URL *.html vers *.php (HTTP 301)
   Usage : C:\xampp\php\php.exe -S 127.0.0.1:8000 outils/dev-router.php
   ============================================================================= */

declare(strict_types=1);

if (PHP_SAPI !== 'cli-server') {
    http_response_code(403);
    exit('Accès interdit.');
}

$root = realpath(__DIR__ . '/..');
$uri = (string)($_SERVER['REQUEST_URI'] ?? '/');
$path = (string)(parse_url($uri, PHP_URL_PATH) ?: '/');
$path = '/' . ltrim(rawurldecode($path), '/');

// 0. Sous Windows, « \ » est un séparateur pour realpath() : /includes%5Cconfig.local.json
//    contournerait les filtres ci-dessous (qui ne raisonnent qu'avec « / »). Rejette « \ » et l'octet nul.
if (str_contains($path, '\\') || str_contains($path, "\0")) {
    http_response_code(403);
    header('Content-Type: text/plain; charset=utf-8');
    exit('403 Forbidden');
}

// 1. Rejette toute tentative de traversal ou fichier/dossier caché
if (str_contains($path, '..') || preg_match('#(^|/)\.#', $path)) {
    http_response_code(403);
    header('Content-Type: text/plain; charset=utf-8');
    exit('403 Forbidden');
}

// 2. Bloque les dossiers internes et fichiers sensibles (identique à .htaccess)
if (preg_match('#^/(includes|outils|sql|storage|tests|docs|node_modules)(/|$)#i', $path)
    || preg_match('#^/(creation_tables\.txt|package\.json|package-lock\.json|composer\.json|composer\.lock|README\.md|CHANGELOG\.md|LICENSE|test\.html|backup-avant-php\.zip)$#i', $path)
    || preg_match('#\.(sql|zip|tar|gz|bak|old|log|md|sh|yml|yaml|ini|env)$#i', $path)
) {
    http_response_code(403);
    header('Content-Type: text/plain; charset=utf-8');
    exit('403 Forbidden');
}

// 3. Redirection des anciennes URL .html vers .php
if (preg_match('#^/(index|dashboard|map|admin|credits|legal)\.html$#i', $path, $m)) {
    $qs = (string)(parse_url($uri, PHP_URL_QUERY) ?? '');
    $target = '/' . strtolower($m[1]) . '.php' . ($qs !== '' ? ('?' . $qs) : '');
    header('Location: ' . $target, true, 301);
    exit;
}

// 4. Page d'accueil par défaut
if ($path === '/') {
    require $root . '/index.php';
    return true;
}

// 5. Résout le fichier demandé dans la racine du projet
$candidate = realpath($root . $path);
if ($candidate === false || !str_starts_with($candidate, $root . DIRECTORY_SEPARATOR) || !is_file($candidate)) {
    http_response_code(404);
    header('Content-Type: text/plain; charset=utf-8');
    exit('404 Not Found');
}

// Les fichiers statiques (CSS, JS, SVG, PNG, MP3, WOFF2…) sont servis directement par php -S
if (strtolower(pathinfo($candidate, PATHINFO_EXTENSION)) !== 'php') {
    return false;
}

require $candidate;
return true;
