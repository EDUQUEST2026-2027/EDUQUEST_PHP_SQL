<?php
/* =============================================================================
   CONFIG.PHP — EDUQUEST v2.1.2 — Connexion à la base MySQL / MariaDB
   -----------------------------------------------------------------------------
   ⚠ Ce fichier est versionné sur GitHub : n'y écrivez JAMAIS de mot de passe.

   Ordre de résolution effectif (du moins prioritaire au plus prioritaire) :
     1. Valeurs par défaut ci-dessous (environnement XAMPP / WAMP local)
     2. Variables d'environnement : EDUQUEST_DB_HOST, EDUQUEST_DB_PORT,
        EDUQUEST_DB_NAME, EDUQUEST_DB_USER, EDUQUEST_DB_PASS, EDUQUEST_DEBUG
     3. includes/config.local.json (généré par GitHub Actions depuis les Secrets)
     4. includes/config.local.php  (surcharge manuelle locale, non versionnée)

   AlwaysData : hôte « mysql-<compte>.alwaysdata.net », base « <compte>_<nom> »,
   utilisateur « <compte> » ou « <compte>_<nom> » (onglet Bases de données > MySQL).
   ============================================================================= */

/** Lit une variable d'environnement non vide ou renvoie la valeur par défaut. */
$env = static function (string $name, $default) {
    $v = getenv($name);
    return ($v === false || $v === '') ? $default : $v;
};

$config = [
    'host'     => $env('EDUQUEST_DB_HOST', '127.0.0.1'),
    'port'     => (int)$env('EDUQUEST_DB_PORT', 3306),
    'database' => $env('EDUQUEST_DB_NAME', 'eduquest'),
    'username' => $env('EDUQUEST_DB_USER', 'root'),
    'password' => $env('EDUQUEST_DB_PASS', ''),
    'debug'    => filter_var($env('EDUQUEST_DEBUG', 'false'), FILTER_VALIDATE_BOOLEAN),
];

// config.local.json : généré par GitHub Actions à partir des Secrets / Variables du dépôt
$json = __DIR__ . '/config.local.json';
if (is_file($json)) {
    $override = json_decode((string)file_get_contents($json), true);
    if (is_array($override)) {
        $config = array_merge($config, array_filter($override, static fn($v) => $v !== null && $v !== ''));
    }
}

// config.local.php : configuration manuelle (développement local), prioritaire
$local = __DIR__ . '/config.local.php';
if (is_file($local)) {
    $override = require $local;
    if (is_array($override)) {
        $config = array_merge($config, $override);
    }
}

$config['port'] = (int)$config['port'];
$config['debug'] = filter_var($config['debug'], FILTER_VALIDATE_BOOLEAN);

return $config;
