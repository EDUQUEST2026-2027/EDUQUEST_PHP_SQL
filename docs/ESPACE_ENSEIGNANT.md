# Espace Enseignant (`prof.php`) — EDUQUEST v3.4.0

Ce document décrit l'interface dédiée aux professeurs introduite en **v3.2.0** : ce qu'elle permet de faire, comment l'élève la voit, les routes API qu'elle appelle, les 6 tables SQL ajoutées et les règles de sécurité qui l'encadrent.

> Public visé : enseignants et administrateurs (sections 1 à 4), développeurs et mainteneurs (sections 5 à 9).

---

## 1. Accès et rôles

| Rôle | Accès à `prof.php` | Périmètre |
|---|---|---|
| `enseignant` | Oui (capacité `teacher.panel`) | **Uniquement ses propres classes** (`classes_groupes.prof_id = son id`) et les élèves inscrits dans ces classes |
| `admin` | Oui, en mode **superviseur** | Toutes les classes de tous les enseignants ; lien « 🛡️ Console Admin » vers `admin.php` |
| `eleve` | Non | Voit les missions et messages de ses profs dans `dashboard.php` (voir section 4) |

- **Créer un compte enseignant :** `admin.php → Membres`, puis attribuer le rôle `enseignant`. Il n'existe pas d'inscription publique enseignant.
- **Entrer dans l'espace :** une fois connecté, le bouton de l'accueil (`index.php`) affiche « Espace Enseignant » et pointe vers `prof.php` pour un enseignant (vers `admin.php` pour un admin). Un admin ouvre aussi `prof.php` depuis la console (`🎓 Interface Prof`).
- **Connexion directe :** `prof.php` affiche son propre formulaire de connexion si aucun compte personnel n'est connecté. Pour un admin dont le panneau est verrouillé (inactivité), le formulaire sert au déverrouillage (`DB.unlockAdminPanel`).
- **Liens profonds :** `prof.php?classe=<id>` ouvre directement le tableau de bord d'une classe ; `prof.php?tab=<onglet>` ouvre un onglet (`overview`, `classes`, `alerts`, `assignments`, `messages`, `questions`).

---

## 2. Navigation de l'interface

La barre latérale (`js/prof/prof-app.js`) propose 6 onglets :

| Onglet | Module JS | Contenu |
|---|---|---|
| 🏠 Vue d'ensemble | `prof-app.js` | KPIs (classes actives, élèves, élèves à aider, missions actives), raccourcis et alertes prioritaires |
| 🏫 Mes classes | `classes-view.js`, `class-detail-view.js` | Cartes des classes actives et archivées, recherche, création/édition, projection du code, tableau de bord de classe |
| ⚠️ Élèves à aider | `prof-app.js` | Liste triée des élèves « en difficulté » puis « à surveiller » (40 max) |
| 🎯 Missions & Devoirs | `assignments-view.js` | Création et suivi des devoirs par classe ou par élève |
| 💬 Annonces & Messages | `messages-view.js` | Annonces de classe et messages individuels, accusés de lecture |
| 📝 Questions & Cours | `questions-view.js` | Banque de questions SQL et signalements des élèves |

La fiche d'un élève s'ouvre dans un tiroir latéral (`student-drawer.js`) depuis n'importe quelle liste d'élèves.

---

## 3. Fonctionnalités détaillées

### 3.1 Gestion des classes

- **Créer / modifier** une classe : nom, niveau et filière par défaut, matière principale, année scolaire, description. Un admin peut choisir ou changer l'enseignant responsable (`profId`).
- **Code d'invitation** généré automatiquement (4 premiers caractères du nom + 4 caractères aléatoires, ex. `BTSC-4K9M`), régénérable à tout moment.
- **Projection au tableau** : code en grand, **QR Code SVG généré localement** (`js/prof/qr-svg.js`, aucune requête externe) et lien direct `dashboard.php?join=CODE`.
- **Archiver / réactiver**, **dupliquer** (avec ou sans les élèves) et **supprimer** une classe.
- **Inviter des élèves** existants par e-mail (un par un ou par lot) : l'élève reçoit une invitation qu'il accepte ou refuse depuis son tableau de bord ; avant son accord, l'enseignant ne voit que « invitation envoyée » (pseudo + statut) et ne peut rien faire sur ce compte (réglage admin `teacherEmailAddRequiresConsent`, activé par défaut) ; **créer un compte élève** directement dans la classe (un mot de passe temporaire est affiché une seule fois), **retirer**, **déplacer** ou **copier** des élèves vers une autre de ses classes.
- **Export CSV** de la classe (UTF-8 avec BOM, cellules neutralisées contre l'injection de formules).

### 3.2 Tableau de bord d'une classe

Quatre onglets (`class-detail-view.js`) :

1. **Élèves** : liste avec sélection multiple et **actions groupées** (déblocage de niveau, palier adaptatif, bonus collectif, transfert/copie).
2. **Matrice Élèves × Matières** : moyenne d'étoiles par case, code couleur (vert ≥ 2,4 ★, orange ≥ 1,8 ★, rouge en dessous).
3. **Questions les plus ratées** par la classe (à partir de `questions_historique`).
4. **Classement interne** et missions actives de la classe.

### 3.3 Alertes « Élèves à aider »

Calculées côté serveur par `eq_teacher_evaluate_student_alert()` (`api/teacher.php`) :

| Statut | Condition |
|---|---|
| `struggling` (en difficulté) | Au moins un niveau validé **et** moyenne < 1,8 ★ |
| `attention` (à surveiller) | Aucun niveau validé, jamais connecté, ou inactif depuis plus de 7 jours |
| `ok` | Aucun des cas ci-dessus |

### 3.4 Fiche Élève (tiroir latéral)

1. **Progression** par matière (niveaux validés, moyenne, nombre de 3 ★, palier adaptatif) et quêtes du jour.
2. **Difficultés** : questions SQL récemment ratées.
3. **Coups de pouce** :
   - choisir le palier adaptatif d'une matière (`remediation`, `standard`, `approfondissement`) ou le réinitialiser ;
   - débloquer une matière jusqu'à un niveau donné (1 à 100) sans effacer les étoiles déjà gagnées ;
   - lever les pénalités « 3 ★ » (verrous de tentatives) ;
   - bonus d'encouragement : jusqu'à 200 XP et 100 pièces, **3 bonus max par élève et par 24 h** ;
   - changer le niveau scolaire / la filière de l'élève.
4. **Carnet pédagogique privé** : notes visibles uniquement par l'enseignant auteur, jamais par l'élève.
5. **Aide compte** : génération d'un mot de passe temporaire (15 max par heure et par enseignant). Le compte est marqué `doit_changer_mdp = 1` ; le mot de passe temporaire expire après 72 h (réglage admin `tempPasswordTtlHours`).

### 3.5 Missions & Devoirs

- Une mission cible **toute une classe** ou **un seul élève** de cette classe, porte sur une matière (et un niveau facultatif), avec une échéance et une récompense (jusqu'à 500 XP et 250 pièces).
- Quatre types d'objectif (`objectif_type`) :

| Type | L'élève doit… | Exemple de cible |
|---|---|---|
| `levels_count` | valider N niveaux (≥ 1 ★) dans la matière | 3 |
| `reach_level` | atteindre le niveau numéro N | 10 |
| `stars_count` | cumuler N étoiles | 15 |
| `quiz_perfect` | obtenir N niveaux à 3 ★ | 2 |

- La **progression est recalculée par le serveur** à partir de la table `progression` (jamais à partir de ce que le navigateur envoie). Un devoir terminé ne régresse jamais.
- L'enseignant voit une barre de complétion, les retardataires et le détail élève par élève (`progress`).

### 3.6 Annonces & Messages

- Trois catégories : `annonce` (toute la classe, épinglable), `conseil` et `encouragement` (un élève précis).
- Accusés de lecture : « Lu par X / Y élèves ».
- 50 envois max par heure et par enseignant.

### 3.7 Questions & Cours

L'onglet reprend la banque de questions SQL (`api/questions.php`, capacité `questions.manage`) : consultation, filtres, création, édition, activation, suppression, et traitement des signalements remontés par les élèves. Le serveur refuse une question dont la matière ne correspond pas au niveau / à la filière choisis.

---

## 4. Côté élève

- **Rejoindre une classe** : saisir le code donné par le professeur, scanner le QR Code ou ouvrir le lien `dashboard.php?join=CODE` (ou `index.php?join=CODE`). Le niveau et la filière par défaut de la classe sont appliqués à l'élève.
- **Espace Classe dans `dashboard.php`** (`js/features/teacher-hub.js`) :
  - « Missions de mes profs » : progression calculée par le serveur, bouton pour lancer la matière, puis réclamation de la récompense (créditée une seule fois, en transaction).
  - « Messages & Annonces » : annonces épinglées, conseils personnels, marquage « lu ».
  - Le bloc est masqué si l'élève n'a ni mission active ni message.

---

## 5. Fichiers concernés

```text
prof.php                         # Page de l'Espace Enseignant (coquille HTML, charge css/prof.css et js/prof/*)
css/prof.css                     # Styles dédiés (cartes, matrice, tiroir, projection)
api/teacher.php                  # Vue d'ensemble, tableau de classe, fiche élève, coups de pouce, carnet, comptes, CSV
api/assignments.php              # Missions & devoirs (prof) + mes missions / réclamation (élève)
api/teacher-messages.php         # Annonces & messages (prof) + boîte de réception (élève)
api/classes.php                  # Classes : création, membres, archivage, duplication, transfert, codes
js/prof/prof-api.js              # Client API (CSRF), utilitaires, référentiels, notifications
js/prof/prof-app.js              # Coquille, authentification, navigation, liens profonds
js/prof/classes-view.js          # Cartes de classes, formulaire, projection QR
js/prof/class-detail-view.js     # Tableau de bord d'une classe (4 onglets)
js/prof/student-drawer.js        # Fiche Élève (5 onglets)
js/prof/assignments-view.js      # Missions & devoirs
js/prof/messages-view.js         # Annonces & messages
js/prof/questions-view.js        # Questions & signalements
js/prof/qr-svg.js                # Générateur QR Code SVG local (versions 1 à 6, ECC L)
js/features/teacher-hub.js       # Espace Classe côté élève (dashboard.php)
js/admin/classes-panel.js        # Rubrique admin « Classes & Profs » (supervision globale)
tests/teacher-panel.test.js      # Tests automatisés de l'Espace Enseignant
```

---

## 6. Référence API

Toutes les routes : **POST JSON** + jeton CSRF (`eq_api_init()`), réponse JSON `{ ok: true, ... }` ou erreur HTTP avec `{ ok: false, error }`.

### 6.1 `api/teacher.php` (capacité `teacher.panel`)

| Action | Paramètres | Rôle |
|---|---|---|
| `overview` | — | Classes, KPIs, alertes (40 max) |
| `class_dashboard` | `classeId`, `niveau?` | Élèves, matrice, questions ratées, classement |
| `student_detail` | `joueurId`, `inspectNiveau?` | Fiche élève complète |
| `student_help` | `joueurId`, `helpType`, + selon le type : `matiere`, `niveau`, `tier`, `niveauNum`, `xpBonus`, `coinsBonus`, `motif` | `set_adaptive_tier`, `clear_attempts`, `reset_adaptive`, `unlock_level`, `encourage_bonus` |
| `class_bulk_help` | `classeId`, `helpType`, `joueurIds[]` (80 max ; vide = toute la classe, limitée aux 80 premiers élèves) + mêmes paramètres | `set_adaptive_tier`, `unlock_level`, `encourage_bonus` (150 XP / 75 pièces max, 2 bonus collectifs par classe et par 24 h) |
| `note_save` | `joueurId`, `noteId?`, `classeId?`, `contenu` | Crée ou modifie une note privée |
| `note_delete` | `noteId` | Supprime une note de l'auteur |
| `create_student` | `classeId`, `username`, `email` | Crée un compte élève dans la classe (40 / heure) |
| `student_update_level` | `joueurId`, `niveau`, `filiere?` | Change le niveau / la filière |
| `student_reset_temp_password` | `joueurId` | Mot de passe temporaire (15 / heure) |
| `export_class_csv` | `classeId` | Export CSV de la classe |

### 6.2 `api/assignments.php`

| Action | Qui | Paramètres |
|---|---|---|
| `list` | prof | `classeId?`, `includeInactive?` |
| `create` / `update` | prof (40 modifications / heure) | `devoirId` (update), `classeId`, `joueurId?`, `titre`, `consigne?`, `matiere`, `niveau?`, `objectifType`, `objectifCible` (1–300), `dateEcheance?`, `recompenseXp` (0–500), `recompenseCoins` (0–250), `actif?` |
| `delete` | prof | `devoirId` |
| `progress` | prof | `devoirId` |
| `my_assignments` | élève | — |
| `claim_reward` | élève | `devoirId` |

### 6.3 `api/teacher-messages.php`

| Action | Qui | Paramètres |
|---|---|---|
| `list` | prof | `classeId?`, `joueurId?` |
| `send` | prof (50 / heure) | `classeId`, `joueurId?`, `categorie`, `titre`, `contenu`, `epingle?` |
| `toggle_pin` | prof | `messageId` |
| `delete` | prof | `messageId` |
| `inbox` | élève | — |
| `mark_read` | élève | `messageId` ou `markAll` |

### 6.4 `api/classes.php`

Voir l'en-tête du fichier pour la liste complète. Actions élève : `my_classes` (classes + invitations en attente), `join` (rôle élève uniquement ; 15 essais / 15 min par compte, 40 codes erronés / 15 min par IP), `leave`, `accept_invitation`, `decline_invitation`. Actions personnel (`classes.manage`) : `list`, `teachers` (admin), `create`, `update`, `archive`, `add_member` (30 / 10 min), `add_members_batch` (10 lots / 10 min), `duplicate`, `transfer_member`, `regen_code`, `delete`, `members` (+ invitations en attente), `remove_member`, `cancel_invitation`.

---

## 7. Schéma SQL : 6 tables Espace Enseignant (32 tables au total)

| Table | Rôle | Clés importantes |
|---|---|---|
| `questions_historique` | Chaque réponse d'un élève à une question SQL (alimentée par `api/quiz.php`) | `user_id`, `question_id`, `correct` |
| `notes_enseignant` | Carnet privé prof → élève | `prof_id`, `joueur_id`, `classe_id` |
| `devoirs_missions` | Missions et devoirs (classe entière si `joueur_id` NULL) | `prof_id`, `classe_id`, `objectif_type`, `objectif_cible`, `date_echeance` |
| `devoirs_suivi` | Avancement et récompense par élève | unique (`devoir_id`, `joueur_id`), `statut` (`a_faire`, `en_cours`, `termine`), `recompense_reclamee` |
| `messages_prof` | Annonces, conseils, encouragements | `classe_id`, `joueur_id` (NULL = toute la classe), `categorie`, `epingle` |
| `messages_prof_lus` | Accusés de lecture | clé primaire (`message_id`, `joueur_id`) |

Colonnes ajoutées à `classes_groupes` : `matiere_principale`, `description`, `annee_scolaire`, `archivee`.

Toutes ces tables sont créées par `sql/schema.sql` et par la migration additive `outils/migrate.php` (exécutée à chaque déploiement). Elles sont vérifiées par `eq_db_health()` (`includes/db.php`) et `outils/diagnostic.php`. Si la migration n'a pas encore tourné, les routes élève répondent avec une liste vide (`migrated: false`) au lieu d'une erreur.

---

## 7 bis. Droits et limites pilotés depuis l'admin (v3.3.0)

L'administrateur règle l'Espace Enseignant sans toucher au code : **admin.php → Réglages → « Espace Enseignant : droits & limites »**.

| Réglage (`configuration_site`) | Effet | Défaut | Bornes |
|---|---|---|---|
| `teacherCanCreateClasses` | créer et dupliquer des classes | oui | — |
| `teacherCanAddStudentsByEmail` | `add_member`, `add_members_batch` | oui | — |
| `teacherCanCreateStudentAccounts` | `create_student` | oui | — |
| `teacherCanResetStudentPasswords` | `student_reset_temp_password` | oui | — |
| `teacherCanManageQuestions` | créer, modifier, (dés)activer, supprimer, importer des questions | oui | — |
| `teacherCanSendMessages` | publier des annonces | oui | — |
| `teacherCanCreateMissions` | créer et modifier des missions | oui | — |
| `teacherCanGiveBonus` | bonus d'encouragement (individuel et collectif) | oui | — |
| `teacherCanUnlockLevels` | déblocage de niveaux (individuel et collectif) | oui | — |
| `teacherCanExportCsv` | export CSV d'une classe | oui | — |
| `teacherMaxClasses` | classes actives par enseignant | 0 (illimité) | 0–200 |
| `teacherMaxBonusXp` / `teacherMaxBonusCoins` | plafond d'un bonus individuel (collectif : 3/4, max 150 / 75) | 200 / 100 | 0–200 / 0–100 |
| `teacherMissionMaxXp` / `teacherMissionMaxCoins` | récompense maximale d'une mission | 500 / 250 | 0–500 / 0–250 |
| `teacherEmailLookupsPerDay` | adresses e-mail vérifiables par 24 h | 200 | 0–200 |

- Le serveur applique ces réglages (`includes/teacher-policy.php`) : une action désactivée répond **HTTP 403** avec un message clair. `prof.php` masque en plus les boutons concernés et affiche la liste des fonctions désactivées sur la vue d'ensemble.
- Les plafonds ne peuvent que **réduire** les limites d'origine. Les administrateurs ne sont jamais limités.
- Ces clés ne passent jamais par le blob `admin_data` (une ancienne copie ne peut pas les écraser) ; chaque enregistrement est tracé dans `logs_audit` (`teacher_policy_save`).
- API : `api/catalog.php` `get_teacher_policy` / `save_teacher_policy` (admin), `api/teacher.php` `policy` (et champ `policy` de `overview`).

---

## 8. Sécurité et cloisonnement

- **Contrôle côté serveur systématique** : chaque action vérifie que la classe appartient à l'enseignant (`eq_teacher_assert_class`) ou que l'élève est inscrit dans une de ses classes (`eq_teacher_owns_student`, `eq_assert_teacher_student_access`). Une action ne peut jamais viser un compte `admin` ou `enseignant`.
- **Listes filtrées** : sans filtre de classe, `api/analytics.php` et `api/members.php` ne renvoient à un enseignant que les élèves de ses classes.
- **Limites de débit** (`eq_counter_hit`, non appliquées aux admins) : voir les chiffres en section 6.
- **Journal d'audit** (`logs_audit`) : toutes les actions sensibles sont tracées (`teacher_set_tier`, `teacher_unlock_level`, `teacher_bulk_bonus`, `teacher_create_student`, `teacher_temp_password`, `teacher_export_csv`, `teacher_assignment_*`, `teacher_message_*`, etc.).
- **Récompenses** : la progression des devoirs est recalculée par le serveur, et la réclamation se fait une seule fois dans une transaction verrouillée (`FOR UPDATE`).
- **QR Code** généré dans le navigateur : aucune donnée envoyée à un service tiers.

---

## 9. Tests

```bash
node --test tests/teacher-panel.test.js   # Espace Enseignant uniquement
npm test                                  # Toutes les suites
```

`tests/teacher-panel.test.js` couvre le schéma et les migrations, le RBAC et le cloisonnement, la validité du QR Code SVG, l'intégrité de `prof.php` / `js/prof/*` et le lien `?join=CODE`.
