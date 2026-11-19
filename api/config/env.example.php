<?php

/**
 * =============================================================================
 * API/CONFIG/ENV.EXAMPLE.PHP — EDUQUEST v1.26.0
 * Copiez ce fichier en "api/config/env.php" pour personnaliser vos accès MySQL.
 * =============================================================================
 */
return [
    // 'auto' : tente MySQL/MariaDB puis bascule sur SQLite si MySQL est arrêté
    // 'mysql' : force MySQL/MariaDB uniquement
    // 'sqlite': force SQLite local (api/storage/eduquest.sqlite)
    'driver' => 'auto',

    // Paramètres MySQL / MariaDB (XAMPP / WAMP / Laragon / Serveur Linux)
    'host'   => '127.0.0.1',
    'port'   => 3306,
    'dbname' => 'eduquest',
    'user'   => 'root',
    'pass'   => '',
];
