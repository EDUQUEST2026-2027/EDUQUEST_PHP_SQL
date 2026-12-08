# Résultats des tests

## Environnement

La machine d'audit (Windows 11, Git Bash et PowerShell) **ne dispose ni de PHP, ni de Node.js, ni de MySQL**. Python n'y est pas non plus. Par conséquent :

- **Aucun test automatisé n'a été exécuté.** Ni `npm test`, ni `node --test`, ni `php -l`.
- **Aucune attaque n'a été rejouée en conditions réelles.** Aucun serveur, aucune base de test, aucune requête HTTP.
- **Aucune vulnérabilité n'a été « reproduite » dynamiquement avant correction.** Chacune a été établie par analyse statique du code, avec le chemin d'exploitation tracé fichier par fichier, puis confirmée par au moins un second agent indépendant pour les principales.

Aucun test n'est présenté ici comme exécuté s'il ne l'a pas été.

## Vérifications réellement effectuées (statiques)

| Vérification | Méthode | Résultat |
|---|---|---|
| Cartographie du dépôt et état Git initial | `git status`, `git ls-files` | Arbre propre sur `main`, aucun travail utilisateur en attente |
| Audit de vague 1 (30 périmètres, 12 agents) | Lecture du code | 49 constats (aucun CRITICAL) |
| Syntaxe PHP de tous les morceaux modifiés (vague 1) | Relecture par l'agent de vérification | Aucune erreur d'analyse détectée |
| Fonctions et constantes définies avant usage | Relecture par l'agent de vérification | OK |
| Syntaxe JS des morceaux modifiés | Relecture par l'agent de vérification | OK |
| Flux fonctionnels (connexion, inscription, déconnexion, PIN, mot de passe admin, repli IA, quêtes, médias, migrations, `.htaccess`, `deploy.yml`) | Relecture par l'agent de vérification | **1 bloquant trouvé et corrigé** : nouveau jeton CSRF ignoré par le client après le PIN, ce qui aurait cassé le panneau admin |
| Tentative de contournement de chaque correctif | Red Team post-correctif | 2 contournements (`members.php`, liaison des secrets incomplète) et 3 effets de bord (DoS par compteurs globaux, oracle e-mail admin) : **tous corrigés ensuite** |
| Correctifs faits après ces passes | Relecture par l'auteur uniquement | **Non revérifiés par un tiers** (liste dans `REMAINING_RISKS.md` §1) |
| Secrets dans le diff | Relecture du diff | Aucun secret ajouté |

## Tests automatisés ajoutés (non exécutés)

`tests/security-audit-2026.test.js` contient 18 tests de non-régression (SEC-01 à SEC-18). Ils lisent le code source et échouent si un correctif est retiré :
- génération IA protégée ;
- lecture de `X-Forwarded-For` ;
- compteurs incrémentés avant vérification ;
- clés de déblocage alignées ;
- inactivité, version et rotation du PIN ;
- mot de passe actuel requis et révocation des sessions ;
- liaison secret / endpoint ;
- protections SSRF ;
- pass-the-hash ;
- date des quêtes et `attempts` ;
- sanitizer en échec fermé ;
- PDO, `root` et gestionnaire d'exceptions ;
- configuration serveur ;
- RGPD des journaux ;
- coût des articles ;
- purge locale à la déconnexion.

`tests/site-gate.test.js` a été adapté à la nouvelle logique du login avec le portail.

**À exécuter :**
```
npm run check:all
```

**Risque connu :** d'autres tests existants qui vérifient des chaînes précises du code modifié pourraient échouer. Une recherche ciblée n'en a trouvé qu'un (adapté), mais l'exécution reste à faire.

## Tests manuels à réaliser avant mise en production

1. **Connexion :**
   - élève et admin ;
   - mauvais mot de passe ×9 depuis une IP (doit répondre 429) ;
   - connexion depuis une autre IP pendant ce temps (doit fonctionner).
2. **PIN admin :** saisie, puis toute action admin juste après (pas d'erreur 419), puis inactivité au-delà du délai.
3. **Mot de passe :** changer le sien (le mot de passe actuel est demandé) ; une autre session ouverte du même compte doit être déconnectée.
4. **Portail privé activé :**
   - un élève reçoit 503 ;
   - un admin avec le bon mot de passe passe ;
   - un admin avec un mauvais mot de passe reçoit 503 ;
   - le code testeur fonctionne.
5. **IA :**
   - visiteur anonyme : repli local ;
   - élève : question générée, absente de la banque active ;
   - admin : modifier l'URL d'un fournisseur sans ressaisir la clé, la clé doit être vidée.
6. **Proxy AlwaysData :** aucune API ne doit répondre « Origine de la requête refusée ». Les journaux doivent afficher la vraie IP du client.
7. **URL sensibles à appeler (toutes doivent répondre 403 ou 404) :**
   - `/.git/config`
   - `/.git/HEAD`
   - `/includes/config.local.json`
   - `/.user.ini`
   - `/SECURITY_AUDIT/EXECUTIVE_SUMMARY.md`
   - `/Creation_Tables.TXT`

## Régressions éventuelles identifiées (comportements volontairement modifiés)

- **PIN après déploiement :** chaque admin doit ressaisir son PIN une fois.
- **Inactivité admin sans PIN :** l'admin est déconnecté et doit se reconnecter.
- **Questions IA générées par les élèves :** elles ne sont plus publiées automatiquement et attendent la validation d'un admin.
- **Code testeur :** un nouveau code doit faire au moins 8 caractères.
- **Nouveau PIN sur HTTP hors `localhost` :** il ne peut plus être enregistré (format `sh2_` refusé).
- **Vidage de l'historique d'erreurs (`attempts`) :** un élève ne peut plus le vider via la synchronisation.
- **Portail fermé :** un admin qui se trompe de mot de passe voit « accès restreint » au lieu de « identifiants incorrects ».
- **Quotas :** 1 500 corrections de quiz par jour par compte, 400 par IP invitée ; 300 questions IA par jour par compte.
