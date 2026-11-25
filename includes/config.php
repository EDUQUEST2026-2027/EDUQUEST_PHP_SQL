<?php
/* =============================================================================
   CONFIG.PHP — Connexion à la base MySQL / MariaDB d'EDUQUEST
   -----------------------------------------------------------------------------
   ⚠ Ce fichier est versionné sur GitHub : n'y écrivez JAMAIS de mot de passe.

   Les identifiants sont lus, par ordre de priorité, dans :
     1. includes/config.local.php  (non versionné — voir config.local.example.php)
     2. les variables d'environnement EDUQUEST_DB_HOST, EDUQUEST_DB_PORT,
        EDUQUEST_DB_NAME, EDUQUEST_DB_USER, EDUQUEST_DB_PASS, EDUQUEST_DEBUG
        (AlwaysData : Web > Sites > Modifier > « Variables d'environnement »)
     3. les valeurs par défaut ci-dessous (XAMPP / WAMP en local)

   AlwaysData : hôte « mysql-<compte>.alwaysdata.net », base « <compte>_<nom> »,
   utilisateur « <compte> » ou « <compte>_<nom> » (onglet Bases de données > MySQL).
   ============================================================================= */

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
