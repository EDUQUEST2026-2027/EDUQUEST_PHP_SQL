/* ==========================================================================
   SERVER-SYNC.JS — EDUQUEST v3.0.0
   Pont bidirectionnel SQL-First entre le client (localStorage) et MySQL (PHP).

   RÔLE ARCHITECTURAL :
   1. Priorité SQL : au chargement, PHP injecte window.EDUQUEST_SERVER
      ({ dbMode, apiBase, csrf, user, state, catalog, questions, generatedAt }).
      En mode `dbMode === 'sql'`, l'état serveur prévaut sur localStorage pour
      garantir la persistance push-safe des réglages administrateur.
   2. Interception transparente : chaque écriture/suppression du jeu sur une
      clé synchronisable « eduquest_* » du compte connecté (ou globale admin)
      est mise en file d'attente persistée puis transmise par lots à
      api/sync.php (débounce + envoi keepalive à la fermeture de page).
   3. Résilience hors-ligne & anti-écrasement : la file d'attente survit aux
      rechargements et coupures réseau ; une clé en attente n'est jamais
      écrasée par un état serveur antérieur.

   DÉPENDANCES : window.EDUQUEST_SERVER (injecté par PHP), window.localStorage
   EXPORTS     : window.EduSync (consommé par db.js, ai-provider.js, app.js, admin)
   ========================================================================== */
(function () {
    'use strict';

    /* ================= 1. CONFIGURATION, CONSTANTES & ÉTAT INTERNE ================= */

    const CFG = window.EDUQUEST_SERVER;
    if (!CFG || !CFG.apiBase) return;

    let LS;
    try { LS = window.localStorage; } catch (_) { return; }
    if (!LS) return;

    // Références aux méthodes natives capturées AVANT le monkey-patching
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
    let adminPanelUnlocked = Boolean(CFG.adminPanelUnlocked);
    let scope = user ? scopeOf(user.email) : null;
    let dbMode = CFG.dbMode === 'sql' ? 'sql' : 'fallback';
    let catalog = (CFG.catalog && typeof CFG.catalog === 'object') ? CFG.catalog : null;
    const isPartialBridge = Boolean(CFG.partialState);
    let fallbackBankPromise = null;
    let refreshSessionPromise = null;
    let flushTimer = null;
    let flushing = false;
    let inFlightFlush = null;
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

    /** @param {string} k @returns {string|null} */
    function get(k) { try { return rawGet.call(LS, k); } catch (_) { return null; } }
    /** @param {string} k @param {string} v */
    function set(k, v) { try { rawSet.call(LS, k, v); } catch (_) { } }
    /** @param {string} k */
    function del(k) { try { rawRemove.call(LS, k); } catch (_) { } }

    /** @returns {Record<string, number>} */
    function readPending() {
        try { return JSON.parse(get(PENDING_KEY) || '{}') || {}; } catch (_) { return {}; }
    }

    /** @param {Record<string, number>} p */
    function writePending(p) {
        if (Object.keys(p).length) set(PENDING_KEY, JSON.stringify(p));
        else del(PENDING_KEY);
    }

    /**
     * Détermine si une clé appartient au périmètre personnel d'un compte donné.
     *
     * @param {string} k - Clé localStorage à tester.
     * @param {string|null} [sc] - Scope explicite (par défaut celui du joueur connecté).
     * @returns {boolean}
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
     * @returns {boolean}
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
     * @param {{username:string, email:string, role?:string}|null} u
     */
    function writeSession(u) {
        if (u) {
            const normRole = u.role === 'admin' ? 'admin' : (u.role === 'enseignant' ? 'enseignant' : 'eleve');
            set(SESSION_KEY, JSON.stringify({
                token: 'php-session', server: true,
                username: u.username, email: u.email, role: normRole,
            }));
        } else {
            del(SESSION_KEY);
        }
    }

    /**
     * Récupère un jeton CSRF frais et restaure silencieusement la session jeu
     * (via le cookie persistant HttpOnly `EDUQUEST_REM`) après une longue veille.
     *
     * @returns {Promise<{ok:boolean, csrf?:string, user?:object|null, adminPanelUnlocked?:boolean}>}
     */
    async function refreshSession() {
        if (refreshSessionPromise) return refreshSessionPromise;
        refreshSessionPromise = (async () => {
            try {
                const res = await fetch(CFG.apiBase + 'session.php', {
                    method: 'GET',
                    credentials: 'same-origin',
                    cache: 'no-store',
                });
                const data = await res.json().catch(() => null);
                if (!res.ok || !data || !data.ok) return { ok: false };
                if (typeof data.csrf === 'string' && data.csrf.trim()) {
                    csrf = data.csrf.trim();
                    CFG.csrf = csrf;
                }
                if (typeof data.adminPanelUnlocked === 'boolean') {
                    adminPanelUnlocked = data.adminPanelUnlocked;
                    CFG.adminPanelUnlocked = adminPanelUnlocked;
                }
                if (data.user) {
                    user = { ...data.user };
                    scope = scopeOf(user.email);
                    CFG.user = { ...user };
                    writeSession(user);
                }
                return { ok: true, csrf, user: user ? { ...user } : null, adminPanelUnlocked };
            } catch (_) {
                return { ok: false };
            } finally {
                refreshSessionPromise = null;
            }
        })();
        return refreshSessionPromise;
    }

    /**
     * Applique l'état renvoyé par MySQL dans localStorage (priorité SQL stricte) :
     * - Pour un non-admin, les clés globales (`eduquest_admin_data`, etc.) issues
     *   de SQL écrasent systématiquement tout reliquat localStorage.
     * - Les clés en attente d'envoi légitime du compte connecté sont préservées.
     *
     * @param {Record<string, string>|null} state - Clés/valeurs provenant de MySQL.
     * @param {number} [generatedAt] - Horodatage serveur (ms).
     * @param {boolean} [partial] - Si true (pages légères), ne purge pas les clés utilisateur absentes.
     * @returns {boolean} False si l'instantané est plus ancien que le dernier stamp connu.
     */
    function applyState(state, generatedAt, partial) {
        const incoming = state || {};
        const pending = readPending();
        const isAdminUser = Boolean(user && user.role === 'admin');
        const keepMissingUserKeys = Boolean(partial);

        // Un utilisateur non-admin ne peut jamais bloquer les clés globales serveur
        if (!isAdminUser) {
            let cleaned = false;
            GLOBAL_KEYS.forEach(gk => {
                if (pending[gk] !== undefined) {
                    delete pending[gk];
                    cleaned = true;
                }
            });
            if (cleaned) writePending(pending);
        }

        const stamp = parseInt(get(STAMP_KEY) || '0', 10) || 0;
        if (generatedAt && stamp && generatedAt < stamp) {
            // En mode SQL, applique quand même les clés globales serveur pour refléter les réglages admin
            if (dbMode === 'sql') {
                GLOBAL_KEYS.forEach(gk => {
                    if (pending[gk] === undefined && typeof incoming[gk] === 'string') {
                        set(gk, incoming[gk]);
                    }
                });
                if (typeof window !== 'undefined' && window.AdminStore && typeof window.AdminStore.invalidateCache === 'function') {
                    try { window.AdminStore.invalidateCache(); } catch (_) { }
                }
            }
            return false;
        }

        Object.keys(incoming).forEach(k => {
            if (pending[k] === undefined && typeof incoming[k] === 'string') set(k, incoming[k]);
        });
        const stale = [];
        for (let i = 0; i < LS.length; i++) {
            const k = LS.key(i);
            if (!k || pending[k] !== undefined || Object.prototype.hasOwnProperty.call(incoming, k)) continue;
            if (!keepMissingUserKeys && (GLOBAL_KEYS.indexOf(k) !== -1 || isUserKey(k))) stale.push(k);
        }
        stale.forEach(del);
        if (generatedAt && !keepMissingUserKeys) set(STAMP_KEY, String(generatedAt));
        if (typeof window !== 'undefined' && window.AdminStore && typeof window.AdminStore.invalidateCache === 'function') {
            try { window.AdminStore.invalidateCache(); } catch (_) { }
        }
        return true;
    }

    /* ================= 4. ENVOI PAR LOTS : LOCALSTORAGE → API/SYNC.PHP ================= */

    /** @param {string} k */
    function markPending(k) {
        const p = readPending();
        p[k] = ++seq;
        writePending(p);
        scheduleFlush();
    }

    /** @param {number} [delay=700] */
    function scheduleFlush(delay) {
        if (flushTimer) clearTimeout(flushTimer);
        flushTimer = setTimeout(() => { flushTimer = null; flush(); }, typeof delay === 'number' ? delay : 700);
    }

    /**
     * Transmet au serveur (`api/sync.php`) toutes les clés synchronisables en attente.
     *
     * @param {{keepalive?:boolean}} [opts]
     * @returns {Promise<{ok:boolean, status?:number, error?:string, applied?:string[], ignored?:string[]}>}
     */
    async function flush(opts) {
        if (!user) return { ok: true, applied: [], ignored: [] };
        const isKeepalive = Boolean(opts && opts.keepalive);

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
        const sendSync = async () => {
            const body = JSON.stringify({ csrf, changes });
            const res = await fetch(CFG.apiBase + 'sync.php', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
                body,
                keepalive: isKeepalive && body.length < 60000,
            });
            const data = await res.json().catch(() => null);
            return { res, data };
        };

        const run = (async () => {
            flushing = true;
            try {
                let { res, data } = await sendSync();
                // Si la session PHP /tmp a été purgée après veille prolongée (HTTP 419),
                // rafraîchit silencieusement le jeton CSRF via le cookie persistant et réessaie une fois.
                if (res.status === 419 && !isKeepalive) {
                    const ref = await refreshSession();
                    if (ref && ref.ok) {
                        ({ res, data } = await sendSync());
                    }
                }
                if (!res.ok || !data || !data.ok) {
                    const errMsg = data && typeof data.error === 'string' ? data.error : undefined;
                    return { ok: false, status: res.status, error: errMsg };
                }
                const applied = Array.isArray(data.applied) ? data.applied : [];
                const ignored = Array.isArray(data.ignored) ? data.ignored : [];
                const done = applied.concat(ignored);
                const p = readPending();
                done.forEach(k => { if (p[k] === sent[k]) delete p[k]; });
                writePending(p);
                if (data.serverTime) set(STAMP_KEY, String(data.serverTime));
                if (Object.keys(p).some(isSyncable)) scheduleFlush();
                return { ok: true, applied, ignored };
            } catch (_) {
                scheduleFlush(5000);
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

    /**
     * Appelle un endpoint PHP (`api/<file>`) en POST JSON avec le jeton CSRF courant.
     *
     * @param {string} file - Nom du script dans `api/` (ex. `'quiz.php'`, `'questions.php'`).
     * @param {Object} [payload] - Corps JSON envoyé.
     * @returns {Promise<Object>} Réponse JSON décodée.
     */
    async function postApi(file, payload, _retried) {
        const res = await fetch(CFG.apiBase + file, {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
                'Content-Type': 'application/json',
                'X-CSRF-Token': csrf,
            },
            body: JSON.stringify(Object.assign({ csrf }, payload || {})),
        });
        const data = await res.json().catch(() => null);
        if (res.status === 419 && !_retried) {
            const ref = await refreshSession();
            if (ref && ref.ok) {
                return postApi(file, payload, true);
            }
        }
        if (data && typeof data.csrf === 'string' && data.csrf.trim()) {
            csrf = data.csrf.trim();
            CFG.csrf = csrf;
        }
        if (data && typeof data.adminPanelUnlocked === 'boolean') {
            adminPanelUnlocked = data.adminPanelUnlocked;
            CFG.adminPanelUnlocked = adminPanelUnlocked;
        }
        if (!res.ok) {
            const err = new Error((data && data.error) || ('HTTP ' + res.status));
            err.status = res.status;
            err.data = data;
            throw err;
        }
        return data || { ok: true };
    }

    /* ================= 5. CHARGEMENT PARESSEUX DU SECOURS JS (~1,17 Mo) ================= */

    /**
     * Injecte un script local dans le document une seule fois.
     *
     * @param {string} src - Chemin relatif du script JS.
     * @returns {Promise<void>}
     */
    function loadScriptOnce(src) {
        return new Promise((resolve, reject) => {
            const existing = document.querySelector(`script[data-eq-lazy="${src}"]`);
            if (existing && existing.dataset.eqLoaded === '1') {
                resolve();
                return;
            }
            const s = document.createElement('script');
            const v = CFG.version ? ('?v=' + encodeURIComponent(String(CFG.version))) : '';
            s.src = src + v;
            s.async = false;
            s.dataset.eqLazy = src;
            s.onload = () => { s.dataset.eqLoaded = '1'; resolve(); };
            s.onerror = () => reject(new Error('Impossible de charger ' + src));
            (document.body || document.head).appendChild(s);
        });
    }

    /**
     * Charge à la demande les banques JS de secours (`question-expander.js` puis
     * `question-bank.js`) uniquement lorsqu'elles sont nécessaires (mode secours SQL,
     * complément local de quiz ou import admin).
     *
     * @returns {Promise<Object|null>} Instance globale `window.QuestionBank` ou null.
     */
    function loadFallbackQuestionBank() {
        if (typeof window !== 'undefined' && window.QuestionBank) {
            return Promise.resolve(window.QuestionBank);
        }
        if (fallbackBankPromise) return fallbackBankPromise;
        fallbackBankPromise = (async () => {
            try {
                if (typeof window.QuestionExpander === 'undefined') {
                    await loadScriptOnce('js/core/question-expander.js');
                }
                if (typeof window.QuestionBank === 'undefined') {
                    await loadScriptOnce('js/question-bank.js');
                }
                return window.QuestionBank || null;
            } catch (err) {
                fallbackBankPromise = null;
                console.warn('[EduSync] Chargement différé de la banque JS de secours impossible :', err);
                return null;
            }
        })();
        return fallbackBankPromise;
    }

    window.ensureFallbackQuestionBank = loadFallbackQuestionBank;

    /* ================= 6. INTERCEPTION DU PROTOTYPE STORAGE ================= */

    proto.setItem = function (k, v) {
        rawSet.call(this, k, v);
        if (this === LS && isSyncable(String(k))) markPending(String(k));
    };
    proto.removeItem = function (k) {
        rawRemove.call(this, k);
        if (this === LS && isSyncable(String(k))) markPending(String(k));
    };

    /* ================= 6. DÉMARRAGE, CYCLE DE VIE & API PUBLIQUE ================= */

    applyState(CFG.state, CFG.generatedAt, isPartialBridge);
    writeSession(user);
    if (Object.keys(readPending()).length) scheduleFlush(300);

    window.addEventListener('pagehide', () => { flush({ keepalive: true }); });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flush({ keepalive: true });
    });

    /**
     * API globale exposée sur `window.EduSync`.
     */
    window.EduSync = {
        /** @returns {'sql'|'fallback'} Mode de stockage actif. */
        get dbMode() { return dbMode; },
        /** @returns {boolean} True lorsque la base SQL est active et prioritaire. */
        get isSqlMode() { return dbMode === 'sql'; },
        /** @returns {Object|null} Catalogue SQL (niveaux, filières, matières, siteConfig, aiConfig). */
        get catalog() { return catalog; },
        /**
         * Met à jour le catalogue SQL en mémoire (ex. après modification en panneau admin)
         * et invalide le cache d'AdminStore.
         *
         * @param {Object|null} nextCatalog
         */
        setCatalog(nextCatalog) {
            catalog = (nextCatalog && typeof nextCatalog === 'object') ? nextCatalog : null;
            CFG.catalog = catalog;
            if (typeof window !== 'undefined' && window.AdminStore && typeof window.AdminStore.invalidateCache === 'function') {
                try { window.AdminStore.invalidateCache(); } catch (_) { }
            }
        },
        /** @returns {object|null} Copie défensive du profil utilisateur connecté. */
        get user() { return user ? { ...user } : null; },
        /** @returns {string} Jeton CSRF actif pour les appels API PHP. */
        get csrf() { return csrf; },
        /** @param {string} nextCsrf */
        setCsrf(nextCsrf) {
            if (typeof nextCsrf === 'string' && nextCsrf.trim()) {
                csrf = nextCsrf.trim();
                CFG.csrf = csrf;
            }
        },
        /** @returns {boolean} True si le panneau administrateur est actuellement déverrouillé côté serveur. */
        get adminPanelUnlocked() { return adminPanelUnlocked; },
        /** @param {boolean} val */
        setAdminPanelUnlocked(val) {
            adminPanelUnlocked = Boolean(val);
            CFG.adminPanelUnlocked = adminPanelUnlocked;
        },
        /** @returns {string} URL de base des endpoints PHP (`api/`). */
        get apiBase() { return CFG.apiBase; },
        flush,
        postApi,
        refreshSession,
        loadFallbackQuestionBank,
        /**
         * Bascule l'utilisateur connecté et applique l'état renvoyé par le serveur.
         *
         * @param {object|null} nextUser
         * @param {Record<string, string>} [state]
         * @param {number} [generatedAt]
         */
        setUser(nextUser, state, generatedAt) {
            const prevScope = scope;
            user = nextUser ? { ...nextUser } : null;
            scope = user ? scopeOf(user.email) : null;
            if (!user && prevScope) {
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
