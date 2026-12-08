/* =============================================================================
   QUIZ-TIMER.JS — EDUQUEST v2.1.2
   Gestionnaire unifié et fiable du chronomètre des exercices.

   RÔLE ARCHITECTURAL :
   - Remplace les timers globaux fragiles par des instances isolées par modale,
     garantissant un redémarrage propre à chaque exercice (niveaux 1 à 100) et
     à chaque nouvel essai sans fuite d'intervalle.
   - S'appuie sur l'horloge réelle (`Date.now()`) pour éviter toute dérive en
     cas de ralentissement d'onglet, avec déclenchement UNIQUE de `onExpire()`.
   - Résout dynamiquement la durée et l'autorisation depuis `AdminStore` / `DB`
     et met à jour le DOM avec mise en cache des nœuds connectés.

   DÉPENDANCES : AdminStore (optionnel), GameRules (optionnel), DB (optionnel),
                 EduIcons (optionnel)
   EXPORTS UMD : window.QuizTimer, globalThis.QuizTimer, module.exports

   SOMMAIRE :
   1. Configuration & état d'activation (AdminStore / DB)
   2. Résolution des identifiants DOM & fabrique d'instance `create()`
   3. Rendu HTML & mise à jour DOM optimisée de la barre chrono
   ============================================================================= */
(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.QuizTimer = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
    'use strict';

    /* ================= 1. CONFIGURATION & ACTIVATION ================= */

    const DEFAULT_DURATION_S = 30;
    /** Fréquence de rafraîchissement (ms) : fluide sans surcharger le thread UI. */
    const TICK_MS = 200;

    /**
     * Retourne la durée configurée du chronomètre (en secondes).
     * Priorité : `AdminStore.getSiteConfig().quizTimerSeconds` (>= 5s) →
     * `GameRules.QUIZ_DURATION_S` → `DEFAULT_DURATION_S` (30s).
     *
     * @returns {number} Durée en secondes.
     */
    function getConfiguredDuration() {
        try {
            const store = root && root.AdminStore;
            if (store && typeof store.getSiteConfig === 'function') {
                const cfg = store.getSiteConfig();
                if (cfg && Number(cfg.quizTimerSeconds) >= 5) {
                    return Math.round(Number(cfg.quizTimerSeconds));
                }
            }
        } catch { /* stockage bloqué */ }
        const rules = root && root.GameRules;
        return (rules && Number(rules.QUIZ_DURATION_S) > 0) ? Number(rules.QUIZ_DURATION_S) : DEFAULT_DURATION_S;
    }

    /**
     * Indique si le mode Défi Chronométré est autorisé globalement par l'admin.
     *
     * @returns {boolean} False uniquement si désactivé explicitement dans siteConfig.
     */
    function isAllowedByAdmin() {
        try {
            const store = root && root.AdminStore;
            if (store && typeof store.getSiteConfig === 'function') {
                const cfg = store.getSiteConfig();
                if (cfg && cfg.enableChrono === false) return false;
            }
        } catch { /* ignore */ }
        return true;
    }

    /**
     * Indique si le mode Défi Chronométré est activé par défaut pour un nouvel élève.
     *
     * @returns {boolean} Préférence admin par défaut (true sinon).
     */
    function isEnabledByDefault() {
        try {
            const store = root && root.AdminStore;
            if (store && typeof store.getSiteConfig === 'function') {
                const cfg = store.getSiteConfig();
                if (cfg && typeof cfg.chronoEnabledByDefault === 'boolean') {
                    return cfg.chronoEnabledByDefault;
                }
            }
        } catch { /* ignore */ }
        return true;
    }

    /**
     * Indique si le mode Défi Chronométré est actuellement actif pour le joueur
     * (autorisation admin + option utilisateur `modeChrono` dans DB).
     *
     * @returns {boolean} True si le chronomètre doit s'afficher et tourner.
     */
    function isEnabled() {
        if (!isAllowedByAdmin()) return false;
        try {
            const db = root && root.DB;
            if (db && typeof db.getOption === 'function') {
                const opt = db.getOption('modeChrono');
                if (opt === 'true') return true;
                if (opt === 'false') return false;
            }
        } catch { /* ignore */ }
        return isEnabledByDefault();
    }

    /* ================= 2. IDENTIFIANTS DOM & FABRIQUE D'INSTANCE ================= */

    /**
     * Résout les trois IDs DOM (`containerId`, `barId`, `textId`) à partir soit
     * d'un identifiant exact se terminant par `-container`, soit d'un préfixe
     * (ex. `'dash'` → `'dash-chrono-bar-container'`).
     *
     * @param {string} [idOrPrefix='chrono-bar-container'] - ID complet ou préfixe de modale.
     * @returns {{containerId:string, barId:string, textId:string}} Identifiants DOM associés.
     */
    function resolveIds(idOrPrefix) {
        const raw = String(idOrPrefix || 'chrono-bar-container');
        if (raw.endsWith('-container')) {
            const base = raw.slice(0, -'-container'.length);
            return {
                containerId: raw,
                barId: base,
                textId: base + '-time-text',
            };
        }
        return {
            containerId: raw + '-chrono-bar-container',
            barId: raw + '-chrono-bar',
            textId: raw + '-chrono-time-text',
        };
    }

    /**
     * Crée une instance de chronomètre autonome et réutilisable pour une modale.
     * Supporte l'injection d'horloge (`now`, `setInterval`, `clearInterval`) pour les tests.
     *
     * @param {object} [opts] - Options d'initialisation de l'instance.
     * @param {string} [opts.containerId] - ID/préfixe DOM mis à jour automatiquement à chaque tick.
     * @param {Function} [opts.onTick] - Callback par défaut appelé à chaque tick.
     * @param {Function} [opts.onExpire] - Callback par défaut appelé une seule fois à 0s.
     * @param {Function} [opts.now] - Fonction d'horodatage injectable (défaut `Date.now`).
     * @param {Function} [opts.setInterval] - Planificateur injectable.
     * @param {Function} [opts.clearInterval] - Annulateur injectable.
     * @returns {{start:Function, stop:Function, isRunning:Function, getRemaining:Function, getDuration:Function, hasExpired:Function}}
     */
    function create(opts) {
        const o = opts || {};
        const nowFn = typeof o.now === 'function' ? o.now : () => Date.now();
        const setInt = typeof o.setInterval === 'function' ? o.setInterval : setInterval;
        const clearInt = typeof o.clearInterval === 'function' ? o.clearInterval : clearInterval;
        const defaultContainerId = o.containerId || null;
        const defaultOnTick = typeof o.onTick === 'function' ? o.onTick : null;
        const defaultOnExpire = typeof o.onExpire === 'function' ? o.onExpire : null;

        let handle = null;
        let durationSec = DEFAULT_DURATION_S;
        let startTimeMs = 0;
        let remainingSec = DEFAULT_DURATION_S;
        let running = false;
        let expired = false;
        // Jeton incrémental : invalide tout tick résiduel après un stop() ou un nouveau start().
        let sessionToken = 0;

        /** Arrête le chronomètre courant et invalide le jeton de session. */
        function stop() {
            sessionToken++;
            if (handle !== null) {
                clearInt(handle);
                handle = null;
            }
            running = false;
        }

        /**
         * (Re)démarre le chronomètre pour `duration` secondes.
         * Émet un premier tick synchrone immédiat afin d'initialiser l'affichage sans flash.
         *
         * @param {number} [duration] - Durée en secondes (sinon durée configurée).
         * @param {Function} [onTickArg] - Callback de tick spécifique à ce lancement.
         * @param {Function} [onExpireArg] - Callback d'expiration spécifique à ce lancement.
         * @returns {number} Durée effective retenue (en secondes).
         */
        function start(duration, onTickArg, onExpireArg) {
            stop();
            const token = ++sessionToken;
            const tickCb = typeof onTickArg === 'function' ? onTickArg : defaultOnTick;
            const expireCb = typeof onExpireArg === 'function' ? onExpireArg : defaultOnExpire;
            const numDur = Number(duration);
            durationSec = (Number.isFinite(numDur) && numDur > 0)
                ? (numDur >= 1 ? Math.round(numDur) : numDur)
                : getConfiguredDuration();
            remainingSec = Math.ceil(durationSec);
            startTimeMs = nowFn();
            running = true;
            expired = false;

            const emit = () => {
                if (token !== sessionToken || !running) return;
                const elapsedSec = Math.max(0, (nowFn() - startTimeMs) / 1000);
                const exactLeft = Math.max(0, durationSec - elapsedSec);
                remainingSec = Math.ceil(exactLeft);
                const pct = durationSec > 0 ? Math.max(0, Math.min(100, (exactLeft / durationSec) * 100)) : 0;

                let urgentSec = 5;
                try {
                    const st = root && root.AdminStore;
                    if (st && typeof st.getSiteConfig === 'function') {
                        const cfg = st.getSiteConfig();
                        if (cfg && Number(cfg.chronoUrgentSeconds) >= 2) {
                            urgentSec = Math.min(60, Math.round(Number(cfg.chronoUrgentSeconds)));
                        }
                    }
                } catch { /* ignore */ }
                const tickPayload = {
                    remaining: remainingSec,
                    exactRemaining: exactLeft,
                    duration: durationSec,
                    percent: pct,
                    urgent: remainingSec <= urgentSec,
                    warning: remainingSec <= Math.max(urgentSec + 5, Math.round(durationSec * 0.35)),
                };

                if (defaultContainerId) {
                    updateBarDom(defaultContainerId, tickPayload);
                }
                if (typeof tickCb === 'function') {
                    tickCb(tickPayload);
                }

                if (exactLeft <= 0 && !expired) {
                    expired = true;
                    stop();
                    if (typeof expireCb === 'function') {
                        expireCb({ duration: durationSec });
                    }
                }
            };

            // Premier rendu immédiat (évite le flash ou une barre figée)
            emit();
            if (running) {
                handle = setInt(emit, TICK_MS);
            }
            return durationSec;
        }

        return {
            start,
            stop,
            isRunning: () => running,
            getRemaining: () => remainingSec,
            getDuration: () => durationSec,
            hasExpired: () => expired,
        };
    }

    /* ================= 3. RENDU HTML & MISE À JOUR DOM ================= */

    const TIMER_SVG = '<svg class="eq-icon eq-icon--cyan" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="13" r="8" fill="currentColor" fill-opacity="0.18"/><path d="M12 9v4l2.5 2M9 3h6M12 3v2"/></svg>';

    /**
     * Construit le HTML standard de la barre de chronomètre pour une modale de quiz.
     *
     * @param {string} [idOrPrefix] - ID complet ou préfixe résolu via `resolveIds()`.
     * @param {number} [durationSec] - Durée initiale affichée (sinon `getConfiguredDuration()`).
     * @returns {string} Fragment HTML de la barre chronomètre.
     */
    function renderBarHtml(idOrPrefix, durationSec) {
        const ids = resolveIds(idOrPrefix);
        const d = Math.max(1, Math.round(Number(durationSec) || getConfiguredDuration()));
        const icon = (root && root.EduIcons && typeof root.EduIcons.svg === 'function')
            ? root.EduIcons.svg('timer', { size: 15, tone: 'cyan' })
            : TIMER_SVG;
        return `
            <div id="${ids.containerId}" class="quiz-chrono-container" role="timer" aria-live="off">
                <div class="quiz-chrono-header">
                    <span class="quiz-chrono-title">${icon} Mode Défi Chronométré</span>
                    <span id="${ids.textId}" class="quiz-chrono-label">${icon}<span class="quiz-chrono-sec">${d}s</span></span>
                </div>
                <div class="quiz-chrono-track">
                    <div id="${ids.barId}" class="quiz-chrono-fill" style="width:100%;"></div>
                </div>
            </div>`;
    }

    /** Cache de références DOM par clé, invalidé automatiquement si le nœud est démonté (`isConnected`). */
    const _domRefCache = new Map();

    /**
     * Met à jour visuellement la largeur de la barre, le décompte et les classes
     * d'alerte (`is-warning`, `is-urgent`) dans le DOM.
     *
     * @param {string} idOrPrefix - ID complet ou préfixe de la barre.
     * @param {{percent:number, remaining:number, warning?:boolean, urgent?:boolean}} tick - Données du tick courant.
     */
    function updateBarDom(idOrPrefix, tick) {
        if (typeof document === 'undefined' || !tick) return;
        const key = String(idOrPrefix || 'chrono-bar-container');
        let refs = _domRefCache.get(key);
        // Si la modale a été re-rendue, les anciens nœuds ne sont plus connectés : on ré-interroge le DOM.
        if (!refs || !refs.container || !refs.container.isConnected) {
            const ids = resolveIds(key);
            const container = document.getElementById(ids.containerId);
            const bar = document.getElementById(ids.barId);
            const text = document.getElementById(ids.textId);
            const secEl = text ? text.querySelector('.quiz-chrono-sec') : null;
            refs = { container, bar, text, secEl };
            if (container && container.isConnected) _domRefCache.set(key, refs);
            else _domRefCache.delete(key);
        }
        const { container, bar, text, secEl } = refs;
        if (bar) bar.style.width = tick.percent.toFixed(1) + '%';
        if (secEl) secEl.textContent = Math.max(0, tick.remaining) + 's';
        else if (text) text.textContent = Math.max(0, tick.remaining) + 's';
        if (container) {
            container.classList.toggle('is-warning', Boolean(tick.warning) && !tick.urgent);
            container.classList.toggle('is-urgent', Boolean(tick.urgent));
        }
    }

    return Object.freeze({
        DEFAULT_DURATION_S,
        getConfiguredDuration,
        isAllowedByAdmin,
        isEnabledByDefault,
        isEnabled,
        create,
        renderBarHtml,
        updateBarDom,
    });
});
