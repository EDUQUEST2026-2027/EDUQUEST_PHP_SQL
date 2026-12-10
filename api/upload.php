<?php
/* =============================================================================
   API/UPLOAD.PHP — EDUQUEST v2.1.6 — Téléversement sécurisé d'images (admin)
   -----------------------------------------------------------------------------
   Requête :
     - POST multipart/form-data : champ « image » (+ X-CSRF-Token ou champ `csrf`)
     - OU POST JSON (repli automatique) : { csrf, imageDataUrl, filename }
   Réponse : { ok: true, id: 12, url: "media.php?id=12" }
   Mesures de sécurité :
     - Réservé aux administrateurs authentifiés (session + PIN validé)
     - Taille bornée à 2 Mo et dimensions validées (1..4096 px)
     - Double vérification MIME binaire (`getimagesizefromstring` + `finfo` normalisé)
     - Ré-encodage propre via GD si présent (purge EXIF & polyglots)
     - Capture immédiate de `lastInsertId()` AVANT l'écriture du journal d'audit
     - Auto-création robuste de la table `medias` (avec repli sans clé étrangère)
   ============================================================================= */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_api_init(EQ_MAX_API_BYTES_ADMIN);

if (!eq_is_admin()) {
    eq_fail('Accès réservé aux administrateurs.', 403);
}
// Quota anti-saturation du stockage MySQL (session admin volée ou client défaillant)
$eqUploadUser = eq_current_user();
if (eq_counter_hit('eq_upload:' . (int)($eqUploadUser['id'] ?? 0), 3600) > 60) {
    eq_fail('Trop d\'envois d\'images. Réessayez dans une heure.', 429);
}

const EQ_UPLOAD_MAX = 2 * 1024 * 1024; // 2 Mo
const EQ_UPLOAD_MAX_DIM = 4096;
const EQ_UPLOAD_TYPES = [
    IMAGETYPE_PNG  => 'image/png',
    IMAGETYPE_JPEG => 'image/jpeg',
    IMAGETYPE_GIF  => 'image/gif',
    IMAGETYPE_WEBP => 'image/webp',
];

/** Normalise les alias MIME historiques retournés par certaines versions de libmagic/finfo. */
function eq_normalize_image_mime(string $mime): string
{
    $m = strtolower(trim($mime));
    if ($m === 'image/jpg' || $m === 'image/pjpeg') {
        return 'image/jpeg';
    }
    if ($m === 'image/x-png') {
        return 'image/png';
    }
    return $m;
}

$rawBytes = '';
$rawName = 'image.jpg';

$file = $_FILES['image'] ?? null;
if (is_array($file) && isset($file['error']) && !is_array($file['error'])) {
    if ($file['error'] === UPLOAD_ERR_INI_SIZE || $file['error'] === UPLOAD_ERR_FORM_SIZE) {
        eq_fail('Image trop lourde pour le serveur (2 Mo maximum).');
    }
    if ($file['error'] !== UPLOAD_ERR_OK || !is_uploaded_file((string)$file['tmp_name'])) {
        eq_fail('Échec de l\'envoi de l\'image (code ' . (int)$file['error'] . ').');
    }
    if ((int)$file['size'] <= 0 || (int)$file['size'] > EQ_UPLOAD_MAX) {
        eq_fail('Image invalide ou trop lourde (2 Mo maximum).');
    }
    $read = @file_get_contents((string)$file['tmp_name']);
    if (!is_string($read) || $read === '') {
        eq_fail('Impossible de lire le fichier image envoyé.');
    }
    $rawBytes = $read;
    $rawName = (string)($file['name'] ?? 'image.jpg');
} else {
    // Mode JSON de secours : { imageDataUrl: "data:image/...;base64,...", filename }
    $in = eq_input(EQ_MAX_API_BYTES_ADMIN);
    $dataUrl = isset($in['imageDataUrl']) && is_string($in['imageDataUrl']) ? trim($in['imageDataUrl']) : '';
    if ($dataUrl === '' || !preg_match('/^data:image\/(?:png|jpeg|jpg|gif|webp);base64,([a-z0-9+\/=\s]+)$/i', $dataUrl, $m)) {
        eq_fail('Aucune image valide reçue.');
    }
    $decoded = base64_decode((string)(preg_replace('/\s+/', '', $m[1]) ?? ''), true);
    if (!is_string($decoded) || $decoded === '' || strlen($decoded) > EQ_UPLOAD_MAX) {
        eq_fail('Image invalide ou trop lourde (2 Mo maximum).');
    }
    $rawBytes = $decoded;
    $rawName = isset($in['filename']) && is_string($in['filename']) ? $in['filename'] : 'avatar.jpg';
}

// 1. Type réel et dimensions lus dans l'en-tête binaire + vérification Fileinfo sur les octets bruts
$info = @getimagesizefromstring($rawBytes);
if ($info === false || !isset(EQ_UPLOAD_TYPES[$info[2]])) {
    eq_fail('Format non autorisé : PNG, JPEG, GIF ou WebP uniquement.');
}
$width = (int)($info[0] ?? 0);
$height = (int)($info[1] ?? 0);
if ($width < 1 || $height < 1 || $width > EQ_UPLOAD_MAX_DIM || $height > EQ_UPLOAD_MAX_DIM) {
    eq_fail('Dimensions d\'image invalides (max 4096×4096 px).');
}
$mime = EQ_UPLOAD_TYPES[$info[2]];
$infoMime = eq_normalize_image_mime((string)($info['mime'] ?? ''));

if (!class_exists('finfo')) {
    eq_fail('Extension PHP fileinfo requise pour valider les images.', 500);
}
$finfo = new finfo(FILEINFO_MIME_TYPE);
$rawDetectedRaw = $finfo->buffer($rawBytes);
$rawDetected = is_string($rawDetectedRaw) ? eq_normalize_image_mime($rawDetectedRaw) : '';
if ($infoMime !== $mime || $rawDetected !== $mime) {
    eq_fail('Le contenu du fichier ne correspond pas à une image valide.');
}

// 2. Ré-encodage propre via GD si disponible (nettoie EXIF et éventuels polyglots ; échoue fermé si corrompue)
$data = null;
$reencodedByGd = false;
if (extension_loaded('gd') && function_exists('imagecreatefromstring')) {
    // Conserve les GIF animés intacts (GD imagecreatefromstring aplatirait l'animation)
    if ($info[2] !== IMAGETYPE_GIF) {
        $img = @imagecreatefromstring($rawBytes);
        if (!$img) {
            eq_fail('Image corrompue ou illisible.');
        }
        $canEncode = ($info[2] === IMAGETYPE_PNG && function_exists('imagepng'))
            || ($info[2] === IMAGETYPE_JPEG && function_exists('imagejpeg'))
            || ($info[2] === IMAGETYPE_WEBP && function_exists('imagewebp'));
        if ($canEncode) {
            ob_start();
            $encoded = false;
            if ($info[2] === IMAGETYPE_PNG) {
                imagealphablending($img, false);
                imagesavealpha($img, true);
                $encoded = imagepng($img, null, 6);
            } elseif ($info[2] === IMAGETYPE_JPEG) {
                $encoded = imagejpeg($img, null, 88);
            } elseif ($info[2] === IMAGETYPE_WEBP) {
                $encoded = imagewebp($img, null, 88);
            }
            $buf = ob_get_clean();
            unset($img);
            if (!$encoded || !is_string($buf) || strlen($buf) === 0) {
                eq_fail('Impossible de ré-encoder cette image.');
            }
            if (strlen($buf) > EQ_UPLOAD_MAX) {
                eq_fail('Image trop lourde (2 Mo maximum).');
            }
            $data = $buf;
            $reencodedByGd = true;
        } else {
            unset($img);
        }
    }
}

// 3. Double vérification Fileinfo après ré-encodage éventuel
if ($reencodedByGd && $data !== null) {
    $detectedRaw = $finfo->buffer($data);
    $detected = is_string($detectedRaw) ? eq_normalize_image_mime($detectedRaw) : '';
    $acceptable = ($detected === $mime) || ($detected === 'application/octet-stream');
    if (!$acceptable) {
        eq_fail('Le contenu du fichier ne correspond pas à une image valide.');
    }
}

if ($data === null) {
    $data = $rawBytes;
}
if (strlen($data) === 0 || strlen($data) > EQ_UPLOAD_MAX) {
    eq_fail('Image invalide ou trop lourde (2 Mo maximum).');
}

$name = eq_str_sub((string)(preg_replace('/[^\w.\- ]+/u', '_', $rawName) ?? 'image.jpg'), 0, 255);
if ($name === '') {
    $name = 'image.jpg';
}
$user = eq_current_user();
$userId = $user ? (int)$user['id'] : null;

$insertMedia = static function () use ($name, $mime, $data, $userId): int {
    eq_query(
        'INSERT INTO medias (nom, type_mime, taille, donnees, joueur_id, cree_le) VALUES (?, ?, ?, ?, ?, ?)',
        [$name, $mime, strlen($data), $data, $userId, eq_now()]
    );
    return (int)eq_pdo()->lastInsertId();
};

$mediaId = 0;
try {
    $mediaId = $insertMedia();
} catch (Throwable $e) {
    // Si la table `medias` n'existait pas encore (mise à jour depuis un schéma antérieur),
    // on la crée à la volée (d'abord avec FK, puis sans FK en cas d'incompatibilité de moteur/colonne).
    $isMissingTable = str_contains($e->getMessage(), '42S02') || str_contains($e->getMessage(), '1146');
    if ($isMissingTable) {
        try {
            try {
                eq_pdo()->exec(
                    'CREATE TABLE IF NOT EXISTS medias (
                        id INT AUTO_INCREMENT PRIMARY KEY,
                        nom VARCHAR(255) NOT NULL,
                        type_mime VARCHAR(50) NOT NULL,
                        taille INT NOT NULL,
                        donnees MEDIUMBLOB NOT NULL,
                        joueur_id INT DEFAULT NULL,
                        cree_le DATETIME DEFAULT CURRENT_TIMESTAMP,
                        FOREIGN KEY (joueur_id) REFERENCES joueurs(id) ON DELETE SET NULL
                    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
                );
            } catch (Throwable $fkErr) {
                eq_pdo()->exec(
                    'CREATE TABLE IF NOT EXISTS medias (
                        id INT AUTO_INCREMENT PRIMARY KEY,
                        nom VARCHAR(255) NOT NULL,
                        type_mime VARCHAR(50) NOT NULL,
                        taille INT NOT NULL,
                        donnees MEDIUMBLOB NOT NULL,
                        joueur_id INT DEFAULT NULL,
                        cree_le DATETIME DEFAULT CURRENT_TIMESTAMP,
                        INDEX idx_medias_joueur (joueur_id)
                    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
                );
            }
            $mediaId = $insertMedia();
        } catch (Throwable $e2) {
            error_log('[EDUQUEST upload auto-create] ' . $e2->getMessage());
            eq_fail('Impossible d\'enregistrer l\'image en base (vérifiez sql/schema.sql).', 500);
        }
    } else {
        error_log('[EDUQUEST upload] ' . $e->getMessage());
        eq_fail('Impossible d\'enregistrer l\'image en base de données.', 500);
    }
}

if ($mediaId <= 0) {
    error_log('[EDUQUEST upload] lastInsertId invalide (' . $mediaId . ') après insertion dans medias.');
    eq_fail('Erreur interne lors de l\'enregistrement de l\'image (identifiant média invalide).', 500);
}

// L'audit s'exécute APRÈS capture de $mediaId pour ne jamais écraser LAST_INSERT_ID()
eq_append_server_audit($user ? (string)$user['email'] : 'admin', 'media_upload', 'Image envoyée #' . $mediaId . ' : ' . $name);
eq_json(['ok' => true, 'id' => $mediaId, 'url' => 'media.php?id=' . $mediaId]);
