/* ==========================================================================
   APP.JS — EDUQUEST v3.3.0
   Contrôleur principal de l'application (front-end multi-vues).

   RÔLE ARCHITECTURAL :
   - Orchestre le cycle de vie de toutes les vues de jeu :
     * `index.php` (`initAccueil`, `initConnexion`)
     * `dashboard.php` (`initDashboard` : Matières, Bilan & Compétences,
       Boutique, Succès, Quêtes journalières, Aperçu carte & Quiz modal)
     * `map.php` (`initMap` : piste sinueuse jusqu'à 100 niveaux, sélecteur
       d'avatar, progression étoilée et quiz avec correction serveur/locale)
   - Injecte et synchronise la modale Options unifiée sur place (`ensureOptionsModal`
     + `initOptions`) sans quitter la page courante.
   - Applique l'apparence globale (thèmes boutique + dérivation dynamique de
     palette CSS, luminosité & couleur des boutons), les effets environnementaux,
     les confettis Canvas (`Celebrate`), les badges (`checkBadges`) et l'anti-triche.

   DÉPENDANCES AMONT (chargées avant app.js selon les vues) :
   - `DB` (js/db.js), `AdminStore` (js/admin-store.js), `QuestionBank` (js/question-bank.js)
   - `GameRules`, `QuizEngine`, `QuizSession`, `QuizTimer`, `AiProvider`,
     `AdaptiveEngine`, `AudioManager`, `EduIcons`, `SkillsSummary`, `DailyQuests`, `EduCookies`
   - `window.EDUQUEST_SERVER` (questions issues de MySQL `questions_bank` via PHP)

   EXPORTS SUR `window` :
   - `Celebrate`, `checkBadges`, `comboTierName`
   - `_openLoginModal`, `_openOptionsModal`, `_closeOptionsModal`, `_syncOptionsModalUI`
   - `_showStatHelp`, `_toggleQuizHint`, et handlers d'actions `_dash*`

   SOMMAIRE :
   0. Gestionnaire d'erreurs global (PWA / résilience UI)
   1. Utilitaires partagés, apparence, thèmes boutique & environnement
   2. Système audio global (délégation AudioManager)
   3. Notifications & page d'accueil (`initAccueil`)
   4. Authentification & compte (`initConnexion`)
   5. Modale Options unifiée sur place (`ensureOptionsModal`, `initOptions`)
   6. Moteur de célébrations & confettis Canvas (`Celebrate`)
   7. Helpers transverses Quiz, indices, série/combo & boutique
   8. Carte interactive des matières & quiz de carte (`initMap`)
   9. Catalogues partagés, matières effectives & moteur de badges (`checkBadges`)
   10. Tableau de bord interactif (`initDashboard`)
   11. Initialisation globale (`DOMContentLoaded` & Service Worker PWA)
   ========================================================================== */

/* ==========================================================================
   0. GESTIONNAIRE D'ERREURS GLOBAL (EDUQUEST v2.1.2)
   Capture les erreurs JS synchrones et promesses rejetées fatales pour afficher
   une UI de récupération élégante plutôt qu'un écran blanc figé.
   ========================================================================== */

/**
 * Installe les écouteurs globaux `error` et `unhandledrejection` sur `window`.
 * Filtre les erreurs navigateur bénignes (ResizeObserver, autoplay audio, réseau
 * transitoire) afin de n'afficher l'écran de secours qu'en cas de panne réelle.
 *
 * @returns {void}
 */
function setupGlobalErrorHandler() {
    /**
     * Échappe les entités HTML d'un message d'erreur avant injection dans l'overlay.
     *
     * @param {*} str - Valeur brute à assainir.
     * @returns {string} Chaîne échappée contre les injections HTML.
     */
    function sanitize(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    /**
     * Détermine si une erreur capturée correspond à un incident bénin connu des
     * navigateurs/PWA (ne nécessitant pas de bloquer l'interface).
     *
     * @param {string} msg - Message de l'erreur.
     * @param {*} err - Objet Error ou raison de rejet associée.
     * @returns {boolean} `true` si l'erreur peut être ignorée pour l'écran de crash.
     */
    function isBenignError(msg, err) {
        const text = String(msg || '') + ' ' + String(err && err.message ? err.message : '');
        // Erreurs non fatales fréquentes dans les navigateurs ou PWA
        return (
            text.includes('ResizeObserver') ||
            text.includes('play() failed') ||
            text.includes('NotAllowedError') ||
            text.includes('AbortError') ||
            text.includes('Failed to fetch') ||
            text.includes('NetworkError') ||
            text.includes('Script error.')
        );
    }

    /**
     * Monte un écran modal plein écran (`#eduquest-crash-screen`) permettant à
     * l'utilisateur de recharger la page ou d'ignorer l'erreur. Idempotent.
     *
     * @param {string} msg - Description technique affichée dans le bloc `<code>`.
     * @param {boolean} [isPromise=false] - Indique si l'erreur provient d'une promesse rejetée.
     * @returns {void}
     */
    function showErrorScreen(msg, isPromise = false) {
        if (!document.body) {
            document.addEventListener('DOMContentLoaded', () => showErrorScreen(msg, isPromise), { once: true });
            return;
        }
        if (document.getElementById('eduquest-crash-screen')) return;
        const alertSvg = (typeof window !== 'undefined' && window.EduIcons)
            ? window.EduIcons.svg('alert', { size: 52, tone: 'danger' })
            : '';
        const reloadSvg = (typeof window !== 'undefined' && window.EduIcons)
            ? window.EduIcons.svg('refresh', { size: 16 })
            : '';
        const crashScreen = document.createElement('div');
        crashScreen.id = 'eduquest-crash-screen';
        crashScreen.setAttribute('role', 'alertdialog');
        crashScreen.setAttribute('aria-modal', 'true');
        crashScreen.style.cssText = `
            position: fixed; top: 0; left: 0; width: 100vw; height: 100vh;
            background: rgba(10, 15, 36, 0.95); backdrop-filter: blur(10px);
            z-index: 999999; display: flex; flex-direction: column;
            justify-content: center; align-items: center; color: white;
            font-family: var(--font-pixel-ui, 'Cinzel', serif); text-align: center;
            padding: 20px; box-sizing: border-box;
        `;
        crashScreen.innerHTML = `
            <div style="margin-bottom: 15px; color: #ff6b81;">${alertSvg}</div>
            <h1 style="color: #ff4757; margin-bottom: 12px; font-size: 1.8rem;">Oups... Une coquille s'est glissée !</h1>
            <p style="color: #a4b0be; max-width: 600px; margin-bottom: 25px; line-height: 1.5; font-size: 0.95rem;">
                Le jeu a rencontré un problème inattendu.<br>
                <code style="display: block; margin-top: 12px; padding: 10px; background: #2f3542; color: #ff6b81; border-radius: 6px; font-family: monospace; font-size: 0.85rem; word-break: break-all;">${sanitize(msg)}</code>
            </p>
            <div style="display: flex; gap: 12px; flex-wrap: wrap; justify-content: center;">
                <button type="button" id="eduquest-crash-reload-btn" style="
                    background: linear-gradient(135deg, #1e90ff, #3742fa);
                    border: none; padding: 12px 24px; color: white; font-weight: bold;
                    border-radius: 8px; cursor: pointer; font-size: 1rem;
                    display: inline-flex; align-items: center; gap: 8px;
                    box-shadow: 0 4px 15px rgba(30, 144, 255, 0.4);
                ">${reloadSvg} Recharger la page</button>
                <button type="button" id="eduquest-crash-dismiss-btn" style="
                    background: rgba(255, 255, 255, 0.12); border: 1px solid rgba(255, 255, 255, 0.2);
                    padding: 12px 20px; color: #ced6e0; font-weight: 600;
                    border-radius: 8px; cursor: pointer; font-size: 0.95rem;
                ">Continuer malgré tout</button>
            </div>
        `;
        document.body.appendChild(crashScreen);
        const reloadBtn = document.getElementById('eduquest-crash-reload-btn');
        if (reloadBtn) reloadBtn.addEventListener('click', () => window.location.reload());
        const dismissBtn = document.getElementById('eduquest-crash-dismiss-btn');
        if (dismissBtn) dismissBtn.addEventListener('click', () => crashScreen.remove());
    }

    window.addEventListener('error', (event) => {
        console.error("Global error caught:", event.error || event.message);
        if (isBenignError(event.message, event.error)) return;
        showErrorScreen(event.message || "Erreur de script inconnue.");
    });

    window.addEventListener('unhandledrejection', (event) => {
        console.error("Unhandled promise rejection:", event.reason);
        const msg = event.reason instanceof Error ? event.reason.message : String(event.reason);
        if (isBenignError(msg, event.reason)) return;
        showErrorScreen("Erreur asynchrone : " + msg, true);
    });
}
setupGlobalErrorHandler();

/* ==========================================================================
   1. UTILITAIRES PARTAGÉS
   Fonctions simples utilisées sur plusieurs pages.
   ========================================================================== */

/** Version interne héritée de l'application — affichée dans le footer lorsqu'aucun crédit n'est défini. */
const APP_VERSION = '1.30.0';

/**
 * Rend une icône SVG issue du catalogue unifié `window.EduIcons` (js/core/icons.js).
 *
 * @param {string} name - Identifiant symbolique de l'icône.
 * @param {number} [size=16] - Taille en pixels.
 * @param {string} [tone=''] - Teinte CSS optionnelle ('gold', 'cyan', 'emerald', 'danger', 'muted'…).
 * @param {string} [className=''] - Classes CSS additionnelles.
 * @returns {string} Balise `<svg>` prête à l'insertion, ou chaîne vide si `EduIcons` est absent.
 */
function eqIcon(name, size = 16, tone = '', className = '') {
    if (typeof window !== 'undefined' && window.EduIcons && typeof window.EduIcons.svg === 'function') {
        return window.EduIcons.svg(name, { size, tone, className });
    }
    return '';
}

/**
 * Convertit un emoji ou nom symbolique en icône SVG unifiée (repli échappé HTML si absent).
 *
 * @param {string} val - Emoji source ou nom d'icône.
 * @param {number} [size=16] - Taille en pixels.
 * @param {string} [tone=''] - Teinte CSS optionnelle.
 * @param {string} [className=''] - Classes CSS additionnelles.
 * @returns {string} HTML de l'icône SVG ou texte échappé.
 */
function eqEmoji(val, size = 16, tone = '', className = '') {
    if (typeof window !== 'undefined' && window.EduIcons && typeof window.EduIcons.fromEmoji === 'function') {
        return window.EduIcons.fromEmoji(val, { size, tone, className });
    }
    return escapeHtml(val || '');
}

/**
 * Génère le rendu d'une rangée d'étoiles pleines/vides (bornée entre 1 et 5 étoiles max).
 *
 * @param {number} count - Nombre d'étoiles obtenues.
 * @param {number} [max=3] - Nombre maximal d'étoiles affichées.
 * @param {number} [size=14] - Taille en pixels de chaque étoile.
 * @returns {string} HTML SVG ou chaîne Unicode `★`/`☆` de secours.
 */
function eqStars(count, max = 3, size = 14) {
    const m = Math.max(1, Math.min(5, Number(max) || 3));
    const c = Math.max(0, Math.min(m, Number(count) || 0));
    if (typeof window !== 'undefined' && window.EduIcons && typeof window.EduIcons.stars === 'function') {
        return window.EduIcons.stars(c, m, size);
    }
    return '★'.repeat(c) + '☆'.repeat(m - c);
}

/**
 * Retire un éventuel emoji en tête de libellé afin d'éviter les doublons visuels
 * lorsqu'une icône SVG `EduIcons` est affichée devant le texte.
 *
 * @param {string} text - Libellé brut.
 * @returns {string} Libellé nettoyé.
 */
function eqStripEmoji(text) {
    if (typeof window !== 'undefined' && window.EduIcons && typeof window.EduIcons.stripLeadingEmoji === 'function') {
        return window.EduIcons.stripLeadingEmoji(text);
    }
    return String(text || '');
}

/**
 * Valide qu'une couleur est au format hexadécimal CSS strict (`#rgb` ou `#rrggbb`)
 * afin d'empêcher toute injection CSS dans un attribut `style="..."`.
 *
 * @param {*} val - Couleur candidate.
 * @param {string} [fallback='#c8a84b'] - Couleur de repli sûre.
 * @returns {string} Couleur hexadécimale validée.
 */
function safeHexColor(val, fallback = '#c8a84b') {
    const s = String(val || '').trim();
    return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(s) ? s : fallback;
}

/**
 * Vérifie qu'une URL externe (site web, GitHub…) n'utilise pas de schéma dangereux
 * (`javascript:`, `vbscript:`, `data:`, URL protocol-relative `//`).
 *
 * @param {*} raw - URL brute saisie en administration.
 * @returns {boolean} `true` si l'URL peut être utilisée dans un lien `href`.
 */
function isSafeExternalUrl(raw) {
    const s = String(raw || '').trim();
    if (!s) return false;
    if (/^(javascript|vbscript|data):/i.test(s)) return false;
    if (/^https?:\/\//i.test(s)) return true;
    return !s.includes(':') && !s.startsWith('//');
}

/**
 * Calcule une couleur de texte à fort contraste (`#0b1220` ou `#f0f4ff`) selon
 * la luminance relative WCAG 2.1 d'une couleur hexadécimale `#rrggbb`.
 *
 * @param {string} hex - Couleur de fond au format `#rrggbb`.
 * @returns {'#0b1220'|'#f0f4ff'} Couleur de texte garantissant la lisibilité.
 */
function _contrastTextForHex(hex) {
    const clean = String(hex || '').replace('#', '');
    if (!/^[0-9a-f]{6}$/i.test(clean)) return '#f0f4ff';
    const lin = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    const r = lin(parseInt(clean.slice(0, 2), 16) / 255);
    const g = lin(parseInt(clean.slice(2, 4), 16) / 255);
    const b = lin(parseInt(clean.slice(4, 6), 16) / 255);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return lum > 0.179 ? '#0b1220' : '#f0f4ff';
}

/**
 * Lit de façon défensive la configuration globale du site pilotée depuis `admin.php`.
 *
 * @returns {Object} Configuration `AdminStore.siteConfig`, ou objet vide si indisponible.
 */
function getSiteConfigSafe() {
    return (typeof AdminStore !== 'undefined' && typeof AdminStore.getSiteConfig === 'function')
        ? (AdminStore.getSiteConfig() || {})
        : {};
}

/** Retourne le solde initial de pièces configuré par l'administrateur (défaut 30). */
function getStartingCoinsSafe() {
    try {
        if (typeof AdminStore !== 'undefined' && typeof AdminStore.getRewardsConfig === 'function') {
            const v = Number(AdminStore.getRewardsConfig().startingCoins);
            if (Number.isFinite(v) && v >= 0) return Math.round(v);
        }
    } catch { /* ignore */ }
    return 30;
}

/** Retourne l'XP requis par niveau de joueur configuré par l'administrateur (défaut 100). */
function getXpPerLevelSafe() {
    try {
        if (typeof AdminStore !== 'undefined' && typeof AdminStore.getRewardsConfig === 'function') {
            const v = Number(AdminStore.getRewardsConfig().xpPerPlayerLevel);
            if (Number.isFinite(v) && v >= 20) return Math.round(v);
        }
    } catch { /* ignore */ }
    return 100;
}

/** Vrai si l'utilisateur connecté est admin ou enseignant (exempté des verrous élèves). */
function isStaffSessionSafe() {
    try {
        const u = (typeof DB !== 'undefined' && typeof DB.getCurrentUser === 'function') ? DB.getCurrentUser() : null;
        return Boolean(u && (u.role === 'admin' || u.role === 'enseignant'));
    } catch { return false; }
}

/**
 * Applique l'identité visuelle textuelle (titre d'onglet, texte alternatif du logo,
 * messages de sortie) configurée dans `admin.php`.
 *
 * @returns {void}
 */
function applySiteBranding() {
    if (typeof document === 'undefined') return;
    const cfg = getSiteConfigSafe();
    const siteTitle = (typeof cfg.title === 'string' && cfg.title.trim()) ? cfg.title.trim() : 'EDUQUEST';
    if (document.documentElement) {
        if (!document.documentElement.dataset.origTitle && document.title) {
            document.documentElement.dataset.origTitle = document.title;
        }
        const baseTitle = document.documentElement.dataset.origTitle || document.title;
        if (baseTitle) {
            document.title = baseTitle.replace(/EDUQUEST/g, siteTitle);
        }
    }
    const logoImg = document.querySelector('.logo-image');
    if (logoImg) logoImg.alt = siteTitle;
    const exitTitleEl = document.querySelector('#exitPage .exit-title');
    if (exitTitleEl && cfg.exitTitle) exitTitleEl.textContent = cfg.exitTitle;
    const exitSubEl = document.querySelector('#exitPage .exit-subtitle');
    if (exitSubEl && cfg.exitSubtitle) exitSubEl.textContent = cfg.exitSubtitle;

    // Bandeau événement temporaire planifié (si actif côté SQL)
    const activeEvs = (typeof window !== 'undefined' && window.EDUQUEST_SERVER && window.EDUQUEST_SERVER.catalog && Array.isArray(window.EDUQUEST_SERVER.catalog.activeEvents))
        ? window.EDUQUEST_SERVER.catalog.activeEvents
        : [];
    const annEl = document.getElementById('siteAnnouncement');
    if (annEl && activeEvs.length > 0 && (!cfg.announcement || !String(cfg.announcement).trim())) {
        const ev = activeEvs[0];
        const parts = [`🎉 ${ev.titre}`];
        if (ev.xpMult > 1) parts.push(`XP ×${ev.xpMult}`);
        if (ev.coinsMult > 1) parts.push(`Pièces ×${ev.coinsMult}`);
        if (ev.description) parts.push(ev.description);
        annEl.textContent = parts.join(' · ');
        annEl.hidden = false;
    }
}

/** Retourne les multiplicateurs actifs (XP & Pièces) issus des événements planifiés pour une matière. */
function getActiveEventMultipliers(subjectId) {
    const activeEvs = (typeof window !== 'undefined' && window.EDUQUEST_SERVER && window.EDUQUEST_SERVER.catalog && Array.isArray(window.EDUQUEST_SERVER.catalog.activeEvents))
        ? window.EDUQUEST_SERVER.catalog.activeEvents
        : [];
    let xpMult = 1;
    let coinsMult = 1;
    const sub = String(subjectId || '').toLowerCase();
    for (let i = 0; i < activeEvs.length; i++) {
        const ev = activeEvs[i];
        if (!ev) continue;
        if (ev.matiereId && String(ev.matiereId).toLowerCase() !== sub) continue;
        xpMult = Math.max(xpMult, Math.min(3, Number(ev.xpMult) || 1));
        coinsMult = Math.max(coinsMult, Math.min(3, Number(ev.coinsMult) || 1));
    }
    return { xpMult, coinsMult };
}

/**
 * Affiche une transition dynamique d'expulsion lors d'un changement de classe/filière
 * ou d'un accès à une matière hors programme, puis exécute `onComplete` ou redirige.
 * Désactivable via `AdminStore.siteConfig.showExpulsionTransition === false`.
 *
 * @param {string} newNiveauLabel - Libellé du niveau cible affiché par défaut.
 * @param {string} [reasonText=''] - Message explicatif personnalisé (échappé HTML).
 * @param {string|null} [targetUrl='dashboard.php'] - URL de redirection si `onComplete` est absent.
 * @param {function(): void|null} [onComplete=null] - Callback exécuté à l'issue de l'animation (850 ms).
 * @returns {void}
 */
function triggerClassChangeExpulsion(newNiveauLabel, reasonText = '', targetUrl = 'dashboard.php', onComplete = null) {
    const cfg = getSiteConfigSafe();
    if (cfg.showExpulsionTransition === false) {
        if (typeof onComplete === 'function') onComplete();
        else if (targetUrl) window.location.replace(targetUrl);
        return;
    }

    if (window._expulsionTimer) {
        clearTimeout(window._expulsionTimer);
        window._expulsionTimer = null;
    }
    const existing = document.getElementById('eduquest-class-expulsion');
    if (existing) existing.remove();

    const descHtml = reasonText
        ? escapeHtml(reasonText)
        : `Passage au programme <b>${escapeHtml(newNiveauLabel || 'scolaire')}</b>.<br>Retour dynamique vers les matières autorisées…`;

    const overlay = document.createElement('div');
    overlay.id = 'eduquest-class-expulsion';
    overlay.className = 'class-expulsion-overlay';
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.innerHTML = `
        <div class="class-expulsion-card">
            <div class="class-expulsion-icon">${eqIcon('gradCap', 44, 'gold')}</div>
            <div class="class-expulsion-title">Changement de parcours détecté</div>
            <div class="class-expulsion-desc">${descHtml}</div>
            <div class="class-expulsion-bar">
                <div class="class-expulsion-bar-fill" id="class-expulsion-bar-fill"></div>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);
    if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
            const fill = document.getElementById('class-expulsion-bar-fill');
            if (fill) fill.style.width = '100%';
        });
    }

    window._expulsionTimer = setTimeout(() => {
        window._expulsionTimer = null;
        if (typeof onComplete === 'function') {
            overlay.remove();
            onComplete();
        } else if (targetUrl) {
            window.location.replace(targetUrl);
        }
    }, 850);
}

/* ---------------------------------------------------------------------------
 * COULEUR DES THÈMES DE LA BOUTIQUE (EDUQUEST v2.1.2)
 * Les thèmes intégrés ont une palette CSS fixe (`[data-theme="…"]` dans global.css).
 * Lorsqu'un administrateur crée un thème ou modifie la couleur d'un thème existant,
 * une palette complète est dérivée de cette couleur et appliquée via variables CSS
 * (`data-theme-custom` sur `<html>`). Déclenché automatiquement par `MutationObserver`
 * à chaque changement de `data-theme`.
 * --------------------------------------------------------------------------- */
const SHOP_THEME_VARS = ['--c-gold', '--dash-skin', '--c-blue', '--c-ocean', '--c-deep', '--c-night', '--theme-glow'];

/**
 * Interpole linéairement deux couleurs hexadécimales `#rrggbb` selon `ratio` (0..1)
 * pour dériver les teintes sombres de fond d'un thème personnalisé.
 *
 * @param {string} hex - Couleur d'accent source (`#rrggbb`).
 * @param {string} targetHex - Couleur cible de mélange (ex. `#000000`).
 * @param {number} ratio - Proportion de `targetHex` dans [0, 1].
 * @returns {string} Couleur hexadécimale `#rrggbb` résultante.
 */
function mixHexColor(hex, targetHex, ratio) {
    const parse = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
    const a = parse(hex), b = parse(targetHex);
    return '#' + a.map((v, i) => Math.round(v + (b[i] - v) * ratio).toString(16).padStart(2, '0')).join('');
}

/**
 * Dérive et injecte les variables CSS de palette (`SHOP_THEME_VARS`) sur `<html>`
 * lorsque le thème actif (`data-theme`) est un thème personnalisé ou dont la couleur
 * catalogue a été surchargée en administration. Retire les variables inline si le
 * thème intégré utilise sa palette CSS native.
 *
 * @returns {void}
 */
function applyShopThemeColor() {
    if (typeof document === 'undefined' || !document.documentElement) return;
    const root = document.documentElement;
    const id = root.getAttribute('data-theme') || 'default';
    const item = getShopCatalogSafe().find(it => it && it.category === 'theme' && it.id === id && !it.disabled);
    const color = item && /^#[0-9a-f]{6}$/i.test(String(item.color || '')) ? String(item.color).toLowerCase() : '';
    const defaults = (typeof AdminStore !== 'undefined' && Array.isArray(AdminStore.DEFAULT_SHOP_ITEMS)) ? AdminStore.DEFAULT_SHOP_ITEMS : [];
    const def = defaults.find(d => d.id === id);
    // Palette CSS d'origine si thème intégré non modifié ; palette dérivée sinon
    const useCustom = Boolean(color) && (!def || String(def.color || '').toLowerCase() !== color);
    if (!useCustom) {
        SHOP_THEME_VARS.forEach(v => root.style.removeProperty(v));
        root.removeAttribute('data-theme-custom');
        return;
    }
    const r = parseInt(color.slice(1, 3), 16), g = parseInt(color.slice(3, 5), 16), b = parseInt(color.slice(5, 7), 16);
    root.style.setProperty('--c-gold', color);
    root.style.setProperty('--dash-skin', color);
    root.style.setProperty('--c-blue', mixHexColor(color, '#000000', 0.45));
    root.style.setProperty('--c-ocean', mixHexColor(color, '#000000', 0.72));
    root.style.setProperty('--c-deep', mixHexColor(color, '#000000', 0.86));
    root.style.setProperty('--c-night', mixHexColor(color, '#000000', 0.93));
    root.style.setProperty('--theme-glow', `rgba(${r}, ${g}, ${b}, 0.22)`);
    root.setAttribute('data-theme-custom', '');
}

// Observe toute modification de l'attribut `data-theme` pour resynchroniser la palette dérivée
if (typeof document !== 'undefined' && document.documentElement && typeof MutationObserver !== 'undefined') {
    new MutationObserver(applyShopThemeColor)
        .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}

/**
 * Applique globalement les 4 couches de réglages d'apparence sur `<html>` :
 * 1. Thème de la boutique (`data-theme`), en vérifiant la possession effective du thème
 * 2. Luminosité des boutons (`--btn-brightness`, bornée entre 45 % et 110 %)
 * 3. Couleur personnalisée de l'interface (`data-ui-custom`, `--ui-bg-tint`, `--ui-accent`)
 * 4. Couleur personnalisée des boutons (`data-btn-custom`, contraste texte WCAG auto)
 * Respecte les valeurs par défaut et le verrouillage admin (`allowClientAppearance`).
 *
 * @returns {void}
 */
function applyAppearanceSettings() {
    if (typeof document === 'undefined' || !document.documentElement) return;
    const root = document.documentElement;
    const cfg = getSiteConfigSafe();
    const allowClient = cfg.allowClientAppearance !== false;

    // 1. Thème de la boutique (data-theme) appliqué partout (vérifie la possession du thème)
    const adminTheme = cfg.defaultTheme || 'default';
    const clientTheme = getOption('dash_equippedTheme');
    let resolvedClientTheme = adminTheme;
    if (clientTheme) {
        if (clientTheme === 'default' || clientTheme === adminTheme) {
            resolvedClientTheme = clientTheme;
        } else {
            const themeObj = (typeof getShopCatalogSafe === 'function')
                ? getShopCatalogSafe().find(it => it && it.category === 'theme' && it.id === clientTheme && !it.disabled)
                : null;
            resolvedClientTheme = (themeObj && typeof isShopItemOwned === 'function' && isShopItemOwned(themeObj, getOwnedSkinsSafe()))
                ? clientTheme
                : adminTheme;
        }
    }
    const shopTheme = allowClient ? resolvedClientTheme : adminTheme;
    root.setAttribute('data-theme', shopTheme);

    // 2. Luminosité des boutons (défaut pilotable en admin, 80 % par défaut)
    const adminBrightness = (cfg.defaultBtnBrightness != null && cfg.defaultBtnBrightness !== '' && Number.isFinite(Number(cfg.defaultBtnBrightness)))
        ? Number(cfg.defaultBtnBrightness)
        : 80;
    const clientBrightness = getOption('btnBrightness');
    const rawBrightness = allowClient && clientBrightness !== null
        ? parseInt(clientBrightness, 10)
        : adminBrightness;
    const clampedPct = Number.isFinite(rawBrightness) ? Math.min(110, Math.max(45, rawBrightness)) : adminBrightness;
    root.style.setProperty('--btn-brightness', (clampedPct / 100).toFixed(2));

    // 3. Couleur personnalisée de l'interface
    const uiPreset = (allowClient && getOption('uiPreset') !== null)
        ? (getOption('uiPreset') || 'default')
        : (cfg.defaultUiPreset || 'default');
    const uiColor = (allowClient && getOption('uiColor') !== null)
        ? (getOption('uiColor') || '')
        : (cfg.defaultUiColor || '');
    const uiAccent = (allowClient && getOption('uiAccent') !== null)
        ? (getOption('uiAccent') || '')
        : (cfg.defaultUiAccent || '');
    if (uiPreset !== 'default' && /^#[0-9a-f]{6}$/i.test(uiColor)) {
        root.setAttribute('data-ui-custom', 'true');
        root.style.setProperty('--ui-bg-tint', uiColor);
        if (/^#[0-9a-f]{6}$/i.test(uiAccent)) {
            root.style.setProperty('--ui-accent', uiAccent);
            root.style.setProperty('--c-gold', uiAccent);
        } else {
            root.style.setProperty('--ui-accent', uiColor);
        }
    } else {
        root.removeAttribute('data-ui-custom');
        root.style.removeProperty('--ui-bg-tint');
        root.style.removeProperty('--ui-accent');
        root.style.removeProperty('--c-gold');
        applyShopThemeColor();
    }

    // 4. Couleur personnalisée des boutons
    const btnPreset = (allowClient && getOption('btnPreset') !== null)
        ? (getOption('btnPreset') || 'default')
        : (cfg.defaultBtnPreset || 'default');
    const btnColor = (allowClient && getOption('btnColor') !== null)
        ? (getOption('btnColor') || '')
        : (cfg.defaultBtnColor || '');
    if (btnPreset !== 'default' && /^#[0-9a-f]{6}$/i.test(btnColor)) {
        root.setAttribute('data-btn-custom', 'true');
        root.style.setProperty('--ui-btn-bg', btnColor);
        root.style.setProperty('--ui-btn-border', btnColor);
        root.style.setProperty('--ui-btn-text', _contrastTextForHex(btnColor));
    } else {
        root.removeAttribute('data-btn-custom');
        root.style.removeProperty('--ui-btn-bg');
        root.style.removeProperty('--ui-btn-border');
        root.style.removeProperty('--ui-btn-text');
    }
}

/**
 * Affiche le bandeau d'annonce globale (AdminStore.siteConfig.announcement)
 * sur l'accueil et le tableau de bord lorsqu'un message est configuré.
 */
function applySiteAnnouncement() {
    const el = document.getElementById('siteAnnouncement');
    if (!el) return;
    const cfg = (typeof AdminStore !== 'undefined' && typeof AdminStore.getSiteConfig === 'function')
        ? AdminStore.getSiteConfig()
        : null;
    const maint = cfg && cfg.maintenanceMode;
    const maintMsg = (cfg && typeof cfg.maintenanceMessage === 'string') ? cfg.maintenanceMessage.trim() : '';
    const msg = (cfg && typeof cfg.announcement === 'string') ? cfg.announcement.trim() : '';
    if (maint && maintMsg) {
        el.innerHTML = `${eqIcon('alert', 16, 'gold')} <span>${escapeHtml(maintMsg)}</span>`;
        el.hidden = false;
    } else if (maint) {
        el.innerHTML = `${eqIcon('alert', 16, 'gold')} <span>Mode maintenance / examen activé par l'administrateur.</span>`;
        el.hidden = false;
    } else if (msg) {
        el.innerHTML = `${eqIcon('megaphone', 16, 'gold')} <span>${escapeHtml(msg)}</span>`;
        el.hidden = false;
    } else {
        el.textContent = '';
        el.hidden = true;
    }
}

/**
 * Crédits du créateur (v1.20) — affichés dans le footer de toutes les pages.
 * Source : AdminStore.getCredits() (personnalisables depuis le panneau
 * d'administration, onglet « Crédits »). Rendus via refreshFooterCredits().
 */
let footerCredits = null;

/**
 * (Re)construit la ligne « crédits » du footer sur toutes les pages qui ont
 * un élément .footer (aucun effet sur admin.php et edu_maj.html, qui n'en
 * ont pas). Appelée au chargement et quand l'admin modifie les crédits.
 * Aucune dépendance au reste du fichier : sûre même si AdminStore est absent.
 */
function refreshFooterCredits() {
    const footer = document.querySelector('.footer');
    if (!footer) return;
    if (!window.AdminStore || typeof AdminStore.getCredits !== 'function') return;
    footerCredits = AdminStore.getCredits();
    const c = footerCredits;
    const bits = [];
    if (c.studioName) bits.push(escapeHtml(c.studioName));
    if (c.creatorName) bits.push('Créé par ' + escapeHtml(c.creatorName));
    if (c.website && isSafeExternalUrl(c.website)) {
        const url = /^https?:\/\//i.test(c.website) ? c.website : 'https://' + c.website;
        bits.push('<a href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(c.website) + '</a>');
    }
    if (c.githubUrl && isSafeExternalUrl(c.githubUrl)) {
        const ghUrl = /^https?:\/\//i.test(c.githubUrl) ? c.githubUrl : 'https://' + c.githubUrl;
        bits.push('<a href="' + escapeHtml(ghUrl) + '" target="_blank" rel="noopener noreferrer" class="footer-github-link" title="Dépôt GitHub du projet">' + eqIcon('github', 14, 'cyan') + ' GitHub</a>');
    }
    if (c.contactEmail) {
        bits.push('<a href="mailto:' + escapeHtml(c.contactEmail) + '">' + escapeHtml(c.contactEmail) + '</a>');
    }
    let html = bits.join(' · ');
    if (c.tagline) html += (html ? ' — ' : '') + '<em>' + escapeHtml(c.tagline) + '</em>';
    footer.innerHTML = html || ('Version ' + APP_VERSION);
    if (!html) footer.classList.remove('footer-with-links');
    else footer.classList.add('footer-with-links');
    footer.title = 'Version ' + APP_VERSION + (c.extraNote ? ' — ' + c.extraNote : '');

    const optGh = document.getElementById('optionsGithubLink');
    if (optGh) {
        if (c.githubUrl && isSafeExternalUrl(c.githubUrl)) {
            optGh.href = /^https?:\/\//i.test(c.githubUrl) ? c.githubUrl : 'https://' + c.githubUrl;
            optGh.rel = 'noopener noreferrer';
            optGh.style.display = '';
        } else {
            optGh.style.display = 'none';
        }
    }
}

/**
 * Réapplique l'ensemble des préférences visuelles, particules, performances et audio.
 * Appelée au chargement, lors du retour arrière (pageshow / bfcache), au focus et sur storage.
 */
function applyAllRuntimeSettings() {
    applyAppearanceSettings();
    applyParticulesSetting();
    applyEcoModeSetting();
    applyAnimationsSetting();
    applySiteAnnouncement();
    applySiteBranding();
    if (typeof AudioManager !== 'undefined' && typeof AudioManager.syncWithOptions === 'function') {
        AudioManager.syncWithOptions(false);
    }
}

// Synchronisation temps réel des crédits, de l'annonce, des particules et de tous les paramètres
if (typeof window !== 'undefined') {
    window.addEventListener('storage', (event) => {
        if (event.key === 'eduquest_admin_data') {
            if (typeof AdminStore !== 'undefined' && typeof AdminStore.invalidateCache === 'function') AdminStore.invalidateCache();
            if (typeof _effectiveSubjectsCache !== 'undefined') _effectiveSubjectsCache.clear();
            refreshFooterCredits();
            applyAllRuntimeSettings();
            if (typeof window._syncOptionsModalUI === 'function') window._syncOptionsModalUI();
        }
        if (event.key && (event.key === 'eduquest_options' || event.key.startsWith('eduquest_opts_'))) {
            applyAllRuntimeSettings();
            if (typeof window._syncOptionsModalUI === 'function') window._syncOptionsModalUI();
        }
    });
    window.addEventListener('eduquest:credits-updated', refreshFooterCredits);
    window.addEventListener('pageshow', (e) => {
        if (e && e.persisted) {
            applyAllRuntimeSettings();
            if (typeof window._syncOptionsModalUI === 'function') window._syncOptionsModalUI();
        }
    });
    window.addEventListener('focus', () => {
        applyAllRuntimeSettings();
    });
    if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) applyAllRuntimeSettings();
        });
    }
}

/*
 * RACCOURCIS VERS LA COUCHE DB.JS
 * Ces deux fonctions font le pont entre l'ancien code (qui appelait getOption/
 * saveOption directement) et la nouvelle couche db.js.
 * Elles permettent de garder l'ancien code app.js intact tout en passant
 * par DB.* pour la compatibilité SQL.
 *
 * Toutes les options passent désormais par DB (localStorage OU API SQL selon
 * la configuration dans db.js).
 */
function getOption(name) { return DB.getOption(name); }
function saveOption(name, value) { DB.saveOption(name, value); }

/**
 * Bande de contenu (collège/lycée) du niveau scolaire actuellement choisi.
 * Tient compte des niveaux personnalisés ajoutés dans le panneau
 * d'administration (admin.php → AdminStore.levelBand) ; à défaut, laisse
 * QuestionBank décider à partir de l'identifiant (comportement historique).
 */
function currentNiveauBand() {
    const niveau = DB.getNiveau();
    if (typeof AdminStore !== 'undefined' && AdminStore && niveau) {
        const band = AdminStore.levelBand(niveau);
        if (band) return band;
    }
    if (typeof QuestionBank !== 'undefined' && typeof QuestionBank.bandForNiveau === 'function') {
        return QuestionBank.bandForNiveau(niveau || '6eme');
    }
    const clean = String(niveau || '6eme').toLowerCase().trim();
    return ['2nde', '1ere', 'terminale', 'bts1', 'bts2'].includes(clean) ? 'lycee' : 'college';
}

function currentNiveau() {
    const saved = (typeof DB !== 'undefined' && DB.getNiveau) ? DB.getNiveau() : null;
    if (saved) return saved;
    const cfg = (typeof AdminStore !== 'undefined' && typeof AdminStore.getSiteConfig === 'function')
        ? AdminStore.getSiteConfig()
        : null;
    return (cfg && cfg.defaultNiveau) ? cfg.defaultNiveau : '6eme';
}

function currentFiliere(niveauOverride) {
    const cfg = (typeof AdminStore !== 'undefined' && typeof AdminStore.getSiteConfig === 'function')
        ? AdminStore.getSiteConfig()
        : null;
    const niv = niveauOverride || currentNiveau();
    const saved = (typeof DB !== 'undefined' && DB.getFiliere) ? DB.getFiliere() : null;
    const candidate = saved || (cfg && cfg.defaultFiliere) || 'generale';
    if (typeof AdminStore !== 'undefined' && typeof AdminStore.resolveFiliereForNiveau === 'function') {
        return AdminStore.resolveFiliereForNiveau(candidate, niv);
    }
    const active = (typeof AdminStore !== 'undefined' && typeof AdminStore.getActiveFilieres === 'function')
        ? AdminStore.getActiveFilieres()
        : null;
    if (Array.isArray(active) && active.length > 0 && !active.some(f => f.id === candidate)) {
        return active[0].id;
    }
    return candidate;
}

/**
 * Échappe les caractères HTML spéciaux avant d'insérer une chaîne dans du
 * innerHTML — utile pour tout texte qui vient de l'utilisateur (pseudo,
 * réponses saisies…) plutôt que du contenu écrit en dur dans ce fichier.
 * Sans ça, un pseudo comme "<img src=x onerror=alert(1)>" créé sur
 * login.html s'exécuterait tel quel dans le dashboard (XSS stocké).
 */
function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** Indique si l'appareil demande de désactiver les décors animés (Économie de données ou Mouvement réduit). */
function isEnvironmentSuppressedByDevice() {
    const saveData = Boolean(typeof navigator !== 'undefined' && navigator.connection && navigator.connection.saveData);
    const reducedMotion = Boolean(typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    return saveData || reducedMotion;
}

let _creatingEnvironment = false;

/**
 * Active ou désactive l'affichage des particules (nuages, étoiles scintillantes et confettis).
 * Garantit que le réglage s'applique immédiatement et proprement sur toutes les pages.
 * @param {boolean} [skipCreate=false] - Empêche toute récursion vers createEnvironment().
 */
function applyParticulesSetting(skipCreate = false) {
    const val = getOption('particules');
    const disabled = (val === 'false');
    if (document.body) {
        document.body.classList.toggle('no-particles', disabled);
    }
    const clouds = document.getElementById('clouds');
    const stars = document.getElementById('stars') || document.getElementById('stars-bg');
    if (clouds) {
        clouds.style.display = disabled ? 'none' : '';
    }
    if (stars) {
        stars.style.display = disabled ? 'none' : '';
    }
    if (disabled) {
        if (typeof Celebrate !== 'undefined' && typeof Celebrate.clear === 'function') {
            Celebrate.clear();
        }
    } else if (!skipCreate && !_creatingEnvironment && !isEnvironmentSuppressedByDevice() && getOption('ecoMode') !== 'true' && ((clouds && clouds.children.length === 0) || (stars && stars.children.length === 0))) {
        createEnvironment();
    }
}

/**
 * Active ou désactive le mode Économie d'énergie.
 * Ajoute une classe CSS sur <body> pour couper les animations et particules.
 * @param {boolean} [skipCreate=false] - Empêche toute récursion vers createEnvironment().
 */
function applyEcoModeSetting(skipCreate = false) {
    const val = getOption('ecoMode');
    const isEco = (val === 'true');
    if (document.body) {
        document.body.classList.toggle('eco-mode-active', isEco);
    }
    if (isEco) {
        if (typeof Celebrate !== 'undefined' && typeof Celebrate.clear === 'function') {
            Celebrate.clear();
        }
    } else if (!skipCreate && !_creatingEnvironment && !isEnvironmentSuppressedByDevice() && getOption('particules') !== 'false') {
        const clouds = document.getElementById('clouds');
        const stars = document.getElementById('stars') || document.getElementById('stars-bg');
        if ((clouds && clouds.children.length === 0) || (stars && stars.children.length === 0)) {
            createEnvironment();
        }
    }
}

/**
 * Active ou désactive les animations esthétiques de l'interface (Étape 10).
 * Ajoute ou retire la classe 'no-animations' sur document.body.
 */
function applyAnimationsSetting() {
    const val = getOption('animationsActives');
    const noAnim = (val === 'false');
    if (document.body) {
        document.body.classList.toggle('no-animations', noAnim);
    }
    if (noAnim && typeof Celebrate !== 'undefined' && typeof Celebrate.clear === 'function') {
        Celebrate.clear();
    }
}

/**
 * Génère et insère les éléments visuels de l'environnement (étoiles + nuages).
 * Optimisé : utilise DocumentFragment (1 seul reflow), adapte la densité sur mobile,
 * saute la création DOM si Particules désactivées, Mode Éco, saveData ou reducedMotion actif.
 */
function createEnvironment() {
    if (_creatingEnvironment) return;
    _creatingEnvironment = true;
    try {
        const suppressed = getOption('particules') === 'false'
            || getOption('ecoMode') === 'true'
            || isEnvironmentSuppressedByDevice();

        if (!suppressed) {
            const starsContainer = document.getElementById('stars') || document.getElementById('stars-bg');
            const cloudsContainer = document.getElementById('clouds');
            const width = typeof window !== 'undefined' ? window.innerWidth : 1024;
            const isMobile = width <= 768;
            const isSmallPhone = width <= 480;

            // Génération des étoiles (densité progressive selon la taille d'écran pour 60 FPS sur smartphone)
            if (starsContainer && starsContainer.children.length === 0) {
                const starCount = isSmallPhone ? 22 : (isMobile ? 32 : 72);
                const frag = document.createDocumentFragment();
                for (let i = 0; i < starCount; i++) {
                    const star = document.createElement('div');
                    star.className = 'star';
                    const size = (Math.random() * 2.5 + 1).toFixed(1) + 'px';
                    star.style.width = size;
                    star.style.height = size;
                    star.style.left = (Math.random() * 100).toFixed(2) + '%';
                    star.style.top = (Math.random() * 62).toFixed(2) + '%';
                    const dur = (2.4 + Math.random() * 2.6).toFixed(2) + 's';
                    const delay = (-Math.random() * 3).toFixed(2) + 's';
                    star.style.setProperty('--dur', dur);
                    star.style.setProperty('--delay', delay);
                    frag.appendChild(star);
                }
                starsContainer.appendChild(frag);
            }

            // Génération des nuages (répartis dès la 1ère frame grâce aux délais négatifs)
            if (cloudsContainer && cloudsContainer.children.length === 0) {
                const cloudCount = isSmallPhone ? 2 : (isMobile ? 3 : 5);
                const frag = document.createDocumentFragment();
                for (let j = 0; j < cloudCount; j++) {
                    const cloud = document.createElement('div');
                    cloud.className = 'cloud';
                    const width = Math.round(Math.random() * 180 + 110);
                    const height = Math.round(Math.random() * 52 + 38);
                    const duration = 26 + Math.random() * 18;
                    cloud.style.width = width + 'px';
                    cloud.style.height = height + 'px';
                    cloud.style.left = '-320px';
                    cloud.style.top = (18 + (j / cloudCount) * 52 + Math.random() * 6).toFixed(1) + '%';
                    cloud.style.animationDuration = duration.toFixed(1) + 's';
                    // Délai négatif : chaque nuage démarre déjà réparti dans le ciel sans jamais s'empiler au bord
                    cloud.style.animationDelay = (-(j / cloudCount) * duration).toFixed(1) + 's';
                    frag.appendChild(cloud);
                }
                cloudsContainer.appendChild(frag);
            }
        }

        applyParticulesSetting(true);
        applyEcoModeSetting(true);
        applyAnimationsSetting();

        // Pause toutes les animations CSS lorsque l'onglet est masqué (0 % GPU / batterie en arrière-plan)
        if (typeof document !== 'undefined' && !window._eqVisibilityHooked) {
            window._eqVisibilityHooked = true;
            const syncTabVisibility = () => {
                if (document.body) document.body.classList.toggle('tab-hidden', Boolean(document.hidden));
            };
            document.addEventListener('visibilitychange', syncTabVisibility);
            syncTabVisibility();
        }
    } finally {
        _creatingEnvironment = false;
    }
}

/**
 * Bandeau de consentement cookies (v1.20 — RGPD/CNIL) : cookies.js s'affiche
 * tout seul au chargement (aucun choix enregistré = bandeau visible) ; ce
 * rappel ne sert que si son chargement a échoué (ex. ouverture du fichier en
 * local avec un bloqueur) : on retente au premier clic, sans bloquer le jeu.
 */
function setupCookieConsentFallback() {
    if (window.EduCookies) return;
    document.addEventListener('click', function retry() {
        if (!window.EduCookies || !EduCookies.getConsent()) {
            const warn = document.querySelector('.footer');
            if (warn && !document.getElementById('eqck-root')) {
                warn.title = 'Cookies : bandeau de consentement indisponible (cookies.js non chargé)';
            }
        }
    }, { capture: true, once: true });
}

/**
 * Met à jour le texte du footer avec la version actuelle de l'application.
 * Le footer est présent sur toutes les pages, mais son contenu HTML est
 * parfois figé. Cette fonction assure qu'il affiche toujours APP_VERSION.
 */
function updateFooterVersion() {
    const footer = document.querySelector('.footer');
    if (footer) footer.textContent = 'Version ' + APP_VERSION;
}

/* ==========================================================================
   2. SYSTÈME AUDIO GLOBAL (délégué à js/core/audio-manager.js — v1.27.0)
   Garantit une musique continue sur tout le site (accueil, dashboard, carte,
   exercices, légal) ET zéro réactivation aléatoire après coupure manuelle.
   ========================================================================== */

function initGlobalMusic() {
    if (typeof AudioManager !== 'undefined' && typeof AudioManager.init === 'function') {
        AudioManager.init();
    }
}

function playTrack(index) {
    if (typeof AudioManager !== 'undefined' && typeof AudioManager.playTrack === 'function') {
        AudioManager.playTrack(index, true);
    }
}

/* ==========================================================================
   3. LOGIQUE D'ACCUEIL & NOTIFICATIONS
   Gère la page index.php, l'expulsion propre sur Quitter et les toasts.
   ========================================================================== */

function showNotification(message, type = 'success') {
    const notif = document.createElement('div');
    notif.className = 'notification';
    if (type === 'error') notif.classList.add('error');
    notif.setAttribute('role', 'status');
    notif.setAttribute('aria-live', 'polite');
    notif.textContent = message;
    document.body.appendChild(notif);
    setTimeout(() => notif.remove(), 3000);
}

/**
 * Initialise la page d'accueil (index.php).
 * Bouton « QUITTER » :
 *   1. Ouvre la modale thématique #modalQuitConfirm.
 *   2. À la confirmation (dans le geste utilisateur synchrone) :
 *      - Coupe immédiatement la musique & tout audio (AudioManager.stopAll)
 *      - Déconnecte la session si configuré
 *      - Tente la fermeture directe de l'onglet (window.close)
 *      - Affiche l'écran d'au revoir puis expulse automatiquement vers about:blank
 *        si le navigateur empêche la fermeture d'un onglet ouvert manuellement.
 */
var _optionsOpenedFromHash = false;
// Accueil, Connexion & Options déplacés dans js/pages/home-auth-options.js (v3.4.0)

function getLessonHint(lesson, subjectId) {
    if (!lesson) return '';
    if (lesson.hint && typeof lesson.hint === 'string' && lesson.hint.trim()) {
        return lesson.hint.trim();
    }
    const q = (lesson.q || '').toLowerCase();
    const subj = String(subjectId || '').toLowerCase();

    if (subj.includes('math')) {
        if (q.includes('+')) return "Effectue l'addition colonne par colonne en surveillant les retenues.";
        if (/\d\s*[-−]\s*\d/.test(q)) return "Pour la soustraction, pose le calcul ou décompose en dizaines et unités.";
        if (q.includes('×') || q.includes('*')) return "Fais appel à tes tables de multiplication et décompose si nécessaire.";
        if (q.includes('÷') || q.includes('/')) return "La division cherche combien de fois le diviseur est contenu dans le dividende.";
        if (q.includes('hypoténuse') || q.includes('pythagore')) return "Théorème de Pythagore : Hypoténuse² = Côté1² + Côté2².";
        if (q.includes('périmètre')) return "Le périmètre est le tour de la figure : additionne les longueurs de tous les côtés.";
        if (q.includes('aire')) return "Pour un rectangle ou carré : Aire = Longueur × Largeur.";
        if (q.includes('pourcentage') || q.includes('%')) return "Une hausse de p% revient à multiplier la valeur par (1 + p/100).";
        if (q.includes('exp') || q.includes('e⁰')) return "Rappel : l'exponentielle est toujours positive, et e⁰ = 1.";
        if (q.includes('ln')) return "Rappel : ln(1) = 0 et la fonction logarithme est la réciproque de l'exponentielle.";
        if (q.includes('dérivée')) return "Applique la formule de dérivation associée (ax^n → n ax^(n-1), e^(kx) → k e^(kx)).";
        return "Prends un brouillon et détaille les étapes du calcul sans te précipiter.";
    }
    if (subj.includes('franc') || subj.includes('gramm')) {
        if (q.includes('conjugue') || q.includes('verbe')) return "Identifie le sujet (pronom ou nom) pour accorder la bonne terminaison au verbe.";
        return "Observe bien les accords en genre et en nombre ainsi que la nature grammaticale des mots.";
    }
    if (subj.includes('anglais')) {
        if (q.includes('past') || q.includes('prétérit')) return "Vérifie s'il s'agit d'un verbe régulier (-ed) ou d'un verbe irrégulier (2ème colonne).";
        if (q.includes('comparative') || q.includes('superlative')) return "Les adjectifs courts prennent -er/-est ; les adjectifs longs sont précédés de more/most.";
        return "Repère les indices temporels (yesterday, now, already...) pour choisir le bon temps verbal.";
    }
    if (subj.includes('hist')) {
        return "Remémore-toi la frise chronologique et les grandes périodes clés (Antiquité, Moyen Âge, Siècle des Lumières, Guerres mondiales).";
    }
    if (subj.includes('geo')) {
        return "Situe mentalement le continent, le pays ou le repère géographique sur la carte.";
    }
    if (subj.includes('svt')) {
        return "Pense au rôle vital ou à la fonction biologique de cet organe ou de ce système dans l'organisme.";
    }
    if (subj.includes('phys')) {
        if (q.includes('ohm') || q.includes('tension')) return "Loi d'Ohm : U = R × I (Tension = Résistance × Intensité).";
        if (q.includes('puissance') || q.includes('watt')) return "Puissance électrique : P = U × I.";
        if (q.includes('vitesse')) return "Relation cinématique : Vitesse = Distance ÷ Temps (v = d / t).";
        return "Vérifie les unités physiques fondamentales (mètres, secondes, Volts, Joules).";
    }
    if (subj.includes('chim')) {
        if (q.includes('ph')) return "À 25 °C : pH < 7 est acide, pH = 7 est neutre, pH > 7 est basique.";
        if (q.includes('atome') || q.includes('molécule')) return "Chaque symbole représente un élément (H = Hydrogène, C = Carbone, O = Oxygène, N = Azote).";
        return "Pense aux formules moléculaires usuelles et à la conservation des atomes.";
    }
    if (subj.includes('techno')) {
        return "Pense à la chaîne d'information (capteur → processeur → actionneur) et aux propriétés des matériaux.";
    }
    if (subj.includes('emc')) {
        return "Rappelle-toi les principes républicains fondamentaux (Liberté, Égalité, Fraternité, Laïcité) et les institutions démocratiques.";
    }
    if (subj.includes('philo')) {
        return "Réfléchis au sens étymologique des concepts et aux grandes thèses de la philosophie.";
    }
    if (subj.includes('espagnol')) {
        return "Vérifie le genre (el / la), la conjugaison (ser vs estar) et le temps demandé en espagnol.";
    }
    if (subj.includes('allemand')) {
        if (q.includes('der') || q.includes('die') || q.includes('das') || q.includes('cas') || q.includes('accusatif') || q.includes('datif')) {
            return "Pense au genre du nom allemand (der / die / das) et à sa fonction dans la phrase (Nominatif, Accusatif, Datif, Génitif).";
        }
        if (q.includes('weil') || q.includes('dass') || q.includes('subordonn') || q.includes('ordre')) {
            return "En allemand, le verbe conjugué est en 2e position dans une principale et rejeté à la FIN dans une subordonnée (weil, dass, wenn).";
        }
        return "Vérifie les genres (der/die/das), les déclinaisons, la majuscule obligatoire sur les noms et la place du verbe en allemand.";
    }
    if (subj.includes('arts')) {
        return "Pense aux techniques artistiques (couleurs primaires/complémentaires, perspective) et aux grands mouvements culturels.";
    }
    if (subj.includes('hggsp')) {
        return "Relie l'événement historique, l'enjeu géopolitique (frontières, puissances, traités) et les acteurs internationaux.";
    }
    if (subj === 'si') {
        return "Pense à la chaîne d'énergie (alimenter → distribuer → convertir → transmettre) et aux lois de mécanique (P = C × ω, η = Pu / Pa).";
    }
    if (subj.includes('msgn')) {
        return "Distingue l'entreprise (but lucratif), l'organisation publique et l'association, ainsi que les indicateurs (CA, VA, BFR, SWOT).";
    }
    if (subj.includes('droit_eco')) {
        return "En droit, identifie les parties, le contrat ou la juridiction ; en économie, pense au PIB, à l'inflation et aux politiques budgétaire/monétaire.";
    }
    if (subj.includes('mercatique')) {
        return "Rappelle-toi les 4P du marketing mix (Produit, Prix, Distribution, Communication) et les formules de marge ou de taux d'évolution.";
    }
    if (subj === 'i2d') {
        return "Pense au développement durable (ACV, écoconception), à l'efficacité énergétique (E = P × t) et aux propriétés mécaniques/thermiques.";
    }
    if (subj === 'sin') {
        return "Vérifie les bases numériques (binaire, hexadécimal), la logique booléenne (ET, OU, NON) et la résolution des CAN (2ⁿ niveaux).";
    }
    if (subj.includes('cyber')) {
        return "Pense à la triade CIA (Confidentialité, Intégrité, Disponibilité), au chiffrement, au hachage et aux bonnes pratiques ANSSI.";
    }
    if (subj.includes('reseaux')) {
        return "Repère la couche du modèle OSI (L2 = MAC/Switch, L3 = IP/Routeur, L4 = TCP/UDP) et les masques CIDR (/24 = 254 hôtes).";
    }
    if (subj.includes('electronique')) {
        return "Applique les lois d'électricité (U = R·I, diviseur de tension, loi des mailles/nœuds) et les caractéristiques des diodes, transistors et PWM.";
    }
    if (subj.includes('stss')) {
        return "Appuie-toi sur les déterminants de santé, la protection sociale (Sécurité sociale, ARS, PMI) et les démarches de prévention.";
    }
    if (subj.includes('nsi')) {
        return "Vérifie la structure de données (pile LIFO, file FIFO, arbre, graphe), le binaire ou la complexité algorithmique.";
    }
    if (subj.includes('ses')) {
        return "Distingue l'analyse économique (offre/demande, PIB, monnaie) de l'analyse sociologique (socialisation, stratification).";
    }
    if (subj === 'biotech') {
        return "Pense aux protocoles de laboratoire STL/ASSP (asepsie, coloration de Gram, dilution C1·V1 = C2·V2, Beer-Lambert, PCR).";
    }
    if (subj === 'design') {
        return "Appuie-toi sur la démarche de projet STD2A : ergonomie, échelles, couleurs complémentaires, CMJN/RVB, typographie et matériaux.";
    }
    if (subj === 'hotellerie') {
        return "Rappelle-toi les règles HACCP (+3 °C froid / +63 °C chaud), la marche en avant, les techniques culinaires et indicateurs hôteliers (TO, RevPAR).";
    }
    if (subj === 'agronomie') {
        return "Pense à l'agroécologie (rotation, légumineuses, complexe argilo-humique, lutte biologique, 1 ha = 10 000 m²).";
    }
    if (subj === 'spectacle') {
        return "Mobilise les repères des arts de la scène : didascalies, catharsis, côté cour/jardin, rythmes musicaux et chorégraphie.";
    }
    if (subj === 'hlp') {
        return "Relie les grands auteurs humanistes, les outils rhétoriques (éthos, pathos, logos) et les enjeux philosophiques du texte.";
    }
    if (subj === 'dev_bdd') {
        return "Vérifie la syntaxe SQL (SELECT, WHERE, JOIN, GROUP BY), la modélisation Merise/UML, les codes HTTP et les principes POO/MVC.";
    }
    if (subj === 'commerce') {
        return "Utilise les repères BTS MCO : zone de chalandise, SONCAS, CAP, panier moyen, taux de transformation et merchandising.";
    }
    if (subj === 'comptabilite') {
        return "Rappelle-toi le PCG (Actif = Passif, Débit = Crédit, classe 6 Charges / classe 7 Produits, TVA 20 %, amortissement linéaire).";
    }
    if (subj === 'electrotech') {
        return "Appuie-toi sur la norme NF C 15-100, l'habilitation NF C 18-510, le 30 mA, P = U·I (mono) et U = V·√3 (triphasé 400 V).";
    }
    if (subj === 'biopathologie') {
        return "Mobilise les repères BPH & Soins : anatomie cardiovasculaire/respiratoire, débit Q = FC × VES, imagerie médicale, terminologie et prévention des infections.";
    }
    if (subj === 'spcl') {
        return "Vérifie la relation à l'équivalence (C_A·V_A = C_B·V_E), le rapport frontal CCM (R_f = d / D), Beer-Lambert (A = k·C) et l'optique de laboratoire.";
    }
    if (subj === 'rh_comm') {
        return "Appuie-toi sur la GRH et la communication : turn-over, taux d'absentéisme, coût salarial, motivation (Herzberg, Maslow), GEPP, QVCT et CSE.";
    }
    if (subj === 'architecture_habitat') {
        return "Pense à la thermique du bâtiment (R = e / λ, Φ = S·ΔT / R), à la RE2020, au BIM, à l'orientation bioclimatique Sud et à la structure (béton armé, fondations).";
    }
    if (subj === 'llce') {
        return "Relie les grandes œuvres littéraires anglophones et hispanophones (Shakespeare, Orwell, Austen, Cervantes, García Márquez, Lorca) à leur contexte historique.";
    }
    if (subj === 'pse') {
        return "Applique la démarche PSE/SST : Protéger → Examiner → Faire alerter → Secourir, DUERP, priorité à la protection collective, seuils de bruit (85 dB(A)) et environnement.";
    }
    if (subj === 'snt') {
        return "Pense aux grands thèmes de SNT : Internet (TCP/IP, DNS), Web (HTML/CSS, HTTP), réseaux sociaux (graphes), données (CSV), localisation (GPS), objets connectés et photo numérique.";
    }
    if (subj === 'ens_sci') {
        return "Appuie-toi sur les ordres de grandeur (âge de la Terre, énergie solaire) et, pour les pourcentages, multiplie les coefficients multiplicateurs (+20 % → ×1,20).";
    }
    if (subj === 'eps') {
        return "Rappelle-toi les règles de base de chaque sport (nombre de joueurs, points) et les principes santé : échauffement, hydratation, retour au calme.";
    }
    if (subj === 'lca') {
        return "Cherche la racine latine ou grecque du mot et pense aux équivalences Grèce/Rome (Zeus = Jupiter, Athéna = Minerve).";
    }

    return "Lis attentivement l'énoncé et procède par élimination des réponses manifestement fausses.";
}

/**
 * Affiche une explication claire et instantanée de la différence entre
 * 🔥 Série (victoires consécutives) et ⚡ Énergie Combo (multiplicateur de points/XP).
 */
window._showStatHelp = function (kind) {
    const streakData = (typeof DB !== 'undefined' && DB.getStreakData) ? DB.getStreakData() : { count: 0, combo: 0 };
    const streakCount = streakData.count || 0;
    const comboCount = streakData.combo || 0;
    const mult = (typeof DB !== 'undefined' && DB.getMultiplier) ? DB.getMultiplier(comboCount) : 1.0;
    if (kind === 'streak') {
        showNotification(`🔥 SÉRIE (${streakCount}) : nombre de niveaux réussis d'affilée sans quitter ni abandonner.`);
    } else {
        showNotification(`⚡ ÉNERGIE COMBO (x${mult.toFixed(1)}, ${comboCount} justes) : augmente ton multiplicateur d'XP et de score à chaque bonne réponse consécutive !`);
    }
};

/**
 * Génère deux pastilles distinctes et sans ambiguïté :
 * - 🔥 Série (niveaux réussis d'affilée — couleur feu)
 * - ⚡ Énergie / Combo (multiplicateur d'XP & score — couleur électrique)
 */
function renderStreakAndComboPillsHtml(streakData, { compact = false } = {}) {
    if (getSiteConfigSafe().showStreakAndCombo === false) return '';
    const data = streakData || { count: 0, combo: 0 };
    const streakCount = data.count || 0;
    const comboCount = data.combo || 0;
    const multiplier = (typeof DB !== 'undefined' && DB.getMultiplier) ? DB.getMultiplier(comboCount) : 1.0;
    const streakHot = streakCount >= 2;
    const comboLit = comboCount >= 2 || multiplier > 1.0;

    return `<div class="dash-stats-pills ${compact ? 'is-compact' : ''}">
        <button type="button" class="dash-streak-pill ${streakHot ? 'is-hot' : ''}" onclick="window._showStatHelp('streak')" title="Série : ${streakCount} niveau${streakCount > 1 ? 'x' : ''} réussi${streakCount > 1 ? 's' : ''} d'affilée (clic pour info)" aria-label="Série de ${streakCount} victoires">
            <span class="dash-pill-icon" aria-hidden="true">${eqIcon('flame', 15, 'fire')}</span>
            <span class="dash-streak-count">${streakCount}</span>
            <span class="dash-pill-label">Série</span>
        </button>
        <button type="button" class="dash-combo-pill ${comboLit ? 'is-lit' : ''}" onclick="window._showStatHelp('combo')" title="Énergie Combo : ${comboCount} bonne${comboCount > 1 ? 's' : ''} réponse${comboCount > 1 ? 's' : ''} de suite → Multiplicateur x${multiplier.toFixed(1)} XP &amp; score" aria-label="Énergie Combo multiplicateur x${multiplier.toFixed(1)}">
            <span class="dash-pill-icon" aria-hidden="true">${eqIcon('bolt', 15, 'cyan')}</span>
            <span class="dash-combo-val">x${multiplier.toFixed(1)}</span>
            <span class="dash-pill-label">Combo</span>
        </button>
    </div>`;
}

/**
 * Barre de combo dans une modale de quiz :
 * Éclair = Énergie / Multiplicateur de Combo ; Flamme = Série de victoires.
 */
function renderQuizComboBarHtml(streakData) {
    if (getSiteConfigSafe().showStreakAndCombo === false) return '';
    const data = streakData || { count: 0, combo: 0 };
    const streakCount = data.count || 0;
    const comboCount = data.combo || 0;
    const multiplier = (typeof DB !== 'undefined' && DB.getMultiplier) ? DB.getMultiplier(comboCount) : 1.0;
    const tierName = (typeof window.comboTierName === 'function') ? window.comboTierName(comboCount) : '';
    const streakMini = streakCount > 0
        ? `<span class="dash-quiz-streak-mini" title="Série actuelle : ${streakCount} victoires d'affilée">${eqIcon('flame', 14, 'fire')} ${streakCount}</span>`
        : '';

    return `<div class="dash-quiz-combo-bar ${comboCount >= 2 ? 'is-lit' : ''}">
        <div class="dash-combo-left">
            <span class="dash-combo-bolt" aria-hidden="true">${eqIcon('bolt', 18, 'cyan')}</span>
            <div>
                <div class="dash-combo-txt">Énergie Combo : <b>${comboCount}</b></div>
                <div class="dash-combo-subtitle">${escapeHtml(tierName)}</div>
            </div>
        </div>
        <div class="dash-combo-right">
            ${streakMini}
            <div class="dash-combo-mult-badge" title="Multiplicateur appliqué à l'XP et au score">${eqIcon('bolt', 13, 'gold')} <b>x${multiplier.toFixed(1)}</b></div>
        </div>
    </div>`;
}

window._toggleQuizHint = function(btn) {
    const parent = btn.closest('.dash-modal') || btn.closest('.modal') || btn.closest('#modal-quiz-zone') || document;
    const drawer = parent.querySelector('.dash-hint-drawer');
    if (!drawer) return;
    const isHidden = drawer.style.display === 'none' || !drawer.style.display;
    drawer.style.display = isHidden ? 'block' : 'none';
    btn.classList.toggle('active', isHidden);
    btn.setAttribute('aria-expanded', String(isHidden));
    btn.innerHTML = isHidden
        ? `<span class="dash-hint-icon">${eqIcon('bulb', 15, 'gold')}</span> Masquer l'indice`
        : `<span class="dash-hint-icon">${eqIcon('bulb', 15, 'gold')}</span> Besoin d'un indice ?`;
};

/**
 * Génère le bandeau méta d'un quiz : étoiles maximales encore en jeu (anti-triche)
 * + indicateur du moteur adaptatif / fournisseur Multi-IA utilisé.
 */
function renderQuizMetaStripHtml(attempt) {
    if (!attempt) return '';
    // Nombre max d'étoiles si l'élève répond juste sur la tentative actuelle
    const nextAttemptNumber = attempt.answered ? attempt.attempts : (attempt.attempts + 1);
    const rawMaxStars = (typeof GameRules !== 'undefined' && GameRules.starsFor)
        ? GameRules.starsFor(nextAttemptNumber, Boolean(attempt.usedShield))
        : 3;
    const maxStars = Math.max(0, Math.min(3, Number(rawMaxStars) || 0));
    const penalized = maxStars < 3;
    const starsHtml = eqStars(maxStars, 3, 14);
    const stakeLabel = penalized
        ? `${starsHtml} Max ${maxStars} étoile${maxStars > 1 ? 's' : ''}`
        : `${starsHtml} 3 étoiles en jeu`;

    const aiCfg = (typeof AdminStore !== 'undefined' && typeof AdminStore.getAiConfig === 'function')
        ? AdminStore.getAiConfig()
        : { showAiBadgeInQuiz: true };
    if (aiCfg && aiCfg.showAiBadgeInQuiz === false) {
        return `<span class="quiz-stars-stake ${penalized ? 'penalized' : ''}" title="${penalized ? 'Une erreur précédente sur ce niveau réduit le maximum d\'étoiles.' : 'Réponds juste du premier coup pour 3 étoiles !'}">${stakeLabel}</span>`;
    }

    const isAi = attempt.source === 'ai';
    const tierId = attempt.difficultyTier || (attempt.tierInfo && attempt.tierInfo.id) || 'standard';
    const tierIcon = (attempt.tierInfo && attempt.tierInfo.icon) || (tierId === 'remediation' ? 'leaf' : tierId === 'approfondissement' ? 'rocket' : 'bolt');
    const persona = (!isAi && ((attempt.lesson && attempt.lesson.aiAgent) || attempt.aiAgent)) || null;

    let sourcePillHtml = '';
    if (persona) {
        const personaRole = persona.adaptedAfterFailure ? 'Question réinitialisée & adaptée' : (persona.role || 'Adaptatif');
        const safeColor = safeHexColor(persona.color, '#4cc9f0');
        sourcePillHtml = `<span class="ai-pool-badge ${persona.adaptedAfterFailure ? 'is-adapted' : ''}" style="--persona-color:${safeColor};" title="${escapeHtml(persona.name)} — ${escapeHtml(personaRole)}">${eqEmoji(persona.icon || 'bot', 14)} <span>${escapeHtml(persona.name)} · ${escapeHtml(personaRole)}</span></span>`;
    } else {
        const iconHtml = isAi ? eqIcon('bot', 14, 'cyan') : eqEmoji(tierIcon, 14, 'gold');
        const labelTxt = isAi
            ? (attempt.providerName || 'IA adaptative')
            : (attempt.providerName || 'Adaptatif');
        sourcePillHtml = `<span class="quiz-source-pill ${isAi ? 'is-ai' : ''} tier-${escapeHtml(tierId)}" title="Difficulté adaptative & anti-répétition">${iconHtml} ${escapeHtml(labelTxt)}</span>`;
    }

    return `
        <span class="quiz-stars-stake ${penalized ? 'penalized' : ''}" title="${penalized ? 'Une erreur précédente sur ce niveau réduit le maximum d\'étoiles.' : 'Réponds juste du premier coup pour 3 étoiles !'}">${stakeLabel}</span>
        ${sourcePillHtml}
    `;
}

/** Retourne le catalogue boutique effectif (AdminStore + surcharges, sinon DASH_SKINS). */
function getShopCatalogSafe() {
    return (typeof AdminStore !== 'undefined' && typeof AdminStore.getShopItems === 'function')
        ? AdminStore.getShopItems()
        : DASH_SKINS;
}

/** Normalise un identifiant de skin en nom de classe CSS sûr (lettres, chiffres, tirets). */
function sanitizeSkinClassId(id) {
    const clean = String(id || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    return clean || 'robot';
}

/** Lit la liste des articles possédés depuis DB sans jamais lever d'exception JSON. */
function getOwnedSkinsSafe() {
    try {
        const raw = (typeof DB !== 'undefined' && typeof DB.getOption === 'function')
            ? DB.getOption('dash_ownedSkins')
            : null;
        const parsed = JSON.parse(raw || '["aurore", "robot"]');
        if (Array.isArray(parsed)) return parsed;
    } catch { /* option corrompue -> repli par défaut */ }
    return ['aurore', 'robot'];
}

/** Indique si un article de boutique est débloqué (offert, défaut ou acheté). */
function isShopItemOwned(item, ownedList) {
    if (!item) return false;
    return item.id === 'default'
        || Number(item.cost) === 0
        || (Array.isArray(ownedList) && ownedList.includes(item.id));
}

/** Résout l'identifiant de l'avatar actuellement équipé (harmonisé Dashboard & Carte). */
function getEquippedAvatarId() {
    const savedAvatar = (typeof DB !== 'undefined' && typeof DB.getOption === 'function')
        ? DB.getOption('dash_equippedAvatar')
        : null;
    if (savedAvatar) return savedAvatar;
    const savedSkin = (typeof DB !== 'undefined' && typeof DB.getOption === 'function')
        ? DB.getOption('dash_equippedSkin')
        : null;
    if (savedSkin) {
        const item = getShopCatalogSafe().find(s => s.id === savedSkin);
        if (item && item.category === 'avatar') return item.id;
    }
    return 'robot';
}

/** Vérifie qu'une URL d'image d'avatar/île est sûre pour un attribut src. */
function isSafeAvatarImgSrc(src) {
    if (typeof src !== 'string') return false;
    const clean = src.trim();
    if (!clean || clean.startsWith('//') || clean.includes('..')) return false;
    if (/^(javascript|vbscript):/i.test(clean)) return false;
    if (/^data:/i.test(clean)) {
        return /^data:image\/(png|webp|jpeg|jpg|gif);base64,[a-z0-9+/=\s]+$/i.test(clean);
    }
    return /^(\/?Image\/|https?:\/\/)/i.test(clean) || /^media\.php\?id=[1-9]\d*$/i.test(clean);
}

// Carte des niveaux (initMap) déplacée dans js/pages/map-page.js (v3.4.0)

/* ==========================================================================
   8. DASHBOARD (page dashboard.php)
   Moteur complet du tableau de bord : matières, carte, quiz et boutique.
   Fusionné depuis edu_maj.html avec persistance via DB (localStorage).
   ========================================================================== */

/**
 * Initialise le dashboard interactif (dashboard.php).
 * Sort immédiatement si le conteneur #dashboard-app est absent.
 *
 * FONCTIONNEMENT :
 * - Charge l'état persisté (XP, pièces, skins, progression) depuis localStorage via DB
 * - Affiche le HUD (avatar, niveau, XP, pièces)
 * - Permet de naviguer entre Matières (dashboard), Carte (map) et Boutique (shop)
 * - Gère les quiz interactifs avec feedback et récompenses
 * - Persiste toutes les modifications via DB.saveOption()
 */
/* ==========================================================================
   DONNÉES PARTAGÉES — matières, leçons, skins, badges (v2.1)
   Sorties d'initDashboard() pour être également accessibles depuis
   initMap() (voir plus bas), qui les utilise désormais pour afficher de
   vraies questions sur la carte de progression au lieu de la modale
   placeholder "choisis tes étoiles" de la v2.0.
   ========================================================================== */
/* ============ DONNÉES CONSTANTES ============ */
const DASH_SKINS = [
    { id: 'aurore',   name: 'Aurore Boréale',   category: 'aura', color: '#4fd8c4', cost: 0 },
    { id: 'or',       name: 'Comète Dorée',     category: 'aura', color: '#c8a84b', cost: 60 },
    { id: 'ametiste', name: 'Nova Améthyste',   category: 'aura', color: '#b685f5', cost: 90 },
    { id: 'rose',     name: 'Étoile Rose',      category: 'aura', color: '#f58fc2', cost: 130 },
    { id: 'braise',   name: 'Braise Cosmique',  category: 'aura', color: '#f5714f', cost: 170 },
    { id: 'neon',     name: 'Éclair Néon',      category: 'aura', color: '#00ffcc', cost: 250 },
    { id: 'magma',    name: 'Flamboiement Magma', category: 'aura', color: '#ff3300', cost: 300 },
    // Skins "personnage" — portraits SVG unifiés (Astral & Or) dans la Boutique + habillage CSS sur la carte.
    { id: 'robot',             name: 'Robot Assistant',    category: 'avatar', color: '#8fb8c9', img: 'Image/personnages/robot.svg',              cost: 0 },
    { id: 'david-martinez',    name: 'David Martinez',     category: 'avatar', color: '#ffea00', img: 'Image/personnages/david-martinez.svg',     cost: 0 },
    { id: 'fall-guys',         name: 'Champion Fall Guys', category: 'avatar', color: '#ff3e9d', img: 'Image/personnages/fall-guys.svg',          cost: 150 },
    { id: 'hope-fortnite',     name: 'Hope (Fortnite)',    category: 'avatar', color: '#2563eb', img: 'Image/personnages/hope-fortnite.svg',      cost: 200 },
    { id: 'kasane-teto',       name: 'Kasane Teto',        category: 'avatar', color: '#e11d48', img: 'Image/personnages/kasane-teto.svg',        cost: 250 },
    { id: 'helldiver',         name: 'Helldiver',          category: 'avatar', color: '#ffd60a', img: 'Image/personnages/helldiver.svg',          cost: 300 },
    { id: 'space-marine',      name: 'Space Marine',       category: 'avatar', color: '#1d4ed8', img: 'Image/personnages/space-marine.svg',       cost: 350 },
    { id: 'doom-guy',          name: 'Doom Slayer',        category: 'avatar', color: '#4f772d', img: 'Image/personnages/doom-guy.svg',           cost: 400 },
    { id: 'einstein',          name: 'Albert Einstein',    category: 'avatar', color: '#7fb3d5', img: 'Image/personnages/einstein.svg',           cost: 150 },
    { id: 'marie-curie',       name: 'Marie Curie',        category: 'avatar', color: '#6bca82', img: 'Image/personnages/marie-curie.svg',        cost: 150 },
    { id: 'christophe-colomb', name: 'Christophe Colomb',  category: 'avatar', color: '#c8a84b', img: 'Image/personnages/christophe-colomb.svg',  cost: 200 },
    { id: 'lovelace',          name: 'Ada Lovelace',       category: 'avatar', color: '#ff66b2', img: 'Image/personnages/lovelace.svg',           cost: 250 },
    { id: 'pythagore',         name: 'Pythagore',          category: 'avatar', color: '#ffd166', img: 'Image/personnages/pythagore.svg',          cost: 300 },
    { id: 'davinci',           name: 'Léonard de Vinci',   category: 'avatar', color: '#a8dadc', img: 'Image/personnages/davinci.svg',            cost: 350 },
    { id: 'hugo',              name: 'Victor Hugo',        category: 'avatar', color: '#457b9d', img: 'Image/personnages/hugo.svg',               cost: 350 },
    { id: 'astronaute',        name: 'Astronaute Céleste',  category: 'avatar', color: '#f1faee', img: 'Image/personnages/astronaute.svg',         cost: 400 },
    { id: 'mage',              name: 'Archimage du Savoir', category: 'avatar', color: '#9d4edd', img: 'Image/personnages/mage.svg',               cost: 500 },
    { id: 'nikola-tesla',      name: 'Nikola Tesla',        category: 'avatar', color: '#38bdf8', img: 'Image/personnages/nikola-tesla.svg',       cost: 220 },
    { id: 'pasteur',           name: 'Louis Pasteur',       category: 'avatar', color: '#4ade80', img: 'Image/personnages/pasteur.svg',            cost: 220 },
    { id: 'rosalind-franklin', name: 'Rosalind Franklin',   category: 'avatar', color: '#34d399', img: 'Image/personnages/rosalind-franklin.svg',  cost: 240 },
    { id: 'galilee',           name: 'Galilée',             category: 'avatar', color: '#60a5fa', img: 'Image/personnages/galilee.svg',            cost: 240 },
    { id: 'alan-turing',       name: 'Alan Turing',         category: 'avatar', color: '#22d3ee', img: 'Image/personnages/alan-turing.svg',        cost: 260 },
    { id: 'hypatie',           name: 'Hypatie d\'Alexandrie',category: 'avatar', color: '#c084fc', img: 'Image/personnages/hypatie.svg',           cost: 260 },
    { id: 'cleopatre',         name: 'Cléopâtre VII',       category: 'avatar', color: '#fbbf24', img: 'Image/personnages/cleopatre.svg',          cost: 280 },
    { id: 'samourai-cyber',    name: 'Ronin Cyber',         category: 'avatar', color: '#f43f5e', img: 'Image/personnages/samourai-cyber.svg',     cost: 360 },
    { id: 'alchimiste-etoile', name: 'Alchimiste Stellaire',category: 'avatar', color: '#a855f7', img: 'Image/personnages/alchimiste-etoile.svg',  cost: 420 },
    { id: 'chevalier-astral',  name: 'Chevalier Astral',    category: 'avatar', color: '#facc15', img: 'Image/personnages/chevalier-astral.svg',   cost: 550 },
];

const RAW_DASH_SUBJECTS = [
    { id: "maths", name: "Mathématiques", icon: "∑", island: "Image/ile/maths.svg", lessons: [
        { title: "Les fractions", levels: ["5eme", "4eme"], difficulty: 1, q: "Combien font 1/2 + 1/4 ?", opts: ["3/6", "1/6", "3/4", "2/6"], correct: 2, exp: "Au même dénominateur (4) : 2/4 + 1/4 = 3/4." },
        { title: "Le théorème de Pythagore", levels: ["4eme", "3eme"], difficulty: 1, q: "Dans un triangle rectangle de côtés 3 et 4, quelle est la longueur de l'hypoténuse ?", opts: ["4,5", "7", "6", "5"], correct: 3, exp: "√(3² + 4²) = √25 = 5." },
        { title: "Équations du 1er degré", levels: ["4eme", "3eme"], difficulty: 1, q: "Résous 2x + 3 = 11. Que vaut x ?", opts: ["3", "5,5", "7", "4"], correct: 3, exp: "2x = 8, donc x = 4." },
        { title: "Les probabilités", levels: ["5eme", "4eme", "3eme"], difficulty: 1, q: "On lance un dé à 6 faces. Quelle est la probabilité d'obtenir un nombre pair ?", opts: ["1/2", "1/3", "2/3", "1/6"], correct: 0, exp: "3 issues favorables (2,4,6) sur 6 : 3/6 = 1/2." },
        { type: "drag_and_drop", title: "Calcul mental", levels: ["6eme", "5eme"], difficulty: 1, q: "Associe chaque opération à son résultat.", items: ["7 × 8", "144 ÷ 12", "25 × 4", "150 − 65"], targets: ["56", "12", "100", "85"], pairs: { "7 × 8": "56", "144 ÷ 12": "12", "25 × 4": "100", "150 − 65": "85" }, exp: "7 × 8 = 56, 144 ÷ 12 = 12, 25 × 4 = 100 et 150 − 65 = 85." },
    ]},
    { id: "francais", name: "Français", icon: "Aa", island: "Image/ile/francais.svg", lessons: [
        { title: "Les classes grammaticales", levels: ["6eme", "5eme"], difficulty: 1, q: "Dans « Le chat noir dort », quel mot est un adjectif ?", opts: ["noir", "le", "chat", "dort"], correct: 0, exp: "« Noir » qualifie le nom « chat »." },
        { title: "Le conditionnel", levels: ["4eme", "3eme"], difficulty: 1, q: "Quelle est la terminaison du conditionnel présent à la 1ère personne du singulier pour « aimer » ?", opts: ["aimerais", "aimais", "aimerai", "aime"], correct: 0, exp: "Radical du futur + terminaisons de l'imparfait : j'aimerais." },
        { title: "Les figures de style", levels: ["4eme", "3eme", "2nde", "1ere"], difficulty: 1, q: "« Il pleut des cordes » est une :", opts: ["comparaison", "anaphore", "métaphore", "litote"], correct: 2, exp: "L'image remplace directement la réalité, sans outil de comparaison : c'est une métaphore." },
        { type: "texte_a_choix", title: "L'argumentation", levels: ["4eme", "3eme", "2nde", "1ere"], difficulty: 1, q: "Complète la phrase avec les connecteurs logiques appropriés.", textWithBlanks: "Il pleuvait des cordes, ___ nous sommes sortis ___ nous avions promis d'aider Marc.", choices: [["mais", "donc", "ainsi", "alors"], ["car", "pourtant", "cependant", "en effet"]], blanks: [["mais"], ["car"]], exp: "« Mais » marque l'opposition et « car » introduit la cause." },
        { type: "texte_a_trous", title: "Accord du participe passé", levels: ["5eme", "4eme", "3eme"], difficulty: 1, q: "Complète la règle.", textWithBlanks: "Avec l'auxiliaire être, le participe passé s'accorde avec le ___ ; avec avoir, il ne s'accorde en général pas avec le ___.", blanks: [["sujet"], ["sujet"]], distractors: ["verbe", "complément", "adjectif"], exp: "Être → accord avec le sujet ; avoir → pas d'accord avec le sujet (sauf COD placé avant, hors programme ici)." },
    ]},
    { id: "physique", name: "Physique", icon: "⚛", island: "Image/ile/physique.svg", lessons: [
        { title: "Changements d'état", levels: ["6eme", "5eme"], difficulty: 1, q: "À pression atmosphérique normale, à quelle température l'eau pure bout-elle ?", opts: ["0 °C", "50 °C", "100 °C", "120 °C"], correct: 2, exp: "À pression atmosphérique normale (1 013 hPa), l'eau pure bout à 100 °C et gèle à 0 °C." },
        { title: "La tension électrique", levels: ["4eme", "3eme"], difficulty: 1, q: "Quelle unité mesure la tension électrique ?", opts: ["le volt", "l'ohm", "le watt", "l'ampère"], correct: 0, exp: "Le volt (V) mesure la tension électrique entre deux bornes d'un dipôle." },
        { title: "Les atomes", levels: ["3eme", "2nde"], difficulty: 1, q: "Combien de protons possède un atome d'hydrogène ?", opts: ["0", "2", "1", "8"], correct: 2, exp: "L'hydrogène a le numéro atomique Z = 1, donc 1 proton dans son noyau." },
        { title: "Les mélanges", levels: ["6eme", "5eme"], difficulty: 1, q: "L'eau salée est un exemple de :", opts: ["mélange homogène", "solide", "corps pur", "mélange hétérogène"], correct: 0, exp: "Le sel est totalement dissous : on ne distingue plus les constituants à l'œil nu." },
        { type: "vrai_faux", title: "La lumière", levels: ["5eme", "4eme", "2nde"], difficulty: 1, q: "La lumière se déplace plus vite dans l'eau que dans le vide.", correct: false, exp: "Faux : la lumière est plus rapide dans le vide (≈300 000 km/s) que dans l'eau, où elle ralentit." },
    ]},
    { id: "chimie", name: "Chimie", icon: "🧪", island: "Image/ile/chimie.svg", lessons: [
        { title: "Les états de l'eau", levels: ["5eme", "4eme"], difficulty: 1, q: "Comment appelle-t-on le passage direct de l'état solide à l'état gazeux ?", opts: ["la sublimation", "la fusion", "la condensation", "la liquéfaction"], correct: 0, exp: "La sublimation transforme la glace directement en vapeur, sans passer par l'état liquide." },
        { title: "Les atomes", levels: ["3eme", "2nde"], difficulty: 1, q: "Que représente le numéro atomique Z d'un élément ?", opts: ["le nombre de protons du noyau", "le nombre de neutrons", "la masse totale de l'atome", "le nombre d'électrons perdus"], correct: 0, exp: "Z compte les protons : c'est lui qui définit l'élément chimique." },
        { type: "vrai_faux", title: "Les acides", levels: ["3eme", "2nde", "1ere"], difficulty: 1, q: "Une solution acide a un pH inférieur à 7.", correct: true, exp: "Vrai : à 25 °C, pH < 7 = acide, pH = 7 = neutre, pH > 7 = basique." },
        { type: "texte_a_choix", title: "La neutralisation", levels: ["3eme", "2nde", "1ere", "terminale"], difficulty: 2, q: "Complète le bilan de la réaction.", textWithBlanks: "La réaction entre un acide et une base produit un ___ et de l'___.", choices: [["sel", "gaz", "métal", "précipité"], ["eau", "alcool", "huile", "air"]], blanks: [["sel"], ["eau"]], exp: "Acide + Base → Sel + Eau : c'est la réaction de neutralisation acido-basique." },
        { type: "texte_a_trous", title: "La molécule d'eau", levels: ["4eme", "3eme"], difficulty: 1, q: "Complète la formule de la molécule d'eau.", textWithBlanks: "La formule de l'eau est ___₂___ : deux atomes d'hydrogène pour un atome d'oxygène.", blanks: [["H"], ["O"]], distractors: ["C", "N", "Fe"], exp: "H₂O : deux hydrogènes (H) et un oxygène (O)." },
    ]},
    { id: "svt", name: "SVT", icon: "❦", island: "Image/ile/svt.svg", lessons: [
        { title: "La photosynthèse", levels: ["6eme", "5eme", "2nde"], difficulty: 1, q: "Quel gaz les plantes absorbent-elles lors de la photosynthèse ?", opts: ["le CO₂", "l'O₂", "l'hydrogène", "l'azote"], correct: 0, exp: "Le CO₂ est transformé en matière organique grâce à la lumière." },
        { title: "Le système digestif", levels: ["5eme", "4eme"], difficulty: 1, q: "Où débute la digestion des glucides ?", opts: ["dans la bouche", "dans l'estomac", "dans le foie", "dans l'intestin grêle"], correct: 0, exp: "La salive contient une enzyme (amylase) qui amorce la digestion de l'amidon." },
        { title: "La génétique", levels: ["3eme", "2nde", "1ere"], difficulty: 1, q: "L'ADN se trouve principalement dans :", opts: ["le cytoplasme", "la membrane", "le noyau de la cellule", "les ribosomes"], correct: 2, exp: "Chez les eucaryotes, le noyau protège et organise le matériel génétique (ADN)." },
        { title: "Les écosystèmes", levels: ["6eme", "5eme"], difficulty: 1, q: "Un organisme qui se nourrit exclusivement de végétaux est un :", opts: ["décomposeur", "carnivore", "herbivore", "omnivore"], correct: 2, exp: "Par définition, un herbivore (consommateur primaire) ne consomme que des végétaux." },
        { type: "reponse_courte", title: "Le cœur", levels: ["5eme", "4eme"], difficulty: 1, q: "Combien de cavités possède le cœur humain ?", accepted: ["4", "quatre"], exp: "Le cœur humain possède 4 cavités : 2 oreillettes et 2 ventricules." },
    ]},
    { id: "techno", name: "Technologie", icon: "⚙", island: "Image/ile/technologie.svg", lessons: [
        { title: "Fonction d'usage", levels: ["6eme", "5eme"], difficulty: 1, q: "À quelle question répond la fonction d'usage d'un objet technique ?", opts: ["À quoi sert cet objet ?", "Combien coûte cet objet ?", "De quelle couleur est-il ?", "Qui l'a dessiné ?"], correct: 0, exp: "La fonction d'usage répond à « À quoi sert l'objet ? » (contrairement à la fonction d'estime, liée au goût et à l'esthétique)." },
        { title: "Familles de matériaux", levels: ["6eme", "5eme"], difficulty: 1, q: "À quelle grande famille de matériaux appartient le bois ?", opts: ["Les matériaux organiques", "Les métaux", "Les céramiques", "Les plastiques"], correct: 0, exp: "Le bois, le papier, le cuir et le coton sont des matériaux organiques d'origine naturelle (végétale ou animale)." },
        { type: "texte_a_choix", title: "Les algorithmes", levels: ["5eme", "4eme", "3eme"], difficulty: 1, q: "Choisis les bons termes pour compléter la définition.", textWithBlanks: "Pour répéter des instructions tant qu'une condition est vraie, on utilise une boucle ___, et pour faire un choix, une condition ___.", choices: [["tant que", "pour", "infinie"], ["si", "sinon", "alors"]], blanks: [["tant que"], ["si"]], exp: "« Tant que » et « si ... alors ... sinon » sont les structures de base de l'algorithmique au collège (Scratch)." },
        { title: "Les matériaux en impression 3D", levels: ["4eme", "3eme"], difficulty: 1, q: "Le PLA est un bioplastique couramment utilisé au collège pour :", opts: ["le chauffage", "la soudure métallique", "l'impression 3D", "l'isolation thermique des murs"], correct: 2, exp: "Le PLA (acide polylactique, issu d'amidon végétal) est le filament le plus utilisé en fabrication additive (impression 3D)." },
        { type: "drag_and_drop", title: "Chaîne d'énergie et d'information", levels: ["5eme", "4eme", "3eme"], difficulty: 1, q: "Associe chaque élément d'un système automatisé à son rôle.", items: ["Capteur", "Moteur (actionneur)", "Pile ou batterie"], targets: ["Mesure une grandeur physique", "Convertit l'énergie électrique en mouvement", "Alimente le système en énergie"], pairs: { "Capteur": "Mesure une grandeur physique", "Moteur (actionneur)": "Convertit l'énergie électrique en mouvement", "Pile ou batterie": "Alimente le système en énergie" }, exp: "Dans un objet technique, la batterie alimente, le capteur acquiert l'information et l'actionneur (moteur) réalise l'action mécanique." },
    ]},
    { id: "anglais", name: "Anglais", icon: "En", island: "Image/ile/anglais.svg", lessons: [
        { title: "Present Perfect", levels: ["4eme", "3eme", "2nde"], difficulty: 1, q: "Choose the correct form: 'I ___ never been to London.'", opts: ["have", "having", "has", "had"], correct: 0, exp: "Subject 'I' + present perfect → 'have never been'." },
        { title: "Vocabulaire du quotidien", levels: ["3eme", "2nde", "1ere", "terminale", "bts1"], difficulty: 1, q: "What does 'to look forward to' mean?", opts: ["chercher quelque chose", "attendre avec impatience", "regarder devant soi", "avancer"], correct: 1, exp: "Cette expression idiomatique exprime une attente positive d'un événement." },
        { title: "Comparatives", levels: ["5eme", "4eme", "3eme"], difficulty: 1, q: "'This book is ___ than the other one.'", opts: ["interesting", "more interesting", "most interesting", "interestinger"], correct: 1, exp: "Les adjectifs longs (≥ 2 syllabes) forment leur comparatif de supériorité avec 'more'." },
        { title: "Modal verbs", levels: ["5eme", "4eme", "3eme"], difficulty: 1, q: "Which modal expresses obligation?", opts: ["must", "could", "would", "might"], correct: 0, exp: "'Must' exprime une obligation forte ou une nécessité." },
        { type: "texte_a_trous", title: "Simple past", levels: ["5eme", "4eme", "3eme"], difficulty: 1, q: "Complète la phrase.", textWithBlanks: "Yesterday, she ___ (go) to the cinema and ___ (watch) a great film.", blanks: [["went"], ["watched"]], distractors: ["gone", "goes", "watches", "watching"], exp: "'Go' est irrégulier au prétérit (went) ; 'watch' est régulier (+ed)." },
    ]},
    { id: "allemand", name: "Allemand", icon: "De", island: "Image/ile/allemand.svg", lessons: [
        { title: "Les articles (der, die, das)", levels: ["6eme", "5eme", "4eme"], difficulty: 1, q: "Quel est l'article défini correct devant « Schule » (l'école) en allemand ?", opts: ["der", "die", "das", "den"], correct: 1, exp: "« Die Schule » est un nom féminin (nominatif singulier : die)." },
        { title: "Se présenter (sein / haben)", levels: ["6eme", "5eme"], difficulty: 1, q: "Complète : « Ich ___ 14 Jahre alt und ich ___ einen Hund. »", opts: ["bin / habe", "bist / hast", "ist / hat", "sind / haben"], correct: 0, exp: "Avec « ich » : sein → bin (âge), haben → habe (avoir un chien)." },
        { type: "vrai_faux", title: "Majuscules et syntaxe", levels: ["6eme", "5eme", "4eme"], difficulty: 1, q: "En allemand, tous les noms communs (comme der Tisch, das Buch, die Stadt) prennent toujours une majuscule.", correct: true, exp: "Vrai : en allemand, chaque substantif commence obligatoirement par une majuscule." },
        { type: "texte_a_choix", title: "Subordonnée avec « weil »", levels: ["4eme", "3eme", "2nde", "1ere"], difficulty: 2, q: "Complète la phrase en respectant la place du verbe allemand.", textWithBlanks: "Ich lerne Deutsch, ___ ich in Berlin ___ möchte.", choices: [["weil", "und", "aber"], ["studieren", "studiere", "studiert"]], blanks: [["weil"], ["studieren"]], exp: "Après « weil » (parce que), le verbe conjugué (« möchte ») est rejeté tout à la fin, précédé de l'infinitif « studieren »." },
        { type: "drag_and_drop", title: "Vocabulaire du quotidien", levels: ["6eme", "5eme", "4eme"], difficulty: 1, q: "Associe chaque mot allemand à sa traduction française.", items: ["Das Buch", "Der Bahnhof", "Die Freundschaft"], targets: ["Le livre", "La gare", "L'amitié"], pairs: { "Das Buch": "Le livre", "Der Bahnhof": "La gare", "Die Freundschaft": "L'amitié" }, exp: "N'oublie jamais d'apprendre chaque nom allemand avec son article (der, die ou das) !" },
    ]},
    { id: "histoire", name: "Histoire", icon: "⌂", island: "Image/ile/histoire.svg", lessons: [
        { title: "La Révolution française", levels: ["4eme", "2nde"], difficulty: 1, q: "En quelle année la Révolution française a-t-elle débuté ?", opts: ["1804", "1715", "1848", "1789"], correct: 3, exp: "La prise de la Bastille a lieu le 14 juillet 1789." },
        { title: "La Première Guerre mondiale", levels: ["3eme", "1ere"], difficulty: 1, q: "La Première Guerre mondiale se termine en :", opts: ["1920", "1918", "1945", "1914"], correct: 1, exp: "L'armistice est signé le 11 novembre 1918." },
        { title: "L'Empire romain", levels: ["6eme", "2nde"], difficulty: 1, q: "Quelle ville était la capitale de l'Empire romain ?", opts: ["Carthage", "Byzance", "Rome", "Athènes"], correct: 2, exp: "Rome est le centre politique de l'Empire jusqu'à sa scission." },
        { title: "La décolonisation", levels: ["3eme", "terminale"], difficulty: 1, q: "L'indépendance de l'Algérie a eu lieu en :", opts: ["1970", "1962", "1958", "1954"], correct: 1, exp: "Les accords d'Évian entérinent l'indépendance de l'Algérie en 1962." },
        { type: "vrai_faux", title: "Napoléon", levels: ["4eme", "1ere"], difficulty: 1, q: "Napoléon Bonaparte est devenu empereur des Français en 1804.", correct: true, exp: "Vrai : il est sacré empereur des Français le 2 décembre 1804." },
    ]},
    { id: "geo", name: "Géographie", icon: "⊕", island: "Image/ile/geo.svg", lessons: [
        { title: "Les fuseaux horaires", levels: ["6eme", "5eme"], difficulty: 1, q: "Combien de fuseaux horaires existe-t-il sur Terre ?", opts: ["12", "20", "24", "30"], correct: 2, exp: "La Terre est divisée en 24 fuseaux horaires d'environ 15° de longitude chacun." },
        { title: "L'urbanisation", levels: ["6eme", "4eme", "1ere"], difficulty: 1, q: "Une mégapole compte généralement plus de :", opts: ["100 millions d'habitants", "500 000 habitants", "1 million d'habitants", "10 millions d'habitants"], correct: 3, exp: "Le seuil ONU retenu pour une mégapole est de 10 millions d'habitants." },
        { title: "Le climat", levels: ["6eme", "5eme", "2nde"], difficulty: 1, q: "Le climat équatorial se caractérise par :", opts: ["tempéré", "froid et sec", "aride", "chaud et humide toute l'année"], correct: 3, exp: "Proche de l'équateur, températures et précipitations restent élevées toute l'année." },
        { title: "Les ressources", levels: ["5eme", "2nde"], difficulty: 1, q: "Quelle énergie est considérée comme renouvelable ?", opts: ["le pétrole", "le gaz naturel", "le charbon", "l'énergie solaire"], correct: 3, exp: "Le soleil est une source inépuisable à l'échelle humaine." },
        { type: "reponse_courte", title: "Le plus long fleuve", levels: ["6eme", "5eme"], difficulty: 1, q: "Quel est le plus long fleuve d'Afrique ?", accepted: ["nil", "le nil"], exp: "Le Nil (environ 6 650 km) est le plus long fleuve d'Afrique." },
    ]},
    { id: "emc", name: "EMC", icon: "⚖", island: "Image/ile/emc.svg", lessons: [
        { title: "La citoyenneté", levels: ["6eme", "5eme", "4eme", "3eme"], difficulty: 1, q: "Quel âge faut-il avoir pour voter en France ?", opts: ["21 ans", "18 ans", "16 ans", "25 ans"], correct: 1, exp: "La majorité électorale est fixée à 18 ans depuis 1974." },
        { title: "Les institutions", levels: ["4eme", "3eme", "2nde", "1ere", "terminale"], difficulty: 1, q: "Qui est élu au suffrage universel direct en France ?", opts: ["le Premier ministre", "les préfets", "le Président de la République", "les juges"], correct: 2, exp: "Le Président de la République est élu au suffrage universel direct depuis 1962." },
        { title: "Les valeurs de la République", levels: ["6eme", "5eme", "4eme", "3eme"], difficulty: 1, q: "« Liberté, Égalité, Fraternité » est :", opts: ["un traité", "un article de loi", "la devise de la France", "une chanson"], correct: 2, exp: "Cette devise figure à l'article 2 de la Constitution française." },
        { title: "La justice", levels: ["4eme", "3eme", "2nde", "1ere", "terminale"], difficulty: 1, q: "Le principe de présomption d'innocence signifie que :", opts: ["on est toujours coupable", "on est innocent tant que la culpabilité n'est pas prouvée", "la peine est automatique", "il n'y a pas de procès"], correct: 1, exp: "Ce principe fondamental protège tout accusé jusqu'au jugement définitif." },
        { type: "drag_and_drop", title: "Les pouvoirs", levels: ["4eme", "3eme", "2nde", "1ere", "terminale"], difficulty: 1, q: "Associe chaque pouvoir à son rôle.", items: ["Pouvoir exécutif", "Pouvoir législatif", "Pouvoir judiciaire"], targets: ["Applique les lois", "Vote les lois", "Fait respecter les lois"], pairs: { "Pouvoir exécutif": "Applique les lois", "Pouvoir législatif": "Vote les lois", "Pouvoir judiciaire": "Fait respecter les lois" }, exp: "La séparation des pouvoirs (Montesquieu) structure les institutions démocratiques." },
    ]},
    { id: "philo", name: "Philosophie", icon: "🏛️", band: "lycee", allowedNiveaux: ["terminale"], island: "Image/ile/philo.svg", lessons: [
        { title: "L'allégorie de la caverne", q: "Qui a écrit l'allégorie de la caverne ?", opts: ["Socrate", "Platon", "Aristote", "Descartes"], correct: 1, exp: "Platon expose l'allégorie de la caverne dans La République (Livre VII)." },
        { title: "Le doute méthodique", q: "Quelle célèbre formule résume la certitude première de René Descartes ?", opts: ["Je sais que je ne sais rien", "L'homme est un loup pour l'homme", "Cogito, ergo sum (Je pense, donc je suis)", "Connais-toi toi-même"], correct: 2, exp: "Dans le Discours de la méthode, Descartes découvre le « Cogito » au terme du doute méthodique." },
        { title: "La conscience", q: "Pour Sigmund Freud, quelle partie de la psyché regroupe les pulsions refoulées ?", opts: ["Le Surmoi", "Le Moi", "L'Inconscient / Le Ça", "La conscience morale"], correct: 2, exp: "Le Ça représente le réservoir des pulsions inconscientes." },
        { type: "vrai_faux", title: "L'éthique et la morale", q: "Pour Emmanuel Kant, un acte moral doit être guidé par le devoir et l'impératif catégorique, sans rechercher son propre intérêt.", correct: true, exp: "Vrai : la morale déontologique kantienne repose sur le devoir désintéressé." },
        { type: "texte_a_trous", title: "Le contrat social", q: "Complète la citation de Jean-Jacques Rousseau.", textWithBlanks: "L'homme est né ___ et partout il est dans les ___.", blanks: [["libre"], ["fers"]], distractors: ["seul", "sage", "liens", "chaînes"], exp: "« L'homme est né libre et partout il est dans les fers » (Du contrat social, 1762)." },
    ]},
    { id: "nsi", name: "NSI & Numérique", icon: "💻", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale", "bts1", "bts2"], allowedFilieres: ["generale", "nsi_spe", "sti2d", "ciel", "sciences_spe", "bts_sio"], island: "Image/ile/nsi.svg", lessons: [
        { title: "Binaire et Bits", q: "Quelle est la valeur décimale de l'octet binaire 00001010 ?", opts: ["8", "10", "12", "16"], correct: 1, exp: "En binaire : 8 + 2 = 10 (positions 2³ et 2¹)." },
        { title: "Algorithmique Python", q: "En Python, que renvoie l'expression [x * 2 for x in [1, 2, 3]] ?", opts: ["[1, 2, 3]", "[2, 4, 6]", "[2, 2, 2]", "Error"], correct: 1, exp: "C'est une compréhension de liste qui multiplie chaque élément par 2 : [2, 4, 6]." },
        { type: "vrai_faux", title: "Complexité algorithmique", q: "La recherche dichotomique dans un tableau trié de taille N a une complexité logarithmique O(log N).", correct: true, exp: "Vrai : à chaque étape, on divise par deux l'espace de recherche." },
        { type: "texte_a_trous", title: "Architecture Web", q: "Complète le rôle des langages du Web.", textWithBlanks: "Le langage ___ structure le contenu d'une page, le langage ___ gère sa présentation visuelle et ___ assure son interactivité dynamique.", blanks: [["HTML"], ["CSS"], ["JavaScript"]], distractors: ["SQL", "Python", "PHP"], exp: "Le trio fondamental du front-end est HTML (structure), CSS (style) et JavaScript (interactivité)." },
        { type: "drag_and_drop", title: "Réseaux & Protocoles", q: "Associe chaque protocole à son usage.", items: ["HTTP / HTTPS", "DNS", "SSH"], targets: ["Transfert de pages Web", "Résolution nom de domaine en IP", "Connexion à distance sécurisée"], pairs: { "HTTP / HTTPS": "Transfert de pages Web", "DNS": "Résolution nom de domaine en IP", "SSH": "Connexion à distance sécurisée" }, exp: "Ces protocoles fondamentaux structurent les communications sur Internet." },
    ]},
    { id: "ses", name: "SES (Économie)", icon: "📊", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale"], allowedFilieres: ["generale", "hlp_llce"], island: "Image/ile/ses.svg", lessons: [
        { title: "Le marché et les prix", levels: ["2nde", "1ere", "terminale"], q: "Selon la loi de l'offre et de la demande, lorsque la demande d'un bien augmente sans que l'offre ne change, son prix :", opts: ["diminue", "tend à augmenter", "reste toujours fixe", "devient nul"], correct: 1, exp: "La rareté relative entraîne une hausse du prix d'équilibre." },
        { title: "La création monétaire", levels: ["1ere", "terminale"], q: "Qui crée la majeure partie de la monnaie en circulation dans une économie moderne ?", opts: ["L'État par l'impôt", "Les banques commerciales lors de l'octroi de crédits", "La banque centrale par impression de billets", "Les entreprises industrielles"], correct: 1, exp: "« Les crédits font les dépôts » : les banques commerciales créent la monnaie scripturale lors d'un prêt." },
        { type: "vrai_faux", title: "Le PIB et la croissance", levels: ["2nde", "1ere", "terminale"], q: "Le Produit Intérieur Brut (PIB) mesure la richesse totale des patrimoines des ménages.", correct: false, exp: "Faux : le PIB mesure le flux de valeur ajoutée créée sur une période donnée (un an), pas le stock de patrimoine." },
        { type: "texte_a_choix", title: "La socialisation", levels: ["2nde", "1ere", "terminale"], q: "Complète les modes d'apprentissage social.", textWithBlanks: "La socialisation ___ se déroule pendant l'enfance au sein de la famille et de l'école, tandis que la socialisation ___ s'exerce à l'âge adulte dans le monde professionnel.", choices: [["primaire", "secondaire", "initiale"], ["secondaire", "primaire", "tertiaire"]], blanks: [["primaire"], ["secondaire"]], exp: "La sociologie distingue la socialisation primaire (enfance) de la socialisation secondaire (vie adulte)." },
        { type: "drag_and_drop", title: "Facteurs de production", levels: ["2nde", "1ere", "terminale"], q: "Associe chaque facteur de production à sa définition.", items: ["Facteur Travail", "Facteur Capital", "Progrès technique"], targets: ["Activité humaine rémunérée", "Biens durables utilisés pour produire (machines)", "Amélioration de l'efficacité productive"], pairs: { "Facteur Travail": "Activité humaine rémunérée", "Facteur Capital": "Biens durables utilisés pour produire (machines)", "Progrès technique": "Amélioration de l'efficacité productive" }, exp: "Le travail, le capital et la productivité globale des facteurs sont les moteurs de la production." },
    ]},
    { id: "espagnol", name: "Espagnol", icon: "Es", island: "Image/ile/espagnol.svg", lessons: [
        { title: "Ser ou Estar", levels: ["5eme", "4eme", "3eme"], difficulty: 1, q: "Complète : « Madrid ___ en España. »", opts: ["es", "está", "son", "estoy"], correct: 1, exp: "On emploie toujours « estar » pour situer un lieu dans l'espace." },
        { title: "Vocabulaire du quotidien", levels: ["5eme", "4eme", "3eme"], difficulty: 1, q: "Que signifie le mot espagnol « biblioteca » ?", opts: ["librairie", "bibliothèque", "école", "cahier"], correct: 1, exp: "« Biblioteca » = bibliothèque (librairie se dit « librería »)." },
        { type: "vrai_faux", title: "Accord de gustar", levels: ["5eme", "4eme", "3eme", "2nde"], difficulty: 1, q: "En espagnol, le verbe « gustar » s'accorde avec ce qui plaît (ex : « Me gustan los libros »).", correct: true, exp: "Vrai : le sujet grammatical est « los libros », d'où « gustan » au pluriel." },
        { type: "texte_a_choix", title: "Présent de l'indicatif", levels: ["5eme", "4eme", "3eme"], difficulty: 1, q: "Complète la phrase en espagnol.", textWithBlanks: "Nosotros ___ en la escuela y ___ español cada día.", choices: [["estamos", "somos", "están"], ["hablamos", "hablan", "habla"]], blanks: [["estamos"], ["hablamos"]], exp: "« Nosotros estamos » (lieu) et « hablamos » (1re personne du pluriel de hablar)." },
        { type: "drag_and_drop", title: "Faux amis & lexique", levels: ["5eme", "4eme", "3eme", "2nde"], difficulty: 1, q: "Associe chaque mot espagnol à sa traduction française.", items: ["La calle", "El verano", "El desayuno"], targets: ["La rue", "L'été", "Le petit-déjeuner"], pairs: { "La calle": "La rue", "El verano": "L'été", "El desayuno": "Le petit-déjeuner" }, exp: "Des mots incontournables du vocabulaire courant en LV2." },
    ]},
    { id: "arts", name: "Arts & Musique", icon: "🎨", island: "Image/ile/arts.svg", lessons: [
        { title: "Couleurs primaires", levels: ["6eme", "5eme"], difficulty: 1, q: "En peinture (synthèse soustractive), quelles sont les trois couleurs primaires ?", opts: ["Rouge, Vert, Bleu", "Cyan (bleu), Magenta (rouge), Jaune", "Orange, Vert, Violet", "Noir, Blanc, Gris"], correct: 1, exp: "En peinture, les primaires sont bleu/cyan, rouge/magenta et jaune." },
        { title: "Histoire de l'art", levels: ["4eme", "3eme", "2nde", "1ere", "terminale"], difficulty: 1, q: "Qui a peint le célèbre tableau « Guernica » en 1937 ?", opts: ["Claude Monet", "Pablo Picasso", "Vincent van Gogh", "Salvador Dalí"], correct: 1, exp: "Pablo Picasso a peint Guernica pour dénoncer le bombardement de la ville basque." },
        { type: "vrai_faux", title: "Rythme musical", levels: ["6eme", "5eme", "4eme"], difficulty: 1, q: "Une noire dure deux fois plus longtemps qu'une croche.", correct: true, exp: "Vrai : 1 noire = 2 croches (et 1 blanche = 2 noires)." },
        { type: "texte_a_trous", title: "La perspective", levels: ["5eme", "4eme", "3eme", "2nde"], difficulty: 1, q: "Complète la règle de la perspective linéaire.", textWithBlanks: "Dans un dessin en perspective, les droites parallèles fuyantes convergent vers un point appelé point de ___ situé sur la ligne d'___.", blanks: [["fuite"], ["horizon"]], distractors: ["centre", "sol", "ombre"], exp: "La perspective centrale de la Renaissance s'appuie sur la ligne d'horizon et le point de fuite." },
        { type: "drag_and_drop", title: "Familles d'instruments", levels: ["6eme", "5eme", "4eme"], difficulty: 1, q: "Associe chaque instrument à sa famille orchestrale.", items: ["Violon", "Trompette", "Flûte traversière"], targets: ["Cordes frottées", "Cuivres", "Bois"], pairs: { "Violon": "Cordes frottées", "Trompette": "Cuivres", "Flûte traversière": "Bois" }, exp: "La flûte traversière appartient historiquement à la famille des bois." },
    ]},
    { id: "hggsp", name: "HGGSP (Géopolitique)", icon: "🌐", band: "lycee", allowedNiveaux: ["1ere", "terminale"], allowedFilieres: ["generale", "hlp_llce", "s2tmd"], island: "Image/ile/hggsp.svg", lessons: [
        { title: "Soft power & Hard power", q: "Qui a théorisé la distinction entre « hard power » et « soft power » ?", opts: ["Joseph Nye", "Karl Marx", "Montesquieu", "John Maynard Keynes"], correct: 0, exp: "Le politologue américain Joseph Nye a formulé le concept de soft power en 1990." },
        { title: "Droit de la mer", q: "Jusqu'à quelle distance des côtes s'étend la Zone Économique Exclusive (ZEE) selon Montego Bay (1982) ?", opts: ["12 milles marins", "200 milles marins", "50 milles marins", "500 milles marins"], correct: 1, exp: "La ZEE s'étend jusqu'à 200 milles marins (~370 km) des côtes." },
        { type: "vrai_faux", title: "Paix de Westphalie", q: "Les traités de Westphalie (1648) consacrent le principe de souveraineté des États.", correct: true, exp: "Vrai : ils mettent fin à la guerre de Trente Ans et fondent l'ordre interétatique moderne." },
        { type: "texte_a_choix", title: "L'espace & les océans", q: "Complète les enjeux géopolitiques des nouveaux espaces.", textWithBlanks: "La conquête spatiale débute avec le satellite soviétique ___ en 1957, puis les États-Unis remportent la course à la Lune avec la mission ___ en 1969.", choices: [["Spoutnik", "Voyager", "Ariane"], ["Apollo 11", "Gemini 4", "Mir"]], blanks: [["Spoutnik"], ["Apollo 11"]], exp: "Spoutnik 1 (1957) et Apollo 11 (1969) marquent les jalons clés de la guerre froide spatiale." },
        { type: "drag_and_drop", title: "Institutions internationales", q: "Associe chaque organisation à son rôle principal.", items: ["ONU", "UNESCO", "CPI"], targets: ["Maintien de la paix internationale", "Protection du patrimoine mondial", "Jugement des crimes contre l'humanité"], pairs: { "ONU": "Maintien de la paix internationale", "UNESCO": "Protection du patrimoine mondial", "CPI": "Jugement des crimes contre l'humanité" }, exp: "Chaque institution remplit un mandat distinct dans la gouvernance mondiale." },
    ]},
    { id: "si", name: "Sciences de l'Ingénieur", icon: "📐", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale"], allowedFilieres: ["generale", "nsi_spe", "sti2d", "sciences_spe", "bac_pro_melec"], island: "Image/ile/si.svg", lessons: [
        { title: "Chaîne d'énergie", q: "Dans la chaîne d'énergie, quelle fonction réalise un moteur électrique ?", opts: ["Alimenter", "Convertir", "Transmettre", "Acquérir"], correct: 1, exp: "Un moteur convertit l'énergie électrique en énergie mécanique." },
        { title: "Rendement énergétique", q: "Un système consomme 200 W et restitue 150 W utiles. Quel est son rendement η ?", opts: ["50 %", "75 %", "80 %", "133 %"], correct: 1, exp: "η = Pu / Pa = 150 / 200 = 0,75 soit 75 %." },
        { type: "vrai_faux", title: "Puissance mécanique", q: "En rotation, la puissance mécanique vaut P = C × ω (couple en N·m fois vitesse angulaire en rad/s).", correct: true, exp: "Vrai : P (W) = C (N·m) × ω (rad/s)." },
        { type: "texte_a_choix", title: "Ingénierie SysML", q: "Complète les diagrammes SysML fondamentaux.", textWithBlanks: "Le diagramme des ___ recense les contraintes du cahier des charges, tandis que le diagramme des ___ décrit les services attendus par l'utilisateur.", choices: [["exigences (req)", "séquences", "états"], ["cas d'utilisation (uc)", "blocs internes", "flux"]], blanks: [["exigences (req)"], ["cas d'utilisation (uc)"]], exp: "En SysML, « req » formalise les exigences et « uc » les cas d'utilisation." },
        { type: "drag_and_drop", title: "Liaisons mécaniques", q: "Associe chaque liaison à ses degrés de liberté.", items: ["Encastrement", "Pivot", "Glissière"], targets: ["0 degré de liberté", "1 rotation uniquement", "1 translation uniquement"], pairs: { "Encastrement": "0 degré de liberté", "Pivot": "1 rotation uniquement", "Glissière": "1 translation uniquement" }, exp: "Les liaisons élémentaires définissent les mouvements possibles entre solides." },
    ]},
    { id: "msgn", name: "Management & Gestion", icon: "📊", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale", "bts1", "bts2"], allowedFilieres: ["stmg", "sthr", "stav", "bts_sio", "bts_mco", "bts_cg"], island: "Image/ile/msgn.svg", lessons: [
        { title: "Types d'organisations", q: "Quelle est la finalité principale d'une entreprise privée ?", opts: ["Réaliser un profit pour assurer sa pérennité", "Fournir un service public gratuit", "Défendre une cause bénévole sans bénéfice", "Voter des lois"], correct: 0, exp: "Une entreprise a une finalité lucrative (créer de la valeur et dégager un profit)." },
        { title: "Valeur ajoutée", q: "Comment calcule-t-on la Valeur Ajoutée (VA) d'une entreprise ?", opts: ["Chiffre d'affaires + Achats", "Chiffre d'affaires − Consommations intermédiaires", "Bénéfice × Salaires", "Actif − Passif"], correct: 1, exp: "VA = Chiffre d'affaires (production) − Consommations intermédiaires." },
        { type: "vrai_faux", title: "Diagnostic SWOT", q: "Dans une matrice SWOT, les Forces et Faiblesses relèvent du diagnostic interne de l'organisation.", correct: true, exp: "Vrai : Forces/Faiblesses = interne ; Opportunités/Menaces = environnement externe." },
        { type: "texte_a_choix", title: "Styles de direction (Likert)", q: "Complète les styles de management.", textWithBlanks: "Un manager qui décide seul sans consulter ses équipes adopte un style ___, tandis que celui qui associe les salariés aux décisions adopte un style ___.", choices: [["autoritaire", "participatif", "délégatif"], ["participatif", "autoritaire", "paternaliste"]], blanks: [["autoritaire"], ["participatif"]], exp: "Rensis Likert distingue autoritaire, paternaliste, consultatif et participatif." },
        { type: "drag_and_drop", title: "Indicateurs comptables", q: "Associe chaque document ou notion à sa définition.", items: ["Bilan comptable", "Compte de résultat", "Seuil de rentabilité"], targets: ["Patrimoine (Actif / Passif) à une date donnée", "Produits et charges sur un exercice", "CA à partir duquel l'entreprise fait un bénéfice"], pairs: { "Bilan comptable": "Patrimoine (Actif / Passif) à une date donnée", "Compte de résultat": "Produits et charges sur un exercice", "Seuil de rentabilité": "CA à partir duquel l'entreprise fait un bénéfice" }, exp: "Ces outils clés pilotent la performance financière en STMG." },
    ]},
    { id: "droit_eco", name: "Droit & Économie", icon: "⚖️", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale", "bts1", "bts2"], allowedFilieres: ["stmg", "ciel", "sthr", "stav", "bts_sio", "bts_mco", "bts_cg", "bac_pro_melec", "bac_pro_assp"], island: "Image/ile/droit_eco.svg", lessons: [
        { title: "Contrat de travail", q: "Quel est le contrat de travail de droit commun en France ?", opts: ["Le CDD", "Le CDI", "Le contrat d'intérim", "La convention de stage"], correct: 1, exp: "Le Contrat à Durée Indéterminée (CDI) est la forme normale et générale de la relation de travail." },
        { title: "Politique monétaire", q: "Quelle institution conduit la politique monétaire dans la zone euro ?", opts: ["Le Parlement français", "La Banque Centrale Européenne (BCE)", "L'ONU", "La Cour de cassation"], correct: 1, exp: "La BCE fixe les taux directeurs afin de maintenir la stabilité des prix (~2 % d'inflation)." },
        { type: "vrai_faux", title: "Responsabilité civile", q: "Pour engager la responsabilité civile délictuelle, il faut prouver un fait générateur, un dommage et un lien de causalité.", correct: true, exp: "Vrai : ce sont les trois conditions cumulatives prévues par le Code civil." },
        { type: "texte_a_choix", title: "Juridictions françaises", q: "Identifie les juridictions compétentes.", textWithBlanks: "Un litige individuel entre un salarié et son employeur est jugé par le ___, tandis qu'un litige entre deux commerçants relève du ___.", choices: [["Conseil de prud'hommes", "Tribunal administratif", "Tribunal correctionnel"], ["Tribunal de commerce", "Conseil d'État", "Cour d'assises"]], blanks: [["Conseil de prud'hommes"], ["Tribunal de commerce"]], exp: "Chaque ordre et juridiction spécialisée dispose d'une compétence d'attribution précise." },
        { type: "drag_and_drop", title: "Notions économiques", q: "Associe chaque terme à sa définition.", items: ["Inflation", "Chômage conjoncturel", "Balance commerciale"], targets: ["Hausse générale et durable des prix", "Lié à un ralentissement de l'activité économique", "Exportations moins Importations de biens"], pairs: { "Inflation": "Hausse générale et durable des prix", "Chômage conjoncturel": "Lié à un ralentissement de l'activité économique", "Balance commerciale": "Exportations moins Importations de biens" }, exp: "Des repères essentiels de macroéconomie au programme STMG et BTS." },
    ]},
    { id: "mercatique", name: "Mercatique (Marketing)", icon: "📈", band: "lycee", allowedNiveaux: ["1ere", "terminale", "bts1", "bts2"], allowedFilieres: ["stmg", "sthr", "bts_mco", "bts_cg"], island: "Image/ile/mercatique.svg", lessons: [
        { title: "Le Marketing Mix (4P)", q: "Quels sont les 4 piliers historiques du plan de marchéage (4P) ?", opts: ["Produit, Prix, Distribution (Place), Communication (Promotion)", "Profit, Personnel, Production, Publicité", "Part de marché, Panier, Promotion, Pénurie", "Plan, Projet, Pilote, Partenaire"], correct: 0, exp: "Le marketing mix articule Produit, Prix, Place (distribution) et Promotion (communication)." },
        { title: "Stratégie de prix", q: "Fixer volontairement un prix élevé au lancement pour cibler une clientèle haut de gamme s'appelle :", opts: ["l'écrémage", "la pénétration", "l'alignement", "le dumping"], correct: 0, exp: "La stratégie d'écrémage privilégie une forte marge unitaire et une image premium." },
        { type: "vrai_faux", title: "Segmentation de marché", q: "Segmenter un marché consiste à le découper en groupes homogènes de consommateurs aux attentes similaires.", correct: true, exp: "Vrai : la segmentation précède le ciblage puis le positionnement (SCP)." },
        { type: "texte_a_choix", title: "Distribution", q: "Complète les types de réseaux de distribution.", textWithBlanks: "Vendre un produit dans un maximum de points de vente correspond à une distribution ___, alors que réserver la vente à un seul distributeur par zone est une distribution ___.", choices: [["intensive", "exclusive", "sélective"], ["exclusive", "intensive", "directe"]], blanks: [["intensive"], ["exclusive"]], exp: "On distingue distribution intensive (grande conso), sélective (parfums) et exclusive (luxe/auto)." },
        { type: "drag_and_drop", title: "Cycle de vie du produit", q: "Associe chaque phase du cycle de vie à sa caractéristique.", items: ["Lancement", "Croissance", "Maturité"], targets: ["Ventes faibles et forts coûts de communication", "Forte hausse des ventes et arrivée de concurrents", "Ventes au sommet et fidélisation prioritaire"], pairs: { "Lancement": "Ventes faibles et forts coûts de communication", "Croissance": "Forte hausse des ventes et arrivée de concurrents", "Maturité": "Ventes au sommet et fidélisation prioritaire" }, exp: "Le cycle de vie compte 4 phases : Lancement, Croissance, Maturité, Déclin." },
    ]},
    { id: "i2d", name: "I2D (Innovation & Éco)", icon: "🔋", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale"], allowedFilieres: ["sti2d", "std2a", "stav", "bac_pro_melec"], island: "Image/ile/i2d.svg", lessons: [
        { title: "Analyse du Cycle de Vie", q: "Que permet d'évaluer une Analyse du Cycle de Vie (ACV) d'un produit ?", opts: ["Uniquement son prix en magasin", "Ses impacts environnementaux de l'extraction au recyclage", "Sa couleur dominante", "Son nombre de brevets"], correct: 1, exp: "L'ACV quantifie les impacts (CO₂, eau, énergie) du berceau à la tombe." },
        { title: "Énergie électrique", q: "Un radiateur de 2 kW fonctionne pendant 3 heures. Quelle énergie consomme-t-il ?", opts: ["5 kWh", "6 kWh", "1,5 kWh", "600 Wh"], correct: 1, exp: "E = P × t = 2 kW × 3 h = 6 kWh." },
        { type: "vrai_faux", title: "Résistance thermique", q: "Plus la résistance thermique R d'une paroi est élevée, meilleure est son isolation.", correct: true, exp: "Vrai : R = e / λ (épaisseur divisée par la conductivité thermique)." },
        { type: "texte_a_choix", title: "Écoconception & Matériaux", q: "Complète les principes du développement durable.", textWithBlanks: "Un matériau dont la conductivité thermique λ est très faible est un bon ___, et l'énergie issue du vent est appelée énergie ___.", choices: [["isolant thermique", "conducteur thermique", "aimant"], ["éolienne", "fossile", "nucléaire"]], blanks: [["isolant thermique"], ["éolienne"]], exp: "Faible λ = bon isolant (ex : laine de bois, polystyrène) ; le vent alimente les éoliennes." },
        { type: "drag_and_drop", title: "Sollicitations mécaniques", q: "Associe chaque sollicitation mécanique à son effet.", items: ["Traction", "Compression", "Flexion"], targets: ["Allonge une poutre", "Écrase ou raccourcit une pièce", "Courbe une poutre sous charge"], pairs: { "Traction": "Allonge une poutre", "Compression": "Écrase ou raccourcit une pièce", "Flexion": "Courbe une poutre sous charge" }, exp: "La résistance des matériaux (RDM) analyse ces sollicitations pour dimensionner les structures." },
    ]},
    { id: "sin", name: "SIN (Info & Numérique)", icon: "📡", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale", "bts1", "bts2"], allowedFilieres: ["sti2d", "nsi_spe", "ciel", "bts_sio", "bac_pro_melec"], island: "Image/ile/sin.svg", lessons: [
        { title: "Conversion Hexadécimale", q: "Quelle est la valeur décimale du nombre hexadécimal 0x1A ?", opts: ["16", "26", "30", "110"], correct: 1, exp: "1 × 16 + 10 (A) = 26." },
        { title: "Convertisseur CAN", q: "Combien de niveaux numériques distincts peut coder un CAN sur 8 bits ?", opts: ["8", "64", "128", "256"], correct: 3, exp: "Sur n bits, un CAN possède 2ⁿ niveaux : 2⁸ = 256 (de 0 à 255)." },
        { type: "vrai_faux", title: "Théorème de Shannon", q: "Pour numériser un signal sans perte d'information spectrale, la fréquence d'échantillonnage doit être au moins le double de la fréquence maximale du signal.", correct: true, exp: "Vrai : c'est le critère de Nyquist-Shannon (fe ≥ 2 × fmax)." },
        { type: "texte_a_choix", title: "Logique booléenne", q: "Complète les portes logiques de base.", textWithBlanks: "La sortie d'une porte ___ vaut 1 uniquement si toutes ses entrées valent 1, tandis qu'une porte ___ inverse l'état de son entrée.", choices: [["ET (AND)", "OU (OR)", "XOR"], ["NON (NOT)", "ET (AND)", "OU (OR)"]], blanks: [["ET (AND)"], ["NON (NOT)"]], exp: "ET (A·B) exige toutes les entrées à 1 ; NON (Ā) inverse 0↔1." },
        { type: "drag_and_drop", title: "Bus embarqués", q: "Associe chaque interface embarquée à sa caractéristique.", items: ["I2C", "PWM (MLI)", "UART / Série"], targets: ["Bus 2 fils (SDA, SCL) maître-esclave", "Signal carré à rapport cyclique variable", "Liaison asynchrone TX / RX"], pairs: { "I2C": "Bus 2 fils (SDA, SCL) maître-esclave", "PWM (MLI)": "Signal carré à rapport cyclique variable", "UART / Série": "Liaison asynchrone TX / RX" }, exp: "Ces protocoles relient microcontrôleurs, capteurs et actionneurs en STI2D SIN." },
    ]},
    { id: "cybersecurite", name: "Cybersécurité", icon: "🛡️", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale", "bts1", "bts2"], allowedFilieres: ["ciel", "nsi_spe", "bts_sio"], island: "Image/ile/cybersecurite.svg", lessons: [
        { title: "Triade CIA", q: "Quels sont les trois piliers fondamentaux de la sécurité informatique (CIA) ?", opts: ["Confidentialité, Intégrité, Disponibilité", "Code, Internet, Antivirus", "Cryptage, IP, Authentification", "Cloud, Identité, Accès"], correct: 0, exp: "CIA = Confidentiality (Confidentialité), Integrity (Intégrité), Availability (Disponibilité)." },
        { title: "Attaques Web", q: "Quelle attaque consiste à injecter des commandes SQL malveillantes via un champ de formulaire ?", opts: ["Phishing", "Injection SQL (SQLi)", "DDoS", "Ransomware"], correct: 1, exp: "Une injection SQL exploite une requête non préparée pour lire ou altérer la base de données." },
        { type: "vrai_faux", title: "Fonctions de hachage", q: "Une fonction de hachage cryptographique comme SHA-256 est conçue pour être irréversible (à sens unique).", correct: true, exp: "Vrai : on ne peut pas retrouver le message d'origine à partir de son empreinte SHA-256." },
        { type: "texte_a_choix", title: "Chiffrement", q: "Distingue chiffrement symétrique et asymétrique.", textWithBlanks: "L'algorithme ___ utilise la même clé secrète pour chiffrer et déchiffrer (symétrique), tandis que ___ utilise une paire clé publique / clé privée (asymétrique).", choices: [["AES", "RSA", "SHA-256"], ["RSA", "AES", "MD5"]], blanks: [["AES"], ["RSA"]], exp: "AES est le standard de chiffrement symétrique ; RSA repose sur une paire de clés asymétriques." },
        { type: "drag_and_drop", title: "Menaces cyber", q: "Associe chaque menace à son mode opératoire.", items: ["Phishing (Hameçonnage)", "Ransomware (Rançongiciel)", "DDoS"], targets: ["Usurpation d'identité pour voler des identifiants", "Chiffrement des fichiers contre une rançon", "Saturation d'un serveur par un flot de requêtes"], pairs: { "Phishing (Hameçonnage)": "Usurpation d'identité pour voler des identifiants", "Ransomware (Rançongiciel)": "Chiffrement des fichiers contre une rançon", "DDoS": "Saturation d'un serveur par un flot de requêtes" }, exp: "Reconnaître chaque vecteur d'attaque est la base de la cyberdéfense en CIEL." },
    ]},
    { id: "reseaux", name: "Réseaux & Systèmes", icon: "🌐", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale", "bts1", "bts2"], allowedFilieres: ["ciel", "nsi_spe", "bts_sio", "bac_pro_melec"], island: "Image/ile/reseaux.svg", lessons: [
        { title: "Modèle OSI", q: "À quelle couche du modèle OSI opère un routeur IP ?", opts: ["Couche 1 (Physique)", "Couche 2 (Liaison)", "Couche 3 (Réseau)", "Couche 7 (Application)"], correct: 2, exp: "Le routeur achemine les paquets selon les adresses IP (couche 3 — Réseau)." },
        { title: "Adressage IPv4 / CIDR", q: "Combien d'adresses d'hôtes utilisables offre un sous-réseau IPv4 en /24 ?", opts: ["256", "254", "126", "510"], correct: 1, exp: "2⁸ − 2 = 254 hôtes (on retire l'adresse réseau et l'adresse de broadcast)." },
        { type: "vrai_faux", title: "Protocole DHCP", q: "Le protocole DHCP attribue automatiquement une adresse IP, un masque et une passerelle aux machines d'un réseau.", correct: true, exp: "Vrai : DHCP évite la configuration IP manuelle de chaque poste." },
        { type: "texte_a_choix", title: "Ports TCP/UDP usuels", q: "Associe les ports standards.", textWithBlanks: "Le trafic Web chiffré HTTPS utilise par défaut le port TCP ___, et la connexion distante sécurisée SSH utilise le port TCP ___.", choices: [["443", "80", "21"], ["22", "53", "25"]], blanks: [["443"], ["22"]], exp: "HTTP = 80, HTTPS = 443, SSH = 22, DNS = 53." },
        { type: "drag_and_drop", title: "Équipements réseau", q: "Associe chaque équipement à sa fonction.", items: ["Switch (Commutateur)", "Routeur", "Pare-feu (Firewall)"], targets: ["Transmet les trames selon les adresses MAC (L2)", "Interconnecte différents réseaux IP (L3)", "Filtre le trafic selon des règles de sécurité"], pairs: { "Switch (Commutateur)": "Transmet les trames selon les adresses MAC (L2)", "Routeur": "Interconnecte différents réseaux IP (L3)", "Pare-feu (Firewall)": "Filtre le trafic selon des règles de sécurité" }, exp: "Maîtriser le rôle de chaque équipement est indispensable en Bac Pro et BTS CIEL." },
    ]},
    { id: "electronique", name: "Électronique & Systèmes", icon: "🔌", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale", "bts1", "bts2"], allowedFilieres: ["ciel", "sti2d", "nsi_spe", "bac_pro_melec"], island: "Image/ile/electronique.svg", lessons: [
        { title: "Loi d'Ohm", q: "Une résistance de 220 Ω est traversée par un courant de 0,05 A (50 mA). Quelle est la tension à ses bornes ?", opts: ["4,4 V", "11 V", "22 V", "0,11 V"], correct: 1, exp: "U = R × I = 220 × 0,05 = 11 V." },
        { title: "Diode & LED", q: "Quel est le rôle principal d'une résistance placée en série avec une LED ?", opts: ["Augmenter la tension d'alimentation", "Limiter l'intensité du courant pour ne pas détruire la LED", "Redresser le courant alternatif", "Amplifier le signal audio"], correct: 1, exp: "Sans résistance de limitation, le courant excessif détruirait instantanément la jonction de la LED." },
        { type: "vrai_faux", title: "Résistances en série", q: "Deux résistances R1 et R2 montées en série ont une résistance équivalente Réq = R1 + R2.", correct: true, exp: "Vrai : en série les résistances s'additionnent ; en parallèle, ce sont les inverses (1/Réq = 1/R1 + 1/R2)." },
        { type: "texte_a_choix", title: "Mesures électriques", q: "Complète les règles de branchement des appareils de mesure.", textWithBlanks: "Un voltmètre se branche toujours en ___ du composant étudié, tandis qu'un ampèremètre se branche toujours en ___.", choices: [["dérivation (parallèle)", "série", "court-circuit"], ["série", "dérivation (parallèle)", "boucle ouverte"]], blanks: [["dérivation (parallèle)"], ["série"]], exp: "Voltmètre en parallèle (mesure de tension) ; ampèremètre en série (mesure d'intensité)." },
        { type: "drag_and_drop", title: "Composants électroniques", q: "Associe chaque composant à son unité ou sa fonction.", items: ["Condensateur", "Transistor MOSFET", "Oscilloscope"], targets: ["Stocke de l'énergie électrique (Farad)", "Interrupteur commandé en tension", "Visualise l'évolution d'une tension dans le temps"], pairs: { "Condensateur": "Stocke de l'énergie électrique (Farad)", "Transistor MOSFET": "Interrupteur commandé en tension", "Oscilloscope": "Visualise l'évolution d'une tension dans le temps" }, exp: "Des bases incontournables en électronique et systèmes embarqués (CIEL / STI2D)." },
    ]},
    { id: "stss", name: "STSS (Santé & Social)", icon: "🩺", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale"], allowedFilieres: ["st2s", "bac_pro_assp"], island: "Image/ile/stss.svg", lessons: [
        { title: "Définition de la santé (OMS)", q: "Selon l'OMS (1946), la santé est un état de complet bien-être :", opts: ["uniquement physique", "physique, mental et social", "financier et sportif", "biologique seulement"], correct: 1, exp: "L'OMS définit la santé comme un bien-être physique, mental et social, et non seulement l'absence de maladie." },
        { title: "Niveaux de prévention", q: "La vaccination vise à éviter l'apparition d'une maladie : de quel niveau de prévention s'agit-il ?", opts: ["Prévention primaire", "Prévention secondaire", "Prévention tertiaire", "Réadaptation"], correct: 0, exp: "La prévention primaire agit avant l'apparition de la maladie (vaccination, hygiène)." },
        { type: "vrai_faux", title: "Sécurité sociale", q: "En France, la Sécurité sociale a été créée par les ordonnances de 1945 selon le principe de solidarité nationale.", correct: true, exp: "Vrai : créée en octobre 1945 pour protéger contre les grands risques sociaux." },
        { type: "texte_a_choix", title: "Indicateurs démographiques", q: "Complète les notions d'épidémiologie.", textWithBlanks: "L'___ mesure le nombre de nouveaux cas d'une maladie sur une période donnée, tandis que la ___ mesure le nombre total de cas présents à un instant donné.", choices: [["incidence", "prévalence", "mortalité"], ["prévalence", "incidence", "natalité"]], blanks: [["incidence"], ["prévalence"]], exp: "Incidence = nouveaux cas sur une période ; Prévalence = total des cas existants." },
        { type: "drag_and_drop", title: "Acteurs de santé publique", q: "Associe chaque organisme à sa mission.", items: ["ARS", "PMI", "HAS"], targets: ["Pilote la politique de santé en région", "Protection maternelle et infantile", "Évalue les soins et publie des recommandations médicales"], pairs: { "ARS": "Pilote la politique de santé en région", "PMI": "Protection maternelle et infantile", "HAS": "Évalue les soins et publie des recommandations médicales" }, exp: "Ces acteurs structurent le système de santé et la protection sociale en ST2S." },
    ]},
    { id: "biotech", name: "Biotechnologies & Labo", icon: "🧫", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale"], allowedFilieres: ["stl", "st2s", "sthr", "stav", "sciences_spe", "bac_pro_assp"], island: "Image/ile/biotech.svg", lessons: [
        { title: "Coloration de Gram", q: "Après une coloration de Gram, quelle couleur prennent les bactéries Gram positives (Gram+) ?", opts: ["Rose / rouge", "Violette", "Verte fluorescente", "Incolore"], correct: 1, exp: "La paroi épaisse de peptidoglycane des Gram+ retient le violet de gentiane." },
        { title: "Amplification ADN (PCR)", q: "Quel est l'objectif principal de la technique PCR en biologie moléculaire ?", opts: ["Détruire l'ADN", "Amplifier en millions de copies une séquence précise d'ADN", "Mesurer le pH d'un tampon", "Colorer une coupe de tissu"], correct: 1, exp: "La PCR (Polymerase Chain Reaction) multiplie exponentiellement (2ⁿ) un fragment d'ADN cible." },
        { type: "vrai_faux", title: "Stérilisation à l'autoclave", q: "Un autoclave stérilise les milieux de culture par vapeur d'eau saturée sous pression à 121 °C.", correct: true, exp: "Vrai : 121 °C sous 1 bar de surpression détruit bactéries, virus et spores." },
        { type: "texte_a_choix", title: "Antisepsie et Désinfection", q: "Distingue l'usage des produits d'hygiène.", textWithBlanks: "Un ___ s'applique sur les tissus vivants (peau), tandis qu'un ___ s'applique sur les surfaces inertes (paillasse).", choices: [["antiseptique", "désinfectant", "solvant"], ["désinfectant", "antiseptique", "réactif"]], blanks: [["antiseptique"], ["désinfectant"]], exp: "Règle d'or en microbiologie STL et soins ASSP." },
        { type: "drag_and_drop", title: "Outils de laboratoire", q: "Associe chaque appareil de labo à son rôle.", items: ["Spectrophotomètre", "Micropipette", "Autoclave"], targets: ["Mesure l'absorbance (Beer-Lambert)", "Prélève des microvolumes (µL)", "Stérilise à la vapeur sous pression"], pairs: { "Spectrophotomètre": "Mesure l'absorbance (Beer-Lambert)", "Micropipette": "Prélève des microvolumes (µL)", "Autoclave": "Stérilise à la vapeur sous pression" }, exp: "Ces appareils sont essentiels en travaux pratiques de Biotechnologies." },
    ]},
    { id: "design", name: "Design & Arts Appliqués", icon: "🎨", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale"], allowedFilieres: ["std2a", "s2tmd"], island: "Image/ile/design.svg", lessons: [
        { title: "Le Bauhaus (1919)", q: "Quelle école fondée par Walter Gropius a posé les bases du design industriel moderne ?", opts: ["Le Bauhaus", "Le Baroque", "L'Impressionnisme", "Le Surréalisme"], correct: 0, exp: "Le Bauhaus relie création artistique, fonctionnalité et production industrielle." },
        { title: "Synthèse d'impression", q: "Quel mode colorimétrique à 4 encres utilise-t-on pour imprimer une affiche ou un magazine ?", opts: ["RVB", "CMJN", "ASCII", "MP4"], correct: 1, exp: "CMJN (Cyan, Magenta, Jaune, Noir) est le standard d'imprimerie (synthèse soustractive)." },
        { type: "vrai_faux", title: "Image vectorielle", q: "Un logo conçu en format vectoriel (SVG) peut être agrandi à l'échelle d'un panneau publicitaire sans pixelliser.", correct: true, exp: "Vrai : le vectoriel utilise des courbes mathématiques (Bézier) indépendantes de la résolution." },
        { type: "texte_a_choix", title: "Typographie", q: "Complète les deux grandes familles typographiques.", textWithBlanks: "Une police ___ possède des empattements (ex : Garamond), tandis qu'une police ___ n'en possède pas (ex : Helvetica).", choices: [["Serif", "Sans-Serif", "Bitmap"], ["Sans-Serif", "Serif", "CMJN"]], blanks: [["Serif"], ["Sans-Serif"]], exp: "Les polices Sans-Serif (linéales) offrent une excellente lisibilité sur écrans et signalétiques." },
        { type: "drag_and_drop", title: "Pôles du design", q: "Associe chaque domaine du design à un exemple concret.", items: ["Design d'espace", "Design graphique", "Design produit"], targets: ["Aménagement d'un musée", "Identité visuelle & logo", "Fauteuil ergonomique"], pairs: { "Design d'espace": "Aménagement d'un musée", "Design graphique": "Identité visuelle & logo", "Design produit": "Fauteuil ergonomique" }, exp: "Les 4 pôles STD2A : produit, espace, graphique et mode/textile." },
    ]},
    { id: "hotellerie", name: "Hôtellerie & Gastronomie", icon: "🍽️", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale"], allowedFilieres: ["sthr"], island: "Image/ile/hotellerie.svg", lessons: [
        { title: "Démarche HACCP", q: "Quel est l'objectif de la méthode HACCP en cuisine professionnelle ?", opts: ["Maîtriser la sécurité sanitaire des aliments", "Décorer les chambres d'hôtel", "Calculer les pourboires", "Choisir la musique de salle"], correct: 0, exp: "HACCP identifie les points critiques (températures, hygiène, traçabilité) pour prévenir les contaminations." },
        { title: "Liaison chaude", q: "Quelle est la température minimale réglementaire de maintien en liaison chaude avant service ?", opts: ["+20 °C", "+40 °C", "+63 °C", "+100 °C"], correct: 2, exp: "En dessous de +63 °C (et au-dessus de +10 °C), les bactéries se multiplient rapidement." },
        { type: "vrai_faux", title: "Réaction de Maillard", q: "La réaction de Maillard est responsable du brunissement et des arômes grillés d'une viande saisie ou d'une croûte de pain.", correct: true, exp: "Vrai : elle se produit à haute température entre sucres réducteurs et acides aminés." },
        { type: "texte_a_choix", title: "Service en salle", q: "Complète les règles classiques du service à table.", textWithBlanks: "En service à l'assiette, on sert le client par la ___, tandis que le pain et le service au plat se présentent par la ___.", choices: [["droite", "gauche", "cuisine"], ["gauche", "droite", "réserve"]], blanks: [["droite"], ["gauche"]], exp: "Règle protocolaire de service en restauration française." },
        { type: "drag_and_drop", title: "Indicateurs hôteliers", q: "Associe chaque terme STHR à sa définition.", items: ["RevPAR", "Taux d'occupation", "Marche en avant"], targets: ["CA hébergement par chambre disponible", "Pourcentage de chambres vendues", "Séparation stricte circuits propre et sale"], pairs: { "RevPAR": "CA hébergement par chambre disponible", "Taux d'occupation": "Pourcentage de chambres vendues", "Marche en avant": "Séparation stricte circuits propre et sale" }, exp: "Des repères incontournables en gestion hôtelière et sciences culinaires." },
    ]},
    { id: "agronomie", name: "Agronomie & Écologie", icon: "🌱", band: "lycee", allowedNiveaux: ["1ere", "terminale"], allowedFilieres: ["stav"], island: "Image/ile/agronomie.svg", lessons: [
        { title: "Éléments NPK", q: "Quels sont les trois éléments nutritifs majeurs (NPK) indispensables aux plantes ?", opts: ["Azote, Phosphore, Potassium", "Nickel, Plomb, Krypton", "Or, Fer, Zinc", "Sodium, Chlore, Soufre"], correct: 0, exp: "N (azote), P (phosphore) et K (potassium) assurent croissance, enracinement et floraison." },
        { title: "Légumineuses et azote", q: "Pourquoi introduit-on des légumineuses (trèfle, luzerne, pois) dans une rotation agricole ?", opts: ["Elles fixent l'azote de l'air grâce à une symbiose racinaire", "Elles stérilisent le sol", "Elles empêchent la pluie de tomber", "Elles produisent du pétrole"], correct: 0, exp: "Les bactéries Rhizobium dans leurs nodosités enrichissent naturellement le sol en azote." },
        { type: "vrai_faux", title: "Conversion en hectares", q: "Un hectare (1 ha) correspond exactement à 10 000 m² (un carré de 100 m × 100 m).", correct: true, exp: "Vrai : 1 ha = 100 ares = 10 000 m²." },
        { type: "texte_a_choix", title: "Agroécologie", q: "Complète les démarches durables du programme STAV.", textWithBlanks: "La ___ utilise des insectes auxiliaires contre les ravageurs, et l'___ associe arbres et cultures sur une même parcelle.", choices: [["lutte biologique", "monoculture", "déforestation"], ["agroforesterie", "hydroponie", "urbanisation"]], blanks: [["lutte biologique"], ["agroforesterie"]], exp: "L'agroécologie s'appuie sur les services rendus par les écosystèmes." },
        { type: "drag_and_drop", title: "Fertilité des sols", q: "Associe chaque notion agronomique à son rôle.", items: ["Complexe argilo-humique", "Haie bocagère", "CIPAN"], targets: ["Retient l'eau et les sels minéraux du sol", "Brise-vent et corridor écologique", "Couvert végétal piégeant les nitrates en hiver"], pairs: { "Complexe argilo-humique": "Retient l'eau et les sels minéraux du sol", "Haie bocagère": "Brise-vent et corridor écologique", "CIPAN": "Couvert végétal piégeant les nitrates en hiver" }, exp: "Pédologie et biodiversité sont au cœur de la filière STAV." },
    ]},
    { id: "spectacle", name: "Arts de la Scène & Culture", icon: "🎭", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale"], allowedFilieres: ["s2tmd", "std2a", "hlp_llce"], island: "Image/ile/spectacle.svg", lessons: [
        { title: "Catharsis antique", q: "Selon Aristote, comment appelle-t-on la purgation des passions vécue par le spectateur de tragédie ?", opts: ["La catharsis", "La didascalie", "La pantomime", "L'ellipse"], correct: 0, exp: "Dans La Poétique, la tragédie suscite terreur et pitié pour opérer la catharsis." },
        { title: "Côté cour / Côté jardin", q: "Au théâtre, vu depuis la salle (le public), quel côté est le « côté cour » ?", opts: ["La droite", "La gauche", "Le balcon supérieur", "La fosse d'orchestre"], correct: 0, exp: "Repère historique (Tuileries) : Jardin = Gauche, Cour = Droite (vus du public)." },
        { type: "vrai_faux", title: "Les didascalies", q: "Dans une pièce de théâtre, les didascalies sont les indications scéniques destinées à la mise en scène et ne sont pas dites par les acteurs.", correct: true, exp: "Vrai : elles précisent déplacements, intonations, costumes et décors." },
        { type: "texte_a_choix", title: "Théorie musicale", q: "Complète les bases du solfège.", textWithBlanks: "Un ___ hausse une note d'un demi-ton, tandis qu'un ___ l'abaisse d'un demi-ton.", choices: [["dièse (♯)", "bémol (♭)", "soupir"], ["bémol (♭)", "dièse (♯)", "point d'orgue"]], blanks: [["dièse (♯)"], ["bémol (♭)"]], exp: "Le bécarre (♮) annule ensuite l'altération." },
        { type: "drag_and_drop", title: "Figures de la scène", q: "Associe chaque créateur majeur à son art.", items: ["Molière", "Pina Bausch", "Igor Stravinsky"], targets: ["Comédie française du XVIIe siècle", "Tanztheater (danse contemporaine)", "Musique du Sacre du printemps"], pairs: { "Molière": "Comédie française du XVIIe siècle", "Pina Bausch": "Tanztheater (danse contemporaine)", "Igor Stravinsky": "Musique du Sacre du printemps" }, exp: "Théâtre, Danse et Musique dialoguent dans la filière S2TMD." },
    ]},
    { id: "hlp", name: "Humanités & Littérature (HLP)", icon: "📖", band: "lycee", allowedNiveaux: ["1ere", "terminale"], allowedFilieres: ["hlp_llce", "generale", "s2tmd", "std2a"], island: "Image/ile/hlp.svg", lessons: [
        { title: "Rhétorique d'Aristote", q: "Quels sont les trois piliers de la persuasion selon Aristote ?", opts: ["Éthos, Pathos, Logos", "Sujet, Verbe, Complément", "Acte, Scène, Prologue", "Thèse, Somme, Calcul"], correct: 0, exp: "Éthos (crédibilité de l'orateur), Pathos (émotions), Logos (raisonnement logique)." },
        { title: "Humanisme de Montaigne", q: "Quelle célèbre devise résume le doute critique de Michel de Montaigne dans les Essais ?", opts: ["Que sais-je ?", "Je pense donc je suis", "Alea jacta est", "Veni, vidi, vici"], correct: 0, exp: "Montaigne fait graver « Que sais-je ? » sur sa médaille en 1576." },
        { type: "vrai_faux", title: "Maïeutique socratique", q: "La maïeutique de Socrate consiste à questionner son interlocuteur pour l'aider à « accoucher » lui-même de la vérité.", correct: true, exp: "Vrai : Socrate comparait sa méthode philosophique au métier de sage-femme de sa mère." },
        { type: "texte_a_choix", title: "Banalité du mal & Lumières", q: "Complète ces repères majeurs du programme HLP.", textWithBlanks: "La philosophe ___ a forgé le concept de « banalité du mal », tandis que ___ critique les préjugés parisiens dans Les Lettres persanes.", choices: [["Hannah Arendt", "Olympe de Gouges", "George Sand"], ["Montesquieu", "Rabelais", "Baudelaire"]], blanks: [["Hannah Arendt"], ["Montesquieu"]], exp: "Deux auteurs incontournables d'HLP 1ère et Terminale." },
        { type: "drag_and_drop", title: "Œuvres clés HLP", q: "Associe chaque œuvre à son auteur.", items: ["Les Confessions", "Si c'est un homme", "1984"], targets: ["Jean-Jacques Rousseau", "Primo Levi", "George Orwell"], pairs: { "Les Confessions": "Jean-Jacques Rousseau", "Si c'est un homme": "Primo Levi", "1984": "George Orwell" }, exp: "Autobiographie, témoignage historique et dystopie sur le langage." },
    ]},
    { id: "dev_bdd", name: "Développement & BDD", icon: "🖥️", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale", "bts1", "bts2"], allowedFilieres: ["bts_sio", "nsi_spe", "ciel", "stmg", "bts_cg"], island: "Image/ile/dev_bdd.svg", lessons: [
        { title: "Modélisation Merise", q: "Dans la méthode Merise (BTS SIO), quel modèle décrit les entités, associations et cardinalités avant le passage en tables ?", opts: ["Le MCD (Modèle Conceptuel de Données)", "Le TCP/IP", "Le CSS Grid", "Le BIOS"], correct: 0, exp: "MCD → MLD (Modèle Logique) → MPD (script SQL de création des tables)." },
        { title: "Intégrité référentielle SQL", q: "Quelle contrainte SQL garantit qu'une valeur d'une table correspond bien à une clé primaire d'une autre table ?", opts: ["FOREIGN KEY", "ORDER BY", "DISTINCT", "GROUP BY"], correct: 0, exp: "La clé étrangère (FOREIGN KEY) maintient la cohérence relationnelle entre tables." },
        { type: "vrai_faux", title: "Transactions ACID", q: "En SQL, la propriété Atomicité d'une transaction garantit que toutes les opérations réussissent ensemble ou sont toutes annulées (ROLLBACK).", correct: true, exp: "Vrai : ACID = Atomicité, Cohérence, Isolation, Durabilité." },
        { type: "texte_a_choix", title: "Architecture MVC & HTTP", q: "Complète ces standards de développement BTS SIO.", textWithBlanks: "En architecture MVC, le ___ gère les données et règles métier ; sur une API REST, le code HTTP ___ indique une ressource introuvable.", choices: [["Modèle", "Navigateur", "Style CSS"], ["404", "200", "201"]], blanks: [["Modèle"], ["404"]], exp: "MVC sépare les responsabilités ; 200 = OK, 201 = Créé, 404 = Introuvable." },
        { type: "drag_and_drop", title: "Git & Qualité logicielle", q: "Associe chaque outil ou commande à sa fonction.", items: ["git commit", "Test unitaire", "Docker"], targets: ["Enregistre un instantané dans l'historique local", "Vérifie automatiquement une fonction isolée", "Empaquette l'app et ses dépendances en conteneur"], pairs: { "git commit": "Enregistre un instantané dans l'historique local", "Test unitaire": "Vérifie automatiquement une fonction isolée", "Docker": "Empaquette l'app et ses dépendances en conteneur" }, exp: "Les fondamentaux du développeur moderne en BTS SIO SLAM." },
    ]},
    { id: "commerce", name: "Relation Client & Commerce", icon: "🛒", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale", "bts1", "bts2"], allowedFilieres: ["bts_mco", "stmg", "sthr", "bts_cg"], island: "Image/ile/commerce.svg", lessons: [
        { title: "Zone de chalandise", q: "Que désigne la « zone de chalandise » d'un magasin ?", opts: ["L'aire géographique d'où proviennent ses clients actuels et potentiels", "La réserve arrière du point de vente", "La vitrine extérieure", "Le budget publicitaire"], correct: 0, exp: "Elle s'analyse souvent par courbes isochrones (temps d'accès en minutes)." },
        { title: "Argumentation CAP", q: "En vente conseil (BTS MCO), que signifie l'acronyme de la méthode CAP ?", opts: ["Caractéristique, Avantage, Preuve", "Client, Achat, Prix", "Caisse, Accueil, Promotion", "Catalogue, Article, Panier"], correct: 0, exp: "Un argument solide relie une caractéristique technique à un avantage client étayé par une preuve." },
        { type: "vrai_faux", title: "Merchandising en rayon", q: "En linéaire, le niveau des yeux et le niveau des mains sont les zones les plus vendeuses d'un rayon.", correct: true, exp: "Vrai : ce sont les niveaux privilégiés pour les produits à forte marge ou les marques phares." },
        { type: "texte_a_choix", title: "Indicateurs commerciaux", q: "Complète les formules clés d'une unité commerciale.", textWithBlanks: "Le ___ divise le CA par le nombre de clients acheteurs, tandis que le ___ mesure le pourcentage de visiteurs qui achètent.", choices: [["panier moyen", "facing", "NPS"], ["taux de transformation", "stock de sécurité", "loyer"]], blanks: [["panier moyen"], ["taux de transformation"]], exp: "Panier moyen = CA / Acheteurs ; Taux de transfo = (Acheteurs / Visiteurs) × 100." },
        { type: "drag_and_drop", title: "Techniques commerciales", q: "Associe chaque technique BTS MCO à son principe.", items: ["Cross-selling", "Up-selling", "Click & Collect"], targets: ["Proposer un article complémentaire", "Proposer un modèle de gamme supérieure", "Commander en ligne et retirer en magasin"], pairs: { "Cross-selling": "Proposer un article complémentaire", "Up-selling": "Proposer un modèle de gamme supérieure", "Click & Collect": "Commander en ligne et retirer en magasin" }, exp: "Des leviers clés de performance omnicanale en BTS MCO." },
    ]},
    { id: "comptabilite", name: "Comptabilité & Finance", icon: "🧮", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale", "bts1", "bts2"], allowedFilieres: ["bts_cg", "stmg", "bts_mco", "sthr"], island: "Image/ile/comptabilite.svg", lessons: [
        { title: "Principe de la partie double", q: "Quelle égalité fondamentale doit vérifier CHAQUE écriture comptable ?", opts: ["Total Débit = Total Crédit", "Total Débit = 2 × Total Crédit", "TVA = Chiffre d'affaires", "Charges = Capital social"], correct: 0, exp: "La partie double impose que chaque emploi (débit) corresponde à une ressource égale (crédit)." },
        { title: "Classes du PCG", q: "Dans le Plan Comptable Général, quels comptes enregistrent les Charges et les Produits ?", opts: ["Classe 6 (Charges) et Classe 7 (Produits)", "Classe 1 et Classe 2", "Classe 4 et Classe 5", "Classe 8 et Classe 9"], correct: 0, exp: "Classes 1 à 5 = Bilan ; Classes 6 (Charges) et 7 (Produits) = Compte de résultat." },
        { type: "vrai_faux", title: "Équilibre du bilan", q: "Dans un bilan comptable, le Total de l'Actif est toujours strictement égal au Total du Passif.", correct: true, exp: "Vrai : le résultat net (bénéfice ou perte) au passif assure l'équilibre exact Actif = Passif." },
        { type: "texte_a_choix", title: "Comptes de tiers et banque", q: "Identifie les numéros de comptes clés du PCG.", textWithBlanks: "Le compte ___ enregistre les créances Clients, le compte ___ les dettes Fournisseurs et le compte ___ la Banque.", choices: [["411", "707", "101"], ["401", "512", "606"], ["512", "411", "218"]], blanks: [["411"], ["401"], ["512"]], exp: "411 Clients, 401 Fournisseurs, 512 Banques : les numéros les plus utilisés en BTS CG." },
        { type: "drag_and_drop", title: "Notions comptables BTS CG", q: "Associe chaque notion à sa définition.", items: ["TVA à décaisser", "Amortissement linéaire", "Rapprochement bancaire"], targets: ["TVA collectée moins TVA déductible", "Répartition constante du coût d'un bien sur sa durée", "Vérification entre compte 512 et relevé de banque"], pairs: { "TVA à décaisser": "TVA collectée moins TVA déductible", "Amortissement linéaire": "Répartition constante du coût d'un bien sur sa durée", "Rapprochement bancaire": "Vérification entre compte 512 et relevé de banque" }, exp: "Des fondamentaux de comptabilité générale et fiscale." },
    ]},
    { id: "electrotech", name: "Électrotechnique & Énergie", icon: "⚡", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale"], allowedFilieres: ["bac_pro_melec", "sti2d"], island: "Image/ile/electrotech.svg", lessons: [
        { title: "Norme NF C 15-100", q: "Quelle norme française encadre les installations électriques basse tension dans les bâtiments ?", opts: ["NF C 15-100", "ISO 216", "HTTP/3", "NF Z 00-100"], correct: 0, exp: "La norme NF C 15-100 fixe les règles de sécurité, protections et sections de câbles." },
        { title: "Protection différentielle 30 mA", q: "Que protège prioritairement un interrupteur différentiel 30 mA dans un tableau électrique ?", opts: ["Les personnes contre l'électrocution lors d'une fuite de courant à la terre", "Uniquement les ampoules LED", "La vitesse du Wi-Fi", "La pression d'eau chaude"], correct: 0, exp: "Il détecte un déséquilibre phase/neutre > 30 mA et coupe quasi instantanément le circuit." },
        { type: "vrai_faux", title: "Code couleur normalisé", q: "En installation électrique NF C 15-100, le conducteur bleu clair est réservé au Neutre et le vert/jaune à la Terre (PE).", correct: true, exp: "Vrai : le respect strict du code couleur est vital pour la sécurité des intervenants." },
        { type: "texte_a_choix", title: "Réseau triphasé européen", q: "Complète les tensions standard en basse tension.", textWithBlanks: "Sur un réseau européen 50 Hz, la tension simple (phase-neutre) vaut ___ V et la tension composée (entre deux phases) vaut ___ V.", choices: [["230", "12", "110"], ["400", "230", "1000"]], blanks: [["230"], ["400"]], exp: "En triphasé équilibré : U = V × √3 = 230 × 1,732 ≈ 400 V." },
        { type: "drag_and_drop", title: "Appareillage électrique", q: "Associe chaque organe électrique à sa fonction.", items: ["Disjoncteur magnétothermique", "VAT", "Contacteur"], targets: ["Protège la ligne contre surcharges et courts-circuits", "Vérifie l'absence de tension lors d'une consignation", "Commande un circuit de puissance à distance"], pairs: { "Disjoncteur magnétothermique": "Protège la ligne contre surcharges et courts-circuits", "VAT": "Vérifie l'absence de tension lors d'une consignation", "Contacteur": "Commande un circuit de puissance à distance" }, exp: "Des compétences clés du technicien Bac Pro MELEC." },
    ]},
    { id: "biopathologie", name: "Biologie & Physiopathologie", icon: "🫀", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale"], allowedFilieres: ["st2s", "bac_pro_assp", "stl", "sciences_spe"], island: "Image/ile/biopathologie.svg", lessons: [
        { title: "Circulation systémique", q: "Quelle cavité cardiaque propulse le sang oxygéné dans l'aorte vers l'ensemble des organes ?", opts: ["Le ventricule gauche", "L'oreillette droite", "Le ventricule droit", "La veine pulmonaire"], correct: 0, exp: "Le ventricule gauche éjecte le sang riche en O₂ dans l'artère aorte (grande circulation)." },
        { title: "Imagerie médicale non irradiante", q: "Quelle technique d'imagerie médicale utilise un champ magnétique et des ondes radio sans rayons X ?", opts: ["L'IRM", "Le scanner (TDM)", "La radiographie", "La scintigraphie"], correct: 0, exp: "L'IRM (Imagerie par Résonance Magnétique) et l'échographie n'utilisent aucun rayonnement ionisant." },
        { type: "vrai_faux", title: "Échanges gazeux pulmonaires", q: "Les échanges gazeux respiratoires entre l'air et le sang s'effectuent au niveau de la paroi des alvéoles pulmonaires.", correct: true, exp: "Vrai : l'O₂ diffuse de l'alvéole vers le capillaire sanguin et le CO₂ en sens inverse." },
        { type: "texte_a_choix", title: "Terminologie médicale", q: "Complète le sens des suffixes médicaux en BPH.", textWithBlanks: "Le suffixe ___ désigne une inflammation (ex : bronchite), tandis que le terme ___ désigne une accélération du rythme cardiaque.", choices: [["-ite", "-ectomie", "-scopie"], ["tachycardie", "bradycardie", "hypoxie"]], blanks: [["-ite"], ["tachycardie"]], exp: "-ite = inflammation ; tachycardie = FC > 100 bpm au repos." },
        { type: "drag_and_drop", title: "Fonctions des organes", q: "Associe chaque organe ou unité fonctionnelle à son rôle physiologique.", items: ["Néphron (Rein)", "Pancréas endocrine", "Hémoglobine (Hématie)"], targets: ["Filtre le sang pour produire l'urine", "Sécrète l'insuline et le glucagon (glycémie)", "Fixe et transporte le dioxygène dans le sang"], pairs: { "Néphron (Rein)": "Filtre le sang pour produire l'urine", "Pancréas endocrine": "Sécrète l'insuline et le glucagon (glycémie)", "Hémoglobine (Hématie)": "Fixe et transporte le dioxygène dans le sang" }, exp: "Des repères fondamentaux de Biologie et Physiopathologie Humaines (ST2S / ASSP)." },
    ]},
    { id: "spcl", name: "Sciences & Chimie de Labo", icon: "⚗️", band: "lycee", allowedNiveaux: ["1ere", "terminale"], allowedFilieres: ["stl", "sciences_spe", "st2s", "stav", "sti2d"], island: "Image/ile/spcl.svg", lessons: [
        { title: "Titrage à l'équivalence", q: "Que se passe-t-il exactement à l'équivalence d'un titrage chimique au laboratoire ?", opts: ["Les réactifs titré et titrant ont été introduits dans les proportions stœchiométriques", "Le pH vaut toujours 0", "Le solvant s'évapore totalement", "La réaction s'inverse"], correct: 0, exp: "À l'équivalence, les deux réactifs sont tous deux limitants (changement de réactif limitant)." },
        { title: "Chromatographie (CCM)", q: "En CCM, le rapport frontal Rf = d / D d'une espèce chimique est toujours compris entre :", opts: ["0 et 1", "1 et 10", "−5 et +5", "10 et 100"], correct: 0, exp: "La distance d parcourue par la tache est toujours inférieure ou égale à celle du front de l'éluant D." },
        { type: "vrai_faux", title: "Sécurité des acides", q: "Pour diluer un acide concentré en sécurité, on verse toujours lentement l'acide dans l'eau et jamais l'eau dans l'acide.", correct: true, exp: "Vrai : la dilution est très exothermique ; verser l'eau dans l'acide provoquerait des projections." },
        { type: "texte_a_choix", title: "Verrerie de précision", q: "Sélectionne la verrerie adaptée à chaque opération.", textWithBlanks: "On utilise une ___ pour prélever un volume précis de solution mère, et une ___ pour préparer le volume exact de la solution diluée.", choices: [["pipette jaugée", "éprouvette", "ampoule"], ["fiole jaugée", "coupelle", "spatule"]], blanks: [["pipette jaugée"], ["fiole jaugée"]], exp: "La pipette jaugée prélève et la fiole jaugée ajuste au trait de jauge." },
        { type: "drag_and_drop", title: "Techniques de laboratoire SPCL", q: "Associe chaque technique à son objectif.", items: ["Chauffage à reflux", "Distillation fractionnée", "Spectrophotométrie"], targets: ["Chauffer une synthèse sans perte de matière par évaporation", "Séparer des liquides miscibles selon leur température d'ébullition", "Doser une espèce colorée grâce à son absorbance (Beer-Lambert)"], pairs: { "Chauffage à reflux": "Chauffer une synthèse sans perte de matière par évaporation", "Distillation fractionnée": "Séparer des liquides miscibles selon leur température d'ébullition", "Spectrophotométrie": "Doser une espèce colorée grâce à son absorbance (Beer-Lambert)" }, exp: "Trois piliers expérimentaux de la spécialité SPCL en STL." },
    ]},
    { id: "rh_comm", name: "RH & Communication", icon: "🤝", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale", "bts1", "bts2"], allowedFilieres: ["stmg", "bts_mco", "bts_cg", "sthr", "bts_sio"], island: "Image/ile/rh_comm.svg", lessons: [
        { title: "Motivation selon Herzberg", q: "Selon la théorie bi-factorielle de Herzberg, quels éléments constituent les vrais moteurs de la motivation au travail ?", opts: ["La reconnaissance, l'autonomie, l'intérêt du travail et les responsabilités", "La surveillance vidéo permanente", "L'absence totale de communication", "La suppression des formations"], correct: 0, exp: "Herzberg distingue les facteurs d'hygiène (conditions, salaire de base) et les facteurs moteurs." },
        { title: "Dialogue social (CSE)", q: "Quelle instance unique représente les salariés dans les entreprises d'au moins 11 salariés ?", opts: ["Le CSE (Comité Social et Économique)", "Le Tribunal de commerce", "La BCE", "Le Conseil constitutionnel"], correct: 0, exp: "Le CSE porte les réclamations des salariés et veille à la santé, la sécurité et aux conditions de travail." },
        { type: "vrai_faux", title: "Entretien professionnel", q: "L'entretien professionnel obligatoire tous les 2 ans porte sur les perspectives d'évolution et de formation du salarié.", correct: true, exp: "Vrai : il se distingue de l'entretien annuel d'évaluation des objectifs." },
        { type: "texte_a_choix", title: "Recrutement & Compétences", q: "Complète les notions clés de GRH.", textWithBlanks: "Les ___ désignent les savoir-faire techniques mesurables, tandis que les ___ désignent les compétences relationnelles et comportementales.", choices: [["hard skills", "soft skills", "turn-over"], ["soft skills", "hard skills", "bilans"]], blanks: [["hard skills"], ["soft skills"]], exp: "Un recrutement équilibré évalue à la fois hard skills (métier) et soft skills (savoir-être)." },
        { type: "drag_and_drop", title: "Outils et démarches RH", q: "Associe chaque concept RH à sa définition.", items: ["GEPP (ex-GPEC)", "QVCT", "Médiation"], targets: ["Anticiper l'évolution des emplois et des compétences", "Améliorer le bien-être et les conditions de travail", "Résoudre un conflit avec l'aide d'un tiers neutre"], pairs: { "GEPP (ex-GPEC)": "Anticiper l'évolution des emplois et des compétences", "QVCT": "Améliorer le bien-être et les conditions de travail", "Médiation": "Résoudre un conflit avec l'aide d'un tiers neutre" }, exp: "Des notions phares de la spécialité RHC en Terminale STMG et BTS." },
    ]},
    { id: "architecture_habitat", name: "Architecture & Habitat Durable", icon: "🏗️", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale"], allowedFilieres: ["sti2d", "std2a", "bac_pro_melec", "stav", "sciences_spe"], island: "Image/ile/architecture_habitat.svg", lessons: [
        { title: "Réglementation RE2020", q: "Quel est l'apport majeur de la réglementation environnementale RE2020 dans la construction neuve ?", opts: ["Réduire l'empreinte carbone sur tout le cycle de vie, renforcer la sobriété énergétique et le confort d'été", "Interdire les isolants thermiques", "Obliger à installer des chaudières au fioul", "Supprimer la ventilation"], correct: 0, exp: "La RE2020 favorise les matériaux biosourcés et les énergies décarbonées." },
        { title: "Béton armé", q: "Pourquoi associe-t-on des barres d'acier au béton dans une poutre en béton armé ?", opts: ["Le béton résiste à la compression et l'acier reprend les efforts de traction", "L'acier sert uniquement à colorer le béton", "Le béton fond à 30 °C sans acier", "Pour augmenter les ponts thermiques"], correct: 0, exp: "Complémentarité mécanique : béton en compression + acier en traction." },
        { type: "vrai_faux", title: "Conception bioclimatique", q: "Dans l'hémisphère Nord, orienter les pièces de vie au Sud permet de capter gratuitement les apports solaires en hiver.", correct: true, exp: "Vrai : le soleil bas d'hiver pénètre au Sud, tandis qu'une casquette solaire protège du soleil haut d'été." },
        { type: "texte_a_choix", title: "Maquette numérique & Isolation", q: "Complète les termes d'ingénierie du bâtiment.", textWithBlanks: "Le ___ désigne la maquette numérique 3D partagée d'un ouvrage, et l'___ enveloppe le bâtiment par l'extérieur pour supprimer les ponts thermiques.", choices: [["BIM", "PVC", "DNS"], ["ITE", "ITI", "VMC"]], blanks: [["BIM"], ["ITE"]], exp: "BIM = Building Information Modeling ; ITE = Isolation Thermique par l'Extérieur." },
        { type: "drag_and_drop", title: "Équipements & Structure de l'habitat", q: "Associe chaque élément constructif à sa fonction.", items: ["Fondations", "VMC double flux", "Pompe à chaleur (PAC)"], targets: ["Transmettre les charges du bâtiment au sol porteur", "Renouveler l'air en récupérant la chaleur de l'air extrait", "Capter les calories extérieures pour chauffer avec un COP > 3"], pairs: { "Fondations": "Transmettre les charges du bâtiment au sol porteur", "VMC double flux": "Renouveler l'air en récupérant la chaleur de l'air extrait", "Pompe à chaleur (PAC)": "Capter les calories extérieures pour chauffer avec un COP > 3" }, exp: "L'alliance de la structure, de la thermique et des équipements en STI2D AC, STD2A et MELEC." },
    ]},
    { id: "llce", name: "Langues & Cultures (LLCE)", icon: "🌍", band: "lycee", allowedNiveaux: ["1ere", "terminale"], allowedFilieres: ["hlp_llce", "generale", "s2tmd", "std2a", "sthr"], island: "Image/ile/llce.svg", lessons: [
        { title: "Théâtre élisabéthain", q: "Quel dramaturge anglais est l'auteur de « Hamlet », « Macbeth » et « Romeo and Juliet » ?", opts: ["William Shakespeare", "Charles Dickens", "George Orwell", "Oscar Wilde"], correct: 0, exp: "William Shakespeare (1564-1616) est la figure majeure du théâtre élisabéthain (Globe Theatre)." },
        { title: "Siècle d'Or espagnol", q: "Quel roman de Miguel de Cervantes (1605) met en scène un chevalier idéaliste et son écuyer Sancho Panza ?", opts: ["Don Quijote de la Mancha", "Cien años de soledad", "La casa de Bernarda Alba", "Ficciones"], correct: 0, exp: "Don Quichotte est considéré comme le premier grand roman moderne européen." },
        { type: "vrai_faux", title: "Dystopie d'Orwell", q: "Dans le roman « 1984 » de George Orwell, « Big Brother » incarne la surveillance totalitaire et la manipulation du langage.", correct: true, exp: "Vrai : publié en 1949, 1984 forge les concepts de Big Brother, Thought Police et Newspeak." },
        { type: "texte_a_choix", title: "Réalisme magique & Droits civiques", q: "Complète ces repères culturels LLCE.", textWithBlanks: "L'écrivain colombien ___ a popularisé le réalisme magique, tandis que ___ a prononcé le discours « I Have a Dream » en 1963.", choices: [["Gabriel García Márquez", "Francisco de Goya", "Pedro Almodóvar"], ["Martin Luther King Jr.", "Thomas Jefferson", "Ernest Hemingway"]], blanks: [["Gabriel García Márquez"], ["Martin Luther King Jr."]], exp: "Deux figures majeures des mondes hispanophone et anglophone." },
        { type: "drag_and_drop", title: "Chefs-d'œuvre internationaux", q: "Associe chaque œuvre à son auteur.", items: ["Pride and Prejudice", "Romancero gitano", "Frankenstein"], targets: ["Jane Austen", "Federico García Lorca", "Mary Shelley"], pairs: { "Pride and Prejudice": "Jane Austen", "Romancero gitano": "Federico García Lorca", "Frankenstein": "Mary Shelley" }, exp: "Roman géorgien, poésie espagnole de la Génération de 27 et chef-d'œuvre gothique." },
    ]},
    { id: "pse", name: "Prévention, Santé & Environnement", icon: "🌱", band: "lycee", allowedNiveaux: ["2nde", "1ere", "terminale"], allowedFilieres: ["bac_pro_assp", "bac_pro_melec", "ciel", "sthr", "stav", "st2s", "stl"], island: "Image/ile/pse.svg", lessons: [
        { title: "Ordre d'intervention SST", q: "En secourisme au travail (SST), quelles sont les 4 actions successives face à un accident ?", opts: ["Protéger → Examiner → Faire alerter → Secourir", "Secourir → Courir → Déplacer → Attendre", "Alerter → Partir → Revenir → Observer", "Examiner → Donner à boire → Relever → Partir"], correct: 0, exp: "On commence toujours par Protéger pour éviter le sur-accident avant d'Examiner, Alerter et Secourir." },
        { title: "Évaluation des risques (DUERP)", q: "Dans quel document obligatoire l'employeur consigne-t-il l'évaluation des risques professionnels de chaque poste ?", opts: ["Le DUERP (Document Unique d'Évaluation des Risques Professionnels)", "Le bilan comptable", "Le catalogue client", "Le contrat de vente"], correct: 0, exp: "Le DUERP est obligatoire dans toute entreprise dès le 1er salarié." },
        { type: "vrai_faux", title: "Protection collective vs EPI", q: "En prévention des risques, la protection collective (carter, aspiration, garde-corps) est toujours prioritaire sur l'EPI (gants, casque).", correct: true, exp: "Vrai : la protection collective protège tous les opérateurs à la source." },
        { type: "texte_a_choix", title: "Gestes de premiers secours", q: "Choisis le geste SST adapté à l'état de la victime.", textWithBlanks: "Une victime inconsciente qui respire doit être placée en ___, tandis qu'un arrêt respiratoire impose une ___ avec pose d'un défibrillateur (DAE).", choices: [["PLS (Position Latérale de Sécurité)", "position assise", "station debout"], ["RCP (massage cardiaque)", "prise de tension", "attente passive"]], blanks: [["PLS (Position Latérale de Sécurité)"], ["RCP (massage cardiaque)"]], exp: "Inconscient qui respire = PLS ; inconscient qui ne respire pas = Alerte + RCP (30:2) + DAE." },
        { type: "drag_and_drop", title: "Prévention & Environnement", q: "Associe chaque acronyme ou seuil PSE à sa signification.", items: ["TMS", "85 dB(A)", "Triangle du feu"], targets: ["Troubles Musculo-Squelettiques (1ère maladie pro)", "Seuil d'obligation de port de protections auditives", "Combustible + Comburant (O₂) + Énergie d'activation"], pairs: { "TMS": "Troubles Musculo-Squelettiques (1ère maladie pro)", "85 dB(A)": "Seuil d'obligation de port de protections auditives", "Triangle du feu": "Combustible + Comburant (O₂) + Énergie d'activation" }, exp: "Santé au travail, sécurité incendie et prévention sont au cœur du programme PSE." },
    ]},
    { id: "snt", name: "SNT (Sciences numériques & technologie)", icon: "🌐", band: "lycee", allowedNiveaux: ["2nde"], allowedFilieres: ["generale", "sthr", "s2tmd"], island: "Image/ile/snt.svg", lessons: [
        { title: "Internet et DNS", q: "À quoi sert le DNS sur Internet ?", opts: ["Traduire un nom de domaine en adresse IP", "Mettre en forme les pages Web", "Chiffrer les photos", "Mesurer la vitesse du Wi-Fi"], correct: 0, exp: "Le DNS est l'annuaire d'Internet : il associe un nom (ex. onisep.fr) à une adresse IP." },
        { title: "Le Web", q: "Dans une page Web, quel langage décrit la structure du contenu ?", opts: ["HTML", "CSS", "NMEA", "CSV"], correct: 0, exp: "Le HTML structure (titres, paragraphes, liens) ; le CSS met en forme." },
        { type: "vrai_faux", title: "Localisation", q: "Un récepteur GPS a besoin d'au moins 4 satellites pour calculer sa position en 3D.", correct: true, exp: "Vrai : le 4e satellite corrige le décalage d'horloge du récepteur." },
        { title: "Photo numérique", q: "Une image de 4 000 × 3 000 pixels contient :", opts: ["12 millions de pixels", "7 000 pixels", "1,2 million de pixels", "120 millions de pixels"], correct: 0, exp: "4 000 × 3 000 = 12 000 000 pixels (12 Mpx)." },
    ]},
    { id: "ens_sci", name: "Enseignement scientifique", icon: "🔭", band: "lycee", allowedNiveaux: ["1ere", "terminale"], allowedFilieres: ["generale", "nsi_spe", "sciences_spe", "hlp_llce"], island: "Image/ile/ens_sci.svg", lessons: [
        { title: "Le Soleil", q: "Quelle réaction produit l'énergie du Soleil ?", opts: ["La fusion de l'hydrogène en hélium", "La combustion du charbon", "La fission de l'uranium", "La photosynthèse"], correct: 0, exp: "Au cœur du Soleil, la fusion nucléaire transforme l'hydrogène en hélium." },
        { title: "Pourcentages (épreuve anticipée)", q: "Un prix augmente de 20 % puis baisse de 20 %. Évolution globale ?", opts: ["−4 %", "0 %", "+4 %", "−20 %"], correct: 0, exp: "1,20 × 0,80 = 0,96, soit une baisse de 4 %." },
        { type: "vrai_faux", title: "La Terre", q: "L'âge de la Terre est estimé à environ 4,55 milliards d'années.", correct: true, exp: "Vrai : la datation radiométrique des météorites donne environ 4,55 milliards d'années." },
        { title: "Climat", q: "Quel est le principal gaz à effet de serre émis par les activités humaines ?", opts: ["Le CO₂", "Le dioxygène", "Le diazote", "L'argon"], correct: 0, exp: "Le CO₂ issu des combustibles fossiles est le premier contributeur au réchauffement d'origine humaine." },
    ]},
    { id: "eps", name: "EPS (Éducation physique & sportive)", icon: "🏃", band: "all", allowedNiveaux: ["6eme", "5eme", "4eme", "3eme", "2nde", "1ere", "terminale"], allowedFilieres: ["all"], island: "Image/ile/eps.svg", lessons: [
        { title: "Échauffement", q: "À quoi sert l'échauffement avant le sport ?", opts: ["Préparer le corps à l'effort et limiter les blessures", "Se fatiguer avant de commencer", "Remplacer l'hydratation", "Éviter de transpirer"], correct: 0, exp: "L'échauffement prépare progressivement cœur, muscles et articulations." },
        { title: "Handball", q: "Combien de joueurs par équipe sur le terrain au handball ?", opts: ["7", "5", "6", "11"], correct: 0, exp: "6 joueurs de champ et 1 gardien." },
        { type: "vrai_faux", title: "Hydratation", q: "Pendant un effort long, il vaut mieux attendre d'avoir très soif pour boire.", correct: false, exp: "Faux : on boit régulièrement de petites quantités, avant d'avoir soif." },
        { title: "Volley-ball", q: "Combien de touches maximum par équipe avant de renvoyer le ballon ?", opts: ["3", "1", "2", "5"], correct: 0, exp: "Réception, passe, attaque : 3 touches au maximum." },
    ]},
    { id: "lca", name: "LCA (Latin & Grec)", icon: "🏺", band: "all", allowedNiveaux: ["5eme", "4eme", "3eme", "2nde", "1ere", "terminale"], allowedFilieres: ["generale", "nsi_spe", "sciences_spe", "hlp_llce"], island: "Image/ile/lca.svg", lessons: [
        { title: "Mythologie", q: "Quel est le nom romain de Zeus ?", opts: ["Jupiter", "Mars", "Neptune", "Mercure"], correct: 0, exp: "Zeus (grec) = Jupiter (latin), roi des dieux." },
        { title: "Étymologie", q: "Que signifie la racine grecque « hippos » (hippodrome) ?", opts: ["Cheval", "Course", "Fleuve", "Grand"], correct: 0, exp: "Hippos = cheval, dromos = course." },
        { type: "vrai_faux", title: "Fondation de Rome", q: "Selon la légende, Rome a été fondée par Romulus en 753 av. J.-C.", correct: true, exp: "Vrai : c'est la date légendaire de la fondation de Rome." },
        { title: "Épopée", q: "Quel héros met dix ans à rentrer à Ithaque après la guerre de Troie ?", opts: ["Ulysse", "Achille", "Hector", "Énée"], correct: 0, exp: "Son voyage est raconté dans l'Odyssée d'Homère." },
    ]},
];

if (typeof AdminStore !== 'undefined' && AdminStore.registerDefaults) {
    AdminStore.registerDefaults(RAW_DASH_SUBJECTS);
}

// Cache mémoire des matières étendues par (niveau, filière) — évite de régénérer 43×100 leçons à chaque navigation
const _effectiveSubjectsCache = new Map();

/**
 * Retourne les matières effectives autorisées pour le niveau scolaire et la filière courants,
 * étendues jusqu'à 100 niveaux, avec les spécialités de la filière mises en avant.
 * Délègue strictement à AdminStore.isSubjectAllowedForNiveau(subject, niveau, filiere).
 */
/**
 * Questions de la table MySQL `questions_bank` (SQL-first + workflow n8n),
 * injectées par PHP dans `window.EDUQUEST_SERVER.questions` sur dashboard.php
 * et map.php (ou chargées à la demande via `api/quiz.php { action: 'list' }`).
 * Prioritaires sur les questions JS intégrées (mode secours).
 */
function _normalizeNiveauSafe(v) {
    if (typeof QuestionBank !== 'undefined' && typeof QuestionBank.normalizeNiveau === 'function') {
        return QuestionBank.normalizeNiveau(v);
    }
    if (typeof Curriculum !== 'undefined' && typeof Curriculum.normalizeNiveau === 'function') {
        return Curriculum.normalizeNiveau(v);
    }
    return String(v || '6eme').toLowerCase().trim() || '6eme';
}

function _bandForNiveauSafe(v) {
    if (typeof QuestionBank !== 'undefined' && typeof QuestionBank.bandForNiveau === 'function') {
        return QuestionBank.bandForNiveau(v);
    }
    if (typeof Curriculum !== 'undefined' && typeof Curriculum.bandForNiveau === 'function') {
        return Curriculum.bandForNiveau(v);
    }
    const n = _normalizeNiveauSafe(v);
    return ['2nde', 'seconde', '1ere', 'premiere', 'terminale', 'bts1', 'bts2'].includes(n) ? 'lycee' : 'college';
}

/**
 * Complète une matière jusqu'à `total` emplacements légers (100 niveaux) avec les titres
 * de séquences officiels issus de `Curriculum` sans charger `question-bank.js` (~1,17 Mo).
 * Les vraies questions SQL ou de base restent en tête ; les emplacements différés sont
 * marqués `_lazyPlaceholder: true` et résolus à la demande par `AiProvider.fetchQuestion()`.
 */
/**
 * `Curriculum.getProgramChapters()` renvoie des chapitres `{ id, label }` :
 * on n'affiche que le libellé (sinon « [object Object] » à l'écran).
 */
function _seqLabel(t) {
    if (t && typeof t === 'object') return String(t.label || t.title || t.id || '');
    return t == null ? '' : String(t);
}

function padSubjectSlots(subjectObj, total = 100, niveau = '6eme') {
    if (!subjectObj) return subjectObj;
    const existing = Array.isArray(subjectObj.lessons) ? subjectObj.lessons.slice(0, total) : [];
    const normNiv = _normalizeNiveauSafe(niveau);
    const chapters = (typeof Curriculum !== 'undefined' && typeof Curriculum.getProgramChapters === 'function')
        ? Curriculum.getProgramChapters(subjectObj.id, normNiv)
        : [];
    const seqTitles = Array.isArray(chapters) && chapters.length > 0 ? chapters : (Array.isArray(subjectObj.sequences) ? subjectObj.sequences : []);
    const seqCount = seqTitles.length;
    const perSeq = seqCount > 0 ? Math.max(1, Math.ceil(total / seqCount)) : 1;
    const lessons = new Array(total);
    for (let i = 0; i < total; i++) {
        const seqIdx = seqCount > 0 ? Math.min(seqCount, Math.floor(i / perSeq) + 1) : 0;
        const seqTitle = seqCount > 0 ? _seqLabel(seqTitles[seqIdx - 1]) : '';
        if (i < existing.length && existing[i]) {
            const item = { ...existing[i] };
            if (item.sequenceTitle && typeof item.sequenceTitle === 'object') {
                item.sequenceTitle = _seqLabel(item.sequenceTitle);
            }
            if (!item.sequenceTitle && seqTitle) {
                item.sequenceIndex = seqIdx;
                item.sequenceTitle = seqTitle;
            }
            lessons[i] = item;
        } else {
            lessons[i] = {
                q: '',
                title: seqTitle || `Niveau ${i + 1}`,
                sequenceIndex: seqIdx || undefined,
                sequenceTitle: seqTitle || undefined,
                _lazyPlaceholder: true,
            };
        }
    }
    return { ...subjectObj, lessons, sequences: seqTitles };
}

function getServerBankLessons(subject, niveau, filiere) {
    const srv = (typeof window !== 'undefined') ? window.EDUQUEST_SERVER : null;
    if (!srv || !Array.isArray(srv.questions) || srv.questions.length === 0 || !subject) return [];
    const normText = (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
    const normNiv = _normalizeNiveauSafe;
    const normFil = (v, n) => (typeof AdminStore !== 'undefined' && typeof AdminStore.normalizeFiliereId === 'function')
        ? AdminStore.normalizeFiliereId(v, n)
        : String(v || '').toLowerCase().trim();
    if (!getServerBankLessons._index) {
        const index = new Map();
        srv.questions.forEach(entry => {
            if (!entry || !entry.q) return;
            const key = normText(entry.m) + '|' + normNiv(entry.l);
            if (!index.has(key)) index.set(key, []);
            index.get(key).push(entry.q);
        });
        getServerBankLessons._index = index;
    }
    const niv = normNiv(niveau);
    const activeFil = filiere ? normFil(filiere, niv) : '';
    const keys = new Set([normText(subject.id) + '|' + niv, normText(subject.name) + '|' + niv]);
    const out = [];
    const seenIds = new Set();
    keys.forEach(k => (getServerBankLessons._index.get(k) || []).forEach(q => {
        if (q.bankId && seenIds.has(q.bankId)) return;
        if (q.filiere && q.filiere !== 'all' && activeFil) {
            const qFil = normFil(q.filiere, niv);
            if (qFil !== activeFil) return;
        }
        if (q.bankId) seenIds.add(q.bankId);
        out.push({ ...q });
    }));
    return out;
}

/**
 * Recharge à la demande depuis `api/quiz.php { action: 'list' }` les questions SQL
 * d'une matière/classe donnée et rafraîchit l'index mémoire local.
 *
 * @param {string|null} [matiere]
 * @param {string|null} [niveau]
 * @param {string|null} [filiere]
 * @returns {Promise<number>} Nombre de questions SQL fusionnées
 */
async function refreshServerBankQuestions(matiere, niveau, filiere, force = false) {
    const srv = (typeof window !== 'undefined') ? window.EDUQUEST_SERVER : null;
    if (!srv || srv.dbMode !== 'sql' || !window.EduSync || typeof window.EduSync.postApi !== 'function') return 0;
    const reqKey = `${matiere || '*'}::${niveau || '*'}::${filiere || '*'}`;
    if (!refreshServerBankQuestions._done) refreshServerBankQuestions._done = new Set();
    if (!force && refreshServerBankQuestions._done.has(reqKey)) return 0;
    try {
        const res = await window.EduSync.postApi('quiz.php', {
            action: 'list',
            matiere: matiere || undefined,
            level: niveau || undefined,
            filiere: filiere || undefined,
        });
        if (!res || !res.ok || !Array.isArray(res.questions)) return 0;
        refreshServerBankQuestions._done.add(reqKey);
        if (force && !matiere && !niveau && !filiere) {
            srv.questions = res.questions.slice();
            getServerBankLessons._index = null;
            _effectiveSubjectsCache.clear();
            return srv.questions.length;
        }
        if (!Array.isArray(srv.questions)) srv.questions = [];
        const existingIdx = new Map();
        srv.questions.forEach((e, i) => {
            const bid = e && e.q && e.q.bankId;
            if (bid) existingIdx.set(bid, i);
        });
        let added = 0;
        let updated = 0;
        res.questions.forEach(entry => {
            const bid = entry && entry.q && entry.q.bankId;
            if (!bid || !existingIdx.has(bid)) {
                srv.questions.push(entry);
                if (bid) existingIdx.set(bid, srv.questions.length - 1);
                added++;
            } else if (force) {
                srv.questions[existingIdx.get(bid)] = entry;
                updated++;
            }
        });
        if (added > 0 || updated > 0) {
            getServerBankLessons._index = null;
            _effectiveSubjectsCache.clear();
        }
        return force ? res.questions.length : added;
    } catch (_) {
        return 0;
    }
}
if (typeof window !== 'undefined') {
    window.EduQuestRefreshBank = refreshServerBankQuestions;
}

function getEffectiveSubjects(niveau, filiere) {
    const currentNiv = niveau || currentNiveau();
    const currentFil = filiere || currentFiliere(currentNiv);
    const cacheKey = `${currentNiv}::${currentFil}`;
    const hasAdminCustom = (typeof AdminStore !== 'undefined' && typeof AdminStore.hasSubjectCustomizations === 'function')
        ? (() => {
            try { return Boolean(AdminStore.hasSubjectCustomizations()); }
            catch { return false; }
        })()
        : false;

    if (!hasAdminCustom && _effectiveSubjectsCache.has(cacheKey)) {
        return _effectiveSubjectsCache.get(cacheKey);
    }

    const raw = (typeof AdminStore !== 'undefined' && typeof AdminStore.applyOverrides === 'function')
        ? AdminStore.applyOverrides(RAW_DASH_SUBJECTS)
        : RAW_DASH_SUBJECTS;

    const filtered = raw.filter(s => {
        if (typeof AdminStore !== 'undefined' && typeof AdminStore.isSubjectAllowedForNiveau === 'function') {
            return AdminStore.isSubjectAllowedForNiveau(s, currentNiv, currentFil);
        }
        if (s.enabled === false) return false;
        if (Array.isArray(s.allowedNiveaux) && s.allowedNiveaux.length > 0) {
            return s.allowedNiveaux.includes(currentNiv);
        }
        const band = _bandForNiveauSafe(currentNiv);
        const subBand = s.band || (s.id === 'techno' ? 'college' : (s.id === 'nsi' || s.id === 'ses' || s.id === 'philo' ? 'lycee' : 'all'));
        if (subBand === 'college' && band !== 'college') return false;
        if (subBand === 'lycee' && band !== 'lycee') return false;
        return true;
    });

    const isFiliereUsed = (typeof AdminStore !== 'undefined' && typeof AdminStore.isFiliereApplicable === 'function')
        ? AdminStore.isFiliereApplicable(currentNiv)
        : false;

    // Place les spécialités phares de la filière en tête de liste au lycée / BTS pour un accès immédiat
    if (isFiliereUsed && typeof AdminStore !== 'undefined' && typeof AdminStore.isSubjectSpecialtyForFiliere === 'function') {
        filtered.sort((a, b) => {
            const aSpec = AdminStore.isSubjectSpecialtyForFiliere(a, currentFil) ? 1 : 0;
            const bSpec = AdminStore.isSubjectSpecialtyForFiliere(b, currentFil) ? 1 : 0;
            return bSpec - aSpec;
        });
    }

    const canExtend = typeof QuestionBank !== 'undefined' && typeof QuestionBank.extend === 'function';
    const aiCfg = (typeof AdminStore !== 'undefined' && typeof AdminStore.getAiConfig === 'function')
        ? AdminStore.getAiConfig()
        : {};
    const isSqlMode = Boolean(typeof window !== 'undefined' && window.EDUQUEST_SERVER && window.EDUQUEST_SERVER.dbMode === 'sql');
    const sqlOnly = Boolean(isSqlMode && aiCfg && aiCfg.sqlOnlyQuestions === true);

    const extended = filtered.map(s0 => {
        // Priorité #1 : questions SQL (questions_bank) en tête ; leçons JS uniquement en complément / mode secours
        const baseLessons = Array.isArray(s0.lessons) ? s0.lessons : [];
        const bank = getServerBankLessons(s0, currentNiv, currentFil).slice(0, 100);
        let mergedLessons;
        if (sqlOnly) {
            mergedLessons = bank;
        } else if (bank.length > 0) {
            const remain = Math.max(0, 100 - bank.length);
            mergedLessons = bank.concat(baseLessons.slice(0, remain));
        } else {
            mergedLessons = baseLessons;
        }
        const s = (bank.length > 0 || sqlOnly) ? { ...s0, lessons: mergedLessons } : s0;
        const out = (sqlOnly || s._custom)
            ? { ...s }
            : (canExtend ? QuestionBank.extend(s, 100, currentNiv) : padSubjectSlots(s, 100, currentNiv));
        out._isSpecialty = isFiliereUsed
            && typeof AdminStore !== 'undefined'
            && typeof AdminStore.isSubjectSpecialtyForFiliere === 'function'
            && AdminStore.isSubjectSpecialtyForFiliere(s, currentFil);
        return out;
    });

    if (!hasAdminCustom) {
        if (_effectiveSubjectsCache.size >= 18) {
            const oldestKey = _effectiveSubjectsCache.keys().next().value;
            if (oldestKey !== undefined) _effectiveSubjectsCache.delete(oldestKey);
        }
        _effectiveSubjectsCache.set(cacheKey, extended);
    }
    return extended;
}

// Initialisation paresseuse : évite de générer 100 niveaux × 47 matières sur index.php et admin.php
let DASH_SUBJECTS = [];
function ensureSubjectsLoaded(niveauOverride, filiereOverride) {
    if (!Array.isArray(DASH_SUBJECTS) || DASH_SUBJECTS.length === 0) {
        DASH_SUBJECTS = getEffectiveSubjects(niveauOverride, filiereOverride);
    }
    return DASH_SUBJECTS;
}

const SUBJECT_TO_MATIERE = {
    maths:         { name: 'Mathématiques',          icon: 'maths.svg' },
    francais:      { name: 'Français',               icon: 'francais.svg' },
    histoire:      { name: 'Histoire',               icon: 'histoire.svg' },
    geo:           { name: 'Géographie',             icon: 'geo.svg' },
    svt:           { name: 'SVT',                    icon: 'svt.svg' },
    anglais:       { name: 'Anglais',                icon: 'anglais.svg' },
    allemand:      { name: 'Allemand',               icon: 'allemand.svg' },
    espagnol:      { name: 'Espagnol',               icon: 'espagnol.svg' },
    physique:      { name: 'Physique',               icon: 'physique.svg' },
    chimie:        { name: 'Chimie',                 icon: 'chimie.svg' },
    techno:        { name: 'Technologie',            icon: 'technologie.svg' },
    arts:          { name: 'Arts & Musique',         icon: 'arts.svg' },
    philo:         { name: 'Philosophie',            icon: 'philo.svg' },
    emc:           { name: 'EMC',                    icon: 'emc.svg' },
    nsi:           { name: 'NSI & Numérique',        icon: 'nsi.svg' },
    ses:           { name: 'SES (Économie)',         icon: 'ses.svg' },
    hggsp:         { name: 'HGGSP (Géopolitique)',   icon: 'hggsp.svg' },
    si:            { name: "Sciences de l'Ingénieur",icon: 'si.svg' },
    msgn:          { name: 'Management & Gestion',   icon: 'msgn.svg' },
    droit_eco:     { name: 'Droit & Économie',       icon: 'droit_eco.svg' },
    mercatique:    { name: 'Mercatique (Marketing)', icon: 'mercatique.svg' },
    i2d:           { name: 'I2D (Innovation & Éco)', icon: 'i2d.svg' },
    sin:           { name: 'SIN (Info & Numérique)', icon: 'sin.svg' },
    cybersecurite: { name: 'Cybersécurité',          icon: 'cybersecurite.svg' },
    reseaux:       { name: 'Réseaux & Systèmes',     icon: 'reseaux.svg' },
    electronique:  { name: 'Électronique & Systèmes',       icon: 'electronique.svg' },
    stss:          { name: 'STSS (Santé & Social)',         icon: 'stss.svg' },
    biotech:       { name: 'Biotechnologies & Labo',        icon: 'biotech.svg' },
    design:        { name: 'Design & Arts Appliqués',       icon: 'design.svg' },
    hotellerie:    { name: 'Hôtellerie & Gastronomie',      icon: 'hotellerie.svg' },
    agronomie:     { name: 'Agronomie & Écologie',          icon: 'agronomie.svg' },
    spectacle:     { name: 'Arts de la Scène & Culture',    icon: 'spectacle.svg' },
    hlp:           { name: 'Humanités & Littérature (HLP)', icon: 'hlp.svg' },
    dev_bdd:       { name: 'Développement & BDD',           icon: 'dev_bdd.svg' },
    commerce:             { name: 'Relation Client & Commerce',        icon: 'commerce.svg' },
    comptabilite:         { name: 'Comptabilité & Finance',            icon: 'comptabilite.svg' },
    electrotech:          { name: 'Électrotechnique & Énergie',        icon: 'electrotech.svg' },
    biopathologie:        { name: 'Biologie & Physiopathologie',       icon: 'biopathologie.svg' },
    spcl:                 { name: 'Sciences & Chimie de Labo',         icon: 'spcl.svg' },
    rh_comm:              { name: 'RH & Communication',                icon: 'rh_comm.svg' },
    architecture_habitat: { name: 'Architecture & Habitat Durable',    icon: 'architecture_habitat.svg' },
    llce:                 { name: 'Langues & Cultures (LLCE)',         icon: 'llce.svg' },
    pse:                  { name: 'Prévention, Santé & Environnement', icon: 'pse.svg' },
    snt:                  { name: 'SNT (Sciences numériques & technologie)', icon: 'snt.svg' },
    ens_sci:              { name: 'Enseignement scientifique',         icon: 'ens_sci.svg' },
    eps:                  { name: 'EPS (Éducation physique & sportive)', icon: 'eps.svg' },
    lca:                  { name: 'LCA (Latin & Grec)',                icon: 'lca.svg' },
};

/**
 * Résout l'illustration de l'île flottante SVG pour une matière (DASH_SUBJECTS).
 * Priorité : image personnalisée sûre, icône fichier si surchargée, island SVG, ou null.
 */
function getSubjectIslandSrc(subject) {
    if (!subject) return null;
    if (subject.image && isSafeAvatarImgSrc(subject.image)) return subject.image;

    const iconStr = typeof subject.icon === 'string' ? subject.icon.trim() : '';
    if (iconStr && (isSafeAvatarImgSrc(iconStr) || /^[a-z0-9._-]+\.(png|webp|svg|jpg|jpeg)$/i.test(iconStr))) {
        if (isSafeAvatarImgSrc(iconStr)) return iconStr;
        return 'Image/ile/' + iconStr;
    }

    if (subject._iconOverridden) return null;

    if (subject.island && isSafeAvatarImgSrc(subject.island)) return subject.island;

    const mapping = SUBJECT_TO_MATIERE[subject.id];
    if (mapping && mapping.icon && /\.(png|webp|svg)$/i.test(mapping.icon)) {
        return 'Image/ile/' + mapping.icon;
    }

    const byName = Object.values(SUBJECT_TO_MATIERE).find(m => m.name.toLowerCase() === (subject.name || '').toLowerCase());
    if (byName && byName.icon && /\.(png|webp|svg)$/i.test(byName.icon)) {
        return 'Image/ile/' + byName.icon;
    }

    return null;
}


const BADGES_CATALOG = (typeof AdminStore !== 'undefined' && AdminStore.DEFAULT_BADGES)
    ? AdminStore.DEFAULT_BADGES
    : [
        { id: 'premier_quiz', icon: '🎯', name: 'Premier pas', desc: 'Réussis ta toute première question.', category: 'progression', band: 'all', allowedFilieres: ['all'], condition: 'totalCompleted >= 1' },
        { id: 'sans_faute', icon: '✨', name: 'Sans-faute', desc: 'Réponds juste du premier coup, sans réessayer.', category: 'precision', band: 'all', allowedFilieres: ['all'], condition: 'justAnsweredFirstTry' },
        { id: 'toutes_matieres', icon: '🌐', name: 'Touche-à-tout', desc: 'Termine au moins une leçon dans chaque matière de ton parcours.', category: 'exploration', band: 'all', allowedFilieres: ['all'], condition: 'allSubjectsStarted' },
        { id: 'matiere_complete', icon: '🏆', name: 'Expert(e)', desc: 'Termine au moins 5 leçons d\'une même matière.', category: 'maitrise', band: 'all', allowedFilieres: ['all'], condition: 'oneSubjectAdvanced' },
        { id: 'collectionneur', icon: '🎨', name: 'Collectionneur', desc: 'Possède 3 skins ou articles différents.', category: 'boutique', band: 'all', allowedFilieres: ['all'], condition: 'ownedSkins >= 3' },
        { id: 'niveau_5', icon: '🚀', name: 'Étoile montante', desc: 'Atteins le niveau 5 (400+ XP).', category: 'niveau', band: 'all', allowedFilieres: ['all'], condition: 'playerLevel >= 5' },
        { id: 'niveau_10', icon: '👑', name: 'Grand Maître', desc: 'Atteins le niveau 10 (900+ XP).', category: 'niveau', band: 'all', allowedFilieres: ['all'], condition: 'playerLevel >= 10' },
        { id: 'riche', icon: '💰', name: 'Bourse pleine', desc: 'Accumule au moins 100 pièces d\'or.', category: 'economie', band: 'all', allowedFilieres: ['all'], condition: 'coins >= 100' },
        { id: 'magnat', icon: '🏦', name: 'Magnat d\'Eduquest', desc: 'Accumule au moins 250 pièces d\'or.', category: 'economie', band: 'all', allowedFilieres: ['all'], condition: 'coins >= 250' },
        { id: 'alchimiste', icon: '🧪', name: 'Alchimiste', desc: 'Achète ou possède une potion magique.', category: 'potions', band: 'all', allowedFilieres: ['all'], condition: 'hasBooster' },
        { id: 'potion_double_xp', icon: '⚡', name: 'Surtension', desc: 'Utilise une Potion Double XP.', category: 'potions', band: 'all', allowedFilieres: ['all'], condition: 'usedDoubleXp' },
        { id: 'bouclier_etoile', icon: '🛡️', name: 'Invulnérable', desc: 'Utilise un Bouclier d\'Étoile pour protéger un score parfait.', category: 'potions', band: 'all', allowedFilieres: ['all'], condition: 'usedShield' },
        { id: 'maths_fan', icon: '📐', name: 'Arithméticien', desc: 'Atteins le niveau 5 en Mathématiques.', category: 'matieres', band: 'all', allowedFilieres: ['all'], condition: 'mathsLevel >= 5' },
        { id: 'francais_fan', icon: '📚', name: 'Littéraire', desc: 'Atteins le niveau 5 en Français.', category: 'matieres', band: 'all', allowedFilieres: ['all'], condition: 'francaisLevel >= 5' },
        { id: 'histoire_fan', icon: '📜', name: 'Chroniqueur', desc: 'Atteins le niveau 5 en Histoire.', category: 'matieres', band: 'all', allowedFilieres: ['all'], condition: 'histoireLevel >= 5' },
        { id: 'explorateur_geo', icon: '🌍', name: 'Cartographe', desc: 'Atteins le niveau 5 en Géographie.', category: 'matieres', band: 'all', allowedFilieres: ['all'], condition: 'geoLevel >= 5' },
        { id: 'polyglotte', icon: '🇬🇧', name: 'Polyglotte', desc: 'Atteins le niveau 5 en Anglais.', category: 'matieres', band: 'all', allowedFilieres: ['all'], condition: 'anglaisLevel >= 5' },
        { id: 'citoyen', icon: '⚖️', name: 'Citoyen Éclairé', desc: 'Atteins le niveau 5 en EMC.', category: 'matieres', band: 'all', allowedFilieres: ['all'], condition: 'emcLevel >= 5' },
        { id: 'fashion_victim', icon: '✨', name: 'Aura Éclatante', desc: 'Équipe une aura scintillante pour ton avatar.', category: 'personnalisation', band: 'all', allowedFilieres: ['all'], condition: 'auraEquipped' },
        { id: 'theme_custom', icon: '🎭', name: 'Nouveau Décor', desc: 'Applique un thème visuel personnalisé.', category: 'personnalisation', band: 'all', allowedFilieres: ['all'], condition: 'themeEquipped' },
        { id: 'streak_3', icon: '🔥', name: 'Série Ardente', desc: 'Réussis 3 leçons d\'affilée.', category: 'progression', band: 'all', allowedFilieres: ['all'], condition: 'streakCount >= 3' },
        { id: 'streak_5', icon: '⚡', name: 'Inarrêtable', desc: 'Atteins une série de 5 victoires d\'affilée.', category: 'progression', band: 'all', allowedFilieres: ['all'], condition: 'streakCount >= 5' },
        { id: 'combo_5', icon: '👑', name: 'Maître du Combo', desc: 'Enchaîne 5 bonnes réponses consécutives.', category: 'precision', band: 'all', allowedFilieres: ['all'], condition: 'comboCount >= 5' },
        { id: 'queteur', icon: '📋', name: 'Assidu', desc: 'Réclame une récompense de quête journalière.', category: 'quetes', band: 'all', allowedFilieres: ['all'], condition: 'questClaimed' },
        { id: 'coffre_ouvert', icon: '🎁', name: 'Chasseur de Trésor', desc: 'Ouvre le coffre quotidien bonus.', category: 'quetes', band: 'all', allowedFilieres: ['all'], condition: 'dailyChestOpened' },
        { id: 'technophile', icon: '💻', name: 'Technophile', desc: 'Atteins le niveau 5 en Technologie (Collège).', category: 'matieres', band: 'college', allowedFilieres: ['all'], condition: 'technoLevel >= 5' },
        { id: 'sciences_fan', icon: '🔬', name: 'Scientifique', desc: 'Atteins le niveau 5 en SVT, Physique ou Chimie.', category: 'matieres', band: 'all', allowedFilieres: ['generale', 'nsi_spe', 'sti2d', 'bac_pro_ciel', 'bts_ciel', 'st2s'], condition: 'scienceLevel >= 5' },
        { id: 'germanophone', icon: '🇩🇪', name: 'Germanophone', desc: 'Atteins le niveau 5 en Allemand.', category: 'matieres', band: 'all', allowedFilieres: ['all'], condition: 'allemandLevel >= 5' },
        { id: 'hispanophone', icon: '🇪🇸', name: 'Hispanophone', desc: 'Atteins le niveau 5 en Espagnol (LV2).', category: 'matieres', band: 'all', allowedFilieres: ['all'], condition: 'espagnolLevel >= 5' },
        { id: 'artiste_melomane', icon: '🎨', name: 'Esprit Créatif', desc: 'Atteins le niveau 5 en Arts & Musique.', category: 'matieres', band: 'all', allowedFilieres: ['generale'], condition: 'artsLevel >= 5' },
        { id: 'philo_fan', icon: '🏛️', name: 'Penseur Antique', desc: 'Atteins le niveau 5 en Philosophie.', category: 'matieres', band: 'lycee', allowedFilieres: ['generale', 'nsi_spe', 'stmg', 'sti2d', 'st2s'], condition: 'philoLevel >= 5' },
        { id: 'geopoliticien', icon: '🗺️', name: 'Géopoliticien', desc: 'Atteins le niveau 5 en HGGSP (Géopolitique).', category: 'matieres', band: 'lycee', allowedFilieres: ['generale'], condition: 'hggspLevel >= 5' },
        { id: 'economiste_ses', icon: '💹', name: 'Économiste SES', desc: 'Atteins le niveau 5 en SES (Économie & Sociologie).', category: 'matieres', band: 'lycee', allowedFilieres: ['generale'], condition: 'sesLevel >= 5' },
        { id: 'nsi_fan', icon: '💻', name: 'Codeur NSI', desc: 'Atteins le niveau 5 en NSI & Numérique.', category: 'matieres', band: 'lycee', allowedFilieres: ['generale', 'nsi_spe', 'sciences_spe', 'bts_ciel', 'bts_sio'], condition: 'nsiLevel >= 5' },
        { id: 'ciel_fan', icon: '🛡️', name: 'Expert CIEL', desc: 'Atteins le niveau 5 en Cybersécurité, Réseaux ou Électronique.', category: 'matieres', band: 'lycee', allowedFilieres: ['bac_pro_ciel', 'bts_ciel', 'nsi_spe', 'bts_sio'], condition: 'cielLevel >= 5' },
        { id: 'cyber_gardien', icon: '🔐', name: 'Gardien Cyber', desc: 'Atteins le niveau 5 en Cybersécurité.', category: 'matieres', band: 'lycee', allowedFilieres: ['bac_pro_ciel', 'bts_ciel', 'nsi_spe', 'bts_sio'], condition: 'cyberLevel >= 5' },
        { id: 'architecte_reseau', icon: '🌐', name: 'Architecte Réseau', desc: 'Atteins le niveau 5 en Réseaux & Systèmes.', category: 'matieres', band: 'lycee', allowedFilieres: ['bac_pro_ciel', 'bts_ciel', 'nsi_spe', 'bts_sio'], condition: 'reseauxLevel >= 5' },
        { id: 'maitre_electronique', icon: '🔌', name: 'Maître des Circuits', desc: 'Atteins le niveau 5 en Électronique & Systèmes.', category: 'matieres', band: 'lycee', allowedFilieres: ['bac_pro_ciel', 'bts_ciel', 'sti2d', 'bac_pro_melec'], condition: 'electroniqueLevel >= 5' },
        { id: 'stmg_fan', icon: '📊', name: 'Manager STMG', desc: 'Atteins le niveau 5 en MSGN, Droit-Éco ou Mercatique.', category: 'matieres', band: 'lycee', allowedFilieres: ['stmg'], condition: 'stmgLevel >= 5' },
        { id: 'juriste_junior', icon: '⚖️', name: 'Juriste Junior', desc: 'Atteins le niveau 5 en Droit & Économie.', category: 'matieres', band: 'lycee', allowedFilieres: ['stmg', 'bac_pro_ciel', 'bts_ciel'], condition: 'droitEcoLevel >= 5' },
        { id: 'as_mercatique', icon: '📈', name: 'As du Marketing', desc: 'Atteins le niveau 5 en Mercatique.', category: 'matieres', band: 'lycee', allowedFilieres: ['stmg'], condition: 'mercatiqueLevel >= 5' },
        { id: 'sti2d_fan', icon: '⚙️', name: 'Ingénieur STI2D', desc: 'Atteins le niveau 5 en I2D, SIN ou Sciences de l\'Ingénieur.', category: 'matieres', band: 'lycee', allowedFilieres: ['sti2d'], condition: 'sti2dLevel >= 5' },
        { id: 'eco_concepteur', icon: '🌿', name: 'Éco-Concepteur', desc: 'Atteins le niveau 5 en I2D (Innovation & Éco).', category: 'matieres', band: 'lycee', allowedFilieres: ['sti2d'], condition: 'i2dLevel >= 5' },
        { id: 'dompteur_signaux', icon: '📡', name: 'Dompteur de Signaux', desc: 'Atteins le niveau 5 en SIN (Info & Numérique).', category: 'matieres', band: 'lycee', allowedFilieres: ['sti2d'], condition: 'sinLevel >= 5' },
        { id: 'ingenieur_systeme', icon: '📐', name: 'Ingénieur Système', desc: 'Atteins le niveau 5 en Sciences de l\'Ingénieur.', category: 'matieres', band: 'lycee', allowedFilieres: ['generale', 'nsi_spe', 'sti2d'], condition: 'siLevel >= 5' },
        { id: 'st2s_fan', icon: '🩺', name: 'Spécialiste ST2S', desc: 'Atteins le niveau 5 en STSS.', category: 'matieres', band: 'lycee', allowedFilieres: ['st2s'], condition: 'stssLevel >= 5' },
        { id: 'acteur_sante', icon: '🏥', name: 'Acteur de Santé', desc: 'Atteins le niveau 10 en STSS (Santé & Social).', category: 'matieres', band: 'lycee', allowedFilieres: ['st2s'], condition: 'stssLevel >= 10' },
    ];

function comboTierName(combo) {
    if (!combo || combo <= 1) return 'Multiplicateur standard (+0%)';
    if (combo === 2) return 'Énergie chargée (+20%) ⚡';
    if (combo === 3) return 'Haute tension (+40%) ⚡';
    if (combo === 4) return 'Surtension ! (+60%) ⚡⚡';
    if (combo < 10) return 'Supercharge ! (+100%) 👑';
    return 'Énergie légendaire ! (+150%) 🌌';
}
window.comboTierName = comboTierName;

function getBadgesCatalog() {
    return (typeof AdminStore !== 'undefined' && typeof AdminStore.getBadges === 'function')
        ? AdminStore.getBadges()
        : BADGES_CATALOG;
}

/**
 * Système universel de validation des succès : fonctionne sur toutes les pages.
 */
function checkBadges(extra = {}) {
    if (typeof DB === 'undefined' || !DB.getBadges || !DB.unlockBadge) return [];
    const catalog = getBadgesCatalog();
    const unlockedIds = DB.getBadges();
    const unlockedSet = new Set(unlockedIds);

    const currentNiveauVal = (typeof DB.getNiveau === 'function' ? DB.getNiveau() : '6eme') || '6eme';
    const xp = parseInt(DB.getOption('dash_xp') || '0', 10);
    const coins = parseInt(DB.getOption('dash_coins') || String(getStartingCoinsSafe()), 10);
    const playerLevel = Math.floor(xp / getXpPerLevelSafe()) + 1;
    let ownedSkins = [];
    try { ownedSkins = JSON.parse(DB.getOption('dash_ownedSkins') || '["aurore", "robot"]'); } catch(e) {}
    const theme = DB.getOption('dash_equippedTheme') || 'default';
    const equippedAura = DB.getOption('dash_equippedAura') || DB.getOption('dash_equippedSkin') || 'aurore';
    const equippedTitle = DB.getOption('dash_equippedTitle') || '';
    const streakData = (typeof DB.getStreakData === 'function') ? DB.getStreakData() : { count: 0, best: 0, combo: 0, maxCombo: 0 };
    const streakCountNow = streakData.count || 0;
    const streakBest = Math.max(streakCountNow, streakData.best || 0);
    const comboCountNow = streakData.combo || 0;
    const maxComboNow = streakData.maxCombo || 0;
    const totalScoreNow = (typeof extra.totalScore === 'number')
        ? extra.totalScore
        : parseInt(DB.getOption('dash_total_score') || '0', 10);
    const boosters = (typeof DB.getBoosters === 'function') ? DB.getBoosters() : {};
    const boostersHistory = (typeof DB.getBoostersHistory === 'function') ? DB.getBoostersHistory() : { acquired: {}, used: {} };

    const totalBoostersInStock = Object.values(boosters).reduce((sum, n) => sum + (parseInt(n, 10) || 0), 0);
    const totalBoostersAcquired = Object.values(boostersHistory.acquired || {}).reduce((sum, n) => sum + (parseInt(n, 10) || 0), 0);
    const hasAnyBooster = totalBoostersInStock > 0 || (boosters['boost-xp'] > 0) || (boosters['boost-shield'] > 0) || totalBoostersAcquired > 0 || !!extra.boughtBooster || !!extra.hasBooster || !!extra.boosterId;

    let totalCompleted = 0;
    let threeStarCount = 0;
    const completedPerSubject = {};
    const subjects = ensureSubjectsLoaded(currentNiveauVal);

    subjects.forEach(s => {
        let count = 0;
        const prog = (typeof DB.getProgressSync === 'function')
            ? (DB.getProgressSync(s.name, currentNiveauVal) || DB.getProgressSync(s.id, currentNiveauVal))
            : null;
        if (prog && prog.levels) {
            for (let lvl in prog.levels) {
                if (prog.levels[lvl].stars > 0) {
                    count++;
                    totalCompleted++;
                    if (prog.levels[lvl].stars === 3) threeStarCount++;
                }
            }
        }
        if (count === 0 && extra && extra.dashProgress && extra.dashProgress[s.id]) {
            count = extra.dashProgress[s.id];
            totalCompleted += count;
        }
        completedPerSubject[s.id] = count;
    });

    if (extra.justCompletedLevel) totalCompleted = Math.max(totalCompleted, 1);
    if (extra.starsEarned === 3) threeStarCount = Math.max(threeStarCount, 1);

    const allSubjectsStartedNow = subjects.length > 0 && subjects.every(s => (completedPerSubject[s.id] || 0) >= 1);
    const oneSubjectAdvancedNow = Object.values(completedPerSubject).some(c => c >= 5);
    let genericCtx = null;

    const newlyUnlocked = [];

    catalog.forEach(b => {
        if (unlockedSet.has(b.id)) return;
        let pass = false;
        switch (b.id) {
            case 'premier_quiz':
                pass = totalCompleted >= 1 || !!extra.justAnsweredFirstTry || !!extra.justCompletedLevel;
                break;
            case 'sans_faute':
                pass = !!extra.justAnsweredFirstTry || extra.starsEarned === 3;
                break;
            case 'trois_etoiles':
                pass = threeStarCount >= 1 || extra.starsEarned === 3;
                break;
            case 'streak_3':
                pass = (extra.streakCount >= 3) || streakCountNow >= 3;
                break;
            case 'streak_5':
                pass = (extra.streakCount >= 5) || streakCountNow >= 5;
                break;
            case 'streak_10':
                pass = (extra.streakCount >= 10) || streakBest >= 10;
                break;
            case 'streak_20':
                pass = (extra.streakCount >= 20) || streakBest >= 20;
                break;
            case 'combo_5':
                pass = (extra.comboCount >= 5) || (extra.maxCombo >= 5) || maxComboNow >= 5;
                break;
            case 'combo_10':
                pass = (extra.comboCount >= 10) || (extra.maxCombo >= 10) || maxComboNow >= 10;
                break;
            case 'toutes_matieres':
                pass = allSubjectsStartedNow || !!extra.allSubjectsStarted;
                break;
            case 'cinq_niveaux':
                pass = totalCompleted >= 5;
                break;
            case 'dix_niveaux':
                pass = totalCompleted >= 10;
                break;
            case 'vingt_cinq_niveaux':
                pass = totalCompleted >= 25;
                break;
            case 'cinquante_niveaux':
                pass = totalCompleted >= 50;
                break;
            case 'matiere_complete':
                pass = oneSubjectAdvancedNow || !!extra.oneSubjectAdvanced;
                break;
            case 'cent_niveaux':
                pass = totalCompleted >= 100;
                break;
            case 'grand_maitre':
                pass = threeStarCount >= 10;
                break;
            case 'perfectionniste_25':
                pass = threeStarCount >= 25;
                break;
            case 'premier_achat':
                pass = ownedSkins.length > 2 || !!extra.boughtSkin || !!extra.boughtBooster || totalBoostersAcquired > 0;
                break;
            case 'collectionneur':
                pass = ownedSkins.length >= 3;
                break;
            case 'garde_robe_10':
                pass = ownedSkins.length >= 10;
                break;
            case 'musee_20':
                pass = ownedSkins.length >= 20;
                break;
            case 'fashion_victim':
                pass = (equippedAura && equippedAura !== 'aurore') || !!extra.auraEquipped;
                break;
            case 'theme_custom':
                pass = (theme && theme !== 'default') || (extra.theme && extra.theme !== 'default') || !!extra.themeEquipped;
                break;
            case 'titre_equipe':
                pass = Boolean(equippedTitle) || !!extra.titleEquipped;
                break;
            case 'niveau_5':
                pass = playerLevel >= 5;
                break;
            case 'niveau_10':
                pass = playerLevel >= 10;
                break;
            case 'niveau_15':
                pass = playerLevel >= 15;
                break;
            case 'niveau_20':
                pass = playerLevel >= 20;
                break;
            case 'premier_sou':
                pass = coins >= 50;
                break;
            case 'riche':
                pass = coins >= 100;
                break;
            case 'magnat':
                pass = coins >= 250;
                break;
            case 'tresorier_500':
                pass = coins >= 500;
                break;
            case 'milliardaire_1000':
                pass = coins >= 1000;
                break;
            case 'alchimiste':
            case 'potion_xp':
                pass = hasAnyBooster;
                break;
            case 'potion_double_xp':
                pass = !!extra.usedDoubleXp || extra.usedBooster === 'boost-xp' || ((boostersHistory.used && boostersHistory.used['boost-xp']) > 0);
                break;
            case 'potion_fortune':
                pass = !!extra.usedDoubleCoins || extra.usedBooster === 'boost-coins' || ((boostersHistory.used && boostersHistory.used['boost-coins']) > 0);
                break;
            case 'bouclier_etoile':
            case 'potion_shield':
                pass = !!extra.usedShield || extra.usedBooster === 'boost-shield' || ((boostersHistory.used && boostersHistory.used['boost-shield']) > 0);
                break;
            case 'maths_fan':
                pass = (completedPerSubject['maths'] || 0) >= 5;
                break;
            case 'francais_fan':
                pass = (completedPerSubject['francais'] || 0) >= 5;
                break;
            case 'histoire_fan':
                pass = (completedPerSubject['histoire'] || 0) >= 5;
                break;
            case 'sciences_fan':
                pass = (completedPerSubject['svt'] || 0) >= 5 || (completedPerSubject['physique'] || 0) >= 5 || (completedPerSubject['chimie'] || 0) >= 5;
                break;
            case 'maitre_chimie':
                pass = (completedPerSubject['chimie'] || 0) >= 5;
                break;
            case 'philo_fan':
            case 'maitre_philo':
                pass = (completedPerSubject['philo'] || 0) >= 5;
                break;
            case 'polyglotte':
                pass = (completedPerSubject['anglais'] || 0) >= 5;
                break;
            case 'citoyen':
                pass = (completedPerSubject['emc'] || 0) >= 5;
                break;
            case 'technophile':
                pass = (completedPerSubject['techno'] || 0) >= 5;
                break;
            case 'nsi_fan':
                pass = (completedPerSubject['nsi'] || 0) >= 5;
                break;
            case 'stmg_fan':
                pass = (completedPerSubject['msgn'] || 0) >= 5 || (completedPerSubject['droit_eco'] || 0) >= 5 || (completedPerSubject['mercatique'] || 0) >= 5 || (completedPerSubject['rh_comm'] || 0) >= 5 || (completedPerSubject['comptabilite'] || 0) >= 5;
                break;
            case 'sti2d_fan':
                pass = (completedPerSubject['i2d'] || 0) >= 5 || (completedPerSubject['sin'] || 0) >= 5 || (completedPerSubject['si'] || 0) >= 5 || (completedPerSubject['architecture_habitat'] || 0) >= 5 || (completedPerSubject['electrotech'] || 0) >= 5;
                break;
            case 'ciel_fan':
                pass = (completedPerSubject['cybersecurite'] || 0) >= 5 || (completedPerSubject['reseaux'] || 0) >= 5 || (completedPerSubject['electronique'] || 0) >= 5;
                break;
            case 'st2s_fan':
                pass = (completedPerSubject['stss'] || 0) >= 5 || (completedPerSubject['biopathologie'] || 0) >= 5;
                break;
            case 'hispanophone':
                pass = (completedPerSubject['espagnol'] || 0) >= 5;
                break;
            case 'germanophone':
                pass = (completedPerSubject['allemand'] || 0) >= 5;
                break;
            case 'explorateur_geo':
                pass = (completedPerSubject['geo'] || 0) >= 5;
                break;
            case 'artiste_melomane':
                pass = (completedPerSubject['arts'] || 0) >= 5;
                break;
            case 'geopoliticien':
                pass = (completedPerSubject['hggsp'] || 0) >= 5;
                break;
            case 'economiste_ses':
                pass = (completedPerSubject['ses'] || 0) >= 5;
                break;
            case 'cyber_gardien':
                pass = (completedPerSubject['cybersecurite'] || 0) >= 5;
                break;
            case 'architecte_reseau':
                pass = (completedPerSubject['reseaux'] || 0) >= 5;
                break;
            case 'maitre_electronique':
                pass = (completedPerSubject['electronique'] || 0) >= 5;
                break;
            case 'juriste_junior':
                pass = (completedPerSubject['droit_eco'] || 0) >= 5;
                break;
            case 'as_mercatique':
                pass = (completedPerSubject['mercatique'] || 0) >= 5;
                break;
            case 'eco_concepteur':
                pass = (completedPerSubject['i2d'] || 0) >= 5;
                break;
            case 'dompteur_signaux':
                pass = (completedPerSubject['sin'] || 0) >= 5;
                break;
            case 'ingenieur_systeme':
                pass = (completedPerSubject['si'] || 0) >= 5;
                break;
            case 'acteur_sante':
                pass = (completedPerSubject['stss'] || 0) >= 10;
                break;
            case 'stl_biotech':
                pass = (completedPerSubject['biotech'] || 0) >= 5;
                break;
            case 'stl_expert':
                pass = Math.max(completedPerSubject['biotech'] || 0, completedPerSubject['chimie'] || 0, completedPerSubject['spcl'] || 0) >= 10;
                break;
            case 'std2a_design':
                pass = (completedPerSubject['design'] || 0) >= 5 || (completedPerSubject['architecture_habitat'] || 0) >= 5;
                break;
            case 'sthr_chef':
                pass = (completedPerSubject['hotellerie'] || 0) >= 5;
                break;
            case 'stav_agronome':
                pass = (completedPerSubject['agronomie'] || 0) >= 5;
                break;
            case 's2tmd_virtuose':
                pass = (completedPerSubject['spectacle'] || 0) >= 5;
                break;
            case 'hlp_orateur':
                pass = (completedPerSubject['hlp'] || 0) >= 5 || (completedPerSubject['llce'] || 0) >= 5;
                break;
            case 'sciences_spe_crack':
                pass = Math.max(completedPerSubject['maths'] || 0, completedPerSubject['physique'] || 0, completedPerSubject['chimie'] || 0, completedPerSubject['svt'] || 0, completedPerSubject['spcl'] || 0) >= 10;
                break;
            case 'sio_architecte':
                pass = (completedPerSubject['dev_bdd'] || 0) >= 5;
                break;
            case 'mco_negociateur':
                pass = (completedPerSubject['commerce'] || 0) >= 5;
                break;
            case 'cg_auditeur':
                pass = (completedPerSubject['comptabilite'] || 0) >= 5;
                break;
            case 'melec_technicien':
                pass = (completedPerSubject['electrotech'] || 0) >= 5;
                break;
            case 'assp_bienveillant':
                pass = Math.max(completedPerSubject['stss'] || 0, completedPerSubject['biotech'] || 0, completedPerSubject['biopathologie'] || 0, completedPerSubject['pse'] || 0) >= 5;
                break;
            case 'queteur':
                pass = !!extra.questClaimed;
                break;
            case 'coffre_ouvert':
                pass = !!extra.dailyChestOpened;
                break;
            default:
                if (typeof b.test === 'function') {
                    pass = b.test({ totalCompleted, xp, coins, playerLevel, ownedSkins, theme, completedPerSubject, ...extra });
                }
                break;
        }

        // Évaluation générique des conditions techniques (éditables dans le panneau admin)
        if (!pass && b.condition) {
            const cond = String(b.condition).trim();
            if (cond === 'hasBooster' && hasAnyBooster) pass = true;
            else if (cond === 'usedDoubleXp' && (!!extra.usedDoubleXp || extra.usedBooster === 'boost-xp' || (boostersHistory.used && boostersHistory.used['boost-xp'] > 0))) pass = true;
            else if (cond === 'usedDoubleCoins' && (!!extra.usedDoubleCoins || extra.usedBooster === 'boost-coins' || (boostersHistory.used && boostersHistory.used['boost-coins'] > 0))) pass = true;
            else if (cond === 'usedShield' && (!!extra.usedShield || extra.usedBooster === 'boost-shield' || (boostersHistory.used && boostersHistory.used['boost-shield'] > 0))) pass = true;
            else if (cond === 'questClaimed' && !!extra.questClaimed) pass = true;
            else if (cond === 'dailyChestOpened' && !!extra.dailyChestOpened) pass = true;
            else if (cond === 'justAnsweredFirstTry' && (!!extra.justAnsweredFirstTry || extra.starsEarned === 3)) pass = true;
            else if (cond === 'auraEquipped' && ((equippedAura && equippedAura !== 'aurore') || !!extra.auraEquipped)) pass = true;
            else if (cond === 'themeEquipped' && ((theme && theme !== 'default') || (extra.theme && extra.theme !== 'default') || !!extra.themeEquipped)) pass = true;
            else if (cond === 'titleEquipped' && (Boolean(equippedTitle) || !!extra.titleEquipped)) pass = true;
            else if (cond === 'allSubjectsStarted' && allSubjectsStartedNow) pass = true;
            else if (cond === 'oneSubjectAdvanced' && oneSubjectAdvancedNow) pass = true;
            else {
                if (!genericCtx) {
                    genericCtx = Object.assign(Object.create(null), {
                        totalCompleted,
                        threeStarCount,
                        xp,
                        coins,
                        playerLevel,
                        ownedSkins: ownedSkins.length,
                        mathsLevel: completedPerSubject['maths'] || 0,
                        francaisLevel: completedPerSubject['francais'] || 0,
                        histoireLevel: completedPerSubject['histoire'] || 0,
                        geoLevel: completedPerSubject['geo'] || 0,
                        chimieLevel: completedPerSubject['chimie'] || 0,
                        scienceLevel: Math.max(completedPerSubject['svt'] || 0, completedPerSubject['physique'] || 0, completedPerSubject['chimie'] || 0),
                        sciencesSpeLevel: Math.max(completedPerSubject['maths'] || 0, completedPerSubject['physique'] || 0, completedPerSubject['chimie'] || 0, completedPerSubject['svt'] || 0),
                        philoLevel: completedPerSubject['philo'] || 0,
                        anglaisLevel: completedPerSubject['anglais'] || 0,
                        allemandLevel: completedPerSubject['allemand'] || 0,
                        espagnolLevel: completedPerSubject['espagnol'] || 0,
                        artsLevel: completedPerSubject['arts'] || 0,
                        emcLevel: completedPerSubject['emc'] || 0,
                        technoLevel: completedPerSubject['techno'] || 0,
                        nsiLevel: completedPerSubject['nsi'] || 0,
                        sesLevel: completedPerSubject['ses'] || 0,
                        hggspLevel: completedPerSubject['hggsp'] || 0,
                        siLevel: completedPerSubject['si'] || 0,
                        msgnLevel: completedPerSubject['msgn'] || 0,
                        droitEcoLevel: completedPerSubject['droit_eco'] || 0,
                        mercatiqueLevel: completedPerSubject['mercatique'] || 0,
                        i2dLevel: completedPerSubject['i2d'] || 0,
                        sinLevel: completedPerSubject['sin'] || 0,
                        cyberLevel: completedPerSubject['cybersecurite'] || 0,
                        reseauxLevel: completedPerSubject['reseaux'] || 0,
                        electroniqueLevel: completedPerSubject['electronique'] || 0,
                        stmgLevel: Math.max(completedPerSubject['msgn'] || 0, completedPerSubject['droit_eco'] || 0, completedPerSubject['mercatique'] || 0, completedPerSubject['rh_comm'] || 0, completedPerSubject['comptabilite'] || 0),
                        sti2dLevel: Math.max(completedPerSubject['i2d'] || 0, completedPerSubject['sin'] || 0, completedPerSubject['si'] || 0, completedPerSubject['architecture_habitat'] || 0, completedPerSubject['electrotech'] || 0),
                        cielLevel: Math.max(completedPerSubject['cybersecurite'] || 0, completedPerSubject['reseaux'] || 0, completedPerSubject['electronique'] || 0),
                        stssLevel: completedPerSubject['stss'] || 0,
                        biotechLevel: completedPerSubject['biotech'] || 0,
                        stlLevel: Math.max(completedPerSubject['biotech'] || 0, completedPerSubject['chimie'] || 0, completedPerSubject['spcl'] || 0),
                        asspLevel: Math.max(completedPerSubject['stss'] || 0, completedPerSubject['biotech'] || 0, completedPerSubject['biopathologie'] || 0, completedPerSubject['pse'] || 0),
                        designLevel: completedPerSubject['design'] || 0,
                        hotellerieLevel: completedPerSubject['hotellerie'] || 0,
                        agronomieLevel: completedPerSubject['agronomie'] || 0,
                        spectacleLevel: completedPerSubject['spectacle'] || 0,
                        hlpLevel: completedPerSubject['hlp'] || 0,
                        devBddLevel: completedPerSubject['dev_bdd'] || 0,
                        commerceLevel: completedPerSubject['commerce'] || 0,
                        comptabiliteLevel: completedPerSubject['comptabilite'] || 0,
                        electrotechLevel: completedPerSubject['electrotech'] || 0,
                        biopathologieLevel: completedPerSubject['biopathologie'] || 0,
                        spclLevel: completedPerSubject['spcl'] || 0,
                        rhCommLevel: completedPerSubject['rh_comm'] || 0,
                        architectureHabitatLevel: completedPerSubject['architecture_habitat'] || 0,
                        llceLevel: completedPerSubject['llce'] || 0,
                        pseLevel: completedPerSubject['pse'] || 0,
                        hasBooster: hasAnyBooster ? 1 : 0,
                        usedDoubleXp: (extra.usedDoubleXp || extra.usedBooster === 'boost-xp' || ((boostersHistory.used && boostersHistory.used['boost-xp']) > 0)) ? 1 : 0,
                        usedDoubleCoins: (extra.usedDoubleCoins || extra.usedBooster === 'boost-coins' || ((boostersHistory.used && boostersHistory.used['boost-coins']) > 0)) ? 1 : 0,
                        usedShield: (extra.usedShield || extra.usedBooster === 'boost-shield' || ((boostersHistory.used && boostersHistory.used['boost-shield']) > 0)) ? 1 : 0,
                        streakCount: (typeof extra.streakCount === 'number') ? extra.streakCount : streakCountNow,
                        comboCount: (typeof extra.comboCount === 'number') ? extra.comboCount : comboCountNow,
                        maxCombo: (typeof extra.maxCombo === 'number') ? extra.maxCombo : maxComboNow,
                        totalScore: totalScoreNow,
                    });
                    // Supporte aussi toute matière personnalisée via <subjectId>Level
                    Object.keys(completedPerSubject).forEach(sid => {
                        const k = sid + 'Level';
                        if (!Object.prototype.hasOwnProperty.call(genericCtx, k)) genericCtx[k] = completedPerSubject[sid] || 0;
                    });
                }
                const m = cond.match(/^([a-zA-Z0-9_]+)\s*(>=|<=|>|<|===|==)\s*([0-9]+)$/);
                if (m && Object.prototype.hasOwnProperty.call(genericCtx, m[1])) {
                    const varVal = genericCtx[m[1]] ?? 0;
                    const op = m[2];
                    const num = parseInt(m[3], 10);
                    if (op === '>=' && varVal >= num) pass = true;
                    else if (op === '<=' && varVal <= num) pass = true;
                    else if (op === '>' && varVal > num) pass = true;
                    else if (op === '<' && varVal < num) pass = true;
                    else if ((op === '==' || op === '===') && varVal === num) pass = true;
                }
            }
        }

        if (pass) {
            DB.unlockBadge(b.id);
            unlockedSet.add(b.id);
            newlyUnlocked.push(b);
        }
    });

    if (newlyUnlocked.length > 0) {
        newlyUnlocked.forEach(badge => {
            if (typeof showNotification === 'function') {
                showNotification(`${badge.icon} Succès débloqué : ${badge.name} !`);
            }
        });
        if (typeof Celebrate !== 'undefined' && Celebrate.confetti) {
            Celebrate.confetti();
        }
        if (typeof AudioManager !== 'undefined' && typeof AudioManager.playSfx === 'function') {
            AudioManager.playSfx('unlock');
        }
    }

    return newlyUnlocked;
}
window.checkBadges = checkBadges;

// Tableau de bord (initDashboard) déplacé dans js/pages/dashboard-page.js (v3.4.0)

/* ==========================================================================
   INITIALISATION GLOBALE — Point d'entrée unique
   ========================================================================== */
document.addEventListener('DOMContentLoaded', () => {

    // 0. Apparence globale (thème boutique + couleur interface + couleur/luminosité boutons), identité & annonce
    applyAppearanceSettings();
    applySiteAnnouncement();
    applySiteBranding();

    // 1. Initialisation du gestionnaire audio global (musique continue + zéro réactivation parasite)
    initGlobalMusic();

    // 2. Création des éléments visuels (étoiles + nuages)
    createEnvironment();

    // 3. Mise à jour du numéro de version & des crédits dans le footer
    updateFooterVersion();
    refreshFooterCredits();
    setupCookieConsentFallback();

    // 4. Initialisation des fonctionnalités spécifiques à chaque page
    if (typeof initAccueil === 'function') initAccueil();
    if (typeof initConnexion === 'function') initConnexion();
    if (typeof initOptions === 'function') initOptions();
    if (typeof initMap === 'function') initMap();
    if (typeof initDashboard === 'function') initDashboard();

    // Ouverture automatique de la modale des options si demandée via l'URL (#options)
    if (window.location.hash === '#options') {
        const modalOptions = document.getElementById('modalOptions');
        if (modalOptions) {
            _optionsOpenedFromHash = true;
            if (typeof window._openOptionsModal === 'function') {
                window._openOptionsModal();
            } else {
                modalOptions.hidden = false;
            }
            try { history.replaceState(null, '', window.location.pathname + window.location.search); } catch (_) {}
        }
    }

    // 6. Enregistrement du Service Worker (PWA) pour le mode 100% hors-ligne
    if ('serviceWorker' in navigator && (window.location.protocol === 'http:' || window.location.protocol === 'https:')) {
        navigator.serviceWorker.register('service-worker.js')
            .then(reg => console.log('Service Worker enregistré', reg.scope))
            .catch(err => console.error('Erreur Service Worker', err));
    }
});

