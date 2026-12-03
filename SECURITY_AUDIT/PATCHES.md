# Correctifs appliqués — liste exhaustive des fichiers modifiés

**Tests effectués pour tous les fichiers :** relecture statique uniquement. L'agent de vérification a contrôlé la syntaxe PHP/JS, les fonctions et constantes définies, ainsi que les flux fonctionnels. La Red Team post-correctif a tenté de contourner chaque correctif. **Aucune exécution** : PHP, Node et MySQL ne sont pas disponibles. Les correctifs ajoutés après ces deux passes sont signalés « non revérifié ».

| Fichier | Ancien problème | Modification / protection ajoutée | Justification | Réf. |
|---|---|---|---|---|
| `api/ai.php` | `fetch` anonyme ; questions sauvegardées actives ; `bankId` exposé | Compte requis ; `actif=0` pour les non-admins ; `bankId` réservé aux admins ; 300 générations / jour / compte | Empêcher la publication de contenu injecté et l'abus des API payantes | V-01 |
| `includes/n8n-client.php` | SSRF IPv4 seulement, sans épinglage ; réponse non bornée ; prompt non borné ; jeton n8n global envoyé à tout fournisseur | `eq_n8n_resolve_safe_url` (A + AAAA, CGNAT, ULA, link-local, IPv4 mappée) ; `CURLOPT_RESOLVE` sur toutes les IP validées ; réponse limitée à 1 Mo ; champs de prompt tronqués ; jeton global limité aux webhooks globaux | Rebond DNS, coût, vol de jeton | V-02, V-08, V-17 |
| `includes/security-log.php` | XFF le plus à gauche ; clés de déblocage fausses ; journaux jamais purgés ; jokers LIKE | Saut XFF le plus à droite ; `eq_client_ip_bucket` / `eq_ip_bucket_of` (/64, IPv4 mappée) ; déblocage aligné (préfixes) ; purge automatique à 365 jours ; `eq_erase_account_logs` ; clés `auth`/`audit` de la purge ; `eq_like_pattern` | Limites de débit fiables, RGPD | V-03, V-12, V-13, V-44 |
| `api/auth.php` | Courses sur les compteurs ; verrouillage par un tiers ; oracle quand le portail est fermé ; mot de passe admin changé sans l'actuel ; PIN sans régénération | Incrément avant vérification (login, register, PIN, profile) ; verrou (e-mail, IP) + plafond global avec exemption des IP connues ; réponse 503 unique portail fermé ; mot de passe actuel pour tous ; régénération de session + rotation CSRF + `pin_ver` après le PIN ; plafond global des échecs de PIN ; entrées typées | Force brute, déni de service, révocation | V-04, V-07, V-12, V-24, V-25 |
| `api/gate.php` | Course ; code court ; miroir d'audit pollué par les anonymes | Incrément avant vérification ; plafond global sur les échecs ; journal SQL seulement pour les échecs anonymes | Force brute du portail | V-05, V-27 |
| `includes/gate.php` | Code minimum 4 caractères | Minimum 8 ; constante `EQ_GATE_RL_MAX_GLOBAL` | Force brute | V-05 |
| `api/quiz.php` | Corrigé aspirable sans limite | Plafond quotidien utilisateur / invité ; IP en bucket | Réduction (partielle) | V-09 |
| `api/members.php` | Auto-réinitialisation du mot de passe ; journaux conservés après suppression ; pseudos non nettoyés | Refus de l'auto-réinitialisation ; effacement des journaux du compte ; `eq_clean_username` ; audit avec l'ID au lieu de l'e-mail | Révocation, RGPD | V-07, V-13, V-36 |
| `api/catalog.php` | Secret masqué restauré pour un nouvel endpoint ; jeton conservé via `array_merge` | Liaison `eq_secret_binding` (URL, type, en-tête, URL de validation) | Vol de clé API | V-08 |
| `api/logs.php` | Garde CSV incomplète | Préfixes `\n | %` et espaces initiaux neutralisés | Injection de formules | V-37 |
| `api/upload.php` | Aucun quota ; fileinfo facultatif | 60 uploads / h ; fileinfo obligatoire | Saturation, validation | V-28 |
| `includes/bootstrap.php` | Erreurs masquées tard ; pas de gestionnaire d'exceptions ; XFP falsifiable ; inactivité admin inopérante ; aucune révocation de session ; pas de contrôle Origin ; corps 4 Mo pour un admin non validé | Masquage en tête + `set_exception_handler` ; XFP accepté seulement depuis le proxy ; `eq_is_admin` réécrit (expiration, `pin_ver`, minuteur après CSRF) ; `eq_admin_pin_version`, `eq_has_admin_role` ; empreinte `pwfp` ; `eq_require_same_origin` (+ `X-Forwarded-Host`) | Sessions, fuite d'informations, CSRF en profondeur | V-06, V-24, V-31, V-34, V-39 |
| `includes/accounts.php` | Pass-the-hash ; hash factice à coût fixe ; caractères bidi ; course à l'inscription | `$looksLikeHash` ; hash factice au coût courant ; `eq_clean_username` (ZWJ conservé) ; SQLSTATE 23000 → 409 | Authentification | V-11, V-36, V-38 |
| `includes/state.php` | Date des quêtes fournie par le client ; `attempts` vidable ; sanitizer en échec ouvert ; secrets liés au seul ID ; PIN `sh2_` accepté | Date serveur + rétention 30 jours ; refus de `{}` / `[]` ; renvoie `{}` en cas d'échec ; `eq_secret_binding` ; PIN `pbkdf2_` seulement ; `pin_ver` mis à jour pour l'auteur | Déni de service, secrets | V-08, V-10, V-15, V-26, V-43 |
| `includes/db.php` | Multi-requêtes ; repli `root` | `MYSQL_ATTR_MULTI_STATEMENTS=false` ; `root` refusé hors local ; `eq_like_pattern` | Moindre privilège | V-35, V-44 |
| `includes/questions.php` | Jokers LIKE | `eq_like_pattern` | — | V-44 |
| `media.php` | Portail en échec ouvert ; cookie non durci | 503 en cas d'erreur ; paramètres de cookie identiques à bootstrap | — | V-29 |
| `.htaccess` | `.git/` protégé par une seule règle ; règles sensibles à la casse | `RedirectMatch 404` pour les dossiers cachés et `config.local.*` ; `[NC]` ; `(?i)` ; `.sqlite`, `.db`, `.tmp` bloqués | Défense en profondeur | V-30 |
| `.user.ini` (nouveau) | — | `display_errors=Off`, `log_errors`, session stricte, `zend.exception_ignore_args` | Durcissement PHP-FPM | V-31 |
| `.gitignore` | Bases locales versionnables | `*.sqlite`, `*.sqlite3`, `*.db`, `config.local.json.tmp` | Éviter une nouvelle fuite (R-04) | V-20 |
| `.github/workflows/deploy.yml` | Pas de `permissions` ; droits du fichier de config ; `.vscode` déployé | `permissions: contents: read`, `concurrency`, écriture atomique + `chmod 600`, suppression de `.vscode` | CI / CD | V-30, V-32 |
| `outils/dev-router.php` | Contournement par `\` | Rejet de `\` et de l'octet nul | Serveur de dev | V-33 |
| `outils/diagnostic.php` | Longueur du mot de passe dans les logs CI | « (défini, masqué) » | Fuite d'informations | V-45 |
| `js/db.js` | Nouveau jeton CSRF ignoré après le PIN (**bloquant**) ; données locales conservées après déconnexion | `serverRequest` applique tout `csrf` renvoyé (non revérifié) ; purge du scope local après synchronisation réussie | Régression évitée, confidentialité | V-14, V-24 |
| `js/admin.js` | Pas de mot de passe actuel ; `cost` brut ; placeholder « 4+ car. » | Demande du mot de passe actuel ; `Number(cost)` ; « 8+ car. » | — | V-07, V-16 |
| `js/admin-store.js` | `cost` non normalisé | `_parseIntPreserveZero` dans `getShopItems()` | XSS stockée | V-16 |
| `js/app.js` | `${s.cost}` / `${t.cost}` dans `innerHTML` | `Number(...) || 0` | XSS stockée | V-16 |
| `tests/security-audit-2026.test.js` (nouveau) | — | 18 tests statiques de non-régression (SEC-01 à SEC-18) | Non-régression | — |
| `tests/site-gate.test.js` | Assertion sur l'ancien code du login | Adaptée à la nouvelle logique (portail avant le mot de passe élève) | — | V-25 |
| `SECURITY_AUDIT/*` (nouveau) | — | Rapports d'audit | — | — |
