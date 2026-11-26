/* =============================================================================
   TESTS/TEST-HELPER.JS — EDUQUEST v2.1.2
   Utilitaire de simulation d'environnement navigateur pour les tests Node.js.

   RÔLE ARCHITECTURAL :
   - Fournit une implémentation mémoire isolée de Web Storage (`localStorage`
     et `sessionStorage`) afin d'exécuter les suites unitaires sans navigateur
     et sans aucune dépendance npm externe.

   EXPORTS (module.exports) :
   - createLocalStorageMock()
   - setupTestEnv()
   ============================================================================= */

/**
 * Crée un objet conforme à l'interface Web Storage (`Storage`) adossé à un
 * dictionnaire mémoire isolé, complété par `_dump()` pour l'inspection QA.
 * @returns {{
 *   getItem: (key: string) => (string|null),
 *   setItem: (key: string, value: *) => void,
 *   removeItem: (key: string) => void,
 *   clear: () => void,
 *   readonly length: number,
 *   key: (i: number) => (string|null),
 *   _dump: () => Object<string, string>
 * }} Instance isolée de stockage mémoire.
 */
function createLocalStorageMock() {
    let store = {};
    return {
        getItem(key) {
            return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null;
        },
        setItem(key, value) {
            store[key] = String(value);
        },
        removeItem(key) {
            delete store[key];
        },
        clear() {
            store = {};
        },
        get length() {
            return Object.keys(store).length;
        },
        key(i) {
            return Object.keys(store)[i] || null;
        },
        // Instantané superficiel réservé aux assertions de purge (ex. effacement RGPD)
        _dump() {
            return { ...store };
        }
    };
}

/**
 * Initialise ou réinitialise `globalThis.localStorage` et
 * `globalThis.sessionStorage` avant le chargement des modules ou entre deux
 * cas de test afin de garantir une isolation stricte des états persistés.
 * @returns {void}
 */
function setupTestEnv() {
    if (typeof globalThis.localStorage === 'undefined') {
        globalThis.localStorage = createLocalStorageMock();
    } else {
        globalThis.localStorage.clear();
    }
    if (typeof globalThis.sessionStorage === 'undefined') {
        globalThis.sessionStorage = createLocalStorageMock();
    } else {
        globalThis.sessionStorage.clear();
    }
}

module.exports = {
    createLocalStorageMock,
    setupTestEnv,
};
