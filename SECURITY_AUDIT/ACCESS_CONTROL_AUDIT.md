# Audit du contrôle d'accès

Rôles réellement présents :
- **Anonyme** (visiteur)
- **Élève** (`role = 'eleve'`)
- **Admin non validé** (rôle admin, PIN non saisi ou session expirée)
- **Admin** (`eq_is_admin()` = rôle admin, plus PIN validé s'il est activé, plus session non expirée)
- **Testeur** (session anonyme déverrouillée par le code du portail privé)

Il n'existe ni modérateur ni super-administrateur.

Toutes les routes `api/*.php` passent par `eq_api_init()` : méthode POST obligatoire, contrôle `Origin`, base disponible, jeton CSRF (`hash_equals`). Toutes les décisions d'autorisation sont prises **côté serveur**. Le rôle est relu en base à chaque requête : il n'est jamais lu depuis un cookie, le localStorage ou la requête.

## Matrice des permissions (après correctifs)

| Fonctionnalité | Anonyme | Élève | Admin non validé | Admin |
|---|---|---|---|---|
| Accès à ses données personnelles (`auth me`, état injecté) | — | ✅ (son `uid` de session uniquement) | ✅ | ✅ |
| Accès aux données d'autres utilisateurs | ❌ | ❌ (aucun ID client accepté ; clés de synchro liées à son propre scope) | ❌ | ✅ (`members.php`) |
| Liste des membres | ❌ (sait seulement si un admin existe) | ❌ | ❌ | ✅ (sans hash de mot de passe) |
| Créer / modifier / supprimer un membre | ❌ | ❌ | ❌ | ✅ (pas le dernier admin ; pas son propre mot de passe : passe par `profile` avec le mot de passe actuel) |
| Modification des rôles | ❌ | ❌ (`register` impose `eleve`, `profile` limité au pseudo et au mot de passe) | ❌ | ✅ (pas d'auto-rétrogradation) |
| Changer son mot de passe | — | ✅ mot de passe actuel requis | ❌ | ✅ mot de passe actuel requis |
| Accès à l'administration (`admin.php`) | coquille HTML seulement, aucune donnée | idem | idem, plus écran PIN | ✅ |
| Journaux de sécurité (`api/logs.php`) | ❌ | ❌ | ❌ | ✅ |
| Catalogue, règles, config IA (`api/catalog.php`) | ❌ | ❌ | ❌ | ✅ (secrets masqués, liés à leur endpoint) |
| Banque de questions (`api/questions.php`) | ❌ | ❌ | ❌ | ✅ |
| Upload d'images (`api/upload.php`) | ❌ | ❌ | ❌ | ✅ (60 / h, images matricielles uniquement) |
| Portail privé : déverrouiller par code | ✅ (10 / IP / 15 min + plafond global d'échecs) | ✅ | ✅ | ✅ |
| Portail privé : activer / configurer / révoquer | ❌ | ❌ | ❌ | ✅ |
| Clés de synchro globales `eduquest_admin_*` | ❌ | ❌ | ❌ | ✅ |
| Génération de questions IA (`ai fetch`) | ❌ **(corrigé)** | ✅ 30 / min, 300 / jour, enregistrées inactives | ✅ | ✅ (enregistrées actives) |
| Test d'un fournisseur IA (`ai test`) | ❌ | ❌ | ❌ | ✅ |
| Correction de quiz (`quiz check`) | ✅ 60 / min, 400 / jour par IP | ✅ 60 / min, 1 500 / jour | ✅ | ✅ |
| Médias (`media.php?id=`) | ✅ images publiques (503 si portail fermé) | ✅ | ✅ | ✅ |
| Outils `outils/*.php` | ❌ (`.htaccess` + garde CLI / inclusion) | ❌ | ❌ | ❌ (CLI uniquement) |

## Points vérifiés

- **Pas d'IDOR / BOLA :**
  - `sync`, `profile`, `me`, l'historique des quiz et `ai validate` utilisent tous `$_SESSION['uid']`.
  - `ai validate` n'accepte que les questions stockées dans la session de l'appelant.
  - Changer un ID dans une requête ne donne accès à rien.
- **Pas d'élévation verticale :** aucune route accessible à un élève n'écrit la colonne `role`.
- **Contrôle admin uniforme :** toutes les routes admin vérifient `eq_is_admin()`. Le simple test `role === 'admin'` n'est utilisé que là où c'est voulu : `verify_pin`, passage du portail, `media.php`.
- **Mode secours JS (base indisponible) :** l'« admin » local n'existe que dans le localStorage du navigateur. Toutes les API répondent alors 503, donc aucun accès serveur n'est possible.
- **Masquer un bouton n'est jamais la protection :** chaque action est revérifiée côté serveur.

## Faiblesses résiduelles du contrôle d'accès

Voir `REMAINING_RISKS.md` :
- course sur la protection « dernier administrateur » ;
- PIN commun à tous les admins, désactivable sans le saisir ;
- coquille `admin.php` publique ;
- `media.php` sans contrôle de propriétaire (seuls les admins peuvent uploader, donc toutes les images sont publiques par conception).
