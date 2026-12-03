# Résumé exécutif — Audit de sécurité EDUQUEST (3-4 décembre 2026)

## Périmètre et méthode

- **Application :** PHP 8, MySQL/MariaDB (PDO), JavaScript vanilla, PWA, Apache `.htaccess`, hébergement AlwaysData.
- **Volume :** 192 fichiers suivis, environ 50 000 lignes.
- **Vague 1 :** 12 agents d'audit en lecture seule couvrant les 30 périmètres demandés (injection SQL, authentification, autorisation, base de données, PHP, XSS, CSRF, sessions, fichiers, API, JS, logique métier, SSRF/XXE, RCE/LFI, cryptographie, configuration, dépendances, fuite d'informations, conditions de course, contrôle d'accès, flux financiers, admin, RGPD, en-têtes, validation des entrées, encodage des sorties, architecture, chaînes d'attaque, Red Team).
- **Corrections :** toutes centralisées par un seul auteur, pour éviter les modifications concurrentes.
- **Vague 2 :** vérification des correctifs et Red Team indépendante post-correctif. Leurs constats ont été corrigés à leur tour.

## État initial

Le socle était déjà sérieux :
- requêtes préparées partout ;
- jeton CSRF sur toutes les API ;
- sessions durcies ;
- échappement HTML systématique ;
- secrets masqués côté client ;
- uploads stockés en base et servis en sandbox.

Les faiblesses portaient sur :
- les limites de débit (IP falsifiable, conditions de course) ;
- une génération IA anonyme qui publiait du contenu dans la banque partagée ;
- la gestion des sessions admin (inactivité, PIN, révocation) ;
- la liaison entre secrets stockés et endpoints ;
- la conformité RGPD.

## État final

- **Vulnérabilités identifiées :** 49 (0 CRITICAL, 1 HIGH, 22 MEDIUM, 20 LOW, 6 INFO). Détail dans `VULNERABILITIES.md`.
- **Corrigées :** 31.
- **Partiellement corrigées :** 5.
- **Non corrigées (documentées) :** 13, dont 6 MEDIUM :
  - économie du jeu calculée côté client ;
  - CSP `unsafe-inline` ;
  - données personnelles dans l'historique Git ;
  - droits DDL du compte web ;
  - RGPD (Google Fonts, mentions légales, droits des élèves) ;
  - portail privé en échec ouvert si la base tombe.

**Risque résiduel : MODÉRÉ.** Aucun chemin n'a été trouvé vers :
- une injection SQL ;
- une exécution de code ;
- les données d'un autre utilisateur ;
- les droits administrateur.

Les risques restants concernent l'intégrité du jeu (triche sur son propre compte), la défense en profondeur (CSP) et la conformité RGPD. **Le site n'est pas déclaré « 100 % sécurisé ».**

## État des tests

⚠ **Aucun test dynamique n'a pu être exécuté** : PHP, Node.js et MySQL sont absents de la machine d'audit.

- Toutes les vérifications sont des relectures de code, faites par 2 agents indépendants en plus de l'auteur.
- La relecture a permis de corriger 1 régression bloquante avant le commit (rotation du jeton CSRF après le PIN).
- 18 tests de non-régression statiques ont été ajoutés (`tests/security-audit-2026.test.js`), **non exécutés**.
- Plusieurs correctifs dépendent du comportement du proxy AlwaysData et doivent être testés en production. Voir `TEST_RESULTS.md`.

## Références Git

- **Commit des correctifs :** `d4c7fa6` « Big patch de Majeur de Sécurité » (29 fichiers, créé par le propriétaire du dépôt).
- **Commit de ce rapport :** commit local suivant, « security: comprehensive security audit and vulnerability remediation », non poussé.

## Actions prioritaires pour le propriétaire

1. Lancer `npm run check:all` et les tests manuels de `TEST_RESULTS.md`, en particulier la connexion, le PIN admin et le contrôle Origin derrière le proxy.
2. Décider de la purge de `api/storage/eduquest.sqlite` dans l'historique Git (réécriture + force-push) et changer les mots de passe des comptes concernés.
3. Créer un compte MySQL web limité aux opérations sur les données (`DATABASE_SECURITY.md`).
4. Forcer HTTPS dans AlwaysData. Ajouter l'empreinte SSH et l'épinglage par SHA dans `deploy.yml`.
5. Planifier les chantiers de `REMAINING_RISKS.md` : récompenses calculées côté serveur, CSP avec nonces, polices auto-hébergées, mise à jour de `legal.php`, export et suppression de compte en libre-service.
