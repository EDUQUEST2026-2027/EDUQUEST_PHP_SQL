<?php
/* =============================================================================
   LEGAL.PHP — EDUQUEST v3.0.0 (PHP 8 + MySQL SQL-First / secours PWA)
   Mentions légales (LCEN), politique de confidentialité RGPD (mode serveur
   PHP/MySQL et repli local), gestion des cookies CNIL et crédits dynamiques.
   ============================================================================= */
require __DIR__ . '/includes/bootstrap.php';
?>
<!DOCTYPE html>
<html lang="fr">
<!--
  LEGAL.PHP — EDUQUEST v2.1.2 (PHP + MySQL)
  Page légale : mentions légales, politique de confidentialité et gestion des cookies.
-->
<head>
    <meta charset="UTF-8">
    <?php eq_head_bridge(false, null, null, 'minimal'); ?>
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>EDUQUEST — Mentions légales &amp; confidentialité</title>
    <meta name="description" content="EDUQUEST — Mentions légales, politique de confidentialité et gestion des cookies.">
    <meta name="theme-color" content="#0d1330">
    <meta name="robots" content="index, follow">
    <meta property="og:type" content="website">
    <meta property="og:site_name" content="EDUQUEST">
    <meta property="og:title" content="Mentions légales & confidentialité — EDUQUEST">
    <meta property="og:image" content="Image/logo.svg">
    <meta name="twitter:card" content="summary_large_image">
    <link rel="icon" type="image/svg+xml" href="Image/logo.svg">
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cinzel:wght@700;900&family=Rajdhani:wght@400;600;700&display=swap">
    <link rel="stylesheet" href="css/admin.css?v=<?= eq_e(EQ_VERSION) ?>">
    <style>
        /* Ajustements propres à la page légale (admin.css fournit la base) */
        .legal-main { max-width: 900px; margin: 0 auto; padding: 30px 20px 120px; }
        .legal-card {
            background: rgba(13, 19, 48, 0.72); border: 1px solid rgba(200, 168, 75, 0.3);
            border-radius: var(--radius); padding: 22px 26px; margin-bottom: 22px;
        }
        .legal-card h2 {
            font-family: 'Cinzel', serif; font-size: 17px; color: var(--gold-soft);
            letter-spacing: 1px; margin-bottom: 14px; text-shadow: 0 0 12px rgba(200,168,75,.3);
            overflow-wrap: break-word; word-break: break-word;
        }
        .legal-card h3 { font-size: 15px; color: var(--cyan); margin: 16px 0 6px; overflow-wrap: break-word; word-break: break-word; }
        .legal-card p, .legal-card li { color: var(--ink); line-height: 1.65; font-size: 15px; margin-bottom: 8px; overflow-wrap: break-word; }
        .legal-card ul { padding-left: 22px; margin: 6px 0 12px; }
        .legal-card code {
            font-family: 'Consolas', monospace; font-size: 13px; color: var(--cyan);
            background: rgba(95, 212, 230, 0.08); padding: 1px 6px; border-radius: 6px;
        }
        .legal-table { width: 100%; border-collapse: collapse; margin: 10px 0 14px; font-size: 14px; }
        .legal-table th, .legal-table td {
            border: 1px solid rgba(154, 167, 216, 0.25); padding: 8px 10px;
            text-align: left; vertical-align: top; color: var(--ink);
            overflow-wrap: break-word; word-break: break-word;
        }
        .legal-table th { color: var(--gold-soft); font-weight: 700; background: rgba(26, 37, 82, 0.55); }
        /* v1.21 — mobile : les tableaux défilent au doigt au lieu de faire
           déborder la page (testé à 360px, page sans scroll horizontal). */
        @media (max-width: 700px) {
            .legal-main { padding: 18px 12px calc(72px + env(safe-area-inset-bottom, 0px)); }
            .legal-card { padding: 16px 14px; overflow-x: auto; -webkit-overflow-scrolling: touch; }
            .legal-table { min-width: 520px; }
            .legal-toc {
                flex-wrap: nowrap; overflow-x: auto; -webkit-overflow-scrolling: touch;
                scrollbar-width: none; gap: 6px; padding-bottom: 4px;
            }
            .legal-toc::-webkit-scrollbar { display: none; }
            .legal-toc a {
                flex-shrink: 0; white-space: nowrap; font-size: 12.5px; padding: 8px 12px;
                min-height: 38px; display: inline-flex; align-items: center;
            }
        }
        .legal-toc { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 24px; }
        .legal-toc a {
            font-size: 13px; padding: 6px 14px; border-radius: 999px; text-decoration: none;
            border: 1px solid rgba(154, 167, 216, 0.4); color: var(--ink);
        }
        .legal-toc a:hover { border-color: var(--gold); color: var(--gold-soft); }
        .legal-updated { color: var(--muted); font-size: 13px; margin-top: -8px; margin-bottom: 18px; }
        .legal-note { border-left: 3px solid var(--gold); padding: 8px 14px; background: rgba(200, 168, 75, 0.07); border-radius: 0 10px 10px 0; }
        .legal-credits { color: var(--gold-soft); font-size: 15px; }
        .legal-credits a { color: var(--cyan); }
        .legal-credits em { color: var(--muted); font-style: italic; }
        .adm-hint { color: var(--muted); font-size: 13px; line-height: 1.6; }
    </style>
    <link rel="manifest" href="manifest.webmanifest">
</head>
<body>

    <!-- ================================================================
         BARRE SUPÉRIEURE (cohérente avec admin.php)
    ================================================================ -->
    <header class="adm-top">
        <div class="adm-brand">
            <span class="adm-logo"><svg class="eq-icon eq-icon--gold" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v18M6 21h12M4 7h16"/><path d="M4 7l-2 6a3 3 0 0 0 6 0L6 7M20 7l-2 6a3 3 0 0 0 6 0l-2-6" fill="currentColor" fill-opacity="0.16"/></svg></span>
            <div>
                <h1>EDUQUEST</h1>
                <p>Mentions légales &amp; confidentialité</p>
            </div>
        </div>
        <div class="adm-top-right">
            <a class="adm-btn adm-btn-ghost" href="credits.php" title="Voir l'équipe des créateurs">✨ Crédits</a>
            <a class="adm-btn adm-btn-ghost" href="index.php" title="Revenir au jeu"><svg class="eq-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6"/></svg> Retour au jeu</a>
        </div>
    </header>

    <main class="legal-main">

        <!-- Sommaire -->
        <nav class="legal-toc" aria-label="Sommaire">
            <a href="#mentions"><svg class="eq-icon eq-icon--gold" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="1.5" fill="currentColor" fill-opacity="0.16"/><path d="M9 7h2M13 7h2M9 11h2M13 11h2M9 15h2M13 15h2M10 21v-3h4v3"/></svg> Mentions légales</a>
            <a href="#confidentialite"><svg class="eq-icon eq-icon--cyan" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2.5" fill="currentColor" fill-opacity="0.2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/><circle cx="12" cy="16" r="1.2" fill="currentColor"/></svg> Politique de confidentialité</a>
            <a href="#cookies"><svg class="eq-icon eq-icon--gold" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9 3 3 0 0 1-3-3 3 3 0 0 1-3-3 3 3 0 0 1-3-3z" fill="currentColor" fill-opacity="0.18"/><circle cx="8.5" cy="10.5" r="1" fill="currentColor"/><circle cx="11.5" cy="15.5" r="1" fill="currentColor"/><circle cx="15" cy="13" r="1" fill="currentColor"/></svg> Cookies &amp; traceurs</a>
            <a href="#droits"><svg class="eq-icon eq-icon--cyan" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4h11a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" fill="currentColor" fill-opacity="0.16"/><path d="M8 9h7M8 13h7M8 17h4"/></svg> Vos droits</a>
            <a href="#credits"><svg class="eq-icon eq-icon--gold" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2l2.1 6.9L21 11l-6.9 2.1L12 20l-2.1-6.9L3 11l6.9-2.1L12 2z" fill="currentColor" fill-opacity="0.24"/></svg> Crédits</a>
        </nav>
        <p class="legal-updated" id="legalUpdated"></p>

        <!-- ================================================================
             1. MENTIONS LÉGALES
        ================================================================ -->
        <section class="legal-card" id="mentions">
            <h2><svg class="eq-icon eq-icon--gold" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="1.5" fill="currentColor" fill-opacity="0.16"/><path d="M9 7h2M13 7h2M9 11h2M13 11h2M9 15h2M13 15h2M10 21v-3h4v3"/></svg> Mentions légales</h2>
            <p>Conformément à l'article 6 de la loi n° 2004-575 du 21 juin 2004 pour la
            confiance dans l'économie numérique (LCEN), voici l'identité des
            intervenants de ce site :</p>

            <table class="legal-table">
                <tr><th style="width:190px;">Éditeur du site</th>
                    <td id="legalEditeur">L'équipe EDUQUEST</td></tr>
                <tr><th>Contact</th>
                    <td id="legalContact">À compléter par l'éditeur (panneau d'administration → onglet « Crédits »)</td></tr>
                <tr><th>Site web de l'éditeur</th>
                    <td id="legalSite">—</td></tr>
                <tr><th>Dépôt GitHub du projet</th>
                    <td id="legalGithub"><a href="https://github.com/EDUQUEST2026-2027/EDUQUEST_PHP_SQL" target="_blank" rel="noopener noreferrer"><svg class="eq-icon eq-icon--cyan" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21" fill="currentColor" fill-opacity="0.14"/></svg> github.com/EDUQUEST2026-2027/EDUQUEST_PHP_SQL</a></td></tr>
                <tr><th>Hébergement</th>
                    <td>Application web PHP 8 / MySQL &amp; PWA hors-ligne : hébergée sur l'infrastructure
                    de l'éditeur (ex. AlwaysData) ou exécutée en local (XAMPP / WAMP / MAMP).
                    Complétez l'identité exacte de l'hébergeur avant toute mise en ligne publique.</td></tr>
                <tr><th>Directeur de la publication</th>
                    <td id="legalDirecteur">L'équipe EDUQUEST</td></tr>
            </table>

            <p class="adm-hint">L'éditeur, son site et son e-mail se remplissent une fois pour toutes
            depuis le <b>panneau d'administration → onglet « Crédits »</b> : cette page se met à jour
            automatiquement. Avant une mise en ligne publique, complétez aussi la ligne
            « Hébergement » (cette partie dépend de l'endroit où le site sera déployé).</p>
        </section>

        <!-- ================================================================
             2. POLITIQUE DE CONFIDENTIALITÉ
        ================================================================ -->
        <section class="legal-card" id="confidentialite">
            <h2><svg class="eq-icon eq-icon--cyan" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2.5" fill="currentColor" fill-opacity="0.2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/><circle cx="12" cy="16" r="1.2" fill="currentColor"/></svg> Politique de confidentialité</h2>

            <h3>Principe fondamental : sobriété des données (PHP/MySQL &amp; repli local)</h3>
            <p>EDUQUEST fonctionne en <b>mode serveur PHP 8 / MySQL</b> pour les comptes connectés
            (synchronisation multi-appareils sur la base de l'établissement ou de l'hébergeur) et reste
            <b>100 % utilisable hors-ligne</b> pour les invités ou sans base active via le stockage local
            (<code>localStorage</code>) du navigateur. <b>Aucune donnée personnelle n'est revendue,
            cédée ni exploitée à des fins publicitaires.</b></p>

            <h3>Données traitées et finalités</h3>
            <table class="legal-table">
                <tr><th>Donnée</th><th>Finalité</th><th>Stockage</th><th>Conservation</th></tr>
                <tr><td>Pseudo, e-mail, mot de passe <i>(haché bcrypt / PBKDF2)</i>, rôle du compte</td>
                    <td>Création, authentification sécurisée et gestion des droits (élève / admin)</td>
                    <td>Table MySQL <code>joueurs</code> + cookie de session <code>EDUQUESTSID</code> (HttpOnly, SameSite=Lax) ; ou <code>localStorage</code> en mode hors-ligne</td>
                    <td>Jusqu'à suppression du compte (effacement en cascade RGPD) ou suppression des données locales</td></tr>
                <tr><td>Progression, XP, pièces, badges, classe, filière et bilan de compétences</td>
                    <td>Sauvegarde de la partie, calcul du niveau synthétique et suivi pédagogique</td>
                    <td>Tables <code>progression</code>, <code>parametres</code>, <code>quetes_journalieres</code>, <code>inventaire</code>, <code>donnees_joueur</code> + cache navigateur cloisonné par compte</td>
                    <td>Jusqu'à réinitialisation par l'administrateur ou suppression du compte</td></tr>
                <tr><td>Préférences (musique, sons, apparence, mode chrono…)</td>
                    <td>Confort d'utilisation et accessibilité</td>
                    <td>Table <code>parametres</code> et clé <code>eduquest_opts_*</code></td>
                    <td>Jusqu'à modification ou suppression du compte</td></tr>
                <tr><td>Configuration d'administration (niveaux, matières, crédits, médias)</td>
                    <td>Personnalisation pédagogique par l'administrateur</td>
                    <td>Tables <code>configuration_globale</code>, <code>medias</code> et clé <code>eduquest_admin_data</code> (secrets IA jamais renvoyés au navigateur)</td>
                    <td>Jusqu'à réinitialisation</td></tr>
                <tr><td>Choix de consentement cookies</td>
                    <td>Mémoriser votre décision (12 mois, recommandation CNIL)</td>
                    <td><code>localStorage</code> (clé <code>eduquest_cookie_consent</code>)</td>
                    <td>12 mois</td></tr>
            </table>

            <h3>Sécurité des mots de passe et des réponses</h3>
            <p>En mode serveur PHP/MySQL, chaque mot de passe est haché côté serveur par
            <b>bcrypt</b> (<code>password_hash</code>), protégé contre l'énumération et la force brute,
            et les réponses de la banque serveur (<code>questions_bank</code> / IA) sont corrigées
            uniquement côté serveur (<code>api/quiz.php</code>, <code>api/ai.php</code>). En mode
            local hors-ligne, les comptes utilisent <b>PBKDF2-SHA256 salé</b> (100 000 itérations).</p>

            <div class="legal-note">
                <b>Mode établissement / mise en ligne publique :</b> les données de comptes et de
                progression des utilisateurs connectés sont hébergées dans la base MySQL configurée
                par l'éditeur. Avant toute ouverture au public ou en établissement scolaire, complétez
                les mentions d'hébergement, la base légale et le contact du délégué à la protection
                des données (DPO) dans la section « Mentions légales ».
            </div>

            <h3>Absence de partage</h3>
            <p>Aucun service tiers n'est sollicité : pas de réseau publicitaire, pas de réseau social,
            pas d'outil de statistiques. La seule requête externe éventuelle est le chargement des
            polices de caractères (Google Fonts) par les feuilles de style ; aucune donnée de jeu ne
            lui est transmise.</p>
        </section>

        <!-- ================================================================
             3. COOKIES & TRACEURS
        ================================================================ -->
        <section class="legal-card" id="cookies">
            <h2><svg class="eq-icon eq-icon--gold" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9 3 3 0 0 1-3-3 3 3 0 0 1-3-3 3 3 0 0 1-3-3z" fill="currentColor" fill-opacity="0.18"/><circle cx="8.5" cy="10.5" r="1" fill="currentColor"/><circle cx="11.5" cy="15.5" r="1" fill="currentColor"/><circle cx="15" cy="13" r="1" fill="currentColor"/></svg> Cookies &amp; traceurs</h2>

            <p>Le site utilise <code>localStorage</code> — une zone de stockage du navigateur — pour
            fonctionner. Il ne dépose <b>aucun cookie publicitaire</b> et n'effectue
            <b>aucun suivi</b>. Les catégories sont les suivantes :</p>

            <ul>
                <li><b>Strictement nécessaires</b> (toujours actives, exemptées de consentement) :
                session de connexion, préférences d'affichage, progression du jeu, configuration
                d'administration, mémorisation de votre choix de consentement. Sans elles, le site
                ne peut pas fonctionner ; elles ne quittent jamais votre appareil.</li>
                <li><b>Mesure d'audience</b> (optionnelle, désactivée par défaut) : aucune aujourd'hui.</li>
                <li><b>Marketing / publicité</b> (optionnelle, désactivée par défaut) : aucune aujourd'hui.</li>
            </ul>

            <p>À votre première visite, un bandeau vous propose d'<b>accepter</b>, de
            <b>refuser</b> (d'un clic, aussi simple que l'acceptation, conformément aux
            recommandations de la CNIL) ou de <b>personnaliser</b> catégorie par catégorie.
            Votre choix est enregistré pour 12 mois. Vous pouvez le modifier à tout moment :</p>

            <p style="margin-top:14px;">
                <button type="button" class="adm-btn" onclick="manageCookies()"><svg class="eq-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9 3 3 0 0 1-3-3 3 3 0 0 1-3-3 3 3 0 0 1-3-3z" fill="currentColor" fill-opacity="0.18"/><circle cx="8.5" cy="10.5" r="1" fill="currentColor"/><circle cx="11.5" cy="15.5" r="1" fill="currentColor"/><circle cx="15" cy="13" r="1" fill="currentColor"/></svg> Gérer mes cookies</button>
            </p>
        </section>

        <!-- ================================================================
             4. VOS DROITS
        ================================================================ -->
        <section class="legal-card" id="droits">
            <h2><svg class="eq-icon eq-icon--cyan" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4h11a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" fill="currentColor" fill-opacity="0.16"/><path d="M8 9h7M8 13h7M8 17h4"/></svg> Vos droits</h2>
            <p>Le RGPD vous accorde des droits d'accès, de rectification, d'effacement, de portabilité
            et d'opposition sur vos données personnelles. Dans EDUQUEST, vous les exercez
            directement depuis l'application :</p>
            <ul>
                <li><b>Accès &amp; rectification</b> : connectez-vous et ouvrez la page « Options »,
                ou demandez à l'administrateur (panneau → onglet « Membres »).</li>
                <li><b>Effacement</b> : l'administrateur peut supprimer un compte depuis le panneau
                (onglet « Membres »). Pour effacer <i>toutes</i> les données de cet appareil, effacez
                les données de site du navigateur ou utilisez la réinitialisation dans le panneau
                (onglet « Réglages »).</li>
                <li><b>Portabilité</b> : la configuration d'administration est exportable en JSON
                (panneau → onglet « Réglages »).</li>
                <li><b>Réclamation</b> : vous pouvez saisir la CNIL (cnil.fr) si vous estimez que vos
                droits ne sont pas respectés.</li>
            </ul>
            <p id="legalDroitContact" class="adm-hint"></p>
        </section>

        <!-- ================================================================
             5. CRÉDITS (alimentés par le panneau d'administration)
        ================================================================ -->
        <section class="legal-card" id="credits">
            <h2><svg class="eq-icon eq-icon--gold" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2l2.1 6.9L21 11l-6.9 2.1L12 20l-2.1-6.9L3 11l6.9-2.1L12 2z" fill="currentColor" fill-opacity="0.24"/></svg> Crédits</h2>
            <p class="legal-credits" id="legalCredits">EDUQUEST — Apprendre en s'amusant.</p>
            <p class="adm-hint" style="margin-top:10px;">Ces crédits se modifient depuis le panneau
            d'administration, onglet « Crédits » : ils apparaissent aussi dans le pied de page de
            toutes les pages du jeu.</p>
        </section>

        <p class="adm-hint" style="text-align:center; margin-top:6px;">
            EDUQUEST v<?= eq_e(EQ_VERSION) ?> — Application éducative PHP/MySQL &amp; hors-ligne.<br>
            Contenus pédagogiques conformes aux programmes scolaires officiels (Collège 6e → 3e, Lycée 2de → Terminale &amp; BTS 1/2 — 19 filières, 43 matières dont Allemand).
        </p>
    </main>

    <script src="js/core/icons.js?v=<?= eq_e(EQ_VERSION) ?>"></script>
    <script src="js/db.js?v=<?= eq_e(EQ_VERSION) ?>"></script>
    <script src="js/admin-store.js?v=<?= eq_e(EQ_VERSION) ?>"></script>
    <script src="js/core/audio-manager.js?v=<?= eq_e(EQ_VERSION) ?>"></script>
    <script src="js/cookies.js?v=<?= eq_e(EQ_VERSION) ?>"></script>
    <script>
        if (window.AudioManager && typeof window.AudioManager.init === 'function') {
            window.AudioManager.init();
        }
        /**
         * Alimente la page avec les crédits personnalisés (AdminStore) et
         * branche le bouton « Gérer mes cookies » sur le bandeau (cookies.js).
         */
        (function initLegalPage() {
            'use strict';

            /** Échappe les entités HTML pour toute insertion dynamique via innerHTML. */
            function esc(s) {
                return String(s == null ? '' : s)
                    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
                    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
            }
            /** Vérifie qu'une URL saisie dans les crédits n'emploie pas un schéma dangereux. */
            function isSafeUrl(raw) {
                const s = String(raw || '').trim();
                if (!s || /^(javascript|vbscript|data):/i.test(s) || s.startsWith('//')) return false;
                return /^https?:\/\//i.test(s) || !s.includes(':');
            }
            /** Met à jour le texte brut (`textContent`) d'un élément ciblé par son identifiant. */
            function text(id, val) {
                const el = document.getElementById(id);
                if (el) el.textContent = val || el.textContent;
            }
            const ghSvg = (window.EduIcons && typeof window.EduIcons.svg === 'function')
                ? window.EduIcons.svg('github', { size: 14, tone: 'cyan' })
                : '';

            // Crédits effectifs (avec repli si admin-store.js est indisponible)
            let c = null;
            try { c = window.AdminStore ? AdminStore.getCredits() : null; } catch { /* stockage bloqué */ }
            if (c) {
                text('legalEditeur', c.creatorName);
                text('legalDirecteur', c.creatorName);
                text('legalContact', c.contactEmail
                    ? c.contactEmail + (c.website ? ' — ' + c.website : '')
                    : '');
                text('legalSite', c.website || '—');
                text('legalDroitContact', c.contactEmail
                    ? 'Contact pour vos données personnelles : ' + c.contactEmail + '.'
                    : '');

                const parts = [];
                if (c.studioName) parts.push('<b>' + esc(c.studioName) + '</b>');
                if (c.creatorName) parts.push('Créé par ' + esc(c.creatorName));
                if (c.website && isSafeUrl(c.website)) {
                    const url = /^https?:\/\//i.test(c.website) ? c.website : 'https://' + c.website;
                    parts.push('<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(c.website) + '</a>');
                }
                if (c.githubUrl && isSafeUrl(c.githubUrl)) {
                    const ghUrl = /^https?:\/\//i.test(c.githubUrl) ? c.githubUrl : 'https://' + c.githubUrl;
                    const ghEl = document.getElementById('legalGithub');
                    if (ghEl) ghEl.innerHTML = '<a href="' + esc(ghUrl) + '" target="_blank" rel="noopener noreferrer">' + ghSvg + ' ' + esc(c.githubUrl.replace(/^https?:\/\//i, '')) + '</a>';
                    parts.push('<a href="' + esc(ghUrl) + '" target="_blank" rel="noopener noreferrer">' + ghSvg + ' GitHub</a>');
                }
                if (c.contactEmail) parts.push('<a href="mailto:' + esc(c.contactEmail) + '">' + esc(c.contactEmail) + '</a>');
                let html = parts.join(' · ');
                if (c.tagline) html += (html ? ' — ' : '') + '<em>' + esc(c.tagline) + '</em>';
                if (html) {
                    const el = document.getElementById('legalCredits');
                    if (el) el.innerHTML = html;
                }
            }

            // Date de mise à jour de la page
            const upd = document.getElementById('legalUpdated');
            if (upd) {
                const now = new Date();
                upd.textContent = 'Dernière mise à jour : ' + now.toLocaleDateString('fr-FR', { year: 'numeric', month: 'long' })
                    + ' — les personnalisations affichées proviennent du panneau d\'administration.';
            }
        })();

        /** Rouvre le bandeau de consentement (cookies.js écoute cet événement). */
        function manageCookies() {
            window.dispatchEvent(new Event('eduquest:cookie-reopen'));
        }
    </script>
</body>
</html>
