/* =============================================================================
   JS/ADMIN/JS-SQL-IMPORTER.JS — EDUQUEST v3.0.0
   Convertisseur & Importateur sécurisé JS / JSON → SQL :
   - Parse des littéraux JS (const/let/var, Object.freeze, commentaires, clés non
     quotées, guillemets simples, virgules finales) SANS eval() ni Function().
   - Extrait les données JS intégrées :
       * Matières (`matieres_config`)
       * Succès / Badges (`succes_config`)
       * Règles de jeu (`regles_jeu_config` : GameRules, barème, combos, quêtes)
   - Génère un script SQL propre (`INSERT ... ON DUPLICATE KEY UPDATE`) téléchargeable
     ET permet l'import direct dans MySQL via `api/catalog.php`.
   ============================================================================= */

(function () {
    'use strict';

    /* ================= 1. PARSEUR SÉCURISÉ JS / JSON (SANS EVAL) ================= */

    /**
     * Retire les commentaires `//` et `/* ... *\/` en préservant les chaînes JS.
     * @param {string} src
     * @returns {string}
     */
    function stripJsComments(src) {
        let out = '';
        let quote = '';
        for (let i = 0; i < src.length; i++) {
            const ch = src[i];
            const next = src[i + 1] || '';
            if (quote) {
                out += ch;
                if (ch === '\\' && i + 1 < src.length) {
                    out += next;
                    i++;
                } else if (ch === quote) {
                    quote = '';
                }
                continue;
            }
            if (ch === '"' || ch === "'" || ch === '`') {
                quote = ch;
                out += ch;
                continue;
            }
            if (ch === '/' && next === '/') {
                i += 2;
                while (i < src.length && src[i] !== '\n') i++;
                out += '\n';
                continue;
            }
            if (ch === '/' && next === '*') {
                i += 2;
                while (i + 1 < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
                i++;
                continue;
            }
            out += ch;
        }
        return out;
    }

    /**
     * Convertit un littéral JS (objet, tableau, chaîne, nombre, booléen) en JSON strict.
     * @param {string} raw
     * @returns {string}
     */
    function jsLiteralToJsonText(raw) {
        let s = stripJsComments(String(raw || '')).trim();
        // Retire les wrappers courants (`Object.freeze(...)`, `export default ...`, `;` final)
        s = s.replace(/^\s*export\s+default\s+/, '');
        s = s.replace(/^\s*module\.exports\s*=\s*/, '');
        s = s.replace(/^\s*(?:const|let|var)\s+[a-zA-Z_$][a-zA-Z0-9_$]*\s*=\s*/, '');
        s = s.replace(/;\s*$/, '').trim();
        if (/^Object\.freeze\s*\([\s\S]*\)$/.test(s)) {
            s = s.replace(/^Object\.freeze\s*\(/, '').replace(/\)\s*$/, '').trim();
        }

        // Convertit les chaînes `'...'` et `` `...` `` en chaînes JSON `"..."`
        let res = '';
        let i = 0;
        while (i < s.length) {
            const ch = s[i];
            if (ch === '"') {
                res += '"';
                i++;
                while (i < s.length) {
                    const c = s[i];
                    if (c === '\\' && i + 1 < s.length) {
                        res += c + s[i + 1];
                        i += 2;
                        continue;
                    }
                    if (c === '"') {
                        res += '"';
                        i++;
                        break;
                    }
                    if (c === '\n') { res += '\\n'; i++; continue; }
                    if (c === '\r') { i++; continue; }
                    res += c;
                    i++;
                }
                continue;
            }
            if (ch === "'" || ch === '`') {
                const delim = ch;
                res += '"';
                i++;
                while (i < s.length) {
                    const c = s[i];
                    if (c === '\\' && i + 1 < s.length) {
                        const nx = s[i + 1];
                        if (nx === "'" || nx === '`') {
                            res += nx;
                        } else {
                            res += '\\' + nx;
                        }
                        i += 2;
                        continue;
                    }
                    if (c === delim) {
                        res += '"';
                        i++;
                        break;
                    }
                    if (c === '"') { res += '\\"'; i++; continue; }
                    if (c === '\n') { res += '\\n'; i++; continue; }
                    if (c === '\r') { i++; continue; }
                    res += c;
                    i++;
                }
                continue;
            }
            res += ch;
            i++;
        }

        // Remplace `Object.freeze(` imbriqués éventuels et valeurs `undefined`
        res = res.replace(/\bObject\.freeze\s*\(/g, '(');

        // Quote les clés d'objet non quotées (hors chaînes déjà en "...")
        let out = '';
        let inStr = false;
        for (let k = 0; k < res.length; k++) {
            const c = res[k];
            if (inStr) {
                out += c;
                if (c === '\\' && k + 1 < res.length) {
                    out += res[k + 1];
                    k++;
                } else if (c === '"') {
                    inStr = false;
                }
                continue;
            }
            if (c === '"') {
                inStr = true;
                out += c;
                continue;
            }
            // Détecte une clé non quotée précédée de `{` ou `,` (et espaces)
            if (/[a-zA-Z_$]/.test(c)) {
                const prevTrim = out.trimEnd();
                const prevChar = prevTrim.slice(-1);
                if (prevChar === '{' || prevChar === ',') {
                    let end = k;
                    while (end < res.length && /[a-zA-Z0-9_$-]/.test(res[end])) end++;
                    let after = end;
                    while (after < res.length && /\s/.test(res[after])) after++;
                    if (res[after] === ':') {
                        out += '"' + res.slice(k, end) + '"';
                        k = end - 1;
                        continue;
                    }
                }
            }
            out += c;
        }

        // Supprime les virgules finales avant `}` ou `]`
        out = out.replace(/,\s*([}\]])/g, '$1');
        // Remplace `: undefined` par `: null`
        out = out.replace(/:\s*undefined\b/g, ': null');
        return out.trim();
    }

    /**
     * Extrait plusieurs déclarations `const X = ...;` d'un fichier JS (ex: `game-rules.js`).
     * @param {string} src
     * @returns {Object|null}
     */
    function extractMultipleConstDeclarations(src) {
        const clean = stripJsComments(src);
        const declRe = /(?:^|[\n;])\s*(?:export\s+)?(?:const|let|var)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*=\s*/g;
        const found = {};
        let count = 0;
        let match;
        while ((match = declRe.exec(clean)) !== null) {
            const name = match[1];
            let pos = match.index + match[0].length;
            while (pos < clean.length && /\s/.test(clean[pos])) pos++;
            if (clean.slice(pos).startsWith('function') || clean.slice(pos).startsWith('(')) {
                continue;
            }
            let rawVal = '';
            if (clean.slice(pos).startsWith('Object.freeze')) {
                const openParen = clean.indexOf('(', pos);
                if (openParen < 0) continue;
                pos = openParen + 1;
                while (pos < clean.length && /\s/.test(clean[pos])) pos++;
            }
            const first = clean[pos];
            if (first === '{' || first === '[') {
                const closeChar = first === '{' ? '}' : ']';
                let depth = 0;
                let quote = '';
                let end = pos;
                for (; end < clean.length; end++) {
                    const ch = clean[end];
                    if (quote) {
                        if (ch === '\\') { end++; continue; }
                        if (ch === quote) quote = '';
                        continue;
                    }
                    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
                    if (ch === first) depth++;
                    else if (ch === closeChar) {
                        depth--;
                        if (depth === 0) { end++; break; }
                    }
                }
                rawVal = clean.slice(pos, end);
            } else {
                const semi = clean.indexOf(';', pos);
                const nl = clean.indexOf('\n', pos);
                const end = semi >= 0 && (nl < 0 || semi < nl) ? semi : (nl >= 0 ? nl : clean.length);
                rawVal = clean.slice(pos, end).trim();
            }
            if (!rawVal) continue;
            try {
                const parsed = JSON.parse(jsLiteralToJsonText(rawVal));
                found[name] = parsed;
                count++;
            } catch {
                // Ignore les expressions dynamiques / fonctions
            }
        }
        return count > 0 ? found : null;
    }

    /**
     * Parse une entrée texte JS ou JSON en structure exploitable.
     * @param {string} input
     * @returns {{ok: boolean, data?: *, error?: string}}
     */
    function parseJsOrJson(input) {
        const text = String(input || '').trim();
        if (!text) return { ok: false, error: 'Le contenu JS / JSON est vide.' };

        // 1. Tentative JSON direct
        try {
            return { ok: true, data: JSON.parse(text) };
        } catch { /* poursuit en mode JS */ }

        // 2. Tentative littéral JS unique (`const X = {...}`, `export default [...]`, etc.)
        try {
            const jsonText = jsLiteralToJsonText(text);
            return { ok: true, data: JSON.parse(jsonText) };
        } catch { /* poursuit en extraction multi-const */ }

        // 3. Tentative fichier JS complet avec plusieurs `const ... = ...;`
        const multi = extractMultipleConstDeclarations(text);
        if (multi && Object.keys(multi).length > 0) {
            return { ok: true, data: multi };
        }

        return {
            ok: false,
            error: 'Impossible de convertir ce code JS en données structurées. Fournissez un objet/tableau JS ou JSON valide (sans appels de fonctions dynamiques).',
        };
    }

    /* ================= 2. NORMALISATION PAR TYPE DE CIBLE ================= */

    /**
     * Normalise une donnée parsée en liste prête pour `api/catalog.php`.
     * @param {'subjects'|'badges'|'rules'} kind
     * @param {*} parsed
     * @returns {Array<Object>}
     */
    function normalizeItems(kind, parsed) {
        if (kind === 'subjects') {
            let arr = [];
            if (Array.isArray(parsed)) arr = parsed;
            else if (parsed && typeof parsed === 'object') {
                if (Array.isArray(parsed.subjects)) arr = parsed.subjects;
                else if (Array.isArray(parsed.SUBJECTS)) arr = parsed.SUBJECTS;
                else if (parsed.id && (parsed.name || parsed.nom)) arr = [parsed];
                else {
                    // Map `{ maths: { name: ... }, ... }`
                    arr = Object.entries(parsed)
                        .filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v))
                        .map(([k, v]) => Object.assign({ id: k }, v));
                }
            }
            return arr.filter(x => x && typeof x === 'object' && x.id && (x.name || x.nom));
        }

        if (kind === 'badges') {
            let arr = [];
            if (Array.isArray(parsed)) arr = parsed;
            else if (parsed && typeof parsed === 'object') {
                if (Array.isArray(parsed.badges)) arr = parsed.badges;
                else if (Array.isArray(parsed.DEFAULT_BADGES)) arr = parsed.DEFAULT_BADGES;
                else if (parsed.id && (parsed.name || parsed.nom)) arr = [parsed];
                else {
                    arr = Object.entries(parsed)
                        .filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v))
                        .map(([k, v]) => Object.assign({ id: k }, v));
                }
            }
            return arr.filter(x => x && typeof x === 'object' && x.id && (x.name || x.nom));
        }

        // kind === 'rules'
        const out = [];
        if (Array.isArray(parsed)) {
            parsed.forEach(item => {
                if (item && typeof item === 'object' && (item.key || item.cle || item.id) && (item.value !== undefined || item.valeur !== undefined)) {
                    out.push({
                        key: String(item.key || item.cle || item.id),
                        value: item.value !== undefined ? item.value : item.valeur,
                        category: String(item.category || item.categorie || 'gameplay'),
                        description: String(item.description || item.desc || ''),
                        active: item.active !== false && item.actif !== false,
                    });
                }
            });
            return out;
        }
        if (parsed && typeof parsed === 'object') {
            const list = Array.isArray(parsed.rules) ? parsed.rules : null;
            if (list) return normalizeItems('rules', list);

            const guessCategory = (key) => {
                const low = key.toLowerCase();
                if (low.includes('reward') || low.includes('xp') || low.includes('coin') || low.includes('chest')) return 'rewards';
                if (low.includes('quest')) return 'quests';
                if (low.includes('chrono') || low.includes('duration') || low.includes('time')) return 'chrono';
                if (low.includes('combo') || low.includes('mult')) return 'combo';
                if (low.includes('star') || low.includes('etoile')) return 'stars';
                if (low.includes('boost') || low.includes('shield')) return 'boosters';
                return 'gameplay';
            };

            Object.entries(parsed).forEach(([k, v]) => {
                if (v === undefined) return;
                // Si c'est un objet plat de constantes (ex: DEFAULT_REWARDS), on éclate chaque sous-clé
                if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0
                    && Object.values(v).every(sv => sv === null || typeof sv !== 'object')) {
                    const prefix = k === 'DEFAULT_REWARDS' ? 'rewards' : k.toLowerCase();
                    const cat = guessCategory(prefix);
                    Object.entries(v).forEach(([sk, sv]) => {
                        out.push({
                            key: `${prefix}.${sk}`,
                            value: sv,
                            category: cat,
                            description: `Règle ${prefix}.${sk} importée depuis JS`,
                            active: true,
                        });
                    });
                } else {
                    const cleanKey = k === 'DEFAULT_QUEST_POOL' ? 'quests.pool' : k;
                    out.push({
                        key: cleanKey,
                        value: v,
                        category: guessCategory(cleanKey),
                        description: `Règle ${cleanKey} importée depuis JS`,
                        active: true,
                    });
                }
            });
        }
        return out;
    }

    /* ================= 3. EXTRACTION DES DONNÉES JS INTÉGRÉES ================= */

    function extractBuiltInSubjects() {
        let list = [];
        if (typeof AdminStore !== 'undefined' && typeof AdminStore.listEditable === 'function' && typeof AdminStore.getDefaultSubjects === 'function') {
            list = AdminStore.listEditable(AdminStore.getDefaultSubjects());
        } else if (typeof Curriculum !== 'undefined' && Array.isArray(Curriculum.SUBJECTS)) {
            list = Curriculum.SUBJECTS;
        }
        return list.map((s, idx) => ({
            id: s.id,
            name: s.name || s.id,
            icon: s.island || s.icon || 'Image/ile/maths.svg',
            band: s.band || 'all',
            allowedNiveaux: (typeof AdminStore !== 'undefined' && typeof AdminStore.defaultAllowedNiveauxForSubject === 'function')
                ? AdminStore.defaultAllowedNiveauxForSubject(s)
                : (Array.isArray(s.allowedNiveaux) ? s.allowedNiveaux : ['6eme', '5eme', '4eme', '3eme']),
            allowedFilieres: (typeof AdminStore !== 'undefined' && typeof AdminStore.defaultAllowedFilieresForSubject === 'function')
                ? AdminStore.defaultAllowedFilieresForSubject(s)
                : (Array.isArray(s.allowedFilieres) ? s.allowedFilieres : ['all']),
            specialtyFilieres: Array.isArray(s.specialtyFilieres) ? s.specialtyFilieres : [],
            enabled: s.enabled !== false,
            isCustom: Boolean(s.isCustom),
            order: idx + 1,
            desc: s.desc || '',
        }));
    }

    function extractBuiltInBadges() {
        let list = [];
        if (typeof AdminStore !== 'undefined') {
            if (typeof AdminStore.getBadges === 'function') list = AdminStore.getBadges();
            else if (Array.isArray(AdminStore.DEFAULT_BADGES)) list = AdminStore.DEFAULT_BADGES;
        }
        return list.map((b, idx) => ({
            id: b.id,
            icon: b.icon || '🏆',
            name: b.name || b.id,
            desc: b.desc || '',
            category: b.category || 'progression',
            band: b.band || 'all',
            allowedFilieres: Array.isArray(b.allowedFilieres) && b.allowedFilieres.length ? b.allowedFilieres : ['all'],
            condition: b.condition || '',
            order: idx + 1,
            disabled: Boolean(b.disabled),
            isCustom: Boolean(b.isCustom),
        }));
    }

    function extractBuiltInRules() {
        const rules = [];
        const gr = (typeof GameRules !== 'undefined') ? GameRules : null;
        const rewards = (typeof AdminStore !== 'undefined' && typeof AdminStore.getRewardsConfig === 'function')
            ? AdminStore.getRewardsConfig()
            : (gr && gr.DEFAULT_REWARDS ? gr.DEFAULT_REWARDS : {
                xpBase: 15, coinsBase: 10, chronoBonusMaxXp: 15,
                dailyChestCoins: 50, firstTryBonusXp: 10, questRewardMultiplier: 1,
            });

        const rewardDescs = {
            xpBase: 'XP de base attribué par niveau réussi',
            coinsBase: 'Pièces attribuées par niveau réussi',
            chronoBonusMaxXp: 'Bonus XP maximal en mode Défi Chronométré',
            dailyChestCoins: 'Pièces offertes par le coffre bonus quotidien',
            firstTryBonusXp: 'Bonus XP si la réponse est juste au 1er essai',
            questRewardMultiplier: 'Multiplicateur global des récompenses de quêtes',
        };
        Object.entries(rewards).forEach(([k, v]) => {
            rules.push({
                key: 'rewards.' + k,
                value: v,
                category: 'rewards',
                description: rewardDescs[k] || ('Paramètre récompense ' + k),
                active: true,
            });
        });

        rules.push({
            key: 'chrono.quizDurationSeconds',
            value: gr && gr.QUIZ_DURATION_S ? gr.QUIZ_DURATION_S : 30,
            category: 'chrono',
            description: 'Durée par défaut d\'une question en mode chronométré (secondes)',
            active: true,
        });
        rules.push({
            key: 'chrono.extraTimeBonusSeconds',
            value: gr && gr.EXTRA_TIME_BONUS_S ? gr.EXTRA_TIME_BONUS_S : 15,
            category: 'boosters',
            description: 'Secondes ajoutées par le booster Sablier d\'Or',
            active: true,
        });
        rules.push({
            key: 'combo.multipliers',
            value: [
                { minCombo: 0, maxCombo: 1, multiplier: 1.0 },
                { minCombo: 2, maxCombo: 2, multiplier: 1.2 },
                { minCombo: 3, maxCombo: 3, multiplier: 1.4 },
                { minCombo: 4, maxCombo: 4, multiplier: 1.6 },
                { minCombo: 5, maxCombo: 9, multiplier: 2.0 },
                { minCombo: 10, maxCombo: null, multiplier: 2.5 },
            ],
            category: 'combo',
            description: 'Paliers de multiplicateur de série (GameRules.getMultiplier)',
            active: true,
        });
        rules.push({
            key: 'stars.thresholds',
            value: { threeStarsMaxAttempts: 1, twoStarsMaxAttempts: 2, oneStarFallback: 3, shieldForgivesFirstError: true },
            category: 'stars',
            description: 'Barème des étoiles par nombre d\'essais (GameRules.starsFor)',
            active: true,
        });
        rules.push({
            key: 'boosters.ids',
            value: {
                shield: gr ? gr.SHIELD_ID : 'boost-shield',
                doubleXp: gr ? gr.DOUBLE_XP_ID : 'boost-xp',
                doubleCoins: gr ? gr.DOUBLE_COINS_ID : 'boost-coins',
                extraTime: gr ? gr.EXTRA_TIME_ID : 'boost-time',
                comboGuard: gr ? gr.COMBO_GUARD_ID : 'boost-combo',
            },
            category: 'boosters',
            description: 'Identifiants canoniques des boosters de boutique',
            active: true,
        });

        if (typeof AdminStore !== 'undefined' && typeof AdminStore.getQuestPool === 'function') {
            rules.push({
                key: 'quests.pool',
                value: AdminStore.getQuestPool(),
                category: 'quests',
                description: 'Pool complet des quêtes quotidiennes',
                active: true,
            });
        }
        return rules;
    }

    function extractBuiltIn(kind) {
        if (kind === 'subjects') return extractBuiltInSubjects();
        if (kind === 'badges') return extractBuiltInBadges();
        return extractBuiltInRules();
    }

    /* ================= 4. GÉNÉRATEUR DE SCRIPT SQL EXPORTABLE ================= */

    function sqlStr(val) {
        if (val === null || val === undefined) return 'NULL';
        return "'" + String(val).replace(/\\/g, '\\\\').replace(/'/g, "''") + "'";
    }

    function sqlJson(val) {
        return sqlStr(JSON.stringify(val));
    }

    /**
     * Convertit une liste normalisée en script SQL MySQL/MariaDB prêt pour phpMyAdmin.
     * @param {'subjects'|'badges'|'rules'} kind
     * @param {Array<Object>} items
     * @param {boolean} [overwriteAdmin=false]
     * @returns {string}
     */
    function toSql(kind, items, overwriteAdmin) {
        const list = Array.isArray(items) ? items : [];
        const header = `-- EDUQUEST v3.0.0 — Export SQL (${kind}) — ${list.length} ligne(s)\n-- Généré le ${new Date().toISOString()}\nSET NAMES utf8mb4;\n\n`;
        const flag = overwriteAdmin ? 1 : 0;

        if (kind === 'subjects') {
            return header + list.map((s, idx) => {
                const vals = [
                    sqlStr(s.id),
                    sqlStr(s.name || s.nom || s.id),
                    sqlStr(s.icon || s.icone || 'Image/ile/maths.svg'),
                    sqlStr(s.band || s.bande || 'all'),
                    sqlJson(Array.isArray(s.allowedNiveaux) ? s.allowedNiveaux : ['6eme', '5eme', '4eme', '3eme']),
                    sqlJson(Array.isArray(s.allowedFilieres) ? s.allowedFilieres : ['all']),
                    sqlJson(Array.isArray(s.specialtyFilieres) ? s.specialtyFilieres : []),
                    s.enabled === false ? 0 : 1,
                    s.isCustom ? 1 : 0,
                    Number(s.order || s.ordre || (idx + 1)),
                    0,
                    flag,
                    sqlStr(s.desc || s.description || ''),
                ].join(', ');
                return `INSERT INTO matieres_config (id, nom, icone, bande, classes_json, filieres_json, specialites_json, active, est_custom, ordre, supprime, modifie_par_admin, description)\nVALUES (${vals})\nON DUPLICATE KEY UPDATE nom = VALUES(nom), icone = VALUES(icone), bande = VALUES(bande), classes_json = VALUES(classes_json), filieres_json = VALUES(filieres_json), specialites_json = VALUES(specialites_json), active = VALUES(active), ordre = VALUES(ordre), description = VALUES(description), modifie_le = NOW();`;
            }).join('\n\n') + '\n';
        }

        if (kind === 'badges') {
            return header + list.map((b, idx) => {
                const vals = [
                    sqlStr(b.id),
                    sqlStr(b.icon || b.icone || '🏆'),
                    sqlStr(b.name || b.nom || b.id),
                    sqlStr(b.desc || b.description || ''),
                    sqlStr(b.category || b.categorie || 'progression'),
                    sqlStr(b.band || b.bande || 'all'),
                    sqlJson(Array.isArray(b.allowedFilieres) && b.allowedFilieres.length ? b.allowedFilieres : ['all']),
                    sqlStr(b.condition || b.condition_expr || ''),
                    Number(b.order || b.ordre || (idx + 1)),
                    b.disabled ? 0 : 1,
                    b.isCustom ? 1 : 0,
                    0,
                    flag,
                ].join(', ');
                return `INSERT INTO succes_config (id, icone, nom, description, categorie, bande, filieres_json, condition_expr, ordre, actif, est_custom, supprime, modifie_par_admin)\nVALUES (${vals})\nON DUPLICATE KEY UPDATE icone = VALUES(icone), nom = VALUES(nom), description = VALUES(description), categorie = VALUES(categorie), bande = VALUES(bande), filieres_json = VALUES(filieres_json), condition_expr = VALUES(condition_expr), ordre = VALUES(ordre), actif = VALUES(actif), modifie_le = NOW();`;
            }).join('\n\n') + '\n';
        }

        return header + list.map(r => {
            const vals = [
                sqlStr(r.key || r.cle),
                sqlStr(r.category || r.categorie || 'gameplay'),
                sqlJson(r.value !== undefined ? r.value : r.valeur),
                sqlStr(r.description || r.desc || ''),
                r.active === false ? 0 : 1,
                flag,
            ].join(', ');
            return `INSERT INTO regles_jeu_config (cle, categorie, valeur_json, description, actif, modifie_par_admin)\nVALUES (${vals})\nON DUPLICATE KEY UPDATE categorie = VALUES(categorie), valeur_json = VALUES(valeur_json), description = VALUES(description), actif = VALUES(actif), modifie_le = NOW();`;
        }).join('\n\n') + '\n';
    }

    /* ================= 5. IMPORT DIRECT VERS MYSQL VIA API/CATALOG.PHP ================= */

    async function importItems(kind, items, overwriteAdmin) {
        const api = window.EduAdminApi;
        if (!api || !api.isSqlMode()) {
            throw new Error('La base SQL MySQL doit être active pour importer directement.');
        }
        const actionMap = {
            subjects: 'import_subjects_batch',
            badges: 'import_badges_batch',
            rules: 'import_rules_batch',
        };
        const action = actionMap[kind];
        if (!action) throw new Error('Type d\'import inconnu : ' + kind);
        return api.post('catalog.php', {
            action,
            items,
            overwriteAdmin: Boolean(overwriteAdmin),
        });
    }

    function getSampleJs(kind) {
        if (kind === 'subjects') {
            return `const NOUVELLES_MATIERES = [\n  {\n    id: 'robotique',\n    name: 'Robotique & Arduino',\n    icon: 'Image/ile/electronique.svg',\n    band: 'lycee',\n    allowedNiveaux: ['2nde', '1ere', 'terminale', 'bts1'],\n    allowedFilieres: ['sti2d', 'bac_pro_ciel', 'bts_ciel'],\n    desc: 'Capteurs, actionneurs, microcontrôleurs et programmation C/C++'\n  }\n];`;
        }
        if (kind === 'badges') {
            return `const NOUVEAUX_SUCCES = [\n  {\n    id: 'champion_chrono',\n    icon: '⚡',\n    name: 'Éclair du Chrono',\n    desc: 'Réussis 5 défis chronométrés sans faute.',\n    category: 'precision',\n    band: 'all',\n    allowedFilieres: ['all'],\n    condition: 'chronoPerfect >= 5'\n  }\n];`;
        }
        return `const REGLES_JEU = {\n  rewards: {\n    xpBase: 20,\n    coinsBase: 12,\n    chronoBonusMaxXp: 20,\n    firstTryBonusXp: 15,\n    dailyChestCoins: 60,\n    questRewardMultiplier: 1.2\n  },\n  'chrono.quizDurationSeconds': 45,\n  'stars.thresholds': {\n    threeStarsMaxAttempts: 1,\n    twoStarsMaxAttempts: 2,\n    shieldForgivesFirstError: true\n  }\n};`;
    }

    window.EduJsSqlImporter = {
        parseJsOrJson,
        normalizeItems,
        extractBuiltIn,
        toSql,
        importItems,
        getSampleJs,
    };
})();
