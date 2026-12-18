/* ==========================================================================
   DB.JS — EDUQUEST v3.4.0
   Couche d'abstraction Persistance & Sécurité (LocalStorage / PHP-MySQL / API REST).

   RÔLE ARCHITECTURAL :
   Point d'entrée unique `DB` entre l'interface frontend (`app.js`, `admin.js`,
   pages PHP/HTML) et le stockage des données joueur, de la progression, de la
   gamification et de la sécurité d'administration.

   FONCTIONNEMENT MULTI-MODES :
   ┌─────────────────────────────────────────────────────────────────────────┐
   │ 1. MODE SERVEUR PHP / MySQL (actif quand `window.EDUQUEST_SERVER` est   │
   │    injecté par PHP)                                                     │
   │    → Auth, membres, PIN admin et verrouillage passent par `api/*.php`   │
   │      avec jeton CSRF (`X-CSRF-Token`) et synchronisation `window.EduSync`.│
   │ 2. MODE LOCALSTORAGE (par défaut sans serveur, 100 % autonome)          │
   │    → Données isolées par utilisateur via `_userScope()` (`u_<email>` ou │
   │      `guest`) ; mots de passe et PIN hashés PBKDF2-SHA256 + migration.  │
   │ 3. MODE API REST GÉNÉRIQUE (optionnel si `API_URL` est défini)          │
   │    → Requêtes fetch() avec Bearer JWT ; le localStorage sert de cache.  │
   └─────────────────────────────────────────────────────────────────────────┘

   DÉPENDANCES & EXPORTS :
     - Dépendances optionnelles : `window.EDUQUEST_SERVER`, `window.EduSync`
     - Exports                  : `window.DB`, `globalThis.DB`, `module.exports`

   SOMMAIRE DES SECTIONS :
     1.  Configuration & pont serveur PHP / MySQL
     2.  Clés de stockage & requêtes API REST génériques
     3.  Gestion de session locale (cache mémoire)
     4.  Isolation par portée (`_userScope`) & options du jeu
     5.  Progression des niveaux par matière
     6.  Niveau scolaire & filière / voie d'études
     7.  Authentification (connexion, inscription, déconnexion)
     8.  Badges (succès débloqués)
     9.  Potions & boosters consommables
     10. Système de série (streak) & combos multiplicateurs
     11. Comptes locaux & cryptographie (PBKDF2 / migration legacy)
     12. Sécurité du panneau d'administration (verrou, anti-force brute, PIN, audit)
     13. Gestion des membres & conformité RGPD
     14. État audio multi-pages
     15. Quêtes journalières isolées par compte
     16. Suivi anti-triche des tentatives par niveau
     17. Profil adaptatif, anti-répétition & export public
   ========================================================================== */

const DB = (() => {

    /* =======================================================================
       1. CONFIGURATION & PONT SERVEUR PHP / MySQL
       =======================================================================
       - `API_URL` : si défini, active le mode API REST externe (`USE_API`).
       - `SERVER`  : renseigné automatiquement par les pages PHP via
         `window.EDUQUEST_SERVER` ; `js/server-sync.js` hydrate alors le
         localStorage et pousse les deltas vers `api/sync.php`, tandis que
         l'authentification et les membres passent directement par `api/auth.php`
         et `api/members.php`.
       ======================================================================= */
    // const API_URL = 'http://localhost/eduquest/api'; // ← Décommentez pour activer le mode API REST externe
    const API_URL = null; // null = mode localStorage ou pont PHP/MySQL

    // Booléen pratique : vrai uniquement si une API REST externe (API_URL) est configurée
    const USE_API = API_URL !== null;

    const SERVER = (typeof window !== 'undefined'
        && window.EDUQUEST_SERVER
        && window.EDUQUEST_SERVER.dbMode !== 'fallback'
        && window.EDUQUEST_SERVER.apiBase)
        ? window.EDUQUEST_SERVER
        : null;
    // Cache mémoire de la dernière liste de membres renvoyée par api/members.php
    let _membersCache = [];

    /**
     * Envoie une requête POST JSON vers un endpoint PHP (`api/<file>`).
     * Inclut les cookies de session (`same-origin`) et le jeton CSRF le plus
     * récent (priorité à `window.EduSync.csrf` en cas de rotation après login/logout).
     *
     * @param {string} file - Nom du script PHP cible (ex. `'auth.php'`, `'members.php'`).
     * @param {Object} [body={}] - Charge utile JSON sérialisée.
     * @returns {Promise<{ok: boolean, data: any, error: string|null}>} Résultat normalisé.
     */
    async function serverRequest(file, body = {}, _retried = false) {
        const csrf = String((typeof window !== 'undefined' && window.EduSync) ? window.EduSync.csrf : (SERVER.csrf || ''));
        try {
            const res = await fetch(SERVER.apiBase + file, {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
                body: JSON.stringify(body),
            });
            let data = null;
            try { data = await res.json(); } catch { data = null; }
            if (res.status === 419 && !_retried && typeof window !== 'undefined' && window.EduSync && typeof window.EduSync.refreshSession === 'function') {
                const ref = await window.EduSync.refreshSession();
                if (ref && ref.ok) {
                    return serverRequest(file, body, true);
                }
            }
            // Rotation CSRF côté serveur (connexion, PIN admin, déconnexion…) : on applique
            // systématiquement le nouveau jeton renvoyé, sinon les requêtes suivantes échoueraient (419).
            if (data && typeof data.csrf === 'string' && data.csrf
                && typeof window !== 'undefined' && window.EduSync && typeof window.EduSync.setCsrf === 'function') {
                window.EduSync.setCsrf(data.csrf);
            }
            if (res.ok && data && typeof data.adminPanelUnlocked === 'boolean'
                && typeof window !== 'undefined' && window.EduSync && typeof window.EduSync.setAdminPanelUnlocked === 'function') {
                window.EduSync.setAdminPanelUnlocked(data.adminPanelUnlocked);
            }
            if (res.ok && data && data.ok !== false) return { ok: true, data, error: null };
            return { ok: false, data, error: (data && data.error) || ('Erreur serveur (HTTP ' + res.status + ')') };
        } catch {
            return { ok: false, data: null, error: 'Impossible de joindre le serveur.' };
        }
    }

    /**
     * Ouvre la session locale à partir de la réponse de `api/auth.php`,
     * applique la rotation du jeton CSRF et hydrate l'état SQL dans `EduSync`.
     *
     * @param {{user: {username: string, email: string, role?: string}, csrf?: string, state?: Object, generatedAt?: number}} d - Réponse serveur.
     * @returns {{ok: true, username: string, role: string}} Résumé de connexion.
     */
    function _applyServerLogin(d) {
        const u = d.user;
        const role = _normalizeRole(u.role);
        if (d && typeof d.csrf === 'string' && d.csrf && typeof window !== 'undefined' && window.EduSync && typeof window.EduSync.setCsrf === 'function') {
            window.EduSync.setCsrf(d.csrf);
        }
        _setSession({ token: 'php-session', server: true, username: u.username, email: u.email, role });
        if (typeof window !== 'undefined' && window.EduSync) window.EduSync.setUser(u, d.state, d.generatedAt);
        return { ok: true, username: u.username, role };
    }

    /* =======================================================================
       2. CLÉS DE STOCKAGE & REQUÊTES API REST GÉNÉRIQUES
       =======================================================================
       Clés globales et legacy du localStorage centralisées ici (les données
       spécifiques à un compte sont préfixées par `_userScope()`).
       ======================================================================= */
    const KEYS = {
        OPTIONS: 'eduquest_options',        // Objet JSON legacy / cache API des options
        NIVEAU: 'eduquest_niveau',          // Niveau scolaire legacy (invité)
        FILIERE: 'eduquest_filiere',        // Filière / voie legacy (invité)
        TRACK: 'eduquest_current_track',    // Index de la piste audio en cours
        MUSIC_TIME: 'eduquest_music_time',  // Position (secondes) dans la piste en cours
        SESSION: 'eduquest_session',        // Session utilisateur connecté (token + infos)
        QUESTS: 'eduquest_daily_quests',    // Quêtes journalières legacy (invité)
    };

    /**
     * Centralise les appels HTTP vers l'API REST externe (`API_URL`).
     * Ajoute automatiquement le header `Authorization: Bearer <token>` si une
     * session locale est active.
     *
     * @param {'GET'|'POST'|'PUT'|'DELETE'} method - Méthode HTTP.
     * @param {string} endpoint - Chemin relatif à `API_URL` (ex. `'/auth/login'`).
     * @param {Object|null} [body=null] - Données JSON pour POST/PUT.
     * @returns {Promise<{ok: boolean, data: any, error: string|null}>} Résultat normalisé.
     */
    async function apiRequest(method, endpoint, body = null) {
        const session = _getSession(); // Récupère la session locale (token JWT)
        const headers = { 'Content-Type': 'application/json' };

        // Si l'utilisateur est connecté, on envoie son token dans le header Authorization
        // Le serveur backend utilisera ce token pour identifier le joueur
        if (session && session.token) {
            headers['Authorization'] = 'Bearer ' + session.token;
        }

        try {
            const res = await fetch(API_URL + endpoint, {
                method,
                headers,
                body: body ? JSON.stringify(body) : undefined, // body uniquement si fourni
            });
            let data = null;
            try {
                if (res.status !== 204) data = await res.json();
            } catch {
                data = null;
            }
            return {
                ok: res.ok,                                          // true si HTTP 200-299
                data,                                                // réponse JSON du serveur
                error: res.ok ? null : ((data && data.message) || ('Erreur serveur (HTTP ' + res.status + ')'))
            };
        } catch (e) {
            // Erreur réseau : serveur inaccessible ou pas de connexion internet
            return { ok: false, data: null, error: 'Impossible de joindre le serveur.' };
        }
    }

    /* =======================================================================
       3. GESTION DE SESSION LOCALE (cache mémoire)
       =======================================================================
       La session JSON persistée sous `KEYS.SESSION` contient :
         `{ token, username, email, role, server?, adminProof? }`.
       Un cache en mémoire évite des `JSON.parse()` répétés à chaque lecture de
       portée `_userScope()` tout en comparant la chaîne brute pour rester
       cohérent avec des écritures externes (ex. `server-sync.js` ou autre onglet).
       ======================================================================= */
    let _sessionCacheRaw = undefined;
    let _sessionCacheVal = null;

    /**
     * Retourne une copie superficielle de l'objet session actif, ou `null`.
     * La copie défensive protège le cache interne contre toute mutation externe.
     *
     * @returns {{token: string, username: string, email: string, role?: string, server?: boolean, adminProof?: string}|null}
     */
    function _getSession() {
        try {
            const raw = localStorage.getItem(KEYS.SESSION);
            if (raw === _sessionCacheRaw) {
                return _sessionCacheVal ? { ..._sessionCacheVal } : null;
            }
            _sessionCacheRaw = raw;
            _sessionCacheVal = raw ? JSON.parse(raw) : null;
            return _sessionCacheVal ? { ..._sessionCacheVal } : null;
        } catch {
            _sessionCacheRaw = undefined;
            _sessionCacheVal = null;
            return null;
        }
    }

    /**
     * Enregistre la session dans `localStorage` et synchronise le cache mémoire.
     * Passer `null` (ou une valeur falsy) déclenche la suppression de la session.
     *
     * @param {Object|null} session - Objet session à persister, ou `null` pour déconnecter.
     * @returns {void}
     */
    function _setSession(session) {
        if (session) {
            // Connexion : on sauvegarde le token et les infos du joueur
            const serialized = JSON.stringify(session);
            try { localStorage.setItem(KEYS.SESSION, serialized); } catch { }
            _sessionCacheRaw = serialized;
            _sessionCacheVal = { ...session };
        } else {
            // Déconnexion : on supprime la session du localStorage
            try { localStorage.removeItem(KEYS.SESSION); } catch { }
            _sessionCacheRaw = null;
            _sessionCacheVal = null;
        }
    }

    /* =======================================================================
       4. ISOLATION PAR PORTÉE (_userScope) & OPTIONS DU JEU
       =======================================================================
       Toutes les données joueur (options, progression, niveau, filière, quêtes,
       boosters, streak, tentatives, profil adaptatif) sont cloisonnées par
       portée `_userScope()` (`u_<email_nettoyé>` ou `'guest'`). Cela garantit
       qu'un changement de compte sur le même appareil ne mélange jamais les
       sauvegardes.
       Correspondance SQL : table `parametres` (joueur_id, cle, valeur).
       ======================================================================= */

    /**
     * Calcule l'identifiant de portée (namespace) du joueur courant pour
     * cloisonner les clés `localStorage` entre comptes et profil invité.
     *
     * @returns {string} `'u_<email_alphanum>'` si connecté, sinon `'guest'`.
     */
    function _userScope() {
        const session = _getSession();
        if (session && session.email) {
            return 'u_' + String(session.email).trim().toLowerCase().replace(/[^a-z0-9]/g, '_');
        }
        return 'guest';
    }

    /**
     * Construit la clé `localStorage` des options du joueur courant.
     *
     * @returns {string} Clé de la forme `'eduquest_opts_<scope>'`.
     */
    function _optionsKey() {
        return 'eduquest_opts_' + _userScope();
    }

    let _optsCacheKey = null;
    let _optsCacheRaw = undefined;
    let _optsCacheObj = null;

    /**
     * Lit et met en cache le dictionnaire d'options local pour une clé donnée.
     * En portée `'guest'`, migre automatiquement l'ancienne clé globale
     * `KEYS.OPTIONS` si la clé scopée n'existe pas encore.
     *
     * @param {string} key - Clé `localStorage` issue de `_optionsKey()`.
     * @returns {Record<string, any>} Dictionnaire des options (jamais null).
     */
    function _readLocalOptions(key) {
        let raw = localStorage.getItem(key);
        if (!raw && _userScope() === 'guest') {
            const legacy = localStorage.getItem(KEYS.OPTIONS);
            if (legacy) {
                try { localStorage.setItem(key, legacy); } catch { }
                raw = legacy;
            }
        }
        if (key === _optsCacheKey && raw === _optsCacheRaw && _optsCacheObj) {
            return _optsCacheObj;
        }
        const parsed = JSON.parse(raw || '{}') || {};
        _optsCacheKey = key;
        _optsCacheRaw = raw;
        _optsCacheObj = parsed;
        return parsed;
    }

    /**
     * Récupère une option par son nom (lecture synchrone via cache local).
     * Exemples de clés : `'volumeMusique'`, `'modeChrono'`, `'particules'`,
     * `'sonsActifs'`, `'musiqueActive'`, `'effetsActifs'`, `'ecoMode'`,
     * `'dash_xp'`, `'dash_coins'`, `'dash_badges'`.
     *
     * @param {string} name - Nom de l'option.
     * @returns {string|null} Valeur de l'option, ou `null` si absente.
     */
    function getOption(name) {
        if (USE_API) {
            const cache = _getOptionsCache();
            return (cache && Object.prototype.hasOwnProperty.call(cache, name)) ? cache[name] : null;
        }
        try {
            const options = _readLocalOptions(_optionsKey());
            return Object.prototype.hasOwnProperty.call(options, name) ? options[name] : null;
        } catch { return null; }
    }

    /**
     * Sauvegarde une option (version synchrone).
     * En mode API : met à jour le cache immédiatement puis synchronise en arrière-plan.
     * En mode local : écrit dans la clé `localStorage` isolée par `_userScope()`.
     *
     * @param {string} name - Nom de l'option.
     * @param {string} value - Valeur sérialisée à enregistrer.
     * @returns {void}
     */
    function saveOption(name, value) {
        if (USE_API) {
            const cache = _getOptionsCache();
            cache[name] = value;
            _setOptionsCache(cache);
            saveOptionAsync(name, value).catch(() => { });
            return;
        }
        try {
            const key = _optionsKey();
            const options = { ..._readLocalOptions(key) };
            options[name] = value;
            const serialized = JSON.stringify(options);
            localStorage.setItem(key, serialized);
            _optsCacheKey = key;
            _optsCacheRaw = serialized;
            _optsCacheObj = options;
        } catch { }
    }

    /**
     * Sauvegarde plusieurs options en un seul cycle lecture/sérialisation/écriture
     * afin de limiter les accès `localStorage` et les notifications `EduSync`.
     *
     * @param {Record<string, string>} patch - Paires clé/valeur à fusionner.
     * @returns {void}
     */
    function saveOptions(patch) {
        if (!patch || typeof patch !== 'object') return;
        const entries = Object.entries(patch);
        if (entries.length === 0) return;
        if (USE_API) {
            const cache = _getOptionsCache();
            entries.forEach(([k, v]) => {
                cache[k] = v;
                saveOptionAsync(k, v).catch(() => { });
            });
            _setOptionsCache(cache);
            return;
        }
        try {
            const key = _optionsKey();
            const options = { ..._readLocalOptions(key) };
            entries.forEach(([k, v]) => { options[k] = v; });
            const serialized = JSON.stringify(options);
            localStorage.setItem(key, serialized);
            _optsCacheKey = key;
            _optsCacheRaw = serialized;
            _optsCacheObj = options;
        } catch { }
    }

    /**
     * Sauvegarde une option côté serveur (version asynchrone).
     * En mode local, délègue à `saveOption()` et résout immédiatement `{ ok: true }`.
     *
     * @param {string} name - Nom de l'option.
     * @param {string} value - Valeur à sauvegarder.
     * @returns {Promise<{ok: boolean, data?: any, error?: string|null}>}
     */
    async function saveOptionAsync(name, value) {
        if (!USE_API) {
            // Si pas d'API, on appelle la version synchrone et on retourne un succès
            saveOption(name, value);
            return { ok: true };
        }
        // Appel API : POST /options avec { cle: name, valeur: value }
        return await apiRequest('POST', '/options', { cle: name, valeur: value });
    }

    /**
     * Récupère une option fraîche depuis le serveur (version asynchrone) et
     * rafraîchit le cache local. Repli sur `getOption()` en mode local.
     *
     * @param {string} name - Nom de l'option.
     * @returns {Promise<string|null>} Valeur de l'option, ou `null` si introuvable.
     */
    async function getOptionAsync(name) {
        if (!USE_API) return getOption(name); // Pas d'API → lecture locale
        const res = await apiRequest('GET', '/options/' + name);
        if (res.ok && res.data) {
            // Mise à jour du cache local pour les prochains getOption() synchrones
            const cache = _getOptionsCache();
            cache[name] = res.data.valeur;
            _setOptionsCache(cache);
            return res.data.valeur;
        }
        return null;
    }

    /**
     * Télécharge l'ensemble des options depuis l'API REST et reconstruit le cache
     * local. Sans effet lorsque `USE_API` est faux.
     *
     * @returns {Promise<void>}
     */
    async function syncOptionsFromServer() {
        if (!USE_API) return; // Rien à faire en mode local
        const res = await apiRequest('GET', '/options');
        if (res.ok && res.data) {
            // On reconstruit le cache avec les données du serveur
            const newCache = {};
            res.data.forEach(opt => { newCache[opt.cle] = opt.valeur; });
            _setOptionsCache(newCache);
        }
    }

    // --- Helpers internes pour le cache des options (mode API REST uniquement) ---

    /**
     * Lit l'objet options global en cache `localStorage` (mode API REST).
     *
     * @returns {Record<string, any>}
     */
    function _getOptionsCache() {
        try { return JSON.parse(localStorage.getItem(KEYS.OPTIONS) || '{}'); } catch { return {}; }
    }

    /**
     * Écrit l'objet options global en cache `localStorage` (mode API REST).
     *
     * @param {Record<string, any>} cache - Dictionnaire complet des options.
     * @returns {void}
     */
    function _setOptionsCache(cache) {
        try { localStorage.setItem(KEYS.OPTIONS, JSON.stringify(cache)); } catch { }
    }

    /* =======================================================================
       5. PROGRESSION DES NIVEAUX PAR MATIÈRE
       =======================================================================
       Structure d'un objet `progress` :
         `{ levels: { 1: { unlocked: true, stars: 3 }, 2: { unlocked: true, stars: 1 }, ... } }`
       Les clés locales sont cloisonnées par `_userScope()` :
         `eduquest_prog_<scope>_<matiere>_<niveau>`
       En mode API REST, l'écriture locale reste toujours effectuée en parallèle
       comme cache de secours hors ligne. Correspondance SQL : table `progression`.
       ======================================================================= */

    /**
     * Génère la clé `localStorage` scopée pour la progression d'une matière et
     * d'un niveau scolaire donnés.
     *
     * @param {string} matiere - Identifiant ou libellé de la matière (ex. `'maths'`, `'Mathématiques'`).
     * @param {string} niveau - Code niveau scolaire (ex. `'6eme'`, `'terminale'`, `'bts1'`).
     * @returns {string} Clé `localStorage` (ex. `'eduquest_prog_guest_maths_6eme'`).
     */
    function _progressKey(matiere, niveau) {
        const mat = String(matiere || '').toLowerCase().trim();
        const niv = String(niveau || '6eme').toLowerCase().trim();
        return 'eduquest_prog_' + _userScope() + '_' + mat + '_' + niv;
    }

    /**
     * Charge la progression d'un joueur pour une matière et un niveau scolaire.
     * En portée `'guest'`, migre automatiquement l'ancienne clé non scopée si présente.
     *
     * @param {string} matiere - Identifiant ou nom de la matière.
     * @param {string} niveau - Code niveau scolaire.
     * @returns {Promise<{levels?: Record<string|number, {unlocked: boolean, stars: number}>}|null>}
     */
    async function loadProgress(matiere, niveau) {
        if (USE_API) {
            const res = await apiRequest('GET',
                '/progression/' + encodeURIComponent(matiere) + '/' + encodeURIComponent(niveau)
            );
            if (res.ok && res.data) return res.data;
        }
        try {
            const key = _progressKey(matiere, niveau);
            let saved = localStorage.getItem(key);
            if (!saved && _userScope() === 'guest') {
                // Migration / repli depuis l'ancienne clé globale uniquement pour le profil invité
                const legacyKey = 'eduquest_' + String(matiere || '').toLowerCase() + '_' + niveau + '_progress';
                saved = localStorage.getItem(legacyKey);
                if (saved) {
                    try { localStorage.setItem(key, saved); } catch { }
                }
            }
            if (saved) return JSON.parse(saved);
        } catch { }
        return null;
    }

    /**
     * Sauvegarde la progression d'un joueur dans le stockage local isolé,
     * puis vers l'API REST si `USE_API` est activé.
     *
     * @param {string} matiere - Identifiant ou nom de la matière.
     * @param {string} niveau - Code niveau scolaire.
     * @param {Object} data - Objet progression `{ levels: { ... } }`.
     * @returns {Promise<{ok: boolean, data?: any, error?: string|null}>}
     */
    async function saveProgress(matiere, niveau, data) {
        try {
            localStorage.setItem(_progressKey(matiere, niveau), JSON.stringify(data));
        } catch { }

        if (USE_API) {
            return await apiRequest('POST', '/progression', { matiere, niveau, data });
        }
        return { ok: true };
    }

    /**
     * Lecture synchrone de la progression locale (utilisée par le tableau de bord
     * pour calculer instantanément étoiles, pourcentages et matières terminées).
     *
     * @param {string} matiere - Identifiant ou nom de la matière.
     * @param {string} niveau - Code niveau scolaire.
     * @returns {Object|null} Objet progression ou `null` si aucune sauvegarde.
     */
    function getProgressSync(matiere, niveau) {
        try {
            const key = _progressKey(matiere, niveau);
            let saved = localStorage.getItem(key);
            if (!saved && _userScope() === 'guest') {
                const legacyKey = 'eduquest_' + String(matiere || '').toLowerCase() + '_' + (niveau || '6eme') + '_progress';
                saved = localStorage.getItem(legacyKey);
                if (saved) {
                    try { localStorage.setItem(key, saved); } catch { }
                }
            }
            return saved ? JSON.parse(saved) : null;
        } catch { return null; }
    }

    /* =======================================================================
       6. NIVEAU SCOLAIRE & FILIÈRE / VOIE D'ÉTUDES
       =======================================================================
       - 9 niveaux officiels : `'6eme'`, `'5eme'`, `'4eme'`, `'3eme'`,
         `'2nde'`, `'1ere'`, `'terminale'`, `'bts1'`, `'bts2'`.
       - 19 filières officielles (Lycée & BTS) : `'generale'`, `'nsi_spe'`,
         `'sciences_spe'`, `'hlp_llce'`, `'stmg'`, `'sti2d'`, `'st2s'`, `'stl'`,
         `'std2a'`, `'sthr'`, `'stav'`, `'s2tmd'`, `'bac_pro_ciel'`,
         `'bac_pro_melec'`, `'bac_pro_assp'`, `'bts_ciel'`, `'bts_sio'`,
         `'bts_mco'`, `'bts_cg'`.
       ======================================================================= */

    /**
     * Clé `localStorage` du niveau scolaire pour l'utilisateur courant.
     * @returns {string}
     */
    function _niveauKey() {
        return 'eduquest_niveau_' + _userScope();
    }

    /**
     * Retourne le niveau scolaire actuellement sélectionné pour l'utilisateur courant.
     * @returns {string|null} Code niveau (ex. `'6eme'`), ou `null` si non encore choisi.
     */
    function getNiveau() {
        try {
            const scoped = localStorage.getItem(_niveauKey());
            if (scoped) return scoped;
            if (_userScope() === 'guest') return localStorage.getItem(KEYS.NIVEAU) || null;
            return null;
        } catch { return null; }
    }

    /**
     * Sauvegarde le niveau scolaire sélectionné (isolé par utilisateur).
     * Maintient également la clé legacy pour le profil invité et synchronise
     * `'niveau_actuel'` vers l'API si active.
     *
     * @param {string} niveau - Code niveau scolaire (ex. `'6eme'`, `'1ere'`, `'bts1'`).
     * @returns {void}
     */
    function setNiveau(niveau) {
        try {
            localStorage.setItem(_niveauKey(), niveau);
            if (_userScope() === 'guest') {
                localStorage.setItem(KEYS.NIVEAU, niveau);
            }
        } catch { }
        if (USE_API) {
            // Synchronisation optionnelle vers le serveur
            saveOptionAsync('niveau_actuel', niveau).catch(() => { });
        }
    }

    /**
     * Clé `localStorage` de la filière pour l'utilisateur courant.
     * @returns {string}
     */
    function _filiereKey() {
        return 'eduquest_filiere_' + _userScope();
    }

    /**
     * Retourne la filière / voie d'études sélectionnée pour l'utilisateur courant.
     * @returns {string} Identifiant filière (par défaut `'generale'`).
     */
    function getFiliere() {
        try {
            const scoped = localStorage.getItem(_filiereKey());
            if (scoped) return scoped;
            if (_userScope() === 'guest') {
                return localStorage.getItem(KEYS.FILIERE) || 'generale';
            }
            return 'generale';
        } catch { return 'generale'; }
    }

    /**
     * Sauvegarde la filière / voie d'études sélectionnée (normalisée en minuscules
     * et isolée par utilisateur).
     *
     * @param {string} filiere - Identifiant filière (ex. `'stmg'`, `'bts_sio'`).
     * @returns {void}
     */
    function setFiliere(filiere) {
        const clean = String(filiere || 'generale').toLowerCase().trim() || 'generale';
        try {
            localStorage.setItem(_filiereKey(), clean);
            if (_userScope() === 'guest') {
                localStorage.setItem(KEYS.FILIERE, clean);
            }
        } catch { }
        if (USE_API) {
            saveOptionAsync('filiere_actuelle', clean).catch(() => { });
        }
    }

    /* =======================================================================
       7. AUTHENTIFICATION (Connexion / Inscription / Déconnexion)
       =======================================================================
       Gère les comptes utilisateurs selon le mode actif :
       - Mode serveur PHP/MySQL (`SERVER`) : délégation à `api/auth.php`, session
         HTTP + état SQL poussé via `window.EduSync`.
       - Mode API REST (`USE_API`) : requêtes `/auth/login`, `/auth/register`,
         `/auth/logout` avec JWT Bearer.
       - Mode local : comptes stockés dans `eduquest_local_users` avec hash
         PBKDF2-SHA256 salé (migration automatique des anciens formats) et
         empreinte d'intégrité `adminProof` pour les administrateurs.
       Correspondance SQL : table `joueurs`.
       ======================================================================= */

    /**
     * Connecte un utilisateur avec son e-mail et son mot de passe.
     * Supporte les trois modes (PHP/MySQL, API REST, local PBKDF2 avec mise à
     * niveau automatique des anciens formats de hash).
     *
     * @param {string} email - Adresse e-mail du compte (insensible à la casse).
     * @param {string} password - Mot de passe en clair.
     * @returns {Promise<{ok: boolean, username?: string, role?: string, error?: string}>}
     */
    async function login(email, password) {
        const cleanEmail = String(email || '').trim().toLowerCase();
        if (SERVER) {
            const res = await serverRequest('auth.php', { action: 'login', email: cleanEmail, password });
            return res.ok ? _applyServerLogin(res.data) : { ok: false, error: res.error };
        }
        if (USE_API) {
            const res = await apiRequest('POST', '/auth/login', { email: cleanEmail, password });
            if (res.ok && res.data && res.data.token) {
                // Sauvegarde de la session : token + infos du joueur (avec rôle serveur)
                _setSession({ token: res.data.token, username: res.data.username, email: cleanEmail, role: _normalizeRole(res.data.role) });
                // Chargement des options personnalisées depuis le serveur
                await syncOptionsFromServer();
            }
            return res.ok
                ? { ok: true, username: res.data && res.data.username }
                : { ok: false, error: res.error };
        }

        // Mode local : vérification dans le localStorage (insensible à la casse sur l'email, PBKDF2-SHA256 + migration auto)
        const users = _getLocalUsers();
        const matchEmail = (u) => String(u && u.email || '').trim().toLowerCase() === cleanEmail;
        const candidate = users.find(matchEmail);
        let user = null;

        if (candidate && candidate.password) {
            const check = await _verifyPassword(password, candidate.password);
            if (check.ok) {
                if (check.needsUpgrade) {
                    candidate.password = await _secureHash(password);
                    _setLocalUsers(users);
                }
                user = candidate;
            }
        }

        if (user) {
            const role = _normalizeRole(user.role);
            const sess = {
                token: 'local_' + _randomHex(16),
                username: user.username,
                email: user.email,
                role,
            };
            if (role === 'admin') {
                sess.adminProof = _computeAdminProof(user.email, user.password);
            }
            _setSession(sess);
            return { ok: true, username: user.username, role };
        }
        return { ok: false, error: 'Email ou mot de passe incorrect.' };
    }

    const GUEST_EXACT_PREFIXES = [
        { prefix: 'eduquest_opts_', legacyKey: KEYS.OPTIONS },
        { prefix: 'eduquest_niveau_', legacyKey: KEYS.NIVEAU },
        { prefix: 'eduquest_filiere_', legacyKey: KEYS.FILIERE },
        { prefix: 'eduquest_quests_', legacyKey: KEYS.QUESTS },
        { prefix: 'eduquest_boosters_', legacyKey: null },
        { prefix: 'eduquest_boosters_history_', legacyKey: null },
        { prefix: 'eduquest_streak_', legacyKey: null },
        { prefix: 'eduquest_attempts_', legacyKey: null },
        { prefix: 'eduquest_adaptive_', legacyKey: null },
    ];

    /**
     * Capture toutes les données de progression et options enregistrées en mode
     * invité (`guest` + clés legacy) avant la création d'un nouveau compte.
     *
     * @returns {{exact: Array<{prefix: string, value: string}>, progress: Array<{suffix: string, value: string}>, sourceKeys: string[]}|null}
     */
    function _snapshotGuestData() {
        try {
            const exact = [];
            const progress = [];
            const seenProg = new Set();
            const sourceKeys = new Set();

            GUEST_EXACT_PREFIXES.forEach(({ prefix, legacyKey }) => {
                const guestKey = prefix + 'guest';
                let val = localStorage.getItem(guestKey);
                if (val !== null) {
                    sourceKeys.add(guestKey);
                } else if (legacyKey) {
                    val = localStorage.getItem(legacyKey);
                }
                if (legacyKey && localStorage.getItem(legacyKey) !== null) {
                    sourceKeys.add(legacyKey);
                }
                if (val !== null && val !== '') {
                    exact.push({ prefix, value: val });
                }
            });

            const progPrefix = 'eduquest_prog_guest_';
            const legacyProgKeys = [];
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (!k) continue;
                if (k.startsWith(progPrefix)) {
                    const val = localStorage.getItem(k);
                    sourceKeys.add(k);
                    if (val !== null && val !== '') {
                        const suffix = k.slice(progPrefix.length);
                        if (suffix) {
                            seenProg.add(suffix);
                            progress.push({ suffix, value: val });
                        }
                    }
                } else if (/^eduquest_.+_progress$/i.test(k) && !k.startsWith('eduquest_prog_')) {
                    legacyProgKeys.push(k);
                }
            }

            legacyProgKeys.forEach(k => {
                const m = k.match(/^eduquest_(.+)_progress$/i);
                sourceKeys.add(k);
                if (!m || !m[1]) return;
                const suffix = m[1].toLowerCase();
                if (seenProg.has(suffix)) return;
                const val = localStorage.getItem(k);
                if (val !== null && val !== '') {
                    seenProg.add(suffix);
                    progress.push({ suffix, value: val });
                }
            });

            if (exact.length === 0 && progress.length === 0) return null;
            return { exact, progress, sourceKeys: Array.from(sourceKeys) };
        } catch {
            return null;
        }
    }

    /**
     * Transfère la progression capturée en mode invité vers la portée du compte
     * nouvellement créé, puis nettoie les anciennes clés invité pour éviter les doublons.
     *
     * @param {{exact: Array<{prefix: string, value: string}>, progress: Array<{suffix: string, value: string}>, sourceKeys: string[]}|null} snapshot
     * @returns {boolean} `true` si au moins une donnée invité a été transférée.
     */
    function _migrateGuestDataToCurrentUser(snapshot) {
        if (!snapshot) return false;
        const targetScope = _userScope();
        if (!targetScope || targetScope === 'guest') return false;

        let migrated = false;
        try {
            snapshot.exact.forEach(({ prefix, value }) => {
                localStorage.setItem(prefix + targetScope, value);
                migrated = true;
            });
            snapshot.progress.forEach(({ suffix, value }) => {
                localStorage.setItem('eduquest_prog_' + targetScope + '_' + suffix, value);
                migrated = true;
            });
            _optsCacheKey = null;
            _optsCacheRaw = undefined;
            _optsCacheObj = null;
            snapshot.sourceKeys.forEach(k => {
                try { localStorage.removeItem(k); } catch { }
            });
        } catch { }
        return migrated;
    }

    /**
     * Crée un nouveau compte joueur (rôle `'eleve'` par défaut), ouvre
     * automatiquement sa session après validation des champs et migre
     * la progression éventuellement réalisée en mode invité vers ce nouveau compte.
     *
     * @param {string} email - Adresse e-mail unique.
     * @param {string} username - Pseudo affiché dans l'application.
     * @param {string} password - Mot de passe en clair (6 caractères minimum).
     * @param {{ageOk?: boolean}} [consent] - 15 ans ou plus, ou accord parental (exigé par le serveur, RGPD art. 8).
     * @returns {Promise<{ok: boolean, username?: string, role?: string, migratedGuest?: boolean, error?: string}>}
     */
    async function register(email, username, password, consent = {}) {
        const cleanEmail = String(email || '').trim().toLowerCase();
        const cleanUser = String(username || '').trim();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cleanEmail)) {
            return { ok: false, error: 'Adresse e-mail invalide.' };
        }
        if (!cleanUser) {
            return { ok: false, error: 'Le pseudo ne peut pas être vide.' };
        }
        if (String(password || '').length < 6) {
            return { ok: false, error: 'Le mot de passe doit contenir au moins 6 caractères.' };
        }
        const guestSnapshot = !_getSession() ? _snapshotGuestData() : null;
        if (SERVER) {
            const res = await serverRequest('auth.php', { action: 'register', email: cleanEmail, username: cleanUser, password, ageOk: !!(consent && consent.ageOk) });
            if (!res.ok) return { ok: false, error: res.error };
            const loginRes = _applyServerLogin(res.data);
            const migratedGuest = _migrateGuestDataToCurrentUser(guestSnapshot);
            if (migratedGuest && typeof window !== 'undefined' && window.EduSync && typeof window.EduSync.flush === 'function') {
                try { await window.EduSync.flush(); } catch { }
            }
            return { ...loginRes, migratedGuest };
        }
        if (USE_API) {
            const res = await apiRequest('POST', '/auth/register', { email: cleanEmail, username: cleanUser, password });
            if (res.ok && res.data && res.data.token) {
                // Connexion automatique après inscription réussie
                _setSession({ token: res.data.token, username: cleanUser, email: cleanEmail, role: _normalizeRole(res.data.role) });
                const migratedGuest = _migrateGuestDataToCurrentUser(guestSnapshot);
                return { ok: true, username: cleanUser, migratedGuest };
            }
            return res.ok
                ? { ok: true, username: cleanUser }
                : { ok: false, error: res.error };
        }

        // Mode local : création simplifiée dans le localStorage (email normalisé insensible à la casse)
        const users = _getLocalUsers();
        if (users.some(u => String(u && u.email || '').trim().toLowerCase() === cleanEmail)) {
            return { ok: false, error: 'Cet email est déjà utilisé.' };
        }
        users.push({ email: cleanEmail, username: cleanUser, password: await _secureHash(password), role: 'eleve', created: new Date().toISOString() });
        _setLocalUsers(users);
        _setSession({ token: 'local_' + Date.now(), username: cleanUser, email: cleanEmail, role: 'eleve' });
        const migratedGuest = _migrateGuestDataToCurrentUser(guestSnapshot);
        return { ok: true, username: cleanUser, migratedGuest };
    }

    /**
     * Déconnecte l'utilisateur courant.
     * En mode serveur PHP : pousse d'abord les dernières écritures (`EduSync.flush()`),
     * ferme la session côté PHP, applique le nouveau jeton CSRF et verrouille le
     * panneau administrateur.
     *
     * @returns {Promise<void>}
     */
    async function logout() {
        if (SERVER) {
            // Envoie d'abord les dernières modifications, puis ferme la session PHP
            let flushed = true;
            if (typeof window !== 'undefined' && window.EduSync) {
                try {
                    const fr = await window.EduSync.flush();
                    if (fr && fr.ok === false) flushed = false;
                } catch { flushed = false; }
            }
            const leaving = _getSession();
            const res = await serverRequest('auth.php', { action: 'logout' });
            if (res && res.data && typeof res.data.csrf === 'string' && res.data.csrf
                && typeof window !== 'undefined' && window.EduSync && typeof window.EduSync.setCsrf === 'function') {
                window.EduSync.setCsrf(res.data.csrf);
            }
            lockAdminPanelSession(false);
            // Confidentialité (poste partagé, audit V-30) : la base SQL fait foi. Après UNE tentative de
            // synchronisation (réussie ou non), la copie locale du compte déconnecté (progression, options,
            // e-mail dans les clés) est effacée : un poste partagé ne doit jamais garder les données d'un autre élève.
            if (leaving && leaving.email) {
                if (!flushed) {
                    console.warn('[DB] Synchronisation incomplète à la déconnexion : copie locale effacée malgré tout (poste partagé).');
                }
                _purgeLocalScope(_scopeForEmail(leaving.email), true);
                try {
                    localStorage.removeItem('eduquest_admin_audit');
                } catch { }
            }
            _setSession(null);
            if (typeof window !== 'undefined' && window.EduSync) window.EduSync.setUser(null);
            return;
        }
        if (USE_API) {
            // Invalidation du token côté serveur (ignore les erreurs réseau)
            await apiRequest('POST', '/auth/logout').catch(() => { });
        }
        lockAdminPanelSession();
        _setSession(null); // Suppression de la session locale
    }

    /**
     * Retourne les informations publiques de l'utilisateur connecté, ou `null`.
     *
     * @returns {{username: string, email: string, role: string}|null}
     */
    function getCurrentUser() {
        const session = _getSession();
        if (!session) return null;
        return { username: session.username, email: session.email, role: session.role || 'eleve' };
    }

    /**
     * Indique si une session utilisateur est actuellement active.
     *
     * @returns {boolean} `true` si connecté, `false` en mode invité.
     */
    function isLoggedIn() {
        return _getSession() !== null;
    }

    /* =======================================================================
       8. BADGES (SUCCÈS DÉBLOQUÉS)
       =======================================================================
       Persistés sous la clé d'option `'dash_badges'` (tableau JSON d'IDs).
       La logique d'évaluation des conditions de déblocage réside dans `app.js`
       (`checkBadges`) ; `db.js` fournit uniquement la couche CRUD idempotente.
       ======================================================================= */

    /**
     * Retourne la liste des identifiants de badges déjà débloqués par le joueur.
     *
     * @returns {string[]} Tableau d'identifiants (vide en cas d'erreur JSON).
     */
    function getBadges() {
        try { return JSON.parse(getOption('dash_badges') || '[]'); }
        catch { return []; }
    }

    /**
     * Débloque un badge de manière idempotente.
     *
     * @param {string} badgeId - Identifiant du badge (ex. `'first_win'`).
     * @returns {boolean} `true` si le badge vient d'être ajouté, `false` s'il était déjà acquis.
     */
    function unlockBadge(badgeId) {
        const badges = getBadges();
        if (badges.includes(badgeId)) return false;
        badges.push(badgeId);
        saveOption('dash_badges', JSON.stringify(badges));
        return true;
    }

    /**
     * Retire un badge débloqué (utilisé depuis le panneau d'administration).
     *
     * @param {string} badgeId - Identifiant du badge à retirer.
     * @returns {boolean} Toujours `true` après écriture.
     */
    function lockBadge(badgeId) {
        const badges = getBadges().filter(b => b !== badgeId);
        saveOption('dash_badges', JSON.stringify(badges));
        return true;
    }

    /**
     * Efface tous les badges débloqués du joueur courant.
     *
     * @returns {boolean} Toujours `true`.
     */
    function resetBadges() {
        saveOption('dash_badges', JSON.stringify([]));
        return true;
    }

    /**
     * Remplace intégralement la liste des badges débloqués du joueur courant.
     *
     * @param {string[]} list - Nouvelle liste d'identifiants de badges.
     * @returns {boolean} Toujours `true`.
     */
    function setBadges(list) {
        saveOption('dash_badges', JSON.stringify(Array.isArray(list) ? list : []));
        return true;
    }

    /* =======================================================================
       9. POTIONS & BOOSTERS CONSOMMABLES
       =======================================================================
       Stocke l'inventaire courant (`{ [boosterId]: quantite }`) ainsi qu'un
       historique cumulé `{ acquired, used }` utilisé pour le calcul des succès
       liés aux consommables, le tout isolé par `_userScope()`.
       ======================================================================= */

    /**
     * Clé `localStorage` de l'inventaire des potions/boosters du joueur courant.
     * @returns {string}
     */
    function _boostersKey() {
        return 'eduquest_boosters_' + _userScope();
    }

    /**
     * Clé `localStorage` de l'historique cumulé (acquis / consommés) des boosters.
     * @returns {string}
     */
    function _boostersHistoryKey() {
        return 'eduquest_boosters_history_' + _userScope();
    }

    /**
     * Retourne l'inventaire actuel des boosters consommables du joueur.
     *
     * @returns {Record<string, number>} Quantités par identifiant (ex. `{ 'pot-shield': 2 }`).
     */
    function getBoosters() {
        try {
            return JSON.parse(localStorage.getItem(_boostersKey())) || {};
        } catch {
            return {};
        }
    }

    /**
     * Retourne l'historique cumulé des boosters acquis et consommés.
     *
     * @returns {{acquired: Record<string, number>, used: Record<string, number>}}
     */
    function getBoostersHistory() {
        try {
            return JSON.parse(localStorage.getItem(_boostersHistoryKey())) || { acquired: {}, used: {} };
        } catch {
            return { acquired: {}, used: {} };
        }
    }

    /**
     * Incrémente les compteurs cumulés d'acquisition ou de consommation d'un booster.
     *
     * @param {'acquired'|'used'} type - Type d'événement à journaliser.
     * @param {string} id - Identifiant du booster.
     * @param {number} [count=1] - Quantité entière strictement positive.
     * @returns {void}
     */
    function _recordBoosterHistory(type, id, count = 1) {
        try {
            const num = parseInt(count, 10);
            if (!Number.isFinite(num) || num <= 0) return;
            const h = getBoostersHistory();
            if (!h.acquired) h.acquired = {};
            if (!h.used) h.used = {};
            if (type === 'acquired') {
                h.acquired[id] = (h.acquired[id] || 0) + num;
            } else if (type === 'used') {
                h.used[id] = (h.used[id] || 0) + num;
            }
            localStorage.setItem(_boostersHistoryKey(), JSON.stringify(h));
        } catch { }
    }

    /**
     * Indique si le joueur possède au moins un exemplaire du booster demandé.
     *
     * @param {string} id - Identifiant du booster.
     * @returns {boolean}
     */
    function hasBooster(id) {
        return (getBoosters()[id] || 0) > 0;
    }

    /**
     * Ajoute un ou plusieurs exemplaires d'un booster à l'inventaire et enregistre
     * l'acquisition dans l'historique. Ignore les deltas non valides ou ≤ 0.
     *
     * @param {string} id - Identifiant du booster.
     * @param {number} [count=1] - Quantité à ajouter.
     * @returns {number} Nouvelle quantité disponible pour ce booster.
     */
    function addBooster(id, count = 1) {
        const b = getBoosters();
        const delta = parseInt(count, 10);
        if (!Number.isFinite(delta) || delta <= 0) return b[id] || 0;
        b[id] = Math.max(0, (b[id] || 0) + delta);
        try { localStorage.setItem(_boostersKey(), JSON.stringify(b)); } catch { }
        _recordBoosterHistory('acquired', id, delta);
        return b[id];
    }

    /**
     * Consomme un exemplaire d'un booster si l'inventaire le permet et journalise
     * son utilisation.
     *
     * @param {string} id - Identifiant du booster.
     * @returns {boolean} `true` si un exemplaire a été consommé, `false` si stock épuisé.
     */
    function useBooster(id) {
        const b = getBoosters();
        if ((b[id] || 0) > 0) {
            b[id] -= 1;
            try { localStorage.setItem(_boostersKey(), JSON.stringify(b)); } catch { }
            _recordBoosterHistory('used', id, 1);
            return true;
        }
        return false;
    }

    /* =======================================================================
       10. SYSTÈME DE SÉRIE (STREAK) & COMBOS MULTIPLICATEURS
       =======================================================================
       Distinction métier :
       - `combo` : suite de bonnes réponses consécutives (détermine le
         multiplicateur de score et d'XP jusqu'à x2.5).
       - `count` (streak) : suite de niveaux remportés sans erreur non protégée.
       ======================================================================= */

    /**
     * Clé `localStorage` des données de série/combo du joueur courant.
     * @returns {string}
     */
    function _streakKey() {
        return 'eduquest_streak_' + _userScope();
    }

    /**
     * Lit l'état complet de la série et des combos (avec valeurs par défaut sûres).
     *
     * @returns {{count: number, best: number, combo: number, maxCombo: number, lastPlayedDate: string|null}}
     */
    function getStreakData() {
        try {
            const raw = localStorage.getItem(_streakKey());
            if (raw) return JSON.parse(raw);
        } catch { }
        return { count: 0, best: 0, combo: 0, maxCombo: 0, lastPlayedDate: null };
    }

    /**
     * Persiste l'objet série/combo dans `localStorage`.
     *
     * @param {Object} data - État série/combo complet.
     * @returns {void}
     */
    function _saveStreakData(data) {
        try { localStorage.setItem(_streakKey(), JSON.stringify(data)); } catch { }
    }

    /**
     * Retourne le nombre de victoires consécutives actuel.
     * @returns {number}
     */
    function getStreak() {
        return getStreakData().count || 0;
    }

    /**
     * Retourne le nombre de bonnes réponses consécutives actuel.
     * @returns {number}
     */
    function getCombo() {
        return getStreakData().combo || 0;
    }

    /**
     * Calcule le multiplicateur de score/XP à partir d'un combo donné (ou du
     * combo courant si omis).
     * Barème : ≤1 → 1.0 | 2 → 1.2 | 3 → 1.4 | 4 → 1.6 | 5-9 → 2.0 | ≥10 → 2.5.
     *
     * @param {number} [comboVal] - Valeur de combo à évaluer (facultatif).
     * @returns {number} Coefficient multiplicateur.
     */
    function getMultiplier(comboVal) {
        const c = typeof comboVal === 'number' ? comboVal : getCombo();
        let cap = 2.5;
        try {
            const A = typeof window !== 'undefined' ? window.AdminStore : (typeof globalThis !== 'undefined' ? globalThis.AdminStore : null);
            if (A && typeof A.getRewardsConfig === 'function') {
                const rawCap = Number(A.getRewardsConfig().comboMultiplierMax);
                if (Number.isFinite(rawCap) && rawCap >= 1.0) cap = Math.min(5.0, rawCap);
            }
        } catch { /* ignore */ }
        if (cap <= 1.0) return 1.0;
        let base;
        if (c <= 1) base = 1.0;
        else if (c === 2) base = 1.2;
        else if (c === 3) base = 1.4;
        else if (c === 4) base = 1.6;
        else if (c < 10) base = 2.0;
        else base = cap;
        return Math.round(Math.min(cap, base) * 10) / 10;
    }

    /**
     * Enregistre une bonne réponse : incrémente le combo et met à jour `maxCombo`.
     *
     * @returns {{combo: number, multiplier: number, maxCombo: number}}
     */
    function recordCorrectAnswer() {
        const s = getStreakData();
        s.combo = (s.combo || 0) + 1;
        if (s.combo > (s.maxCombo || 0)) s.maxCombo = s.combo;
        _saveStreakData(s);
        return {
            combo: s.combo,
            multiplier: getMultiplier(s.combo),
            maxCombo: s.maxCombo
        };
    }

    /**
     * Enregistre une mauvaise réponse.
     * Si `protectedByShield` est vrai (potion bouclier active), préserve combo
     * et série ; sinon remet les deux compteurs à zéro.
     *
     * @param {boolean} [protectedByShield=false] - Indique si un bouclier absorbe l'erreur.
     * @returns {{combo: number, streak: number, multiplier: number, shieldSaved: boolean}}
     */
    function recordWrongAnswer(protectedByShield = false) {
        const s = getStreakData();
        if (protectedByShield) {
            return {
                combo: s.combo || 0,
                streak: s.count || 0,
                multiplier: getMultiplier(s.combo || 0),
                shieldSaved: true
            };
        }
        s.combo = 0;
        s.count = 0; // Remise à zéro de la série de victoires en cas d'erreur
        _saveStreakData(s);
        return {
            combo: 0,
            streak: 0,
            multiplier: 1.0,
            shieldSaved: false
        };
    }

    /**
     * Enregistre la victoire d'un niveau : incrémente la série (`count`), met à
     * jour le record (`best`) et horodate `lastPlayedDate` (AAAA-MM-JJ).
     *
     * @returns {{streak: number, best: number, combo: number, maxCombo: number, multiplier: number}}
     */
    function recordLevelVictory() {
        const s = getStreakData();
        s.count = (s.count || 0) + 1;
        if (s.count > (s.best || 0)) s.best = s.count;
        s.lastPlayedDate = new Date().toISOString().slice(0, 10);
        _saveStreakData(s);
        return {
            streak: s.count,
            best: s.best,
            combo: s.combo || 0,
            maxCombo: s.maxCombo || 0,
            multiplier: getMultiplier(s.combo || 0)
        };
    }

    /**
     * Réinitialise à zéro la série et le combo courants (conserve les records `best` et `maxCombo`).
     *
     * @returns {{count: number, best: number, combo: number, maxCombo: number, lastPlayedDate: string|null}}
     */
    function resetStreak() {
        const s = getStreakData();
        s.count = 0;
        s.combo = 0;
        _saveStreakData(s);
        return s;
    }

    /* =======================================================================
       11. COMPTES LOCAUX & CRYPTOGRAPHIE (PBKDF2 / MIGRATION LEGACY)
       =======================================================================
       Utilisé en mode local autonome (hors serveur PHP) et pour le code PIN
       local : privilégie WebCrypto PBKDF2-SHA256 (100 000 itérations, sel
       aléatoire 128 bits), avec repli dégradé en contexte HTTP non sécurisé
       où `crypto.subtle` est indisponible.
       ======================================================================= */

    /**
     * Récupère la liste des comptes stockés localement (`eduquest_local_users`).
     *
     * @returns {Array<{email: string, username: string, password: string, role?: string, created?: string}>}
     */
    function _getLocalUsers() {
        try { return JSON.parse(localStorage.getItem('eduquest_local_users') || '[]'); } catch { return []; }
    }

    /**
     * Sauvegarde la liste des comptes locaux dans `localStorage`.
     *
     * @param {Array<Object>} users - Liste complète des comptes.
     * @returns {void}
     */
    function _setLocalUsers(users) {
        try { localStorage.setItem('eduquest_local_users', JSON.stringify(users)); } catch { }
    }

    /**
     * Génère une chaîne hexadécimale aléatoire via `crypto.getRandomValues`
     * (repli `Math.random` uniquement si WebCrypto est absent).
     *
     * @param {number} [byteLen=16] - Nombre d'octets aléatoires.
     * @returns {string} Chaîne hexadécimale de longueur `2 * byteLen`.
     */
    function _randomHex(byteLen = 16) {
        const bytes = new Uint8Array(byteLen);
        if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
            crypto.getRandomValues(bytes);
        } else {
            for (let i = 0; i < byteLen; i++) bytes[i] = Math.floor(Math.random() * 256);
        }
        return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
    }

    /**
     * Convertit une chaîne hexadécimale en tableau d'octets `Uint8Array`.
     *
     * @param {string} hex - Chaîne hexadécimale (paires de caractères).
     * @returns {Uint8Array}
     */
    function _hexToBytes(hex) {
        const clean = String(hex || '');
        const out = new Uint8Array(Math.floor(clean.length / 2));
        for (let i = 0; i < out.length; i++) {
            out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
        }
        return out;
    }

    /**
     * Comparaison de chaînes en temps constant (XOR accumulé) pour éviter les
     * fuites temporelles lors de la vérification de hashes ou d'empreintes admin.
     *
     * @param {string} a - Première chaîne.
     * @param {string} b - Seconde chaîne.
     * @returns {boolean} `true` si strictement identiques.
     */
    function _constantTimeEqual(a, b) {
        const sa = String(a || '');
        const sb = String(b || '');
        let diff = sa.length ^ sb.length;
        const len = Math.max(sa.length, sb.length);
        for (let i = 0; i < len; i++) {
            diff |= (sa.charCodeAt(i) || 0) ^ (sb.charCodeAt(i) || 0);
        }
        return diff === 0;
    }

    /**
     * Calcule l'empreinte SHA-256 hexadécimale via `crypto.subtle.digest`.
     * Retourne `null` si WebCrypto n'est pas disponible (contexte non sécurisé).
     *
     * @param {string} str - Texte à hacher.
     * @returns {Promise<string|null>} Empreinte hexadécimale sur 64 caractères ou `null`.
     */
    async function _sha256Hex(str) {
        if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
            try {
                const encoded = new TextEncoder().encode(String(str || ''));
                const buf = await crypto.subtle.digest('SHA-256', encoded);
                return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
            } catch { }
        }
        return null;
    }

    /**
     * Empreinte rapide 64 bits non cryptographique (double mélange FNV-1a / Murmur).
     * Sert de repli lorsque `crypto.subtle` est bloqué (ex. HTTP LAN) et pour
     * dériver l'empreinte de session admin locale `_computeAdminProof()`.
     *
     * @param {string} str - Chaîne source.
     * @returns {string} Empreinte préfixée `'sh_fb_'`.
     */
    function _fallbackHash(str) {
        let h1 = 0x811c9dc5, h2 = 0x6c62272e;
        const s = String(str || '');
        for (let i = 0; i < s.length; i++) {
            const ch = s.charCodeAt(i);
            h1 = Math.imul(h1 ^ ch, 0x01000193);
            h2 = Math.imul(h2 ^ (ch + i), 0x5bd1e995);
        }
        return 'sh_fb_' + (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
    }

    /**
     * Hash sécurisé PBKDF2-SHA256 avec sel aléatoire par utilisateur (100 000 itérations).
     * Repli propre vers SHA-256 salé (`sh2_`) puis fallback salé (`shfb2_`) en
     * contexte HTTP non sécurisé.
     *
     * @param {string} str - Secret ou mot de passe en clair.
     * @param {string|null} [explicitSaltHex=null] - Sel hexadécimal imposé (vérification).
     * @returns {Promise<string>} Hash formaté `'pbkdf2_<sel>_<dérivé>'` (ou repli).
     */
    async function _secureHash(str, explicitSaltHex = null) {
        const saltHex = explicitSaltHex || _randomHex(16);
        if (typeof crypto !== 'undefined' && crypto.subtle
            && typeof crypto.subtle.importKey === 'function'
            && typeof crypto.subtle.deriveBits === 'function') {
            try {
                const enc = new TextEncoder();
                const keyMaterial = await crypto.subtle.importKey(
                    'raw',
                    enc.encode(String(str || '')),
                    { name: 'PBKDF2' },
                    false,
                    ['deriveBits']
                );
                const bits = await crypto.subtle.deriveBits(
                    { name: 'PBKDF2', salt: _hexToBytes(saltHex), iterations: 100000, hash: 'SHA-256' },
                    keyMaterial,
                    256
                );
                const hex = Array.from(new Uint8Array(bits)).map(b => b.toString(16).padStart(2, '0')).join('');
                return 'pbkdf2_' + saltHex + '_' + hex;
            } catch { }
        }
        const sha = await _sha256Hex(saltHex + ':' + String(str || ''));
        if (sha) return 'sh2_' + saltHex + '_' + sha;
        return _fallbackHash(saltHex + ':' + String(str || '')).replace('sh_fb_', 'shfb2_' + saltHex + '_');
    }

    /**
     * Vérifie un secret en clair contre un hash stocké multi-formats :
     * `pbkdf2_` (courant), `sh2_`, `shfb2_`, `sh_fb_`, `sh_`, `lh_` (legacy).
     * Positionne `needsUpgrade: true` pour tout format antérieur à PBKDF2 afin
     * que `login()` ré-encode silencieusement le mot de passe.
     *
     * @param {string} password - Secret fourni par l'utilisateur.
     * @param {string} storedHash - Hash persisté dans le compte ou la config PIN.
     * @returns {Promise<{ok: boolean, needsUpgrade: boolean}>}
     */
    async function _verifyPassword(password, storedHash) {
        const stored = String(storedHash || '');
        if (!stored) return { ok: false, needsUpgrade: false };

        if (stored.startsWith('pbkdf2_')) {
            const parts = stored.split('_');
            if (parts.length !== 3) return { ok: false, needsUpgrade: false };
            const derived = await _secureHash(password, parts[1]);
            return { ok: _constantTimeEqual(derived, stored), needsUpgrade: false };
        }
        if (stored.startsWith('sh2_')) {
            const parts = stored.split('_');
            if (parts.length !== 3) return { ok: false, needsUpgrade: false };
            const sha = await _sha256Hex(parts[1] + ':' + String(password || ''));
            return { ok: Boolean(sha && _constantTimeEqual('sh2_' + parts[1] + '_' + sha, stored)), needsUpgrade: true };
        }
        if (stored.startsWith('shfb2_')) {
            const parts = stored.split('_');
            if (parts.length !== 3) return { ok: false, needsUpgrade: false };
            const fb = _fallbackHash(parts[1] + ':' + String(password || '')).replace('sh_fb_', 'shfb2_' + parts[1] + '_');
            return { ok: _constantTimeEqual(fb, stored), needsUpgrade: true };
        }
        if (stored.startsWith('sh_fb_')) {
            return { ok: _constantTimeEqual(_fallbackHash(password), stored), needsUpgrade: true };
        }
        if (stored.startsWith('sh_')) {
            const sha = await _sha256Hex(password);
            return { ok: Boolean(sha && _constantTimeEqual('sh_' + sha, stored)), needsUpgrade: true };
        }
        if (stored.startsWith('lh_')) {
            return { ok: _constantTimeEqual(_legacyHash(password), stored), needsUpgrade: true };
        }
        return { ok: false, needsUpgrade: false };
    }

    /**
     * Calcule une empreinte d'intégrité de session admin liée à l'e-mail et au
     * hash de mot de passe stocké. Empêche une élévation triviale en modifiant
     * simplement `role: "admin"` dans `eduquest_session`.
     *
     * @param {string} email - E-mail du compte administrateur.
     * @param {string} storedPasswordHash - Hash de mot de passe persisté.
     * @returns {string} Empreinte de preuve à comparer en temps constant.
     */
    function _computeAdminProof(email, storedPasswordHash) {
        const cleanEmail = String(email || '').trim().toLowerCase();
        return _fallbackHash('eq-adm-proof::' + cleanEmail + '::' + String(storedPasswordHash || ''));
    }

    /**
     * Hash legacy 32 bits — conservé UNIQUEMENT pour la migration transparente
     * des anciens comptes locaux. Ne jamais utiliser pour de nouveaux comptes.
     *
     * @param {string} str - Mot de passe en clair.
     * @returns {string} Empreinte préfixée `'lh_'`.
     */
    function _legacyHash(str) {
        let hash = 0;
        for (let i = 0; i < str.length; i++) {
            hash = ((hash << 5) - hash) + str.charCodeAt(i);
            hash |= 0;
        }
        return 'lh_' + Math.abs(hash).toString(16);
    }

    /* =======================================================================
       12. SÉCURITÉ DU PANNEAU D'ADMINISTRATION
       =======================================================================
       Défense en profondeur côté client (et relais serveur en mode PHP) :
       - Politique de mot de passe robuste (≥ 8 car., lettre + chiffre, liste noire)
       - Vérification croisée de la session admin (anti-usurpation localStorage)
       - Verrou de session panneau isolé à l'onglet (`sessionStorage` + mémoire)
         avec expiration automatique par inactivité (1 à 120 min)
       - Anti-force brute progressif persistant (`localStorage` contre F5) :
         5 échecs → 60 s (1er palier) / 5 min (2e) / 15 min (3e+)
       - Code PIN secondaire optionnel hashé PBKDF2 (hors export AdminStore)
       - Journal d'audit borné aux 50 derniers événements sensibles
       ======================================================================= */
    const ADMIN_SEC_KEYS = {
        PANEL_LOCK: 'eduquest_admin_panel_lock', // sessionStorage uniquement (verrouillé à la fermeture de l'onglet)
        LOCKOUT: 'eduquest_admin_lockout',       // localStorage (persiste contre F5)
        SECURITY: 'eduquest_admin_security',     // localStorage (PIN hashé + délai d'inactivité)
        AUDIT: 'eduquest_admin_audit',           // localStorage (50 derniers événements)
    };
    const ADMIN_MAX_ATTEMPTS = 5;
    // Repli en mémoire si sessionStorage est bloqué (navigation privée stricte / Node)
    let _memPanelLock = null;

    /**
     * Retourne `sessionStorage` si disponible et accessible, sinon `null`.
     * @returns {Storage|null}
     */
    function _getSessionStore() {
        try {
            if (typeof sessionStorage !== 'undefined' && sessionStorage) return sessionStorage;
        } catch { }
        return null;
    }

    /**
     * Valide la robustesse d'un mot de passe administrateur (≥ 8 caractères,
     * au moins une lettre et un chiffre, absent de la liste noire triviale).
     *
     * @param {string} password - Mot de passe candidat.
     * @returns {{ok: boolean, error?: string}}
     */
    function validateAdminPassword(password) {
        const pw = String(password || '');
        if (pw.length < 8) {
            return { ok: false, error: 'Mot de passe administrateur trop court (8 caractères minimum).' };
        }
        if (!/[A-Za-zÀ-ÿ]/.test(pw) || !/[0-9]/.test(pw)) {
            return { ok: false, error: 'Le mot de passe administrateur doit contenir au moins une lettre et un chiffre.' };
        }
        const weak = ['password1', 'admin123', 'admin1234', '12345678', 'azerty12', 'azerty123', 'qwerty12', 'eduquest1'];
        if (weak.includes(pw.toLowerCase())) {
            return { ok: false, error: 'Ce mot de passe est trop courant. Choisissez un mot de passe plus robuste.' };
        }
        return { ok: true };
    }

    /**
     * Lit la configuration brute de sécurité admin (incluant `pinHash`, usage interne).
     *
     * @returns {{pinEnabled: boolean, pinHash: string, inactivityMinutes: number}}
     */
    function _readAdminSecurityRaw() {
        try {
            const parsed = JSON.parse(localStorage.getItem(ADMIN_SEC_KEYS.SECURITY) || '{}') || {};
            return {
                pinEnabled: Boolean(parsed.pinEnabled && parsed.pinHash),
                pinHash: typeof parsed.pinHash === 'string' ? parsed.pinHash : '',
                inactivityMinutes: Math.min(240, Math.max(1, parseInt(parsed.inactivityMinutes, 10) || 15)),
            };
        } catch {
            return { pinEnabled: false, pinHash: '', inactivityMinutes: 15 };
        }
    }

    /**
     * Persiste la configuration de sécurité admin dans `localStorage`.
     *
     * @param {{pinEnabled: boolean, pinHash: string, inactivityMinutes: number}} obj
     * @returns {void}
     */
    function _writeAdminSecurityRaw(obj) {
        try { localStorage.setItem(ADMIN_SEC_KEYS.SECURITY, JSON.stringify(obj)); } catch { }
    }

    /**
     * Retourne la vue publique de la configuration de sécurité admin (sans exposer `pinHash`).
     *
     * @returns {{pinEnabled: boolean, inactivityMinutes: number}}
     */
    function getAdminSecurityConfig() {
        const raw = _readAdminSecurityRaw();
        return {
            pinEnabled: raw.pinEnabled,
            inactivityMinutes: raw.inactivityMinutes,
        };
    }

    /**
     * Active ou met à jour le code PIN secondaire d'administration (4 à 32 car.,
     * stocké uniquement sous forme de hash PBKDF2) et consigne l'action dans l'audit.
     *
     * @param {string} pin - Nouveau code PIN en clair.
     * @returns {Promise<{ok: boolean, error?: string}>}
     */
    async function setAdminPin(pin) {
        const clean = String(pin || '').trim();
        if (clean.length < 4 || clean.length > 32) {
            return { ok: false, error: 'Le code PIN d’accès doit contenir entre 4 et 32 caractères.' };
        }
        const raw = _readAdminSecurityRaw();
        raw.pinHash = await _secureHash(clean);
        raw.pinEnabled = true;
        _writeAdminSecurityRaw(raw);
        appendAdminAudit('pin_enabled', 'Code PIN administrateur activé/mis à jour');
        return { ok: true };
    }

    /**
     * Désactive le code PIN administrateur et efface son hash.
     *
     * @returns {{ok: true}}
     */
    function disableAdminPin() {
        const raw = _readAdminSecurityRaw();
        raw.pinHash = '';
        raw.pinEnabled = false;
        _writeAdminSecurityRaw(raw);
        appendAdminAudit('pin_disabled', 'Code PIN administrateur désactivé');
        return { ok: true };
    }

    /**
     * Vérifie le code PIN secondaire administrateur.
     * En mode PHP (`SERVER`), délègue à `api/auth.php` (`verify_pin`) et applique
     * l'état frais renvoyé par le serveur en cas de succès.
     *
     * @param {string} pin - Code PIN saisi.
     * @returns {Promise<{ok: boolean, error?: string|null}>}
     */
    async function verifyAdminPin(pin) {
        if (SERVER) {
            const res = await serverRequest('auth.php', { action: 'verify_pin', pin: String(pin || '').trim() });
            if (res.ok && res.data && res.data.state && typeof window !== 'undefined' && window.EduSync) {
                window.EduSync.applyState(res.data.state, res.data.generatedAt);
            }
            return { ok: res.ok, error: res.error };
        }
        const raw = _readAdminSecurityRaw();
        if (!raw.pinEnabled || !raw.pinHash) return { ok: true };
        const res = await _verifyPassword(String(pin || '').trim(), raw.pinHash);
        return { ok: res.ok };
    }

    /**
     * Met à jour le délai de verrouillage automatique du panneau admin (borné entre 1 et 120 min).
     *
     * @param {number|string} mins - Durée d'inactivité autorisée en minutes.
     * @returns {{ok: true, inactivityMinutes: number}}
     */
    function setAdminInactivityMinutes(mins) {
        const n = Math.min(240, Math.max(1, parseInt(mins, 10) || 15));
        const raw = _readAdminSecurityRaw();
        raw.inactivityMinutes = n;
        _writeAdminSecurityRaw(raw);
        appendAdminAudit('timeout_updated', `Verrouillage automatique réglé sur ${n} min`);
        return { ok: true, inactivityMinutes: n };
    }

    /**
     * Vérifie de manière croisée que la session courante appartient réellement à
     * un compte administrateur légitime (anti-usurpation de `localStorage`) :
     * - Mode API REST : contrôle de présence du token JWT.
     * - Mode PHP/MySQL : recoupe le rôle et l'e-mail contre l'état serveur en mémoire (`EduSync.user`).
     * - Mode local : vérifie l'existence du compte admin + `adminProof` en temps constant.
     *
     * @returns {{ok: boolean, user?: {username: string, email: string, role: 'admin'}, proof?: string, reason?: string}}
     */
    function verifyAdminSession() {
        const session = _getSession();
        if (!session || session.role !== 'admin') {
            return { ok: false, reason: 'not_admin' };
        }
        if (USE_API) {
            if (!session.token) return { ok: false, reason: 'missing_token' };
            return { ok: true, user: { username: session.username, email: session.email, role: 'admin' } };
        }
        if (SERVER) {
            // Le rôle est vérifié contre l'objet serveur en mémoire (non modifiable par localStorage).
            const srvUser = (typeof window !== 'undefined' && window.EduSync)
                ? window.EduSync.user
                : (SERVER.user || null);
            if (!session.server || !srvUser || _normalizeRole(srvUser.role) !== 'admin') {
                return { ok: false, reason: 'invalid_account' };
            }
            if (String(srvUser.email || '').trim().toLowerCase() !== String(session.email || '').trim().toLowerCase()) {
                return { ok: false, reason: 'invalid_account' };
            }
            return { ok: true, user: { username: srvUser.username, email: srvUser.email, role: 'admin' }, proof: 'server' };
        }
        const cleanEmail = String(session.email || '').trim().toLowerCase();
        const users = _getLocalUsers();
        const realUser = users.find(u => String(u && u.email || '').trim().toLowerCase() === cleanEmail);
        if (!realUser || _normalizeRole(realUser.role) !== 'admin') {
            return { ok: false, reason: 'invalid_account' };
        }
        const expectedProof = _computeAdminProof(realUser.email, realUser.password);
        if (!session.adminProof || !_constantTimeEqual(session.adminProof, expectedProof)) {
            return { ok: false, reason: 'invalid_proof' };
        }
        return { ok: true, user: { username: realUser.username, email: realUser.email, role: 'admin' }, proof: expectedProof };
    }

    /**
     * Lit le jeton de verrouillage du panneau admin dans `sessionStorage` (ou mémoire).
     * @returns {{email: string, proof: string, token: string, openedAt: number, lastActivityAt: number}|null}
     */
    function _readPanelLock() {
        const store = _getSessionStore();
        try {
            const raw = store ? store.getItem(ADMIN_SEC_KEYS.PANEL_LOCK) : _memPanelLock;
            return raw ? JSON.parse(raw) : null;
        } catch { return null; }
    }

    /**
     * Écrit ou supprime le jeton de verrouillage du panneau admin dans `sessionStorage`.
     *
     * @param {Object|null} obj - Objet verrou ou `null` pour verrouiller.
     * @returns {void}
     */
    function _writePanelLock(obj) {
        const serialized = obj ? JSON.stringify(obj) : null;
        const store = _getSessionStore();
        _memPanelLock = serialized;
        try {
            if (store) {
                if (serialized) store.setItem(ADMIN_SEC_KEYS.PANEL_LOCK, serialized);
                else store.removeItem(ADMIN_SEC_KEYS.PANEL_LOCK);
            }
        } catch { }
    }

    /**
     * Déverrouille le panneau administrateur pour l'onglet courant après validation
     * de `verifyAdminSession()`.
     *
     * @returns {{ok: boolean, user?: {username: string, email: string, role: 'admin'}, reason?: string}}
     */
    function openAdminPanelSession() {
        const verified = verifyAdminSession();
        if (!verified.ok) return { ok: false, reason: verified.reason };
        const now = Date.now();
        _writePanelLock({
            email: verified.user.email,
            proof: verified.proof || 'api',
            token: _randomHex(16),
            openedAt: now,
            lastActivityAt: now,
        });
        return { ok: true, user: verified.user };
    }

    /**
     * Déverrouille le panneau administrateur côté serveur pour un administrateur
     * déjà connecté au jeu, sans jamais fermer sa session jeu en cas d'échec.
     *
     * @param {string} email - Adresse e-mail de l'administrateur connecté.
     * @param {string} password - Mot de passe administrateur.
     * @param {string} [pin=''] - Code PIN si activé.
     * @param {string} [totp=''] - Code de double authentification (TOTP) si l'admin l'a activée.
     * @returns {Promise<{ok: boolean, error?: string|null}>}
     */
    async function unlockAdminPanel(email, password, pin = '', totp = '') {
        if (SERVER) {
            const res = await serverRequest('auth.php', {
                action: 'unlock_admin',
                email: String(email || '').trim().toLowerCase(),
                password: String(password || ''),
                pin: String(pin || '').trim(),
                totp: String(totp || '').replace(/\s+/g, ''),
            });
            if (!res.ok) return { ok: false, error: res.error || 'Déverrouillage refusé.' };
            if (res.data && res.data.state && typeof window !== 'undefined' && window.EduSync) {
                window.EduSync.applyState(res.data.state, res.data.generatedAt);
            }
            if (typeof window !== 'undefined' && window.EduSync && typeof window.EduSync.setAdminPanelUnlocked === 'function') {
                window.EduSync.setAdminPanelUnlocked(true);
            }
            openAdminPanelSession();
            return { ok: true, error: null };
        }
        return { ok: false, error: 'Mode serveur requis.' };
    }

    /**
     * Verrouille immédiatement le panneau administrateur (supprime le verrou
     * `sessionStorage`) et notifie `api/auth.php` (`lock_admin`) en mode serveur.
     * La session jeu de l'utilisateur reste intacte.
     *
     * @param {boolean} [notifyServer=true] - Si `false`, évite un appel serveur redondant (ex. lors de `logout()`).
     * @returns {void}
     */
    function lockAdminPanelSession(notifyServer = true) {
        const hadLock = Boolean(_readPanelLock());
        _writePanelLock(null);
        if (typeof window !== 'undefined' && window.EduSync && typeof window.EduSync.setAdminPanelUnlocked === 'function') {
            window.EduSync.setAdminPanelUnlocked(false);
        }
        if (SERVER && notifyServer && hadLock) {
            serverRequest('auth.php', { action: 'lock_admin' }).catch(() => { });
        }
    }

    let _lastServerAdminPing = 0;

    /**
     * Met à jour l'horodatage `lastActivityAt` du verrou panneau pour repousser
     * l'expiration automatique par inactivité (et synchronise le minuteur serveur
     * au plus une fois toutes les 2 minutes tant que l'admin est actif sur admin.php).
     *
     * @returns {boolean} `true` si un verrou actif a été rafraîchi.
     */
    function touchAdminPanelSession() {
        const lock = _readPanelLock();
        if (!lock) return false;
        const now = Date.now();
        lock.lastActivityAt = now;
        _writePanelLock(lock);
        if (SERVER && (now - _lastServerAdminPing) >= 120000) {
            _lastServerAdminPing = now;
            serverRequest('auth.php', { action: 'ping_admin' }).then(res => {
                if (res && res.ok && res.data && res.data.unlocked === false) {
                    lockAdminPanelSession(false);
                }
            }).catch(() => { });
        }
        return true;
    }

    /**
     * Garde complet du panneau d'administration : vérifie la session admin, la
     * correspondance e-mail/preuve du verrou d'onglet et le délai d'inactivité.
     * Verrouille automatiquement et journalise `'lock_auto'` en cas d'expiration
     * SANS déconnecter l'administrateur du jeu.
     *
     * @returns {{ok: boolean, user?: {username: string, email: string, role: 'admin'}, reason?: string}}
     */
    function checkAdminPanelSession() {
        const verified = verifyAdminSession();
        if (!verified.ok) {
            lockAdminPanelSession();
            return { ok: false, reason: verified.reason };
        }
        if (SERVER && typeof window !== 'undefined' && window.EduSync && window.EduSync.adminPanelUnlocked === false) {
            _writePanelLock(null);
            return { ok: false, reason: 'locked' };
        }
        const lock = _readPanelLock();
        if (!lock || String(lock.email || '').toLowerCase() !== String(verified.user.email || '').toLowerCase()) {
            return { ok: false, reason: 'locked' };
        }
        if (!USE_API && (!lock.proof || !_constantTimeEqual(lock.proof, verified.proof))) {
            lockAdminPanelSession();
            return { ok: false, reason: 'invalid_proof' };
        }
        const timeoutMs = _readAdminSecurityRaw().inactivityMinutes * 60 * 1000;
        if (Date.now() - (Number(lock.lastActivityAt) || 0) > timeoutMs) {
            lockAdminPanelSession();
            appendAdminAudit('lock_auto', 'Panneau admin verrouillé après inactivité (session jeu conservée)');
            return { ok: false, reason: 'expired' };
        }
        return { ok: true, user: verified.user };
    }

    /**
     * Lit l'état du compteur anti-force brute persisté dans `localStorage`.
     * @returns {{attempts: number, strikes: number, lockedUntil: number}}
     */
    function _readLockout() {
        try {
            const p = JSON.parse(localStorage.getItem(ADMIN_SEC_KEYS.LOCKOUT) || '{}') || {};
            return {
                attempts: Math.max(0, parseInt(p.attempts, 10) || 0),
                strikes: Math.max(0, parseInt(p.strikes, 10) || 0),
                lockedUntil: Math.max(0, parseInt(p.lockedUntil, 10) || 0),
            };
        } catch {
            return { attempts: 0, strikes: 0, lockedUntil: 0 };
        }
    }

    /**
     * Écrit l'état du compteur anti-force brute dans `localStorage`.
     * @param {{attempts: number, strikes: number, lockedUntil: number}} obj
     * @returns {void}
     */
    function _writeLockout(obj) {
        try { localStorage.setItem(ADMIN_SEC_KEYS.LOCKOUT, JSON.stringify(obj)); } catch { }
    }

    /**
     * Retourne l'état courant du blocage anti-force brute pour la connexion admin.
     *
     * @returns {{locked: boolean, remainingMs: number, attempts: number, maxAttempts: number, strikes: number}}
     */
    function getAdminLockoutStatus() {
        const st = _readLockout();
        const now = Date.now();
        const remainingMs = st.lockedUntil > now ? (st.lockedUntil - now) : 0;
        return {
            locked: remainingMs > 0,
            remainingMs,
            attempts: st.attempts,
            maxAttempts: ADMIN_MAX_ATTEMPTS,
            strikes: st.strikes,
        };
    }

    /**
     * Enregistre un échec d'authentification admin et applique un blocage
     * progressif toutes les 5 tentatives (60 s → 300 s → 900 s), avec audit.
     *
     * @param {string} [email=''] - Adresse e-mail tentée (tronquée à 60 car. dans l'audit).
     * @returns {{locked: boolean, remainingMs: number, attempts: number, maxAttempts: number, strikes: number}}
     */
    function recordAdminLoginFailure(email = '') {
        const st = _readLockout();
        const now = Date.now();
        if (st.lockedUntil > now) {
            return getAdminLockoutStatus();
        }
        st.attempts += 1;
        if (st.attempts >= ADMIN_MAX_ATTEMPTS) {
            st.strikes += 1;
            const durationSec = st.strikes === 1 ? 60 : (st.strikes === 2 ? 300 : 900);
            st.lockedUntil = now + durationSec * 1000;
            st.attempts = 0;
            appendAdminAudit('lockout', `Blocage anti-force brute (${durationSec}s) après 5 échecs${email ? ' (' + String(email).slice(0, 60) + ')' : ''}`);
        } else {
            appendAdminAudit('login_fail', `Échec de connexion admin (${st.attempts}/${ADMIN_MAX_ATTEMPTS})${email ? ' — ' + String(email).slice(0, 60) : ''}`);
        }
        _writeLockout(st);
        return getAdminLockoutStatus();
    }

    /**
     * Réinitialise le compteur d'échecs et le verrou anti-force brute (après connexion réussie).
     * @returns {void}
     */
    function clearAdminLoginFailures() {
        try { localStorage.removeItem(ADMIN_SEC_KEYS.LOCKOUT); } catch { }
    }

    /**
     * Lit le journal d'audit administrateur (du plus récent au plus ancien, max 50 entrées).
     *
     * @returns {Array<{ts: string, actor: string, action: string, detail: string}>}
     */
    function getAdminAuditLog() {
        try {
            const parsed = JSON.parse(localStorage.getItem(ADMIN_SEC_KEYS.AUDIT) || '[]');
            return Array.isArray(parsed) ? parsed : [];
        } catch { return []; }
    }

    /**
     * Ajoute une entrée horodatée en tête du journal d'audit admin (tronquée à
     * 50 entrées FIFO pour limiter l'empreinte `localStorage`).
     *
     * @param {string} action - Code d'action court (ex. `'login_ok'`, `'pin_enabled'`, `'lock_auto'`).
     * @param {string} [detail=''] - Description lisible (tronquée à 200 caractères).
     * @returns {void}
     */
    function appendAdminAudit(action, detail = '') {
        try {
            const log = getAdminAuditLog();
            const cur = _getSession();
            log.unshift({
                ts: new Date().toISOString(),
                actor: (cur && cur.email) ? String(cur.email).slice(0, 80) : 'anonyme',
                action: String(action || 'event').slice(0, 40),
                detail: String(detail || '').slice(0, 200),
            });
            if (log.length > 50) log.length = 50;
            localStorage.setItem(ADMIN_SEC_KEYS.AUDIT, JSON.stringify(log));
        } catch { }
    }

    /**
     * Vide intégralement le journal d'audit administrateur.
     * @returns {void}
     */
    function clearAdminAuditLog() {
        try { localStorage.removeItem(ADMIN_SEC_KEYS.AUDIT); } catch { }
    }

    /* =======================================================================
       13. GESTION DES MEMBRES & CONFORMITÉ RGPD
       =======================================================================
       Utilisée par `admin.php` (onglet Membres) et la modification du profil :
       - En mode serveur PHP (`SERVER`), relaie vers `api/members.php` et `api/auth.php`.
       - En mode local, manipule `eduquest_local_users` et les clés scopées.
       - Invariant de sécurité : impossible de supprimer ou rétrograder le
         dernier compte ayant le rôle `'admin'`.
       ======================================================================= */

    /**
     * Normalise un rôle utilisateur vers la liste fermée `'admin' | 'eleve'`.
     * @param {string} role
     * @returns {'admin'|'eleve'}
     */
    function _normalizeRole(role) {
        if (role === 'admin') return 'admin';
        if (role === 'enseignant') return 'enseignant';
        return 'eleve';
    }

    /**
     * Compte le nombre de comptes disposant du rôle `'admin'` dans un tableau.
     * @param {Array<{role?: string}>} users
     * @returns {number}
     */
    function _countAdmins(users) {
        return users.filter(u => (u.role || 'eleve') === 'admin').length;
    }

    /**
     * Calcule l'identifiant de portée `localStorage` associé à une adresse e-mail.
     * @param {string} email
     * @returns {string} Ex. `'u_alice_edu_fr'`.
     */
    function _scopeForEmail(email) {
        return 'u_' + String(email || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '_');
    }

    /**
     * Lit les statistiques d'un compte donné (classe, filière, XP, pièces, nombre de badges).
     * En mode serveur PHP, consulte `_membersCache` alimenté par `listLocalMembers()`.
     *
     * @param {string} email - Adresse e-mail du membre.
     * @returns {{niveau: string, filiere: string, xp: number, coins: number, badgesCount: number}}
     */
    function getLocalMemberStats(email) {
        if (SERVER) {
            const mail = String(email || '').trim().toLowerCase();
            const m = _membersCache.find(x => String(x.email || '').toLowerCase() === mail) || {};
            return {
                niveau: m.niveau || '6eme',
                filiere: m.filiere || 'generale',
                xp: m.xp || 0,
                coins: m.coins ?? 30,
                badgesCount: m.badgesCount || 0,
            };
        }
        const scope = _scopeForEmail(email);
        let opts = {};
        try { opts = JSON.parse(localStorage.getItem('eduquest_opts_' + scope) || '{}'); } catch { }
        const niveau = (function () {
            try { return localStorage.getItem('eduquest_niveau_' + scope) || '6eme'; } catch { return '6eme'; }
        })();
        const filiere = (function () {
            try { return localStorage.getItem('eduquest_filiere_' + scope) || 'generale'; } catch { return 'generale'; }
        })();
        let badges = [];
        try { badges = JSON.parse(opts.dash_badges || '[]'); } catch { }
        return {
            niveau,
            filiere,
            xp: parseInt(opts.dash_xp || '0', 10) || 0,
            coins: parseInt(opts.dash_coins || '30', 10) || 0,
            badgesCount: Array.isArray(badges) ? badges.length : 0,
        };
    }

    /**
     * Purge les clés `localStorage` rattachées à une portée utilisateur :
     * - `includeOptions = true` : effacement RGPD complet lors de la suppression d'un compte.
     * - `includeOptions = false` : réinitialisation de la progression ludique tout en conservant les métadonnées compte.
     *
     * @param {string} scope - Portée issue de `_scopeForEmail()`.
     * @param {boolean} [includeOptions=true] - Inclure options, niveau et filière.
     * @returns {void}
     */
    function _purgeLocalScope(scope, includeOptions = true) {
        try {
            const remove = [];
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (!k) continue;
                const isProgressOrData =
                    k.startsWith('eduquest_prog_' + scope) ||
                    k.startsWith('eduquest_attempts_' + scope) ||
                    k.startsWith('eduquest_adaptive_' + scope) ||
                    k === 'eduquest_streak_' + scope ||
                    k === 'eduquest_quests_' + scope ||
                    k === 'eduquest_boosters_' + scope ||
                    k === 'eduquest_boosters_history_' + scope;
                const isAccountMeta = includeOptions && (
                    k === 'eduquest_opts_' + scope ||
                    k === 'eduquest_niveau_' + scope ||
                    k === 'eduquest_filiere_' + scope
                );
                if (isProgressOrData || isAccountMeta) remove.push(k);
            }
            remove.forEach(k => localStorage.removeItem(k));
        } catch { }
    }

    /**
     * Met à jour la classe, la filière, l'XP, les pièces ou réinitialise la
     * progression d'un compte depuis le panneau d'administration.
     * Attention : retourne une `Promise` en mode `SERVER`, ou un objet synchrone en mode local.
     *
     * @param {string} email - E-mail du membre cible.
     * @param {{niveau?: string, filiere?: string, xp?: number, coins?: number, resetProgress?: boolean}} [patch={}]
     * @returns {{ok: boolean, stats?: Object, error?: string}|Promise<{ok: boolean, stats?: Object, error?: string}>}
     */
    function updateLocalMemberData(email, patch = {}) {
        if (SERVER) {
            // Version asynchrone (Promise) : admin.js l'attend avec await
            return serverRequest('members.php', { action: 'update_data', email, patch })
                .then(r => r.ok ? { ok: true, stats: r.data.stats } : { ok: false, error: r.error });
        }
        if (USE_API) return { ok: false, error: 'Mode API SQL : gérez les données depuis votre backend.' };
        const cleanMail = String(email || '').trim().toLowerCase();
        const users = _getLocalUsers();
        const target = users.find(u => String(u && u.email || '').trim().toLowerCase() === cleanMail);
        if (!target) return { ok: false, error: 'Compte introuvable.' };
        const scope = _scopeForEmail(target.email);
        try {
            if (typeof patch.niveau === 'string' && patch.niveau.trim()) {
                localStorage.setItem('eduquest_niveau_' + scope, patch.niveau.trim());
            }
            if (typeof patch.filiere === 'string' && patch.filiere.trim()) {
                localStorage.setItem('eduquest_filiere_' + scope, patch.filiere.trim().toLowerCase());
            }
            if (patch.xp !== undefined || patch.coins !== undefined || patch.resetProgress) {
                const optKey = 'eduquest_opts_' + scope;
                let opts = {};
                try { opts = JSON.parse(localStorage.getItem(optKey) || '{}'); } catch { }
                if (patch.resetProgress) {
                    opts.dash_xp = '0';
                    opts.dash_coins = '30';
                    opts.dash_badges = '[]';
                    opts.dash_progress = '{}';
                    opts.dash_total_score = '0';
                    _purgeLocalScope(scope, false);
                } else {
                    if (patch.xp !== undefined) opts.dash_xp = String(Math.max(0, parseInt(patch.xp, 10) || 0));
                    if (patch.coins !== undefined) opts.dash_coins = String(Math.max(0, parseInt(patch.coins, 10) || 0));
                }
                localStorage.setItem(optKey, JSON.stringify(opts));
            }
        } catch {
            return { ok: false, error: 'Impossible de modifier le stockage local.' };
        }
        return { ok: true, stats: getLocalMemberStats(target.email) };
    }

    /**
     * Retourne la liste des membres (sans mot de passe) enrichie de leurs
     * statistiques. En mode serveur PHP pour un visiteur non connecté admin,
     * synthétise des placeholders afin que `admin.js` sache s'il existe déjà
     * un premier administrateur sans divulguer d'adresses e-mail.
     *
     * @returns {Promise<{ok: boolean, data?: Array<Object>, error?: string}>}
     */
    async function listLocalMembers() {
        if (SERVER) {
            const r = await serverRequest('members.php', { action: 'list' });
            if (!r.ok) return { ok: false, error: r.error };
            let data = Array.isArray(r.data.data) ? r.data.data : [];
            if (!data.length && r.data.adminCount > 0) {
                // Visiteur non admin : le serveur indique seulement qu'un administrateur existe
                data = Array.from({ length: r.data.adminCount }, () => ({ email: '', username: '', role: 'admin', placeholder: true }));
            }
            _membersCache = data;
            return { ok: true, data };
        }
        if (USE_API) return { ok: false, error: 'Mode API SQL : gérez les membres depuis votre backend.' };
        const data = _getLocalUsers().map(u => {
            const stats = getLocalMemberStats(u.email);
            return {
                email: u.email,
                username: u.username,
                role: u.role || 'eleve',
                created: u.created || null,
                niveau: stats.niveau,
                filiere: stats.filiere,
                xp: stats.xp,
                coins: stats.coins,
                badgesCount: stats.badgesCount,
            };
        });
        return { ok: true, data };
    }

    /**
     * Crée un compte membre (e-mail unique, mot de passe ≥ 6 caractères, rôle `'eleve'|'admin'`).
     *
     * @param {string} email - Adresse e-mail unique.
     * @param {string} username - Pseudo affiché.
     * @param {string} password - Mot de passe en clair.
     * @param {'eleve'|'admin'} [role='eleve'] - Rôle attribué.
     * @returns {Promise<{ok: boolean, data?: {email: string, username: string, role: string}, error?: string}>}
     */
    async function createLocalMember(email, username, password, role = 'eleve') {
        if (SERVER) {
            const r = await serverRequest('members.php', { action: 'create', email, username, password, role: _normalizeRole(role) });
            return r.ok ? { ok: true, data: r.data.data } : { ok: false, error: r.error };
        }
        if (USE_API) return { ok: false, error: 'Mode API SQL : gérez les membres depuis votre backend.' };
        const mail = String(email || '').trim().toLowerCase();
        const pseudo = String(username || '').trim();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) return { ok: false, error: 'Adresse e-mail invalide.' };
        if (!pseudo) return { ok: false, error: 'Le pseudo ne peut pas être vide.' };
        if (String(password || '').length < 6) return { ok: false, error: 'Mot de passe trop court (6 caractères minimum).' };
        const users = _getLocalUsers();
        if (users.some(u => u.email.toLowerCase() === mail)) return { ok: false, error: 'Cet e-mail est déjà utilisé.' };
        users.push({ email: mail, username: pseudo, password: await _secureHash(password), role: _normalizeRole(role), created: new Date().toISOString() });
        _setLocalUsers(users);
        return { ok: true, data: { email: mail, username: pseudo, role: _normalizeRole(role) } };
    }

    /**
     * Modifie les informations d'identité/rôle d'un membre existant.
     * Empêche la rétrogradation du dernier administrateur.
     *
     * @param {string} email - E-mail identifiant le membre.
     * @param {{username?: string, password?: string, role?: 'eleve'|'admin'}} [patch={}]
     * @returns {Promise<{ok: boolean, data?: {email: string, username: string, role: string}, error?: string}>}
     */
    async function updateLocalMember(email, patch = {}) {
        if (SERVER) {
            const r = await serverRequest('members.php', { action: 'update', email, patch });
            return r.ok ? { ok: true, data: r.data.data } : { ok: false, error: r.error };
        }
        if (USE_API) return { ok: false, error: 'Mode API SQL : gérez les membres depuis votre backend.' };
        const cleanMail = String(email || '').trim().toLowerCase();
        const users = _getLocalUsers();
        const idx = users.findIndex(u => String(u && u.email || '').trim().toLowerCase() === cleanMail);
        if (idx === -1) return { ok: false, error: 'Compte introuvable.' };
        const user = users[idx];
        if (patch.username !== undefined) {
            const pseudo = String(patch.username).trim();
            if (!pseudo) return { ok: false, error: 'Le pseudo ne peut pas être vide.' };
            user.username = pseudo;
        }
        if (patch.password !== undefined) {
            const pw = String(patch.password || '');
            if (pw && pw.length < 6) return { ok: false, error: 'Mot de passe trop court (6 caractères minimum).' };
            if (pw) user.password = await _secureHash(pw);
        }
        if (patch.role !== undefined) {
            const newRole = _normalizeRole(patch.role);
            const wasAdmin = (user.role || 'eleve') === 'admin';
            if (wasAdmin && newRole !== 'admin' && _countAdmins(users) <= 1) {
                return { ok: false, error: 'Impossible de rétrograder le dernier administrateur.' };
            }
            user.role = newRole;
        }
        _setLocalUsers(users);
        return { ok: true, data: { email: user.email, username: user.username, role: user.role || 'eleve' } };
    }

    /**
     * Supprime un compte membre et purge intégralement ses données locales
     * (conformité RGPD — droit à l'effacement). Protège le dernier administrateur.
     *
     * @param {string} email - E-mail du compte à supprimer.
     * @returns {Promise<{ok: boolean, error?: string}>}
     */
    async function deleteLocalMember(email) {
        if (SERVER) {
            const r = await serverRequest('members.php', { action: 'delete', email });
            if (!r.ok) return { ok: false, error: r.error };
            if (r.data.self) {
                lockAdminPanelSession();
                _setSession(null);
                if (typeof window !== 'undefined' && window.EduSync) window.EduSync.setUser(null);
            }
            return { ok: true };
        }
        if (USE_API) return { ok: false, error: 'Mode API SQL : gérez les membres depuis votre backend.' };
        const cleanMail = String(email || '').trim().toLowerCase();
        const users = _getLocalUsers();
        const idx = users.findIndex(u => String(u && u.email || '').trim().toLowerCase() === cleanMail);
        if (idx === -1) return { ok: false, error: 'Compte introuvable.' };
        if ((users[idx].role || 'eleve') === 'admin' && _countAdmins(users) <= 1) {
            return { ok: false, error: 'Impossible de supprimer le dernier administrateur.' };
        }
        const removedEmail = users[idx].email;
        users.splice(idx, 1);
        _setLocalUsers(users);
        // Effacement RGPD complet des données locales du compte supprimé
        _purgeLocalScope(_scopeForEmail(removedEmail), true);
        // Si le compte supprimé était celui connecté sur cet appareil, on coupe la session
        const session = _getSession();
        if (session && String(session.email || '').trim().toLowerCase() === cleanMail) _setSession(null);
        return { ok: true };
    }

    /**
     * Met à jour le profil (pseudo et/ou mot de passe) de l'utilisateur
     * actuellement connecté et recalcule `adminProof` si le compte est admin.
     *
     * @param {{username?: string, password?: string}} [patch={}]
     * @returns {Promise<{ok: boolean, data?: {username: string, email: string, role: string}, error?: string}>}
     */
    async function updateProfile(patch = {}) {
        if (SERVER) {
            const r = await serverRequest('auth.php', { action: 'profile', patch });
            if (!r.ok) return { ok: false, error: r.error };
            const session = _getSession();
            if (session && r.data.data) _setSession({ ...session, username: r.data.data.username });
            return { ok: true, data: r.data.data };
        }
        if (USE_API) return { ok: false, error: 'Mode API SQL : non disponible localement.' };
        const session = _getSession();
        if (!session) return { ok: false, error: 'Aucune session active.' };
        const users = _getLocalUsers();
        const idx = users.findIndex(u => u.email === session.email);
        if (idx === -1) return { ok: false, error: 'Compte introuvable.' };
        const user = users[idx];
        if (patch.username !== undefined) {
            const pseudo = String(patch.username).trim();
            if (!pseudo) return { ok: false, error: 'Le pseudo ne peut pas être vide.' };
            user.username = pseudo;
        }
        if (patch.password !== undefined) {
            const pw = String(patch.password || '');
            if (pw && pw.length < 6) return { ok: false, error: 'Mot de passe trop court (6 caractères minimum).' };
            if (pw) user.password = await _secureHash(pw);
        }
        _setLocalUsers(users);
        // Actualise la session (le token reste valide, le pseudo et la preuve admin sont mis à jour)
        const nextSess = { ...session, username: user.username };
        if (_normalizeRole(user.role) === 'admin') {
            nextSess.adminProof = _computeAdminProof(user.email, user.password);
        }
        _setSession(nextSess);
        if (_normalizeRole(user.role) === 'admin' && _readPanelLock()) {
            openAdminPanelSession();
        }
        return { ok: true, data: { username: user.username, email: user.email, role: user.role || 'eleve' } };
    }

    /* =======================================================================
       14. ÉTAT AUDIO MULTI-PAGES
       =======================================================================
       Persiste l'index de piste et la position (en secondes) lors des
       changements de page pour assurer une continuité sonore fluide.
       ======================================================================= */

    /**
     * Récupère l'état de la musique sauvegardé (piste et position).
     *
     * @returns {{track: number, time: number}} Index dans la playlist et position (s).
     */
    function getMusicState() {
        try {
            return {
                track: parseInt(localStorage.getItem(KEYS.TRACK) || '0', 10) || 0,
                time: parseFloat(localStorage.getItem(KEYS.MUSIC_TIME) || '0') || 0,
            };
        } catch {
            return { track: 0, time: 0 };
        }
    }

    /**
     * Sauvegarde l'état actuel de la musique (appelé à chaque changement de
     * piste et sur `beforeunload`).
     *
     * @param {number} track - Index de la piste courante dans la playlist.
     * @param {number} time - Position en secondes dans la piste courante.
     * @returns {void}
     */
    function setMusicState(track, time) {
        try {
            localStorage.setItem(KEYS.TRACK, String(track));
            localStorage.setItem(KEYS.MUSIC_TIME, String(time));
        } catch { }
    }

    /* =======================================================================
       15. QUÊTES JOURNALIÈRES ISOLÉES PAR COMPTE
       =======================================================================
       Sauvegarde l'avancement quotidien des quêtes (avec migration legacy
       transparente pour le profil invité).
       ======================================================================= */

    /**
     * Clé `localStorage` des quêtes journalières du joueur courant.
     * @returns {string}
     */
    function _questsKey() {
        return 'eduquest_quests_' + _userScope();
    }

    /**
     * Lit l'objet des quêtes journalières pour l'utilisateur courant.
     *
     * @returns {Object|null} État des quêtes du jour, ou `null` si absent.
     */
    function getDailyQuests() {
        try {
            const key = _questsKey();
            let raw = localStorage.getItem(key);
            if (!raw && _userScope() === 'guest') {
                raw = localStorage.getItem(KEYS.QUESTS);
                if (raw) {
                    try { localStorage.setItem(key, raw); } catch { }
                }
            }
            return raw ? JSON.parse(raw) : null;
        } catch { return null; }
    }

    /**
     * Sauvegarde l'état des quêtes journalières (maintient aussi la clé legacy
     * en portée invité).
     *
     * @param {Object} questsObj - État complet des quêtes du jour.
     * @returns {void}
     */
    function saveDailyQuests(questsObj) {
        try {
            localStorage.setItem(_questsKey(), JSON.stringify(questsObj));
            if (_userScope() === 'guest') {
                localStorage.setItem(KEYS.QUESTS, JSON.stringify(questsObj));
            }
        } catch { }
    }

    /* =======================================================================
       16. SUIVI ANTI-TRICHE DES TENTATIVES PAR NIVEAU
       =======================================================================
       Persiste le nombre d'erreurs, l'utilisation d'un bouclier, le sel de
       régénération (`questionSalt`) et jusqu'à 20 signatures de questions
       ratées par triplet `(matière, niveau, numéroDeNiveau)`.
       Invariants anti-triche :
       - Empêche d'effacer une erreur via retour page / F5 pour obtenir 3 étoiles.
       - Force le moteur de questions à varier l'énoncé après chaque échec.
       ======================================================================= */

    /**
     * Clé `localStorage` de la table des tentatives du joueur courant.
     * @returns {string}
     */
    function _attemptsKey() {
        return 'eduquest_attempts_' + _userScope();
    }

    /**
     * Construit l'identifiant normalisé d'un créneau de niveau (`matiere::niveau::num`).
     *
     * @param {string} subjectKey - Identifiant de matière.
     * @param {string} niveau - Code niveau scolaire.
     * @param {number|string} levelNum - Numéro de niveau dans la carte.
     * @returns {string}
     */
    function _attemptSlot(subjectKey, niveau, levelNum) {
        const s = String(subjectKey || '').toLowerCase().trim();
        const n = String(niveau || '6eme').toLowerCase().trim();
        const l = Number(levelNum) || 0;
        return s + '::' + n + '::' + l;
    }

    /**
     * Lit le dictionnaire complet des tentatives locales.
     * @returns {Record<string, Object>}
     */
    function _readAttemptsMap() {
        try { return JSON.parse(localStorage.getItem(_attemptsKey()) || '{}') || {}; }
        catch { return {}; }
    }

    /**
     * Écrit le dictionnaire complet des tentatives locales.
     * @param {Record<string, Object>} map
     * @returns {void}
     */
    function _writeAttemptsMap(map) {
        try { localStorage.setItem(_attemptsKey(), JSON.stringify(map || {})); } catch { }
    }

    /**
     * Normalise une entrée de tentative brute avec valeurs par défaut sûres.
     *
     * @param {Object|null|undefined} entry - Entrée stockée pour un créneau.
     * @returns {{schema: number, fails: number, usedShield: boolean, questionSalt: number, failedSignatures: string[], lastFailedSig: string|null, lastProviderId: string|null}}
     */
    function _parseAttemptEntry(entry) {
        if (!entry || typeof entry !== 'object') {
            return { schema: 2, fails: 0, usedShield: false, questionSalt: 0, failedSignatures: [], lastFailedSig: null, lastProviderId: null };
        }
        const sigs = Array.isArray(entry.failedSignatures)
            ? entry.failedSignatures.filter(Boolean)
            : (entry.lastFailedSig ? [entry.lastFailedSig] : []);
        return {
            schema: Math.max(1, parseInt(entry.schema, 10) || 1),
            fails: Math.max(0, parseInt(entry.fails, 10) || 0),
            usedShield: Boolean(entry.usedShield),
            questionSalt: Math.max(0, parseInt(entry.questionSalt, 10) || 0),
            failedSignatures: sigs,
            lastFailedSig: sigs[sigs.length - 1] || entry.lastFailedSig || null,
            lastProviderId: entry.lastProviderId || null,
        };
    }

    /**
     * Récupère l'état anti-triche courant pour un niveau précis d'une matière.
     *
     * @param {string} subjectKey - Identifiant de matière.
     * @param {string} niveau - Code niveau scolaire.
     * @param {number|string} levelNum - Numéro de niveau.
     * @returns {{fails: number, usedShield: boolean, questionSalt: number, failedSignatures: string[], lastFailedSig: string|null, lastProviderId: string|null}}
     */
    function getLevelAttempt(subjectKey, niveau, levelNum) {
        const map = _readAttemptsMap();
        return _parseAttemptEntry(map[_attemptSlot(subjectKey, niveau, levelNum)]);
    }

    /**
     * Enregistre un échec sur un niveau : incrémente `fails` et `questionSalt`,
     * mémorise la signature de la question ratée (fenêtre glissante de 20) et
     * note si un bouclier a absorbé l'erreur.
     *
     * @param {string} subjectKey - Identifiant de matière.
     * @param {string} niveau - Code niveau scolaire.
     * @param {number|string} levelNum - Numéro de niveau.
     * @param {{failedSignature?: string, questionSig?: string, usedShield?: boolean, shieldAbsorbed?: boolean, providerId?: string}} [opts={}]
     * @returns {Object} Entrée mise à jour et persistée.
     */
    function recordLevelFailure(subjectKey, niveau, levelNum, opts = {}) {
        const map = _readAttemptsMap();
        const slot = _attemptSlot(subjectKey, niveau, levelNum);
        const cur = _parseAttemptEntry(map[slot]);
        const newSig = opts.failedSignature || opts.questionSig || '';
        const sigs = cur.failedSignatures.slice();
        if (newSig && !sigs.includes(newSig)) {
            sigs.push(newSig);
            if (sigs.length > 20) sigs.splice(0, sigs.length - 20);
        }
        const updated = {
            schema: 2,
            fails: cur.fails + 1,
            usedShield: Boolean(cur.usedShield || opts.usedShield || opts.shieldAbsorbed),
            questionSalt: cur.questionSalt + 1,
            failedSignatures: sigs,
            lastFailedSig: newSig || cur.lastFailedSig || null,
            lastProviderId: opts.providerId || cur.lastProviderId || null,
            updatedAt: Date.now(),
        };
        map[slot] = updated;
        _writeAttemptsMap(map);
        return updated;
    }

    /**
     * Efface le compteur d'échecs d'un niveau précis (appelé après réussite complète).
     *
     * @param {string} subjectKey - Identifiant de matière.
     * @param {string} niveau - Code niveau scolaire.
     * @param {number|string} levelNum - Numéro de niveau.
     * @returns {void}
     */
    function clearLevelAttempt(subjectKey, niveau, levelNum) {
        const map = _readAttemptsMap();
        const slot = _attemptSlot(subjectKey, niveau, levelNum);
        if (Object.prototype.hasOwnProperty.call(map, slot)) {
            delete map[slot];
            _writeAttemptsMap(map);
        }
    }

    /**
     * Efface toutes les tentatives enregistrées pour une matière et un niveau
     * scolaire donnés (ex. réinitialisation de la matière).
     *
     * @param {string} subjectKey - Identifiant de matière.
     * @param {string} niveau - Code niveau scolaire.
     * @returns {void}
     */
    function clearSubjectAttempts(subjectKey, niveau) {
        const map = _readAttemptsMap();
        const prefix = String(subjectKey || '').toLowerCase().trim() + '::' + String(niveau || '6eme').toLowerCase().trim() + '::';
        let changed = false;
        Object.keys(map).forEach(k => {
            if (k.startsWith(prefix)) {
                delete map[k];
                changed = true;
            }
        });
        if (changed) _writeAttemptsMap(map);
    }

    /* =======================================================================
       17. PROFIL ADAPTATIF, ANTI-RÉPÉTITION & EXPORT PUBLIC
       =======================================================================
       Stocke l'historique des questions récentes et le profil de maîtrise par
       compétence utilisé par `js/adaptive-engine.js`, puis expose l'API `DB`.
       ======================================================================= */

    /**
     * Clé `localStorage` du profil adaptatif du joueur courant.
     * @returns {string}
     */
    function _adaptiveKey() {
        return 'eduquest_adaptive_' + _userScope();
    }

    /**
     * Lit l'état complet du moteur adaptatif (maîtrise par compétence & signatures récentes).
     * @returns {Object}
     */
    function getAdaptiveState() {
        try { return JSON.parse(localStorage.getItem(_adaptiveKey()) || '{}') || {}; }
        catch { return {}; }
    }

    /**
     * Sauvegarde l'état du moteur adaptatif dans `localStorage`.
     * @param {Object} data - État sérialisable du moteur adaptatif.
     * @returns {void}
     */
    function saveAdaptiveState(data) {
        try { localStorage.setItem(_adaptiveKey(), JSON.stringify(data || {})); } catch { }
    }

    /* -----------------------------------------------------------------------
       EXPORT PUBLIC — Interface `DB` (seules ces méthodes sont publiques)
       ----------------------------------------------------------------------- */
    return {
        // --- Options du jeu ---
        getOption,              // Lecture synchrone (utilise le cache)
        saveOption,             // Écriture synchrone (+ sync API en arrière-plan)
        saveOptions,            // Écriture groupée en un seul cycle localStorage
        getOptionAsync,         // Lecture asynchrone (depuis le serveur)
        saveOptionAsync,        // Écriture asynchrone (attend la confirmation serveur)
        syncOptionsFromServer,  // Télécharge toutes les options depuis le serveur

        // --- Progression par matière ---
        loadProgress,           // Charge la progression (async, API ou local)
        saveProgress,           // Sauvegarde la progression (async, toujours local + API si activé)
        getProgressSync,        // Lecture synchrone de la progression isolée par utilisateur

        // --- Niveau scolaire & Filière ---
        getNiveau,              // Lecture du niveau scolaire actuel
        setNiveau,              // Changement du niveau scolaire actuel
        getFiliere,             // Lecture de la filière / voie actuelle (19 filières officielles)
        setFiliere,             // Changement de la filière / voie actuelle

        // --- Authentification ---
        login,                  // Connexion par email/mot de passe
        register,               // Création d'un compte
        logout,                 // Déconnexion
        getCurrentUser,         // Infos du joueur connecté (ou null)
        isLoggedIn,             // Vérifie si connecté (boolean)

        // --- Musique ---
        getMusicState,          // Lit la piste et position sauvegardée
        setMusicState,          // Sauvegarde la piste et position courante

        // --- Badges (succès) ---
        getBadges,              // Liste des identifiants de badges débloqués
        unlockBadge,            // Débloque un badge (idempotent)
        lockBadge,              // Retire un badge (panneau admin)
        resetBadges,            // Réinitialise tous les badges
        setBadges,              // Définit la liste exacte

        // --- Potions et Boosters consommables ---
        getBoosters,            // Inventaire des potions : { 'pot-boost': 2, 'pot-shield': 1 }
        getBoostersHistory,     // Historique cumulé des potions acquises et consommées
        hasBooster,             // Vérifie si au moins 1 potion est possédée
        addBooster,             // Ajoute une ou plusieurs potions
        useBooster,             // Consomme 1 potion (retourne true si consommée)

        // --- Système de Streak & Combos (Multiplicateurs de Score & XP) ---
        getStreakData,          // Données complètes de série et de combo
        getStreak,              // Nombre de victoires consécutives actuelles
        getCombo,               // Nombre de bonnes réponses consécutives actuelles
        getMultiplier,          // Multiplicateur de score et d'XP en fonction du combo (ex: 1.5)
        recordCorrectAnswer,    // Enregistre une bonne réponse (+1 combo)
        recordWrongAnswer,      // Enregistre une erreur (reset combo sauf si protégé)
        recordLevelVictory,     // Enregistre un niveau réussi (+1 streak)
        resetStreak,            // Réinitialise série et combo

        // --- Quêtes (isolées par compte) ---
        getDailyQuests,
        saveDailyQuests,

        // --- Anti-triche tentatives & réinitialisation questions ---
        getLevelAttempt,
        recordLevelFailure,
        clearLevelAttempt,
        clearSubjectAttempts,

        // --- Profil adaptatif & anti-répétition ---
        getAdaptiveState,
        saveAdaptiveState,

        // --- Membres / comptes locaux (panneau d'administration) ---
        listLocalMembers,       // Liste des comptes locaux (email, pseudo, rôle, date, classe, filière, XP, pièces)
        getLocalMemberStats,    // Lit classe, filière, XP, pièces et badges d'un compte local
        updateLocalMemberData,  // Modifie classe, filière, XP, pièces ou réinitialise la progression d'un compte local
        createLocalMember,      // Crée un compte local
        updateLocalMember,      // Modifie pseudo / mot de passe / rôle d'un compte
        deleteLocalMember,      // Supprime un compte (protège le dernier admin)
        updateProfile,          // Modifie le profil du membre connecté

        // --- Sécurité du panneau d'administration ---
        validateAdminPassword,
        verifyAdminSession,
        openAdminPanelSession,
        unlockAdminPanel,
        lockAdminPanelSession,
        touchAdminPanelSession,
        checkAdminPanelSession,
        getAdminLockoutStatus,
        recordAdminLoginFailure,
        clearAdminLoginFailures,
        getAdminSecurityConfig,
        setAdminPin,
        disableAdminPin,
        verifyAdminPin,
        setAdminInactivityMinutes,
        getAdminAuditLog,
        appendAdminAudit,
        clearAdminAuditLog,

        // --- Informations de configuration (lecture seule) ---
        get useApi() { return USE_API; },   // true si le mode API est activé
        get serverMode() { return Boolean(SERVER); }, // true si la page est servie par PHP / MySQL
        get apiUrl() { return API_URL; },   // URL de l'API (ou null)
    };

})();

// Export universel (navigateur, globalThis, CommonJS/Node pour les tests unitaires)
if (typeof window !== 'undefined') window.DB = DB;
if (typeof globalThis !== 'undefined') globalThis.DB = DB;
if (typeof module !== 'undefined' && module.exports) module.exports = DB;


