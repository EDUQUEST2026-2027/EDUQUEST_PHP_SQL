<?php
/* =============================================================================
   SEO.PHP — EDUQUEST — Balises de référencement communes aux pages publiques
   -----------------------------------------------------------------------------
   Titre, description, robots, URL canonique, Open Graph / Twitter et données
   structurées schema.org. Les pages personnelles (dashboard, map) sont en
   « noindex, follow » : leur contenu dépend du joueur et de JavaScript.
   ============================================================================= */

declare(strict_types=1);

/**
 * Affiche les balises <title>, description, robots, canonical et de partage.
 *
 * @param string $title       Titre de la page (texte brut)
 * @param string $description Résumé affiché par les moteurs (texte brut)
 * @param string $path        Chemin canonique relatif à la racine du site ('' = accueil)
 * @param bool   $index       false = page exclue des résultats de recherche
 */
function eq_seo_head(string $title, string $description, string $path, bool $index = true): void
{
    $image = eq_abs_url('Image/og-image.png');
    $url = eq_abs_url($path);
    echo '<title>' . eq_e($title) . "</title>\n";
    echo '    <meta name="description" content="' . eq_e($description) . "\">\n";
    echo '    <meta name="robots" content="' . ($index ? 'index, follow, max-image-preview:large' : 'noindex, follow') . "\">\n";
    // Une page « noindex » n'a pas de canonique : les deux signaux seraient contradictoires.
    // Sans en-tête Host valide, eq_abs_url() rend un chemin relatif : pas de canonique non plus.
    if ($index && str_starts_with($url, 'http')) {
        echo '    <link rel="canonical" href="' . $url . "\">\n";
    }
    foreach ([
        'og:type' => 'website',
        'og:site_name' => 'EDUQUEST',
        'og:locale' => 'fr_FR',
        'og:title' => eq_e($title),
        'og:description' => eq_e($description),
        'og:url' => $url,
        'og:image' => $image,
        'og:image:width' => '1200',
        'og:image:height' => '630',
        'og:image:alt' => 'EDUQUEST, le jeu de révision du collège au BTS',
    ] as $property => $content) {
        echo '    <meta property="' . $property . '" content="' . $content . "\">\n";
    }
    echo "    <meta name=\"twitter:card\" content=\"summary_large_image\">\n";
}

/**
 * Affiche des données structurées schema.org. Bloc de données non exécuté : compatible avec
 * la CSP « script-src 'self' ». JSON_HEX_TAG empêche de fermer la balise depuis une valeur.
 */
function eq_seo_json_ld(array $data): void
{
    $json = json_encode(
        ['@context' => 'https://schema.org'] + $data,
        JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_INVALID_UTF8_SUBSTITUTE
    );
    if (is_string($json)) {
        echo '    <script type="application/ld+json">' . $json . "</script>\n";
    }
}

/** Matières actives du catalogue SQL, indexées par identifiant (vide si la base est indisponible). */
function eq_seo_subjects(): array
{
    if (!eq_db_ready()) {
        return [];
    }
    $out = [];
    foreach (eq_catalog_get_subjects(false) as $subject) {
        if ($subject['enabled'] && $subject['allowedNiveaux'] !== []) {
            $out[$subject['id']] = $subject;
        }
    }
    return $out;
}
