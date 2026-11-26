/* =============================================================================
   QUIZ-ENGINE.JS — EDUQUEST v2.1.2
   Moteur polymorphe de rendu, liaison d'événements et correction des questions.

   RÔLE ARCHITECTURAL :
   Isole toute la logique spécifique au TYPE de question (6 formats supportés)
   du reste de l'application (`app.js`, `quiz-session.js`). Chaque format expose
   un contrat uniforme `{ render, bind, grade, freeze, reveal }` enregistré dans
   `QUESTION_ENGINES`.

   TYPES SUPPORTÉS (valeur du champ `type` d'une leçon) :
     'qcm'            → `opts` (array), `correct` (index) — ordre mélangé et mis en cache
     'vrai_faux'      → `correct` (booléen : true = Vrai, false = Faux)
     'reponse_courte' → `accepted` (array de réponses acceptées, tolérance Levenshtein)
     'texte_a_trous'  → `textWithBlanks` ("___" ou "[___]"), `blanks` (array par trou)
     'texte_a_choix'  → `textWithBlanks` + `choices` (listes déroulantes) + `blanks`
     'drag_and_drop'  → `items`, `targets`, `pairs` ({ item: target })
                        Interaction en 2 clics (sans collision de cibles), fiable
                        au clavier et sur écran tactile (tablettes de classe).

   Une leçon sans champ `type` est traitée comme `'qcm'` (rétrocompatibilité).

   DÉPENDANCES : window.EduIcons (optionnel, repli Unicode si absent)
   EXPORTS UMD : window.QuizEngine, globalThis.QuizEngine, module.exports

   SOMMAIRE :
   1. Sécurité HTML, normalisation & tolérance orthographique (Levenshtein)
   2. Moteur QCM
   3. Moteur Vrai / Faux
   4. Moteur Réponse courte
   5. Moteur Texte à trous & Texte à choix (menu déroulant)
   6. Moteur Association (« drag & drop » accessible en 2 clics)
   7. Registre polymorphe & façade publique
   ============================================================================= */

const QuizEngine = (() => {

    /* ================= 1. SÉCURITÉ, NORMALISATION & LEVENSHTEIN ================= */

    /**
     * Échappe les caractères HTML spéciaux avant toute insertion dans du
     * `innerHTML`. Indispensable pour le contenu des leçons : en mode IA ou
     * banque SQL/admin, les textes ne peuvent pas être considérés comme sûrs
     * (protection XSS). Doublon local de `escapeHtml()` d'app.js, chargé après.
     *
     * @param {*} str - Chaîne brute à échapper.
     * @returns {string} Chaîne sûre pour insertion HTML/attribut.
     */
    function esc(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    /**
     * Normalise une chaîne pour comparaison tolérante : suppression des
     * espaces superflus, mise en minuscules, décomposition NFD et retrait des
     * marques diacritiques (accents).
     *
     * @param {*} str - Chaîne à normaliser.
     * @returns {string} Chaîne canonique comparable.
     */
    function normalize(str) {
        return String(str ?? '')
            .trim()
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/\s+/g, ' '); // tolère les espaces doubles/irréguliers
    }

    /**
     * Calcule la distance d'édition de Levenshtein entre deux chaînes normalisées
     * via une programmation dynamique optimisée à deux lignes (`v0`, `v1`, espace O(n)).
     *
     * @param {string} a - Première chaîne.
     * @param {string} b - Seconde chaîne.
     * @returns {number} Nombre minimal d'opérations (insertion, suppression, substitution).
     */
    function levenshtein(a, b) {
        if (a === b) return 0;
        if (!a.length) return b.length;
        if (!b.length) return a.length;
        const v0 = new Array(b.length + 1);
        const v1 = new Array(b.length + 1);
        for (let i = 0; i <= b.length; i++) v0[i] = i;
        for (let i = 0; i < a.length; i++) {
            v1[0] = i + 1;
            for (let j = 0; j < b.length; j++) {
                const cost = a[i] === b[j] ? 0 : 1;
                v1[j + 1] = Math.min(v1[j] + 1, v0[j + 1] + 1, v0[j] + cost);
            }
            for (let j = 0; j <= b.length; j++) v0[j] = v1[j];
        }
        return v0[b.length];
    }

    /**
     * Compare une réponse attendue et une réponse saisie en tolérant la casse,
     * les accents et de légères fautes de frappe (0 faute si < 4 lettres, 1 faute
     * pour 4..6 lettres, 2 fautes à partir de 7 lettres).
     *
     * @param {string} expected - Réponse de référence.
     * @param {string} given - Réponse saisie par l'élève.
     * @returns {boolean} True si la réponse saisie correspond dans le seuil toléré.
     */
    function isFuzzyMatch(expected, given) {
        const e = normalize(expected);
        const g = normalize(given);
        if (e === g) return true;
        if (!g || !e) return false;
        // Permissivité : 1 faute acceptée pour 4 à 6 lettres, 2 pour 7 lettres et plus
        const maxDist = e.length >= 7 ? 2 : (e.length >= 4 ? 1 : 0);
        return levenshtein(e, g) <= maxDist;
    }

    /**
     * Retourne une copie mélangée uniformément d'un tableau (algorithme de Fisher-Yates).
     *
     * @param {Array<*>} arr - Tableau source (non muté).
     * @returns {Array<*>} Nouvelle copie mélangée.
     */
    function shuffleArray(arr) {
        const a = arr.slice();
        for (let i = a.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [a[i], a[j]] = [a[j], a[i]];
        }
        return a;
    }

    /* ================= 2. MOTEUR QCM ================= */

    /**
     * Mélange les options d'un QCM en conservant l'indice d'origine (`origIndex`)
     * et met le résultat en cache sur l'objet `question` tant que son énoncé `q`
     * ne change pas, évitant que les boutons ne se réordonnent entre les re-rendus.
     *
     * @param {object} question - Question QCM contenant `opts` et `q`.
     * @returns {Array<{opt:string, origIndex:number}>} Choix mélangés stables.
     */
    function getShuffledChoices(question) {
        if (!question._renderedChoices || question._renderedChoicesKey !== question.q) {
            const choices = (question.opts || []).map((opt, origIndex) => ({ opt, origIndex }));
            question._renderedChoices = shuffleArray(choices);
            question._renderedChoicesKey = question.q;
        }
        return question._renderedChoices;
    }

    /**
     * Rend une icône SVG via `window.EduIcons` ou retombe sur un symbole texte
     * (utile en tests unitaires Node sans `icons.js`).
     *
     * @param {string} name - Nom d'icône dans `EduIcons`.
     * @param {string} fallback - Caractère de secours.
     * @param {string} [tone] - Tonalité CSS optionnelle (`emerald`, `danger`, `gold`).
     * @returns {string} HTML de l'icône.
     */
    function iconHtml(name, fallback, tone) {
        if (typeof window !== 'undefined' && window.EduIcons && typeof window.EduIcons.svg === 'function') {
            return window.EduIcons.svg(name, { size: 15, tone: tone || '' });
        }
        return fallback;
    }

    /**
     * Génère les boutons d'options d'un QCM (`data-choice` = indice d'origine).
     *
     * @param {object} question - Leçon de type `'qcm'`.
     * @returns {string} HTML des boutons QCM.
     */
    function renderQCM(question) {
        // Ordre stable pendant toute la tentative (ne change plus au clic ni à la correction)
        const choices = getShuffledChoices(question);
        return choices.map(c =>
            `<button type="button" class="dash-option-btn" data-choice="${c.origIndex}">${esc(c.opt)}</button>`
        ).join('');
    }

    /**
     * Attache les clics sur les boutons QCM et appelle `onSubmit(origIndex)`.
     *
     * @param {HTMLElement} container - Conteneur DOM de la zone interactive.
     * @param {object} question - Leçon courante.
     * @param {object} quizState - État de la tentative.
     * @param {function(number): void} onSubmit - Callback de soumission.
     */
    function bindQCM(container, question, quizState, onSubmit) {
        container.querySelectorAll('[data-choice]').forEach(btn => {
            btn.addEventListener('click', () => {
                container.querySelectorAll('[data-choice]').forEach(b => b.classList.remove('selected'));
                btn.classList.add('selected');
                onSubmit(parseInt(btn.dataset.choice, 10));
            });
        });
    }

    /**
     * Corrige un QCM en comparant l'indice soumis à `question.correct`.
     *
     * @param {object} question - Leçon QCM.
     * @param {number} submitted - Indice d'origine sélectionné par l'élève.
     * @returns {boolean} True si la réponse est exacte.
     */
    function gradeQCM(question, submitted) {
        return Boolean(question && Number.isInteger(question.correct) && submitted === question.correct);
    }

    /**
     * Désactive les boutons QCM pendant la vérification asynchrone sans révéler la réponse.
     *
     * @param {HTMLElement} container - Conteneur DOM.
     * @param {object} question - Leçon QCM.
     * @param {number} submitted - Indice sélectionné.
     */
    function freezeQCM(container, question, submitted) {
        container.querySelectorAll('[data-choice]').forEach(btn => {
            btn.disabled = true;
            if (parseInt(btn.dataset.choice, 10) === submitted) btn.classList.add('selected');
        });
    }

    /**
     * Colore la bonne réponse (`correct`) et, le cas échéant, le choix erroné (`wrong`).
     *
     * @param {HTMLElement} container - Conteneur DOM.
     * @param {object} question - Leçon QCM (incluant `correct`).
     * @param {number} submitted - Indice soumis par l'élève.
     */
    function revealQCM(container, question, submitted) {
        container.querySelectorAll('[data-choice]').forEach(btn => {
            const i = parseInt(btn.dataset.choice, 10);
            btn.disabled = true;
            if (i === submitted) btn.classList.add('selected');
            if (i === question.correct) btn.classList.add('correct');
            else if (i === submitted) btn.classList.add('wrong');
        });
    }

    /* ================= 3. MOTEUR VRAI / FAUX ================= */
    /* Réutilise le même gabarit visuel que le QCM (2 gros boutons), avec un
       intitulé fixe plutôt que des opts fournies par la leçon. */

    /** @returns {string} HTML des deux boutons Vrai / Faux. */
    function renderVraiFaux() {
        return `<div class="dash-vf-row"><button type="button" class="dash-option-btn dash-vf-btn" data-choice="true">${iconHtml('check', '✓', 'emerald')} Vrai</button><button type="button" class="dash-option-btn dash-vf-btn" data-choice="false">${iconHtml('close', '✗', 'danger')} Faux</button></div>`;
    }

    /**
     * Attache les clics Vrai / Faux et transmet un booléen à `onSubmit`.
     *
     * @param {HTMLElement} container - Conteneur DOM.
     * @param {object} question - Leçon Vrai/Faux.
     * @param {object} quizState - État de la tentative.
     * @param {function(boolean): void} onSubmit - Callback de soumission.
     */
    function bindVraiFaux(container, question, quizState, onSubmit) {
        container.querySelectorAll('[data-choice]').forEach(btn => {
            btn.addEventListener('click', () => {
                container.querySelectorAll('[data-choice]').forEach(b => b.classList.remove('selected'));
                btn.classList.add('selected');
                onSubmit(btn.dataset.choice === 'true');
            });
        });
    }

    /**
     * Corrige une question Vrai/Faux (comparaison booléenne stricte).
     *
     * @param {object} question - Leçon Vrai/Faux.
     * @param {boolean} submitted - Booléen soumis.
     * @returns {boolean} True si exact.
     */
    function gradeVraiFaux(question, submitted) {
        return Boolean(question && typeof question.correct === 'boolean' && submitted === question.correct);
    }

    /**
     * Gèle les boutons Vrai/Faux en marquant le choix soumis.
     *
     * @param {HTMLElement} container - Conteneur DOM.
     * @param {object} question - Leçon Vrai/Faux.
     * @param {boolean} submitted - Valeur soumise.
     */
    function freezeVraiFaux(container, question, submitted) {
        container.querySelectorAll('[data-choice]').forEach(btn => {
            btn.disabled = true;
            if (btn.dataset.choice === String(submitted)) btn.classList.add('selected');
        });
    }

    /**
     * Affiche la correction visuelle sur les boutons Vrai/Faux.
     *
     * @param {HTMLElement} container - Conteneur DOM.
     * @param {object} question - Leçon Vrai/Faux.
     * @param {boolean} submitted - Valeur soumise.
     */
    function revealVraiFaux(container, question, submitted) {
        container.querySelectorAll('[data-choice]').forEach(btn => {
            const value = btn.dataset.choice === 'true';
            btn.disabled = true;
            if (value === submitted) btn.classList.add('selected');
            if (value === question.correct) btn.classList.add('correct');
            else if (value === submitted) btn.classList.add('wrong');
        });
    }

    /* ================= 4. MOTEUR RÉPONSE COURTE ================= */

    /** @returns {string} HTML du champ texte libre + bouton Valider. */
    function renderReponseCourte() {
        return `
            <input type="text" class="dash-short-input" placeholder="Ta réponse…" autocomplete="off">
            <button class="dash-btn-primary dash-short-submit" type="button">Valider</button>`;
    }

    /**
     * Détecte un appareil principalement tactile (`pointer: coarse`) afin d'éviter
     * d'ouvrir intempestivement le clavier virtuel à l'ouverture de la modale.
     *
     * @returns {boolean} True sur smartphone / tablette tactile.
     */
    function isCoarseTouchDevice() {
        return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
            && window.matchMedia('(pointer: coarse)').matches;
    }

    /**
     * Attache la validation par clic ou touche Entrée sur une réponse courte.
     *
     * @param {HTMLElement} container - Conteneur DOM.
     * @param {object} question - Leçon Réponse courte.
     * @param {object} quizState - État de la tentative.
     * @param {function(string): void} onSubmit - Callback recevant la saisie nettoyée.
     */
    function bindReponseCourte(container, question, quizState, onSubmit) {
        const input = container.querySelector('.dash-short-input');
        const submitBtn = container.querySelector('.dash-short-submit');
        if (!input || !submitBtn) return;
        const submit = () => { if (input.value.trim()) onSubmit(input.value.trim()); };
        submitBtn.addEventListener('click', submit);
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
        if (!isCoarseTouchDevice()) input.focus();
    }

    /**
     * Corrige une réponse courte contre la liste `question.accepted` via `isFuzzyMatch`.
     *
     * @param {object} question - Leçon Réponse courte.
     * @param {string} submitted - Texte soumis.
     * @returns {boolean} True si au moins une réponse attendue correspond.
     */
    function gradeReponseCourte(question, submitted) {
        if (!question || !Array.isArray(question.accepted) || question.accepted.length === 0) return false;
        return question.accepted.some(a => isFuzzyMatch(a, submitted));
    }

    /**
     * Verrouille le champ texte et le bouton Valider en conservant la valeur saisie.
     *
     * @param {HTMLElement} container - Conteneur DOM.
     * @param {object} question - Leçon Réponse courte.
     * @param {string} submitted - Texte soumis.
     */
    function freezeReponseCourte(container, question, submitted) {
        const input = container.querySelector('.dash-short-input');
        if (input) {
            if (submitted !== undefined && submitted !== null) input.value = String(submitted);
            input.disabled = true;
        }
        const submitBtn = container.querySelector('.dash-short-submit');
        if (submitBtn) submitBtn.disabled = true;
    }

    /**
     * Affiche le retour visuel (`correct` / `wrong`) sur le champ de réponse courte.
     *
     * @param {HTMLElement} container - Conteneur DOM.
     * @param {object} question - Leçon Réponse courte.
     * @param {string} submitted - Texte soumis.
     */
    function revealReponseCourte(container, question, submitted) {
        const input = container.querySelector('.dash-short-input');
        if (input) {
            if (submitted !== undefined && submitted !== null) input.value = String(submitted);
            input.disabled = true;
            const isCorrect = question.accepted && question.accepted.some(a => isFuzzyMatch(a, submitted));
            input.classList.add(isCorrect ? 'correct' : 'wrong');
        }
        const submitBtn = container.querySelector('.dash-short-submit');
        if (submitBtn) submitBtn.disabled = true;
    }

    /* ================= 5. MOTEUR TEXTE À TROUS & TEXTE À CHOIX ================= */

    /**
     * Génère la phrase à compléter en remplaçant chaque marqueur `___` / `[___]`
     * par un `<select>` (mode texte à choix) ou un `<input type="text">` accompagné
     * d'une banque de mots cliquables (mode texte à trous). Met en cache les
     * tirages mélangés sur `question` pour garantir la stabilité entre re-rendus.
     *
     * @param {object} question - Leçon `texte_a_trous` ou `texte_a_choix`.
     * @returns {string} HTML de la phrase interactive, de la banque de mots et du bouton Valider.
     */
    function renderTexteATrous(question) {
        let blankIndex = 0;
        const isDropdown = question.type === 'texte_a_choix' || question.type === 'texte_menu_deroulant' || Boolean(question.useSelect || question.choices);
        const cacheKey = String(question.q || '') + '|' + String(question.textWithBlanks || '');

        if (!question._cachedDropdowns || question._cachedDropdownsKey !== cacheKey) {
            question._cachedDropdowns = {};
            question._cachedDropdownsKey = cacheKey;
        }

        const sentence = esc(question.textWithBlanks).replace(/\[_{3,}\]|_{3,}/g, () => {
            const bIdx = blankIndex++;
            if (isDropdown) {
                if (!question._cachedDropdowns[bIdx]) {
                    const candidates = (question.choices && question.choices[bIdx])
                        ? question.choices[bIdx]
                        : (question.blanks ? Array.from(new Set(question.blanks.flat())) : []);
                    question._cachedDropdowns[bIdx] = shuffleArray(candidates);
                }
                const shuffled = question._cachedDropdowns[bIdx];
                const optsHtml = shuffled.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
                return `<select class="dash-blank-input dash-blank-select" data-blank="${bIdx}"><option value="">— Choisir —</option>${optsHtml}</select>`;
            }
            return `<input type="text" class="dash-blank-input" data-blank="${bIdx}" autocomplete="off" placeholder="…">`;
        });

        // Boîte de mots proposés pour le texte à trous textuel
        let wordBankHtml = '';
        if (!isDropdown && question.blanks) {
            if (!question._cachedWordBank || question._cachedWordBankKey !== cacheKey) {
                const rawWords = Array.from(new Set(
                    question.blanks.flat().concat(question.distractors || [])
                )).filter(Boolean);
                question._cachedWordBank = rawWords.length > 0 ? shuffleArray(rawWords) : [];
                question._cachedWordBankKey = cacheKey;
            }
            const shuffledWords = question._cachedWordBank;
            if (shuffledWords.length > 0) {
                wordBankHtml = `
                    <div class="dash-wordbank-container">
                        <span class="dash-wordbank-label">${iconHtml('bulb', '💡', 'gold')} Mots proposés (clique pour insérer) :</span>
                        <div class="dash-wordbank-chips">
                            ${shuffledWords.map(w => `<button type="button" class="dash-word-chip" data-word="${esc(w)}">${esc(w)}</button>`).join('')}
                        </div>
                    </div>`;
            }
        }

        return `
            <p class="dash-blanks-sentence">${sentence}</p>
            ${wordBankHtml}
            <button class="dash-btn-primary dash-blanks-submit" type="button">Valider</button>`;
    }

    /**
     * Attache le suivi de focus, l'insertion rapide depuis les puces de la banque
     * de mots et la soumission du tableau des valeurs de tous les trous.
     *
     * @param {HTMLElement} container - Conteneur DOM.
     * @param {object} question - Leçon courante.
     * @param {object} quizState - État de la tentative.
     * @param {function(string[]): void} onSubmit - Callback recevant un tableau ordonné par trou.
     */
    function bindTexteATrous(container, question, quizState, onSubmit) {
        const inputs = [...container.querySelectorAll('.dash-blank-input')];
        let lastFocusedInput = inputs[0] || null;

        inputs.forEach(inp => {
            inp.addEventListener('focus', () => { lastFocusedInput = inp; });
        });

        // Clic sur un mot proposé : insère dans le champ actif ou le prochain vide
        container.querySelectorAll('.dash-word-chip').forEach(chip => {
            chip.addEventListener('click', () => {
                const word = chip.dataset.word;
                let targetInput = lastFocusedInput;
                if (!targetInput || targetInput.value) {
                    targetInput = inputs.find(i => !i.value) || targetInput;
                }
                if (targetInput) {
                    targetInput.value = word;
                    const nextInput = inputs.find(i => !i.value);
                    if (nextInput) {
                        nextInput.focus();
                        lastFocusedInput = nextInput;
                    }
                }
            });
        });

        const submit = () => onSubmit(inputs.map(i => i.value.trim()));
        container.querySelector('.dash-blanks-submit').addEventListener('click', submit);
        inputs.forEach(i => i.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); }));
        if (inputs[0] && !isCoarseTouchDevice()) inputs[0].focus();
    }

    /**
     * Corrige un texte à trous : chaque trou doit correspondre via `isFuzzyMatch`
     * à au moins une réponse acceptée de `question.blanks[i]`.
     *
     * @param {object} question - Leçon Texte à trous / Texte à choix.
     * @param {string[]} submitted - Réponses saisies ou sélectionnées par trou.
     * @returns {boolean} True si tous les trous sont justes.
     */
    function gradeTexteATrous(question, submitted) {
        if (!question || !Array.isArray(question.blanks) || question.blanks.length === 0) return false;
        const given = Array.isArray(submitted) ? submitted : [];
        return question.blanks.every((accepted, i) =>
            Array.isArray(accepted) && accepted.some(a => isFuzzyMatch(a, given[i]))
        );
    }

    /**
     * Verrouille tous les champs/menus, la banque de mots et le bouton Valider.
     *
     * @param {HTMLElement} container - Conteneur DOM.
     * @param {object} question - Leçon courante.
     * @param {string[]} submitted - Valeurs soumises par trou.
     */
    function freezeTexteATrous(container, question, submitted) {
        const given = Array.isArray(submitted) ? submitted : [];
        container.querySelectorAll('.dash-blank-input').forEach((input, i) => {
            if (given[i] !== undefined && given[i] !== null) {
                input.value = given[i];
            }
            input.disabled = true;
        });
        container.querySelectorAll('.dash-word-chip').forEach(btn => btn.disabled = true);
        const submitBtn = container.querySelector('.dash-blanks-submit');
        if (submitBtn) submitBtn.disabled = true;
    }

    /**
     * Colore chaque trou en `correct` ou `wrong` et renseigne une infobulle `title`
     * avec la réponse attendue en cas d'erreur.
     *
     * @param {HTMLElement} container - Conteneur DOM.
     * @param {object} question - Leçon courante.
     * @param {string[]} submitted - Valeurs soumises par trou.
     */
    function revealTexteATrous(container, question, submitted) {
        freezeTexteATrous(container, question, submitted);
        const given = Array.isArray(submitted) ? submitted : [];
        container.querySelectorAll('.dash-blank-input').forEach((input, i) => {
            const isCorrect = question.blanks && question.blanks[i] && question.blanks[i].some(a => isFuzzyMatch(a, given[i]));
            input.classList.add(isCorrect ? 'correct' : 'wrong');
            if (!isCorrect && question.blanks && question.blanks[i]) {
                input.title = 'Attendu : ' + question.blanks[i][0];
            }
        });
    }

    /* ================= 6. MOTEUR ASSOCIATION (« DRAG & DROP ») ================= */
    /* Interaction en 2 clics : on sélectionne un item, puis la cible à
       laquelle on veut l'associer. Un badge affiche les paires déjà faites. */

    /**
     * Génère les puces d'éléments sources et les cases cibles d'une association.
     *
     * @param {object} question - Leçon `drag_and_drop` (`items`, `targets`, `pairs`).
     * @returns {string} HTML de la zone d'association.
     */
    function renderDragAndDrop(question) {
        const rawItems = Array.isArray(question && question.items) ? question.items : [];
        const rawTargets = Array.isArray(question && question.targets) ? question.targets : [];
        const items = rawItems.map((it, i) =>
            `<button type="button" class="dash-dd-chip" data-item="${i}">${esc(it)}</button>`).join('');
        const targets = rawTargets.map((t, i) =>
            `<button type="button" class="dash-dd-target" data-target="${i}">${esc(t)}<span class="dash-dd-drop"></span></button>`).join('');
        return `
            <div class="dash-dd-hint">Clique un élément, puis la case à laquelle il correspond.</div>
            <div class="dash-dd-row">${items}</div>
            <div class="dash-dd-row">${targets}</div>
            <button class="dash-btn-primary dash-dd-submit" type="button" disabled>Valider</button>`;
    }

    /**
     * Gère l'interaction d'association en 2 clics (unicité d'affectation par cible,
     * retrait par clic direct sur une cible remplie, activation du bouton Valider
     * uniquement lorsque tous les éléments sont placés).
     *
     * @param {HTMLElement} container - Conteneur DOM.
     * @param {object} question - Leçon d'association.
     * @param {object} quizState - État de la tentative.
     * @param {function(Record<string, string>): void} onSubmit - Callback recevant `{ itemIdx: targetIdx }`.
     */
    function bindDragAndDrop(container, question, quizState, onSubmit) {
        const rawItems = Array.isArray(question && question.items) ? question.items : [];
        const pairs = {}; // { itemIndex: targetIndex }
        let selectedItem = null;
        const submitBtn = container.querySelector('.dash-dd-submit');

        function refresh() {
            container.querySelectorAll('.dash-dd-chip').forEach(chip => {
                const i = chip.dataset.item;
                chip.classList.toggle('selected', selectedItem === i);
                chip.classList.toggle('placed', i in pairs);
            });
            container.querySelectorAll('.dash-dd-target').forEach(target => {
                const tIdx = target.dataset.target;
                const assignedItem = Object.keys(pairs).find(k => pairs[k] === tIdx);
                const dropZone = target.querySelector('.dash-dd-drop');
                if (dropZone) {
                    dropZone.textContent = assignedItem !== undefined ? (rawItems[assignedItem] || '') : '';
                }
            });
            if (submitBtn) submitBtn.disabled = rawItems.length === 0 || Object.keys(pairs).length < rawItems.length;
        }

        container.querySelectorAll('.dash-dd-chip').forEach(chip => {
            chip.addEventListener('click', () => {
                selectedItem = (selectedItem === chip.dataset.item) ? null : chip.dataset.item;
                refresh();
            });
        });
        container.querySelectorAll('.dash-dd-target').forEach(target => {
            target.addEventListener('click', () => {
                const targetIdx = target.dataset.target;
                if (selectedItem === null) {
                    // Permet de retirer une association en cliquant directement sur une cible déjà remplie
                    let removed = false;
                    Object.keys(pairs).forEach(k => {
                        if (pairs[k] === targetIdx) { delete pairs[k]; removed = true; }
                    });
                    if (removed) refresh();
                    return;
                }
                // Évite qu'un même emplacement cible soit associé à deux éléments différents
                Object.keys(pairs).forEach(k => {
                    if (pairs[k] === targetIdx) delete pairs[k];
                });
                pairs[selectedItem] = targetIdx;
                selectedItem = null;
                refresh();
            });
        });
        if (submitBtn) submitBtn.addEventListener('click', () => onSubmit(pairs));
    }

    /**
     * Corrige une association en vérifiant que chaque item est associé à l'indice
     * exact de la cible attendue dans `question.pairs[item]`.
     *
     * @param {object} question - Leçon d'association.
     * @param {Record<string|number, string|number>} submitted - Table `{ itemIdx: targetIdx }`.
     * @returns {boolean} True si toutes les paires sont exactes.
     */
    function gradeDragAndDrop(question, submitted) {
        if (!question || !Array.isArray(question.items) || question.items.length === 0 || !Array.isArray(question.targets) || !question.pairs) {
            return false;
        }
        const given = submitted && typeof submitted === 'object' ? submitted : {};
        return question.items.every((item, i) => {
            const rawVal = given[i];
            if (rawVal === undefined || rawVal === null || rawVal === '') return false;
            const expectedTargetIndex = question.targets.indexOf(question.pairs[item]);
            return expectedTargetIndex >= 0 && Number(rawVal) === expectedTargetIndex;
        });
    }

    /**
     * Désactive les contrôles d'association et réaffiche les paires soumises.
     *
     * @param {HTMLElement} container - Conteneur DOM.
     * @param {object} question - Leçon d'association.
     * @param {Record<string, string>} submitted - Paires soumises.
     */
    function freezeDragAndDrop(container, question, submitted) {
        container.querySelectorAll('.dash-dd-chip, .dash-dd-target, .dash-dd-submit').forEach(el => el.disabled = true);
        if (submitted && typeof submitted === 'object') {
            Object.entries(submitted).forEach(([itemIdx, targetIdx]) => {
                const targetEl = container.querySelector(`.dash-dd-target[data-target="${targetIdx}"]`);
                if (targetEl) {
                    const dropZone = targetEl.querySelector('.dash-dd-drop');
                    if (dropZone && question.items && question.items[itemIdx]) {
                        dropZone.textContent = question.items[itemIdx];
                    }
                }
            });
        }
    }

    /**
     * Colore chaque case cible en `correct` ou `wrong` selon l'association soumise.
     *
     * @param {HTMLElement} container - Conteneur DOM.
     * @param {object} question - Leçon d'association.
     * @param {Record<string, string>} submitted - Paires soumises.
     */
    function revealDragAndDrop(container, question, submitted) {
        freezeDragAndDrop(container, question, submitted);
        if (!question || !Array.isArray(question.items) || !Array.isArray(question.targets) || !question.pairs) return;
        const given = submitted && typeof submitted === 'object' ? submitted : {};
        container.querySelectorAll('.dash-dd-target').forEach(targetEl => {
            const targetIdx = Number(targetEl.dataset.target);
            const itemIdx = Object.keys(given).find(i => given[i] !== '' && given[i] != null && Number(given[i]) === targetIdx);
            if (itemIdx !== undefined) {
                const itemName = question.items[itemIdx];
                const expectedTargetIndex = question.targets.indexOf(question.pairs[itemName]);
                if (targetIdx === expectedTargetIndex) {
                    targetEl.classList.add('correct');
                } else {
                    targetEl.classList.add('wrong');
                }
            }
        });
    }

    /* ================= 7. REGISTRE POLYMORPHE & FAÇADE PUBLIQUE ================= */

    /** Registre associant chaque `question.type` à ses 5 opérations canoniques. */
    const QUESTION_ENGINES = {
        qcm:            { render: renderQCM,            bind: bindQCM,            grade: gradeQCM,            freeze: freezeQCM,            reveal: revealQCM },
        vrai_faux:      { render: renderVraiFaux,        bind: bindVraiFaux,       grade: gradeVraiFaux,       freeze: freezeVraiFaux,       reveal: revealVraiFaux },
        reponse_courte: { render: renderReponseCourte,   bind: bindReponseCourte,  grade: gradeReponseCourte,  freeze: freezeReponseCourte,  reveal: revealReponseCourte },
        texte_a_trous:  { render: renderTexteATrous,     bind: bindTexteATrous,    grade: gradeTexteATrous,    freeze: freezeTexteATrous,    reveal: revealTexteATrous },
        drag_and_drop:  { render: renderDragAndDrop,     bind: bindDragAndDrop,    grade: gradeDragAndDrop,    freeze: freezeDragAndDrop,    reveal: revealDragAndDrop },
    };

    /**
     * Résout le moteur correspondant au champ `question.type` (alias `texte_a_choix`
     * / `texte_menu_deroulant` redirigés vers `texte_a_trous`, repli par défaut `qcm`).
     *
     * @param {object|null} question - Objet question à traiter.
     * @returns {{render:Function, bind:Function, grade:Function, freeze:Function, reveal:Function}}
     */
    function engineFor(question) {
        if (!question) return QUESTION_ENGINES.qcm;
        if (question.type === 'texte_a_choix' || question.type === 'texte_menu_deroulant') {
            return QUESTION_ENGINES.texte_a_trous;
        }
        return QUESTION_ENGINES[question.type] || QUESTION_ENGINES.qcm;
    }

    return {
        /**
         * Génère le HTML de la zone interactive à insérer dans la modale.
         *
         * @param {object} question - Leçon courante.
         * @returns {string} Balisage HTML échappé.
         */
        renderBody(question) {
            return engineFor(question).render(question);
        },
        /**
         * Attache les gestionnaires DOM et invoque `onSubmit(answer)` à la validation.
         *
         * @param {HTMLElement} container - Conteneur DOM rendu via `renderBody`.
         * @param {object} question - Leçon courante.
         * @param {object} quizState - État de la tentative.
         * @param {Function} onSubmit - Callback recevant la réponse brute.
         */
        bind(container, question, quizState, onSubmit) {
            engineFor(question).bind(container, question, quizState, onSubmit);
        },
        /**
         * Corrige une réponse soumise de manière synchrone (mode local / tests).
         *
         * @param {object} question - Leçon avec clé de réponse.
         * @param {*} submitted - Réponse soumise par l'élève.
         * @returns {boolean} True si la réponse est correcte.
         */
        grade(question, submitted) {
            return engineFor(question).grade(question, submitted);
        },
        /**
         * Gèle les contrôles sans recréer le DOM (évite les clignotements/sauts au clic).
         *
         * @param {HTMLElement} container - Conteneur DOM.
         * @param {object} question - Leçon courante.
         * @param {*} submitted - Réponse soumise à préserver visuellement.
         */
        freeze(container, question, submitted) {
            const engine = engineFor(question);
            if (engine.freeze) engine.freeze(container, question, submitted);
        },
        /**
         * Désactive les contrôles et applique la coloration `correct` / `wrong`.
         *
         * @param {HTMLElement} container - Conteneur DOM.
         * @param {object} question - Leçon enrichie de la clé de réponse.
         * @param {*} submitted - Réponse soumise par l'élève.
         */
        reveal(container, question, submitted) {
            engineFor(question).reveal(container, question, submitted);
        },
        /** Algorithmes utilitaires exposés pour les tests et extensions. */
        levenshtein,
        isFuzzyMatch,
        normalize,
        esc,
    };
})();

if (typeof window !== 'undefined') window.QuizEngine = QuizEngine;
if (typeof globalThis !== 'undefined') globalThis.QuizEngine = QuizEngine;
if (typeof module !== 'undefined' && module.exports) module.exports = QuizEngine;

