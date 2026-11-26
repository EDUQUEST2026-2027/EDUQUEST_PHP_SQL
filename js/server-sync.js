/* ==========================================================================
   SERVER-SYNC.JS — EDUQUEST v2.1.2
   Pont bidirectionnel entre le stockage client (localStorage) et MySQL (PHP).

   RÔLE ARCHITECTURAL :
   1. Hydratation initiale : au chargement, PHP injecte window.EDUQUEST_SERVER
      ({ apiBase, csrf, user, state, generatedAt }). L'état lu en base est
      recopié dans localStorage AVANT le démarrage de db.js / app.js afin que
      le moteur de jeu lise de manière transparente les données SQL.
   2. Interception transparente : chaque écriture/suppression du jeu sur une
      clé synchronisable « eduquest_* » du compte connecté (ou globale admin)
      est mise en file d'attente persistée puis transmise par lots à
      api/sync.php (débounce + envoi keepalive à la fermeture de page).
   3. Résilience hors-ligne & anti-écrasement : la file d'attente survit aux
      rechargements et coupures réseau ; une clé en attente n'est jamais
      écrasée par un état serveur antérieur (protégé par horodatage STAMP_KEY).

   Les joueurs invités (non connectés) jouent exclusivement en local.

   DÉPENDANCES : window.EDUQUEST_SERVER (injecté par PHP), window.localStorage
   EXPORTS     : window.EduSync (consommé par js/db.js et js/ai-provider.js)

   SOMMAIRE :
   1. Configuration, constantes & état interne
   2. Primitives d'accès brut & filtrage des clés
   3. Hydratation : base SQL → localStorage
   4. Envoi par lots : localStorage → api/sync.php
   5. Interception du prototype Storage
   6. Démarrage, cycle de vie & API publique window.EduSync
   ========================================================================== */
(function () {
    'use strict';

    /* ================= 1. CONFIGURATION, CONSTANTES & ÉTAT INTERNE ================= */

    const CFG = window.EDUQUEST_SERVER;
    if (!CFG || !CFG.apiBase) return;

    let LS;
    try { LS = window.localStorage; } catch (_) { return; }
    if (!LS) return;

    // Références aux méthodes natives capturées AVANT le monkey-patching afin
    // d'éviter toute boucle infinie lors de l'hydratation ou de la gestion de file.
    const proto = Object.getPrototypeOf(LS);
    const rawSet = proto.setItem;
    const rawRemove = proto.removeItem;
    const rawGet = proto.getItem;

    const PENDING_KEY = 'eduquest_sync_pending';
    const STAMP_KEY = 'eduquest_sync_stamp';
    const SESSION_KEY = 'eduquest_session';
    /** Clés globales réservées exclusivement aux comptes administrateur. */
    const GLOBAL_KEYS = ['eduquest_admin_data', 'eduquest_admin_security', 'eduquest_admin_audit'];
    /** Préfixes exacts des clés isolées par compte joueur (`<prefix><scope>`). */
    const USER_EXACT_PREFIXES = [
        'eduquest_opts_', 'eduquest_niveau_', 'eduquest_filiere_', 'eduquest_quests_',
        'eduquest_boosters_', 'eduquest_boosters_history_', 'eduquest_streak_',
        'eduquest_attempts_', 'eduquest_adaptive_',
    ];

    let user = CFG.user || null;
    let csrf = String(CFG.csrf || '');
    let scope = user ? scopeOf(user.email) : null;
    let flushTimer = null;
    let flushing = false;
    let inFlightFlush = null;
    // Numéro de séquence monotone : identifie chaque version locale d'une clé en file
    // afin de ne supprimer de la file que les versions effectivement acquittées.
    let seq = Date.now();

    /* ================= 2. PRIMITIVES D'ACCÈS BRUT & FILTRAGE DES CLÉS ================= */

    /**
     * Calcule l'identifiant de portée (scope) localStorage dérivé de l'email.
     * Doit rester strictement identique au calcul effectué par js/db.js et PHP.
     *
     * @param {string} email - Adresse email du compte utilisateur.
     * @returns {string} Préfixe normalisé de la forme `u_<identifiant>`.
     */
    function scopeOf(email) {
        return 'u_' + String(email || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '_');
    }

    /**
     * Lit une clé dans localStorage via la méthode native (sans interception).
     *
     * @param {string} k - Nom de la clé.
     * @returns {string|null} Valeur stockée ou null si absente / stockage bloqué.
     */
    function get(k) { try { return rawGet.call(LS, k); } catch (_) { return null; } }

    /**
     * Écrit une clé dans localStorage via la méthode native (sans déclencher markPending).
     *
     * @param {string} k - Nom de la clé.
     * @param {string} v - Valeur sérialisée.
     */
    function set(k, v) { try { rawSet.call(LS, k, v); } catch (_) { } }

    /**
     * Supprime une clé dans localStorage via la méthode native (sans déclencher markPending).
     *
     * @param {string} k - Nom de la clé à supprimer.
     */
    function del(k) { try { rawRemove.call(LS, k); } catch (_) { } }

    /**
     * Lit la table des clés en attente d'envoi (`{ [key]: seqNumber }`).
     *
     * @returns {Record<string, number>} Dictionnaire des clés en attente.
     */
    function readPending() {
        try { return JSON.parse(get(PENDING_KEY) || '{}') || {}; } catch (_) { return {}; }
    }

    /**
     * Persiste la file d'attente ou la supprime complètement si elle est vide.
     *
     * @param {Record<string, number>} p - Dictionnaire mis à jour des clés en attente.
     */
    function writePending(p) {
        if (Object.keys(p).length) set(PENDING_KEY, JSON.stringify(p));
        else del(PENDING_KEY);
    }

    /**
     * Détermine si une clé appartient au périmètre personnel d'un compte donné
     * (préfixe exact ou clé de progression par matière `eduquest_prog_<scope>_*`).
     *
     * @param {string} k - Clé localStorage à tester.
     * @param {string|null} [sc] - Scope explicite (par défaut celui du joueur connecté).
     * @returns {boolean} True si la clé relève de ce compte.
     */
    function isUserKey(k, sc) {
        const s = sc === undefined ? scope : sc;
        if (!s) return false;
        if (USER_EXACT_PREFIXES.some(p => k === p + s)) return true;
        return k.indexOf('eduquest_prog_' + s + '_') === 0;
    }

    /**
     * Indique si une clé doit être synchronisée avec le serveur pour l'utilisateur courant.
     * Les clés GLOBAL_KEYS ne sont autorisées qu'en rôle administrateur.
     *
     * @param {string} k - Clé localStorage à vérifier.
     * @returns {boolean} True si la clé est éligible à la synchronisation.
     */
    function isSyncable(k) {
        if (!user) return false;
        if (GLOBAL_KEYS.indexOf(k) !== -1) return user.role === 'admin';
        return isUserKey(k);
    }

    /* ================= 3. HYDRATATION : BASE SQL → LOCALSTORAGE ================= */

    /**
     * Synchronise la clé `eduquest_session` lue par js/db.js avec l'utilisateur PHP courant.
     *
     * @param {{username:string, email:string, role?:string}|null} u - Utilisateur connecté ou null.
     */
    function writeSession(u) {
        if (u) {
            set(SESSION_KEY, JSON.stringify({
                token: 'php-session', server: true,
                username: u.username, email: u.email, role: u.role === 'admin' ? 'admin' : 'eleve',
            }));
        } else {
            del(SESSION_KEY);
        }
    }

    /**
     * Applique l'état renvoyé par le serveur dans localStorage (les clés absentes
     * côté serveur sont purgées localement), tout en préservant strictement les
     * clés présentes dans la file d'attente locale.
     *
     * @param {Record<string, string>|null} state - Clés/valeurs provenant de MySQL.
     * @param {number} [generatedAt] - Horodatage serveur (ms/s) pour rejeter un cache périmé.
     * @returns {boolean} False si l'instantané est plus ancien que le dernier stamp connu.
     */
    function applyState(state, generatedAt) {
        const stamp = parseInt(get(STAMP_KEY) || '0', 10) || 0;
        if (generatedAt && stamp && generatedAt < stamp) {
            return false; // page servie depuis un cache plus ancien que nos dernières données
        }
        const pending = readPending();
        const incoming = state || {};
        Object.keys(incoming).forEach(k => {
            if (pending[k] === undefined && typeof incoming[k] === 'string') set(k, incoming[k]);
        });
        // Collecte puis suppression différée (évite de muter LS pendant son itération par index)
        const stale = [];
        for (let i = 0; i < LS.length; i++) {
            const k = LS.key(i);
            if (!k || pending[k] !== undefined || Object.prototype.hasOwnProperty.call(incoming, k)) continue;
            if (GLOBAL_KEYS.indexOf(k) !== -1 || isUserKey(k)) stale.push(k);
        }
        stale.forEach(del);
        if (generatedAt) set(STAMP_KEY, String(generatedAt));
        // Invalide le cache mémoire d'AdminStore pour refléter immédiatement la configuration SQL
        if (typeof window !== 'undefined' && window.AdminStore && typeof window.AdminStore.invalidateCache === 'function') {
            try { window.AdminStore.invalidateCache(); } catch (_) { }
        }
        return true;
    }

    /* ================= 4. ENVOI PAR LOTS : LOCALSTORAGE → API/SYNC.PHP ================= */

    /**
     * Enregistre une clé modifiée dans la file persistée avec un numéro de séquence
     * unique et planifie un envoi groupé (débounce).
     *
     * @param {string} k - Clé localStorage venant d'être modifiée ou supprimée.
     */
    function markPending(k) {
        const p = readPending();
        p[k] = ++seq;
        writePending(p);
        scheduleFlush();
    }

    /**
     * Planifie (ou replanifie) l'envoi de la file d'attente après un court délai
     * pour regrouper plusieurs écritures consécutives en une seule requête HTTP.
     *
     * @param {number} [delay=700] - Délai avant exécution de flush() en millisecondes.
     */
    function scheduleFlush(delay) {
        if (flushTimer) clearTimeout(flushTimer);
        flushTimer = setTimeout(() => { flushTimer = null; flush(); }, typeof delay === 'number' ? delay : 700);
    }

    /**
     * Transmet au serveur (`api/sync.php`) toutes les clés synchronisables en attente.
     * Sérialise proprement les appels concurrents (attend l'envoi en cours puis relance
     * immédiatement une passe si de nouvelles clés ont été ajoutées entre-temps) afin
     * qu'une sauvegarde explicite (`await EduSync.flush()`) n'échoue jamais par collision.
     *
     * @param {{keepalive?:boolean}} [opts] - Options d'envoi (`keepalive` sur fermeture d'onglet).
     * @returns {Promise<{ok:boolean, status?:number, error?:string, applied?:string[], ignored?:string[]}>}
     */
    async function flush(opts) {
        if (!user) return { ok: true, applied: [], ignored: [] };
        const isKeepalive = Boolean(opts && opts.keepalive);

        // Si un flush normal est déjà en cours, on l'attend puis on vérifie s'il reste des clés en attente
        if (flushing && !isKeepalive) {
            if (inFlightFlush) {
                try { await inFlightFlush; } catch (_) { }
            }
            const remaining = Object.keys(readPending()).filter(isSyncable);
            if (!remaining.length) return { ok: true, applied: [], ignored: [] };
        }

        if (flushTimer) {
            clearTimeout(flushTimer);
            flushTimer = null;
        }

        const pending = readPending();
        const keys = Object.keys(pending).filter(isSyncable);
        // Les clés qui ne concernent plus le compte connecté sont abandonnées
        const dropped = Object.keys(pending).filter(k => keys.indexOf(k) === -1);
        if (dropped.length) {
            const p = readPending();
            dropped.forEach(k => { delete p[k]; });
            writePending(p);
        }
        if (!keys.length) return { ok: true, applied: [], ignored: [] };

        const sent = {};
        const changes = {};
        keys.forEach(k => { sent[k] = pending[k]; changes[k] = get(k); });
        const body = JSON.stringify({ csrf, changes });

        const run = (async () => {
            flushing = true;
            try {
                const res = await fetch(CFG.apiBase + 'sync.php', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
                    body,
                    // La spécification Fetch limite keepalive à ~64 Ko par requête.
                    keepalive: isKeepalive && body.length < 60000,
                });
                const data = await res.json().catch(() => null);
                if (!res.ok || !data || !data.ok) {
                    const errMsg = data && typeof data.error === 'string' ? data.error : undefined;
                    return { ok: false, status: res.status, error: errMsg };
                }
                const applied = Array.isArray(data.applied) ? data.applied : [];
                const ignored = Array.isArray(data.ignored) ? data.ignored : [];
                const done = applied.concat(ignored);
                const p = readPending();
                // N'efface une clé de la file que si aucune écriture plus récente n'a eu lieu.
                done.forEach(k => { if (p[k] === sent[k]) delete p[k]; });
                writePending(p);
                if (data.serverTime) set(STAMP_KEY, String(data.serverTime));
                if (Object.keys(p).some(isSyncable)) scheduleFlush();
                return { ok: true, applied, ignored };
            } catch (_) {
                scheduleFlush(5000); // réseau indisponible : nouvel essai plus tard
                return { ok: false, error: 'Réseau indisponible.' };
            } finally {
                flushing = false;
            }
        })();

        inFlightFlush = run;
        const result = await run;
        if (inFlightFlush === run) inFlightFlush = null;
        return result;
    }

    /* ================= 5. INTERCEPTION DU PROTOTYPE STORAGE ================= */

    // Intercepte setItem/removeItem uniquement sur l'instance window.localStorage
    // (sessionStorage partage le même prototype Storage et doit rester intact).
    proto.setItem = function (k, v) {
        rawSet.call(this, k, v);
        if (this === LS && isSyncable(String(k))) markPending(String(k));
    };
    proto.removeItem = function (k) {
        rawRemove.call(this, k);
        if (this === LS && isSyncable(String(k))) markPending(String(k));
    };

    /* ================= 6. DÉMARRAGE, CYCLE DE VIE & API PUBLIQUE ================= */

    if (applyState(CFG.state, CFG.generatedAt)) {
        writeSession(user);
    }
    // Reprise automatique d'une file résiduelle issue d'une session interrompue
    if (Object.keys(readPending()).length) scheduleFlush(300);

    // Déclenchement fiable sur fermeture/navigation ou passage en arrière-plan (mobile/PWA)
    window.addEventListener('pagehide', () => { flush({ keepalive: true }); });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flush({ keepalive: true });
    });

    /**
     * API globale exposée sur `window.EduSync` pour piloter l'authentification
     * sans rechargement (js/db.js) et fournir le jeton CSRF courant (js/ai-provider.js).
     */
    window.EduSync = {
        /** @returns {object|null} Copie défensive du profil utilisateur connecté. */
        get user() { return user ? { ...user } : null; },
        /** @returns {string} Jeton CSRF actif pour les appels API PHP. */
        get csrf() { return csrf; },
        /**
         * Met à jour le jeton CSRF courant (ex. après connexion ou rotation de session).
         *
         * @param {string} nextCsrf - Nouveau jeton CSRF non vide.
         */
        setCsrf(nextCsrf) {
            if (typeof nextCsrf === 'string' && nextCsrf.trim()) {
                csrf = nextCsrf.trim();
                CFG.csrf = csrf;
            }
        },
        /** @returns {string} URL de base des endpoints PHP (`api/`). */
        get apiBase() { return CFG.apiBase; },
        flush,
        /**
         * Bascule l'utilisateur connecté et applique l'état renvoyé par le serveur.
         * En cas de déconnexion, purge les clés locales déjà synchronisées du compte
         * précédent afin d'éviter toute fuite de données sur un poste partagé.
         *
         * @param {object|null} nextUser - Nouveau compte connecté, ou null lors d'une déconnexion.
         * @param {Record<string, string>} [state] - État serveur à hydrater pour le nouveau compte.
         * @param {number} [generatedAt] - Horodatage serveur associé à `state`.
         */
        setUser(nextUser, state, generatedAt) {
            const prevScope = scope;
            user = nextUser ? { ...nextUser } : null;
            scope = user ? scopeOf(user.email) : null;
            if (!user && prevScope) {
                // Déconnexion : les données du compte restent en base, on nettoie ce poste
                // (sauf les modifications pas encore envoyées, renvoyées à la prochaine connexion)
                const pending = readPending();
                const mine = [];
                for (let i = 0; i < LS.length; i++) {
                    const k = LS.key(i);
                    if (k && pending[k] === undefined && isUserKey(k, prevScope)) mine.push(k);
                }
                mine.forEach(del);
            }
            if (user && state) applyState(state, generatedAt);
            writeSession(user);
        },
        applyState,
    };
})();
