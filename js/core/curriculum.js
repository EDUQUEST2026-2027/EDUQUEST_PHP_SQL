/* =============================================================================
   CURRICULUM.JS — EDUQUEST v3.3.0
   Source unique de vérité du référentiel pédagogique (UMD).

   RÔLE ARCHITECTURAL :
   Centralise l'intégralité du référentiel pédagogique officiel d'EDUQUEST afin
   d'éliminer toute duplication ou dérive entre `admin-store.js`, `app.js`,
   `question-bank.js`, `admin.js` et le schéma SQL (`sql/schema.sql`) :
     - 9 niveaux scolaires (`LEVELS` : 6ème → 3ème, 2nde → Terminale, BTS 1 & 2)
     - 19 filières officielles (`FILIERES` : Voie Générale, Technologique,
       Bac Pro dont `bac_pro_ciel`, et Post-Bac BTS dont `bts_ciel`) avec
       résolution transparente de l'alias historique `'ciel'`
     - 47 matières officielles (`SUBJECTS`) avec règles fines niveau × filière
       (ex. Français retiré en Terminale Générale/Techno mais conservé en
       Terminale Bac Pro & BTS CGE ; Philosophie uniquement en Terminale G/T ;
       Technologie uniquement au Collège ; Espagnol dès la 5ème)
     - Référentiel des programmes et chapitres officiels (`PROGRAMS`) par
       matière et par niveau scolaire
     - Validateur structurel exhaustif (`validateCurriculum()`)

   DÉPENDANCES : Aucune (module pur, zéro DOM, zéro localStorage)
   EXPORTS UMD : window.Curriculum, globalThis.Curriculum, module.exports
   ============================================================================= */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.Curriculum = api;
    if (typeof window !== 'undefined') window.Curriculum = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    /* =========================================================================
       1. NIVEAUX SCOLAIRES & CYCLES
       ========================================================================= */

    const ALL_NIVEAUX = Object.freeze(['6eme', '5eme', '4eme', '3eme', '2nde', '1ere', 'terminale', 'bts1', 'bts2']);
    const COLLEGE_ONLY = Object.freeze(['6eme', '5eme', '4eme', '3eme']);
    const COLLEGE_LYCEE = Object.freeze(['6eme', '5eme', '4eme', '3eme', '2nde', '1ere', 'terminale']);
    /** Technologie : supprimée en 6e depuis la rentrée 2023 (arrêté du 7 avril 2023), enseignée de la 5e à la 3e. */
    const COLLEGE_5EME_3EME = Object.freeze(['5eme', '4eme', '3eme']);
    const FROM_5EME_TO_TLE = Object.freeze(['5eme', '4eme', '3eme', '2nde', '1ere', 'terminale']);
    const FROM_5EME_TO_BTS = Object.freeze(['5eme', '4eme', '3eme', '2nde', '1ere', 'terminale', 'bts1', 'bts2']);
    const LYCEE_ONLY = Object.freeze(['2nde', '1ere', 'terminale']);
    const LYCEE_1ERE_TLE = Object.freeze(['1ere', 'terminale']);
    const LYCEE_BTS = Object.freeze(['2nde', '1ere', 'terminale', 'bts1', 'bts2']);
    const LYCEE_1ERE_BTS = Object.freeze(['1ere', 'terminale', 'bts1', 'bts2']);
    const BTS_ONLY = Object.freeze(['bts1', 'bts2']);

    const LEVELS = Object.freeze([
        { id: '6eme', label: '6ème', band: 'college', cycle: 'college', order: 1 },
        { id: '5eme', label: '5ème', band: 'college', cycle: 'college', order: 2 },
        { id: '4eme', label: '4ème', band: 'college', cycle: 'college', order: 3 },
        { id: '3eme', label: '3ème', band: 'college', cycle: 'college', order: 4 },
        { id: '2nde', label: '2nde', band: 'lycee', cycle: 'lycee', order: 5 },
        { id: '1ere', label: '1ère', band: 'lycee', cycle: 'lycee', order: 6 },
        { id: 'terminale', label: 'Terminale', band: 'lycee', cycle: 'lycee', order: 7 },
        { id: 'bts1', label: 'BTS 1ère année', band: 'lycee', cycle: 'bts', order: 8 },
        { id: 'bts2', label: 'BTS 2ème année', band: 'lycee', cycle: 'bts', order: 9 },
    ]);

    const LEVEL_MAP = new Map(LEVELS.map(l => [l.id, l]));

    /** Normalise tout libellé de classe vers une des 9 clés canoniques. */
    function normalizeNiveau(n) {
        const str = String(n || '').toLowerCase()
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
        if (str === 'bts2' || (str.includes('bts') && str.includes('2'))) return 'bts2';
        if (str === 'bts1' || str.includes('bts')) return 'bts1';
        if (str === '6' || str.startsWith('6')) return '6eme';
        if (str === '5' || str.startsWith('5')) return '5eme';
        if (str === '4' || str.startsWith('4')) return '4eme';
        if (str === '3' || str.startsWith('3')) return '3eme';
        if (str === '2' || str.startsWith('2') || str.includes('sec')) return '2nde';
        if (str === '1' || str.startsWith('1') || str.includes('prem')) return '1ere';
        if (str.includes('term') || str === 'tle') return 'terminale';
        if (str === 'lycee') return '2nde';
        return '6eme';
    }

    /** Retourne le cycle fin ('college' | 'lycee' | 'bts'). */
    function cycleForNiveau(niveau) {
        const norm = normalizeNiveau(niveau);
        const found = LEVEL_MAP.get(norm);
        return found ? found.cycle : 'college';
    }

    /** Retourne la bande générale ('college' | 'lycee', incluant BTS). */
    function bandForNiveau(niveau) {
        const norm = normalizeNiveau(niveau);
        const found = LEVEL_MAP.get(norm);
        return found ? found.band : 'college';
    }

    /* =========================================================================
       2. FILIÈRES OFFICIELLES (19 VOIES : GÉNÉRALE, TECHNO, BAC PRO & BTS)
       ========================================================================= */

    const GENERALE_TECHNO_FILIERES = Object.freeze([
        'generale', 'nsi_spe', 'sciences_spe', 'hlp_llce',
        'stmg', 'sti2d', 'st2s', 'stl', 'std2a', 'sthr', 'stav', 's2tmd',
    ]);
    const BAC_PRO_FILIERES = Object.freeze(['bac_pro_ciel', 'bac_pro_melec', 'bac_pro_assp']);
    const BTS_FILIERES = Object.freeze(['bts_ciel', 'bts_sio', 'bts_mco', 'bts_cg']);

    const FILIERES = Object.freeze([
        // --- VOIE GÉNÉRALE (4 parcours) ---
        {
            id: 'generale', track: 'generale',
            label: 'Voie Générale', shortLabel: 'Générale', icon: '📚', enabled: true,
            allowedNiveaux: LYCEE_ONLY,
            desc: 'Tronc commun et spécialités du lycée général (SES, NSI, HGGSP, SI, HLP, LLCE, Sciences & Arts)'
        },
        {
            id: 'nsi_spe', track: 'generale',
            label: 'Spécialité NSI & Numérique', shortLabel: 'Spé NSI', icon: '💻', enabled: true,
            allowedNiveaux: LYCEE_1ERE_TLE,
            desc: 'Parcours lycée général orienté informatique : NSI, Mathématiques, SI, Développement/BDD, Réseaux et Cybersécurité (1ère/Tle)'
        },
        {
            id: 'sciences_spe', track: 'generale',
            label: 'Spécialités Maths & Sciences (PC/SVT)', shortLabel: 'Spé Sciences', icon: '🔬', enabled: true,
            allowedNiveaux: LYCEE_1ERE_TLE,
            desc: 'Parcours scientifique lycée général : Mathématiques, Physique, Chimie, SVT, Sciences de l\'Ingénieur et NSI (1ère/Tle)'
        },
        {
            id: 'hlp_llce', track: 'generale',
            label: 'Humanités, Lettres & Langues (HLP)', shortLabel: 'HLP/LLCE', icon: '📖', enabled: true,
            allowedNiveaux: LYCEE_1ERE_TLE,
            desc: 'Parcours lettres & sciences humaines : HLP, LLCE, HGGSP, SES, Arts et Philosophie (1ère/Tle)'
        },

        // --- VOIE TECHNOLOGIQUE (8 séries) ---
        {
            id: 'stmg', track: 'technologique',
            label: 'STMG (Management & Gestion)', shortLabel: 'STMG', icon: '📊', enabled: true,
            allowedNiveaux: LYCEE_1ERE_TLE,
            desc: 'Management (MSGN), Droit & Économie, Mercatique, Commerce, Gestion-Finance (Comptabilité) et RH & Communication'
        },
        {
            id: 'sti2d', track: 'technologique',
            label: 'STI2D (Industrie & Dév. Durable)', shortLabel: 'STI2D', icon: '⚙️', enabled: true,
            allowedNiveaux: LYCEE_1ERE_TLE,
            desc: 'Innovation & Éco-conception (I2D), SIN, Architecture & Construction, Énergie (Électrotechnique), Électronique et SI'
        },
        {
            id: 'st2s', track: 'technologique',
            label: 'ST2S (Santé & Social)', shortLabel: 'ST2S', icon: '🩺', enabled: true,
            allowedNiveaux: LYCEE_1ERE_TLE,
            desc: 'Sciences Sanitaires & Sociales (STSS), Biologie & Physiopathologie (BPH), Biotechnologies, Physique-Chimie et SVT'
        },
        {
            id: 'stl', track: 'technologique',
            label: 'STL (Sciences & Tech. de Laboratoire)', shortLabel: 'STL', icon: '🧫', enabled: true,
            allowedNiveaux: LYCEE_1ERE_TLE,
            desc: 'Biotechnologies, Sciences Physiques & Chimiques en Laboratoire (SPCL), Physique-Chimie et SVT'
        },
        {
            id: 'std2a', track: 'technologique',
            label: 'STD2A (Design & Arts Appliqués)', shortLabel: 'STD2A', icon: '🎨', enabled: true,
            allowedNiveaux: LYCEE_1ERE_TLE,
            desc: 'Design & Arts Appliqués, Architecture & Habitat, Arts & Musique, Éco-conception (I2D) et Physique-Chimie'
        },
        {
            id: 'sthr', track: 'technologique',
            label: 'STHR (Hôtellerie & Restauration)', shortLabel: 'STHR', icon: '🍽️', enabled: true,
            allowedNiveaux: LYCEE_ONLY,
            desc: 'Hôtellerie & Gastronomie, Management (MSGN), Droit-Éco, Mercatique, Commerce, Comptabilité, RH & Sciences culinaires'
        },
        {
            id: 'stav', track: 'technologique',
            label: 'STAV (Agronomie & Vivant)', shortLabel: 'STAV', icon: '🌱', enabled: true,
            allowedNiveaux: LYCEE_1ERE_TLE,
            desc: 'Agronomie & Écologie, SVT, Biotechnologies, Physique-Chimie, Éco-technologies (I2D) et Gestion des territoires'
        },
        {
            id: 's2tmd', track: 'technologique',
            label: 'S2TMD (Théâtre, Musique & Danse)', shortLabel: 'S2TMD', icon: '🎭', enabled: true,
            allowedNiveaux: LYCEE_ONLY,
            desc: 'Arts de la Scène & Culture, Arts & Musique, Design & Scénographie et Culture générale'
        },

        // --- VOIE PROFESSIONNELLE (3 Bac Pro) ---
        {
            id: 'bac_pro_ciel', track: 'professionnelle',
            label: 'Bac Pro CIEL (Cyber, Réseaux & Élec.)', shortLabel: 'Bac Pro CIEL', icon: '🛡️', enabled: true,
            allowedNiveaux: LYCEE_ONLY,
            desc: 'Bac Pro Cybersécurité, Informatique et Réseaux, Électronique : Cyber, Réseaux, Électronique, SIN, Dév/BDD, PSE et Éco-Droit'
        },
        {
            id: 'bac_pro_melec', track: 'professionnelle',
            label: 'Bac Pro MELEC (Électricité & Connecté)', shortLabel: 'MELEC', icon: '⚡', enabled: true,
            allowedNiveaux: LYCEE_ONLY,
            desc: 'Électrotechnique (NF C 15-100), Électronique, SIN & Domotique, Réseaux connectés, Habitat, PSE et Éco-Droit'
        },
        {
            id: 'bac_pro_assp', track: 'professionnelle',
            label: 'Bac Pro ASSP (Soins & Accompagnement)', shortLabel: 'ASSP', icon: '🏥', enabled: true,
            allowedNiveaux: LYCEE_ONLY,
            desc: 'STSS (Médico-Social), Biologie & Physiopathologie (BPH & Soins), Biotechnologies & Hygiène, PSE et Éco-Droit'
        },

        // --- POST-BAC BTS (4 BTS) ---
        {
            id: 'bts_ciel', track: 'bts',
            label: 'BTS CIEL (Cyber, Réseaux & Électronique)', shortLabel: 'BTS CIEL', icon: '🛡️', enabled: true,
            allowedNiveaux: BTS_ONLY,
            desc: 'Options IR & ER : Cybersécurité, Réseaux & Systèmes, Électronique, Dév/BDD, SIN, Physique appliquée, Maths et CGE'
        },
        {
            id: 'bts_sio', track: 'bts',
            label: 'BTS SIO (Services Informatiques)', shortLabel: 'BTS SIO', icon: '🖥️', enabled: true,
            allowedNiveaux: BTS_ONLY,
            desc: 'Options SLAM & SISR : Développement & BDD, Réseaux & Systèmes, Cybersécurité, Algorithmique (NSI), CEJM (Droit-Éco & MSGN) et Maths'
        },
        {
            id: 'bts_mco', track: 'bts',
            label: 'BTS MCO (Management Commercial)', shortLabel: 'BTS MCO', icon: '🛒', enabled: true,
            allowedNiveaux: BTS_ONLY,
            desc: 'Relation Client & Commerce, Mercatique, Management (MSGN), RH & Comm, Gestion-Comptabilité, CEJM (Droit-Éco) et CGE'
        },
        {
            id: 'bts_cg', track: 'bts',
            label: 'BTS CG (Comptabilité & Gestion)', shortLabel: 'BTS CG', icon: '🧮', enabled: true,
            allowedNiveaux: BTS_ONLY,
            desc: 'Comptabilité, Fiscalité & Contrôle de gestion, CEJM (Droit-Éco & MSGN), SI Comptable & SQL (Dév/BDD), RH & Paie et Maths appliquées'
        },
    ]);

    const FILIERE_MAP = new Map(FILIERES.map(f => [f.id, f]));

    /**
     * Résout les alias historiques de filière (notamment `'ciel'` scindé en
     * `'bac_pro_ciel'` au lycée et `'bts_ciel'` en BTS) de façon transparente.
     *
     * @param {string} filiereId - Identifiant brut ou historique.
     * @param {string} [niveauId] - Niveau scolaire cible pour contextualiser la résolution.
     * @returns {string} Identifiant canonique de filière.
     */
    function normalizeFiliereId(filiereId, niveauId) {
        const clean = String(filiereId || '').trim().toLowerCase();
        if (!clean) return 'generale';
        if (clean === 'ciel') {
            return cycleForNiveau(niveauId || '2nde') === 'bts' ? 'bts_ciel' : 'bac_pro_ciel';
        }
        return clean;
    }

    /** Passerelles pédagogiques naturelles lors d'un changement de cycle (Collège/Lycée ↔ BTS). */
    const FILIERE_BRIDGES = Object.freeze({
        bts1: Object.freeze({
            bac_pro_ciel: 'bts_ciel',
            ciel: 'bts_ciel',
            nsi_spe: 'bts_sio',
            stmg: 'bts_mco',
            generale: 'bts_sio',
            sciences_spe: 'bts_ciel',
            sti2d: 'bts_ciel',
            bac_pro_melec: 'bts_ciel',
            sthr: 'bts_mco',
        }),
        bts2: Object.freeze({
            bac_pro_ciel: 'bts_ciel',
            ciel: 'bts_ciel',
            nsi_spe: 'bts_sio',
            stmg: 'bts_mco',
            generale: 'bts_sio',
            sciences_spe: 'bts_ciel',
            sti2d: 'bts_ciel',
            bac_pro_melec: 'bts_ciel',
            sthr: 'bts_mco',
        }),
        '2nde': Object.freeze({
            bts_ciel: 'bac_pro_ciel',
            ciel: 'bac_pro_ciel',
            nsi_spe: 'generale',
            hlp_llce: 'generale',
            sciences_spe: 'generale',
            stmg: 'generale',
            sti2d: 'generale',
            st2s: 'generale',
            stl: 'generale',
            std2a: 'generale',
            stav: 'generale',
            bts_sio: 'generale',
            bts_mco: 'generale',
            bts_cg: 'generale',
        }),
        '1ere': Object.freeze({
            bts_ciel: 'bac_pro_ciel',
            ciel: 'bac_pro_ciel',
            bts_sio: 'nsi_spe',
            bts_mco: 'stmg',
            bts_cg: 'stmg',
        }),
        terminale: Object.freeze({
            bts_ciel: 'bac_pro_ciel',
            ciel: 'bac_pro_ciel',
            bts_sio: 'nsi_spe',
            bts_mco: 'stmg',
            bts_cg: 'stmg',
        }),
    });

    /* =========================================================================
       3. RÉFÉRENTIEL DES 47 MATIÈRES & RÈGLES FINES (NIVEAU × FILIÈRE)
       ========================================================================= */

    /**
     * Chaque entrée définit :
     * - id, name, icon, island, description
     * - band             : 'all' | 'college' | 'lycee'
     * - allowedNiveaux   : classes autorisées
     * - allowedFilieres  : ['all'] ou liste stricte d'IDs canoniques de filières
     * - specialtyFilieres: filières où la matière est mise en avant comme spécialité phare
     * - excludedPairs    : (optionnel) exclusions fines `{ niveau: [filieres...] }`
     *   ex. Français exclu en Terminale Générale/Techno (remplacé par Philo),
     *   mais maintenu en Terminale Bac Pro et en BTS (CGE).
     */
    const SUBJECTS = Object.freeze([
        {
            id: 'maths', name: 'Mathématiques', icon: '∑', island: 'Image/ile/maths.svg',
            band: 'all', allowedNiveaux: ALL_NIVEAUX,
            allowedFilieres: ['generale', 'nsi_spe', 'sciences_spe', 'hlp_llce', 'stmg', 'sti2d', 'st2s', 'stl', 'std2a', 'sthr', 'stav', 's2tmd', 'bac_pro_ciel', 'bac_pro_melec', 'bac_pro_assp', 'bts_ciel', 'bts_sio', 'bts_cg'],
            specialtyFilieres: ['sciences_spe', 'nsi_spe'],
            description: 'Algèbre, géométrie, analyse, probabilités et maths appliquées BTS',
        },
        {
            id: 'francais', name: 'Français', icon: 'Aa', island: 'Image/ile/francais.svg',
            band: 'all', allowedNiveaux: ALL_NIVEAUX, allowedFilieres: ['all'],
            specialtyFilieres: ['hlp_llce'],
            excludedPairs: Object.freeze({
                terminale: GENERALE_TECHNO_FILIERES,
            }),
            description: 'Grammaire, littérature, orthographe et culture générale (CGE BTS)',
        },
        {
            id: 'histoire', name: 'Histoire', icon: '⌂', island: 'Image/ile/histoire.svg',
            band: 'all', allowedNiveaux: COLLEGE_LYCEE, allowedFilieres: ['all'],
            specialtyFilieres: [],
            description: 'Grandes époques et repères historiques',
        },
        {
            id: 'geo', name: 'Géographie', icon: '⊕', island: 'Image/ile/geo.svg',
            band: 'all', allowedNiveaux: COLLEGE_LYCEE, allowedFilieres: ['all'],
            specialtyFilieres: [],
            description: 'Territoires, mondialisation, climat et cartes',
        },
        {
            id: 'emc', name: 'EMC', icon: '⚖', island: 'Image/ile/emc.svg',
            band: 'all', allowedNiveaux: COLLEGE_LYCEE, allowedFilieres: ['all'],
            specialtyFilieres: [],
            description: 'Enseignement Moral et Civique, institutions et valeurs',
        },
        {
            id: 'anglais', name: 'Anglais', icon: 'En', island: 'Image/ile/anglais.svg',
            band: 'all', allowedNiveaux: ALL_NIVEAUX, allowedFilieres: ['all'],
            specialtyFilieres: ['hlp_llce'],
            description: 'Vocabulaire, temps verbaux, grammaire et anglais technique',
        },
        {
            id: 'allemand', name: 'Allemand', icon: 'De', island: 'Image/ile/allemand.svg',
            band: 'all', allowedNiveaux: ALL_NIVEAUX, allowedFilieres: ['all'],
            specialtyFilieres: ['hlp_llce'],
            description: 'Langue vivante (LV1/bilangue/LV2/BTS) : déclinaisons, syntaxe, lexique et culture D-A-CH',
        },
        {
            id: 'espagnol', name: 'Espagnol', icon: 'Es', island: 'Image/ile/espagnol.svg',
            band: 'all', allowedNiveaux: FROM_5EME_TO_BTS, allowedFilieres: ['all'],
            specialtyFilieres: ['hlp_llce'],
            description: 'Langue vivante 2 dès la 5ème : grammaire, lexique et culture hispanique',
        },
        {
            id: 'svt', name: 'SVT', icon: '❦', island: 'Image/ile/svt.svg',
            band: 'all', allowedNiveaux: COLLEGE_LYCEE,
            allowedFilieres: ['generale', 'sciences_spe', 'st2s', 'stl', 'sthr', 'stav'],
            specialtyFilieres: ['sciences_spe', 'st2s', 'stl', 'stav'],
            description: 'Sciences de la Vie et de la Terre',
        },
        {
            id: 'physique', name: 'Physique', icon: '⚛', island: 'Image/ile/physique.svg',
            band: 'all', allowedNiveaux: ALL_NIVEAUX,
            allowedFilieres: ['generale', 'nsi_spe', 'sciences_spe', 'sti2d', 'st2s', 'stl', 'std2a', 'stav', 'bac_pro_ciel', 'bac_pro_melec', 'bts_ciel'],
            specialtyFilieres: ['sciences_spe', 'stl', 'bts_ciel'],
            description: 'Électricité, mécanique, énergie, optique et physique appliquée BTS CIEL',
        },
        {
            id: 'chimie', name: 'Chimie', icon: '🧪', island: 'Image/ile/chimie.svg',
            band: 'all', allowedNiveaux: COLLEGE_LYCEE,
            allowedFilieres: ['generale', 'sciences_spe', 'sti2d', 'st2s', 'stl', 'std2a', 'sthr', 'stav', 'bac_pro_ciel', 'bac_pro_melec'],
            specialtyFilieres: ['sciences_spe', 'stl', 'st2s', 'stav'],
            description: 'Atomes, molécules, pH et réactions chimiques',
        },
        {
            id: 'techno', name: 'Technologie', icon: '⚙', island: 'Image/ile/technologie.svg',
            band: 'college', allowedNiveaux: COLLEGE_5EME_3EME, allowedFilieres: ['all'],
            specialtyFilieres: [],
            description: 'Objets techniques, matériaux, énergie, capteurs et algorithmes (5e à 3e ; plus enseignée en 6e depuis 2023)',
        },
        {
            id: 'arts', name: 'Arts & Musique', icon: '🎨', island: 'Image/ile/arts.svg',
            band: 'all', allowedNiveaux: COLLEGE_LYCEE,
            allowedFilieres: ['generale', 'hlp_llce', 'std2a', 's2tmd', 'bac_pro_ciel', 'bac_pro_melec', 'bac_pro_assp'],
            specialtyFilieres: ['std2a', 's2tmd'],
            description: 'Histoire des arts, perspective, couleurs, arts appliqués et culture musicale',
        },
        {
            id: 'philo', name: 'Philosophie', icon: '🏛️', island: 'Image/ile/philo.svg',
            band: 'lycee', allowedNiveaux: Object.freeze(['terminale']),
            allowedFilieres: GENERALE_TECHNO_FILIERES,
            specialtyFilieres: ['hlp_llce', 'generale'],
            description: 'Concepts, auteurs et grandes notions de Terminale générale et technologique',
        },
        {
            id: 'nsi', name: 'NSI & Numérique', icon: '💻', island: 'Image/ile/nsi.svg',
            band: 'lycee', allowedNiveaux: LYCEE_1ERE_BTS,
            allowedFilieres: ['generale', 'nsi_spe', 'sciences_spe', 'bts_sio', 'bts_ciel'],
            specialtyFilieres: ['nsi_spe', 'bts_sio', 'bts_ciel'],
            description: 'Informatique, Python, algorithmique, Web, SQL et architectures',
        },
        {
            id: 'ses', name: 'SES (Économie)', icon: '📊', island: 'Image/ile/ses.svg',
            band: 'lycee', allowedNiveaux: LYCEE_ONLY,
            allowedFilieres: ['generale', 'hlp_llce'],
            specialtyFilieres: ['generale'],
            description: 'Économie, sociologie et sciences politiques (Lycée Général)',
        },
        {
            id: 'hggsp', name: 'HGGSP (Géopolitique)', icon: '🌐', island: 'Image/ile/hggsp.svg',
            band: 'lycee', allowedNiveaux: LYCEE_1ERE_TLE,
            allowedFilieres: ['generale', 'hlp_llce'],
            specialtyFilieres: ['generale', 'hlp_llce'],
            description: 'Histoire-géographie, géopolitique et sciences politiques (1ère / Terminale)',
        },
        {
            id: 'si', name: "Sciences de l'Ingénieur", icon: '📐', island: 'Image/ile/si.svg',
            band: 'lycee', allowedNiveaux: LYCEE_ONLY,
            allowedFilieres: ['generale', 'nsi_spe', 'sciences_spe', 'sti2d'],
            specialtyFilieres: ['sciences_spe', 'sti2d', 'nsi_spe', 'generale'],
            description: "SysML, chaînes d'énergie et d'information, mécanique",
        },
        {
            id: 'msgn', name: 'Management & Gestion', icon: '📊', island: 'Image/ile/msgn.svg',
            band: 'lycee', allowedNiveaux: LYCEE_BTS,
            allowedFilieres: ['stmg', 'sthr', 'stav', 'bts_sio', 'bts_mco', 'bts_cg'],
            specialtyFilieres: ['stmg', 'sthr', 'bts_mco', 'bts_cg', 'bts_sio'],
            description: 'Management, sciences de gestion et numérique (STMG / STHR / BTS)',
        },
        {
            id: 'droit_eco', name: 'Droit & Économie', icon: '⚖️', island: 'Image/ile/droit_eco.svg',
            band: 'lycee', allowedNiveaux: LYCEE_BTS,
            allowedFilieres: ['stmg', 'sthr', 'stav', 'bac_pro_ciel', 'bac_pro_melec', 'bac_pro_assp', 'bts_ciel', 'bts_sio', 'bts_mco', 'bts_cg'],
            specialtyFilieres: ['stmg', 'bts_sio', 'bts_mco', 'bts_cg', 'bts_ciel'],
            description: 'Droit des contrats, travail, RGPD, CEJM et macroéconomie',
        },
        {
            id: 'mercatique', name: 'Mercatique (Marketing)', icon: '📈', island: 'Image/ile/mercatique.svg',
            band: 'lycee', allowedNiveaux: LYCEE_1ERE_BTS,
            allowedFilieres: ['stmg', 'sthr', 'bts_mco'],
            specialtyFilieres: ['stmg', 'sthr', 'bts_mco'],
            description: 'Marketing mix (4P), segmentation, étude de marché et stratégie commerciale',
        },
        {
            id: 'i2d', name: 'I2D (Innovation & Éco)', icon: '🔋', island: 'Image/ile/i2d.svg',
            band: 'lycee', allowedNiveaux: LYCEE_1ERE_TLE,
            allowedFilieres: ['sti2d', 'std2a', 'stav'],
            specialtyFilieres: ['sti2d', 'std2a'],
            description: 'Éco-conception, ACV, matériaux, thermique et développement durable',
        },
        {
            id: 'sin', name: 'SIN (Info & Numérique)', icon: '📡', island: 'Image/ile/sin.svg',
            band: 'lycee', allowedNiveaux: LYCEE_BTS,
            allowedFilieres: ['sti2d', 'bac_pro_ciel', 'bac_pro_melec', 'bts_ciel'],
            specialtyFilieres: ['sti2d', 'bac_pro_ciel', 'bac_pro_melec', 'bts_ciel'],
            description: 'Signaux numériques, CAN, PWM, logique booléenne et IoT',
        },
        {
            id: 'cybersecurite', name: 'Cybersécurité', icon: '🛡️', island: 'Image/ile/cybersecurite.svg',
            band: 'lycee', allowedNiveaux: LYCEE_BTS,
            allowedFilieres: ['nsi_spe', 'bac_pro_ciel', 'bts_ciel', 'bts_sio'],
            specialtyFilieres: ['bac_pro_ciel', 'bts_ciel', 'bts_sio', 'nsi_spe'],
            description: 'Triade CIA, OWASP, cryptographie, RGPD/ANSSI et défense réseau',
        },
        {
            id: 'reseaux', name: 'Réseaux & Systèmes', icon: '🌐', island: 'Image/ile/reseaux.svg',
            band: 'lycee', allowedNiveaux: LYCEE_BTS,
            allowedFilieres: ['nsi_spe', 'bac_pro_ciel', 'bac_pro_melec', 'bts_ciel', 'bts_sio'],
            specialtyFilieres: ['bac_pro_ciel', 'bts_ciel', 'bts_sio', 'nsi_spe', 'bac_pro_melec'],
            description: 'Modèle OSI, TCP/IP, CIDR, routage, ports et administration Linux',
        },
        {
            id: 'electronique', name: 'Électronique & Systèmes', icon: '🔌', island: 'Image/ile/electronique.svg',
            band: 'lycee', allowedNiveaux: LYCEE_BTS,
            allowedFilieres: ['sti2d', 'bac_pro_ciel', 'bac_pro_melec', 'bts_ciel'],
            specialtyFilieres: ['bac_pro_ciel', 'bts_ciel', 'sti2d', 'bac_pro_melec'],
            description: "Loi d'Ohm, Kirchhoff, diodes, transistors, PCB et embarqué",
        },
        {
            id: 'stss', name: 'STSS (Santé & Social)', icon: '🩺', island: 'Image/ile/stss.svg',
            band: 'lycee', allowedNiveaux: LYCEE_ONLY,
            allowedFilieres: ['st2s', 'bac_pro_assp'],
            specialtyFilieres: ['st2s', 'bac_pro_assp'],
            description: 'Santé publique, épidémiologie, prévention et protection sociale',
        },
        {
            id: 'biotech', name: 'Biotechnologies & Labo', icon: '🧫', island: 'Image/ile/biotech.svg',
            band: 'lycee', allowedNiveaux: LYCEE_ONLY,
            allowedFilieres: ['stl', 'st2s', 'sthr', 'stav', 'bac_pro_assp'],
            specialtyFilieres: ['stl', 'st2s', 'stav', 'bac_pro_assp'],
            description: 'Microbiologie, biochimie, PCR, spectrophotométrie et hygiène de laboratoire',
        },
        {
            id: 'design', name: 'Design & Arts Appliqués', icon: '🎨', island: 'Image/ile/design.svg',
            band: 'lycee', allowedNiveaux: LYCEE_ONLY,
            allowedFilieres: ['std2a', 's2tmd'],
            specialtyFilieres: ['std2a', 's2tmd'],
            description: 'Design produit, espace, graphisme, ergonomie, typographie et matériaux',
        },
        {
            id: 'hotellerie', name: 'Hôtellerie & Gastronomie', icon: '🍽️', island: 'Image/ile/hotellerie.svg',
            band: 'lycee', allowedNiveaux: LYCEE_ONLY,
            allowedFilieres: ['sthr'],
            specialtyFilieres: ['sthr'],
            description: 'Sciences culinaires, hygiène HACCP, service, œnologie et hébergement',
        },
        {
            id: 'agronomie', name: 'Agronomie & Écologie', icon: '🌱', island: 'Image/ile/agronomie.svg',
            band: 'lycee', allowedNiveaux: LYCEE_1ERE_TLE,
            allowedFilieres: ['stav'],
            specialtyFilieres: ['stav'],
            description: "Pédologie, agroécologie, biodiversité, gestion de l'eau et territoires",
        },
        {
            id: 'spectacle', name: 'Arts de la Scène & Culture', icon: '🎭', island: 'Image/ile/spectacle.svg',
            band: 'lycee', allowedNiveaux: LYCEE_ONLY,
            allowedFilieres: ['s2tmd'],
            specialtyFilieres: ['s2tmd'],
            description: 'Dramaturgie, histoire du théâtre, musicologie, chorégraphie et scénographie',
        },
        {
            id: 'hlp', name: 'Humanités & Littérature (HLP)', icon: '📖', island: 'Image/ile/hlp.svg',
            band: 'lycee', allowedNiveaux: LYCEE_1ERE_TLE,
            allowedFilieres: ['hlp_llce', 'generale'],
            specialtyFilieres: ['hlp_llce', 'generale'],
            description: 'Pouvoirs de la parole, représentations du monde, recherche de soi et humanité',
        },
        {
            id: 'dev_bdd', name: 'Développement & BDD', icon: '🗄️', island: 'Image/ile/dev_bdd.svg',
            band: 'lycee', allowedNiveaux: LYCEE_BTS,
            allowedFilieres: ['bts_sio', 'bts_ciel', 'bts_cg', 'nsi_spe', 'bac_pro_ciel'],
            specialtyFilieres: ['bts_sio', 'bts_ciel', 'bts_cg', 'nsi_spe', 'bac_pro_ciel'],
            description: 'SQL avancé, modélisation Merise/UML, POO, API REST, Git et tests logiciels',
        },
        {
            id: 'commerce', name: 'Relation Client & Commerce', icon: '🛒', island: 'Image/ile/commerce.svg',
            band: 'lycee', allowedNiveaux: LYCEE_BTS,
            allowedFilieres: ['bts_mco', 'stmg', 'sthr'],
            specialtyFilieres: ['bts_mco', 'stmg', 'sthr'],
            description: "Merchandising, négociation, fidélisation omnicanale et pilotage d'unité commerciale",
        },
        {
            id: 'comptabilite', name: 'Comptabilité & Finance', icon: '🧮', island: 'Image/ile/comptabilite.svg',
            band: 'lycee', allowedNiveaux: LYCEE_BTS,
            allowedFilieres: ['bts_cg', 'stmg', 'bts_mco', 'sthr'],
            specialtyFilieres: ['bts_cg', 'stmg', 'bts_mco'],
            description: 'Plan comptable général, partie double, TVA, SIG, amortissements et bilan',
        },
        {
            id: 'electrotech', name: 'Électrotechnique & Énergie', icon: '⚡', island: 'Image/ile/electrotech.svg',
            band: 'lycee', allowedNiveaux: LYCEE_ONLY,
            allowedFilieres: ['bac_pro_melec', 'sti2d'],
            specialtyFilieres: ['bac_pro_melec', 'sti2d'],
            description: 'Norme NF C 15-100, habilitation électrique, régimes de neutre, triphasé et moteurs',
        },
        {
            id: 'biopathologie', name: 'Biologie & Physiopathologie', icon: '🧬', island: 'Image/ile/biopathologie.svg',
            band: 'lycee', allowedNiveaux: LYCEE_ONLY,
            allowedFilieres: ['st2s', 'bac_pro_assp'],
            specialtyFilieres: ['st2s', 'bac_pro_assp'],
            description: 'Anatomie, physiopathologie humaine, imagerie médicale, terminologie et soins',
        },
        {
            id: 'spcl', name: 'Sciences & Chimie de Labo', icon: '⚗️', island: 'Image/ile/spcl.svg',
            band: 'lycee', allowedNiveaux: LYCEE_1ERE_TLE,
            allowedFilieres: ['stl'],
            specialtyFilieres: ['stl'],
            description: 'Titrages, chromatographie, synthèse organique, optique et métrologie de laboratoire',
        },
        {
            id: 'rh_comm', name: 'RH & Communication', icon: '🤝', island: 'Image/ile/rh_comm.svg',
            band: 'lycee', allowedNiveaux: LYCEE_BTS,
            allowedFilieres: ['stmg', 'bts_mco', 'bts_cg', 'sthr'],
            specialtyFilieres: ['stmg', 'bts_mco', 'bts_cg', 'sthr'],
            description: 'Recrutement, GEPP, motivation, QVCT, dialogue social CSE et communication',
        },
        {
            id: 'architecture_habitat', name: 'Architecture & Habitat Durable', icon: '🏗️', island: 'Image/ile/architecture_habitat.svg',
            band: 'lycee', allowedNiveaux: LYCEE_ONLY,
            allowedFilieres: ['sti2d', 'std2a', 'bac_pro_melec'],
            specialtyFilieres: ['sti2d', 'std2a', 'bac_pro_melec'],
            description: 'Thermique du bâtiment, RE2020, BIM, structures béton armé et habitat bioclimatique',
        },
        {
            id: 'llce', name: 'Langues & Cultures (LLCE)', icon: '🗺️', island: 'Image/ile/llce.svg',
            band: 'lycee', allowedNiveaux: LYCEE_1ERE_TLE,
            allowedFilieres: ['hlp_llce', 'generale'],
            specialtyFilieres: ['hlp_llce', 'generale'],
            description: 'Littératures et civilisations des mondes anglophone, germanophone et hispanophone',
        },
        {
            id: 'pse', name: 'Prévention, Santé & Environnement', icon: '🧯', island: 'Image/ile/pse.svg',
            band: 'lycee', allowedNiveaux: LYCEE_ONLY,
            allowedFilieres: BAC_PRO_FILIERES,
            specialtyFilieres: BAC_PRO_FILIERES,
            description: 'Secourisme SST, DUERP, prévention des risques professionnels, santé et environnement',
        },
        /* --- Enseignements du tronc commun ajoutés le 17/12/2026 (alignement programmes officiels) --- */
        {
            id: 'snt', name: 'SNT (Sciences numériques & technologie)', icon: '🌐', island: 'Image/ile/snt.svg',
            band: 'lycee', allowedNiveaux: Object.freeze(['2nde']),
            allowedFilieres: ['generale', 'sthr', 's2tmd'],
            specialtyFilieres: [],
            description: 'Tronc commun de 2nde générale et technologique : Internet, Web, réseaux sociaux, données, localisation, objets connectés et photographie numérique',
        },
        {
            id: 'ens_sci', name: 'Enseignement scientifique', icon: '🔭', island: 'Image/ile/ens_sci.svg',
            band: 'lycee', allowedNiveaux: LYCEE_1ERE_TLE,
            allowedFilieres: ['generale', 'nsi_spe', 'sciences_spe', 'hlp_llce'],
            specialtyFilieres: [],
            description: 'Tronc commun de la voie générale (1re/Tle) : Terre, Soleil, climat, énergie, vivant, et mathématiques spécifiques préparant l\'épreuve anticipée de 1re',
        },
        {
            id: 'eps', name: 'EPS (Éducation physique & sportive)', icon: '🏃', island: 'Image/ile/eps.svg',
            band: 'all', allowedNiveaux: COLLEGE_LYCEE, allowedFilieres: ['all'],
            specialtyFilieres: [],
            description: 'Règles des sports, échauffement, effort et santé, arbitrage, sécurité et savoir nager (connaissances théoriques)',
        },
        {
            id: 'lca', name: 'LCA (Latin & Grec)', icon: '🏺', island: 'Image/ile/lca.svg',
            band: 'all', allowedNiveaux: FROM_5EME_TO_TLE,
            allowedFilieres: ['generale', 'nsi_spe', 'sciences_spe', 'hlp_llce'],
            specialtyFilieres: ['hlp_llce'],
            description: 'Option Langues et cultures de l\'Antiquité de la 5e à la Terminale : étymologie, mythologie, civilisation gréco-romaine et bases de la langue',
        },
    ]);

    const SUBJECT_MAP = new Map(SUBJECTS.map(s => [s.id, s]));

    /** Dérive SUBJECT_DEFAULT_RULES au format historique pour rétrocompatibilité AdminStore. */
    const SUBJECT_DEFAULT_RULES = Object.freeze(
        SUBJECTS.reduce((acc, s) => {
            acc[s.id] = Object.freeze({
                band: s.band,
                allowedNiveaux: s.allowedNiveaux,
                allowedFilieres: s.allowedFilieres,
                specialtyFilieres: s.specialtyFilieres,
                excludedPairs: s.excludedPairs || null,
            });
            return acc;
        }, {})
    );

    /* =========================================================================
       4. RÉFÉRENTIEL DES PROGRAMMES & CHAPITRES OFFICIELS (47 MATIÈRES)
       ========================================================================= */

    function ch(id, label) { return Object.freeze({ id, label }); }

    /**
     * Programmes officiels structurés par matière et par classe (ou cycle).
     * `getProgramChapters(subjectId, niveauId)` résout d'abord la classe exacte,
     * puis le cycle ('college' | 'lycee' | 'bts'), puis 'default'.
     */
    const PROGRAMS = Object.freeze({
        maths: Object.freeze({
            '6eme': [ch('nombres-decimaux', 'Nombres entiers et décimaux'), ch('fractions-partage', 'Fractions simples et partage'), ch('proportionnalite', 'Proportionnalité et pourcentages'), ch('geometrie-plane', 'Droites, angles et figures planes'), ch('aires-perimetres', 'Périmètres, aires et volumes')],
            '5eme': [ch('priorites-relatifs', 'Priorités opératoires et nombres relatifs'), ch('calcul-litteral-intro', 'Initiation au calcul littéral'), ch('angles-triangles', 'Angles, symétrie centrale et triangles'), ch('proportionnalite-ratios', 'Proportionnalité, échelles et ratios'), ch('probabilites-stats', 'Statistiques et probabilités simples')],
            '4eme': [ch('puissances-fractions', 'Fractions, puissances et notation scientifique'), ch('pythagore', 'Théorème de Pythagore'), ch('equations-1er', 'Calcul littéral et équations du 1er degré'), ch('thales-cosinus', 'Triangles semblables, Thalès et cosinus'), ch('vitesse-volumes', 'Grandeurs composées et volumes')],
            '3eme': [ch('arithmetique-pgcd', 'Arithmétique et nombres premiers'), ch('fonctions-lineaires', 'Fonctions linéaires et affines'), ch('trigonometrie-thales', 'Trigonométrie et théorème de Thalès'), ch('identites-equations', 'Développement, factorisation et équations'), ch('probabilites-brevet', 'Statistiques, probabilités et géométrie espace')],
            '2nde': [ch('ensembles-intervalles', 'Nombres réels, intervalles et valeur absolue'), ch('fonctions-ref', 'Fonctions de référence et variations'), ch('vecteurs-droites', 'Vecteurs et équations de droites'), ch('statistiques-probas', 'Échantillonnage, probabilités et évolutions'), ch('python-algo', 'Algorithmique et logique')],
            '1ere': [ch('second-degre', 'Polynômes du second degré'), ch('derivation', 'Dérivation et tangentes'), ch('suites-numeriques', 'Suites arithmétiques et géométriques'), ch('exponentielle-trigo', 'Fonction exponentielle et trigonométrie'), ch('probas-conditionnelles', 'Probabilités conditionnelles et produit scalaire')],
            terminale: [ch('limites-continuite', 'Limites, continuité et TVI'), ch('logarithme-primitives', 'Logarithme népérien, primitives et intégrales'), ch('equa-diff', 'Équations différentielles et suites'), ch('loi-binomiale', 'Combinatoire et loi binomiale'), ch('geometrie-espace', 'Géométrie vectorielle dans l\'espace')],
            bts1: [ch('matrices-systemes', 'Calcul matriciel et systèmes linéaires'), ch('fonctions-derivation-bts', 'Analyse de fonctions et développements'), ch('logique-boole-graphes', 'Logique booléenne, graphes et arithmétique'), ch('stats-probas-bts', 'Statistiques descriptives et lois discrètes')],
            bts2: [ch('calcul-integral-laplace', 'Calcul intégral et équations différentielles'), ch('lois-continues', 'Loi normale, estimation et intervalles de confiance'), ch('fourier-signal', 'Séries de Fourier et traitement du signal'), ch('optimisation-fiabilite', 'Fiabilité, tests d\'hypothèses et optimisation')],
        }),
        francais: Object.freeze({
            '6eme': [ch('classes-grammaticales', 'Classes et fonctions grammaticales'), ch('conjugaison-bases', 'Présent, imparfait, futur et passé simple'), ch('orthographe-accords', 'Accords sujet-verbe et groupe nominal'), ch('contes-mythologie', 'Contes, fables et récits mythologiques')],
            '5eme': [ch('propositions-phrases', 'Phrase simple et phrase complexe'), ch('temps-composes', 'Temps composés et accord du participe passé'), ch('moyen-age-aventure', 'Récits d\'aventure et héros du Moyen Âge'), ch('vocabulaire-sens', 'Formation des mots et champs lexicaux')],
            '4eme': [ch('voix-discours', 'Voix active/passive et discours rapporté'), ch('figures-style-4e', 'Figures de style et registres'), ch('fantastique-realisme', 'Fantastique, réalisme et presse au XIXe'), ch('subjonctif-conditionnel', 'Subjonctif et conditionnel')],
            '3eme': [ch('argumentation-3e', 'Connecteurs logiques et texte argumentatif'), ch('autobiographie-engage', 'Autobiographie et littérature engagée (XXe)'), ch('poesie-theatre-3e', 'Versification, poésie et théâtre'), ch('reecriture-brevet', 'Syntaxe complexe et maîtrise de la langue')],
            '2nde': [ch('poesie-moyen-age-xviii', 'La poésie du Moyen Âge au XVIIIe siècle'), ch('roman-recit', 'Le roman et le récit du XVIIIe au XXIe siècle'), ch('theatre-xvii-xxi', 'Le théâtre du XVIIe au XXIe siècle'), ch('litterature-idees', 'La littérature d\'idées et la presse')],
            '1ere': [ch('eaf-poesie', 'La poésie du XIXe au XXIe siècle'), ch('eaf-litterature-idees', 'La littérature d\'idées du XVIe au XVIIIe siècle'), ch('eaf-roman', 'Le roman et le récit (personnage, point de vue)'), ch('eaf-theatre', 'Le théâtre (comédie, tragédie, mise en scène)')],
            terminale: [ch('bacpro-lettres', 'Expression écrite et synthèse de documents'), ch('bacpro-argumentation', 'Débat d\'idées, rhétorique et culture professionnelle'), ch('bacpro-oeuvres', 'Lecture analytique et culture littéraire contemporaine')],
            bts1: [ch('cge-synthese', 'Méthodologie de la synthèse de documents (CGE)'), ch('cge-ecriture-personnelle', 'Argumentation et écriture personnelle'), ch('cge-culture', 'Culture générale, médias et société contemporaine')],
            bts2: [ch('cge-theme-examen', 'Thèmes officiels CGE et problématisation'), ch('cge-communication', 'Communication professionnelle et registre soutenu'), ch('cge-esprit-critique', 'Analyse critique de corpus pluridisciplinaires')],
        }),
        histoire: Object.freeze({
            '6eme': [ch('prehistoire-neolithique', 'Débuts de l\'humanité et révolution néolithique'), ch('orient-ancien-grece', 'Premiers États, cités grecques et démocratie athénienne'), ch('rome-antique', 'Rome : de la République à l\'Empire'), ch('religions-antiques', 'Naissance du judaïsme et du christianisme')],
            '5eme': [ch('byzance-islam', 'Byzance, Empire carolingien et monde musulman'), ch('feodalite-moyen-age', 'Société féodale, villes et affirmation de l\'État royal'), ch('humanisme-renaissance', 'Grandes découvertes, Humanisme et Renaissance'), ch('monarchie-absolue', 'Réformes religieuses et monarchie absolue (Louis XIV)')],
            '4eme': [ch('lumieres-traite', 'Le XVIIIe siècle : Lumières, commerce et traites'), ch('revolution-empire', 'La Révolution française et l\'Empire napoléonien'), ch('age-industriel', 'Révolution industrielle et transformations sociales'), ch('iiie-republique-colonies', 'IIIe République, conquêtes coloniales et Europe au XIXe')],
            '3eme': [ch('premiere-guerre', 'Première Guerre mondiale et révolutions russes'), ch('entre-deux-guerres', 'Démocraties, totalitarismes et Seconde Guerre mondiale'), ch('guerre-froide-decolo', 'Guerre froide, décolonisation et construction européenne'), ch('ve-republique', 'La France depuis 1945 et la Ve République')],
            '2nde': [ch('mediterranee-antique', 'Le monde méditerranéen : empreintes de l\'Antiquité et du Moyen Âge'), ch('xve-xvie-ouverture', 'XVe-XVIe siècles : ouverture atlantique, Renaissance et réformes'), ch('etat-absolutisme', 'L\'État à l\'époque moderne : France et Angleterre'), ch('revolutions-xviii', 'Lumières, révolutions américaine et française')],
            '1ere': [ch('europe-1848-nations', 'L\'Europe face aux révolutions et aux mouvements nationaux (1815-1870)'), ch('france-iiie-rep', 'La mise en œuvre du projet républicain en France'), ch('metropoles-colonies', 'Métropoles et colonies au XIXe siècle'), ch('pg-1914-1918', 'La Première Guerre mondiale : « suicide de l\'Europe »')],
            terminale: [ch('crise-1929-totalitarismes', 'Crise de 1929, régimes totalitaires et Seconde Guerre mondiale'), ch('monde-bipolaire', 'La multiplication des acteurs dans un monde bipolaire (1945-1975)'), ch('tournant-1970-1991', 'Remises en cause économiques, fin de la guerre froide et nouvel ordre'), ch('france-europe-contemp', 'La France et la construction européenne depuis 1945')],
        }),
        geo: Object.freeze({
            '6eme': [ch('habiter-metropole', 'Habiter une métropole'), ch('habiter-faible-densite', 'Habiter un espace de faible densité'), ch('habiter-littoraux', 'Habiter les littoraux'), ch('monde-habite', 'Le monde habité et la répartition de la population')],
            '5eme': [ch('demographie-dev', 'Croissance démographique et développement durable'), ch('ressources-eau-energie', 'Ressources en eau, énergie et alimentation'), ch('changement-climatique', 'Changement climatique et prévention des risques')],
            '4eme': [ch('urbanisation-monde', 'L\'urbanisation du monde et les métropoles'), ch('mobilites-tourisme', 'Mobilités humaines transnationales et tourisme'), ch('mers-oceans-mondialisation', 'Mers, océans et territoires dans la mondialisation')],
            '3eme': [ch('aires-urbaines-france', 'Dynamiques territoriales de la France contemporaine'), ch('espaces-productifs', 'Espaces productifs et aménagements du territoire'), ch('france-ue-monde', 'La France et l\'Union européenne dans le monde')],
            '2nde': [ch('societes-environnements', 'Sociétés et environnements : équilibres fragiles'), ch('territoires-populations', 'Territoires, populations et développement'), ch('mobilites-generalisees', 'Des mobilités généralisées'), ch('afrique-australe', 'L\'Afrique australe : un espace en profonde mutation')],
            '1ere': [ch('metropolisation', 'La métropolisation : un processus mondial différencié'), ch('espaces-production-monde', 'Une diversification des espaces et des acteurs de la production'), ch('espaces-ruraux', 'Les espaces ruraux : multifonctionnalité ou fragmentation'), ch('chine-recompositions', 'La Chine : des recompositions spatiales multiples')],
            terminale: [ch('mers-oceans-vecteurs', 'Mers et océans : au cœur de la mondialisation'), ch('dynamiques-territoriales', 'Dynamiques territoriales, coopérations et tensions dans la mondialisation'), ch('ue-mondialisation', 'L\'Union européenne dans la mondialisation'), ch('france-regions-ue', 'La France et ses régions dans l\'UE et la mondialisation')],
        }),
        emc: Object.freeze({
            college: [ch('valeurs-republique', 'Valeurs, principes et symboles de la République'), ch('droits-devoirs', 'Droits, devoirs, laïcité et lutte contre les discriminations'), ch('institutions-justice', 'Justice, séparation des pouvoirs et citoyenneté'), ch('defense-ue', 'Défense nationale, démocratie et Union européenne')],
            lycee: [ch('libertes-etat-droit', 'La liberté, l\'État de droit et la Constitution'), ch('societe-pluralisme', 'Société, pluralisme, médias et engagement citoyen'), ch('democratie-ue', 'Démocratie représentative, institutions européennes et droits humains'), ch('bioethique-numerique', 'Enjeux éthiques, numériques et environnementaux')],
        }),
        anglais: Object.freeze({
            '6eme': [ch('be-have-present', 'Be, have got et présent simple'), ch('vocab-quotidien', 'Vie quotidienne, famille, école et nombres'), ch('questions-pronoms', 'Pronoms personnels, possessifs et questions simples'), ch('culture-uk', 'Repères culturels du monde anglophone')],
            '5eme': [ch('present-be-ing', 'Présent simple vs Présent en BE + -ING'), ch('preterit-bases', 'Prétérit régulier et verbes irréguliers courants'), ch('modaux-can-must', 'Modaux (can, must) et comparatifs simples'), ch('voyages-culture', 'Loisirs, voyages et culture britannique')],
            '4eme': [ch('preterit-be-ing', 'Prétérit simple vs Prétérit BE + -ING'), ch('present-perfect-intro', 'Découverte du Present Perfect (for / since)'), ch('comparatifs-superlatifs', 'Comparatifs, superlatifs et futurs (will / going to)'), ch('monde-usa', 'Culture américaine et Commonwealth')],
            '3eme': [ch('present-perfect-b1', 'Present Perfect vs Prétérit et voix passive'), ch('conditionnel-modaux', 'Conditionnel (if clauses) et modaux avancés'), ch('discours-connecteurs', 'Connecteurs logiques et discours indirect'), ch('enjeux-societe', 'Histoire, arts et citoyenneté anglophone')],
            '2nde': [ch('temps-aspect', 'Maîtrise des temps et aspects verbaux'), ch('modaux-probabilite', 'Modalité, conseil, hypothèse et probabilité'), ch('idiomes-phrasal', 'Phrasal verbs et nuances lexicales'), ch('monde-contemporain', 'Vivre entre générations, villes et environnement')],
            '1ere': [ch('syntaxe-complexe', 'Subordonnées relatives, passif et gérondif'), ch('argumentation-b2', 'Articulateurs logiques et argumentation B2'), ch('identites-echanges', 'Identités, échanges, espace privé/public et innovation')],
            terminale: [ch('nuances-b2', 'Subtilités grammaticales (inversions, wish, had better)'), ch('lexique-academique', 'Vocabulaire académique et presse internationale'), ch('axes-bac', 'Territoires, mémoire, diversité, citoyenneté et mondes virtuels')],
            bts1: [ch('business-english', 'Anglais professionnel : e-mails, réunions et entreprise'), ch('tech-english', 'Vocabulaire technique, numérique et commercial'), ch('grammaire-pro', 'Syntaxe professionnelle et faux amis')],
            bts2: [ch('negotiation-bts', 'Négociation, présentation de projet et compte rendu'), ch('veille-internationale', 'Veille technologique, juridique et économique internationale'), ch('examen-bts', 'Préparation orale et écrite niveau B2+')],
        }),
        allemand: Object.freeze({
            '6eme': [ch('articles-genres-6e', 'Articles (der/die/das), genres et majuscules'), ch('verbes-present-6e', 'Verbes courants au présent et place V2'), ch('lexique-dach-6e', 'Se présenter, nombres et culture D-A-CH')],
            '5eme': [ch('verbes-forts-modaux-5e', 'Verbes forts, particules séparables et modaux'), ch('negation-perfekt-5e', 'Négation (kein/nicht) et découverte du Perfekt'), ch('vie-quotidienne-5e', 'Vie quotidienne, ville et traditions D-A-CH')],
            '4eme': [ch('declinaisons-4e', 'Déclinaisons (nominatif, accusatif, datif) et prépositions'), ch('syntaxe-weil-4e', 'Subordonnées (weil, dass) et modaux'), ch('perfekt-culture-4e', 'Perfekt, récits et repères germanophones')],
            '3eme': [ch('preterit-futur-3e', 'Prétérit (Präteritum), futur I et comparatifs'), ch('syntaxe-complexe-3e', 'Relatives, wenn/als et expression du but (um…zu)'), ch('histoire-dach-3e', 'Histoire franco-allemande et société D-A-CH')],
            lycee: [ch('declinaisons-datif-genitif', 'Datif, génitif et prépositions mixtes'), ch('passif-konjunktiv', 'Passif, prétérit, Konjunktiv II et relatives'), ch('argumentation-de', 'Connecteurs argumentatifs et syntaxe complexe'), ch('civilisation-dach', 'Histoire, société et culture des pays germanophones')],
            bts: [ch('wirtschaftsdeutsch', 'Allemand professionnel et correspondance d\'entreprise'), ch('fachsprache', 'Lexique technique, commercial et numérique'), ch('interkulturell', 'Communication interculturelle franco-allemande')],
        }),
        espagnol: Object.freeze({
            college: [ch('ser-estar-present', 'Ser / Estar, présent de l\'indicatif et diphtongues'), ch('gustar-accords', 'Gustar, accords, possessifs et nombres'), ch('passes-futur', 'Passé composé, imparfait, prétérit et futur proche'), ch('vie-hispanique', 'Vocabulaire courant et repères hispaniques')],
            lycee: [ch('subjonctif-es', 'Subjonctif présent/imparfait et emplois (para que, cuando)'), ch('por-para-passes', 'Por / Para, concordance des temps et conditionnel'), ch('faux-amis-idiomes', 'Faux amis, périphrases verbales et argumentation'), ch('monde-hispanique', 'Cultures d\'Espagne et d\'Amérique latine')],
            bts: [ch('espanol-pro', 'Espagnol commercial, accueil client et correspondance'), ch('economia-hispana', 'Marchés hispanophones et vocabulaire technique'), ch('negociacion', 'Argumentation professionnelle et synthèse')],
        }),
        svt: Object.freeze({
            '6eme': [ch('cellule-classification', 'Unité du vivant, cellule et classification'), ch('alimentation-besoins', 'Besoins nutritifs des êtres vivants et décomposeurs'), ch('reproduction-cycle', 'Cycle de vie, reproduction et peuplement des milieux'), ch('terre-systeme-solaire', 'La planète Terre et les conditions de la vie')],
            '5eme': [ch('digestion-respiration', 'Digestion, respiration et circulation sanguine'), ch('ecosystemes-5e', 'Écosystèmes, chaînes alimentaires et biodiversité'), ch('meteo-climat', 'Météorologie, climats et risques naturels')],
            '4eme': [ch('tectonique-seismes', 'Séismes, volcanisme et tectonique des plaques'), ch('systeme-nerveux', 'Système nerveux, hormones et reproduction humaine'), ch('microbes-hygiene', 'Micro-organismes et microbiote')],
            '3eme': [ch('genetique-adn', 'Chromosomes, ADN, allèles et hérédité'), ch('immunologie', 'Système immunitaire, vaccination et antibiotiques'), ch('evolution-especes', 'Évolution des espèces et sélection naturelle'), ch('ressources-planete', 'Exploitation des ressources et climat')],
            '2nde': [ch('cellule-metabolisme', 'Organisation cellulaire, ADN et métabolisme'), ch('biodiversite-evolution', 'Biodiversité, dérive génétique et sélection naturelle'), ch('geosciences-erosion', 'Érosion, sédimentation et agrosystèmes'), ch('procreation-sante', 'Procréation, sexualité et agents pathogènes')],
            '1ere': [ch('replication-expression', 'Mitose, méiose, réplication et expression génétique'), ch('enzymes-mutations', 'Enzymes, mutations et variabilité génétique'), ch('immunite-adaptee', 'Immunité innée et adaptative'), ch('dynamique-lithosphere', 'Structure du globe et dynamique de la lithosphère')],
            terminale: [ch('genetique-brassages', 'Brassages génétiques, évolution et génomes'), ch('climat-passe-futur', 'Climats du passé et géologie des chaînes de montagnes'), ch('photosynthese-atp', 'Photosynthèse, respiration cellulaire et ATP'), ch('reflexe-stress', 'Système nerveux, motricité, glycémie et stress')],
        }),
        physique: Object.freeze({
            '6eme': [ch('etats-matiere', 'États de la matière et changements d\'état'), ch('mouvement-vitesse', 'Trajectoires et vitesse simple'), ch('circuits-simples', 'Circuits électriques simples, conducteurs et isolants'), ch('sources-energie', 'Sources et formes d\'énergie')],
            '5eme': [ch('circuits-serie-deriv', 'Circuits en série et en dérivation'), ch('lumiere-ombres', 'Propagation rectiligne de la lumière et ombres'), ch('masse-volume', 'Masse, volume et masse volumique')],
            '4eme': [ch('loi-ohm-tension', 'Intensité, tension et loi d\'Ohm'), ch('vitesse-son-lumiere', 'Vitesse du son et de la lumière, signaux'), ch('forces-interactions', 'Interactions et représentation des forces')],
            '3eme': [ch('poids-gravitation', 'Poids, masse et gravitation universelle'), ch('energie-cinetique', 'Énergie cinétique, potentielle et sécurité routière'), ch('puissance-electrique', 'Puissance et énergie électriques (P = U × I)')],
            '2nde': [ch('optique-refraction', 'Réfraction, lentilles minces et spectres lumineux'), ch('mecanique-newton', 'Principe d\'inertie et vecteurs vitesse'), ch('ondes-sonores', 'Signaux périodiques, fréquence et ondes sonores'), ch('electricite-capteurs', 'Loi des mailles, loi des nœuds et capteurs')],
            '1ere': [ch('forces-travail', 'Lois de Newton, travail et énergie mécanique'), ch('champs-ondes', 'Champs électrostatique/gravitationnel et ondes mécaniques'), ch('optique-image', 'Lentilles convergentes, grandissement et couleur'), ch('circuits-puissance', 'Modèle de Thévenin, puissance et rendement')],
            terminale: [ch('mecanique-tle', 'Cinématique, 2e loi de Newton et satellites (Kepler)'), ch('ondes-diffraction', 'Diffraction, interférences et effet Doppler'), ch('thermodynamique', 'Premier principe de la thermodynamique et transferts'), ch('rc-nucleaire', 'Dipôle RC, radioactivité et mécanique quantique')],
            bts1: [ch('electronique-signaux', 'Signaux périodiques, valeurs efficace/moyenne et décibels'), ch('optique-fibre', 'Optique guidée, fibre optique et atténuation'), ch('electromagnetisme-bts', 'Ondes électromagnétiques, propagation et antennes')],
            bts2: [ch('modulation-telecom', 'Modulations analogiques/numériques et filtrage'), ch('bilan-liaison', 'Bilan de liaison, rapport signal/bruit (SNR) et Shannon'), ch('conversion-energie-bts', 'Conversion d\'énergie, thermique et systèmes embarqués')],
        }),
        chimie: Object.freeze({
            '6eme': [ch('melanges-separation', 'Mélanges homogènes/hétérogènes et séparation'), ch('dissolution-eau', 'Dissolution, solubilité et cycle de l\'eau')],
            '5eme': [ch('changements-etat-masse', 'Conservation de la masse lors d\'un changement d\'état'), ch('eau-solvant', 'L\'eau solvant, tests de reconnaissance et acidité simple')],
            '4eme': [ch('atomes-molecules', 'Atomes, molécules et formules chimiques'), ch('combustions', 'Combustions, conservation des atomes et équations')],
            '3eme': [ch('structure-atome-ions', 'Structure de l\'atome, ions et tableau périodique'), ch('ph-acides-bases', 'Échelle de pH, solutions acides/basiques et neutralisation')],
            '2nde': [ch('corps-purs-solutions', 'Concentration en masse, dilution et dosage par étalonnage'), ch('configuration-electronique', 'Cortège électronique, stabilité et liaisons chimiques'), ch('transformations-chimiques', 'Quantité de matière (mole), stœchiométrie et synthèses')],
            '1ere': [ch('quantite-matiere-avancement', 'Tableau d\'avancement et réactif limitant'), ch('oxydoreduction-titrage', 'Oxydoréduction et titrage colorimétrique'), ch('chimie-organique-1ere', 'Groupes caractéristiques, spectroscopie IR et synthèses')],
            terminale: [ch('acides-bases-pka', 'Acides/bases de Brønsted, pH, pKa et titrages pH-métriques'), ch('cinetique-equilibre', 'Cinétique chimique, quotient de réaction et piles'), ch('synthese-organique-tle', 'Stratégie de synthèse organique, rendement et catalyse')],
        }),
        techno: Object.freeze({
            '6eme': [ch('objets-fonctions', 'Fonctions d\'usage, d\'estime et solutions techniques'), ch('materiaux-familles', 'Familles de matériaux et recyclage'), ch('energies-chaines', 'Chaînes d\'énergie simples et mouvements')],
            '5eme': [ch('architecture-habitat-5e', 'Ouvrages, structures et contraintes mécaniques'), ch('materiaux-energie-5e', 'Chaîne d\'énergie, matériaux et écoconception'), ch('capteurs-algo-5e', 'Capteurs, actionneurs et premiers algorithmes (Scratch)')],
            '4eme': [ch('chaine-info-4e', 'Chaîne d\'information, capteurs et traitement logique'), ch('cao-modelisation-4e', 'Modélisation 3D, CAO et conception technique'), ch('systemes-automatises', 'Programmation conditionnelle et systèmes automatisés')],
            '3eme': [ch('prototypage-fab', 'Cahier des charges, impression 3D et cycle de vie (ACV)'), ch('systemes-pilotes-3e', 'Chaînes d\'énergie et d\'information des systèmes pilotés'), ch('algorithmique-brevet', 'Algorithmes, boucles et variables (préparation Brevet)')],
        }),
        arts: Object.freeze({
            college: [ch('couleurs-composition', 'Couleurs primaires, contrastes et composition'), ch('perspective-architecture', 'Perspective, volumes et architecture'), ch('mouvements-art', 'Grands mouvements artistiques et œuvres clés'), ch('musique-rythme', 'Rythmes, familles d\'instruments et écoute musicale')],
            lycee: [ch('histoire-art-moderne', 'Histoire de l\'art de la Renaissance à l\'art contemporain'), ch('analyse-oeuvre', 'Analyse plastique, cadrage, lumière et esthétique'), ch('arts-appliques-design', 'Arts appliqués, culture visuelle et patrimoine'), ch('musicologie-culture', 'Formes musicales, harmonie et culture sonore')],
        }),
        philo: Object.freeze({
            terminale: [ch('conscience-inconscient', 'La conscience, l\'inconscient et le sujet'), ch('liberte-devoir', 'La liberté, le devoir moral et le bonheur'), ch('verite-raison', 'La vérité, la raison, la science et le langage'), ch('etat-justice', 'L\'État, la justice, le travail et la technique'), ch('art-nature-temps', 'L\'art, la nature, la culture et le temps')],
        }),
        nsi: Object.freeze({
            '1ere': [ch('representation-donnees', 'Binaire, hexadécimal, UTF-8 et flottants'), ch('python-structures', 'Python : types, listes, dictionnaires et fonctions'), ch('web-http-ihm', 'Web (HTML/CSS/HTTP) et architecture de von Neumann'), ch('algo-tri-glouton', 'Tris, dichotomie, k-NN et algorithmes gloutons')],
            terminale: [ch('poo-recursivite', 'Programmation orientée objet et récursivité'), ch('arbres-graphes', 'Structures linéaires, arbres binaires et graphes'), ch('sql-bdd', 'Modèle relationnel et requêtes SQL'), ch('os-reseaux-secu', 'Processus, routage, cryptographie et calculabilité')],
            bts: [ch('algo-structures-bts', 'Algorithmique avancée, complexité et structures de données'), ch('dev-architecture-bts', 'Architecture logicielle, API et qualité de code'), ch('systemes-scripts-bts', 'Scripts système, automatisation et réseaux')],
        }),
        ses: Object.freeze({
            '2nde': [ch('production-richesse', 'Création de richesses, PIB et entreprise'), ch('marche-prix-2nde', 'Formation des prix sur un marché (offre/demande)'), ch('socialisation', 'Socialisation primaire/secondaire et liens sociaux'), ch('vie-politique', 'Organisation de la vie politique et vote')],
            '1ere': [ch('marches-defaillances', 'Concurrence imparfaite et défaillances de marché'), ch('monnaie-financement', 'Financement de l\'économie et création monétaire'), ch('deviance-reseaux', 'Contrôle social, déviance et opinion publique'), ch('assurance-protection', 'Gestion des risques et protection sociale')],
            terminale: [ch('croissance-commerce', 'Croissance économique, progrès technique et commerce international'), ch('chomage-politiques', 'Chômage, inflation et politiques économiques européennes'), ch('stratification-mobilite', 'Structure sociale, inégalités et mobilité sociale'), ch('action-publique-climat', 'Justice sociale, engagement politique et environnement')],
        }),
        hggsp: Object.freeze({
            '1ere': [ch('democratie', 'Comprendre un régime politique : la démocratie'), ch('puissances-monde', 'Analyser les dynamiques des puissances internationales'), ch('frontieres', 'Étudier les divisions politiques du monde : les frontières'), ch('sinformer', 'S\'informer : un regard critique sur les sources'), ch('etats-religions', 'Analyser les relations entre États et religions')],
            terminale: [ch('nouveaux-espaces', 'De nouveaux espaces de conquête (espace et océans)'), ch('guerre-paix', 'Faire la guerre, faire la paix : formes de conflits'), ch('histoire-memoires', 'Histoire et mémoires des conflits'), ch('patrimoine-environnement', 'Patrimoine, environnement et enjeux de la connaissance')],
        }),
        si: Object.freeze({
            lycee: [ch('sysml-ingenierie', 'Ingénierie système et diagrammes SysML'), ch('chaine-energie', 'Chaîne d\'énergie, puissance et rendement'), ch('mecanique-liaisons', 'Liaisons mécaniques, statique et cinématique'), ch('asservissement-info', 'Chaîne d\'information, capteurs et asservissements')],
        }),
        msgn: Object.freeze({
            lycee: [ch('organisations-finalites', 'Types d\'organisations, finalités et parties prenantes'), ch('diagnostic-strategie', 'Diagnostic SWOT/PESTEL et options stratégiques'), ch('creation-valeur', 'Valeur ajoutée, performance et pilotage financier'), ch('numerique-si', 'Système d\'information, transformation numérique et organisation')],
            bts: [ch('management-projets', 'Gouvernance, conduite du changement et gestion de projet'), ch('pilotage-performance', 'Tableaux de bord, KPI et contrôle de gestion'), ch('strategie-entreprise', 'Stratégie concurrentielle, RSE et innovation')],
        }),
        droit_eco: Object.freeze({
            lycee: [ch('contrats-responsabilite', 'Formation des contrats et responsabilité civile'), ch('droit-travail', 'Contrat de travail (CDI/CDD), droits et prud\'hommes'), ch('marche-etat-eco', 'Agents économiques, marché, inflation et rôle de l\'État'), ch('justice-rgpd', 'Organisation judiciaire, propriété intellectuelle et RGPD')],
            bts: [ch('cejm-cadre-juridique', 'CEJM : statut juridique de l\'entreprise et contrats d\'affaires'), ch('cejm-numerique-rgpd', 'Droit du numérique, cybersécurité juridique et RGPD'), ch('cejm-macro-politiques', 'Politiques monétaire/budgétaire, BCE et concurrence')],
        }),
        mercatique: Object.freeze({
            lycee: [ch('etude-marche-scp', 'Étude de marché, segmentation, ciblage et positionnement'), ch('marketing-mix-4p', 'Plan de marchéage : Produit, Prix, Distribution, Communication'), ch('comportement-client', 'Parcours client, marque et fidélisation')],
            bts: [ch('marketing-omnicanal', 'Stratégie omnicanale, CRM et marketing digital'), ch('pricing-rentabilite', 'Élasticité-prix, marges et rentabilité commerciale'), ch('brand-data', 'Analyse de données marketing et expérience client')],
        }),
        i2d: Object.freeze({
            lycee: [ch('ecoconception-acv', 'Éco-conception, ACV et économie circulaire'), ch('materiaux-rdm', 'Choix des matériaux et résistance des matériaux (RDM)'), ch('energie-thermique', 'Flux énergétiques, thermique et énergies renouvelables'), ch('structures-innovation', 'Conception de produits innovants et prototypage')],
        }),
        sin: Object.freeze({
            lycee: [ch('codage-boole', 'Codage binaire/hexadécimal et logique booléenne'), ch('acquisition-can', 'Échantillonnage (Shannon), CAN et conditionnement de signal'), ch('bus-embarques', 'Liaisons série, I2C, SPI, PWM et microcontrôleurs'), ch('iot-transmission', 'Transmission sans fil, IoT et protocoles embarqués')],
            bts: [ch('traitement-signal-num', 'Traitement numérique du signal et filtrage'), ch('temps-reel-iot', 'Systèmes embarqués temps réel, LoRaWAN et MQTT'), ch('protocoles-industriels', 'Bus de terrain industriels (CAN, Modbus) et télémétrie')],
        }),
        cybersecurite: Object.freeze({
            lycee: [ch('triade-cia-menaces', 'Triade CIA, menaces (phishing, ransomware, DDoS) et hygiène'), ch('crypto-bases', 'Chiffrement symétrique/asymétrique, hachage et certificats'), ch('securite-web-owasp', 'Vulnérabilités Web (SQLi, XSS, CSRF) et bonnes pratiques'), ch('rgpd-anssi', 'RGPD, gestion des accès, pare-feu et sauvegardes')],
            bts: [ch('audit-durcissement', 'Durcissement systèmes, IAM, PAM et gestion des vulnérabilités'), ch('soc-detection', 'SIEM, IDS/IPS, analyse de logs et réponse à incident'), ch('crypto-pki-tls', 'PKI, TLS 1.3, VPN IPsec/WireGuard et Zero Trust'), ch('conformite-ebios', 'Analyse de risques (EBIOS RM), ISO 27001 et directives NIS2')],
        }),
        reseaux: Object.freeze({
            lycee: [ch('modele-osi-tcpip', 'Modèles OSI et TCP/IP, encapsulation et ports'), ch('adressage-ip-cidr', 'Adressage IPv4/IPv6, masques CIDR et sous-réseaux'), ch('commutation-routage', 'Commutation Ethernet (VLAN) et routage IP'), ch('services-linux', 'DNS, DHCP, HTTP/SSH et bases d\'administration Linux')],
            bts: [ch('routage-avance-vlan', 'Routage dynamique (OSPF/BGP), VLAN 802.1Q et NAT/PAT'), ch('admin-systemes-ad', 'Administration Linux/Windows Server, Active Directory et GPO'), ch('virtualisation-cloud', 'Virtualisation, conteneurs Docker et haute disponibilité'), ch('diagnostic-supervision', 'Analyse de trames (Wireshark), SNMP et supervision réseau')],
        }),
        electronique: Object.freeze({
            lycee: [ch('lois-circuits', 'Loi d\'Ohm, lois de Kirchhoff, pont diviseur et Thévenin'), ch('composants-actifs', 'Diodes, LED, transistors bipolaires/MOSFET et AOP'), ch('filtres-rc', 'Circuits RC, filtres passe-bas/passe-haut et alimentation'), ch('pcb-embarque', 'Schéma électronique, PCB, capteurs et microcontrôleurs')],
            bts: [ch('electronique-puissance', 'Hacheurs, onduleurs, alimentation à découpage et CEM'), ch('instrumentation-mesure', 'Oscilloscope, analyse spectrale et chaîne d\'acquisition'), ch('fpga-mcu', 'Architecture microcontrôleurs, interruptions et bus embarqués')],
        }),
        stss: Object.freeze({
            lycee: [ch('sante-publique', 'Déterminants de santé, indicateurs et épidémiologie'), ch('protection-sociale', 'Sécurité sociale, assurance maladie et solidarité'), ch('politiques-sanitaires', 'Politiques de santé publique, prévention et ARS'), ch('action-sociale', 'Inclusion, handicap, perte d\'autonomie et travail social')],
        }),
        biotech: Object.freeze({
            lycee: [ch('microbiologie-asepsie', 'Microbiologie, milieux de culture, coloration de Gram et asepsie'), ch('biochimie-enzymes', 'Glucides, lipides, protéines, enzymologie et dosages'), ch('biologie-moleculaire', 'Extraction ADN, PCR, électrophorèse et biotechnologies'), ch('metrologie-labo', 'Spectrophotométrie (Beer-Lambert), dilutions et sécurité labo')],
        }),
        design: Object.freeze({
            lycee: [ch('demarche-design', 'Démarche de projet, ergonomie et design produit'), ch('graphisme-typo', 'Typographie, identité visuelle, grille et couleurs'), ch('design-espace', 'Design d\'espace, maquette, lumière et matériaux'), ch('histoire-design', 'Histoire du design (Bauhaus, modernisme, écodesign)')],
        }),
        hotellerie: Object.freeze({
            lycee: [ch('hygiene-haccp', 'Sécurité alimentaire, méthode HACCP et chaîne du froid'), ch('sciences-culinaires', 'Cuissons, émulsions, réaction de Maillard et nutrition'), ch('service-oenologie', 'Arts de la table, commercialisation, sommellerie et accueil'), ch('hebergement-yield', 'Gestion hôtelière, RevPAR, yield management et qualité')],
        }),
        agronomie: Object.freeze({
            lycee: [ch('pedologie-sols', 'Composition des sols, complexe argilo-humique et fertilité'), ch('agroecologie', 'Agroécologie, rotations culturales et lutte biologique'), ch('eau-biodiversite', 'Cycle de l\'eau, irrigation durable et biodiversité'), ch('territoires-filieres', 'Filières agricoles, alimentation durable et aménagement')],
        }),
        spectacle: Object.freeze({
            lycee: [ch('dramaturgie-theatre', 'Histoire du théâtre, dramaturgie et mise en scène'), ch('musicologie-scene', 'Histoire de la musique, formes et analyse sonore'), ch('choregraphie-corps', 'Histoire de la danse, espace scénique et mouvement'), ch('scenographie-prod', 'Scénographie, éclairage, son et économie du spectacle')],
        }),
        hlp: Object.freeze({
            '1ere': [ch('pouvoirs-parole', 'Les pouvoirs de la parole (art, autorité, séduction)'), ch('representations-monde', 'Les représentations du monde (Renaissance, découvertes, pluralité)')],
            terminale: [ch('recherche-soi', 'La recherche de soi (éducation, sensibilité, métamorphoses)'), ch('humanite-question', 'L\'Humanité en question (violence, histoire, création et futur)')],
        }),
        dev_bdd: Object.freeze({
            lycee: [ch('sql-requetes', 'SQL : SELECT, JOIN, GROUP BY et contraintes d\'intégrité'), ch('modelisation-merise', 'Modélisation MCD/MLD (Merise) et diagrammes UML'), ch('poo-git', 'Programmation orientée objet, Git et tests unitaires'), ch('web-api-rest', 'Architecture client-serveur, HTTP et API REST/JSON')],
            bts: [ch('sql-avance-norm', 'Normalisation (1FN-3FN), transactions ACID, index et vues'), ch('architecture-mvc-api', 'MVC, API REST sécurisées, ORM et patrons de conception'), ch('devops-tests-secu', 'Tests automatisés, CI/CD, OWASP et qualité logicielle')],
        }),
        commerce: Object.freeze({
            lycee: [ch('relation-client', 'Accueil, découverte des besoins, argumentation et objections'), ch('merchandising', 'Implantation rayon, zone chaude/froide et indices de sensibilité'), ch('fidelisation', 'CRM, fidélisation omnicanale et satisfaction client'), ch('pilotage-uc', 'Chiffre d\'affaires, panier moyen, taux de transformation et marge')],
            bts: [ch('negociation-omnicanale', 'Négociation commerciale avancée et e-commerce'), ch('animation-equipe-uc', 'Animation commerciale, KPI magasin et management d\'équipe'), ch('gestion-commerciale-bts', 'Prévision des ventes, stocks et rentabilité d\'unité commerciale')],
        }),
        comptabilite: Object.freeze({
            lycee: [ch('pcg-partie-double', 'Plan Comptable Général, débit/crédit et partie double'), ch('tva-facturation', 'Facturation, réductions commerciales et mécanisme de la TVA'), ch('bilan-resultat', 'Bilan comptable, compte de résultat et SIG'), ch('amortissements-tresorerie', 'Amortissements, provisions et analyse de la trésorerie')],
            bts: [ch('fiscalite-is-tva', 'Fiscalité des entreprises (TVA, IS, BIC) et liasse fiscale'), ch('analyse-financiere', 'Bilan fonctionnel (FRNG, BFR, TN), CAF et ratios financiers'), ch('controle-gestion', 'Coûts complets, coûts partiels, seuil de rentabilité et budgets')],
        }),
        electrotech: Object.freeze({
            lycee: [ch('nfc15100-securite', 'Norme NF C 15-100, protections (disjoncteur, DDR 30 mA)'), ch('habilitation-slt', 'Habilitation électrique (B1V/BR/BC) et régimes de neutre (TT/TN/IT)'), ch('triphase-puissances', 'Réseaux triphasés, puissance active/réactive et facteur cos φ'), ch('machines-moteurs', 'Moteurs asynchrones, variateurs de vitesse et automatismes')],
        }),
        biopathologie: Object.freeze({
            lycee: [ch('terminologie-medicale', 'Terminologie médicale (préfixes, racines, suffixes)'), ch('appareils-cardio-resp', 'Appareils cardiovasculaire, respiratoire et pathologies'), ch('digestion-rein-immuno', 'Appareils digestif, rénal, immunitaire et homéostasie'), ch('imagerie-soins', 'Imagerie médicale (IRM, scanner, échographie) et démarche de soins')],
        }),
        spcl: Object.freeze({
            lycee: [ch('titrages-labo', 'Titrages pH-métriques, conductimétriques et redox'), ch('separation-chromato', 'Chromatographie (CCM, CPG, HPLC), distillation et extraction'), ch('synthese-organique', 'Montage à reflux, recristallisation, rendement et pureté'), ch('optique-metrologie', 'Optique instrumentale, incertitudes et métrologie')],
        }),
        rh_comm: Object.freeze({
            lycee: [ch('recrutement-gepp', 'Recrutement, intégration, formation et GEPP'), ch('motivation-qvct', 'Motivation au travail, rémunération et QVCT'), ch('dialogue-social', 'Représentation du personnel (CSE) et droit syndical'), ch('communication-interne', 'Communication interne, externe et gestion de crise')],
            bts: [ch('paie-social', 'Bulletin de paie, cotisations sociales et congés'), ch('management-equipes-rh', 'Conduite d\'entretien, délégation et gestion des conflits'), ch('marque-employeur', 'Marque employeur, SIRH et communication digitale')],
        }),
        architecture_habitat: Object.freeze({
            lycee: [ch('thermique-re2020', 'Thermique du bâtiment, résistance R et réglementation RE2020'), ch('structures-materiaux', 'Structures béton armé/bois/métal et descentes de charges'), ch('bioclimatique-confort', 'Architecture bioclimatique, acoustique et éclairage naturel'), ch('bim-plans', 'Maquette numérique BIM, plans architecturaux et normes PMR')],
        }),
        llce: Object.freeze({
            lycee: [ch('litterature-vo', 'Œuvres majeures et genres littéraires en langue étrangère'), ch('civilisation-histoire', 'Repères historiques, politiques et sociétaux'), ch('arts-cinema-vo', 'Arts visuels, cinéma et mouvements culturels'), ch('analyse-stylistique', 'Analyse narratologique, stylistique et traduction')],
        }),
        pse: Object.freeze({
            lycee: [ch('sst-secourisme', 'Sauveteur Secouriste du Travail (SST) : protéger, examiner, alerter, secourir'), ch('risques-duerp', 'Approche par le risque, DUERP, EPC/EPI et TMS'), ch('sante-sommeil-addictions', 'Sommeil, rythme biologique, nutrition et prévention santé'), ch('environnement-droit', 'Gestion des déchets, empreinte carbone, AT/MP et droit de retrait')],
        }),
        snt: Object.freeze({
            '2nde': [ch('snt-internet', 'Internet : protocoles TCP/IP, adresses et DNS'), ch('snt-web', 'Le Web : HTML, CSS, URL et moteurs de recherche'), ch('snt-reseaux-sociaux', 'Réseaux sociaux : graphes, modèle économique et e-réputation'), ch('snt-donnees', 'Données structurées, métadonnées et cloud'), ch('snt-localisation', 'Localisation, cartographie et GPS'), ch('snt-objets-connectes', 'Informatique embarquée et objets connectés'), ch('snt-photo', 'La photographie numérique (pixels, capteurs, EXIF)')],
        }),
        ens_sci: Object.freeze({
            '1ere': [ch('es-atomes-elements', 'Une longue histoire de la matière'), ch('es-vivant-cellule', 'Le vivant et son évolution'), ch('es-soleil-energie', 'Le Soleil, notre source d\'énergie'), ch('es-terre-forme', 'La Terre, un astre singulier'), ch('es-son-musique', 'Son et musique, porteurs d\'information'), ch('es-maths-automatismes', 'Mathématiques spécifiques : automatismes, proportions et évolutions (épreuve anticipée)')],
            terminale: [ch('es-climat', 'Science, climat et société'), ch('es-transition-energetique', 'Le futur des énergies'), ch('es-biodiversite', 'Une histoire du vivant et biodiversité'), ch('es-ia-donnees', 'Intelligence artificielle et traitement des données')],
        }),
        eps: Object.freeze({
            college: [ch('eps-echauffement-sante', 'Échauffement, effort et santé'), ch('eps-regles-sports-co', 'Règles des sports collectifs et rôle d\'arbitre'), ch('eps-athletisme', 'Athlétisme : courses, sauts et lancers'), ch('eps-savoir-nager', 'Savoir nager et sécurité aquatique'), ch('eps-gym-danse', 'Activités artistiques et gymniques')],
            lycee: [ch('eps-entrainement', 'Planifier son entraînement (fréquence cardiaque, VMA)'), ch('eps-sports-co-tactique', 'Sports collectifs : règles, tactique et arbitrage'), ch('eps-sante-hygiene', 'Santé, sommeil, nutrition et prévention des blessures'), ch('eps-olympisme', 'Valeurs de l\'olympisme et éthique sportive')],
        }),
        lca: Object.freeze({
            college: [ch('lca-alphabet-grec', 'Alphabet grec et premiers mots'), ch('lca-mythologie', 'Mythologie gréco-romaine : dieux et héros'), ch('lca-etymologie', 'Étymologie : racines latines et grecques du français'), ch('lca-rome-vie', 'Vie quotidienne à Rome et en Grèce'), ch('lca-declinaisons', 'Bases de la langue latine : cas et déclinaisons')],
            lycee: [ch('lca-epopee', 'L\'épopée : Homère et Virgile'), ch('lca-cite-politique', 'La cité, la politique et la rhétorique (Cicéron, Démosthène)'), ch('lca-theatre-antique', 'Théâtre antique : tragédie et comédie'), ch('lca-philo-antique', 'Philosophies antiques : stoïcisme et épicurisme'), ch('lca-traduction', 'Traduction et réception de l\'Antiquité')],
        }),
    });

    /* =========================================================================
       5. API DE REQUÊTE & VALIDATION DE COHÉRENCE
       ========================================================================= */

    function getLevel(niveauId) {
        return LEVEL_MAP.get(normalizeNiveau(niveauId)) || null;
    }

    function getFiliere(filiereId, niveauId) {
        const normId = normalizeFiliereId(filiereId, niveauId);
        return FILIERE_MAP.get(normId) || null;
    }

    function getSubject(subjectId) {
        return SUBJECT_MAP.get(String(subjectId || '').toLowerCase().trim()) || null;
    }

    function isFiliereApplicable(niveauId) {
        return bandForNiveau(niveauId) === 'lycee';
    }

    function isFiliereAllowedForNiveau(filiereOrId, niveauId) {
        if (!isFiliereApplicable(niveauId)) return false;
        const normNiv = normalizeNiveau(niveauId);
        const fil = (filiereOrId && typeof filiereOrId === 'object')
            ? filiereOrId
            : getFiliere(filiereOrId, normNiv);
        if (!fil) return false;
        return Array.isArray(fil.allowedNiveaux) && fil.allowedNiveaux.includes(normNiv);
    }

    /**
     * Évalue si une matière du référentiel est autorisée pour le couple `(niveauId, filiereId)`,
     * en appliquant les exclusions fines `excludedPairs` (ex. Français en Terminale G/T).
     */
    function isSubjectAllowed(subjectOrId, niveauId, filiereId) {
        const sub = (subjectOrId && typeof subjectOrId === 'object')
            ? subjectOrId
            : getSubject(subjectOrId);
        if (!sub || sub.enabled === false) return false;

        const normNiv = normalizeNiveau(niveauId);
        const rule = SUBJECT_DEFAULT_RULES[sub.id];
        const allowedNiv = (Array.isArray(sub.allowedNiveaux) && sub.allowedNiveaux.length > 0)
            ? sub.allowedNiveaux
            : (rule ? rule.allowedNiveaux : ALL_NIVEAUX);
        if (!allowedNiv.includes(normNiv)) return false;

        if (!isFiliereApplicable(normNiv)) return true;

        const normFil = normalizeFiliereId(filiereId || 'generale', normNiv);
        const allowedFil = (Array.isArray(sub.allowedFilieres) && sub.allowedFilieres.length > 0)
            ? sub.allowedFilieres
            : (rule ? rule.allowedFilieres : ['all']);
        if (!allowedFil.includes('all') && !allowedFil.includes(normFil)) return false;

        const excluded = sub.excludedPairs || (rule && rule.excludedPairs);
        if (excluded && Array.isArray(excluded[normNiv]) && excluded[normNiv].includes(normFil)) {
            return false;
        }
        return true;
    }

    /**
     * Retourne la liste des chapitres officiels du programme pour `(subjectId, niveauId)`.
     */
    function getProgramChapters(subjectId, niveauId) {
        const sid = String(subjectId || '').toLowerCase().trim();
        const prog = PROGRAMS[sid];
        if (!prog) return [];
        const normNiv = normalizeNiveau(niveauId);
        if (Array.isArray(prog[normNiv])) return prog[normNiv].slice();
        const cyc = cycleForNiveau(normNiv);
        if (Array.isArray(prog[cyc])) return prog[cyc].slice();
        const band = bandForNiveau(normNiv);
        if (Array.isArray(prog[band])) return prog[band].slice();
        if (Array.isArray(prog.default)) return prog.default.slice();
        const firstKey = Object.keys(prog)[0];
        return firstKey && Array.isArray(prog[firstKey]) ? prog[firstKey].slice() : [];
    }

    /**
     * Valide la cohérence interne complète du référentiel (niveaux, filières, matières,
     * spécialités, exclusions, passerelles et programmes/chapitres).
     *
     * @returns {{ok: boolean, errors: string[], warnings: string[], stats: Object}}
     */
    function validateCurriculum(customFilieres, customSubjects) {
        const errors = [];
        const warnings = [];
        const levelIds = new Set(LEVELS.map(l => l.id));
        const filList = Array.isArray(customFilieres) && customFilieres.length > 0 ? customFilieres : FILIERES;
        const subList = Array.isArray(customSubjects) && customSubjects.length > 0 ? customSubjects : SUBJECTS;
        const filIds = new Set(filList.map(f => f.id));

        // 1. Vérifier les filières
        for (const f of filList) {
            if (!Array.isArray(f.allowedNiveaux) || f.allowedNiveaux.length === 0) {
                errors.push(`Filière "${f.id}" sans niveaux autorisés.`);
                continue;
            }
            for (const n of f.allowedNiveaux) {
                if (!levelIds.has(n)) errors.push(`Filière "${f.id}" référence un niveau inconnu "${n}".`);
                if (!customFilieres && cycleForNiveau(n) === 'college') errors.push(`Filière "${f.id}" autorisée à tort au collège ("${n}").`);
            }
        }

        // 2. Vérifier les matières
        for (const s of subList) {
            const nivs = Array.isArray(s.allowedNiveaux) ? s.allowedNiveaux : [];
            const fils = Array.isArray(s.allowedFilieres) ? s.allowedFilieres : ['all'];
            const specs = Array.isArray(s.specialtyFilieres) ? s.specialtyFilieres : [];

            if (nivs.length === 0) errors.push(`Matière "${s.id}" sans niveaux autorisés.`);
            for (const n of nivs) {
                if (!levelIds.has(n)) errors.push(`Matière "${s.id}" référence un niveau inconnu "${n}".`);
                if (s.band === 'college' && bandForNiveau(n) !== 'college') {
                    errors.push(`Matière collège "${s.id}" autorisée sur niveau non-collège "${n}".`);
                }
                if (s.band === 'lycee' && bandForNiveau(n) !== 'lycee') {
                    errors.push(`Matière lycée/BTS "${s.id}" autorisée sur niveau collège "${n}".`);
                }
            }
            if (!fils.includes('all')) {
                for (const fid of fils) {
                    if (!filIds.has(fid)) errors.push(`Matière "${s.id}" référence une filière inconnue "${fid}".`);
                }
            }
            for (const sp of specs) {
                if (!filIds.has(sp)) errors.push(`Matière "${s.id}" référence une spécialité inconnue "${sp}".`);
                if (!fils.includes('all') && !fils.includes(sp)) {
                    errors.push(`Matière "${s.id}" déclare "${sp}" en spécialité sans l'autoriser dans allowedFilieres.`);
                }
            }

            // Vérifier la couverture des programmes/chapitres pour chaque niveau autorisé
            if (SUBJECT_MAP.has(s.id)) {
                for (const n of nivs) {
                    const chaps = getProgramChapters(s.id, n);
                    if (chaps.length === 0) {
                        errors.push(`Matière "${s.id}" (${n}) sans chapitres de programme dans Curriculum.PROGRAMS.`);
                    }
                }
            }

            // Vérifier qu'au moins un niveau autorisé est compatible avec les filières autorisées
            if (nivs.length > 0 && !fils.includes('all')) {
                for (const fid of fils) {
                    const fObj = filList.find(x => x.id === fid);
                    if (fObj && !nivs.some(n => fObj.allowedNiveaux.includes(n))) {
                        errors.push(`Matière "${s.id}" autorise la filière "${fid}" mais aucun niveau commun n'existe.`);
                    }
                }
            }
        }

        // 3. Vérifier que chaque couple (filière, niveau) a un nombre raisonnable de matières (≥ 5)
        for (const f of filList) {
            for (const n of f.allowedNiveaux || []) {
                const count = subList.filter(s => isSubjectAllowed(s, n, f.id)).length;
                if (count < 5) {
                    warnings.push(`Couple (${f.id}, ${n}) n'a que ${count} matières actives.`);
                }
            }
        }

        // 4. Vérifier les passerelles
        for (const [niv, map] of Object.entries(FILIERE_BRIDGES)) {
            if (!levelIds.has(niv)) errors.push(`Passerelle pour niveau inconnu "${niv}".`);
            for (const [fromFil, toFil] of Object.entries(map)) {
                if (!filIds.has(toFil)) errors.push(`Passerelle (${niv}) ${fromFil} → "${toFil}" cible une filière inconnue.`);
            }
        }

        return {
            ok: errors.length === 0,
            errors,
            warnings,
            stats: {
                levels: LEVELS.length,
                filieres: filList.length,
                subjects: subList.length,
                programs: Object.keys(PROGRAMS).length,
            },
        };
    }

    return Object.freeze({
        ALL_NIVEAUX,
        COLLEGE_ONLY,
        COLLEGE_LYCEE,
        COLLEGE_5EME_3EME,
        FROM_5EME_TO_BTS,
        FROM_5EME_TO_TLE,
        LYCEE_ONLY,
        LYCEE_1ERE_TLE,
        LYCEE_BTS,
        LYCEE_1ERE_BTS,
        BTS_ONLY,
        GENERALE_TECHNO_FILIERES,
        BAC_PRO_FILIERES,
        BTS_FILIERES,
        LEVELS,
        FILIERES,
        FILIERE_BRIDGES,
        SUBJECTS,
        SUBJECT_DEFAULT_RULES,
        PROGRAMS,
        normalizeNiveau,
        cycleForNiveau,
        bandForNiveau,
        normalizeFiliereId,
        getLevel,
        getFiliere,
        getSubject,
        isFiliereApplicable,
        isFiliereAllowedForNiveau,
        isSubjectAllowed,
        getProgramChapters,
        validateCurriculum,
    });
});
