<?php
/* =============================================================================
   VERSION.PHP — EDUQUEST v3.2.0 — Numéro de version unique de l'application
   -----------------------------------------------------------------------------
   Seul endroit où changer la version du code PHP. Lu par includes/bootstrap.php
   (EQ_VERSION, cache-busting des CSS/JS) et par outils/migrate.php, qui
   enregistre cette version comme version du schéma après chaque migration
   réussie (outils/diagnostic.php signale tout écart entre les deux).
   ============================================================================= */

declare(strict_types=1);

if (!defined('EQ_VERSION')) {
    define('EQ_VERSION', '3.2.0');
}
