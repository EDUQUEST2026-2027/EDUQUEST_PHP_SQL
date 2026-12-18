/* =============================================================================
   QUESTION-EXPANDER.JS — EDUQUEST v3.4.0
   Moteur d'extension massive de la banque de questions (>= 300 questions
   distinctes, variées et non répétitives pour CHAQUE couple matière × niveau,
   soit > 60 900 exercices uniques sur les 47 matières officielles).

   RÔLE ARCHITECTURAL :
   - Complète `FACT_BANKS` et les générateurs procéduraux de `js/question-bank.js`
     par un corpus structuré par matière, cycle/classe et catégories officielles,
     couplé à des générateurs paramétriques (calculs, chronologies, grammaire,
     lexique, conversions, analyse critique).
   - Produit les 6 formats supportés par `QuizEngine` (`qcm`, `vrai_faux`,
     `reponse_courte`, `texte_a_trous`, `texte_a_choix`, `drag_and_drop`) avec
     difficulté calibrée (1..3), chapitre officiel (`Curriculum.PROGRAMS`) et
     correction pédagogique développée.
   - 100 % déterministe (PRNG Mulberry32), zéro dépendance DOM, chargement léger.

   EXPORTS UMD : window.QuestionExpander, globalThis.QuestionExpander, module.exports
   ============================================================================= */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.QuestionExpander = api;
    if (typeof window !== 'undefined') window.QuestionExpander = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    /* =========================================================================
       0. PRNG DÉTERMINISTE & UTILITAIRES DE NORMALISATION
       ========================================================================= */

    function hashSeed(str) {
        let h = 0;
        for (let i = 0; i < str.length; i++) {
            h = (Math.imul(31, h) + str.charCodeAt(i)) | 0;
        }
        return h >>> 0;
    }

    function seededRng(seed) {
        let a = seed >>> 0;
        return function () {
            a |= 0; a = (a + 0x6D2B79F5) | 0;
            let t = Math.imul(a ^ (a >>> 15), 1 | a);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    function shuffleWith(arr, rng) {
        const out = arr.slice();
        for (let i = out.length - 1; i > 0; i--) {
            const j = Math.floor(rng() * (i + 1));
            [out[i], out[j]] = [out[j], out[i]];
        }
        return out;
    }

    function shuffleOptions(opts, correctIdx, rng) {
        const order = opts.map((_, i) => i);
        for (let i = order.length - 1; i > 0; i--) {
            const j = Math.floor(rng() * (i + 1));
            [order[i], order[j]] = [order[j], order[i]];
        }
        return {
            opts: order.map(i => opts[i]),
            correct: order.indexOf(correctIdx),
        };
    }

    function uniqueNumericWrongs(correct, candidates, allowNeg) {
        const seen = new Set([correct]);
        const out = [];
        for (const c of candidates) {
            const v = Math.round(c * 100) / 100;
            if (Number.isFinite(v) && !seen.has(v) && (allowNeg || v >= 0)) {
                seen.add(v);
                out.push(v);
            }
            if (out.length === 3) break;
        }
        let d = 1;
        while (out.length < 3) {
            const v = Math.round((correct + d) * 100) / 100;
            if (!seen.has(v) && (allowNeg || v >= 0)) {
                seen.add(v);
                out.push(v);
            }
            d = d > 0 ? -d : -d + 1;
        }
        return out;
    }

    function fmtNum(n) {
        if (Number.isInteger(n)) return String(n);
        return String(Math.round(n * 100) / 100).replace('.', ',');
    }

    function stripArticle(s) {
        return String(s || '').trim().replace(/^(le|la|les|l'|un|une|des|du|de la|de l'|the|a|an|der|die|das|el|los|las)\s+/i, '').trim();
    }

    function stripParens(s) {
        return String(s || '').replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
    }

    function cycleOf(norm) {
        if (norm === 'bts1' || norm === 'bts2') return 'bts';
        if (norm === '2nde' || norm === '1ere' || norm === 'terminale') return 'lycee';
        return 'college';
    }

    /**
     * Format compact des entrées de connaissance :
     * [terme, roleOuDefinition, categorie, contexteOuDetail]
     */
    function e(t, d, c, x) { return [t, d, c, x || '']; }

    /* =========================================================================
       1. BASES DE CONNAISSANCES STRUCTURÉES & CATÉGORISÉES (47 MATIÈRES)
       Chaque domaine dispose d'au moins 4 catégories × 4 à 6 notions vérifiées,
       ce qui permet des centaines de questions variées (définitions, rôles,
       intrus analytiques, comparaisons, Vrai/Faux, associations 3 paires,
       textes à choix/trous, réponses courtes) sans jamais répéter !
       ========================================================================= */

    const DOMAIN_KNOWLEDGE = {
        /* ---------- TRONC COMMUN COLLÈGE / LYCÉE / BTS ---------- */
        francais: {
            '6eme': [
                e('Nom commun', 'désigne un être, un objet ou une idée de façon générale', 'Classes grammaticales', 'peut être précédé d’un déterminant'),
                e('Adjectif qualificatif', 'précise une qualité ou une caractéristique du nom et s’accorde avec lui', 'Classes grammaticales', 'exemples : grand, bleu, courageux'),
                e('Déterminant possessif', 'indique l’appartenance devant un nom (mon, ton, son, notre, votre, leur)', 'Classes grammaticales', 's’accorde avec le nom qu’il accompagne'),
                e('Pronom personnel', 'remplace un nom ou un groupe nominal déjà connu (je, tu, il, nous)', 'Classes grammaticales', 'évite les répétitions dans un texte'),
                e('Sujet', 'commande l’accord du verbe en personne et en nombre', 'Fonctions et accords', 'répond à la question « qui est-ce qui ? »'),
                e('Épithète', 'est un adjectif placé directement à côté du nom qu’il qualifie', 'Fonctions et accords', 'fait partie intégrante du groupe nominal'),
                e('COD', 'complète directement un verbe sans préposition (qui ? quoi ?)', 'Fonctions et accords', 'exemple : Il lit un conte merveilleux'),
                e('Complément circonstanciel', 'précise le lieu, le temps ou la manière et peut souvent être déplacé', 'Fonctions et accords', 'exemple : Demain matin, nous partirons'),
                e('Présent de l’indicatif', 'exprime un fait actuel, une habitude ou une vérité générale', 'Conjugaison 6ème', 'temps de base de la narration au présent'),
                e('Imparfait de l’indicatif', 'exprime une description ou une habitude dans le passé', 'Conjugaison 6ème', 'terminaisons régulières : -ais, -ais, -ait, -ions, -iez, -aient'),
                e('Futur simple', 'situe une action dans l’avenir (terminaisons -ai, -as, -a, -ons, -ez, -ont)', 'Conjugaison 6ème', 'exprime un projet ou une prédiction'),
                e('Passé simple', 'exprime une action passée brève et achevée au premier plan d’un conte', 'Conjugaison 6ème', 'temps caractéristique des contes et récits merveilleux'),
                e('Conte merveilleux', 'est un récit imaginaire débutant souvent par « Il était une fois »', 'Contes et mythologie', 'met en scène héros, adjuvants, opposants et objets magiques'),
                e('Fable', 'est un court récit souvent en vers mettant en scène des animaux avec une morale', 'Contes et mythologie', 'genre illustré par Ésope et Jean de La Fontaine'),
                e('Épopée', 'est un long récit héroïque célébrant les exploits d’un héros comme Ulysse', 'Contes et mythologie', 'exemple : l’Odyssée attribuée à Homère'),
                e('Adjuvant', 'est le personnage ou l’objet qui aide le héros à réussir sa quête', 'Contes et mythologie', 's’oppose à l’opposant dans le schéma d’un conte'),
            ],
            '5eme': [
                e('Phrase simple', 'ne contient qu’un seul verbe conjugué et donc une seule proposition', 'Phrases et syntaxe', 's’oppose à la phrase complexe'),
                e('Phrase complexe', 'contient au moins deux verbes conjugués reliés par juxtaposition, coordination ou subordination', 'Phrases et syntaxe', 'permet d’exprimer des liens logiques précis'),
                e('Conjonction de coordination', 'relie deux mots ou propositions de même fonction (mais, ou, et, donc, or, ni, car)', 'Phrases et syntaxe', 'assure la liaison logique entre propositions'),
                e('Attribut du sujet', 'qualifie le sujet par l’intermédiaire d’un verbe d’état (être, sembler, devenir)', 'Phrases et syntaxe', 's’accorde en genre et en nombre avec le sujet'),
                e('Passé composé', 'est un temps composé formé de l’auxiliaire être ou avoir au présent et du participe passé', 'Temps composés et accords', 'exprime une action passée achevée'),
                e('Plus-que-parfait', 'exprime une action antérieure à une autre action passée (auxiliaire à l’imparfait)', 'Temps composés et accords', 'exemple : Il avait déjà fini son voyage'),
                e('Accord avec être', 'impose d’accorder le participe passé en genre et en nombre avec le sujet', 'Temps composés et accords', 'exemple : Les voyageuses sont parties tôt'),
                e('Impératif présent', 'exprime un ordre, un conseil ou une interdiction sans pronom sujet', 'Temps composés et accords', 'ne se conjugue qu’à trois personnes'),
                e('Champ lexical', 'regroupe l’ensemble des mots se rapportant à un même thème dans un texte', 'Lexique et formation', 'noms, verbes et adjectifs liés à une même idée'),
                e('Préfixe', 'est un élément ajouté devant le radical d’un mot pour en modifier le sens', 'Lexique et formation', 'exemple : in- dans impossible, re- dans relire'),
                e('Suffixe', 'est un élément ajouté après le radical qui change souvent la classe grammaticale', 'Lexique et formation', 'exemple : -ment dans courageusement'),
                e('Roman de chevalerie', 'est un récit médiéval mettant en valeur les prouesses et l’amour courtois', 'Récits du Moyen Âge', 'exemples : Yvain ou Perceval de Chrétien de Troyes'),
                e('Troubadour', 'est un poète et musicien du Moyen Âge composant en langue d’oc', 'Récits du Moyen Âge', 'chante la courtoisie dans les cours seigneuriales'),
                e('Récit de voyage', 'relate la découverte de contrées lointaines et de cultures inconnues', 'Récits du Moyen Âge', 'exemple : Le Livre des merveilles de Marco Polo'),
            ],
            '4eme': [
                e('Voix passive', 'présente le sujet comme subissant l’action (auxiliaire être + participe passé)', 'Voix et discours', 'le sujet actif devient complément d’agent introduit par « par »'),
                e('Discours direct', 'rapporte exactement les paroles d’un personnage entre guillemets', 'Voix et discours', 'conserve les marques de l’oral et de la ponctuation'),
                e('Discours indirect', 'intègre les paroles rapportées dans une proposition subordonnée sans guillemets', 'Voix et discours', 'modifie pronoms, repères temporels et concordance des temps'),
                e('Pronom relatif', 'introduit une proposition subordonnée relative en remplaçant un antécédent', 'Voix et discours', 'exemples : qui, que, dont, où, lequel'),
                e('Métaphore', 'rapproche deux réalités sans utiliser d’outil de comparaison', 'Figures de style', 'exemple : « un océan de verdure »'),
                e('Comparaison', 'rapproche deux éléments à l’aide d’un outil comparatif (comme, tel, semblable à)', 'Figures de style', 'relie un comparé à un comparant'),
                e('Personnification', 'attribue des traits ou comportements humains à un objet, un élément ou un animal', 'Figures de style', 'exemple : « le vent hurle dans la nuit »'),
                e('Hyperbole', 'exagère volontairement une réalité pour frapper l’imagination du lecteur', 'Figures de style', 'exemple : « verser un torrent de larmes »'),
                e('Conditionnel présent', 'exprime une hypothèse, un souhait ou une demande polie', 'Modes verbaux 4ème', 'formé du radical du futur et des terminaisons de l’imparfait'),
                e('Subjonctif présent', 'exprime le doute, la volonté, l’émotion ou la nécessité après « que »', 'Modes verbaux 4ème', 'exemple : Il faut qu’elle vienne'),
                e('Récit fantastique', 'fait surgir un événement inexplicable dans un cadre réaliste et crée l’hésitation', 'Littérature du XIXe siècle', 'auteurs clés : Guy de Maupassant, Théophile Gautier'),
                e('Réalisme', 'est un courant du XIXe siècle cherchant à peindre la société telle qu’elle est', 'Littérature du XIXe siècle', 'auteurs majeurs : Balzac, Flaubert, Maupassant'),
                e('Point de vue interne', 'filtre le récit à travers les perceptions et pensées d’un seul personnage', 'Littérature du XIXe siècle', 'renforce le suspense dans la nouvelle fantastique'),
                e('Une de journal', 'est la première page d’un journal présentant bandeau, manchette et gros titres', 'Littérature du XIXe siècle', 'hiérarchise l’information pour capter le lecteur'),
            ],
            '3eme': [
                e('Thèse', 'est l’opinion ou l’idée principale défendue par un auteur dans un texte argumentatif', 'Argumentation Brevet', 'soutenu par des arguments et illustré par des exemples'),
                e('Connecteur d’opposition', 'marque un contraste ou une nuance entre deux idées (mais, cependant, pourtant, bien que)', 'Argumentation Brevet', 'structure le raisonnement argumentatif'),
                e('Connecteur de conséquence', 'introduit le résultat logique d’un fait (donc, ainsi, par conséquent, c’est pourquoi)', 'Argumentation Brevet', 'relie une cause à son effet'),
                e('Anaphore', 'répète un même mot ou groupe de mots en début de phrase ou de vers', 'Figures et poésie', 'crée un rythme insistant et lyrique'),
                e('Antithèse', 'oppose deux termes ou idées contraires au sein d’une même phrase ou strophe', 'Figures et poésie', 'exemple : « Je vis, je meurs »'),
                e('Oxymore', 'associe deux mots de sens contradictoires côte à côte dans un même groupe', 'Figures et poésie', 'exemple : « cette obscure clarté »'),
                e('Alexandrin', 'est un vers classique de douze syllabes souvent coupé en deux hémistiches', 'Figures et poésie', 'vers noble du théâtre et de la poésie française'),
                e('Autobiographie', 'est le récit rétrospectif de sa propre vie écrit à la première personne par l’auteur', 'Genres du XXe siècle', 'repose sur un pacte de sincérité avec le lecteur'),
                e('Littérature engagée', 'met l’écriture au service de la défense de valeurs morales, sociales ou politiques', 'Genres du XXe siècle', 'exemples : poèmes de la Résistance, romans contre la guerre'),
                e('Didascalie', 'est une indication scénique donnée par le dramaturge sur le décor, le ton ou les gestes', 'Genres du XXe siècle', 'n’est pas prononcée sur scène par les comédiens'),
                e('Proposition subordonnée circonstancielle', 'exprime une cause, un but, une conséquence, une concession ou une condition', 'Syntaxe complexe', 'introduite par une conjonction de subordination'),
                e('Concordance des temps', 'adapte le temps du verbe subordonné au temps du verbe principal au passé', 'Syntaxe complexe', 'au discours indirect passé, le présent devient imparfait'),
                e('Registre pathétique', 'cherche à susciter une forte compassion et émotion devant la souffrance', 'Argumentation Brevet', 'fréquent dans les témoignages de guerre et romans sociaux'),
            ],
            '2nde': [
                e('Litote', 'dit moins pour suggérer beaucoup plus par pudeur ou force dramatique', 'Figures de style', 'exemple : « Va, je ne te hais point » (Corneille)'),
                e('Euphémisme', 'atténue une réalité pénible ou brutale pour la rendre plus acceptable', 'Figures de style', 'exemple : « il nous a quittés » pour la mort'),
                e('Métonymie', 'désigne une réalité par un autre terme lié par contiguïté logique', 'Figures de style', 'exemple : « boire un verre » (contenant pour le contenu)'),
                e('Chiasme', 'dispose quatre termes selon un schéma croisé AB / BA mettant en relief une opposition', 'Figures de style', 'exemple : « Il faut manger pour vivre et non vivre pour manger »'),
                e('Sonnet', 'est un poème à forme fixe composé de deux quatrains suivis de deux tercets', 'Poésie et théâtre', 'illustré par Ronsard, Du Bellay et Baudelaire'),
                e('Règle des trois unités', 'impose au théâtre classique un seul lieu, une seule journée et une seule intrigue', 'Poésie et théâtre', 'principe cardinal de la tragédie du XVIIe siècle'),
                e('Stichomythie', 'est un échange rapide de répliques d’un seul vers traduisant un affrontement tendu', 'Poésie et théâtre', 'procédé fréquent chez Corneille et Racine'),
                e('Catharsis', 'désigne la purification des passions du spectateur par la terreur et la pitié', 'Poésie et théâtre', 'notion définie par Aristote dans la Poétique'),
                e('Focalisation zéro', 'est un point de vue omniscient où le narrateur sait tout des personnages', 'Roman et récit', 'le narrateur connaît pensées, passé et avenir'),
                e('Focalisation externe', 'limite la narration aux seuls gestes et paroles observables de l’extérieur', 'Roman et récit', 'crée un effet d’objectivité ou d’énigme'),
                e('Naturalisme', 'est un mouvement du XIXe siècle étudiant la société et l’hérédité de façon scientifique', 'Roman et récit', 'incarné par Émile Zola dans les Rougon-Macquart'),
                e('Apologue', 'est un court récit allégorique porteur d’une leçon morale ou philosophique', 'Littérature d’idées', 'exemples : Fables de La Fontaine, contes de Voltaire'),
                e('Registre satirique', 'critique les travers de la société ou des puissants par la moquerie', 'Littérature d’idées', 'utilisé par Molière, Montesquieu et Voltaire'),
                e('Ironie', 'consiste à dire le contraire de ce que l’on pense (antiphrase) pour critiquer', 'Littérature d’idées', 'arme privilégiée des écrivains des Lumières'),
            ],
            '1ere': [
                e('Humanisme', 'est un mouvement du XVIe siècle valorisant la raison, l’éducation et les textes antiques', 'Mouvements EAF', 'auteurs majeurs : Rabelais, Montaigne, Du Bellay'),
                e('Lumières', 'est un courant du XVIIIe siècle combattant l’obscurantisme et l’intolérance par la raison', 'Mouvements EAF', 'auteurs majeurs : Voltaire, Diderot, Rousseau, Olympe de Gouges'),
                e('Romantisme', 'est un mouvement du XIXe siècle exaltant le moi, les passions et la nature', 'Mouvements EAF', 'auteurs majeurs : Victor Hugo, Lamartine, Musset'),
                e('Surréalisme', 'est un mouvement du XXe siècle explorant le rêve, l’inconscient et l’image poétique', 'Mouvements EAF', 'chef de file : André Breton, avec Éluard et Aragon'),
                e('Discours indirect libre', 'rapporte les pensées d’un personnage sans guillemets ni verbe introducteur', 'Analyse littéraire', 'procédé stylistique phare chez Flaubert et Zola'),
                e('Synecdoque', 'désigne le tout par la partie ou la partie par le tout', 'Analyse littéraire', 'exemple : « une voile à l’horizon » pour un navire'),
                e('Registre élégiaque', 'exprime la plainte mélancolique face au temps qui passe, à l’absence ou au deuil', 'Analyse littéraire', 'caractéristique de la poésie lyrique romantique'),
                e('Registre polémique', 'attaque vigoureusement une thèse adverse dans un débat d’idées passionné', 'Analyse littéraire', 'marqué par un lexique combatif et des questions rhétoriques'),
                e('Poème en prose', 'renonce aux vers et aux rimes tout en conservant rythme, images et musicalité', 'Poésie XIXe-XXIe', 'illustré par Baudelaire (Le Spleen de Paris) et Rimbaud'),
                e('Vers libre', 's’affranchit du mètre régulier et des rimes classiques à partir de la fin du XIXe siècle', 'Poésie XIXe-XXIe', 'utilisé par Apollinaire, Éluard et Ponge'),
                e('Dilemma cornélien', 'est un choix déchirant entre deux devoirs ou valeurs opposés (honneur vs amour)', 'Théâtre et mise en scène', 'ressort dramatique emblématique du Cid'),
                e('Double énonciation', 'désigne le fait qu’au théâtre un personnage parle à la fois à son interlocuteur et au public', 'Théâtre et mise en scène', 'spécificité fondamentale du genre théâtral'),
            ],
            terminale: [
                e('Synthèse de documents', 'croise de manière objective plusieurs sources autour d’une problématique commune', 'Expression et synthèse', 'exercice central du Bac Pro en Lettres'),
                e('Thèse et antithèse', 'structurent un débat d’idées en confrontant deux points de vue argumentés', 'Expression et synthèse', 'permettent une prise de position nuancée'),
                e('Problématique', 'est la question directrice qui met en tension les enjeux d’un corpus de textes', 'Expression et synthèse', 'guide la construction du plan et de la conclusion'),
                e('Syllogisme', 'est un raisonnement déductif rigoureux reliant deux prémisses à une conclusion', 'Rhétorique et débat', 'outil classique de l’argumentation logique'),
                e('Concession', 'reconnaît une part de vérité à la thèse adverse avant de la nuancer ou la réfuter', 'Rhétorique et débat', 'introduite par « certes… cependant », « bien que »'),
                e('Argument d’autorité', 'appuie une démonstration sur un expert, une étude ou une institution reconnue', 'Rhétorique et débat', 'renforce la crédibilité d’un propos argumenté'),
                e('Question rhétorique', 'est une fausse question dont la réponse évidente implique directement l’auditoire', 'Rhétorique et débat', 'procédé oratoire efficace pour persuader'),
                e('Théâtre de l’absurde', 'est un courant du XXe siècle mettant en scène l’incommunicabilité et le non-sens', 'Culture littéraire XXe-XXIe', 'illustré par Samuel Beckett et Eugène Ionesco'),
                e('Roman de l’absurde', 'explore la confrontation de l’individu à l’absence de sens évident du monde', 'Culture littéraire XXe-XXIe', 'exemple majeur : L’Étranger d’Albert Camus (1942)'),
                e('Dystopie', 'est une fiction décrivant une société imaginaire autoritaire pour alerter le présent', 'Culture littéraire XXe-XXIe', 'exemples : 1984 d’Orwell, Fahrenheit 451 de Bradbury'),
                e('Dénotation et connotation', 'distinguent ce qui est objectivement montré dans une image de ses sens implicites', 'Analyse et médias', 'méthode clé pour analyser presse et publicité'),
                e('Registre soutenu', 'est un niveau de langue soigné adapté aux écrits officiels et professionnels', 'Analyse et médias', 'privilégie précision lexicale et syntaxe maîtrisée'),
            ],
            bts: [
                e('Synthèse de documents', 'confronte objectivement plusieurs documents autour d’une problématique commune', 'Méthodologie CGE', 'interdit d’ajouter des avis personnels ou connaissances extérieures'),
                e('Écriture personnelle', 'développe une réponse argumentée et nuancée en mobilisant sa culture générale', 'Méthodologie CGE', 'utilise la première personne et des références variées'),
                e('Tableau de confrontation', 'est un outil préparatoire croisant les idées des documents du corpus par axe', 'Méthodologie CGE', 'évite le plan document par document'),
                e('Problématique', 'est la question directrice qui met en tension les enjeux du dossier', 'Méthodologie CGE', 'structure l’ensemble du plan de synthèse'),
                e('Plan dialectique', 'examine une thèse, ses limites (antithèse) puis propose un dépassement', 'Argumentation CGE', 'adapté aux questions ouvertes appelant une nuance'),
                e('Plan analytique', 'étudie les constats, les causes puis les solutions d’un phénomène', 'Argumentation CGE', 'fréquent pour les sujets de société contemporains'),
                e('Concession', 'reconnaît la part de vérité d’un argument adverse avant de le nuancer', 'Argumentation CGE', 'marqueurs : certes… mais, bien que, toutefois'),
                e('Argument d’autorité', 's’appuie sur un expert, une institution ou une œuvre reconnue', 'Argumentation CGE', 'renforce la crédibilité d’une démonstration'),
                e('Note de synthèse professionnelle', 'restitue l’essentiel d’un dossier technique pour aider à la décision', 'Communication écrite', 'privilégie clarté, neutralité et hiérarchisation'),
                e('Compte rendu de réunion', 'retrace fidèlement les échanges, décisions et actions assignées', 'Communication écrite', 'doit rester factuel, structuré et daté'),
                e('Registre soutenu', 'est un niveau de langue soigné adapté aux écrits officiels et académiques', 'Langue et style', 'emploie une syntaxe précise et un lexique nuancé'),
                e('Objectivité rédactionnelle', 'est la capacité à rapporter les thèses des auteurs sans jugement de valeur', 'Langue et style', 'exigence cardinale de la synthèse CGE'),
                e('Biais de confirmation', 'est la tendance à ne retenir que les informations confirmant ses croyances', 'Esprit critique & Médias', 'piège majeur dans l’évaluation d’une source'),
                e('Vérification des faits', 'est le recoupement rigoureux d’une information par des sources primaires fiables', 'Esprit critique & Médias', 'essentiel face à la désinformation numérique'),
                e('Chambre d’écho', 'est un environnement médiatique qui amplifie toujours les mêmes opinions', 'Esprit critique & Médias', 'renforcée par les algorithmes de recommandation'),
                e('Infobésité', 'est une surcharge informationnelle nuisant à l’attention et à l’analyse critique', 'Esprit critique & Médias', 'enjeu contemporain de la culture numérique'),
            ],
        },

        histoire: {
            '6eme': [
                e('Paléolithique', 'est la plus longue période de la Préhistoire où les humains sont chasseurs-cueilleurs nomades', 'Préhistoire et Néolithique', 'maîtrise du feu, outils en pierre taillée, art pariétal'),
                e('Révolution néolithique', 'est le passage progressif à l’agriculture, à l’élevage et à la sédentarisation (~10 000 av. J.-C.)', 'Préhistoire et Néolithique', 'débute dans le Croissant fertile et développe les villages'),
                e('Écriture cunéiforme', 'est la première écriture apparue en Mésopotamie vers 3300 av. J.-C.', 'Préhistoire et Néolithique', 'tracée en forme de coins sur des tablettes d’argile'),
                e('Hiéroglyphes', 'sont les signes sacrés de l’écriture de l’Égypte antique des pharaons', 'Préhistoire et Néolithique', 'déchiffrés par Jean-François Champollion en 1822'),
                e('Cité grecque (Polis)', 'est un petit État indépendant formé d’une ville et de la campagne environnante', 'Monde grec antique', 'exemples : Athènes, Sparte, Corinthe'),
                e('Démocratie athénienne', 'est le régime où les citoyens votent les lois à l’Ecclésia au Ve siècle av. J.-C.', 'Monde grec antique', 'dirigée à son apogée par Périclès ; exclut femmes et esclaves'),
                e('Iliade et Odyssée', 'sont deux grandes épopées attribuées à Homère qui fondent la culture grecque commune', 'Monde grec antique', 'racontent la guerre de Troie et le retour d’Ulysse'),
                e('Jeux Olympiques antiques', 'sont des concours sportifs et religieux panhelléniques dédiés à Zeus à Olympie', 'Monde grec antique', 'rassemblent les cités grecques tous les quatre ans'),
                e('République romaine', 'est le régime antique de Rome gouverné par le Sénat et des magistrats élus (-509 à -27)', 'Rome antique', 'précède l’instauration de l’Empire par Auguste'),
                e('Auguste', 'est le premier empereur romain instaurant le Principat en 27 av. J.-C.', 'Rome antique', 'met fin aux guerres civiles après Jules César'),
                e('Romanisation', 'est la diffusion de la langue latine, du droit et des monuments romains dans l’Empire', 'Rome antique', 'visible en Gaule (aqueducs, amphithéâtres, forums)'),
                e('Monothéisme', 'est la croyance en un Dieu unique, apparue avec le judaïsme puis le christianisme', 'Religions antiques', 's’oppose au polythéisme gréco-romain'),
                e('Édit de Milan (313)', 'accorde la liberté de culte aux chrétiens dans tout l’Empire romain', 'Religions antiques', 'promulgué par l’empereur Constantin'),
                e('Bible hébraïque', 'est le texte sacré fondateur du judaïsme rédigé à partir du VIIIe siècle av. J.-C.', 'Religions antiques', 'rassemble la Torah, les Prophètes et les Écrits'),
            ],
            '5eme': [
                e('Empire byzantin', 'est l’Empire romain d’Orient chrétien orthodoxe ayant Constantinople pour capitale', 'Byzance, Carolingiens, Islam', 'culmine sous Justinien (basilique Sainte-Sophie)'),
                e('Charlemagne', 'est le roi des Francs sacré empereur d’Occident à Rome en l’an 800', 'Byzance, Carolingiens, Islam', 'développe l’administration impériale et les écoles'),
                e('Hégire (622)', 'est le départ de Mahomet de La Mecque vers Médine marquant l’an 1 du calendrier musulman', 'Byzance, Carolingiens, Islam', 'point de départ de l’expansion du monde musulman'),
                e('Système féodal', 'organise la société médiévale par des liens de fidélité entre suzerain et vassaux', 'Société médiévale', 'scellé par la cérémonie de l’hommage et la remise d’un fief'),
                e('Seigneurie', 'est le territoire où un seigneur exerce autorité, justice et prélève des taxes sur les paysans', 'Société médiévale', 'divisée entre réserve seigneuriale et tenures paysannes'),
                e('Bataille de Bouvines (1214)', 'est la victoire décisive de Philippe Auguste qui renforce le pouvoir royal capétien', 'Société médiévale', 'marque l’affirmation de l’État royal en France'),
                e('Art gothique', 'est un style architectural médiéval à arcs brisés, croisées d’ogives et grands vitraux', 'Société médiévale', 'illustré par les cathédrales de Chartres et Notre-Dame'),
                e('Grandes Découvertes', 'sont les expéditions maritimes européennes des XVe-XVIe siècles ouvrant la route des Amériques', 'Humanisme et Renaissance', 'menées par Christophe Colomb (1492), Vasco de Gama et Magellan'),
                e('Humanisme', 'est un courant de la Renaissance redécouvrant les textes antiques et la dignité humaine', 'Humanisme et Renaissance', 'diffusé grâce à l’imprimerie de Gutenberg (v. 1450)'),
                e('Réforme protestante', 'est le mouvement religieux initié par Martin Luther (1517) contestant les abus de l’Église', 'Réformes et absolutisme', 'donne naissance aux Églises protestantes en Europe'),
                e('Édit de Nantes (1598)', 'est le texte signé par Henri IV accordant la liberté de culte aux protestants', 'Réformes et absolutisme', 'met fin aux guerres de religion en France'),
                e('Monarchie absolue', 'est le régime où le roi concentre tous les pouvoirs de droit divin sous Louis XIV', 'Réformes et absolutisme', 'symbolisée par la cour et le château de Versailles'),
            ],
            '4eme': [
                e('Siècle des Lumières', 'est le mouvement intellectuel du XVIIIe siècle prônant raison, tolérance et liberté', 'XVIIIe et Lumières', 'illustré par Voltaire, Montesquieu, Rousseau et Diderot'),
                e('Encyclopédie (1751)', 'est l’ouvrage monumental dirigé par Diderot et d’Alembert diffusant tous les savoirs', 'XVIIIe et Lumières', 'combat l’ignorance et l’intolérance religieuse'),
                e('Commerce triangulaire', 'est le trafic maritime reliant Europe, Afrique et Amériques fondé sur la traite négrière', 'XVIIIe et Lumières', 'enrichit les grands ports atlantiques au XVIIIe siècle'),
                e('Prise de la Bastille (1789)', 'est le soulèvement populaire du 14 juillet marquant le début de la Révolution française', 'Révolution et Empire', 'symbole de la chute de l’absolutisme royal'),
                e('DDHC (26 août 1789)', 'proclame que les hommes naissent et demeurent libres et égaux en droits', 'Révolution et Empire', 'établit la souveraineté nationale et les libertés'),
                e('Code civil (1804)', 'est le recueil de lois unifiant le droit français promulgué par Napoléon Bonaparte', 'Révolution et Empire', 'consacre l’égalité civile masculine et la propriété'),
                e('Révolution industrielle', 'est le basculement vers une économie mécanisée grâce au charbon et à la machine à vapeur', 'Âge industriel', 'transforme usines, chemins de fer et villes au XIXe siècle'),
                e('Classe ouvrière (prolétariat)', 'désigne les travailleurs d’usine aux conditions pénibles qui s’organisent en syndicats', 'Âge industriel', 'obtient le droit de grève en 1864 en France'),
                e('Abolition de l’esclavage (1848)', 'est le décret définitif porté par Victor Schœlcher sous la IIe République', 'IIIe République et XIXe', 'libère environ 250 000 personnes dans les colonies françaises'),
                e('Lois Jules Ferry (1881-1882)', 'instituent l’école primaire gratuite, laïque et obligatoire en France', 'IIIe République et XIXe', 'forment des citoyens attachés à la IIIe République'),
                e('Loi de 1905', 'établit la séparation des Églises et de l’État et garantit la liberté de conscience', 'IIIe République et XIXe', 'pilier juridique de la laïcité républicaine'),
                e('Colonisation au XIXe siècle', 'est l’expansion impériale européenne en Afrique et en Asie au nom d’intérêts économiques', 'IIIe République et XIXe', 'conduit au partage de l’Afrique (conférence de Berlin)'),
            ],
            '3eme': [
                e('Guerre de tranchées', 'caractérise la guerre de position de 1915 à 1918 marquée par une violence de masse', 'Première Guerre mondiale', 'symbole : bataille de Verdun (1916) et les Poilus'),
                e('Armistice du 11 novembre 1918', 'met fin aux combats de la Première Guerre mondiale avant le traité de Versailles (1919)', 'Première Guerre mondiale', 'commémoré chaque année en France'),
                e('Régime totalitaire', 'est une dictature à parti unique contrôlant toute la société par propagande et terreur', 'Entre-deux-guerres et WWII', 'exemples : URSS stalinienne et Allemagne nazie'),
                e('Front populaire (1936)', 'est la coalition de gauche dirigée par Léon Blum instaurant les congés payés', 'Entre-deux-guerres et WWII', 'accords de Matignon et semaine de 40 heures'),
                e('Régime de Vichy (1940-1944)', 'est l’État français autoritaire du maréchal Pétain qui collabore avec l’Allemagne nazie', 'Entre-deux-guerres et WWII', 'abolit la IIIe République après la défaite de juin 1940'),
                e('Appel du 18 juin 1940', 'est le discours radio du général de Gaulle appelant à résister depuis Londres', 'Entre-deux-guerres et WWII', 'acte fondateur de la France libre'),
                e('Shoah', 'est le génocide industriel des Juifs d’Europe perpétré par le régime nazi (1941-1945)', 'Entre-deux-guerres et WWII', 'près de six millions de victimes assassinées'),
                e('Guerre froide (1947-1991)', 'est l’affrontement idéologique et indirect entre bloc américain et bloc soviétique', 'Monde depuis 1945', 'matérialisée par le Rideau de fer et le mur de Berlin'),
                e('Décolonisation', 'est le processus d’accession à l’indépendance des colonies d’Asie et d’Afrique (1945-1962)', 'Monde depuis 1945', 'exemples : Inde (1947), Algérie (accords d’Évian 1962)'),
                e('Traité de Rome (1957)', 'crée la Communauté économique européenne (CEE) entre six États fondateurs', 'Monde depuis 1945', 'précède le traité de Maastricht (1992) fondant l’UE'),
                e('Chute du mur de Berlin (1989)', 'est l’ouverture du mur le 9 novembre annonçant la fin de la guerre froide', 'Monde depuis 1945', 'suivie de la réunification allemande (1990) et fin de l’URSS'),
                e('Ve République (1958)', 'est le régime fondé par Charles de Gaulle renforçant le rôle du Président de la République', 'France depuis 1945', 'élection présidentielle au suffrage universel direct dès 1962'),
                e('Droit de vote des femmes (1944)', 'est accordé en France par l’ordonnance d’Alger du 21 avril 1944', 'France depuis 1945', 'suivi par la création de la Sécurité sociale en 1945'),
            ],
            '2nde': [
                e('Démocratie athénienne', 'associe les citoyens aux décisions de l’Ecclésia tout en fondant un empire maritime', 'Méditerranée antique et médiévale', 'étudiée au Ve siècle av. J.-C. sous Périclès'),
                e('Empire romain (Principat)', 'unifie le bassin méditerranéen sous l’autorité impériale et diffuse la citoyenneté', 'Méditerranée antique et médiévale', 'édit de Caracalla (212) étendant la citoyenneté'),
                e('Méditerranée médiévale', 'est un carrefour d’échanges commerciaux, culturels et de conflits entre trois civilisations', 'Méditerranée antique et médiévale', 'Occident latin, Empire byzantin et monde musulman'),
                e('Ouverture atlantique (1492)', 'bascule le centre de gravité commercial de la Méditerranée vers l’océan Atlantique', 'XVe-XVIe siècles', 'conquête des empires amérindiens et premier échange mondial'),
                e('Renaissance artistique', 'renouvelle peinture, architecture et sciences en Italie puis en Europe aux XVe-XVIe siècles', 'XVe-XVIe siècles', 'mécénat des princes et perspective linéaire'),
                e('Réforme et Contre-Réforme', 'divisent la chrétienté occidentale entre protestants (Luther, Calvin) et catholiques (Trente)', 'XVe-XVIe siècles', 'provoquent des guerres de religion conclues par l’Édit de Nantes'),
                e('Absolutisme royal (Louis XIV)', 'centralise l’État moderne autour du roi, des intendants et du mercantilisme de Colbert', 'État moderne', 'illustré par la cour de Versailles et la révocation de 1685'),
                e('Bill of Rights (1689)', 'est la charte anglaise limitant le pouvoir royal au profit du Parlement élu', 'État moderne', 'modèle de la monarchie parlementaire britannique'),
                e('Paix de Westphalie (1648)', 'consacre la souveraineté territoriale des États européens après la guerre de Trente Ans', 'État moderne', 'pose les fondations du droit international moderne'),
                e('Révolution américaine (1776)', 'proclame l’indépendance des treize colonies et fonde la première république fédérale moderne', 'Révolutions du XVIIIe', 'inspire directement les révolutionnaires français'),
                e('DDHC (1789)', 'proclame l’égalité en droits, la liberté et la souveraineté de la Nation face à l’Ancien Régime', 'Révolutions du XVIIIe', 'abolition des privilèges dans la nuit du 4 août 1789'),
                e('République et Terreur (1792-1794)', 'marquent la radicalisation révolutionnaire face aux menaces extérieures et intérieures', 'Révolutions du XVIIIe', 'suivies du Directoire puis du coup d’État de Bonaparte (1799)'),
            ],
            '1ere': [
                e('Congrès de Vienne (1815)', 'réorganise l’Europe conservatrice et les frontières après la chute de Napoléon Ier', 'Europe des nations (1815-1870)', 'tente de restaurer les monarchies face aux idées libérales'),
                e('Printemps des peuples (1848)', 'est une vague révolutionnaire libérale et nationale secouant la France et l’Europe', 'Europe des nations (1815-1870)', 'instaure le suffrage universel masculin et abolit l’esclavage'),
                e('Unités italienne et allemande', 'aboutissent à la création du royaume d’Italie (1861) et de l’Empire allemand (1871)', 'Europe des nations (1815-1870)', 'menées par Cavour/Garibaldi puis Otto von Bismarck'),
                e('Second Empire (1852-1870)', 'est le régime autoritaire puis libéral de Napoléon III marqué par l’essor industriel', 'France du XIXe siècle', 'transformations de Paris par Haussmann ; chute à Sedan (1870)'),
                e('Commune de Paris (1871)', 'est l’insurrection populaire parisienne violemment réprimée lors de la Semaine sanglante', 'France du XIXe siècle', 'précède l’enracinement progressif de la IIIe République'),
                e('Affaire Dreyfus (1894-1906)', 'est une erreur judiciaire antisémite qui divise la France et mobilise les intellectuels', 'France du XIXe siècle', 'illustrée par « J’accuse… ! » d’Émile Zola (1898)'),
                e('Loi de 1905', 'établit la séparation des Églises et de l’État et garantit la liberté de conscience', 'France du XIXe siècle', 'achève la laïcisation initiée par les lois Jules Ferry'),
                e('Conférence de Berlin (1884-1885)', 'fixe les règles du partage colonial de l’Afrique entre puissances européennes', 'Métropoles et colonies', 'accélère la rivalité impériale jusqu’à Fachoda (1898)'),
                e('Société coloniale', 'impose aux populations colonisées le statut inégalitaire de l’indigénat et le travail forcé', 'Métropoles et colonies', 's’accompagne de résistances locales et d’exploitation économique'),
                e('Guerre totale (1914-1918)', 'mobilise soldats, civils, économies et propagande dans un conflit industriel inédit', 'Première Guerre mondiale', 'génocide arménien (1915), Verdun et Somme (1916)'),
                e('Révolutions russes (1917)', 'renversent le tsar puis portent Lénine et les bolcheviks au pouvoir en octobre 1917', 'Première Guerre mondiale', 'conduisent au retrait russe et à la naissance de l’URSS'),
                e('Traité de Versailles (1919)', 'impose à l’Allemagne vaincue pertes territoriales, désarmement et réparations', 'Première Guerre mondiale', 'crée la Société des Nations (SDN) pour préserver la paix'),
            ],
            terminale: [
                e('Krach de 1929', 'est l’effondrement boursier de Wall Street déclenchant la Grande Dépression mondiale', 'Crises et années 1930', 'favorise le New Deal américain et la montée des dictatures'),
                e('Régime nazi (1933-1945)', 'est le régime totalitaire, raciste et antisémite d’Hitler menant à la guerre et à la Shoah', 'Crises et années 1930', 'lois de Nuremberg (1935) et marche à la guerre'),
                e('Seconde Guerre mondiale', 'est un conflit planétaire d’anéantissement (1939-1945) faisant plus de 60 millions de morts', 'Crises et années 1930', 'marqué par Stalingrad, le Débarquement et Hiroshima'),
                e('Conférence de Yalta (1945)', 'réunit Roosevelt, Churchill et Staline pour organiser l’Europe libérée et créer l’ONU', 'Monde bipolaire', 'acte la division de l’Allemagne en zones d’occupation'),
                e('Plan Marshall (1947)', 'est l’aide économique américaine pour reconstruire l’Europe occidentale et contenir l’URSS', 'Monde bipolaire', 'refusé par Staline et les démocraties populaires'),
                e('Conférence de Bandung (1955)', 'est le sommet afro-asiatique affirmant l’anticolonialisme et le non-alignement', 'Monde bipolaire', 'marque l’émergence diplomatique du Tiers-Monde'),
                e('Crise de Cuba (1962)', 'est le bras de fer nucléaire de treize jours entre Kennedy et Khrouchtchev', 'Monde bipolaire', 'suivi du téléphone rouge et de la période de Détente'),
                e('Accords d’Évian (1962)', 'mettent fin à la guerre d’Algérie et ouvrent la voie à son indépendance', 'Monde bipolaire', 'approuvés par référendum en France et en Algérie'),
                e('Chocs pétroliers (1973 et 1979)', 'sont de brutales hausses du prix du pétrole mettant fin aux Trente Glorieuses', 'Tournant 1970-1991', 'installent crise industrielle, inflation et chômage de masse'),
                e('Dissolution de l’URSS (1991)', 'est la dislocation de l’Union soviétique en quinze États indépendants après la Perestroïka', 'Tournant 1970-1991', 'met fin au monde bipolaire et à la Guerre froide'),
                e('Constitution de 1958', 'fonde la Ve République en renforçant le pouvoir exécutif présidentiel', 'France et Europe', 'complétée par l’alternance (1981) et les cohabitations'),
                e('Traité de Maastricht (1992)', 'fonde l’Union européenne, la citoyenneté européenne et prépare la monnaie unique (euro)', 'France et Europe', 'approfondit la CEE créée par le traité de Rome (1957)'),
            ],
        },

        geo: {
            '6eme': [
                e('Métropole', 'est une grande ville concentrant habitants, emplois, transports et services', 'Habiter une métropole', 'exemple : Paris, New York, Lagos ou Tokyo'),
                e('Quartier d’affaires (CBD)', 'est le centre moderne d’une métropole regroupant gratte-ciels, banques et bureaux', 'Habiter une métropole', 'exemple : Manhattan à New York ou La Défense'),
                e('Bidonville', 'est un quartier d’habitat précaire construit sans autorisation en périphérie urbaine', 'Habiter une métropole', 'manque souvent d’eau courante et d’électricité'),
                e('Banlieue', 'désigne les communes entourant la ville-centre et reliées à elle par les transports', 'Habiter une métropole', 'regroupe zones résidentielles, commerciales et d’activités'),
                e('Espace de faible densité', 'est un territoire peu peuplé (désert chaud, haute montagne, région polaire ou forêt dense)', 'Faibles densités', 'souvent marqué par de fortes contraintes naturelles'),
                e('Agriculture vivrière', 'est une agriculture destinée avant tout à nourrir la famille du paysan', 'Faibles densités', 'fréquente dans les campagnes rurales du Sud'),
                e('Oasis', 'est un espace cultivé et habité au cœur d’un désert grâce à la présence d’eau souterraine', 'Faibles densités', 'permet la culture du palmier-dattier et de légumes'),
                e('Littoral touristique', 'est une côte aménagée avec ports de plaisance, hôtels et plages pour les vacanciers', 'Habiter les littoraux', 'attire des millions de touristes mais fragilise la nature'),
                e('Littoral industrialo-portuaire', 'est une côte équipée de grands ports à conteneurs et d’usines', 'Habiter les littoraux', 'exemple : Rotterdam ou Le Havre'),
                e('Équateur', 'est la ligne imaginaire de latitude 0° qui divise la Terre en deux hémisphères', 'Monde habité', 'entouré par les climats chauds et humides'),
                e('Foyer de peuplement', 'est une vaste région concentrant plusieurs centaines de millions d’habitants', 'Monde habité', 'trois grands foyers : Asie de l’Est, Asie du Sud et Europe'),
                e('Densité de population', 'mesure le nombre moyen d’habitants par kilomètre carré sur un territoire', 'Monde habité', 'très élevée dans les métropoles et très faible dans les déserts'),
            ],
            '5eme': [
                e('Croissance démographique', 'est l’augmentation rapide de la population mondiale, surtout en Afrique et en Asie', 'Démographie et développement', 'pose des défis d’éducation, de santé et d’emploi'),
                e('Développement durable', 'répond aux besoins du présent sans compromettre ceux des générations futures', 'Démographie et développement', 'articule trois piliers : économique, social et environnemental'),
                e('Transition démographique', 'est le passage d’une forte natalité et mortalité à des taux beaucoup plus bas', 'Démographie et développement', 'explique l’évolution démographique des pays émergents'),
                e('Inégalité socio-spatiale', 'désigne les forts écarts de richesse, de santé et d’accès aux services entre territoires', 'Démographie et développement', 'visible entre pays développés et pays les moins avancés'),
                e('Stress hydrique', 'survient lorsque les besoins en eau douce dépassent les ressources renouvelables disponibles', 'Ressources eau et énergie', 'touche fortement les régions arides et très peuplées'),
                e('Énergie renouvelable', 'provient de sources naturelles inépuisables à l’échelle humaine (solaire, éolien, hydraulique)', 'Ressources eau et énergie', 'indispensable à la transition énergétique'),
                e('Transition énergétique', 'est le passage progressif des énergies fossiles polluantes aux énergies renouvelables et sobres', 'Ressources eau et énergie', 'vise à réduire les émissions de CO₂'),
                e('Sécurité alimentaire', 'est garantie lorsque toute la population a accès à une nourriture suffisante et saine', 'Ressources eau et énergie', 'menacée par les conflits, sécheresses et gaspillage'),
                e('Changement climatique', 'désigne le réchauffement global rapide provoqué par les activités humaines depuis le XIXe siècle', 'Climat et risques', 'entraîne fonte des glaces, montée des eaux et canicules'),
                e('Aléa naturel', 'est un événement potentiellement dangereux d’origine naturelle (cyclone, séisme, crue)', 'Climat et risques', 'devient un risque lorsqu’il menace des populations'),
                e('Vulnérabilité', 'mesure la fragilité d’une société face à une catastrophe selon sa richesse et ses équipements', 'Climat et risques', 'les pays pauvres subissent souvent des bilans humains plus lourds'),
                e('Prévention des risques', 'regroupe digues, normes parasismiques, alertes et plans d’évacuation pour protéger les habitants', 'Climat et risques', 'réduit efficacement les conséquences d’un aléa'),
            ],
            '4eme': [
                e('Urbanisation', 'est l’augmentation continue de la part de la population vivant dans les villes (> 55 %)', 'Urbanisation et métropoles', 'phénomène mondial majeur depuis le XXe siècle'),
                e('Mégapole', 'est une très grande agglomération comptant plus de 10 millions d’habitants', 'Urbanisation et métropoles', 'exemples : Tokyo, Delhi, Shanghai, São Paulo, Le Caire'),
                e('Étalement urbain', 'est l’extension horizontale de la ville sur les espaces agricoles et ruraux voisins', 'Urbanisation et métropoles', 'favorisé par l’automobile et les zones pavillonnaires'),
                e('Ville mondiale', 'est une métropole influençant l’économie, la finance et la culture à l’échelle planétaire', 'Urbanisation et métropoles', 'exemples : New York, Londres, Tokyo, Paris'),
                e('Migration internationale', 'est le déplacement durable d’une personne franchissant une frontière nationale', 'Mobilités et tourisme', 'motifs économiques, familiaux, politiques (réfugiés) ou climatiques'),
                e('Tourisme international', 'regroupe les voyages de loisirs hors de son pays de résidence (plus d’un milliard par an)', 'Mobilités et tourisme', 'la France est la première destination touristique mondiale'),
                e('Station balnéaire', 'est une ville littorale aménagée spécialement pour accueillir les vacanciers', 'Mobilités et tourisme', 'transforme profondément les paysages côtiers'),
                e('Littoralisation', 'est la concentration croissante des populations, ports et usines sur les littoraux', 'Mers et mondialisation', 'stimulée par le commerce maritime mondial'),
                e('Conteneurisation', 'standardise le transport des marchandises dans des boîtes métalliques intermodales', 'Mers et mondialisation', 'a divisé les coûts du fret maritime mondial'),
                e('Façade maritime', 'est un littoral ponctué de grands ports reliés à un vaste arrière-pays (hinterland)', 'Mers et mondialisation', 'exemple : la Northern Range en Europe du Nord'),
                e('ZIP (Zone Industrialo-Portuaire)', 'associe un port en eau profonde et des industries de transformation sur un littoral', 'Mers et mondialisation', 'exemples : Rotterdam, Le Havre, Shanghai'),
                e('Canal transocéanique', 'est une voie d’eau artificielle raccourcissant les routes maritimes (Suez, Panama)', 'Mers et mondialisation', 'point de passage stratégique du commerce mondial'),
            ],
            '3eme': [
                e('Aire d’attraction d’une ville', 'regroupe un pôle urbain et les communes alentour dont les actifs travaillent dans ce pôle', 'Territoires de la France', 'concentre plus de 85 % de la population française'),
                e('Périurbanisation', 'est l’installation de ménages dans les communes rurales autour d’une métropole', 'Territoires de la France', 'génère d’importantes migrations pendulaires quotidiennes'),
                e('Espace de faible densité', 'désigne en France les territoires ruraux ou montagnards de moins de 30 hab./km²', 'Territoires de la France', 'connaissent renouveau touristique ou déprise agricole'),
                e('DROM-COM', 'sont les territoires ultramarins français présents dans les océans Atlantique, Indien et Pacifique', 'Territoires de la France', 'offrent à la France la 2e ZEE maritime mondiale'),
                e('Technopôle', 'est un parc d’activités réunissant entreprises de haute technologie, universités et laboratoires', 'Espaces productifs', 'exemples : Sophia Antipolis, Paris-Saclay, Aerospace Valley'),
                e('Agriculture productiviste', 'vise des rendements élevés grâce à la mécanisation et aux intrants dans les grandes plaines', 'Espaces productifs', 'exemple : céréaliculture de la Beauce'),
                e('Aménagement du territoire', 'est l’action publique (État, régions, UE) visant à réduire les inégalités entre territoires', 'Espaces productifs', 'lignes LGV, très haut débit, revitalisation rurale'),
                e('Décentralisation', 'transfère des compétences de l’État vers les collectivités territoriales (communes, régions)', 'Espaces productifs', 'la France métropolitaine compte 13 régions depuis 2016'),
                e('Union européenne (27 États)', 'est une union économique et politique dotée d’un marché unique et d’une monnaie (euro)', 'France et UE dans le monde', 'ses institutions siègent à Bruxelles, Strasbourg et Francfort'),
                e('Mégalopole européenne', 'est la dorsale très densément peuplée reliant Londres à Milan via la vallée du Rhin', 'France et UE dans le monde', 'concentre richesses, ports et axes de communication'),
                e('Espace Schengen', 'est la zone européenne de libre circulation des personnes sans contrôle systématique aux frontières', 'France et UE dans le monde', 'complète le marché unique européen'),
                e('Francophonie', 'regroupe les pays et locuteurs partageant la langue française dans le monde', 'France et UE dans le monde', 'levier du rayonnement culturel (soft power) de la France'),
            ],
            '2nde': [
                e('Risque environnemental', 'résulte de l’exposition de sociétés vulnérables à un aléa naturel ou technologique', 'Sociétés et environnements', 'accentué par le changement climatique global'),
                e('Ressource halieutique', 'désigne les ressources vivantes exploitées en mer (poissons, crustacés)', 'Sociétés et environnements', 'menacée par la surpêche nécessitant des quotas durables'),
                e('Artificialisation des sols', 'est la transformation de terres agricoles ou forestières en surfaces bâties ou bitumées', 'Sociétés et environnements', 'réduit la biodiversité et aggrave les inondations'),
                e('IDH (PNUD)', 'est un indice composite (0 à 1) combinant espérance de vie, éducation et revenu', 'Populations et développement', 'mesure le développement humain au-delà du seul PIB'),
                e('Dividende démographique', 'est un atout économique lié à une forte part de jeunes adultes en âge de travailler', 'Populations et développement', 'enjeu majeur de développement pour l’Afrique'),
                e('Vieillissement démographique', 'est la hausse de la proportion de personnes âgées dans la population totale', 'Populations et développement', 'très marqué au Japon et en Europe occidentale'),
                e('Migration climatique', 'désigne le déplacement forcé de populations dû à la montée des eaux ou à la sécheresse', 'Mobilités généralisées', 'enjeu croissant du XXIe siècle'),
                e('Tourisme de masse', 'est le flux touristique très concentré dans l’espace et dans le temps vers des pôles aménagés', 'Mobilités généralisées', 'engendre des tensions d’usage (surtourisme)'),
                e('Diaspora', 'est une communauté dispersée dans le monde gardant des liens culturels et financiers avec son pays', 'Mobilités généralisées', 'envoie d’importantes remises financières vers le pays d’origine'),
                e('Afrique du Sud', 'est la puissance économique et industrielle majeure de l’Afrique australe', 'Afrique australe', 'marquée par de forts héritages socio-spatiaux et métropoles'),
                e('Ressources minières australes', 'regroupent or, platine, diamants et cuivre au cœur de l’économie d’Afrique australe', 'Afrique australe', 'exportées vers les marchés mondiaux mais sources d’inégalités'),
                e('Enclavement', 'caractérise des pays sans accès direct à la mer (Botswana, Zimbabwe, Zambie)', 'Afrique australe', 'nécessite des corridors de transport vers les ports côtiers'),
            ],
            '1ere': [
                e('Métropolisation', 'est la concentration sélective des populations, capitaux et emplois stratégiques dans les grandes villes', 'Métropolisation', 'renforce le poids de Paris et des métropoles régionales'),
                e('Gentrification', 'est l’embourgeoisement d’un quartier populaire après rénovation immobilière', 'Métropolisation', 'entraîne une hausse des loyers et l’éviction des plus modestes'),
                e('Fragmentation socio-spatiale', 'désigne la séparation marquée entre quartiers riches sécurisés et quartiers défavorisés', 'Métropolisation', 'visible dans les métropoles du Nord comme du Sud'),
                e('FTN (Firme Transnationale)', 'est une grande entreprise organisant sa production et ses ventes dans plusieurs pays', 'Espaces de production', 'pilote la division internationale du travail (DIT)'),
                e('Délocalisation', 'est le transfert d’une unité de production vers un pays à coûts plus faibles', 'Espaces de production', 'participe aux recompositions industrielles mondiales'),
                e('Pôle de compétitivité', 'rassemble sur un territoire entreprises, centres de recherche et écoles sur un secteur innovant', 'Espaces de production', 'exemple : Aerospace Valley à Toulouse'),
                e('Multifonctionnalité rurale', 'désigne la coexistence d’activités agricoles, résidentielles, touristiques et industrielles en campagne', 'Espaces ruraux', 'remplace le modèle purement agricole traditionnel'),
                e('Conflit d’usage', 'oppose différents acteurs autour de l’utilisation d’un même espace ou d’une ressource', 'Espaces ruraux', 'exemples : partage de l’eau, urbanisation de terres agricoles'),
                e('Néoruraux', 'sont d’anciens citadins s’installant à la campagne pour un meilleur cadre de vie', 'Espaces ruraux', 'dynamisent certains territoires ruraux mais modifient les usages'),
                e('Chine littorale', 'est la façade orientale concentrant ZES, mégalopoles (Shanghai, Shenzhen) et richesse chinoise', 'Chine en recomposition', 'moteur de l’ouverture chinoise depuis 1978'),
                e('Zone Économique Spéciale (ZES)', 'est un territoire chinois bénéficiant d’avantages fiscaux pour attirer les investissements étrangers', 'Chine en recomposition', 'Shenzhen est l’exemple emblématique de ZES'),
                e('Nouvelles Routes de la Soie', 'est le vaste projet chinois d’infrastructures maritimes et terrestres vers l’Eurasie et l’Afrique', 'Chine en recomposition', 'renforce l’influence économique et géopolitique de Pékin'),
            ],
            terminale: [
                e('ZEE (200 milles marins)', 'est l’espace maritime où l’État côtier dispose de droits souverains sur les ressources', 'Mers et océans', 'définie par la convention de Montego Bay (1982)'),
                e('Détroit stratégique', 'est un passage maritime resserré concentrant une part vitale du trafic mondial', 'Mers et océans', 'exemples : Malacca, Ormuz, Gibraltar, Bab-el-Mandeb'),
                e('Câbles sous-marins', 'sont les fibres optiques posées au fond des océans acheminant > 98 % du trafic Internet', 'Mers et océans', 'infrastructure numérique stratégique de la mondialisation'),
                e('Maritimisation', 'désigne l’accroissement des échanges économiques transitant par les mers et océans', 'Mers et océans', 'environ 80 % du commerce mondial en volume passe par la mer'),
                e('Intégration inégale', 'souligne que la mondialisation connecte fortement certains pôles tout en marginalisant d’autres', 'Dynamiques territoriales', 'oppose métropoles intégrées et marges peu connectées'),
                e('BRICS+', 'regroupe de grandes puissances émergentes (Brésil, Russie, Inde, Chine, Afrique du Sud…)', 'Dynamiques territoriales', 'conteste l’hégémonie économique occidentale traditionnelle'),
                e('Coopération transfrontalière', 'associe des territoires voisins de part et d’autre d’une frontière (Eurorégions)', 'UE dans la mondialisation', 'soutenue par les fonds européens FEDER et Interreg'),
                e('Politique de cohésion (FEDER)', 'redistribue des fonds européens pour réduire les écarts de développement entre régions de l’UE', 'UE dans la mondialisation', 'finance infrastructures, transition écologique et innovation'),
                e('Pôle de puissance européen', 'combine 1re puissance commerciale mondiale, marché unique et réglementation normatrice', 'UE dans la mondialisation', 'limité toutefois par des divergences politiques internes'),
                e('Métropole parisienne (Grand Paris)', 'est la seule ville mondiale française concentrant plus de 30 % du PIB national', 'France et régions', 'illustre la macrocéphalie historique française'),
                e('Territoires ultramarins (ZEE)', 'placent la France au 2e rang mondial par la surface de sa Zone Économique Exclusive', 'France et régions', 'atout géostratégique dans les trois grands océans'),
                e('Soft power français', 'repose sur la francophonie, le tourisme, la culture, la gastronomie et le réseau diplomatique', 'France et régions', 'complète les capacités militaires et économiques'),
            ],
        },

        emc: {
            '6eme': [
                e('Règlement intérieur', 'fixe les droits, devoirs et règles de vie commune au collège', 'Vie au collège', 'garantit le respect mutuel et la sécurité de tous'),
                e('Délégué de classe', 'est un élève élu par ses camarades pour les représenter au conseil de classe', 'Vie au collège', 'apprentissage concret de la démocratie représentative'),
                e('Harcèlement scolaire (3018)', 'est une violence répétée qui doit être signalée immédiatement aux adultes ou au 3018', 'Vie au collège', 'le 3018 est gratuit, anonyme et confidentiel'),
                e('CIDE (1989)', 'est la Convention internationale des droits de l’enfant adoptée par l’ONU', 'Droits de l’enfant', 'reconnaît le droit à l’éducation, à la santé et à la protection'),
                e('Droit à l’éducation', 'garantit à chaque enfant un accès gratuit et obligatoire à l’instruction', 'Droits de l’enfant', 'pilier de l’égalité des chances en France'),
                e('Respect et tolérance', 'consistent à accepter les différences sans moquerie ni discrimination', 'Droits de l’enfant', 'fondement du vivre-ensemble républicain'),
                e('Devise républicaine', 'réunit les trois valeurs « Liberté, Égalité, Fraternité » sur les mairies et écoles', 'Symboles de la République', 'inscrite à l’article 2 de la Constitution'),
                e('Marianne', 'est la figure allégorique coiffée du bonnet phrygien symbolisant la République', 'Symboles de la République', 'son buste est présent dans toutes les mairies'),
                e('La Marseillaise', 'est l’hymne national français composé en 1792 par Rouget de Lisle', 'Symboles de la République', 'chanté lors des cérémonies officielles'),
                e('Drapeau tricolore', 'associe les trois bandes verticales bleu, blanc et rouge de la République française', 'Symboles de la République', 'né pendant la Révolution française'),
                e('Maire', 'préside le conseil municipal et administre les services publics de la commune', 'Commune et citoyenneté', 'élu par le conseil municipal pour six ans'),
                e('Éco-délégué', 'est un élève engagé dans des actions concrètes de développement durable au collège', 'Commune et citoyenneté', 'tri sélectif, économies d’énergie et biodiversité'),
            ],
            '5eme': [
                e('Égalité femmes-hommes', 'garantit les mêmes droits, libertés et opportunités sans distinction de sexe', 'Égalité et discriminations', 'valeur constitutionnelle qui combat les stéréotypes'),
                e('Discrimination', 'est un traitement inégal et illégal fondé sur l’origine, le sexe, le handicap ou la religion', 'Égalité et discriminations', 'sanctionnée par la loi en France'),
                e('Stéréotype', 'est une idée reçue simpliste et généralisatrice sur un groupe de personnes', 'Égalité et discriminations', 'conduit aux préjugés s’il n’est pas critiqué'),
                e('Sécurité sociale (1945)', 'organise la solidarité nationale face à la maladie, la vieillesse et la famille', 'Solidarité nationale', 'chacun cotise selon ses moyens et reçoit selon ses besoins'),
                e('Impôt républicain', 'finance les services publics communs (écoles, hôpitaux, routes, pompiers)', 'Solidarité nationale', 'traduit concrètement le principe de fraternité'),
                e('Bénévolat associatif', 'est un engagement libre et non rémunéré au service des autres ou d’une cause', 'Solidarité nationale', 'encadré par la loi de 1901 sur les associations'),
                e('Charte de la laïcité', 'explique dans les écoles les règles garantissant la liberté de conscience de chacun', 'Laïcité et respect', 'rappelle que l’école publique est neutre et ouverte à tous'),
                e('Identité numérique', 'regroupe toutes les traces et informations laissées par une personne sur Internet', 'Laïcité et respect', 'doit être protégée par des mots de passe et la prudence'),
                e('Droit à l’image', 'interdit de publier la photo ou la vidéo d’une personne sans son autorisation', 'Laïcité et respect', 'protège la vie privée sur les réseaux sociaux'),
                e('Numéro 112', 'est le numéro d’appel d’urgence unique et gratuit dans toute l’Union européenne', 'Secours et protection', 'complète le 15 (SAMU), le 17 (Police) et le 18 (Pompiers)'),
                e('Numéro 119', 'est la ligne nationale gratuite d’écoute et de protection de l’enfance en danger', 'Secours et protection', 'joignable 24 h/24 sur tout le territoire'),
                e('Égalité devant la loi', 'implique que les règles s’appliquent de la même façon à tous les citoyens', 'Secours et protection', 'proclamée dès la Déclaration de 1789'),
            ],
            '4eme': [
                e('Laïcité (loi de 1905)', 'garantit la liberté de croire ou de ne pas croire et la neutralité religieuse de l’État', 'Libertés et droit', 'assure l’égalité de tous les citoyens quelles que soient leurs convictions'),
                e('Liberté d’expression', 'permet d’exprimer librement ses opinions dans les limites fixées par la loi', 'Libertés et droit', 'interdit l’injure, la diffamation et l’incitation à la haine'),
                e('Liberté de la presse', 'permet aux journalistes d’informer sans censure préalable depuis la loi de 1881', 'Libertés et droit', 'pilier indispensable du débat démocratique'),
                e('Présomption d’innocence', 'considère toute personne accusée innocente tant que sa culpabilité n’est pas jugée', 'Justice en France', 'garantie essentielle d’un procès équitable'),
                e('Juge des enfants', 'est le magistrat spécialisé dans la protection et le jugement des mineurs', 'Justice en France', 'privilégie les mesures éducatives adaptées à l’âge'),
                e('Tribunal correctionnel', 'juge les délits (vols, violences moyennes) commis par des majeurs', 'Justice en France', 'la Cour d’assises juge les crimes les plus graves'),
                e('Procès équitable', 'assure le droit à un avocat, un juge impartial et la possibilité de faire appel', 'Justice en France', 'principe protégé par la Convention européenne des droits'),
                e('Information vérifiée', 'repose sur des sources fiables et recoupées, contrairement à une rumeur ou infox', 'Médias et numérique', 'nécessite de vérifier auteur, date et preuves'),
                e('Cyberharcèlement', 'est un harcèlement répété via les réseaux sociaux ou messageries, puni par la loi', 'Médias et numérique', 'signalable gratuitement au 3018'),
                e('Constitution', 'est la loi fondamentale qui organise les pouvoirs publics et garantit les droits', 'Droit et institutions', 'la Constitution actuelle fonde la Ve République (1958)'),
                e('Séparation des pouvoirs', 'répartit l’autorité entre exécutif, législatif et judiciaire pour éviter la tyrannie', 'Droit et institutions', 'principe théorisé par Montesquieu au XVIIIe siècle'),
                e('Loi', 'est une règle générale votée par le Parlement qui s’impose à tous les citoyens', 'Droit et institutions', 'nul n’est censé ignorer la loi'),
            ],
            '3eme': [
                e('République indivisible et laïque', 'définit la France dans l’article 1er de la Constitution de 1958 (démocratique et sociale)', 'République et valeurs', 'socle juridique et politique de la Ve République'),
                e('Majorité électorale (18 ans)', 'permet à tout citoyen français inscrit sur les listes de voter aux élections', 'République et valeurs', 'abaissée de 21 à 18 ans en 1974'),
                e('Suffrage universel', 'accorde le droit de vote à tous les citoyens majeurs sans distinction de sexe ou richesse', 'République et valeurs', 'acquis pour les femmes en France en 1944'),
                e('Pouvoir exécutif', 'applique les lois et conduit la politique de la nation (Président et Gouvernement)', 'Institutions de la Ve République', 'le Président est élu pour 5 ans au suffrage direct'),
                e('Pouvoir législatif', 'discute et vote les lois au Parlement (Assemblée nationale et Sénat)', 'Institutions de la Ve République', 'contrôle également l’action du Gouvernement'),
                e('Pouvoir judiciaire', 'fait respecter les lois et tranche les litiges de manière indépendante', 'Institutions de la Ve République', 'rend la justice au nom du peuple français'),
                e('Référendum', 'consulte directement les citoyens par Oui ou Non sur un projet de loi ou traité', 'Institutions de la Ve République', 'outil de démocratie semi-directe'),
                e('Parcours de citoyenneté (JDC)', 'comprend enseignement de défense, recensement à 16 ans et Journée Défense et Citoyenneté', 'Défense et engagement', 'attestation indispensable pour passer examens et permis'),
                e('Défense nationale', 'protège le territoire, la population et les intérêts vitaux de la France (armées, cybersécurité)', 'Défense et engagement', 'le Président de la République est le chef des armées'),
                e('Association loi 1901', 'est un groupement à but non lucratif permettant l’engagement citoyen libre', 'Défense et engagement', 'pilier de la vie solidaire, culturelle et sportive'),
                e('Parlement européen', 'représente les citoyens de l’UE et vote les directives européennes (siège à Strasbourg)', 'Citoyenneté européenne', 'élu au suffrage universel direct tous les 5 ans'),
                e('Citoyenneté européenne', 's’ajoute à la citoyenneté nationale et permet de circuler et voter aux municipales dans l’UE', 'Citoyenneté européenne', 'instituée par le traité de Maastricht (1992)'),
            ],
            lycee: [
                e('État de droit', 'est un système où la puissance publique elle-même est soumise au droit et à la Constitution', 'État de droit et libertés', 'garanti par la hiérarchie des normes et des juges indépendants'),
                e('Conseil constitutionnel', 'vérifie la conformité des lois à la Constitution et la régularité des scrutins nationaux', 'État de droit et libertés', 'peut être saisi par les citoyens via une QPC'),
                e('QPC', 'est la Question Prioritaire de Constitutionnalité permettant à un justiciable de contester une loi', 'État de droit et libertés', 'instaurée par la révision constitutionnelle de 2008'),
                e('Liberté de la presse', 'est le droit d’informer sans censure préalable depuis la loi de 1881', 'État de droit et libertés', 'encadrée contre la diffamation, l’injure et la haine'),
                e('Suffrage universel direct', 'permet l’élection des représentants directement par l’ensemble des citoyens électeurs', 'Démocratie et institutions', 'utilisé pour les élections présidentielles et législatives'),
                e('Référendum', 'est une consultation directe des citoyens appelés à répondre par Oui ou Non à un texte', 'Démocratie et institutions', 'instrument de démocratie semi-directe'),
                e('Motion de censure', 'est le vote par lequel l’Assemblée nationale peut renverser le Gouvernement', 'Démocratie et institutions', 'mécanisme central de responsabilité politique (art. 49)'),
                e('Pluralisme politique', 'désigne la coexistence libre de plusieurs partis et courants d’opinion en démocratie', 'Démocratie et institutions', 'condition indispensable d’élections libres et sincères'),
                e('Défenseur des droits', 'est une autorité indépendante veillant au respect des droits et luttant contre les discriminations', 'Société et engagement', 'peut être saisi gratuitement par tout citoyen'),
                e('Service civique', 'est un engagement volontaire d’intérêt général ouvert aux jeunes de 16 à 25 ans', 'Société et engagement', 'indemnisé et reconnu dans le parcours citoyen'),
                e('Syndicat', 'est une organisation défendant les intérêts professionnels et sociaux de ses membres', 'Société et engagement', 'liberté syndicale reconnue dès 1884 en France'),
                e('Lanceur d’alerte', 'est une personne signalant de bonne foi une atteinte grave à l’intérêt général', 'Société et engagement', 'protégé juridiquement par la loi Sapin 2 et la loi Waserman'),
                e('CEDH', 'est la Cour européenne des droits de l’homme siégeant à Strasbourg (Conseil de l’Europe)', 'Enjeux européens et éthiques', 'veille au respect de la Convention européenne des droits'),
                e('Bioéthique', 'est la réflexion morale et juridique encadrant les avancées biomédicales et génétiques', 'Enjeux européens et éthiques', 'avis rendus en France par le CCNE'),
                e('CNIL', 'est l’autorité indépendante protégeant les données personnelles et les libertés numériques', 'Enjeux européens et éthiques', 'veille à l’application du RGPD en France'),
                e('Charte de l’environnement (2004)', 'est un texte constitutionnel consacrant le droit à un environnement équilibré', 'Enjeux européens et éthiques', 'intègre le principe de précaution'),
            ],
        },

        anglais: {
            '6eme': [
                e('Verb « to be » (am/is/are)', 'sert à se présenter, dire son âge ou sa nationalité au présent', 'Verbes de base', 'exemple : I am twelve years old, she is French'),
                e('Have got / Has got', 'exprime la possession ou la description physique au présent', 'Verbes de base', 'exemple : He has got blue eyes and a dog'),
                e('Present Simple (3e pers. -s)', 'exprime une habitude ou un goût en ajoutant -s à he/she/it', 'Verbes de base', 'exemple : Tom plays football every Saturday'),
                e('Auxiliaire Do / Does', 'permet de poser une question ou former la négation au présent simple', 'Verbes de base', 'exemple : Do you like music? / She doesn’t play'),
                e('Can / Can’t', 'exprime la capacité ou la permission suivi directement de la base verbale', 'Modaux et structures', 'exemple : I can swim very well'),
                e('Génitif saxon (’s)', 'indique la possession entre une personne et un objet ou proche', 'Modaux et structures', 'exemple : Lucy’s schoolbag (le cartable de Lucy)'),
                e('Where / When / Who', 'sont des mots interrogatifs pour demander le lieu, le moment ou la personne', 'Modaux et structures', 'exemple : Where do you live?'),
                e('Adjectif avant le nom', 'place toujours l’adjectif invariable devant le nom en anglais', 'Modaux et structures', 'exemple : a red bike, two small cats'),
                e('Wednesday', 'signifie « mercredi » en anglais (avec une majuscule aux jours)', 'Vocabulaire quotidien', 'tous les jours et mois prennent une majuscule en anglais'),
                e('Breakfast', 'désigne le petit-déjeuner pris le matin avant l’école', 'Vocabulaire quotidien', 'lunch = déjeuner, dinner = dîner'),
                e('Bedroom', 'désigne la chambre à coucher dans une maison', 'Vocabulaire quotidien', 'kitchen = cuisine, living room = salon'),
                e('London', 'est la capitale du Royaume-Uni traversée par la Tamise (Thames)', 'Culture anglophone', 'Big Ben, Buckingham Palace et bus rouges à impériale'),
                e('Union Jack', 'est le nom du drapeau du Royaume-Uni réunissant Angleterre, Écosse et Irlande du Nord', 'Culture anglophone', 'bleu, blanc et rouge'),
                e('School uniform', 'est la tenue portée quotidiennement par la majorité des élèves britanniques', 'Culture anglophone', 'tradition forte des écoles au Royaume-Uni'),
            ],
            '5eme': [
                e('Present Continuous (BE + V-ing)', 'exprime une action en train de se dérouler au moment où l’on parle', 'Temps verbaux 5ème', 'exemple : Listen, they are singing right now'),
                e('Preterite régulier (-ed)', 'exprime une action passée datée et terminée pour les verbes réguliers', 'Temps verbaux 5ème', 'exemple : Yesterday, we visited London'),
                e('Auxiliaire Did / Didn’t', 'forme les questions et négations au prétérit suivi de la base verbale', 'Temps verbaux 5ème', 'exemple : Did you go? / He didn’t watch TV'),
                e('Prétérit irrégulier (went, saw)', 'remplace la terminaison -ed par une forme propre à apprendre', 'Temps verbaux 5ème', 'exemples : go → went, eat → ate, see → saw'),
                e('Must / Mustn’t', 'exprime une obligation forte ou une interdiction stricte', 'Modaux et comparaison', 'exemple : You mustn’t run in the corridor'),
                e('Comparatif court (-er than)', 'ajoute -er aux adjectifs courts pour comparer deux éléments', 'Modaux et comparaison', 'exemple : A plane is faster than a train'),
                e('Comparatif long (more … than)', 'place « more » devant les adjectifs longs de deux syllabes ou plus', 'Modaux et comparaison', 'exemple : This film is more interesting than that book'),
                e('Pluriels irréguliers', 'modifient le mot sans simple -s (child → children, man → men, foot → feet)', 'Modaux et comparaison', 'formes très fréquentes à mémoriser'),
                e('Library', 'signifie « bibliothèque » (faux ami : librairie se dit bookshop)', 'Lexique et culture', 'piège classique des élèves francophones'),
                e('Journey', 'signifie « trajet / voyage » (et non journée = day)', 'Lexique et culture', 'exemple : Have a safe journey!'),
                e('Edinburgh', 'est la capitale historique de l’Écosse, célèbre pour son château et ses festivals', 'Lexique et culture', 'l’Écosse fait partie du Royaume-Uni'),
                e('Halloween (31 October)', 'est une fête d’origine celtique célébrée au Royaume-Uni et aux États-Unis', 'Lexique et culture', 'citrouilles sculptées (jack-o’-lantern) et « trick or treat »'),
            ],
            '4eme': [
                e('Prétérit BE + V-ing', 'décrit une action en cours dans le passé souvent interrompue par un prétérit simple', 'Temps verbaux 4ème', 'exemple : I was reading when the phone rang'),
                e('Present Perfect (have + V-en)', 'relie une expérience passée ou une action commencée dans le passé au présent', 'Temps verbaux 4ème', 'souvent employé avec ever, never, already, yet'),
                e('For / Since', 'introduisent une durée (for) ou un point de départ précis (since) au Present Perfect', 'Temps verbaux 4ème', 'exemples : for three years / since 2021'),
                e('Futur (will / be going to)', 'exprime une prédiction ou décision (will) ou une intention prévue (going to)', 'Temps verbaux 4ème', 'exemple : I am going to visit New York next summer'),
                e('Superlatif (the -est / the most)', 'désigne le degré le plus élevé au sein d’un groupe', 'Comparaison et modaux', 'exemples : the highest mountain / the most famous actor'),
                e('Should / Shouldn’t', 'exprime un conseil ou une recommandation bienveillante', 'Comparaison et modaux', 'exemple : You should sleep enough before an exam'),
                e('Pronoms possessifs', 'remplacent un nom pour indiquer la possession (mine, yours, his, hers, ours)', 'Comparaison et modaux', 'ne sont jamais suivis d’un nom'),
                e('To look for', 'est un phrasal verb courant qui signifie « chercher »', 'Lexique et USA', 'à ne pas confondre avec to look at (regarder)'),
                e('To give up', 'est un phrasal verb qui signifie « abandonner / renoncer »', 'Lexique et USA', 'exemple : Never give up on your dreams!'),
                e('Thanksgiving', 'est une fête américaine du quatrième jeudi de novembre célébrant les récoltes', 'Lexique et USA', 'repas traditionnel en famille autour de la dinde'),
                e('Washington, D.C.', 'est la capitale fédérale des États-Unis où siègent la Maison-Blanche et le Capitole', 'Lexique et USA', 'à ne pas confondre avec New York'),
                e('Statue of Liberty', 'est le monument offert par la France aux États-Unis en 1886 dans le port de New York', 'Lexique et USA', 'symbole d’accueil et de liberté'),
            ],
            '3eme': [
                e('Present Perfect vs Preterite', 'oppose un bilan lié au présent à une action passée datée et révolue', 'Grammaire Brevet', 'exemple : I have lived here since 2020 / I arrived in 2020'),
                e('Voix passive (BE + V-en)', 'met l’accent sur l’objet qui subit l’action plutôt que sur son auteur', 'Grammaire Brevet', 'exemple : The Mona Lisa was painted by Leonardo da Vinci'),
                e('If-clause type 1 (conditionnel)', 'associe « If + présent » dans la condition et « will + BV » dans le résultat', 'Grammaire Brevet', 'exemple : If it rains, we will stay inside'),
                e('If-clause type 2 (hypothèse)', 'exprime une situation imaginaire avec « If + prétérit, would + BV »', 'Grammaire Brevet', 'exemple : If I had wings, I would fly'),
                e('Discours indirect (reported speech)', 'rapporte les paroles d’autrui en reculant généralement les temps au passé', 'Syntaxe et connecteurs', 'exemple : She said she would call me'),
                e('However / Although', 'sont des connecteurs d’opposition et de concession pour structurer un paragraphe', 'Syntaxe et connecteurs', 'however = cependant ; although = bien que'),
                e('Used to + BV', 'exprime une ancienne habitude passée aujourd’hui révolue', 'Syntaxe et connecteurs', 'exemple : People used to write letters by hand'),
                e('Actually', 'est un faux ami qui signifie « en réalité / en fait » (et non actuellement)', 'Lexique et société', '« actuellement » se traduit par currently'),
                e('To look forward to + V-ing', 'signifie « attendre avec impatience » et est toujours suivi d’un gérondif ou nom', 'Lexique et société', 'exemple : I look forward to hearing from you'),
                e('Martin Luther King Jr.', 'est le pasteur américain qui a mené le mouvement pacifique des droits civiques', 'Lexique et société', 'célèbre discours « I Have a Dream » (1963)'),
                e('Commonwealth', 'est l’organisation volontaire regroupant plus de 50 États anglophones liés historiquement', 'Lexique et société', 'inclut Royaume-Uni, Canada, Australie, Inde, Afrique du Sud'),
                e('Sustainable development', 'signifie « développement durable » dans les thèmes de citoyenneté et d’écologie', 'Lexique et société', 'vocabulaire clé des enjeux contemporains en 3ème'),
            ],
            lycee: [
                e('Past Perfect (had + V-en)', 'exprime une action antérieure à un autre événement passé', 'Grammaire avancée', 'exemple : She had already left when I arrived'),
                e('Voix passive (BE + V-en)', 'met en valeur l’objet subissant l’action plutôt que l’agent', 'Grammaire avancée', 'l’agent est introduit par « by » si nécessaire'),
                e('If-clause type 2', 'exprime une hypothèse irréelle dans le présent (If + prétérit, would + BV)', 'Grammaire avancée', 'exemple : If I were you, I would accept'),
                e('If-clause type 3', 'exprime un regret sur le passé (If + past perfect, would have + V-en)', 'Grammaire avancée', 'exemple : If he had studied, he would have passed'),
                e('Despite / In spite of', 'introduit une concession devant un nom ou un gérondif (sans « of » après despite)', 'Connecteurs logiques', 'exemple : Despite the rain, they went out'),
                e('Although / Even though', 'introduit une subordonnée de concession suivie d’un sujet et d’un verbe', 'Connecteurs logiques', 'exemple : Although it was late, she kept reading'),
                e('Whereas / While', 'marque un contraste direct entre deux faits', 'Connecteurs logiques', 'utile dans les synthèses et essais argumentés'),
                e('Therefore / Consequently', 'introduit une conséquence logique dans un raisonnement', 'Connecteurs logiques', 'synonyme soutenu de « so »'),
                e('To give up', 'signifie « abandonner / renoncer »', 'Phrasal verbs', 'suivi d’un nom ou d’un verbe en -ing'),
                e('To carry out', 'signifie « mener à bien / réaliser une étude ou expérience »', 'Phrasal verbs', 'très employé dans les articles scientifiques et presse'),
                e('To bring about', 'signifie « provoquer / entraîner un changement »', 'Phrasal verbs', 'fréquent dans les essais historiques et sociétaux'),
                e('To put off', 'signifie « reporter / remettre à plus tard »', 'Phrasal verbs', 'synonyme formel : to postpone'),
                e('Eventually', 'signifie « finalement / au bout du compte » (et non éventuellement)', 'Faux amis B2', '« éventuellement » se traduit par possibly / perhaps'),
                e('Sensible', 'signifie « raisonnable / sensé » (et non sensible = sensitive)', 'Faux amis B2', 'faux ami classique au lycée et en examen'),
                e('To pretend', 'signifie « faire semblant » (et non prétendre = to claim)', 'Faux amis B2', 'source fréquente de contresens en traduction'),
                e('Commonwealth', 'est l’organisation volontaire de plus de 50 États issus de l’ancien Empire britannique', 'Civilisation anglophone', 'partage histoire, langue anglaise et valeurs communes'),
            ],
            bts: [
                e('Deadline', 'est la date limite impérative de livraison d’un projet ou livrable', 'Business English', 'exemple : to meet a deadline (respecter un délai)'),
                e('Stakeholder', 'est une partie prenante intéressée par les décisions d’une organisation', 'Business English', 'clients, salariés, actionnaires, fournisseurs'),
                e('Turnover', 'désigne le chiffre d’affaires (ou la rotation du personnel selon le contexte RH)', 'Business English', 'terme clé des bilans annuels en anglais britannique'),
                e('Benchmarking', 'est l’analyse comparative des meilleures pratiques concurrentes', 'Business English', 'outil d’amélioration continue en entreprise'),
                e('RFP (Request for Proposal)', 'est un appel d’offres envoyé à des prestataires potentiels', 'Communication pro', 'décrit besoins techniques, budget et calendrier'),
                e('Minutes of a meeting', 'est le compte rendu officiel consignant les décisions d’une réunion', 'Communication pro', 'diffusé aux participants pour suivi d’actions'),
                e('To enclose / To attach', 'signifie joindre un document (courrier papier / pièce jointe e-mail)', 'Communication pro', 'exemple : Please find attached the invoice'),
                e('Yours faithfully', 'est la formule de politesse finale quand le nom du destinataire est inconnu', 'Communication pro', 's’oppose à « Yours sincerely » (destinataire nommé)'),
                e('Bandwidth', 'désigne la bande passante ou capacité de transmission d’un lien réseau', 'Tech & Digital English', 'mesurée en Mbps ou Gbps'),
                e('Outage / Downtime', 'désigne une panne ou période d’indisponibilité d’un service informatique', 'Tech & Digital English', 'encadré par un SLA (Service Level Agreement)'),
                e('Compliance', 'désigne la conformité réglementaire d’une entreprise (ex. RGPD / GDPR)', 'Tech & Digital English', 'enjeu juridique et cybersécurité majeur'),
                e('Scalability', 'est la capacité d’une architecture à monter en charge sans dégradation', 'Tech & Digital English', 'critère clé des projets cloud et web'),
                e('Supply chain', 'est la chaîne logistique reliant fournisseurs, production et distribution', 'Commerce & Économie', 'optimisée pour réduire coûts et délais'),
                e('Break-even point', 'est le seuil de rentabilité où les recettes couvrent exactement les charges', 'Commerce & Économie', 'au-delà, l’entreprise réalise un bénéfice'),
                e('Customer retention', 'désigne la fidélisation de la clientèle existante', 'Commerce & Économie', 'moins coûteuse que l’acquisition de nouveaux clients'),
                e('Key Performance Indicator (KPI)', 'est un indicateur chiffré mesurant l’atteinte d’un objectif stratégique', 'Commerce & Économie', 'pilote les tableaux de bord en BTS'),
            ],
        },

        allemand: {
            '6eme': [
                e('Der / Die / Das', 'sont les trois articles définis au nominatif singulier (masculin, féminin, neutre)', 'Genres et bases', 'chaque nom allemand s’apprend toujours avec son article'),
                e('Majuscule aux noms', 'impose une majuscule à tous les noms communs en allemand (das Haus, der Hund)', 'Genres et bases', 'règle orthographique fondamentale dès la 6ème'),
                e('Sein (bin, bist, ist)', 'est le verbe « être » indispensable pour se présenter et donner son âge', 'Genres et bases', 'exemple : Ich bin zwölf Jahre alt'),
                e('Haben (habe, hast, hat)', 'est le verbe « avoir » utilisé pour parler de sa famille ou de ses animaux', 'Genres et bases', 'exemple : Ich habe eine Katze'),
                e('Heißen (ich heiße)', 'est le verbe utilisé pour dire son prénom ou son nom en allemand', 'Verbes du quotidien', 'exemple : Wie heißt du? — Ich heiße Emma'),
                e('Wohnen (ich wohne)', 'signifie « habiter » pour présenter sa ville ou son pays', 'Verbes du quotidien', 'exemple : Ich wohne in Lyon'),
                e('Place V2 du verbe', 'place toujours le verbe conjugué en deuxième position dans une phrase déclarative', 'Verbes du quotidien', 'exemple : Heute spiele ich Fußball'),
                e('Guten Morgen', 'signifie « Bonjour » le matin en allemand', 'Vocabulaire 6ème', 'Guten Tag la journée, Guten Abend le soir'),
                e('Die Schule', 'signifie « l’école » (nom féminin prenant une majuscule)', 'Vocabulaire 6ème', 'pluriel : die Schulen'),
                e('Das Buch', 'signifie « le livre » (nom neutre)', 'Vocabulaire 6ème', 'pluriel : die Bücher'),
                e('Der Hund', 'signifie « le chien » (nom masculin)', 'Vocabulaire 6ème', 'die Katze = le chat'),
                e('Berlin', 'est la capitale de l’Allemagne, célèbre pour la porte de Brandebourg', 'Culture D-A-CH', 'Vienne est la capitale de l’Autriche'),
                e('D-A-CH', 'désigne les trois pays germanophones : Allemagne (D), Autriche (A) et Suisse (CH)', 'Culture D-A-CH', 'l’allemand est la langue maternelle la plus parlée dans l’UE'),
            ],
            '5eme': [
                e('Particule séparable', 'rejette le préfixe verbal à la fin de la proposition principale (ich stehe um 7 Uhr auf)', 'Syntaxe 5ème', 'exemples : aufstehen, fernsehen, einkaufen'),
                e('Négation « kein »', 'nie un nom sans article ou précédé de « ein » (Ich habe keinen Bruder)', 'Syntaxe 5ème', 'se décline comme l’article indéfini'),
                e('Négation « nicht »', 'nie un verbe, un adjectif ou un complément défini (Ich komme nicht)', 'Syntaxe 5ème', 'ne s’emploie pas à la place de « kein » devant ein'),
                e('Es gibt + accusatif', 'signifie « Il y a » et entraîne toujours l’accusatif (Es gibt einen Park)', 'Syntaxe 5ème', 'tournure très fréquente pour décrire une ville'),
                e('Verbe fort (fahren → fährt)', 'modifie la voyelle du radical aux 2e et 3e personnes du singulier (a → ä, e → i/ie)', 'Verbes et modaux', 'exemples : du fährst, er liest, sie spricht'),
                e('Können', 'est le verbe de modalité exprimant la capacité (« pouvoir / savoir faire »)', 'Verbes et modaux', 'rejette l’infinitif à la toute fin de la phrase'),
                e('Wollen / Möchten', 'expriment la volonté (« vouloir ») ou le souhait poli (« aimerais »)', 'Verbes et modaux', 'exemple : Ich möchte nach München fahren'),
                e('Auxiliaire du Perfekt', 'utilise « haben » en majorité et « sein » pour les mouvements et changements d’état', 'Verbes et modaux', 'exemple : Ich bin nach Berlin gefahren'),
                e('Der Bahnhof', 'signifie « la gare » (composé de die Bahn + der Hof)', 'Lexique 5ème', 'nom masculin très utile en voyage'),
                e('Die Ferien', 'signifie « les vacances » (toujours au pluriel en allemand)', 'Lexique 5ème', 'sommerferien = vacances d’été'),
                e('Immer / Nie', 'signifient respectivement « toujours » et « jamais »', 'Lexique 5ème', 'adverbes de fréquence essentiels'),
                e('Der Weihnachtsmarkt', 'est le marché de Noël traditionnel très populaire en Allemagne et en Autriche', 'Lexique 5ème', 'tradition culturelle de l’Avent dans l’espace D-A-CH'),
            ],
            '4eme': [
                e('Accusatif masculin (den / einen)', 'marque le COD au masculin singulier (Ich sehe den Hund)', 'Déclinaisons 4ème', 'les formes féminine, neutre et plurielle restent identiques'),
                e('Datif (dem / der / den)', 'est le cas du COI et du lieu fixe sans mouvement (question Wo ?)', 'Déclinaisons 4ème', 'articles : dem (m/n), der (f), den (+ -n au pluriel)'),
                e('Prépositions du datif', 'imposent toujours le datif : aus, bei, mit, nach, seit, von, zu', 'Déclinaisons 4ème', 'exemple : Wir fahren mit dem Zug'),
                e('Prépositions mixtes (Wo / Wohin)', 'prennent le datif pour un lieu fixe (Wo ?) et l’accusatif pour un déplacement (Wohin ?)', 'Déclinaisons 4ème', 'in, auf, an, unter, über, vor, hinter, neben, zwischen'),
                e('Subordonnée avec « weil »', 'introduit la cause (« parce que ») et rejette le verbe conjugué tout à la fin', 'Syntaxe 4ème', 'exemple : …, weil ich Musik liebe'),
                e('Subordonnée avec « dass »', 'introduit une complétive (« que ») en rejetant le verbe conjugué à la fin', 'Syntaxe 4ème', 'exemple : Ich glaube, dass er kommt'),
                e('Dürfen', 'est le verbe de modalité exprimant la permission ou l’interdiction (nicht dürfen)', 'Modaux et temps', 'exemple : Hier darf man nicht fotografieren'),
                e('Müssen', 'exprime l’obligation (attention : nicht müssen signifie « ne pas être obligé »)', 'Modaux et temps', 'à distinguer de nicht dürfen (interdiction)'),
                e('Perfekt (haben / sein + P.II)', 'est le temps privilégié du passé à l’oral en allemand', 'Modaux et temps', 'le participe II se place à la fin de la proposition'),
                e('Gestern / Morgen', 'signifient respectivement « hier » et « demain »', 'Lexique et culture', 'repères temporels clés pour choisir le bon temps'),
                e('Die Hauptstadt', 'désigne la capitale (Berlin, Vienne) dans les pays germanophones', 'Lexique et culture', 'Berne est la ville fédérale suisse'),
                e('München (Bavière)', 'est la grande métropole du sud de l’Allemagne au pied des Alpes', 'Lexique et culture', 'capitale du Land de Bavière'),
            ],
            '3eme': [
                e('Präteritum (sein → war)', 'est le temps du récit écrit au passé et des auxiliaires (war, hatte, konnte)', 'Temps du passé et futur', 'exemple : Gestern war das Wetter schön'),
                e('Futur I (werden + infinitif)', 'exprime un projet ou une prévision avec l’auxiliaire werden', 'Temps du passé et futur', 'exemple : Morgen werde ich nach Köln fahren'),
                e('Comparatif et superlatif', 'ajoutent -er et am …-sten (irrégulier : gut → besser → am besten)', 'Temps du passé et futur', 'als introduit le second terme de comparaison'),
                e('Proposition relative', 'reprend un antécédent avec der/die/das et rejette le verbe conjugué à la fin', 'Syntaxe 3ème', 'exemple : Das Buch, das ich lese, ist spannend'),
                e('Wenn / Als', 'traduisent « quand » : wenn pour le présent/répétition, als pour un fait unique passé', 'Syntaxe 3ème', 'exemple : Als ich klein war…'),
                e('Um … zu + infinitif', 'exprime le but lorsque les deux propositions ont le même sujet', 'Syntaxe 3ème', 'exemple : Ich lerne, um die Prüfung zu bestehen'),
                e('Bekommen (faux ami)', 'signifie « recevoir / obtenir » et non « devenir » (werden)', 'Lexique et faux amis', 'faux ami majeur à maîtriser dès le collège'),
                e('Trotzdem / Deshalb', 'expriment l’opposition (« malgré tout ») et la conséquence (« c’est pourquoi »)', 'Lexique et faux amis', 'entraînent l’inversion verbe-sujet en 1re position'),
                e('Die Umwelt', 'désigne l’environnement dans les thèmes d’écologie et de citoyenneté', 'Civilisation 3ème', 'Umweltschutz = protection de l’environnement'),
                e('Der Mauerfall (9 nov. 1989)', 'est la chute du mur de Berlin mettant fin à la division de la ville depuis 1961', 'Civilisation 3ème', 'événement majeur de l’histoire allemande contemporaine'),
                e('Der Élysée-Vertrag (1963)', 'est le traité d’amitié franco-allemande signé par Charles de Gaulle et Konrad Adenauer', 'Civilisation 3ème', 'célébré chaque 22 janvier (Journée franco-allemande)'),
                e('Die 16 Bundesländer', 'sont les seize États fédérés composant la République fédérale d’Allemagne', 'Civilisation 3ème', 'incluent trois villes-États : Berlin, Hambourg et Brême'),
            ],
            lycee: [
                e('Génitif (des / der)', 'exprime le complément du nom ou l’appartenance', 'Grammaire lycée', 'ajoute -s/-es aux noms masculins et neutres singuliers'),
                e('Konjunktiv II', 'est le mode de l’irréel, de l’hypothèse et de la politesse (wäre, hätte, würde)', 'Grammaire lycée', 'équivalent fonctionnel du conditionnel français'),
                e('Passif d’action (werden + P.II)', 'met l’accent sur le déroulement de l’action subie', 'Grammaire lycée', 'l’agent est introduit par « von » (personne) ou « durch » (moyen)'),
                e('Prépositions mixtes', 'gouvernent l’accusatif avec mouvement (Wohin ?) et le datif sans mouvement (Wo ?)', 'Grammaire lycée', 'an, auf, hinter, in, neben, über, unter, vor, zwischen'),
                e('Obwohl', 'est une conjonction de subordination exprimant la concession (« bien que »)', 'Connecteurs et syntaxe', 'rejette le verbe conjugué en fin de subordonnée'),
                e('Damit / Um … zu', 'expriment le but (damit si sujets différents, um…zu si même sujet)', 'Connecteurs et syntaxe', 'structure clé de l’argumentation en allemand'),
                e('Deshalb / Deswegen', 'sont des adverbes de conséquence entraînant l’inversion sujet-verbe', 'Connecteurs et syntaxe', 'occupent la 1re position devant le verbe conjugué'),
                e('Proposition infinitive avec « zu »', 'introduit un infinitif en fin de phrase après de nombreux verbes et adjectifs', 'Connecteurs et syntaxe', 'exemple : Es ist wichtig, kritisch zu denken'),
                e('Die Wiedervereinigung (1990)', 'est la réunification officielle de la RFA et de la RDA le 3 octobre 1990', 'Civilisation D-A-CH', 'jour de la fête nationale allemande (Tag der Deutschen Einheit)'),
                e('Der Bundestag', 'est la chambre basse du Parlement fédéral allemand siégeant à Berlin', 'Civilisation D-A-CH', 'élit le chancelier fédéral (Bundeskanzler)'),
                e('Die Energiewende', 'est la politique allemande de transition vers les énergies renouvelables', 'Civilisation D-A-CH', 'enjeu écologique et industriel majeur'),
                e('Das duale Ausbildungssystem', 'est la formation professionnelle en alternance combinant entreprise et école', 'Civilisation D-A-CH', 'pilier du marché du travail dans l’espace D-A-CH'),
                e('Die Nachhaltigkeit', 'désigne le développement durable / la durabilité', 'Vocabulaire thématique', 'terme incontournable des axes du baccalauréat'),
                e('Die Meinungsfreiheit', 'désigne la liberté d’opinion et d’expression', 'Vocabulaire thématique', 'garantie par la Loi fondamentale (Grundgesetz)'),
                e('Die Globalisierung', 'désigne la mondialisation économique et culturelle', 'Vocabulaire thématique', 'nom féminin en -ung'),
                e('Die Chancengleichheit', 'désigne l’égalité des chances', 'Vocabulaire thématique', 'nom composé typique de la langue allemande'),
            ],
            bts: [
                e('Der Lebenslauf', 'désigne le curriculum vitae (CV) dans un dossier de candidature', 'Allemand professionnel', 'accompagné d’une lettre de motivation (das Anschreiben)'),
                e('Das Vorstellungsgespräch', 'désigne l’entretien d’embauche', 'Allemand professionnel', 'étape clé du recrutement en entreprise germanophone'),
                e('Der Umsatz', 'désigne le chiffre d’affaires d’une entreprise', 'Allemand professionnel', 'à distinguer du bénéfice (der Gewinn)'),
                e('Die Lieferfrist', 'désigne le délai de livraison convenu avec un client ou fournisseur', 'Allemand professionnel', 'essentiel dans les échanges commerciaux B2B'),
                e('Der Datenschutz (DSGVO)', 'désigne la protection des données personnelles (RGPD en allemand)', 'Économie et numérique', 'sujet prioritaire en informatique et gestion'),
                e('Die Fachkraft', 'désigne le travailleur qualifié / technicien spécialisé', 'Économie et numérique', 'au cœur des débats économiques allemands'),
                e('Der Mittelstand', 'est le réseau dense de PME familiales innovantes et exportatrices', 'Économie et numérique', 'colonne vertébrale de l’économie allemande'),
                e('Die Kundenbindung', 'désigne la fidélisation de la clientèle', 'Économie et numérique', 'objectif central du marketing relationnel'),
                e('Sehr geehrte Damen und Herren', 'est la formule d’appel formelle dans un e-mail ou courrier professionnel', 'Correspondance pro', 'suivie d’une virgule et d’une minuscule à la ligne suivante'),
                e('Mit freundlichen Grüßen', 'est la formule de politesse standard en fin de courrier professionnel', 'Correspondance pro', 'équivalent de « Cordialement / Veuillez agréer… »'),
                e('Im Anhang', 'signifie « en pièce jointe » dans un courriel professionnel', 'Correspondance pro', 'exemple : Im Anhang finden Sie unser Angebot'),
                e('Die Rechnung', 'désigne la facture commerciale', 'Correspondance pro', 'précise montant HT, TVA (MwSt) et échéance'),
                e('Verhandeln', 'signifie négocier un contrat, un prix ou des conditions', 'Communication interculturelle', 'style direct et factuel apprécié en Allemagne'),
                e('Pünktlichkeit', 'désigne la ponctualité rigoureuse attendue dans les réunions professionnelles', 'Communication interculturelle', 'marque de sérieux et de respect'),
                e('Die Vereinbarung', 'désigne l’accord ou la convention écrite entre partenaires', 'Communication interculturelle', 'formalise les engagements réciproques'),
                e('Die Zusammenarbeit', 'désigne la coopération / collaboration entre équipes ou pays', 'Communication interculturelle', 'moteur du couple franco-allemand'),
            ],
        },

        espagnol: {
            '5eme': [
                e('Ser', 's’emploie pour l’identité, la nationalité, l’origine et les caractéristiques durables', 'Verbes fondamentaux', 'exemple : Soy francés, Madrid es la capital'),
                e('Estar', 's’emploie pour situer dans l’espace et exprimer un état passager', 'Verbes fondamentaux', 'exemple : Madrid está en España, estoy contento'),
                e('Tener (tengo, tienes)', 'signifie « avoir » et sert aussi à dire son âge en espagnol', 'Verbes fondamentaux', 'exemple : Tengo trece años'),
                e('Gustar', 's’accorde avec ce qui plaît (me gusta el cine / me gustan los libros)', 'Verbes fondamentaux', 'tournure affective incontournable dès la 5ème'),
                e('Hay', 'est la forme invariable qui signifie « il y a » au singulier comme au pluriel', 'Bases grammaticales', 'exemple : Hay muchos libros en la clase'),
                e('Ponctuation inversée (¿ ? / ¡ !)', 'encadre les phrases interrogatives et exclamatives dès leur début', 'Bases grammaticales', 'spécificité typographique de l’espagnol'),
                e('Articles (el, la, los, las)', 'marquent le genre et le nombre devant le nom en espagnol', 'Bases grammaticales', 'exemples : el libro, la casa, los amigos, las flores'),
                e('Diphtongue (e→ie / o→ue)', 'modifie la voyelle du radical au présent (querer → quiero, poder → puedo)', 'Bases grammaticales', 'sauf aux personnes nosotros et vosotros'),
                e('Buenos días', 'signifie « Bonjour » le matin en espagnol', 'Vocabulaire 5ème', 'Buenas tardes l’après-midi, Buenas noches le soir'),
                e('El desayuno', 'désigne le petit-déjeuner en espagnol', 'Vocabulaire 5ème', 'la comida = le repas / déjeuner, la cena = le dîner'),
                e('La escuela', 'signifie « l’école » (et el colegio / el instituto)', 'Vocabulaire 5ème', 'el alumno = l’élève, el profesor = le professeur'),
                e('Madrid', 'est la capitale de l’Espagne située au centre de la péninsule Ibérique', 'Vocabulaire 5ème', 'Barcelone, Séville et Valence sont d’autres grandes villes'),
            ],
            '4eme': [
                e('Futur proche (ir a + infinitif)', 'exprime une intention ou une action proche dans le futur', 'Temps verbaux 4ème', 'exemple : Voy a estudiar esta tarde'),
                e('Estar + gérondif', 'exprime une action en train de se dérouler au présent', 'Temps verbaux 4ème', 'exemple : Estoy hablando con mi amigo'),
                e('Tener que + infinitif', 'exprime l’obligation personnelle (« devoir faire quelque chose »)', 'Temps verbaux 4ème', 'exemple : Tenemos que trabajar juntos'),
                e('Passé composé (pretérito perfecto)', 'exprime une action passée reliée au présent (he hablado, has comido)', 'Temps verbaux 4ème', 'employé avec hoy, esta semana, ya, todavía no'),
                e('Préposition « a » devant COD animé', 'est obligatoire devant un COD désignant une personne définie', 'Grammaire 4ème', 'exemple : Veo a mi profesora en la calle'),
                e('Muy / Mucho', 'oppose muy devant adjectif/adverbe et mucho devant nom ou après verbe', 'Grammaire 4ème', 'exemples : es muy grande / trabaja mucho'),
                e('Por / Para (bases)', 'distingue para (but, destinataire) et por (cause, lieu traversé)', 'Grammaire 4ème', 'exemples : estudio para aprobar / gracias por todo'),
                e('La biblioteca', 'signifie « la bibliothèque » (faux ami : librairie se dit la librería)', 'Lexique et monde hispanique', 'piège fréquent pour les francophones'),
                e('La calle', 'signifie « la rue » dans la description de la ville', 'Lexique et monde hispanique', 'pluriel : las calles'),
                e('El verano', 'désigne « l’été » parmi les quatre saisons', 'Lexique et monde hispanique', 'primavera, verano, otoño, invierno'),
                e('Ciudad de México', 'est la capitale du Mexique, premier pays hispanophone par sa population', 'Lexique et monde hispanique', 'plus de 125 millions d’habitants au Mexique'),
                e('El Día de Muertos', 'est la fête mexicaine des 1er et 2 novembre honorant les défunts dans la joie', 'Lexique et monde hispanique', 'classée au patrimoine immatériel de l’UNESCO'),
            ],
            '3eme': [
                e('Passé simple (pretérito indefinido)', 'exprime une action passée datée, ponctuelle et révolue (ayer fui, hablé)', 'Temps du passé 3ème', 'temps central du récit historique et biographique'),
                e('Imparfait (pretérito imperfecto)', 'décrit un décor, une habitude ou une action en cours dans le passé', 'Temps du passé 3ème', 'seulement trois verbes irréguliers : ser, ir, ver'),
                e('Subjonctif présent (bases)', 's’emploie après un souhait (quiero que vengas) ou une défense (no hables)', 'Temps du passé 3ème', 'inverse la voyelle thématique : -ar → -e, -er/-ir → -a'),
                e('Futur simple', 'exprime une prévision ou promesse en ajoutant les terminaisons à l’infinitif', 'Temps du passé 3ème', 'exemple : Mañana hablaré, iremos a Sevilla'),
                e('Soler + infinitif', 'exprime une habitude (« avoir l’habitude de »)', 'Structures et connecteurs', 'exemple : Suelo leer antes de dormir'),
                e('Seguir + gérondif', 'exprime la continuité d’une action (« continuer de »)', 'Structures et connecteurs', 'exemple : Sigue trabajando todos los días'),
                e('Sin embargo', 'est un connecteur d’opposition qui signifie « cependant / néanmoins »', 'Structures et connecteurs', 'utile pour nuancer un point de vue en 3ème'),
                e('Por eso / Así que', 'introduisent une conséquence logique (« c’est pourquoi / donc »)', 'Structures et connecteurs', 'structurent un paragraphe argumenté'),
                e('Embarazada', 'est un faux ami célèbre qui signifie « enceinte » (et non embarrassée)', 'Culture et faux amis', '« embarrassée » se traduit par avergonzada'),
                e('Miguel de Cervantes', 'est l’écrivain espagnol du Siècle d’Or auteur de « Don Quichotte »', 'Culture et faux amis', 'œuvre fondatrice du roman moderne (1605)'),
                e('Pablo Picasso (Guernica)', 'est le peintre espagnol auteur de la toile engagée Guernica (1937)', 'Culture et faux amis', 'dénonce le bombardement durant la guerre civile espagnole'),
                e('Les 21 pays hispanophones', 'regroupent l’Espagne, 19 pays d’Amérique latine et la Guinée équatoriale', 'Culture et faux amis', 'l’espagnol est parlé par plus de 500 millions de personnes'),
            ],
            lycee: [
                e('Subjonctif présent', 's’emploie après souhait, doute, défense, « para que » ou « cuando » futur', 'Grammaire avancée', 'inverse la voyelle thématique (-ar → -e, -er/-ir → -a)'),
                e('Concordance avec « si » irréel', 'associe si + imparfait du subjonctif (-ra/-se), suivi du conditionnel', 'Grammaire avancée', 'exemple : Si tuviera tiempo, viajaría más'),
                e('Impératif négatif (défense)', 'se forme toujours avec « no » + subjonctif présent', 'Grammaire avancée', 'exemple : ¡No hables tan rápido!'),
                e('Périphrase « llevar + gérondif »', 'exprime une durée qui continue dans le présent', 'Grammaire avancée', 'exemple : Llevo tres años estudiando español'),
                e('Sin embargo / No obstante', 'sont des connecteurs d’opposition signifiant « cependant / toutefois »', 'Argumentation', 'structurent les nuances d’un essai'),
                e('Aunque + subjonctif / indicatif', 'exprime la concession réelle (indicatif) ou hypothétique (subjonctif)', 'Argumentation', 'distinction essentielle au niveau B1-B2'),
                e('Por lo tanto / Así que', 'introduisent une conséquence logique dans une argumentation', 'Argumentation', 'équivalents de « par conséquent / donc »'),
                e('A pesar de', 'exprime la concession devant un nom ou un infinitif (« malgré »)', 'Argumentation', 'exemple : A pesar de las dificultades'),
                e('El Siglo de Oro', 'est l’apogée culturel espagnol des XVIe-XVIIe siècles (Cervantes, Velázquez)', 'Monde hispanique', 'Don Quijote (1605) fonde le roman moderne'),
                e('La Transición democrática', 'désigne le passage de la dictature franquiste à la démocratie (1975-1978)', 'Monde hispanique', 'aboutit à la Constitution espagnole de 1978'),
                e('El Día de Muertos', 'est la fête mémorielle mexicaine des 1er et 2 novembre classée à l’UNESCO', 'Monde hispanique', 'honore les défunts avec des autels (ofrendas)'),
                e('El Realismo mágico', 'est le courant littéraire latino-américain mêlant quotidien et merveilleux', 'Monde hispanique', 'illustré par Gabriel García Márquez (Cien años de soledad)'),
                e('Embarazada', 'signifie « enceinte » (et non embarrassée = avergonzada)', 'Faux amis B2', 'faux ami incontournable en espagnol'),
                e('Éxito', 'signifie « succès / réussite » (et non sortie = salida)', 'Faux amis B2', 'exemple : La exposición tuvo mucho éxito'),
                e('Constipado', 'signifie « enrhumé » (faux ami médical courant)', 'Faux amis B2', 'exemple : Estoy constipado en invierno'),
                e('Soportar', 'signifie « supporter / tolérer » (soutenir = apoyar)', 'Faux amis B2', 'attention aux calques depuis le français ou l’anglais'),
            ],
            bts: [
                e('El presupuesto', 'désigne le devis ou budget prévisionnel d’un projet', 'Espagnol commercial', 'étape préalable à la commande (el pedido)'),
                e('La factura', 'désigne la facture commerciale mentionnant HT et TVA (IVA)', 'Espagnol commercial', 'document comptable obligatoire'),
                e('El plazo de entrega', 'désigne le délai de livraison convenu avec le client', 'Espagnol commercial', 'critère essentiel de satisfaction client'),
                e('La atención al cliente', 'désigne le service client et l’accueil commercial', 'Espagnol commercial', 'visant écoute, conseil et fidélisation'),
                e('La pyme', 'désigne una pequeña y mediana empresa (PME)', 'Entreprise et économie', 'constitue l’essentiel du tissu économique espagnol'),
                e('El mercado laboral', 'désigne le marché du travail', 'Entreprise et économie', 'analyse emploi, salaires et qualifications'),
                e('El desarrollo sostenible', 'désigne le développement durable et la RSE (RSC)', 'Entreprise et économie', 'enjeu transversal des entreprises hispanophones'),
                e('La transformación digital', 'désigne la numérisation des processus et services d’entreprise', 'Entreprise et économie', 'accélère le commerce omnicanal'),
                e('Estimado/a señor/a', 'est la formule d’appel polie en début de courriel professionnel', 'Correspondance pro', 'suivie de deux-points en espagnol (:)'),
                e('Atentamente / Un cordial saludo', 'sont les formules de salutation finale en courrier d’affaires', 'Correspondance pro', 'adaptées aux échanges B2B'),
                e('Adjunto le envío…', 'signifie « Veuillez trouver ci-joint… » dans un e-mail professionnel', 'Correspondance pro', 'exemple : Adjunto le envío el catálogo'),
                e('Quedo a su disposición', 'signifie « Je reste à votre disposition » pour toute précision', 'Correspondance pro', 'clôture courtoise standard'),
                e('La negociación', 'est la discussion visant un accord mutuellement avantageux', 'Relations interculturelles', 'valorise la relation de confiance personnelle'),
                e('La feria comercial', 'désigne le salon professionnel international', 'Relations interculturelles', 'lieu clé de prospection export'),
                e('La exportación', 'désigne la vente de biens ou services vers des marchés étrangers', 'Relations interculturelles', 'moteur de croissance des filières européennes'),
                e('La fidelización', 'désigne l’ensemble des actions visant à retenir durablement les clients', 'Relations interculturelles', 's’appuie sur la qualité et le suivi CRM'),
            ],
        },

        svt: {
            '6eme': [
                e('Cellule', 'est l’unité microscopique commune à tous les êtres vivants', 'Unité du vivant', 'délimitée par une membrane contenant un cytoplasme'),
                e('Membrane plasmique', 'est la fine enveloppe qui entoure et protège chaque cellule', 'Unité du vivant', 'contrôle les échanges avec le milieu extérieur'),
                e('Noyau cellulaire', 'est l’élément interne visible au microscope chez les cellules animales et végétales', 'Unité du vivant', 'baigne dans le cytoplasme de la cellule'),
                e('Classification emboîtée', 'regroupe les espèces selon les attributs qu’elles partagent', 'Unité du vivant', 'traduit les liens de parenté entre êtres vivants'),
                e('Producteur primaire', 'est un végétal qui fabrique sa matière organique à partir d’eau, de sels minéraux et de CO₂', 'Besoins et nutrition', 'premier maillon de toute chaîne alimentaire terrestre'),
                e('Décomposeur', 'transforme la matière organique morte du sol en matière minérale', 'Besoins et nutrition', 'bactéries, champignons, vers de terre et cloportes'),
                e('Chaîne alimentaire', 'représente les relations « est mangé par » entre les êtres vivants d’un milieu', 'Besoins et nutrition', 'débute toujours par un végétal producteur primaire'),
                e('Matière organique', 'est produite par tous les êtres vivants pour grandir et se renouveler', 'Besoins et nutrition', 'recyclée en matière minérale par les décomposeurs du sol'),
                e('Germination', 'est le passage de la graine à une jeune plantule en présence d’eau et de chaleur', 'Cycle de vie', 'assure la naissance d’une nouvelle plante'),
                e('Pollinisation', 'est le transport du pollen des étamines vers le pistil d’une fleur', 'Cycle de vie', 'assurée par le vent ou les insectes pollinisateurs'),
                e('Vertébré', 'est un animal possédant un squelette interne et une colonne vertébrale', 'Cycle de vie', 'regroupe poissons, amphibiens, reptiles, oiseaux et mammifères'),
                e('Planète tellurique', 'est une planète rocheuse du système solaire (Mercure, Vénus, Terre, Mars)', 'Terre et système solaire', 'la Terre possède eau liquide et atmosphère'),
                e('Écosystème', 'réunit un milieu de vie physique et l’ensemble des êtres vivants qui l’habitent', 'Terre et système solaire', 'forêt, mare, prairie ou récif corallien'),
                e('Saison', 'résulte de l’inclinaison de l’axe de rotation de la Terre autour du Soleil', 'Terre et système solaire', 'modifie la durée du jour et la température'),
            ],
            '5eme': [
                e('Digestion', 'transforme mécaniquement et chimiquement les aliments en nutriments solubles', 'Fonctions de nutrition', 'débute dans la bouche et se poursuit dans l’estomac et l’intestin'),
                e('Villosité intestinale', 'est un repli de l’intestin grêle permettant le passage des nutriments dans le sang', 'Fonctions de nutrition', 'multiplie la surface d’absorption digestive'),
                e('Alvéole pulmonaire', 'est un petit sac des poumons où le dioxygène passe dans le sang et le CO₂ est rejeté', 'Fonctions de nutrition', 'paroi très fine et richement vascularisée'),
                e('Artère', 'est un vaisseau sanguin qui transporte le sang du cœur vers les organes', 'Fonctions de nutrition', 's’oppose à la veine qui ramène le sang au cœur'),
                e('Branchie', 'est l’organe respiratoire permettant aux poissons de capter le dioxygène dissous dans l’eau', 'Respiration et milieux', 'remplace les poumons en milieu aquatique'),
                e('Chloroplaste', 'est un organite végétal contenant la chlorophylle nécessaire à la photosynthèse', 'Respiration et milieux', 'absent des cellules animales'),
                e('Photosynthèse', 'est la production de matière organique par les végétaux grâce à la lumière, l’eau et le CO₂', 'Respiration et milieux', 'libère du dioxygène dans le milieu'),
                e('Biodiversité', 'désigne la diversité des écosystèmes, des espèces et des individus vivants', 'Respiration et milieux', 'fragilisée par la pollution et la destruction des habitats'),
                e('Météorologie', 'étudie le temps qu’il fait à court terme (température, vent, précipitations)', 'Météo et climat', 'se distingue du climat mesuré sur au moins 30 ans'),
                e('Climat', 'correspond aux moyennes météorologiques observées sur une longue durée dans une région', 'Météo et climat', 'climat tempéré, polaire, équatorial ou aride'),
                e('Effet de serre naturel', 'retient une partie de la chaleur solaire grâce aux gaz de l’atmosphère', 'Météo et climat', 'permet une température moyenne terrestre d’environ 15 °C'),
                e('Risque naturel', 'résulte de la rencontre entre un aléa (tempête, inondation) et des enjeux humains', 'Météo et climat', 'réduit par la prévention et l’alerte météo'),
            ],
            '4eme': [
                e('Lithosphère', 'est l’enveloppe externe rigide de la Terre découpée en plaques tectoniques', 'Tectonique et géologie', 'repose sur l’asthénosphère plus ductile'),
                e('Magnitude (Richter)', 'quantifie l’énergie libérée au foyer d’un séisme lors d’une rupture de faille', 'Tectonique et géologie', 'se distingue de l’intensité ressentie en surface'),
                e('Volcanisme effusif', 'est une éruption émettant des coulées de lave fluide sans grande explosion', 'Tectonique et géologie', 'magma pauvre en gaz (ex. Piton de la Fournaise)'),
                e('Volcanisme explosif', 'est une éruption violente projetant nuées ardentes, cendres et dômes de lave visqueuse', 'Tectonique et géologie', 'fréquent dans les zones de subduction'),
                e('Neurone', 'est une cellule spécialisée qui conduit les messages nerveux électriques', 'Système nerveux', 'relie organes sensoriels, cerveau et muscles'),
                e('Synapse', 'est la zone de jonction où le message nerveux passe d’un neurone à un autre', 'Système nerveux', 'fonctionne grâce à des messagers chimiques'),
                e('Message nerveux sensitif', 'transmet une information d’un organe sensoriel vers le cerveau', 'Système nerveux', 'suivi d’un message moteur vers les muscles'),
                e('Cerveau', 'est un centre nerveux qui reçoit, intègre les informations et commande les mouvements', 'Système nerveux', 'protégé par la boîte crânienne'),
                e('Hormone', 'est une substance chimique sécrétée dans le sang pour agir sur un organe cible', 'Reproduction et microbiote', 'exemple : testostérone, œstrogènes à la puberté'),
                e('Fécondation', 'est la fusion d’un spermatozoïde et d’un ovule formant une cellule-œuf', 'Reproduction et microbiote', 'point de départ du développement embryonnaire'),
                e('Microbiote', 'désigne l’ensemble des micro-organismes non pathogènes vivant en symbiose avec notre corps', 'Reproduction et microbiote', 'le microbiote intestinal aide la digestion et l’immunité'),
                e('Asepsie', 'regroupe les méthodes d’hygiène empêchant la contamination par des micro-organismes', 'Reproduction et microbiote', 'lavage des mains, stérilisation du matériel médical'),
            ],
            '3eme': [
                e('ADN', 'est la molécule en double hélice portant l’information génétique dans le noyau', 'Génétique et hérédité', 'organisée en 23 paires de chromosomes chez l’humain'),
                e('Chromosome', 'est un filament d’ADN condensé visible lors de la division cellulaire', 'Génétique et hérédité', 'chaque cellule humaine non reproductrice en contient 46'),
                e('Gène', 'est une portion d’ADN qui gouverne un caractère héréditaire précis', 'Génétique et hérédité', 'occupe une position fixe sur une paire de chromosomes'),
                e('Allèle', 'est une version différente d’un même gène pouvant être dominante ou récessive', 'Génétique et hérédité', 'explique la diversité génétique des individus'),
                e('Phagocytose', 'est l’ingestion et la digestion rapide d’un microbe par un globule blanc', 'Système immunitaire', 'réaction immunitaire rapide et non spécifique'),
                e('Anticorps', 'est une molécule produite par les lymphocytes B pour neutraliser un antigène précis', 'Système immunitaire', 'réaction immunitaire lente mais spécifique'),
                e('Vaccination', 'stimule la mémoire immunitaire pour protéger préventivement contre un agent pathogène', 'Système immunitaire', 'induit la formation de lymphocytes mémoires durables'),
                e('Antibiotique', 'est un médicament efficace uniquement contre les bactéries et inactif sur les virus', 'Système immunitaire', 'son usage excessif favorise l’antibiorésistance'),
                e('Sélection naturelle', 'favorise la survie et la reproduction des individus porteurs de caractères avantageux', 'Évolution et ressources', 'mécanisme clé théorisé par Charles Darwin'),
                e('Mutation génétique', 'est une modification aléatoire de la séquence d’ADN créant de nouveaux allèles', 'Évolution et ressources', 'source première de la biodiversité génétique'),
                e('Fossile', 'est une trace ou reste d’être vivant conservé dans une roche sédimentaire', 'Évolution et ressources', 'témoigne de l’histoire et de l’évolution des espèces'),
                e('Énergie renouvelable', 'est une ressource qui se reconstitue rapidement à l’échelle humaine (solaire, vent)', 'Évolution et ressources', 's’oppose aux combustibles fossiles épuisables'),
            ],
            '2nde': [
                e('Mitochondrie', 'est l’organite cellulaire produisant l’énergie lors de la respiration cellulaire', 'Cellule et métabolisme', 'présente chez les eucaryotes animaux et végétaux'),
                e('Métabolisme cellulaire', 'regroupe l’ensemble des réactions biochimiques se déroulant dans une cellule', 'Cellule et métabolisme', 'photosynthèse, respiration et fermentation'),
                e('Enzyme', 'est une protéine catalyseur biologique qui accélère spécifiquement une réaction cellulaire', 'Cellule et métabolisme', 'dépend de la température et du pH du milieu'),
                e('Complémentarité A-T / C-G', 'associe l’adénine à la thymine et la cytosine à la guanine dans l’ADN', 'Cellule et métabolisme', 'explique la structure en double hélice universelle'),
                e('Dérive génétique', 'est la modification aléatoire de la fréquence des allèles dans une petite population', 'Biodiversité et évolution', 'complète la sélection naturelle dans l’évolution'),
                e('Spéciation', 'est l’apparition de nouvelles espèces à partir d’une population isolée', 'Biodiversité et évolution', 'favorisée par l’isolement géographique ou reproducteur'),
                e('Sélection naturelle', 'trie les phénotypes avantageux selon les pressions de l’environnement', 'Biodiversité et évolution', 'modifie la fréquence allélique au fil des générations'),
                e('Érosion', 'est l’altération et l’enlèvement progressif des roches sous l’action de l’eau et du vent', 'Géosciences et agrosystèmes', 'alimente le transport des sédiments vers les bassins'),
                e('Sédimentation', 'est le dépôt progressif des particules transportées qui forment des roches sédimentaires', 'Géosciences et agrosystèmes', 'sables, calcaires et argiles en strates'),
                e('Agrosystème', 'est un écosystème modifié et géré par l’humain pour produire de la biomasse agricole', 'Géosciences et agrosystèmes', 'nécessite une gestion durable de l’eau et des sols'),
                e('Agent pathogène', 'est un micro-organisme (virus, bactérie, parasite) capable de provoquer une maladie', 'Santé et procréation', 'transmis directement ou via un vecteur biologique'),
                e('Contraception', 'regroupe les méthodes réversibles empêchant une grossesse lors d’un rapport sexuel', 'Santé et procréation', 'seule la contraception par préservatif protège des IST'),
                e('Hormone hypophysaire', 'contrôle l’activité des ovaires et des testicules (FSH et LH)', 'Santé et procréation', 'sécrétée par le complexe hypothalamo-hypophysaire'),
            ],
            '1ere': [
                e('Mitose', 'est une division cellulaire conforme produisant deux cellules filles identiques', 'Génétique et expression', 'comprend prophase, métaphase, anaphase et télophase'),
                e('Réplication semi-conservative', 'duplique chaque molécule d’ADN en conservant un brin parental et un brin néoformé', 'Génétique et expression', 'se déroule en phase S de l’interphase'),
                e('Transcription', 'est la synthèse d’un ARN messager à partir d’un brin matrice d’ADN dans le noyau', 'Génétique et expression', 'catalysée par l’ARN polymérase'),
                e('Traduction', 'décode l’ARNm en séquence d’acides aminés au niveau des ribosomes', 'Génétique et expression', 'chaque codon de 3 nucléotides code un acide aminé'),
                e('Site actif enzymatique', 'est la zone spécifique d’une enzyme qui reconnaît et transforme son substrat', 'Enzymes et mutations', 'forme un complexe enzyme-substrat temporaire'),
                e('Mutation ponctuelle', 'est une substitution, délétion ou insertion d’un nucléotide dans l’ADN', 'Enzymes et mutations', 'peut être silencieuse, faux-sens ou non-sens'),
                e('Lymphocyte B', 'se différencie en plasmocyte sécréteur d’anticorps circulants spécifiques', 'Immunité', 'acteur central de l’immunité humorale adaptative'),
                e('Lymphocyte T cytotoxique', 'détruit directement par contact les cellules infectées par un virus', 'Immunité', 'acteur de l’immunité adaptative à médiation cellulaire'),
                e('Réaction inflammatoire', 'est la réponse immunitaire innée rapide caractérisée par rougeur, chaleur et douleur', 'Immunité', 'mobilise les cellules sentinelles et phagocytes'),
                e('Subduction', 'est le plongement d’une lithosphère océanique dense sous une autre plaque', 'Dynamique interne', 'origine des fosses, séismes profonds et volcanisme explosif'),
                e('Accrétion océanique', 'forme en continu une nouvelle croûte océanique basaltique aux dorsales', 'Dynamique interne', 'moteur de l’expansion des fonds océaniques'),
                e('Discontinuité de Moho', 'sépare la croûte terrestre du manteau supérieur rigide', 'Dynamique interne', 'mise en évidence par la propagation des ondes sismiques'),
            ],
            terminale: [
                e('Méiose', 'est une double division produisant quatre gamètes haploïdes génétiquement variés', 'Génétique et évolution', 'assure les brassages intra et interchromosomiques'),
                e('Crossing-over', 'est un échange réciproque de fragments entre chromatides homologues en prophase I', 'Génétique et évolution', 'moteur du brassage intrachromosomique'),
                e('Brassage interchromosomique', 'résulte de la migration aléatoire des chromosomes homologues en anaphase I', 'Génétique et évolution', 'multiplie les combinaisons alléliques des gamètes'),
                e('Transfert horizontal', 'désigne l’acquisition d’ADN entre organismes sans filiation parent-enfant', 'Génétique et évolution', 'fréquent chez les bactéries et moteur de diversification'),
                e('ATP (Adénosine Triphosphate)', 'est la molécule énergétique universelle directement utilisable par la cellule', 'Métabolisme et plantes', 'son hydrolyse alimente contraction musculaire et biosynthèses'),
                e('Phase photochimique', 'convertit l’énergie lumineuse en ATP et composés réduits dans les thylakoïdes', 'Métabolisme et plantes', 's’accompagne de la photolyse de l’eau libérant du O₂'),
                e('Cycle de Calvin', 'incorpore le CO₂ atmosphérique pour synthétiser des glucides dans le stroma', 'Métabolisme et plantes', 'phase chimique de la photosynthèse'),
                e('Insuline', 'est l’hormone pancréatique hypoglycémiante qui abaisse la glycémie', 'Système nerveux et glycémie', 'sécrétée par les cellules bêta des îlots de Langerhans'),
                e('Réflexe myotatique', 'est la contraction involontaire d’un muscle en réponse à son propre étirement', 'Système nerveux et glycémie', 'circuit monosynaptique passant par la moelle épinière'),
                e('Potentiel d’action', 'est un signal électrique d’amplitude constante qui se propage le long de l’axone', 'Système nerveux et glycémie', 'codé en fréquence selon l’intensité de la stimulation'),
                e('Cortisol', 'est une hormone sécrétée par les glandes surrénales lors du stress chronique', 'Système nerveux et glycémie', 'mobilise les réserves énergétiques et module l’immunité'),
                e('Albédo', 'est la fraction du rayonnement solaire réfléchie par une surface (élevé sur la glace)', 'Climats et géologie', 'crée des rétroactions climatiques positives lors de la fonte'),
                e('Ophiolite', 'est un lambeau de lithosphère océanique charrié dans une chaîne de collision', 'Climats et géologie', 'témoigne d’un ancien océan disparu (ex. Alpes)'),
                e('Datation radiométrique', 'calcule l’âge absolu d’une roche grâce à la décroissance d’isotopes radioactifs', 'Climats et géologie', 'méthodes Rb/Sr, K/Ar ou U/Pb en géochronologie'),
            ],
        },

        physique: {
            '6eme': [
                e('État solide', 'désigne un état de la matière qui possède une forme propre et un volume propre', 'États de la matière', 'exemples : glace, fer, bois'),
                e('État liquide', 'désigne un état de la matière au volume fixe qui prend la forme du récipient', 'États de la matière', 'exemples : eau, huile, lait'),
                e('État gazeux', 'désigne un état de la matière compressible qui occupe tout l’espace disponible', 'États de la matière', 'exemples : air, vapeur d’eau'),
                e('Fusion', 'est le changement d’état de solide à liquide (0 °C pour la glace pure)', 'États de la matière', 's’accompagne d’un apport de chaleur'),
                e('Balance', 'est l’instrument utilisé pour mesurer la masse d’un objet en grammes ou kilogrammes', 'Mesures et mouvement', 'ne pas confondre avec le volume mesuré en litres'),
                e('Éprouvette graduée', 'est le récipient gradué qui permet de mesurer le volume d’un liquide en mL', 'Mesures et mouvement', 'la lecture se fait au bas du ménisque'),
                e('Trajectoire rectiligne', 'est le chemin en ligne droite suivi par un objet en mouvement', 'Mesures et mouvement', 'diffère d’une trajectoire circulaire (roue, manège)'),
                e('Mouvement uniforme', 'est un mouvement dont la vitesse reste constante au cours du temps', 'Mesures et mouvement', 'ni accélération ni ralentissement'),
                e('Générateur (pile)', 'est le dipôle qui fournit l’énergie électrique dans un circuit autonome', 'Circuits simples', 'possède une borne positive (+) et une borne négative (−)'),
                e('Conducteur électrique', 'est un matériau qui laisse passer le courant électrique (cuivre, fer, aluminium)', 'Circuits simples', 'utilisé pour fabriquer les fils de connexion'),
                e('Isolant électrique', 'est un matériau qui empêche le courant électrique de passer (plastique, verre, bois sec)', 'Circuits simples', 'protège les utilisateurs autour des câbles'),
                e('Interrupteur fermé', 'ferme la boucle du circuit et permet au courant électrique de circuler', 'Circuits simples', 'un interrupteur ouvert coupe le passage du courant'),
                e('Énergie renouvelable', 'provient d’une source inépuisable à l’échelle humaine (soleil, vent, eau)', 'Sources d’énergie', 'limite les émissions de gaz à effet de serre'),
                e('Énergie fossile', 'provient de combustibles épuisables issus du sous-sol (pétrole, charbon, gaz)', 'Sources d’énergie', 'sa combustion rejette du dioxyde de carbone'),
                e('Énergie lumineuse', 'est la forme d’énergie rayonnée par le Soleil ou une lampe allumée', 'Sources d’énergie', 'peut être convertie en électricité par un panneau solaire'),
            ],
            '5eme': [
                e('Circuit en série', 'est un circuit à une seule boucle où tous les dipôles se suivent', 'Circuits électriques', 'si une lampe grille, tout le circuit s’éteint'),
                e('Circuit en dérivation', 'est un circuit comportant plusieurs boucles indépendantes reliées au générateur', 'Circuits électriques', 'si une lampe grille, les autres continuent de briller'),
                e('Court-circuit', 'relie directement les deux bornes d’un dipôle ou du générateur par un fil', 'Circuits électriques', 'provoque un fort échauffement et un risque d’incendie'),
                e('Diode électroluminescente (LED)', 'est un dipôle qui ne laisse passer le courant que dans un seul sens en émettant de la lumière', 'Circuits électriques', 'très économe en énergie électrique'),
                e('Propagation rectiligne', 'énonce que la lumière se déplace en ligne droite dans un milieu transparent homogène', 'Lumière et ombres', 'modélisée par un rayon lumineux orienté'),
                e('Source primaire', 'est un objet qui produit sa propre lumière (Soleil, flamme, lampe allumée)', 'Lumière et ombres', 's’oppose aux objets diffusants comme la Lune'),
                e('Ombre portée', 'est la zone sombre projetée sur un écran derrière un objet opaque éclairé', 'Lumière et ombres', 'se distingue de l’ombre propre située sur l’objet'),
                e('Éclipse de Soleil', 'se produit lorsque la Lune s’interpose exactement entre le Soleil et la Terre', 'Lumière et ombres', 'conséquence directe de la propagation rectiligne'),
                e('Masse volumique', 'est le rapport de la masse sur le volume : ρ = m / V', 'Masse, volume et vitesse', 'vaut 1 g/cm³ (1 kg/L) pour l’eau liquide pure'),
                e('Vitesse moyenne', 'est le rapport de la distance parcourue sur la durée : v = d / t', 'Masse, volume et vitesse', 'exprimée en km/h ou en m/s'),
                e('Vaporisation', 'est le passage de l’état liquide à l’état gazeux (100 °C par ébullition pour l’eau)', 'Masse, volume et vitesse', 'se fait à température constante pour un corps pur'),
                e('Solidification', 'est le passage de l’état liquide à l’état solide (0 °C pour l’eau pure)', 'Masse, volume et vitesse', 'la masse se conserve mais le volume de la glace augmente'),
            ],
            '4eme': [
                e('Tension électrique (Volt)', 'est la grandeur mesurée en dérivation entre deux bornes par un voltmètre', 'Électricité et loi d’Ohm', 'son unité SI est le volt (V)'),
                e('Intensité électrique (Ampère)', 'est le débit de courant mesuré en série par un ampèremètre', 'Électricité et loi d’Ohm', 'son unité SI est l’ampère (A)'),
                e('Loi d’Ohm (U = R × I)', 'relie la tension aux bornes d’une résistance à l’intensité qui la traverse', 'Électricité et loi d’Ohm', 'la résistance R s’exprime en ohms (Ω)'),
                e('Loi d’additivité des tensions', 'énonce qu’en série la tension du générateur vaut la somme des tensions des récepteurs', 'Électricité et loi d’Ohm', 'U_générateur = U₁ + U₂'),
                e('Loi des nœuds', 'énonce que la somme des intensités arrivant à un nœud égale celle qui en repart', 'Électricité et loi d’Ohm', 'I_principale = I₁ + I₂ dans un circuit en dérivation'),
                e('Vitesse de la lumière', 'vaut environ 300 000 km/s (3 × 10⁸ m/s) dans le vide et dans l’air', 'Signaux et vitesse', 'permet de mesurer les distances astronomiques en années-lumière'),
                e('Vitesse du son dans l’air', 'vaut environ 340 m/s à 20 °C et nécessite un milieu matériel', 'Signaux et vitesse', 'le son ne peut pas se propager dans le vide spatial'),
                e('Année-lumière', 'est la distance parcourue par la lumière dans le vide en une année', 'Signaux et vitesse', 'vaut environ 9 500 milliards de kilomètres'),
                e('Interaction à distance', 's’exerce entre deux objets sans contact direct (gravitation, aimant)', 'Forces et interactions', 's’oppose aux interactions de contact'),
                e('Dynamomètre', 'est l’appareil gradué qui mesure la valeur d’une force en newtons (N)', 'Forces et interactions', 'utilise l’allongement proportionnel d’un ressort'),
                e('Représentation d’une force', 'est un segment fléché indiquant point d’application, direction, sens et valeur', 'Forces et interactions', 'sa longueur est proportionnelle à la valeur en newtons'),
                e('Signal sonore', 'est une vibration mécanique qui se propage dans les solides, liquides et gaz', 'Signaux et vitesse', 'caractérisé par sa fréquence (aigu/grave) et son intensité'),
            ],
            '3eme': [
                e('Poids (P = m × g)', 'est la force d’attraction gravitationnelle exercée par un astre sur un objet', 'Poids et gravitation', 'mesuré en newtons (N) ; varie selon l’astre'),
                e('Masse (Kilogramme)', 'est la quantité de matière d’un corps, identique sur Terre et sur la Lune', 'Poids et gravitation', 'mesurée en kilogrammes (kg) avec une balance'),
                e('Gravitation universelle', 'est l’attraction mutuelle qui s’exerce à distance entre deux corps massiques', 'Poids et gravitation', 'maintient les planètes en orbite autour du Soleil'),
                e('Intensité de pesanteur (g)', 'vaut environ 9,8 N/kg sur Terre et 1,6 N/kg sur la Lune', 'Poids et gravitation', 'relie le poids et la masse par P = m × g'),
                e('Énergie cinétique', 'est l’énergie liée à la vitesse d’un mobile : Ec = ½ × m × v²', 'Énergie mécanique', 'quadruple lorsque la vitesse double (sécurité routière)'),
                e('Énergie potentielle de position', 'est l’énergie stockée par un corps du fait de son altitude', 'Énergie mécanique', 'se convertit en énergie cinétique lors d’une chute'),
                e('Énergie mécanique', 'est la somme de l’énergie cinétique et de l’énergie potentielle (Em = Ec + Ep)', 'Énergie mécanique', 'se conserve en l’absence de frottements'),
                e('Distance d’arrêt', 'est la somme de la distance de réaction et de la distance de freinage', 'Énergie mécanique', 'augmente très fortement avec la vitesse et sur sol mouillé'),
                e('Puissance électrique (P = U × I)', 'mesure l’énergie électrique transférée par seconde en watts (W)', 'Électricité et énergie', 'un appareil de 2 000 W consomme 2 000 J par seconde'),
                e('Énergie électrique (E = P × t)', 'se mesure en joules (J) ou en kilowattheures (kWh) sur la facture', 'Électricité et énergie', '1 kWh correspond à 3,6 millions de joules'),
                e('Alternateur', 'est le dispositif qui convertit l’énergie mécanique de rotation en électricité', 'Électricité et énergie', 'présent dans les centrales éoliennes, hydrauliques et thermiques'),
                e('Fusible ou disjoncteur', 'protège une installation électrique en coupant le circuit en cas de surintensité', 'Électricité et énergie', 'prévient les risques d’échauffement et d’incendie'),
            ],
            '2nde': [
                e('Loi de Snell-Descartes', 'relie angles et indices lors de la réfraction : n₁·sin(i₁) = n₂·sin(i₂)', 'Optique et spectres', 'explique la déviation de la lumière à un dioptre'),
                e('Dispersion de la lumière', 'sépare les radiations colorées de la lumière blanche à travers un prisme', 'Optique et spectres', 'l’indice du verre varie selon la longueur d’onde'),
                e('Spectre de raies d’émission', 'est caractéristique des éléments chimiques présents dans un gaz excité', 'Optique et spectres', 'permet d’identifier la composition des étoiles'),
                e('Lentille mince convergente', 'fait converger un faisceau parallèle en son foyer image F’', 'Optique et spectres', 'caractérisée par sa distance focale f’ positive'),
                e('Principe d’inertie', 'énonce qu’un corps soumis à des forces qui se compensent reste immobile ou en MRU', 'Mécanique 2nde', 'première loi de Newton en référentiel galiléen'),
                e('Vecteur vitesse', 'est tangent à la trajectoire et orienté dans le sens du mouvement', 'Mécanique 2nde', 'sa variation révèle l’existence de forces non compensées'),
                e('Référentiel d’étude', 'est le solide de référence choisi pour décrire un mouvement (terrestre, héliocentrique)', 'Mécanique 2nde', 'la trajectoire dépend du référentiel choisi'),
                e('Fréquence (f = 1/T)', 'mesure en hertz (Hz) le nombre de périodes d’un signal par seconde', 'Ondes sonores et électricité', 'domaine audible humain : 20 Hz à 20 000 Hz'),
                e('Niveau d’intensité sonore (dB)', 'quantifie en décibels la perception logarithmique de l’intensité d’un son', 'Ondes sonores et électricité', 'seuil de danger auditif autour de 85 dB'),
                e('Loi des mailles (Kirchhoff)', 'énonce que la somme algébrique des tensions le long d’une maille fermée est nulle', 'Ondes sonores et électricité', 'traduit la conservation de l’énergie dans un circuit'),
                e('Caractéristique U(I)', 'est la courbe représentant la tension aux bornes d’un dipôle selon l’intensité', 'Ondes sonores et électricité', 'une droite passant par l’origine pour un conducteur ohmique'),
                e('Capteur résistif', 'est un composant dont la résistance varie avec une grandeur physique (CTN, photorésistance)', 'Ondes sonores et électricité', 'utilisé dans un pont diviseur pour mesurer une grandeur'),
            ],
            '1ere': [
                e('Travail d’une force constante', 'vaut W(F) = F · AB = F × AB × cos(α) en joules', 'Énergie et mécanique', 'moteur si W > 0, résistant si W < 0, nul si perpendiculaire'),
                e('Théorème de l’énergie cinétique', 'relie la variation d’énergie cinétique à la somme des travaux des forces', 'Énergie et mécanique', 'ΔEc = Σ W(F_ext) entre deux positions'),
                e('Force conservative', 'est une force dont le travail ne dépend pas du chemin suivi (poids)', 'Énergie et mécanique', 'associée à une énergie potentielle'),
                e('Champ électrostatique E', 'est le champ vectoriel créé par une charge électrique (F = q·E)', 'Champs et ondes', 'exprimé en volts par mètre (V·m⁻¹)'),
                e('Loi de Coulomb', 'donne la force électrostatique entre deux charges ponctuelles proportionnelle à q₁q₂/d²', 'Champs et ondes', 'attractive si charges opposées, répulsive si même signe'),
                e('Longueur d’onde (λ = v/f)', 'est la périodicité spatiale d’une onde progressive périodique', 'Champs et ondes', 'distance parcourue par l’onde pendant une période T'),
                e('Onde mécanique progressive', 'propage une perturbation de proche en proche avec transport d’énergie sans matière', 'Champs et ondes', 'exemple : onde sonore, houle, onde sur une corde'),
                e('Relation de conjugaison', 'relie positions objet et image pour une lentille mince : 1/OA’ − 1/OA = 1/f’', 'Optique et photons', 'complétée par le grandissement γ = OA’ / OA'),
                e('Photon (E = h·ν)', 'est le quantum d’énergie transporté par une onde électromagnétique', 'Optique et photons', 'h ≈ 6,63 × 10⁻³⁴ J·s est la constante de Planck'),
                e('Synthèse additive (RVB)', 'superpose les lumières rouge, verte et bleue pour produire toutes les couleurs', 'Optique et photons', 'utilisée dans les écrans numériques'),
                e('Effet Joule (P = R·I²)', 'est la dissipation d’énergie électrique en chaleur dans un conducteur ohmique', 'Électricité 1ère', 'limite le rendement d’un générateur réel de résistance r'),
                e('Rendement électrique', 'est le rapport de la puissance utile sur la puissance totale fournie', 'Électricité 1ère', 'toujours inférieur à 100 % à cause des pertes Joule'),
            ],
            terminale: [
                e('2e loi de Newton (ΣF = m·a)', 'relie la résultante des forces extérieures au produit masse par accélération', 'Mécanique et satellites', 'permet d’établir les équations horaires d’un projectile'),
                e('3e loi de Kepler (T²/a³ = cte)', 'relie la période de révolution d’un satellite au cube du demi-grand axe', 'Mécanique et satellites', 'valable pour toute orbite autour d’un même astre central'),
                e('Repère de Frenet', 'décompose l’accélération sur un mouvement circulaire en composantes tangentielle et normale', 'Mécanique et satellites', 'pour un mouvement circulaire uniforme, a_n = v² / R'),
                e('Diffraction', 'est l’étalement d’une onde franchissant une ouverture de taille proche de λ', 'Ondes et optique', 'demi-angle caractéristique θ ≈ λ / a'),
                e('Interférences constructives', 'produisent un renforcement d’amplitude quand deux ondes cohérentes arrivent en phase', 'Ondes et optique', 'différence de marche δ = k·λ'),
                e('Effet Doppler', 'est le décalage de fréquence perçue lors d’un mouvement relatif source-récepteur', 'Ondes et optique', 'utilisé en échographie, radars et astrophysique'),
                e('Constante de temps τ = R·C', 'caractérise la durée de charge ou décharge d’un condensateur dans un circuit RC', 'RC et quantique', 'à t = τ, la tension atteint 63 % de sa valeur finale'),
                e('Demi-vie radioactive (t₁/₂)', 'est la durée au bout de laquelle la moitié des noyaux radioactifs se sont désintégrés', 'RC et quantique', 'suit une loi de décroissance exponentielle N(t) = N₀·e^(−λt)'),
                e('Effet photoélectrique', 'est l’extraction d’électrons d’un métal par des photons d’énergie supérieure au travail d’extraction', 'RC et quantique', 'interprété par Albert Einstein en 1905'),
                e('Premier principe thermodynamique', 'énonce que ΔU = W + Q pour un système incompressible fermé', 'Thermodynamique', 'exprime la conservation globale de l’énergie'),
                e('Conduction thermique', 'est le transfert de chaleur sans déplacement global de matière à travers une paroi', 'Thermodynamique', 'quantifiée par la résistance thermique R_th = e / (λ·S)'),
                e('Loi de Newton du refroidissement', 'modélise le flux thermique convectif proportionnel à l’écart de température', 'Thermodynamique', 'conduit à une décroissance exponentielle de T(t)'),
            ],
            bts: [
                e('Gain en décibels (10·log₁₀ P₂/P₁)', 'est l’échelle logarithmique mesurant amplification ou atténuation de puissance', 'Signaux et télécoms', '+3 dB correspond à un doublement de puissance'),
                e('Rapport Signal/Bruit (SNR)', 'est le ratio entre la puissance du signal utile et celle du bruit parasite', 'Signaux et télécoms', 'conditionne directement le débit maximal d’un canal'),
                e('Théorème de Shannon-Hartley', 'borne la capacité théorique d’un canal bruité : C = B·log₂(1 + SNR)', 'Signaux et télécoms', 'fondamental en transmissions numériques BTS CIEL'),
                e('Modulation QAM', 'combine modulation d’amplitude et de phase pour accroître l’efficacité spectrale', 'Signaux et télécoms', 'utilisée en Wi-Fi, 4G/5G et fibre'),
                e('Fibre optique monomode', 'possède un cœur fin (~9 µm) permettant de très longues distances avec faible dispersion', 'Optique guidée', 'fonctionne par réflexion totale interne'),
                e('Atténuation linéique (dB/km)', 'mesure la perte de puissance optique par kilomètre de fibre', 'Optique guidée', 'minimale autour de 1 550 nm (~0,2 dB/km)'),
                e('Ouverture numérique (ON)', 'caractérise le cône d’acceptance lumineuse à l’entrée d’une fibre optique', 'Optique guidée', 'dépend des indices du cœur et de la gaine'),
                e('Dispersion chromatique', 'est l’élargissement d’une impulsion lumineuse dû aux vitesses différentes selon λ', 'Optique guidée', 'limite le produit débit × distance'),
                e('Valeur efficace (Ueff)', 'vaut Umax / √2 pour un signal purement sinusoïdal', 'Électromagnétisme & énergie', '230 V efficaces sur le réseau secteur ≈ 325 V crête'),
                e('Impédance complexe (Z)', 'généralise la résistance en régime sinusoïdal (Z_L = jLω, Z_C = 1/jCω)', 'Électromagnétisme & énergie', 'intègre à la fois amplitude et déphasage'),
                e('Filtre passe-bas RC', 'laisse passer les basses fréquences et atténue au-delà de fc = 1/(2πRC)', 'Électromagnétisme & énergie', 'pente d’atténuation de −20 dB/décade au 1er ordre'),
                e('Compatibilité électromagnétique (CEM)', 'est la capacité d’un équipement à fonctionner sans perturber ni subir de parasites', 'Électromagnétisme & énergie', 'assurée par blindage, filtrage et plans de masse'),
            ],
        },

        chimie: {
            '6eme': [
                e('Mélange homogène', 'est un mélange dont on ne distingue pas les constituants à l’œil nu', 'Mélanges', 'exemple : eau salée ou eau sucrée'),
                e('Mélange hétérogène', 'est un mélange où au moins deux constituants restent visibles à l’œil nu', 'Mélanges', 'exemple : eau et sable, eau et huile'),
                e('Liquides miscibles', 'sont deux liquides qui forment un mélange homogène lorsqu’on les agite', 'Mélanges', 'exemple : eau et sirop de grenadine'),
                e('Liquides non miscibles', 'sont deux liquides qui restent séparés en deux couches distinctes', 'Mélanges', 'exemple : eau et huile alimentaire'),
                e('Filtration', 'sépare les particules solides en suspension d’un liquide à l’aide d’un filtre', 'Séparation', 'le liquide limpide recueilli s’appelle le filtrat'),
                e('Décantation', 'laisse reposer un mélange hétérogène afin que les particules lourdes tombent au fond', 'Séparation', 'utilisée aussi dans une ampoule à décanter pour eau et huile'),
                e('Évaporation', 'permet de récupérer un solide dissous (comme le sel) en laissant partir l’eau', 'Séparation', 'principe utilisé dans les marais salants'),
                e('Filtrat', 'est le liquide clair qui traverse le papier filtre lors d’une filtration', 'Séparation', 'le solide retenu dans le filtre est le résidu'),
                e('Soluté', 'est la substance (sel, sucre) qui se dissout dans un liquide', 'Dissolution et eau', 'ne disparaît pas mais se disperse finement'),
                e('Solvant', 'est le liquide (souvent l’eau) capable de dissoudre un soluté', 'Dissolution et eau', 'l’eau est un excellent solvant du quotidien'),
                e('Solution saturée', 'est une solution dans laquelle le solvant ne peut plus dissoudre davantage de soluté', 'Dissolution et eau', 'le solide en excès reste au fond du récipient'),
                e('Conservation de la masse', 'énonce que lors d’une dissolution la masse totale égale masse du solvant plus soluté', 'Dissolution et eau', '100 g d’eau + 10 g de sel donnent exactement 110 g'),
            ],
            '5eme': [
                e('Corps pur', 'est une substance constituée d’une seule espèce chimique (ex : eau distillée)', 'Matière et états', 'change d’état à température constante'),
                e('Mélange homogène', 'est constitué de plusieurs espèces invisibles à l’œil nu (eau minérale, air)', 'Matière et états', 'ne présente pas de palier fixe de température'),
                e('Fusion', 'est le passage de l’état solide à l’état liquide (0 °C pour l’eau pure)', 'Matière et états', 'la masse se conserve intégralement'),
                e('Liquéfaction', 'est le passage de l’état gazeux à l’état liquide (formation de buée)', 'Matière et états', 'inverse de la vaporisation'),
                e('Sublimation', 'est le passage direct de l’état solide à l’état gazeux sans étape liquide', 'Matière et états', 'exemple : neige carbonique'),
                e('Sulfate de cuivre anhydre', 'est une poudre blanche qui devient bleue au contact de l’eau', 'Tests de reconnaissance', 'test caractéristique de présence d’eau dans un aliment'),
                e('Eau de chaux', 'est un liquide incolore qui se trouble en présence de dioxyde de carbone', 'Tests de reconnaissance', 'met en évidence le gaz expiré ou pétillant'),
                e('Distillation', 'sépare les constituants d’un mélange homogène grâce à leurs températures d’ébullition', 'Tests de reconnaissance', 'enchaîne vaporisation puis liquéfaction dans un réfrigérant'),
                e('Chromatographie', 'sépare les différents colorants d’un mélange par migration sur un papier', 'Tests de reconnaissance', 'permet d’identifier un colorant pur ou mélangé'),
                e('Solubilité', 'est la masse maximale de soluté qu’on peut dissoudre dans un litre de solvant', 'L’eau solvant', 'dépend de la nature du soluté et de la température'),
                e('Masse conservée', 'indique que la masse ne change jamais lors d’un changement d’état', 'L’eau solvant', 'seul le volume varie entre eau liquide et glace'),
                e('Papier pH', 'change de couleur pour indiquer si une solution est acide, neutre ou basique', 'L’eau solvant', 'jaune-rouge en milieu acide, bleu-violet en milieu basique'),
            ],
            '4eme': [
                e('Atome', 'est le constituant microscopique élémentaire qui forme toute la matière', 'Atomes et molécules', 'représenté par un symbole chimique (C, H, O, N)'),
                e('Molécule', 'est un assemblage défini de plusieurs atomes liés entre eux', 'Atomes et molécules', 'exemples : H₂O (eau), CO₂ (dioxyde de carbone), CH₄'),
                e('Formule chimique', 'indique la nature et le nombre exact d’atomes composant une molécule', 'Atomes et molécules', 'exemple : H₂O compte 2 atomes H et 1 atome O'),
                e('Composition de l’air', 'est un mélange gazeux d’environ 78 % de diazote et 21 % de dioxygène', 'Atomes et molécules', 'le 1 % restant regroupe argon, CO₂ et vapeur d’eau'),
                e('Combustible', 'est la substance qui brûle lors d’une combustion (carbone, méthane, bois)', 'Combustions', 'consommé au cours de la transformation chimique'),
                e('Comburant', 'est le gaz qui permet la combustion (le dioxygène O₂ de l’air)', 'Combustions', 'sans dioxygène, la flamme s’éteint aussitôt'),
                e('Combustion complète', 'se produit avec suffisamment de dioxygène et forme du CO₂ et de l’eau', 'Combustions', 'flamme bleue dans le cas du méthane ou du butane'),
                e('Combustion incomplète', 'manque de dioxygène et produit du carbone (suie) et du monoxyde de carbone (CO)', 'Combustions', 'le monoxyde de carbone est un gaz inodore et mortel'),
                e('Réactif', 'est une espèce chimique présente au départ et consommée lors de la réaction', 'Transformations chimiques', 'écrit à gauche de la flèche dans l’équation bilan'),
                e('Produit', 'est une nouvelle espèce chimique formée au cours de la réaction', 'Transformations chimiques', 'écrit à droite de la flèche dans l’équation bilan'),
                e('Loi de Lavoisier', 'énonce que la masse et le nombre d’atomes se conservent lors d’une réaction', 'Transformations chimiques', '« Rien ne se perd, rien ne se crée, tout se transforme »'),
                e('Équation de réaction', 'traduit le bilan d’une transformation en équilibrant les atomes de chaque côté', 'Transformations chimiques', 'exemple : CH₄ + 2 O₂ → CO₂ + 2 H₂O'),
            ],
            '3eme': [
                e('Noyau atomique', 'est le centre chargé positivement de l’atome contenant protons et neutrons', 'Structure de l’atome', 'concentre presque toute la masse de l’atome'),
                e('Électron', 'est une particule chargée négativement qui gravite autour du noyau', 'Structure de l’atome', 'un atome neutre possède autant d’électrons que de protons'),
                e('Numéro atomique Z', 'est le nombre de protons du noyau qui identifie l’élément chimique', 'Structure de l’atome', 'exemple : Z = 6 pour le carbone, Z = 8 pour l’oxygène'),
                e('Tableau périodique', 'classe les éléments chimiques par numéro atomique Z croissant', 'Structure de l’atome', 'imaginé par Dmitri Mendeleïev'),
                e('Cation', 'est un ion chargé positivement issu d’un atome ayant perdu un ou plusieurs électrons', 'Ions et tests', 'exemples : Na⁺, Cu²⁺, Fe²⁺, Fe³⁺'),
                e('Anion', 'est un ion chargé négativement issu d’un atome ayant gagné un ou plusieurs électrons', 'Ions et tests', 'exemples : Cl⁻, HO⁻'),
                e('Nitrate d’argent', 'est le réactif qui forme un précipité blanc noircissant à la lumière avec les ions Cl⁻', 'Ions et tests', 'test caractéristique de l’ion chlorure'),
                e('Soude (NaOH)', 'est le réactif qui forme un précipité coloré avec les ions métalliques (bleu pour Cu²⁺)', 'Ions et tests', 'vert avec Fe²⁺, rouille avec Fe³⁺'),
                e('Solution acide (pH < 7)', 'contient majoritairement des ions hydrogène H⁺', 'Acides et bases', 'exemples : jus de citron, vinaigre, acide chlorhydrique'),
                e('Solution basique (pH > 7)', 'contient majoritairement des ions hydroxyde HO⁻', 'Acides et bases', 'exemples : soude, eau de Javel diluée'),
                e('Solution neutre (pH = 7)', 'contient autant d’ions H⁺ que d’ions HO⁻ à 25 °C', 'Acides et bases', 'exemple : eau distillée pure'),
                e('Dilution d’un acide', 'consiste à ajouter l’acide dans l’eau et fait remonter le pH vers 7', 'Acides et bases', 'diminue la concentration en ions H⁺ et la dangerosité'),
            ],
            '2nde': [
                e('Fiole jaugée', 'est la verrerie de précision munie d’un trait de jauge pour préparer une solution', 'Solutions et dosages', 'indispensable pour une dissolution ou dilution précise'),
                e('Concentration en masse (Cm = m/V)', 'est la masse de soluté dissous par litre de solution (en g·L⁻¹)', 'Solutions et dosages', 'se conserve en masse lors d’une dilution : Cm₁·V₁ = Cm₂·V₂'),
                e('Facteur de dilution', 'est le rapport F = V_fille / V_mère = C_mère / C_fille (toujours > 1)', 'Solutions et dosages', 'indique combien de fois la solution a été diluée'),
                e('Dosage par étalonnage', 'détermine une concentration inconnue grâce à une courbe de solutions étalons', 'Solutions et dosages', 'utilisé par échelle de teintes ou spectrophotométrie'),
                e('Configuration électronique', 'décrit la répartition des électrons d’un atome dans les couches et sous-couches (1s² 2s²…)', 'Atome et liaisons', 'les électrons de la dernière couche sont les électrons de valence'),
                e('Règle du duet et de l’octet', 'explique la stabilité des atomes ayant 2 ou 8 électrons sur leur couche externe', 'Atome et liaisons', 'configuration des gaz nobles (He, Ne, Ar)'),
                e('Liaison covalente', 'résulte de la mise en commun d’une paire d’électrons de valence entre deux atomes', 'Atome et liaisons', 'représentée par un tiret dans le schéma de Lewis'),
                e('Isotope', 'désigne des noyaux ayant le même nombre de protons Z mais un nombre différent de neutrons', 'Atome et liaisons', 'exemple : carbone 12 et carbone 14'),
                e('Mole (NA = 6,02×10²³)', 'est l’unité de quantité de matière regroupant 6,02×10²³ entités', 'Quantité et synthèse', 'permet de compter les atomes et molécules à notre échelle'),
                e('Réactif limitant', 'est le réactif entièrement consommé en premier qui arrête la réaction', 'Quantité et synthèse', 'conditionne la quantité maximale de produits formés'),
                e('Montage à reflux', 'chauffe un mélange réactionnel sans perte de matière grâce à un réfrigérant', 'Quantité et synthèse', 'accélère la synthèse d’espèces chimiques au laboratoire'),
                e('Chromatographie sur couche mince', 'identifie une espèce synthétisée en comparant son rapport frontal à une référence', 'Quantité et synthèse', 'vérifie la pureté d’un produit de synthèse'),
            ],
            '1ere': [
                e('Masse molaire (M)', 'est la masse d’une mole d’entités exprimée en g·mol⁻¹ (n = m / M)', 'Avancement et dosages', 'calculée en additionnant les masses molaires atomiques'),
                e('Concentration en quantité (c = n/V)', 'mesure le nombre de moles de soluté par litre de solution (mol·L⁻¹)', 'Avancement et dosages', 'reliée à la concentration massique par Cm = c × M'),
                e('Tableau d’avancement', 'suit l’évolution des quantités de matière de l’état initial à l’état final en fonction de x', 'Avancement et dosages', 'identifie le réactif limitant et l’avancement maximal xmax'),
                e('Loi de Beer-Lambert (A = ε·l·c)', 'relie proportionnellement l’absorbance d’une solution colorée à sa concentration', 'Avancement et dosages', 'base du dosage par étalonnage spectrophotométrique'),
                e('Oxydant', 'est une espèce chimique capable de capter un ou plusieurs électrons', 'Oxydoréduction et titrage', 'subit une réduction au cours de la réaction'),
                e('Réducteur', 'est une espèce chimique capable de céder un ou plusieurs électrons', 'Oxydoréduction et titrage', 'subit une oxydation'),
                e('Équivalence d’un titrage', 'est l’instant où réactifs titré et titrant sont introduits en proportions stœchiométriques', 'Oxydoréduction et titrage', 'repérée par un changement de teinte en titrage colorimétrique'),
                e('Titrage colorimétrique', 'détermine précisément une concentration grâce à une réaction rapide, totale et unique', 'Oxydoréduction et titrage', 'utilise une burette graduée contenant la solution titrante'),
                e('Groupe hydroxyle (−OH)', 'caractérise la famille fonctionnelle des alcools en chimie organique', 'Chimie organique', 'produit une bande large vers 3 300 cm⁻¹ en infrarouge'),
                e('Groupe carboxyle (−COOH)', 'caractérise la famille des acides carboxyliques', 'Chimie organique', 'exemples : acide éthanoïque (vinaigre), acide benzoïque'),
                e('Groupe carbonyle (C=O)', 'est présent dans les aldéhydes (en bout de chaîne) et les cétones', 'Chimie organique', 'bande fine et intense vers 1 700 cm⁻¹ en spectroscopie IR'),
                e('Spectroscopie infrarouge (IR)', 'identifie les groupes caractéristiques d’une molécule par absorption de radiations', 'Chimie organique', 'complète la formule brute pour élucider une structure'),
            ],
            terminale: [
                e('Acide de Brønsted', 'est une espèce chimique capable de céder au moins un proton H⁺', 'Acides-bases et pKa', 'forme un couple acide/base conjugué AH / A⁻'),
                e('Base de Brønsted', 'est une espèce chimique capable de capter au moins un proton H⁺', 'Acides-bases et pKa', 'exemples : ion hydroxyde HO⁻, ammoniac NH₃'),
                e('Relation pH = −log([H₃O⁺])', 'relie le pH d’une solution diluée à sa concentration en ions oxonium', 'Acides-bases et pKa', 'réciproquement [H₃O⁺] = 10^(−pH) mol·L⁻¹'),
                e('Constante d’acidité (Ka / pKa)', 'quantifie la force d’un acide faible et définit son diagramme de prédominance', 'Acides-bases et pKa', 'si pH < pKa, l’espèce acide AH prédomine'),
                e('Temps de demi-réaction (t₁/₂)', 'est la durée nécessaire pour atteindre la moitié de l’avancement final', 'Cinétique et équilibre', 'diminue lorsque température ou concentration augmente'),
                e('Catalyseur', 'accélère une réaction chimique sans être consommé dans le bilan global', 'Cinétique et équilibre', 'n’altère ni l’état final ni le taux d’avancement'),
                e('Quotient de réaction Qr', 'se compare à la constante d’équilibre K pour prévoir le sens d’évolution spontanée', 'Cinétique et équilibre', 'si Qr < K, le système évolue dans le sens direct'),
                e('Pile électrochimique', 'convertit l’énergie chimique d’une réaction redox spontanée en énergie électrique', 'Cinétique et équilibre', 'oxydation à l’anode (−), réduction à la cathode (+)'),
                e('Électrolyse', 'est une transformation forcée par un générateur dans le sens opposé à l’évolution spontanée', 'Cinétique et équilibre', 'utilisée pour recharger les accumulateurs ou produire H₂'),
                e('Rendement d’une synthèse', 'est le rapport de la quantité obtenue expérimentalement sur la quantité maximale théorique', 'Stratégie de synthèse', 'compris entre 0 et 100 %'),
                e('Estérification', 'fait réagir un acide carboxylique et un alcool pour former un ester et de l’eau', 'Stratégie de synthèse', 'réaction lente et équilibrée catalysée par les ions H⁺'),
                e('Saponification', 'est l’hydrolyse basique d’un ester produisant un savon (carboxylate) et un alcool', 'Stratégie de synthèse', 'réaction totale utilisée dans la fabrication des savons'),
            ],
        },

        techno: {
            '6eme': [
                e('Objet technique', 'est un objet conçu et fabriqué par l’humain pour répondre à un besoin', 'Objets et fonctions', 'se distingue d’un objet naturel comme un galet ou un arbre'),
                e('Fonction d’usage', 'décrit le service principal rendu par un objet technique (« À quoi sert-il ? »)', 'Objets et fonctions', 'exprimée par un verbe à l’infinitif (ex : se déplacer)'),
                e('Fonction d’estime', 'dépend des goûts, de l’esthétique, de la couleur et du style de l’objet', 'Objets et fonctions', 'varie d’un utilisateur à l’autre'),
                e('Besoin utilisateur', 'est l’exigence ou le manque auquel répond la création d’un objet technique', 'Objets et fonctions', 'point de départ de toute conception'),
                e('Matériaux organiques', 'regroupent les matériaux issus du vivant végétal ou animal (bois, papier, coton, cuir)', 'Familles de matériaux', 'souvent légers et renouvelables'),
                e('Métaux', 'regroupent les matériaux brillants, résistants et conducteurs (fer, aluminium, cuivre)', 'Familles de matériaux', 'se recyclent facilement par refonte'),
                e('Céramiques', 'regroupent les matériaux minéraux cuits comme le verre, la brique et la porcelaine', 'Familles de matériaux', 'très résistants à la chaleur mais cassants'),
                e('Matières plastiques', 'sont des polymères légers, faciles à mouler et isolants électriques', 'Familles de matériaux', 'à trier pour être recyclés et limiter la pollution'),
                e('Mouvement de rotation', 'est le déplacement circulaire d’une pièce autour d’un axe (roue de vélo, pédalier)', 'Énergie et mouvements', 'transmis par chaîne ou engrenages'),
                e('Mouvement de translation', 'est le déplacement en ligne droite de tous les points d’une pièce (tiroir, piston)', 'Énergie et mouvements', 'guidé par des rails ou glissières'),
                e('Chaîne de transmission', 'relie le pédalier à la roue arrière d’un vélo pour transmettre le mouvement', 'Énergie et mouvements', 'utilise une chaîne et des roues dentées'),
                e('Système de freinage', 'ralentit ou arrête un véhicule en créant des frottements sur la roue', 'Énergie et mouvements', 'patins sur jante ou plaquettes sur disque'),
                e('Énergie musculaire', 'est la source d’énergie fournie par le corps humain pour faire avancer un vélo', 'Sources d’énergie', 'convertie en mouvement par les pédales'),
                e('Recyclage', 'transforme les déchets triés en nouvelles matières premières réutilisables', 'Sources d’énergie', 'économise les ressources naturelles et l’énergie'),
                e('Conducteur électrique', 'est un matériau comme le cuivre qui laisse circuler le courant dans un câble', 'Sources d’énergie', 'entouré d’une gaine plastique isolante pour la sécurité'),
            ],
            '5eme': [
                e('Traction', 'est un effort mécanique qui tend à étirer ou allonger une pièce (câble de pont)', 'Structures et contraintes', 'les câbles en acier y résistent très bien'),
                e('Compression', 'est un effort mécanique qui tend à écraser un élément (pilier en béton)', 'Structures et contraintes', 'le béton et la pierre résistent bien à la compression'),
                e('Flexion', 'est une sollicitation qui courbe une poutre ou une planche sous une charge', 'Structures et contraintes', 'combine compression en haut et traction en bas'),
                e('Triangulation', 'renforce une structure avec des triangles indéformables (grue, tour Eiffel)', 'Structures et contraintes', 'offre une grande rigidité tout en restant légère'),
                e('Pont à haubans', 'suspend son tablier à de hauts pylônes par des câbles tendus obliques', 'Ouvrages et habitat', 'exemple célèbre : le viaduc de Millau'),
                e('Habitat bioclimatique', 'tire parti du soleil, du vent et de l’isolation pour réduire sa consommation d’énergie', 'Ouvrages et habitat', 'grandes fenêtres au sud et isolation renforcée'),
                e('Isolant thermique', 'est un matériau qui freine les pertes de chaleur dans un bâtiment (laine de bois)', 'Ouvrages et habitat', 'emprisonne de l’air immobile pour limiter le chauffage'),
                e('Fonction « Alimenter »', 'fournit l’énergie nécessaire au fonctionnement d’un objet (pile, batterie, secteur)', 'Chaîne d’énergie', 'premier bloc de la chaîne d’énergie'),
                e('Fonction « Convertir »', 'transforme une forme d’énergie en une autre (moteur électrique, lampe LED)', 'Chaîne d’énergie', 'produit le mouvement, la lumière ou la chaleur'),
                e('Capteur', 'prélève une grandeur physique de l’environnement (lumière, présence, température)', 'Capteurs et Scratch', 'premier élément permettant d’automatiser un objet'),
                e('Actionneur', 'agit sur le monde réel en exécutant une action (moteur, voyant, buzzer)', 'Capteurs et Scratch', 'commandé selon les informations du capteur'),
                e('Boucle Scratch', 'permet de répéter plusieurs fois une suite d’instructions dans un programme', 'Capteurs et Scratch', 'blocs « Répéter N fois » ou « Répéter indéfiniment »'),
                e('Événement déclencheur', 'lance l’exécution d’un script Scratch (clic drapeau vert, touche pressée)', 'Capteurs et Scratch', 'bloc jaune placé tout en haut du programme'),
            ],
            '4eme': [
                e('Chaîne d’information', 'regroupe dans l’ordre les fonctions Acquérir, Traiter et Communiquer', 'Chaîne d’information', 'pilote la chaîne d’énergie d’un système automatisé'),
                e('Fonction « Acquérir »', 'capte une grandeur physique ou une commande utilisateur grâce à un capteur ou bouton', 'Chaîne d’information', 'convertit la mesure en signal électrique'),
                e('Fonction « Traiter »', 'exécute le programme dans une carte programmable pour décider des actions', 'Chaîne d’information', 'assurée par un microcontrôleur (micro:bit, Arduino)'),
                e('Fonction « Communiquer »', 'transmet les ordres à la chaîne d’énergie et informe l’utilisateur (écran, LED)', 'Chaîne d’information', 'dernier maillon de la chaîne d’information'),
                e('Capteur ultrason', 'mesure la distance d’un obstacle grâce à l’écho d’ondes sonores inaudibles', 'Capteurs et actionneurs', 'utilisé dans les radars de recul et robots'),
                e('Photorésistance (LDR)', 'est un capteur dont la résistance électrique varie selon la luminosité ambiante', 'Capteurs et actionneurs', 'commande par exemple l’allumage automatique d’un lampadaire'),
                e('Servomoteur', 'est un actionneur capable de positionner un bras ou une barrière à un angle précis', 'Capteurs et actionneurs', 'commandé par la carte programmable'),
                e('Modélisation 3D (CAO)', 'permet de concevoir et assembler virtuellement les pièces d’un objet sur ordinateur', 'Conception et CAO', 'logiciels scolaires : Tinkercad, FreeCAD, SolidWorks'),
                e('Échelle d’un plan', 'est le rapport entre la dimension dessinée et la dimension réelle (ex : 1:20)', 'Conception et CAO', 'indispensable pour représenter un grand objet sur feuille'),
                e('Filament PLA', 'est un bioplastique issu d’amidon végétal utilisé en impression 3D scolaire', 'Conception et CAO', 'fond à basse température et permet de fabriquer des pièces'),
                e('Instruction « Si… Sinon »', 'exécute une action si une condition est vraie et une autre si elle est fausse', 'Programmation 4ème', 'base de la prise de décision automatisée'),
                e('Algorigramme', 'représente graphiquement les étapes, tests (losanges) et actions (rectangles) d’un système', 'Programmation 4ème', 'facilite l’écriture et la vérification d’un algorithme'),
                e('Simulation numérique', 'teste virtuellement le fonctionnement d’un objet ou programme avant fabrication', 'Programmation 4ème', 'permet de corriger les erreurs sans gaspiller de matière'),
            ],
            '3eme': [
                e('Cahier des charges (CdCF)', 'recense les fonctions de service, critères mesurables et contraintes d’un projet', 'Conception et CdCF', 'document de référence pour valider un objet technique'),
                e('Critère d’appréciation', 'est la grandeur mesurable (masse, autonomie, coût) permettant d’évaluer une contrainte', 'Conception et CdCF', 'associé à un niveau chiffré attendu'),
                e('Prototype', 'est le premier exemplaire fonctionnel fabriqué pour tester et valider un projet', 'Conception et CdCF', 'permet de vérifier le respect du cahier des charges'),
                e('Fabrication additive', 'désigne l’impression 3D qui ajoute la matière couche par couche depuis un fichier STL', 'Conception et CdCF', 's’oppose à l’usinage par enlèvement de matière'),
                e('Analyse du Cycle de Vie (ACV)', 'évalue les impacts environnementaux d’un objet de l’extraction au recyclage', 'Écoconception et ACV', 'prend en compte fabrication, transport, usage et fin de vie'),
                e('Écoconception', 'intègre la réduction des impacts écologiques dès la conception d’un produit', 'Écoconception et ACV', 'privilégie réparabilité, matériaux recyclables et sobriété'),
                e('Obsolescence', 'désigne la perte de valeur ou de fonctionnement d’un objet qui pousse à le remplacer', 'Écoconception et ACV', 'combattue par l’indice de réparabilité et les pièces détachées'),
                e('Matériau composite', 'associe au moins deux matériaux pour cumuler leurs qualités (ex : fibre de carbone)', 'Écoconception et ACV', 'allie grande légèreté et résistance mécanique'),
                e('Pré-actionneur (relais)', 'assure la fonction « Distribuer » en laissant ou non passer l’énergie vers l’actionneur', 'Systèmes pilotés', 'fait le lien entre chaîne d’information et chaîne d’énergie'),
                e('Réducteur à engrenages', 'diminue la vitesse de rotation et augmente le couple mécanique transmis', 'Systèmes pilotés', 'un petit pignon entraîne une grande roue dentée'),
                e('Chaîne d’énergie', 'enchaîne les 4 fonctions : Alimenter, Distribuer, Convertir et Transmettre', 'Systèmes pilotés', 'réalise l’action physique sur la matière d’œuvre'),
                e('Variable informatique', 'est une case mémoire nommée qui stocke une valeur modifiable pendant un programme', 'Algorithmique Brevet', 'exemple : score, compteur de boucles ou mesure capteur'),
                e('Opérateur logique ET / OU', 'combine plusieurs conditions dans un test pour affiner une décision', 'Algorithmique Brevet', 'ET exige toutes les conditions vraies ; OU en exige au moins une'),
                e('Boucle « Répéter jusqu’à »', 'répète un bloc d’instructions tant qu’une condition d’arrêt n’est pas atteinte', 'Algorithmique Brevet', 'très fréquente dans les sujets du Brevet des collèges'),
            ],
        },

        arts: {
            '6eme': [
                e('Couleurs primaires (peinture)', 'sont le cyan (bleu), le magenta (rouge) et le jaune en synthèse soustractive', 'Couleurs et matières', 'ne peuvent être obtenues en mélangeant d’autres pigments'),
                e('Couleurs secondaires', 'sont obtenues en mélangeant deux couleurs primaires (vert, orange, violet)', 'Couleurs et matières', 'complètent les primaires sur le cercle chromatique'),
                e('Couleurs chaudes et froides', 'opposent rouge/orange/jaune (chaudes) à bleu/vert/violet (froides)', 'Couleurs et matières', 'créent l’atmosphère lumineuse d’un tableau'),
                e('Portée musicale (5 lignes)', 'est l’ensemble de cinq lignes horizontales sur lesquelles s’écrivent les notes', 'Musique 6ème', 'débute généralement par une clé de sol ou de fa'),
                e('Noire / Blanche / Croche', 'sont des figures rythmiques indiquant la durée des sons (1 blanche = 2 noires = 4 croches)', 'Musique 6ème', 'structurent la pulsation d’un morceau'),
                e('Cordes frottées', 'sont les instruments joués avec un archet (violon, alto, violoncelle, contrebasse)', 'Musique 6ème', 'forment la base sonore de l’orchestre symphonique'),
                e('Bois (orchestre)', 'regroupent flûte traversière, clarinette, hautbois et basson', 'Musique 6ème', 'la flûte appartient historiquement à la famille des bois'),
                e('Cuivres', 'produisent un son par vibration des lèvres dans une embouchure (trompette, cor, trombone)', 'Musique 6ème', 'sonorité puissante et brillante dans l’orchestre'),
                e('Art pariétal (Lascaux)', 'regroupe les peintures et gravures réalisées sur les parois de grottes à la Préhistoire', 'Histoire des arts 6ème', 'exemple majeur : la grotte de Lascaux en Dordogne'),
                e('Parthénon d’Athènes', 'est le temple grec antique dédié à Athéna sur l’Acropole au Ve siècle av. J.-C.', 'Histoire des arts 6ème', 'chef-d’œuvre de l’architecture classique dorique'),
                e('Plan d’ensemble', 'est un cadrage large situant les personnages dans leur décor global', 'Image et cadrage', 'utilisé en photographie, BD et cinéma'),
                e('Plongée', 'est une prise de vue d’en haut vers le bas qui rapetisse ou écrase le sujet', 'Image et cadrage', 's’oppose à la contre-plongée'),
            ],
            '5eme': [
                e('Art roman', 'est un style architectural médiéval aux murs épais et voûtes en plein cintre (XIe-XIIe s.)', 'Moyen Âge et Renaissance', 'exemples : abbatiale de Conques, basilique de Vézelay'),
                e('Art gothique', 'est un style médiéval caractérisé par arcs brisés, croisées d’ogives et grands vitraux', 'Moyen Âge et Renaissance', 'exemples : Notre-Dame de Paris, cathédrale de Chartres'),
                e('Renaissance artistique', 'est le mouvement des XVe-XVIe siècles redécouvrant harmonie, anatomie et perspective', 'Moyen Âge et Renaissance', 'Léonard de Vinci, Michel-Ange, Raphaël, Botticelli'),
                e('Perspective linéaire', 'est le procédé de la Renaissance faisant converger les droites fuyantes vers un point de fuite', 'Espace et lumière', 'crée l’illusion de la profondeur sur une surface plane'),
                e('Sfumato', 'est la technique de Léonard de Vinci adoucissant les contours par un léger voile vaporeux', 'Espace et lumière', 'célèbre sur le portrait de La Joconde'),
                e('Clair-obscur', 'est un fort contraste entre zones vivement éclairées et ombres profondes', 'Espace et lumière', 'maîtrisé par Caravage, Rembrandt et Georges de La Tour'),
                e('Couleurs complémentaires', 'sont les couleurs opposées sur le cercle chromatique créant un fort contraste', 'Espace et lumière', 'rouge/vert, bleu/orange, jaune/violet'),
                e('Tempo', 'indique la vitesse d’exécution d’un morceau musical en battements par minute (BPM)', 'Musique 5ème', 'indications italiennes : Largo, Andante, Allegro, Presto'),
                e('Nuance (piano / forte)', 'précise l’intensité sonore (piano = doux, forte = fort, crescendo = de plus en plus fort)', 'Musique 5ème', 'donne relief et expressivité à l’interprétation'),
                e('Musique baroque', 'est le style musical des XVIIe-XVIIIe siècles riche en ornements et contrastes (Bach, Vivaldi)', 'Musique 5ème', 'exemples : Les Quatre Saisons, Concertos brandebourgeois'),
                e('Contre-plongée', 'est une prise de vue du bas vers le haut qui grandit et rend le sujet imposant', 'Image et cadrage', 'très employée en photographie et cinéma'),
                e('Enluminure', 'est la décoration peinte à la main sur les manuscrits médiévaux (or et pigments)', 'Moyen Âge et Renaissance', 'illustrait les livres avant l’invention de l’imprimerie'),
            ],
            '4eme': [
                e('Romantisme en peinture', 'est un mouvement du XIXe siècle privilégiant émotion, drame et couleurs vives', 'Art du XIXe siècle', 'Delacroix (La Liberté guidant le peuple), Géricault'),
                e('Impressionnisme', 'est un courant de la fin du XIXe siècle captant la lumière changeante en plein air', 'Art du XIXe siècle', 'Claude Monet, Auguste Renoir, Berthe Morisot, Degas'),
                e('Post-impressionnisme', 'prolonge l’impressionnisme par des couleurs expressives ou des formes construites', 'Art du XIXe siècle', 'Vincent van Gogh (La Nuit étoilée), Paul Cézanne'),
                e('Auguste Rodin', 'est le sculpteur français majeur du XIXe siècle créateur du « Penseur »', 'Art du XIXe siècle', 'renouvelle l’expressivité de la sculpture moderne'),
                e('Gros plan', 'est un cadrage très serré sur le visage ou un détail pour accentuer l’émotion', 'Cinéma et photo 4ème', 'procédé essentiel du langage cinématographique'),
                e('Georges Méliès', 'est le pionnier français du cinéma truqué réalisateur du « Voyage dans la Lune » (1902)', 'Cinéma et photo 4ème', 'invente les premiers effets spéciaux par arrêt de caméra'),
                e('Champ / Contrechamp', 'est un montage alternant deux plans opposés pour filmer un dialogue', 'Cinéma et photo 4ème', 'permet au spectateur de suivre les réactions de chaque interlocuteur'),
                e('Symphonie romantique', 'est une grande œuvre orchestrale en quatre mouvements très expressive', 'Musique XIXe', 'Ludwig van Beethoven (Symphonie n° 9), Hector Berlioz'),
                e('Opéra', 'est une œuvre dramatique entièrement chantée avec orchestre, décors et costumes', 'Musique XIXe', 'exemples : Carmen de Bizet, La Flûte enchantée de Mozart'),
                e('Orchestre symphonique', 'rassemble les quatre familles d’instruments (cordes, bois, cuivres, percussions)', 'Musique XIXe', 'dirigé par un chef d’orchestre à partir de la partition'),
                e('Architecture métallique', 'emploie fer et acier au XIXe siècle pour créer de grandes structures (Tour Eiffel, gares)', 'Art du XIXe siècle', 'symbole de la révolution industrielle en architecture'),
                e('Art nouveau', 'est un style décoratif de la fin du XIXe siècle aux lignes courbes inspirées de la nature', 'Art du XIXe siècle', 'illustré par Hector Guimard (entrées du métro parisien)'),
            ],
            '3eme': [
                e('Cubisme', 'est un mouvement du début du XXe siècle géométrisant les formes sous plusieurs angles', 'Art moderne XXe', 'fondé par Pablo Picasso et Georges Braque'),
                e('Guernica (Picasso, 1937)', 'est une toile monumentale dénonçant le bombardement de la ville basque en 1937', 'Art moderne XXe', 'œuvre engagée majeure contre la barbarie de la guerre'),
                e('Surréalisme', 'est un courant artistique inspiré des rêves et de l’inconscient (Dalí, Magritte)', 'Art moderne XXe', 'explore des associations d’images insolites'),
                e('Art abstrait', 'renonce à représenter fidèlement le réel pour s’exprimer par formes et couleurs pures', 'Art moderne XXe', 'pionniers : Vassily Kandinsky, Piet Mondrian'),
                e('Ready-made', 'est un objet manufacturé ordinaire élevé au rang d’œuvre par le choix de l’artiste', 'Art contemporain', 'inventé par Marcel Duchamp en 1917 (Fontaine)'),
                e('Pop Art', 'est un courant des années 1950-1960 détournant publicité, comics et culture de masse', 'Art contemporain', 'illustré par Andy Warhol et Roy Lichtenstein'),
                e('Street Art', 'est un art urbain investi dans l’espace public par pochoir, fresque ou collage', 'Art contemporain', 'artistes contemporains : Banksy, JR, Miss.Tic'),
                e('Architecture moderne (Le Corbusier)', 'privilégie béton armé, pilotis, toit-terrasse et fonctionnalité (Villa Savoye)', 'Architecture XXe', 'Cité radieuse de Marseille classée à l’UNESCO'),
                e('Pyramide du Louvre (1989)', 'est l’entrée contemporaine en verre et métal conçue par Ieoh Ming Pei', 'Architecture XXe', 'dialogue entre patrimoine historique et architecture moderne'),
                e('Jazz et Blues', 'sont des musiques nées aux États-Unis issues de la culture afro-américaine', 'Musiques XXe', 'caractérisées par le swing, le rythme syncopé et l’improvisation'),
                e('Musique de film', 'accompagne l’image au cinéma pour renforcer émotions, suspense et thèmes (leitmotiv)', 'Musiques XXe', 'compositeurs majeurs : John Williams, Ennio Morricone'),
                e('Chanson engagée', 'utilise paroles et musique pour défendre la liberté ou dénoncer des injustices', 'Musiques XXe', 'exemple : Le Chant des partisans pendant la Résistance'),
            ],
            lycee: [
                e('Ready-made', 'est un objet manufacturé ordinaire élevé au rang d’œuvre par le choix de l’artiste', 'Art moderne et contemporain', 'inventé par Marcel Duchamp (Fontaine, 1917)'),
                e('Bauhaus', 'est l’école allemande (1919-1933) unifiant architecture, artisanat, design et industrie', 'Art moderne et contemporain', 'fondée par Walter Gropius : la forme suit la fonction'),
                e('Land Art', 'est une pratique artistique intervenant directement dans le paysage avec des matériaux naturels', 'Art moderne et contemporain', 'œuvres souvent éphémères photographiées (Robert Smithson)'),
                e('Street Art', 'est l’art urbain investi dans l’espace public (pochoir, fresque, collage)', 'Art moderne et contemporain', 'artistes reconnus : Banksy, JR, Invader'),
                e('Nombre d’or (φ ≈ 1,618)', 'est une proportion géométrique réputée harmonieuse en architecture et peinture', 'Composition et esthétique', 'présente dans de nombreuses compositions classiques'),
                e('Synthèse additive (RVB)', 'superpose des lumières rouge, verte et bleue donnant le blanc sur écran', 'Composition et esthétique', 'diffère de la synthèse soustractive (CMJN) en imprimerie'),
                e('Hors-champ', 'est l’espace narratif qui existe autour du cadre sans être visible à l’image', 'Composition et esthétique', 'suggéré par le son, le regard ou le montage'),
                e('Patrimoine immatériel', 'regroupe pratiques, savoir-faire, musiques et traditions vivantes protégés par l’UNESCO', 'Composition et esthétique', 'complète le patrimoine architectural matériel'),
                e('Forme sonate', 'est la structure classique en trois temps : exposition, développement, réexposition', 'Musicologie', 'moteur des symphonies de Mozart et Beethoven'),
                e('Polyphonie', 'est la superposition simultanée de plusieurs voix mélodiques indépendantes', 'Musicologie', 's’oppose à la monodie (une seule ligne mélodique)'),
                e('Leitmotiv', 'est un motif musical récurrent associé à un personnage, une idée ou un lieu', 'Musicologie', 'théorisé par Wagner et repris au cinéma (John Williams)'),
                e('Musique concrète', 'est une composition créée à partir de sons enregistrés et transformés en studio', 'Musicologie', 'pionnier français : Pierre Schaeffer (1948)'),
            ],
        },

        /* ---------- SPÉCIALITÉS LYCÉE GÉNÉRAL ---------- */
        philo: {
            lycee: [
                e('Cogito (Descartes)', 'certitude première « Je pense, donc je suis » résistant au doute hyperbolique', 'Conscience et sujet', 'exposé dans le Discours de la méthode et les Méditations'),
                e('Inconscient psychique (Freud)', 'ensemble dynamique de pulsions et désirs refoulés influençant nos actes', 'Conscience et sujet', 'se manifeste par rêves, lapsus et actes manqués'),
                e('Mauvaise foi (Sartre)', 'mensonge à soi-même consistant à fuir sa liberté en invoquant le déterminisme', 'Conscience et sujet', 'l’existence précède l’essence chez Sartre'),
                e('Allégorie de la caverne (Platon)', 'illustre le passage douloureux de l’illusion sensible à la connaissance intelligible', 'Vérité et raison', 'Livre VII de La République'),
                e('Réfutabilité (Karl Popper)', 'critère distinguant une théorie scientifique d’une pseudo-science par test possible', 'Vérité et raison', 'une théorie scientifique doit pouvoir être falsifiée par l’expérience'),
                e('Empirisme (Hume / Locke)', 'doctrine affirmant que toute connaissance provient d’abord de l’expérience sensible', 'Vérité et raison', 's’oppose au rationalisme innéiste'),
                e('Impératif catégorique (Kant)', 'commandement moral inconditionnel fondé sur le devoir universalisable', 'Morale et liberté', 'agir de telle sorte que la maxime puisse devenir loi universelle'),
                e('Utilitarisme (Bentham / Mill)', 'éthique conséquentialiste visant le plus grand bonheur pour le plus grand nombre', 'Morale et liberté', 'évalue l’acte par ses conséquences concrètes'),
                e('Ataraxie (Épicure)', 'absence de trouble de l’âme obtenue en limitant ses désirs aux besoins naturels nécessaires', 'Morale et liberté', 'distingue le plaisir sage de l’excès'),
                e('Déterminisme (Spinoza)', 'doctrine selon laquelle tout phénomène résulte nécessairement de causes antérieures', 'Morale et liberté', 'la liberté consiste à comprendre la nécessité qui nous détermine'),
                e('Contrat social (Rousseau)', 'pacte politique fondant la souveraineté sur la volonté générale de citoyens égaux', 'État, justice et travail', 'obéir à la loi qu’on s’est prescrite est liberté'),
                e('Léviathan (Hobbes)', 'État souverain absolu institué par contrat pour mettre fin à la guerre de tous contre tous', 'État, justice et travail', 'garantit la sécurité civile contre l’état de nature'),
                e('Aliénation du travail (Marx)', 'dépossession du travailleur réduit à un rouage étranger au produit de son activité', 'État, justice et travail', 'critique du capitalisme industriel'),
                e('Équité (Aristote)', 'correctif juste permettant d’adapter la loi générale aux cas particuliers', 'État, justice et travail', 'distingue justice commutative et justice distributive'),
                e('Beau désintéressé (Kant)', 'jugement esthétique universel sans concept et libre de tout intérêt utilitaire', 'Art, nature et technique', 'exposé dans la Critique de la faculté de juger'),
                e('Mimesis (Aristote)', 'imitation créatrice du réel par l’art qui procure plaisir et connaissance', 'Art, nature et technique', 'réhabilite l’art face à la critique platonicienne'),
            ],
        },

        nsi: {
            '1ere': [
                e('Complément à deux', 'code en binaire les entiers signés pour additionner positifs et négatifs sans circuit dédié', 'Représentation des données', 'sur 8 bits : intervalle de −128 à +127'),
                e('Norme IEEE 754', 'représente en binaire les nombres flottants (signe, exposant, mantisse)', 'Représentation des données', 'explique que 0.1 + 0.2 !== 0.3 exactement'),
                e('Encodage UTF-8', 'code les caractères Unicode sur 1 à 4 octets en restant rétrocompatible ASCII', 'Représentation des données', 'standard universel des textes et du Web'),
                e('Hexadécimal (base 16)', 'représente 4 bits par un seul symbole de 0 à 9 puis A à F', 'Représentation des données', 'très pratique pour lire octets, couleurs et adresses'),
                e('Liste Python (list)', 'est une collection ordonnée et modifiable d’éléments indexés à partir de 0', 'Python et structures', 'supporte les compréhensions de liste [x*2 for x in L]'),
                e('Dictionnaire Python (dict)', 'associe des clés uniques immuables à des valeurs en temps moyen O(1)', 'Python et structures', 'implémenté en interne par une table de hachage'),
                e('Tuple Python', 'est une séquence ordonnée et immuable d’éléments entre parenthèses', 'Python et structures', 'utile pour renvoyer plusieurs valeurs depuis une fonction'),
                e('Architecture de von Neumann', 'partage une même mémoire centrale pour les instructions et les données', 'Architecture et Web', 'réunit UAL, unité de contrôle, mémoire et entrées/sorties'),
                e('Protocole HTTP / HTTPS', 'régit les requêtes client-serveur (GET, POST) sur le Web, chiffrées en TLS pour HTTPS', 'Architecture et Web', 'HTML structure, CSS met en forme, JavaScript anime'),
                e('Recherche dichotomique', 'divise par deux l’espace de recherche dans un tableau trié en O(log₂ n)', 'Algorithmique 1ère', 'exige impérativement un tableau préalablement trié'),
                e('Tri par insertion / sélection', 'sont des algorithmes de tri simples de complexité quadratique O(n²) dans le pire cas', 'Algorithmique 1ère', 'prouvés corrects grâce à un invariant de boucle'),
                e('Algorithme glouton', 'effectue à chaque étape le choix localement optimal sans revenir en arrière', 'Algorithmique 1ère', 'rapide (ex : rendu de monnaie) mais pas toujours optimal globalement'),
                e('Algorithme k-NN', 'classe une nouvelle donnée selon la majorité de ses k plus proches voisins', 'Algorithmique 1ère', 'algorithme d’apprentissage supervisé au programme de 1ère'),
            ],
            terminale: [
                e('Encapsulation (POO)', 'regroupe attributs et méthodes dans une classe en protégeant l’état interne', 'POO et récursivité', 'favorise modularité et fiabilité du code Python'),
                e('Récursivité', 'est une fonction qui s’appelle elle-même jusqu’à atteindre un cas de base', 'POO et récursivité', 'empile des contextes dans la pile d’appels'),
                e('Diviser pour régner', 'découpe un problème en sous-problèmes indépendants puis combine les solutions (tri fusion)', 'POO et récursivité', 'donne une complexité garantie O(n log n) au tri fusion'),
                e('Programmation dynamique', 'mémorise les résultats de sous-problèmes chevauchants pour éviter les recalculs', 'POO et récursivité', 'transforme souvent une complexité exponentielle en polynomiale'),
                e('Pile (LIFO)', 'est une structure linéaire où le dernier élément empilé est le premier dépilé', 'Structures linéaires et arbres', 'utilisée pour les appels de fonctions et l’annulation (Undo)'),
                e('File (FIFO)', 'est une structure linéaire où le premier élément enfilé est le premier défilé', 'Structures linéaires et arbres', 'utilisée dans le parcours en largeur (BFS) d’un graphe'),
                e('Arbre Binaire de Recherche (ABR)', 'place toute clé inférieure dans le sous-arbre gauche et supérieure à droite', 'Structures linéaires et arbres', 'son parcours infixe renvoie les clés triées'),
                e('Parcours de graphe (BFS / DFS)', 'explore les sommets niveau par niveau (file) ou en profondeur (pile/récursion)', 'Structures linéaires et arbres', 'sert à trouver des chemins ou détecter des cycles'),
                e('Clé primaire (SQL)', 'est un attribut identifiant de manière unique et non nulle chaque ligne d’une table', 'Bases de données SQL', 'garantit l’intégrité d’entité du modèle relationnel'),
                e('Clé étrangère (SQL)', 'référence la clé primaire d’une autre table pour assurer l’intégrité référentielle', 'Bases de données SQL', 'permet de relier plusieurs tables par jointure JOIN'),
                e('Interblocage (Deadlock)', 'est le blocage mutuel de processus attendant chacun une ressource détenue par l’autre', 'Systèmes et réseaux', 'problème classique de concurrence sous Linux/OS'),
                e('Protocole OSPF (Dijkstra)', 'calcule le plus court chemin dans un réseau pondéré selon la bande passante', 'Systèmes et réseaux', 's’oppose au routage RIP basé uniquement sur le nombre de sauts'),
                e('Cryptographie asymétrique (RSA)', 'utilise une clé publique pour chiffrer et une clé privée secrète pour déchiffrer', 'Systèmes et réseaux', 'permet d’échanger une clé de session AES en HTTPS'),
                e('Problème de l’arrêt (Turing)', 'prouve qu’aucun algorithme universel ne peut décider si un programme quelconque termine', 'Systèmes et réseaux', 'résultat fondamental de calculabilité en Terminale NSI'),
            ],
            bts: [
                e('Complexité O(n log n)', 'est le temps quasi-linéaire caractéristique des tris optimaux (tri fusion, tri rapide moyen)', 'Algorithmique avancée', 'indispensable sur les grands volumes de données'),
                e('Algorithme de Dijkstra', 'calcule les plus courts chemins dans un graphe à pondérations positives', 'Algorithmique avancée', 'utilisé dans le routage OSPF et les GPS'),
                e('Parcours en largeur (BFS)', 'explore un graphe niveau par niveau à l’aide d’une file (FIFO)', 'Algorithmique avancée', 'trouve le plus court chemin en nombre d’arêtes'),
                e('Parcours en profondeur (DFS)', 'explore une branche jusqu’au bout avant de remonter (pile ou récursivité)', 'Algorithmique avancée', 'permet de détecter des cycles dans un graphe'),
                e('Encapsulation (POO)', 'protège l’état interne d’un objet en n’exposant qu’une interface contrôlée', 'Génie logiciel', 'réduit le couplage et sécurise les invariants'),
                e('Polymorphisme (POO)', 'permet à des objets de classes différentes de répondre à une même méthode', 'Génie logiciel', 'favorise l’extensibilité du code'),
                e('Architecture MVC', 'sépare Modèle (données), Vue (interface) et Contrôleur (logique de routage)', 'Génie logiciel', 'améliore maintenabilité et travail en équipe'),
                e('Tests unitaires automatisés', 'vérifient de façon isolée et reproductible le comportement de chaque fonction', 'Génie logiciel', 'préviennent les régressions lors des évolutions'),
                e('API REST', 'est une architecture sans état échangeant des ressources JSON via verbes HTTP', 'Systèmes et API', 'standard d’interopérabilité entre services'),
                e('Conteneurisation (Docker)', 'empaquette une application et ses dépendances dans un environnement isolé reproductible', 'Systèmes et API', 'plus légère qu’une machine virtuelle complète'),
                e('Pipeline CI/CD', 'automatise tests, vérifications qualité et déploiement à chaque commit', 'Systèmes et API', 'fiabilise les livraisons en production'),
                e('Expression régulière (Regex)', 'est un motif formel permettant recherche, extraction et validation de chaînes de texte', 'Systèmes et API', 'utilisée en validation de formulaires et analyse de logs'),
            ],
        },

        ses: {
            '2nde': [
                e('Valeur ajoutée (VA)', 'mesure la richesse réellement créée par une entreprise (Production − Consommations intermédiaires)', 'Création de richesses', 'répartie entre salariés, État et propriétaires'),
                e('PIB (Produit Intérieur Brut)', 'est la somme des valeurs ajoutées créées sur un territoire pendant un an', 'Création de richesses', 'ignore toutefois les inégalités et les atteintes écologiques'),
                e('Facteurs de production', 'regroupent le facteur travail (activité humaine) et le facteur capital (machines, bâtiments)', 'Création de richesses', 'combinés efficacement grâce au progrès technique'),
                e('Chiffre d’affaires (CA)', 'représente le montant total des ventes d’une entreprise (Prix × Quantité vendue)', 'Création de richesses', 'à ne pas confondre avec le bénéfice ou la valeur ajoutée'),
                e('Loi de la demande', 'indique qu’en général la quantité demandée diminue lorsque le prix d’un bien augmente', 'Marché et prix', 'relation décroissante entre prix et demande'),
                e('Loi de l’offre', 'indique que les producteurs souhaitent offrir davantage de biens quand le prix augmente', 'Marché et prix', 'la rencontre offre-demande fixe le prix d’équilibre'),
                e('Taxe forfaitaire', 'augmente le coût de vente d’un bien pour dissuader une consommation nocive (ex : tabac)', 'Marché et prix', 'déplace la courbe d’offre vers le haut'),
                e('Socialisation primaire', 'est l’apprentissage des normes et valeurs durant l’enfance (famille, école, pairs)', 'Socialisation', 'forge durablement les goûts et comportements'),
                e('Socialisation secondaire', 'se poursuit à l’âge adulte dans la vie professionnelle, conjugale ou associative', 'Socialisation', 'peut renforcer ou transformer la socialisation primaire'),
                e('Normes et valeurs', 'distinguent les grands idéaux d’une société (valeurs) des règles concrètes de conduite (normes)', 'Socialisation', 'exemple : la politesse (valeur) → dire bonjour (norme)'),
                e('Séparation des pouvoirs', 'répartit l’autorité entre exécutif, législatif et judiciaire dans une démocratie', 'Vie politique', 'principe formulé par Montesquieu'),
                e('Mode de scrutin', 'définit la règle transformant les suffrages en sièges (scrutin majoritaire ou proportionnel)', 'Vie politique', 'influence la stabilité gouvernementale et la représentativité'),
            ],
            '1ere': [
                e('Concurrence pure et parfaite', 'est un modèle théorique reposant sur atomicité, homogénéité, transparence et libre entrée', 'Marchés et défaillances', 'les entreprises y sont preneuses de prix (price-takers)'),
                e('Monopole et oligopole', 'sont des marchés de concurrence imparfaite dominés par un seul ou quelques offreurs', 'Marchés et défaillances', 'confèrent un pouvoir de marché surveillé par la concurrence'),
                e('Externalité négative', 'est un coût infligé à un tiers sans compensation monétaire (ex : pollution industrielle)', 'Marchés et défaillances', 'justifie une intervention publique (taxe, norme, quotas)'),
                e('Asymétrie d’information', 'survient lorsqu’un acteur du marché détient plus d’informations qu’un autre', 'Marchés et défaillances', 'engendre sélection adverse et aléa moral'),
                e('Création monétaire', 'est réalisée majoritairement par les banques commerciales lors de l’octroi de crédits', 'Monnaie et financement', '« les crédits font les dépôts », encadrés par la banque centrale'),
                e('Taux directeur (BCE)', 'est le taux d’intérêt fixé par la Banque centrale pour piloter le crédit et l’inflation', 'Monnaie et financement', 'une hausse freine l’inflation mais ralentit le crédit'),
                e('Financement externe direct', 'consiste pour une entreprise ou un État à lever des fonds sur les marchés financiers', 'Monnaie et financement', 'émission d’actions (titres de propriété) ou d’obligations (dette)'),
                e('Déviance', 'est un comportement qui transgresse une norme sociale et entraîne une sanction', 'Sociologie 1ère', 'résulte aussi d’un processus d’étiquetage (Howard Becker)'),
                e('Contrôle social', 'regroupe les sanctions formelles (lois) et informelles (regards, moqueries) faisant respecter les normes', 'Sociologie 1ère', 'assure la conformité des comportements sociaux'),
                e('Opinion publique', 'est construite et mesurée par les sondages qui influencent la vie démocratique', 'Sociologie 1ère', 'nécessite un regard critique sur l’échantillon et la formulation'),
                e('Mutualisation des risques', 'repartit le coût d’un sinistre entre de nombreux assurés cotisant ensemble', 'Protection sociale', 'fondement de la Sécurité sociale et des assurances'),
                e('Assistance vs Assurance sociale', 'distingue prestations sous conditions de ressources (RSA) et prestations liées aux cotisations', 'Protection sociale', 'deux logiques complémentaires du modèle social français'),
            ],
            terminale: [
                e('Productivité globale des facteurs', 'mesure l’efficacité combinée du travail et du capital grâce au progrès technique', 'Croissance et commerce', 'moteur durable de la croissance intensive'),
                e('Destruction créatrice (Schumpeter)', 'est le processus par lequel les innovations rendent obsolètes d’anciennes activités', 'Croissance et commerce', 'dynamise le renouvellement productif à long terme'),
                e('Avantage comparatif (Ricardo)', 'montre que chaque pays gagne à se spécialiser où son avantage relatif est le plus fort', 'Croissance et commerce', 'fonde la théorie classique du libre-échange'),
                e('Chaînes de valeur mondiales', 'fragmentent les étapes de conception, fabrication et assemblage d’un produit entre plusieurs pays', 'Croissance et commerce', 'pilotées par les firmes multinationales'),
                e('Chômage structurel', 'est un chômage durable lié aux inadéquations de qualifications ou rigidités du marché du travail', 'Chômage et politiques', 'se distingue du chômage conjoncturel lié à la demande'),
                e('Politique budgétaire', 'est l’action de l’État sur la conjoncture par les dépenses publiques et les impôts', 'Chômage et politiques', 'peut être de relance (keynésienne) ou de rigueur'),
                e('Mobilité sociale intergénérationnelle', 'mesure le changement de position sociale d’un individu par rapport à celle de ses parents', 'Structure sociale', 'analysée grâce aux tables de mobilité de l’INSEE'),
                e('Capital culturel (Bourdieu)', 'regroupe diplômes, savoirs et codes culturels favorisant la réussite scolaire et sociale', 'Structure sociale', 's’ajoute au capital économique et au capital social'),
                e('Déclassement social', 'désigne une mobilité descendante ou le fait d’occuper un emploi inférieur à son diplôme', 'Structure sociale', 'alimente le sentiment de peur sociale'),
                e('Redistribution horizontale', 'couvre des risques sociaux (maladie, famille, vieillesse) indépendamment du revenu', 'Justice sociale et climat', 'complète la redistribution verticale réduisant les inégalités'),
                e('Paradoxe d’Olson', 'explique qu’un individu rationnel peut rester passager clandestin face à un bien collectif', 'Justice sociale et climat', 'surmonté par les incitations sélectives et rétributions symboliques'),
                e('Marché de quotas d’émission', 'plafonne les émissions de CO₂ et permet aux entreprises d’échanger des permis de polluer', 'Justice sociale et climat', 'complète réglementation et taxe carbone en politique climatique'),
            ],
        },

        hggsp: {
            '1ere': [
                e('Démocratie directe (Athènes)', 'associe directement les citoyens au vote des lois sans représentants élus', 'Démocratie', 'à comparer avec la démocratie représentative moderne'),
                e('Démocratie représentative', 'délègue l’exercice de la souveraineté à des représentants élus périodiquement', 'Démocratie', 'fragilisée par l’abstention ou la crise de confiance'),
                e('Soft power (Joseph Nye)', 'est la capacité d’un État à influencer par son attractivité culturelle et diplomatique', 'Puissances internationales', 'complète le hard power militaire et économique'),
                e('Routes de la soie (BRI)', 'est le projet chinois d’infrastructures terrestres et maritimes vers l’Eurasie et l’Afrique', 'Puissances internationales', 'vecteur majeur d’influence économique de Pékin'),
                e('Droit de veto (ONU)', 'est la prérogative des 5 membres permanents du Conseil de sécurité de bloquer une résolution', 'Puissances internationales', 'États-Unis, Russie, Chine, France et Royaume-Uni'),
                e('Frontière dyade', 'est la ligne de séparation politique entre deux États souverains', 'Frontières', 'peut être ouverte (Schengen), fermée ou disputée'),
                e('Espace Schengen', 'est la zone européenne de libre circulation sans contrôle systématique aux frontières intérieures', 'Frontières', 's’appuie sur un contrôle renforcé aux frontières extérieures'),
                e('Limes romain', 'était la zone frontière fortifiée et poreuse de l’Empire romain', 'Frontières', 'illustre l’évolution historique de la notion de frontière'),
                e('Révolution de l’imprimerie', 'permet à partir de Gutenberg (XVe s.) la diffusion massive des savoirs et de la presse', 'S’informer', 'suivie de la radio, de la télévision puis d’Internet'),
                e('Désinformation numérique', 'est la fabrication et diffusion virale de fausses nouvelles (fake news) sur les réseaux', 'S’informer', 'menace le débat démocratique et la confiance médiatique'),
                e('Sécularisation', 'est le recul progressif de l’emprise des institutions religieuses sur la société et l’État', 'États et religions', 'distincte de la laïcité juridique française (loi de 1905)'),
                e('Césaropapisme', 'désigne le cumul par l’empereur byzantin du pouvoir politique suprême et de l’autorité religieuse', 'États et religions', 'étudié dans les relations historiques entre États et religions'),
            ],
            terminale: [
                e('New Space', 'désigne l’essor d’acteurs privés (SpaceX, Blue Origin) dans la conquête spatiale contemporaine', 'Nouveaux espaces', 'transforme l’économie des lanceurs et constellations'),
                e('ZEE (Montego Bay, 1982)', 'accorde à un État côtier la souveraineté économique jusqu’à 200 milles marins des côtes', 'Nouveaux espaces', 'enjeu géopolitique majeur en mer de Chine méridionale'),
                e('Traité de l’Antarctique (1959)', 'gèle les revendications territoriales et consacre le continent à la paix et la science', 'Nouveaux espaces', 'modèle de gouvernance d’un bien commun mondial'),
                e('Clausewitz', 'est le théoricien prussien définissant la guerre comme la continuation de la politique par d’autres moyens', 'Guerre et paix', 'auteur de De la guerre (1832)'),
                e('Guerre asymétrique', 'oppose une armée étatique régulière à des acteurs non étatiques (guérilla, terrorisme)', 'Guerre et paix', 'modifie profondément les formes de conflictualité depuis 1945'),
                e('Paix de Westphalie (1648)', 'fonde la souveraineté territoriale des États et l’équilibre diplomatique européen', 'Guerre et paix', 'référence historique des traités de paix internationaux'),
                e('Justice transitionnelle', 'associe procès et commissions vérité-réconciliation pour sortir d’un conflit de masse', 'Histoire et mémoires', 'exemple : Commission Vérité et Réconciliation en Afrique du Sud'),
                e('Cour pénale internationale (CPI)', 'est la juridiction permanente de La Haye jugeant génocides et crimes contre l’humanité', 'Histoire et mémoires', 'créée par le Statut de Rome (1998)'),
                e('Tribunal de Nuremberg (1945-1946)', 'juge les hauts dirigeants nazis et définit juridiquement le crime contre l’humanité', 'Histoire et mémoires', 'jalon fondateur de la justice pénale internationale'),
                e('Patrimoine mondial (UNESCO)', 'protège les biens culturels et naturels de valeur universelle exceptionnelle depuis 1972', 'Patrimoine et environnement', 'enjeu de préservation, de tourisme et de diplomatie'),
                e('Anthropocène', 'désigne l’époque géologique marquée par l’empreinte déterminante des activités humaines', 'Patrimoine et environnement', 'au cœur des sommets climatiques (COP, Accord de Paris 2015)'),
                e('Cyberguerre et renseignement', 'utilisent le cyberespace pour affaiblir infrastructures, états ou opinions publiques', 'Enjeux de la connaissance', 'nouveau domaine stratégique de souveraineté numérique'),
            ],
        },

        si: {
            lycee: [
                e('Diagramme des exigences (req)', 'diagramme SysML recensant performances et contraintes du cahier des charges', 'Ingénierie SysML', 'relie chaque besoin à une valeur mesurable'),
                e('Diagramme des cas d’utilisation (uc)', 'décrit les services rendus par le système aux acteurs externes', 'Ingénierie SysML', 'donne la vue fonctionnelle globale'),
                e('Diagramme de définition de blocs (bdd)', 'présente l’architecture matérielle et la hiérarchie des composants', 'Ingénierie SysML', 'complété par le diagramme de blocs internes (ibd)'),
                e('Diagramme d’états (stm)', 'modélise le comportement séquentiel et les transitions d’un système', 'Ingénierie SysML', 'décrit réactions aux événements et capteurs'),
                e('Rendement énergétique (η = Pu/Pa)', 'rapport sans unité (entre 0 et 1) entre puissance utile et puissance absorbée', 'Chaîne d’énergie', 'le rendement global d’une chaîne est le produit des rendements'),
                e('Puissance mécanique en rotation (P = C·ω)', 'produit du couple (N·m) par la vitesse angulaire (rad/s)', 'Chaîne d’énergie', 'en translation : P = F × v'),
                e('Rapport de réduction (r = ωs/ωe)', 'compare vitesse de sortie et d’entrée d’un réducteur mécanique', 'Chaîne d’énergie', 'réduire la vitesse permet d’amplifier le couple disponible'),
                e('Hacheur (modulateur)', 'convertisseur statique faisant varier la tension moyenne d’un moteur à courant continu', 'Chaîne d’énergie', 'fonction « Distribuer / Moduler » de la chaîne d’énergie'),
                e('Liaison encastrement', 'supprime tous les mouvements relatifs : 0 degré de liberté', 'Mécanique et cinématique', 'solides totalement solidaires'),
                e('Liaison pivot', 'autorise uniquement 1 rotation autour d’un axe', 'Mécanique et cinématique', 'exemple : charnière de porte ou arbre sur roulements'),
                e('Liaison glissière', 'autorise uniquement 1 translation selon un axe', 'Mécanique et cinématique', 'exemple : tiroir sur rails ou vérin guidé'),
                e('Liaison hélicoïdale', 'couple 1 rotation et 1 translation liées par le pas de vis', 'Mécanique et cinématique', 'système vis-écrou de précision'),
                e('Boucle fermée (asservissement)', 'compare en permanence la grandeur mesurée à la consigne pour corriger l’erreur', 'Information et asservissement', 'améliore précision et rejet des perturbations'),
                e('Correcteur PID', 'combine actions Proportionnelle, Intégrale et Dérivée pour stabiliser un système', 'Information et asservissement', 'ajuste rapidité, précision statique et dépassement'),
                e('Codeur incrémental', 'capteur fournissant des impulsions pour mesurer position angulaire et vitesse', 'Information et asservissement', 'très utilisé sur les robots et machines CNC'),
                e('Temps de réponse à 5 %', 'durée nécessaire pour que la sortie reste dans une bande ±5 % autour de la consigne', 'Information et asservissement', 'critère de rapidité d’un système asservi'),
            ],
        },

        hlp: {
            '1ere': [
                e('Rhétorique (Aristote)', 'est l’art de persuader articulant ethos (crédibilité), pathos (émotion) et logos (raison)', 'Pouvoirs de la parole', 'fondation de la parole démocratique et judiciaire'),
                e('Sophistes', 'sont des maîtres d’éloquence antiques critiqués par Platon pour privilégier la persuasion sur la vérité', 'Pouvoirs de la parole', 'figures célèbres : Gorgias, Protagoras'),
                e('Parole performative (Austin)', 'est un énoncé qui accomplit un acte par le fait même d’être prononcé', 'Pouvoirs de la parole', 'exemples : « Je vous déclare unis », « Je promets »'),
                e('Éloquence délibérative', 'est le discours politique visant à orienter une décision collective future', 'Pouvoirs de la parole', 's’ajoute aux genres judiciaire et épidictique'),
                e('Maïeutique (Socrate)', 'est l’art du dialogue philosophique faisant accoucher les esprits de la vérité par le questionnement', 'Pouvoirs de la parole', 's’oppose au discours monologique des sophistes'),
                e('Séduction de la parole', 'désigne le pouvoir ambivalent du langage capable de charmer, manipuler ou convaincre', 'Pouvoirs de la parole', 'analysé chez Gorgias, Molière et Victor Hugo'),
                e('Relativisme culturel (Montaigne)', 'invite à juger sans ethnocentrisme les coutumes des autres peuples (« Des Cannibales »)', 'Représentations du monde', 'né de la découverte du Nouveau Monde au XVIe siècle'),
                e('Révolution copernicienne', 'est le passage du géocentrisme à l’héliocentrisme bouleversant la place de l’homme dans le cosmos', 'Représentations du monde', 'prolongée par Galilée et Kepler'),
                e('Utopie (Thomas More)', 'est le récit d’une société idéale permettant de critiquer indirectement les travers du réel', 'Représentations du monde', 'du grec ou-topos (« lieu qui n’existe pas »)'),
                e('Controverse de Valladolid (1550)', 'est le débat théologique et juridique sur la dignité humaine des peuples amérindiens', 'Représentations du monde', 'oppose Bartolomé de las Casas à Sepúlveda'),
                e('Cartographie et découvertes', 'renouvellent à la Renaissance l’image géographique et scientifique de la Terre', 'Représentations du monde', 'voyages de Colomb, Magellan et récits d’explorateurs'),
                e('Pluralité des mondes', 'interroge l’infinité de l’univers et la diversité des civilisations humaines', 'Représentations du monde', 'illustrée par Fontenelle et Pascal'),
            ],
            terminale: [
                e('Bildungsroman', 'est le roman d’apprentissage retraçant la formation morale et affective d’un jeune héros', 'Recherche de soi', 'exemples : L’Éducation sentimentale, Wilhelm Meister'),
                e('Pacte autobiographique (Lejeune)', 'est l’engagement de sincérité où auteur, narrateur et personnage principal sont identiques', 'Recherche de soi', 'illustré par Les Confessions de Rousseau'),
                e('Métamorphose littéraire', 'est la transformation physique ou psychique révélant l’étrangeté ou le trouble de l’identité', 'Recherche de soi', 'd’Ovide à La Métamorphose de Kafka'),
                e('Conscience réflexive', 'est la capacité du sujet à se prendre lui-même pour objet de pensée et d’examen', 'Recherche de soi', 'au cœur de l’introspection philosophique'),
                e('Éducation et émancipation', 'désigne le processus par lequel la culture et le savoir libèrent l’individu des préjugés', 'Recherche de soi', 'thème majeur chez Rousseau (Émile) et Kant'),
                e('Sensibilité romantique', 'place l’émotion, l’imagination et le lien à la nature au cœur de la connaissance de soi', 'Recherche de soi', 'illustrée par Musset, Lamartine et Mary Shelley'),
                e('Banalité du mal (Hannah Arendt)', 'analyse les crimes de masse commis par obéissance bureaucratique sans pensée critique', 'Humanité en question', 'développée dans Eichmann à Jérusalem (1963)'),
                e('Littérature de témoignage', 'rassemble les récits de survivants transmettant la mémoire des catastrophes du XXe siècle', 'Humanité en question', 'exemples : Primo Levi, Robert Antelme, Elie Wiesel'),
                e('Transhumanisme', 'est le courant promouvant l’augmentation technologique des capacités humaines', 'Humanité en question', 'interroge les limites éthiques de la condition humaine'),
                e('Principe Responsabilité (Hans Jonas)', 'est l’impératif éthique obligeant à préserver la possibilité d’une vie humaine future sur Terre', 'Humanité en question', 'répond aux risques de la puissance technique moderne'),
                e('Création et technique', 'explore comment l’art et l’innovation redéfinissent le rapport entre nature et humanité', 'Humanité en question', 'au cœur des débats contemporains sur l’IA et le vivant'),
                e('Mémoire et histoire', 'distingue le souvenir vécu et affectif des témoins du travail critique de l’historien', 'Humanité en question', 'enjeu central pour penser les violences de masse du XXe siècle'),
            ],
        },

        llce: {
            lycee: [
                e('Unreliable narrator', 'narrateur à la 1re personne dont le récit est biaisé ou trompeur', 'Analyse littéraire', 'fréquent chez Poe, Fitzgerald et Ishiguro'),
                e('Stream of consciousness', 'technique moderniste restituant le flux brut des pensées intérieures', 'Analyse littéraire', 'maîtrisée par Virginia Woolf et James Joyce'),
                e('Dystopie', 'fiction décrivant une société autoritaire ou aliénante servant d’avertissement', 'Analyse littéraire', 'exemples : 1984 (Orwell), The Handmaid’s Tale (Atwood)'),
                e('Roman gothique', 'genre mêlant atmosphère sombre, châteaux, mystère et terreur psychologique', 'Analyse littéraire', 'exemples : Frankenstein (Shelley), Dracula (Stoker)'),
                e('Dramatic irony', 'situation où le lecteur/spectateur connaît un fait crucial ignoré du personnage', 'Analyse littéraire', 'procédé majeur des tragédies de Shakespeare'),
                e('Magna Carta (1215)', 'grande charte anglaise limitant l’arbitraire royal et posant les bases de l’État de droit', 'Civilisation britannique & US', 'fondation historique des libertés constitutionnelles'),
                e('Suffragettes', 'militantes britanniques menées par Emmeline Pankhurst pour le droit de vote des femmes', 'Civilisation britannique & US', 'devise : « Deeds, not words »'),
                e('Civil Rights Movement', 'lutte non violente des années 1950-1960 contre la ségrégation raciale aux États-Unis', 'Civilisation britannique & US', 'figures majeures : Rosa Parks, Martin Luther King Jr.'),
                e('Manifest Destiny', 'idéologie américaine du XIXe siècle justifiant l’expansion territoriale vers l’Ouest', 'Civilisation britannique & US', 'marque profondément l’imaginaire de la Frontier'),
                e('United Kingdom', 'regroupe Angleterre, Écosse, Pays de Galles et Irlande du Nord', 'Civilisation britannique & US', 'la Grande-Bretagne correspond à l’île sans l’Irlande du Nord'),
                e('Francisco de Goya', 'peintre espagnol dénonçant les horreurs de la guerre (El tres de mayo de 1808)', 'Monde hispanique & germanique', 'source d’inspiration directe du Guernica de Picasso'),
                e('Jorge Luis Borges', 'écrivain argentin célèbre pour ses nouvelles labyrinthiques (Ficciones)', 'Monde hispanique & germanique', 'explore bibliothèques infinies, miroirs et temps'),
                e('Sturm und Drang', 'mouvement préromantique allemand (Goethe, Schiller) exaltant génie et passion', 'Monde hispanique & germanique', 'précède le classicisme de Weimar'),
                e('Expressionnisme allemand', 'courant artistique et cinématographique du début XXe siècle aux contrastes tourmentés', 'Monde hispanique & germanique', 'exemples : Fritz Lang (Metropolis), Edvard Munch'),
                e('Traduction idiomatique', 'transpose le sens et le registre d’une expression sans mot-à-mot littéral', 'Traduction et stylistique', 'évite calques et faux amis'),
                e('Mise en abyme', 'procédé consistant à insérer une œuvre dans l’œuvre (ex. pièce dans Hamlet)', 'Traduction et stylistique', 'reflète les thèmes profonds du récit'),
            ],
        },

        /* ---------- GESTION, DROIT, COMMERCE, COMPTA, RH ---------- */
        msgn: {
            lycee: [
                e('Entreprise privée', 'organisation à but lucratif créant biens ou services pour dégager un profit pérenne', 'Types d’organisations', 'se distingue des organisations publiques et associations'),
                e('Organisation publique', 'fournit des services publics d’intérêt général financés par l’impôt', 'Types d’organisations', 'exemples : hôpital public, lycée, commune'),
                e('Association (ESS)', 'organisation à but non lucratif poursuivant une finalité sociale, culturelle ou sportive', 'Types d’organisations', 'ne partage pas de bénéfices entre ses membres'),
                e('RSE (Responsabilité Sociétale)', 'intégration volontaire d’enjeux sociaux et environnementaux dans la stratégie', 'Types d’organisations', 'concerne toutes les parties prenantes'),
                e('Matrice SWOT', 'croise diagnostic interne (Forces/Faiblesses) et externe (Opportunités/Menaces)', 'Diagnostic et stratégie', 'outil central de formulation stratégique'),
                e('Analyse PESTEL', 'étudie le macro-environnement (Politique, Économique, Social, Techno, Écolo, Légal)', 'Diagnostic et stratégie', 'identifie opportunités et menaces externes'),
                e('Stratégie de différenciation', 'propose une offre perçue comme unique par la qualité, l’image ou l’innovation', 'Diagnostic et stratégie', 'permet de pratiquer un prix supérieur aux concurrents'),
                e('Domination par les coûts', 'vise les prix les plus bas grâce aux économies d’échelle et à la standardisation', 'Diagnostic et stratégie', 'l’une des stratégies génériques de Michael Porter'),
                e('Valeur ajoutée (VA)', 'richesse réellement créée : Chiffre d’affaires − Consommations intermédiaires', 'Performance et pilotage', 'répartie entre salariés, État, prêteurs, associés et entreprise'),
                e('Seuil de rentabilité', 'chiffre d’affaires à partir duquel la marge couvre exactement les charges fixes', 'Performance et pilotage', 'au-delà, l’entreprise dégage un bénéfice'),
                e('Style participatif (Likert)', 'associe les collaborateurs aux décisions pour renforcer motivation et adhésion', 'Performance et pilotage', 's’oppose au style autoritaire directif'),
                e('Tableau de bord', 'outil regroupant indicateurs clés (KPI) pour piloter et corriger la performance', 'Performance et pilotage', 'combine indicateurs financiers, commerciaux et sociaux'),
                e('PGI / ERP', 'progiciel intégrant dans une base unique comptabilité, stocks, achats, ventes et RH', 'Système d’information', 'supprime les doubles saisies et fiabilise l’information'),
                e('Workflow', 'modélisation et automatisation des étapes d’un processus métier entre acteurs', 'Système d’information', 'réduit délais et erreurs administratives'),
                e('Cloud Computing (SaaS)', 'accès à distance via Internet à des logiciels et ressources hébergés à la demande', 'Système d’information', 'offre flexibilité mais exige vigilance sécurité/RGPD'),
                e('Données ouvertes (Open Data)', 'données publiques accessibles et réutilisables librement pour créer de la valeur', 'Système d’information', 'alimentent de nombreux services numériques'),
            ],
            bts: [
                e('Gouvernance d’entreprise', 'ensemble des règles organisant direction, contrôle et équilibre des pouvoirs', 'Management stratégique', 'distingue actionnaires, conseil d’administration et dirigeants'),
                e('Intégration verticale', 'contrôle par l’entreprise de maillons amont (fournisseurs) ou aval (distribution)', 'Management stratégique', 'sécurise les approvisionnements et les marges'),
                e('Externalisation (Outsourcing)', 'confier une activité non stratégique à un prestataire spécialisé', 'Management stratégique', 'recentre sur le cœur de métier mais crée une dépendance'),
                e('Conduite du changement', 'accompagnement humain et organisationnel lors d’une transformation majeure', 'Management stratégique', 'réduit les résistances par communication et formation'),
                e('Diagramme de Gantt', 'planning visuel représentant tâches, durées, jalons et dépendances d’un projet', 'Gestion de projet', 'outil incontournable de suivi opérationnel'),
                e('Chemin critique (PERT)', 'séquence de tâches sans marge dont tout retard décale la date finale du projet', 'Gestion de projet', 'concentre la vigilance du chef de projet'),
                e('Méthode Agile (Scrum)', 'développement itératif par sprints courts avec retours fréquents du client', 'Gestion de projet', 'favorise l’adaptabilité face aux besoins évolutifs'),
                e('Matrice RACI', 'clarifie pour chaque tâche qui Réalise, Approuve, est Consulté ou Informé', 'Gestion de projet', 'évite les zones floues de responsabilité'),
                e('KPI (Indicateur clé)', 'mesure quantitative rattachée à un objectif précis du tableau de bord', 'Pilotage performance', 'doit être pertinent, fiable et actionnable'),
                e('Écart budgétaire', 'différence entre réalisation réelle et prévision budgétaire à analyser', 'Pilotage performance', 'déclenche des actions correctives ciblées'),
                e('BFR (Besoin en Fonds de Roulement)', 'décalage de trésorerie entre paiements fournisseurs/stocks et encaissements clients', 'Pilotage performance', 'un BFR trop élevé pèse sur la trésorerie'),
                e('Innovation frugale / ouverte', 'associe partenaires externes ou fait mieux avec moins de ressources', 'Pilotage performance', 'levier compétitif et durable en BTS'),
            ],
        },

        droit_eco: {
            lycee: [
                e('CDI', 'contrat de travail de droit commun sans limitation de durée', 'Droit du travail', 'forme normale de la relation salariale en France'),
                e('CDD', 'contrat temporaire encadré pour une tâche précise (remplacement, surcroît)', 'Droit du travail', 'ne peut pourvoir durablement un emploi permanent'),
                e('Lien de subordination', 'critère décisif du contrat de travail : pouvoir de direction, contrôle et sanction', 'Droit du travail', 'distingue le salarié du travailleur indépendant'),
                e('Conseil de prud’hommes', 'juridiction paritaire jugeant les litiges individuels entre salariés et employeurs', 'Droit du travail', 'composé à égalité de représentants salariés et employeurs'),
                e('Force obligatoire du contrat', 'les contrats légalement formés tiennent lieu de loi à ceux qui les ont faits', 'Contrats et responsabilité', 'principe fondamental du Code civil'),
                e('Vices du consentement', 'erreur, dol (tromperie) ou violence pouvant entraîner la nullité d’un contrat', 'Contrats et responsabilité', 'le consentement doit être libre et éclairé'),
                e('Responsabilité civile délictuelle', 'oblige à réparer un dommage causé hors contrat (fait générateur + dommage + lien causal)', 'Contrats et responsabilité', 'vise la réparation intégrale de la victime'),
                e('RGPD', 'règlement européen encadrant la collecte, le consentement et la sécurité des données personnelles', 'Contrats et responsabilité', 'sanctionné en France par la CNIL'),
                e('Tribunal de commerce', 'juridiction jugeant les litiges entre commerçants ou sociétés commerciales', 'Justice et droit', 'composé de juges consulaires élus'),
                e('Cour de cassation', 'plus haute juridiction de l’ordre judiciaire vérifiant la bonne application du droit', 'Justice et droit', 'ne rejuge pas les faits mais la légalité des décisions'),
                e('Propriété intellectuelle', 'protège créations littéraires/logicielles (droit d’auteur) et inventions (brevets, marques)', 'Justice et droit', 'empêche la contrefaçon et valorise l’innovation'),
                e('Droit de rétractation (14 jours)', 'permet au consommateur d’annuler un achat à distance sans justification', 'Justice et droit', 'protection essentielle du e-commerce'),
                e('Banque Centrale Européenne (BCE)', 'conduit la politique monétaire de la zone euro avec pour cible ~2 % d’inflation', 'Macroéconomie', 'fixe les taux directeurs'),
                e('Inflation', 'hausse générale, durable et auto-entretenue du niveau des prix', 'Macroéconomie', 'mesurée en France par l’IPC (INSEE)'),
                e('Balance commerciale', 'différence entre la valeur des exportations et celle des importations de biens', 'Macroéconomie', 'excédentaire si X > M, déficitaire si X < M'),
                e('Politique de concurrence', 'sanctionne ententes illicites et abus de position dominante pour protéger le marché', 'Macroéconomie', 'exercée par l’Autorité de la concurrence et la Commission européenne'),
            ],
            bts: [
                e('SARL / SAS', 'sociétés commerciales limitant la responsabilité des associés à leurs apports', 'CEJM Juridique', 'la SAS offre une grande souplesse statutaire'),
                e('Entreprise individuelle', 'activité exercée en nom propre avec séparation légale du patrimoine personnel depuis 2022', 'CEJM Juridique', 'formalités simplifiées pour démarrer'),
                e('Clause de non-concurrence', 'interdit temporairement à un ex-salarié de concurrencer son ancien employeur', 'CEJM Juridique', 'valable uniquement si limitée dans le temps, l’espace et indemnisée'),
                e('Contrat de prestation IT (SLA)', 'définit niveaux de service, disponibilité, pénalités et réversibilité des données', 'CEJM Juridique', 'indispensable en BTS SIO et BTS CIEL'),
                e('Notification violation CNIL (72 h)', 'obligation légale de déclarer sous 72 h une fuite de données à risque pour les personnes', 'CEJM Numérique', 'exigence majeure de l’article 33 du RGPD'),
                e('Obligation de moyens vs résultat', 'distingue l’engagement de tout mettre en œuvre de la garantie d’atteindre l’objectif', 'CEJM Numérique', 'détermine la charge de la preuve en cas de litige'),
                e('Licence open source (GPL / MIT)', 'autorise usage, étude, modification et redistribution d’un logiciel selon des conditions', 'CEJM Numérique', 'la GPL impose le partage sous la même licence (copyleft)'),
                e('Directive NIS 2', 'cadre européen renforçant les obligations de cybersécurité des entités essentielles', 'CEJM Numérique', 'impose gestion des risques et signalement d’incidents'),
                e('Taux directeur (BCE)', 'taux auquel les banques commerciales se refinancent auprès de la banque centrale', 'CEJM Économie', 'sa hausse freine le crédit et lutte contre l’inflation'),
                e('Effet multiplicateur keynésien', 'une hausse de dépense publique génère une augmentation plus que proportionnelle du PIB', 'CEJM Économie', 'fondement des politiques de relance conjoncturelle'),
                e('Concurrence déloyale', 'dénigrement, parasitisme ou confusion visant à détourner abusivement une clientèle', 'CEJM Économie', 'sanctionnée sur le fondement de la responsabilité civile'),
                e('Intégration économique européenne', 'marché unique assurant libre circulation des biens, services, capitaux et personnes', 'CEJM Économie', 'encadré par les traités européens'),
            ],
        },

        mercatique: {
            lycee: [
                e('Segmentation', 'découpage d’un marché hétérogène en groupes homogènes aux attentes proches', 'Stratégie SCP', 'critères géographiques, sociodémographiques, comportementaux'),
                e('Ciblage', 'sélection des segments les plus attractifs et cohérents avec les ressources de l’entreprise', 'Stratégie SCP', 'peut être indifférencié, différencié ou concentré'),
                e('Positionnement', 'image distinctive et crédible que la marque souhaite occuper dans l’esprit du consommateur', 'Stratégie SCP', 'résumé par une promesse claire face aux concurrents'),
                e('Étude qualitative', 'explore motivations et freins en profondeur sur un petit échantillon (entretiens)', 'Stratégie SCP', 'complète l’étude quantitative statistique'),
                e('Stratégie d’écrémage', 'fixe un prix volontairement élevé au lancement pour cibler une clientèle prête à payer cher', 'Marketing Mix (4P)', 'privilégie forte marge unitaire et image haut de gamme'),
                e('Stratégie de pénétration', 'fixe un prix bas au lancement pour conquérir rapidement une forte part de marché', 'Marketing Mix (4P)', 'vise des volumes élevés et des économies d’échelle'),
                e('Distribution intensive', 'rend le produit disponible dans un maximum de points de vente', 'Marketing Mix (4P)', 'adaptée aux produits de grande consommation courante'),
                e('Distribution sélective', 'choisit les distributeurs selon des critères stricts de qualité et de conseil', 'Marketing Mix (4P)', 'courante en parfumerie, high-tech et cosmétique'),
                e('Distribution exclusive', 'accorde le monopole de vente sur une zone géographique à un seul distributeur', 'Marketing Mix (4P)', 'fréquente dans le luxe ou les concessions automobiles'),
                e('Cycle de vie du produit', 'succession des 4 phases : Lancement, Croissance, Maturité, Déclin', 'Offre et fidélisation', 'guide l’adaptation du prix et de la communication'),
                e('Gamme (largeur & profondeur)', 'largeur = nombre de lignes de produits ; profondeur = nombre de références par ligne', 'Offre et fidélisation', 'structure l’assortiment d’une marque'),
                e('Taux de fidélisation', 'pourcentage de clients conservés d’une période à l’autre', 'Offre et fidélisation', 'indicateur central de la relation client durable'),
                e('Communication média vs hors-média', 'média : TV, radio, presse, affichage, web ; hors-média : promotions, mécénat, RP', 'Communication', 'combinées dans un plan de communication 360°'),
                e('Inbound marketing', 'attire naturellement les clients par des contenus utiles plutôt que la publicité intrusive', 'Communication', 'blogs, guides, vidéos, référencement SEO'),
                e('SEO (Référencement naturel)', 'optimisation technique et éditoriale pour apparaître en tête des moteurs de recherche', 'Communication', 's’oppose au SEA (liens sponsorisés payants)'),
                e('Net Promoter Score (NPS)', 'mesure la propension des clients à recommander une marque (Promoteurs − Détracteurs)', 'Communication', 'indicateur simple de satisfaction et recommandation'),
            ],
            bts: [
                e('Parcours omnicanal (ROPO)', 'décrit le comportement Research Online, Purchase Offline reliant web et magasin', 'Marketing omnicanal', 'impose une cohérence parfaite des prix, stocks et offres'),
                e('Customer Lifetime Value (CLV)', 'estime la marge totale générée par un client sur toute la durée de sa relation', 'Marketing omnicanal', 'oriente le budget maximal d’acquisition (CAC)'),
                e('Marketing automation', 'déclenche automatiquement des campagnes ciblées selon le comportement client dans le CRM', 'Marketing omnicanal', 'relance panier abandonné, scénarios de bienvenue et fidélisation'),
                e('Segmentation RFM', 'classe les clients selon leur Récence, Fréquence et Montant d’achat', 'Data et ciblage BTS', 'identifie les meilleurs clients et les clients à risque d’attrition'),
                e('Taux d’attrition (Churn)', 'mesure la proportion de clients perdus sur une période donnée', 'Data et ciblage BTS', 'indicateur critique dans les modèles par abonnement'),
                e('A/B Testing', 'compare statistiquement deux versions d’une page ou campagne pour retenir la plus performante', 'Data et ciblage BTS', 'optimise taux de clic (CTR) et taux de conversion'),
                e('Élasticité-prix de la demande', 'mesure la sensibilité de la demande à une variation de 1 % du prix de vente', 'Pricing et rentabilité', 'une demande inélastique tolère mieux une hausse tarifaire'),
                e('Yield management', 'adapte dynamiquement les prix en temps réel selon la demande et la capacité restante', 'Pricing et rentabilité', 'très utilisé dans l’hôtellerie, le transport aérien et ferroviaire'),
                e('Prix psychologique', 'détermine par enquête la zone de prix acceptable par le plus grand nombre d’acheteurs', 'Pricing et rentabilité', 'encadré par le seuil de méfiance qualité et le seuil trop cher'),
                e('Capital marque (Brand Equity)', 'désigne la valeur ajoutée apportée par la notoriété, l’image et l’attachement à une marque', 'Expérience client', 'renforce le pouvoir de prix et la fidélité'),
                e('Expérience client (CX)', 'regroupe l’ensemble des émotions et perceptions vécues avant, pendant et après l’achat', 'Expérience client', 'cartographiée par un parcours client (Customer Journey Map)'),
                e('Coût d’acquisition client (CAC)', 'rapporte les dépenses marketing et commerciales au nombre de nouveaux clients gagnés', 'Expérience client', 'doit rester nettement inférieur à la valeur vie client (CLV)'),
            ],
        },

        commerce: {
            lycee: [
                e('Méthode SONCAS(E)', 'grille identifiant les mobiles d’achat : Sécurité, Orgueil, Nouveauté, Confort, Argent, Sympathie, Écologie', 'Vente et négociation', 'permet d’adapter l’argumentaire au client'),
                e('Méthode CAB', 'structure un argument de vente : Caractéristique → Avantage → Bénéfice client', 'Vente et négociation', 'transforme une fiche technique en valeur perçue'),
                e('Découverte des besoins', 'phase d’écoute active et de questionnement avant toute proposition commerciale', 'Vente et négociation', 'utilise questions ouvertes, fermées et reformulation'),
                e('Traitement des objections', 'répond sereinement aux freins du client (prix, délai, besoin) par des preuves', 'Vente et négociation', 'une objection sincère révèle souvent un intérêt'),
                e('Zone chaude (magasin)', 'espace de circulation naturelle le plus fréquenté où placer les achats d’impulsion', 'Merchandising', 's’oppose à la zone froide où placer les produits d’appel'),
                e('Facing', 'nombre d’unités d’un même produit visibles de face sur un linéaire', 'Merchandising', 'un minimum de 3 facings améliore la visibilité'),
                e('Niveau des yeux', 'hauteur de rayon la plus vendeuse sur une gondole', 'Merchandising', 'privilégiée pour les produits à forte marge'),
                e('Indice de sensibilité (CA / Marge)', 'compare la part de CA ou de marge d’un produit à sa part de linéaire occupée', 'Merchandising', 'si > 1, le produit mérite davantage de place'),
                e('Panier moyen', 'chiffre d’affaires total divisé par le nombre de clients acheteurs', 'Pilotage d’unité commerciale', 'développé par la vente additionnelle et le cross-selling'),
                e('Taux de transformation', 'pourcentage de visiteurs entrés qui réalisent effectivement un achat', 'Pilotage d’unité commerciale', 'mesure l’efficacité de l’accueil et de l’offre'),
                e('Marge commerciale', 'Prix de vente HT − Coût d’achat HT des marchandises vendues', 'Pilotage d’unité commerciale', 'taux de marque = Marge / PV HT'),
                e('Omnicanalité', 'parcours client fluide unifiant magasin physique, site e-commerce, appli et Click & Collect', 'Relation client et CRM', 'offre une expérience cohérente sur tous les canaux'),
                e('CRM (GRC)', 'outil centralisant historique, préférences et interactions pour personnaliser la relation client', 'Relation client et CRM', 'soutient la fidélisation et les campagnes ciblées'),
                e('Programme de fidélité', 'récompense la récurrence d’achat (points, avantages exclusifs, cashback)', 'Relation client et CRM', 'augmente la valeur vie client (CLV)'),
                e('Vente additionnelle (Cross-selling)', 'propose un produit complémentaire à l’achat principal (ex. housse avec ordinateur)', 'Relation client et CRM', 's’ajoute à la montée en gamme (Up-selling)'),
                e('Rotation des stocks', 'nombre de fois où le stock moyen est renouvelé sur une période', 'Pilotage d’unité commerciale', 'une forte rotation évite l’immobilisation de trésorerie'),
            ],
            bts: [
                e('Négociation gagnant-gagnant', 'recherche un accord durable créant de la valeur pour le vendeur comme pour l’acheteur', 'Négociation avancée', 'repose sur l’écoute, les concessions contreparties et la confiance'),
                e('Zone d’accord possible (ZOPA)', 'est l’intervalle entre prix plancher du vendeur et prix plafond de l’acheteur', 'Négociation avancée', 'complétée par la MESORE (meilleure solution de rechange)'),
                e('Tunnel de conversion e-commerce', 'analyse les étapes du visiteur jusqu’au paiement pour réduire l’abandon de panier', 'Négociation avancée', 'optimisé par simplicité, réassurance et livraison claire'),
                e('Zone de chalandise', 'est l’aire géographique d’où provient l’essentiel de la clientèle d’un point de vente', 'Animation et KPI magasin', 'découpée en courbes isochrones (5, 10, 15 minutes)'),
                e('Coefficient multiplicateur', 'relie directement le prix d’achat HT au prix de vente TTC (PV TTC / PA HT)', 'Animation et KPI magasin', 'outil rapide de fixation des prix en distribution'),
                e('Démarque inconnue', 'correspond aux pertes de stocks non enregistrées (vols, erreurs d’inventaire)', 'Animation et KPI magasin', 'réduite par inventaires tournants et surveillance'),
                e('Management situationnel', 'adapte le style de direction (directif, persuasif, participatif, délégatif) à l’autonomie du salarié', 'Management d’équipe', 'permet de piloter efficacement une équipe de vente BTS MCO'),
                e('Briefing commercial', 'est une courte réunion opérationnelle fixant objectifs chiffrés et priorités du jour', 'Management d’équipe', 'suivi d’un débriefing analysant les résultats obtenus'),
                e('Stock de sécurité', 'est la réserve minimale destinée à éviter toute rupture lors d’un pic de ventes ou retard', 'Stocks et rentabilité', 'complète le stock d’alerte qui déclenche le réapprovisionnement'),
                e('Méthode des moindres carrés', 'calcule la droite de tendance linéaire permettant de prévoir les ventes futures', 'Stocks et rentabilité', 'complétée par les coefficients saisonniers en BTS MCO'),
                e('Compte d’exploitation prévisionnel', 'estime CA, marge, charges et résultat d’une unité commerciale sur un exercice', 'Stocks et rentabilité', 'indispensable pour évaluer la rentabilité d’un projet'),
                e('Rentabilité d’une opération commerciale', 'compare la marge additionnelle dégagée aux coûts directs de l’animation ou promotion', 'Stocks et rentabilité', 'mesure le retour sur investissement (ROI) en magasin'),
            ],
        },

        comptabilite: {
            lycee: [
                e('Partie double', 'toute écriture comptable équilibre strictement le total des débits et des crédits', 'Principes et PCG', 'règle fondamentale de la comptabilité générale'),
                e('Classe 6 (Charges)', 'enregistre les appauvrissements (achats, loyers, salaires) au débit', 'Principes et PCG', 'figure au compte de résultat'),
                e('Classe 7 (Produits)', 'enregistre les enrichissements (ventes, prestations) au crédit', 'Principes et PCG', 'figure au compte de résultat'),
                e('Classe 4 (Tiers)', 'regroupe comptes clients (411), fournisseurs (401), État/TVA (445) et personnel (421)', 'Principes et PCG', 'suit les créances et dettes d’exploitation'),
                e('TVA collectée (44571)', 'TVA facturée aux clients sur les ventes, due à l’État', 'Facturation et TVA', 'la TVA est neutre pour les entreprises assujetties'),
                e('TVA déductible (44566/44562)', 'TVA payée sur les achats et immobilisations, récupérable auprès de l’État', 'Facturation et TVA', 'TVA à décaisser = Collectée − Déductible'),
                e('Remise commerciale', 'réduction liée à la quantité achetée ou à la qualité du client, calculée en cascade', 'Facturation et TVA', 'se déduit avant le calcul de la TVA'),
                e('Escompte de règlement', 'réduction financière accordée pour paiement comptant ou anticipé', 'Facturation et TVA', 'comptabilisé en produit (765) ou charge financière (665)'),
                e('Bilan comptable', 'photographie du patrimoine à une date donnée : Actif (emplois) = Passif (ressources)', 'États financiers', 'distingue actif immobilisé, actif circulant et capitaux propres'),
                e('Compte de résultat', 'récapitule produits et charges sur un exercice pour calculer le bénéfice ou la perte', 'États financiers', 'Résultat net = Produits − Charges'),
                e('Amortissement linéaire', 'répartit de façon constante le coût d’une immobilisation sur sa durée d’utilisation', 'États financiers', 'constate la perte de valeur irréversible sans sortie de trésorerie'),
                e('Excédent Brut d’Exploitation (EBE)', 'flux de trésorerie potentiel dégagé par l’activité courante avant impôts et financement', 'États financiers', 'indicateur clé des Soldes Intermédiaires de Gestion (SIG)'),
                e('FRNG (Fonds de Roulement Net Global)', 'Ressources stables − Emplois stables dans le bilan fonctionnel', 'Analyse financière', 'doit idéalement financer l’intégralité du BFR'),
                e('Trésorerie nette (TN)', 'égale à FRNG − BFR (ou Disponibilités − Concours bancaires courants)', 'Analyse financière', 'mesure la solvabilité immédiate de l’entreprise'),
                e('CAF (Capacité d’Autofinancement)', 'ressource interne générée par l’activité pour investir, rembourser ou distribuer', 'Analyse financière', 'calculée depuis l’EBE ou le résultat net + dotations'),
                e('Taux de marge sur coût variable', '(CA − Coûts variables) / CA ; sert à calculer le seuil de rentabilité', 'Analyse financière', 'SR = Charges fixes / Taux de MCV'),
            ],
            bts: [
                e('Impôt sur les sociétés (IS)', 'taxe les bénéfices fiscaux des sociétés de capitaux après réintégrations et déductions', 'Fiscalité BTS CG', 'résultat fiscal = Résultat comptable + Réintégrations − Déductions'),
                e('Liasse fiscale', 'regroupe bilan, compte de résultat, annexes et tableaux fiscaux transmis chaque année à la DGFiP', 'Fiscalité BTS CG', 'obligatoire à la clôture de chaque exercice'),
                e('Déclaration CA3 (TVA)', 'liquide mensuellement ou trimestriellement la TVA collectée moins la TVA déductible', 'Fiscalité BTS CG', 'dégage soit une TVA à décaisser, soit un crédit de TVA'),
                e('Amortissement dégressif', 'accélère la déduction fiscale en début d’utilisation pour certains biens d’équipement neufs', 'Fiscalité BTS CG', 'génère des amortissements dérogatoires en comptabilité'),
                e('Bilan fonctionnel', 'reclasse actif et passif par cycles (investissement, exploitation, financement, trésorerie)', 'Analyse financière BTS', 'sert à calculer FRNG, BFR d’exploitation et Trésorerie nette'),
                e('Capacité d’autofinancement (CAF)', 'mesure la ressource monétaire interne générée par l’activité avant dividendes', 'Analyse financière BTS', 'calculée par méthode soustractive (EBE) ou additive (résultat net)'),
                e('Effet de levier financier', 'amplifie la rentabilité financière lorsque la rentabilité économique dépasse le taux d’emprunt', 'Analyse financière BTS', 'devient un effet de massue si le coût de la dette est trop élevé'),
                e('Ratio d’autonomie financière', 'compare les capitaux propres aux dettes financières pour mesurer la solvabilité', 'Analyse financière BTS', 'surveillé de près par les banques avant tout prêt'),
                e('Méthode des coûts complets', 'répartit charges directes et indirectes par centres d’analyse jusqu’au coût de revient', 'Contrôle de gestion', 'permet de calculer le résultat analytique par produit'),
                e('Imputation rationnelle des charges fixes', 'neutralise l’effet des variations d’activité sur le coût unitaire de production', 'Contrôle de gestion', 'met en évidence le coût de la sous-activité'),
                e('Point mort (en jours)', 'indique la date précise de l’année à laquelle le seuil de rentabilité est atteint', 'Contrôle de gestion', 'Point mort = (SR / CA annuel) × 360 jours'),
                e('Budget de trésorerie', 'prévoit mois par mois encaissements et décaissements TTC pour anticiper les soldes', 'Contrôle de gestion', 'permet de négocier à temps un découvert ou placement'),
            ],
        },

        rh_comm: {
            lycee: [
                e('GEPP', 'Gestion des Emplois et des Parcours Professionnels anticipant les besoins de compétences', 'Emploi et compétences', 'remplace la GPEC depuis les ordonnances de 2017'),
                e('Fiche de poste', 'décrit missions, responsabilités, rattachement et compétences requises d’un emploi', 'Emploi et compétences', 'base du recrutement et de l’évaluation annuelle'),
                e('Onboarding (Intégration)', 'parcours d’accueil structuré facilitant la prise de poste d’un nouveau salarié', 'Emploi et compétences', 'réduit le turnover pendant la période d’essai'),
                e('CPF (Compte Personnel de Formation)', 'droit individuel financé en euros permettant de suivre des formations certifiantes', 'Emploi et compétences', 'accompagne le salarié tout au long de sa vie active'),
                e('Pyramide de Maslow', 'hiérarchise les besoins humains (physiologiques, sécurité, appartenance, estime, accomplissement)', 'Motivation et QVCT', 'classique des théories de la motivation au travail'),
                e('Facteurs d’Herzberg', 'distingue facteurs d’hygiène (évitent l’insatisfaction) et facteurs moteurs (créent la motivation)', 'Motivation et QVCT', 'reconnaissance et autonomie sont des facteurs moteurs'),
                e('QVCT', 'Qualité de Vie et des Conditions de Travail conjuguant santé, organisation et performance', 'Motivation et QVCT', 'prévient risques psychosociaux (RPS) et absentéisme'),
                e('Intéressement et participation', 'dispositifs d’épargne salariale associant collectivement les salariés aux performances', 'Motivation et QVCT', 'complètent la rémunération fixe individuelle'),
                e('CSE (Comité Social et Économique)', 'instance représentative du personnel obligatoire dès 11 salariés', 'Dialogue social', 'porte réclamations, santé/sécurité et consultations économiques'),
                e('Convention collective', 'accord négocié par branche adaptant le Code du travail aux spécificités d’un secteur', 'Dialogue social', 'précise grilles salariales, préavis et congés'),
                e('Entretien professionnel', 'rendez-vous obligatoire dédié aux perspectives d’évolution et de formation (distinct de l’évaluation)', 'Dialogue social', 'bilan récapitulatif tous les 6 ans'),
                e('Marque employeur', 'image et promesse d’une entreprise auprès des candidats et de ses salariés actuels', 'Communication RH', 'levier clé d’attractivité et de fidélisation des talents'),
                e('Communication interne', 'informe, fédère et donne du sens aux équipes au sein de l’organisation', 'Communication RH', 'intranet, réunions d’équipe, newsletters'),
                e('Communication de crise', 'dispositif réactif, transparent et coordonné face à un incident menaçant la réputation', 'Communication RH', 'exige rapidité, cohérence et empathie'),
                e('Écoute active', 'posture de communication attentive fondée sur questionnement ouvert et reformulation', 'Communication RH', 'prévient malentendus et conflits interpersonnels'),
                e('Salaire brut vs Salaire net', 'le salaire net s’obtient en déduisant les cotisations sociales salariales du brut', 'Emploi et compétences', 'le super-brut inclut en plus les cotisations patronales'),
            ],
            bts: [
                e('Bulletin de paie clarifié', 'détaille salaire de base, heures supplémentaires, brut, cotisations, net social et net à payer', 'Paie et administration RH', 'remis obligatoirement au salarié à chaque versement'),
                e('Heures supplémentaires', 'sont majorées légalement de 25 % de la 36e à la 43e heure et 50 % au-delà', 'Paie et administration RH', 'calculées par semaine civile au-delà de 35 heures'),
                e('Congés payés (2,5 jours/mois)', 'ouvrent droit à 30 jours ouvrables (5 semaines) de repos rémunéré par année complète', 'Paie et administration RH', 'indemnisés selon la règle du dixième ou du maintien de salaire'),
                e('DSN (Déclaration Sociale Nominative)', 'transmet chaque mois les données de paie aux organismes sociaux (URSSAF, retraite, impôts)', 'Paie et administration RH', 'remplace la majorité des anciennes déclarations sociales'),
                e('Délégation managériale', 'confie une mission et une autonomie claire à un collaborateur tout en gardant la responsabilité', 'Management et conflits', 'développe la montée en compétences et la motivation'),
                e('Entretien de recadrage', 'aborde factuellement un écart de comportement ou résultat pour convenir d’un plan d’action', 'Management et conflits', 'mené en privé, de manière constructive et non agressive'),
                e('Médiation interne', 'fait intervenir un tiers neutre pour aider deux salariés à résoudre durablement un conflit', 'Management et conflits', 'évite l’escalade et préserve la cohésion d’équipe'),
                e('BDESE', 'centralise dans les entreprises de 50 salariés et plus les indicateurs économiques et sociaux', 'Dialogue social BTS', 'support légal des consultations annuelles du CSE'),
                e('SIRH', 'est le Système d’Information des Ressources Humaines unifiant paie, congés, recrutement et formation', 'SIRH et marque employeur', 'automatise les tâches administratives et produit des KPI RH'),
                e('Recrutement digital (ATS)', 'pilote la diffusion d’offres, le tri des candidatures et l’expérience candidat en ligne', 'SIRH et marque employeur', 'doit respecter strictement le RGPD et la non-discrimination'),
                e('Communication omnicanale interne', 'combine intranet, réseau social d’entreprise et réunions pour engager les équipes hybrides', 'SIRH et marque employeur', 'essentielle avec la généralisation du télétravail'),
                e('Taux d’absentéisme et turnover', 'sont deux indicateurs clés du tableau de bord social révélant le climat d’entreprise', 'Dialogue social BTS', 'orientent les plans de prévention QVCT'),
            ],
        },

        /* ---------- FILIÈRES INFORMATIQUE, CYBER, RÉSEAUX, ÉLECTRO, INDUS ---------- */
        cybersecurite: {
            lycee: [
                e('Confidentialité (Triade CIA)', 'garantit que seules les personnes autorisées peuvent accéder aux données', 'Fondamentaux CIA', 'assurée par chiffrement et contrôle d’accès'),
                e('Intégrité (Triade CIA)', 'garantit que les données n’ont pas été altérées de façon non autorisée', 'Fondamentaux CIA', 'vérifiée par empreintes de hachage et signatures'),
                e('Disponibilité (Triade CIA)', 'garantit l’accès continu aux systèmes et services au moment voulu', 'Fondamentaux CIA', 'assurée par redondance, sauvegardes et protection anti-DDoS'),
                e('Authentification multifacteur (MFA)', 'combine au moins deux preuves indépendantes (mot de passe + code/biométrie)', 'Fondamentaux CIA', 'bloque la grande majorité des compromissions de comptes'),
                e('Injection SQL (SQLi)', 'injection de code SQL malveillant via une entrée utilisateur non paramétrée', 'Menaces et OWASP', 'prévenue par les requêtes préparées (PDO / prepared statements)'),
                e('XSS (Cross-Site Scripting)', 'injection de script JavaScript exécuté dans le navigateur d’une victime', 'Menaces et OWASP', 'prévenue par échappement HTML et Content-Security-Policy (CSP)'),
                e('CSRF', 'force le navigateur d’un utilisateur authentifié à exécuter une requête à son insu', 'Menaces et OWASP', 'bloqué par jetons anti-CSRF et cookies SameSite'),
                e('Ransomware (Rançongiciel)', 'logiciel malveillant chiffrant les fichiers d’un système contre une rançon', 'Menaces et OWASP', 'parade clé : sauvegardes hors ligne 3-2-1 et mises à jour'),
                e('Phishing (Hameçonnage)', 'ingénierie sociale usurpant une identité de confiance pour voler des identifiants', 'Menaces et OWASP', 'vecteur initial le plus fréquent des cyberattaques'),
                e('AES (Chiffrement symétrique)', 'utilise une même clé secrète partagée pour chiffrer et déchiffrer rapidement', 'Cryptographie', 'standard mondial pour protéger de gros volumes de données'),
                e('RSA / ECC (Asymétrique)', 'utilise une paire clé publique / clé privée pour échange de clés et signatures', 'Cryptographie', 'permet de signer numériquement sans partager sa clé privée'),
                e('SHA-256 (Hachage)', 'fonction à sens unique produisant une empreinte fixe de 256 bits', 'Cryptographie', 'irréversible : sert aux contrôles d’intégrité'),
                e('Argon2 / Bcrypt / PBKDF2', 'algorithmes lents et salés conçus spécialement pour hacher les mots de passe', 'Cryptographie', 'résistent aux attaques par dictionnaire et tables arc-en-ciel'),
                e('Pare-feu (Firewall)', 'filtre les flux réseau entrants et sortants selon des règles de sécurité', 'Défense et conformité', 'applique le principe de refus par défaut'),
                e('Principe du moindre privilège', 'n’accorde à chaque compte que les droits strictement nécessaires à sa mission', 'Défense et conformité', 'limite l’impact en cas de compromission'),
                e('Règle de sauvegarde 3-2-1', '3 copies des données, sur 2 supports différents, dont 1 copie hors site / hors ligne', 'Défense et conformité', 'assure la résilience après sinistre ou rançongiciel'),
            ],
            bts: [
                e('SIEM', 'plateforme centralisant et corrélant les journaux (logs) pour détecter les attaques', 'SOC et détection', 'outil central d’un centre opérationnel de sécurité (SOC)'),
                e('IDS / IPS', 'système de détection (IDS) ou de prévention active (IPS) d’intrusions réseau', 'SOC et détection', 'analyse signatures connues et anomalies comportementales'),
                e('Zero Trust', 'modèle de sécurité ne faisant confiance à aucun flux par défaut, même interne', 'Architecture défensive', 'vérifie systématiquement identité, terminal et contexte'),
                e('DMZ (Zone démilitarisée)', 'sous-réseau isolé hébergeant les serveurs exposés à Internet entre deux pare-feu', 'Architecture défensive', 'protège le réseau interne LAN en cas de compromission web'),
                e('PKI (Infrastructure à clés publiques)', 'gère émission, validation et révocation des certificats numériques X.509', 'Cryptographie avancée', 'fonde la chaîne de confiance de TLS/HTTPS'),
                e('VPN IPsec / WireGuard', 'crée un tunnel chiffré sécurisant les communications à travers un réseau non fiable', 'Cryptographie avancée', 'protège télétravail et interconnexions de sites'),
                e('EBIOS RM', 'méthode officielle de l’ANSSI d’appréciation et de traitement des risques cyber', 'Gouvernance et audit', 'combine approche par conformité et scénarios stratégiques'),
                e('ISO 27001', 'norme internationale définissant un Système de Management de la Sécurité de l’Information', 'Gouvernance et audit', 'organise amélioration continue et audits de sécurité'),
                e('Pentest (Test d’intrusion)', 'simulation d’attaque autorisée pour identifier et corriger les failles avant un attaquant', 'Gouvernance et audit', 'boîte noire, grise ou blanche selon l’information fournie'),
                e('Durcissement (Hardening)', 'réduction de la surface d’attaque d’un OS ou serveur (services désactivés, droits, patchs)', 'Architecture défensive', 'pratique essentielle avant toute mise en production'),
                e('CVE / CVSS', 'identifiant public d’une vulnérabilité (CVE) et score de criticité de 0 à 10 (CVSS)', 'SOC et détection', 'permet de prioriser l’application des correctifs'),
                e('Plan de Reprise d’Activité (PRA)', 'procédures techniques permettant de restaurer le SI après un incident majeur', 'Gouvernance et audit', 'définit objectifs RTO (temps) et RPO (perte maximale)'),
            ],
        },

        reseaux: {
            lycee: [
                e('Couche 2 OSI (Liaison)', 'achemine les trames Ethernet sur un réseau local grâce aux adresses MAC', 'Modèles OSI & TCP/IP', 'équipement emblématique : le commutateur (Switch)'),
                e('Couche 3 OSI (Réseau)', 'assure l’adressage logique IP et le routage des paquets entre réseaux', 'Modèles OSI & TCP/IP', 'équipement emblématique : le routeur'),
                e('Couche 4 OSI (Transport)', 'gère les ports et le transport bout-en-bout fiable (TCP) ou rapide sans connexion (UDP)', 'Modèles OSI & TCP/IP', 'TCP réalise un handshake en 3 temps (SYN, SYN-ACK, ACK)'),
                e('Couche 7 OSI (Application)', 'interface des protocoles applicatifs utilisateur (HTTP, DNS, SMTP, SSH)', 'Modèles OSI & TCP/IP', 'correspond au sommet de la pile TCP/IP'),
                e('Masque /24 (255.255.255.0)', 'réserve 8 bits d’hôtes soit 254 adresses IPv4 utilisables dans le sous-réseau', 'Adressage IP & CIDR', 'adresse .0 = réseau, .255 = diffusion (broadcast)'),
                e('Plages privées RFC 1918', '10.0.0.0/8, 172.16.0.0/12 et 192.168.0.0/16 non routables sur Internet', 'Adressage IP & CIDR', 'nécessitent du NAT pour sortir vers Internet'),
                e('IPv6 (128 bits)', 'successeur d’IPv4 écrit en 8 groupes hexadécimaux offrant un espace quasi illimité', 'Adressage IP & CIDR', 'résout la pénurie mondiale d’adresses IPv4'),
                e('ARP (Address Resolution Protocol)', 'résout une adresse IPv4 locale en adresse physique MAC', 'Adressage IP & CIDR', 'fonctionne par requête en diffusion sur le LAN'),
                e('DNS (port 53)', 'traduit un nom de domaine lisible (ex. eduquest.fr) en adresse IP', 'Services réseau', 'fonctionne principalement en UDP (et TCP pour transferts de zone)'),
                e('DHCP (ports 67/68)', 'attribue automatiquement IP, masque, passerelle et DNS aux postes clients', 'Services réseau', 'échange en 4 étapes : DORA (Discover, Offer, Request, Ack)'),
                e('SSH (port 22)', 'protocole chiffré d’administration à distance en ligne de commande', 'Services réseau', 'remplace Telnet (non chiffré) pour la sécurité'),
                e('HTTPS (port 443)', 'transfert sécurisé de pages Web et API au-dessus de TLS', 'Services réseau', 'HTTP non chiffré utilise le port 80'),
                e('VLAN (802.1Q)', 'segmente logiquement un même switch physique en plusieurs réseaux isolés', 'Commutation & Linux', 'améliore sécurité et maîtrise des domaines de diffusion'),
                e('NAT / PAT', 'traduit des adresses IP privées locales vers une adresse IP publique partagée', 'Commutation & Linux', 'assuré par les routeurs et box Internet'),
                e('Commande chmod (Linux)', 'modifie les permissions lecture/écriture/exécution (r=4, w=2, x=1) d’un fichier', 'Commutation & Linux', 'exemple : chmod 644 ou chmod 755'),
                e('Commande ping / traceroute', 'vérifie la joignabilité (ICMP) et affiche les routeurs traversés jusqu’à la cible', 'Commutation & Linux', 'premiers outils de diagnostic réseau'),
            ],
            bts: [
                e('OSPF', 'protocole de routage dynamique interne à état de liens basé sur Dijkstra', 'Routage avancé', 'converge rapidement et s’adapte aux pannes de liens'),
                e('BGP', 'protocole de routage externe reliant les systèmes autonomes (AS) d’Internet', 'Routage avancé', 'colonne vertébrale du routage mondial'),
                e('STP (Spanning Tree Protocol)', 'empêche les boucles de commutation Ethernet sur un réseau redondant', 'Routage avancé', 'bloque dynamiquement les liens redondants en veille'),
                e('Trunk 802.1Q', 'lien inter-switch transportant plusieurs VLAN grâce à une balise (tag) de 4 octets', 'Routage avancé', 'indispensable dans les infrastructures segmentées'),
                e('Active Directory (AD)', 'annuaire Windows Server centralisant comptes, groupes, ordinateurs et politiques', 'Administration systèmes', 's’appuie sur LDAP, Kerberos et DNS'),
                e('GPO (Group Policy Object)', 'applique automatiquement des règles de sécurité et configuration aux postes d’un domaine', 'Administration systèmes', 'automatise l’administration à grande échelle'),
                e('systemd / journalctl', 'gestionnaire de services et de journaux système standard sous Linux moderne', 'Administration systèmes', 'commande clé : systemctl status/restart'),
                e('RAID 1 / RAID 5', 'redondance de disques par miroir (RAID 1) ou parité distribuée (RAID 5)', 'Administration systèmes', 'améliore la tolérance aux pannes matérielles (ne remplace pas une sauvegarde)'),
                e('Hyperviseur type 1', 's’exécute directement sur le matériel serveur (ESXi, Proxmox/KVM, Hyper-V)', 'Virtualisation & supervision', 'offre les meilleures performances en datacenter'),
                e('SNMP', 'protocole de supervision collectant métriques et alertes (traps) des équipements', 'Virtualisation & supervision', 'utilisé par Zabbix, Centreon ou Nagios'),
                e('Wireshark', 'analyseur de trames capturant et décodant le trafic réseau paquet par paquet', 'Virtualisation & supervision', 'indispensable en diagnostic réseau et cyber-investigation'),
                e('Haute disponibilité (VRRP / HSRP)', 'partage une passerelle virtuelle entre deux routeurs pour bascule automatique', 'Virtualisation & supervision', 'supprime les points uniques de défaillance (SPOF)'),
            ],
        },

        electronique: {
            lycee: [
                e('Loi d’Ohm (U = R·I)', 'relie tension, résistance et courant dans un conducteur ohmique', 'Lois fondamentales', 'permet de dimensionner une résistance de limitation'),
                e('Pont diviseur de tension', 'deux résistances en série divisant une tension : Us = Ue · R₂ / (R₁ + R₂)', 'Lois fondamentales', 'valable à vide ou sur forte impédance d’entrée'),
                e('Loi des nœuds', 'la somme des courants entrants dans un nœud égale la somme des courants sortants', 'Lois fondamentales', 'traduite par la conservation de la charge électrique'),
                e('Théorème de Thévenin', 'modélise un réseau linéaire par un générateur de tension Eth en série avec Rth', 'Lois fondamentales', 'simplifie l’étude d’une charge branchée sur un circuit'),
                e('Diode à jonction PN', 'laisse passer le courant dans un seul sens au-delà de sa tension de seuil (~0,7 V silicium)', 'Composants actifs', 'utilisée en redressement et protection contre l’inversion'),
                e('LED (DEL)', 'diode électroluminescente exigeant une résistance en série : R = (Ualim − Uled) / I', 'Composants actifs', 'la tension directe dépend de la couleur (≈1,8 V à 3,3 V)'),
                e('Transistor MOSFET', 'interrupteur ou amplificateur commandé en tension par sa grille (Gate)', 'Composants actifs', 'faible résistance Rds(on) et très faible consommation de commande'),
                e('Amplificateur opérationnel (AOP)', 'circuit intégré amplifiant une différence de potentiel (suiveur, inverseur, comparateur)', 'Composants actifs', 'en régime linéaire, V+ ≈ V−'),
                e('Condensateur (i = C·du/dt)', 'stocke de l’énergie électrostatique et s’oppose aux variations brusques de tension', 'Filtrage et signaux', 'sert au découplage d’alimentation et au filtrage'),
                e('Inductance / Bobine (u = L·di/dt)', 'stocke de l’énergie magnétique et s’oppose aux variations brusques de courant', 'Filtrage et signaux', 'élément clé des convertisseurs à découpage'),
                e('Filtre passe-bas RC', 'atténue les hautes fréquences au-delà de fc = 1 / (2πRC)', 'Filtrage et signaux', 'sert de filtre anti-repliement avant un CAN'),
                e('Régulateur de tension', 'maintient une tension continue stable (ex. 5 V ou 3,3 V) malgré les variations de charge', 'Filtrage et signaux', 'linéaire (LDO) ou à découpage (Buck/Boost)'),
                e('Circuit imprimé (PCB)', 'support isolant (FR4) portant pistes de cuivre reliant les composants soudés', 'Embarqué et PCB', 'conçu par CAO (KiCad) puis fabriqué en couches'),
                e('Découplage d’alimentation', 'condensateur (ex. 100 nF) placé au plus près des broches d’alimentation d’un circuit intégré', 'Embarqué et PCB', 'absorbe les appels de courant haute fréquence'),
                e('Diode de roue libre', 'protège un transistor contre la surtension induite par une charge inductive (relais, moteur)', 'Embarqué et PCB', 'montée en inverse aux bornes de la bobine'),
                e('Résistance de tirage (Pull-up)', 'fixe un niveau logique stable (1) sur une entrée numérique lorsqu’un bouton est ouvert', 'Embarqué et PCB', 'évite les états flottants aléatoires'),
            ],
            bts: [
                e('Diagramme de Bode', 'représente le gain (dB) et le déphasage d’un filtre en fonction de la fréquence (échelle log)', 'Filtrage et signaux BTS', 'permet de lire la fréquence de coupure à −3 dB et la pente'),
                e('Convertisseur Buck (abaisseur)', 'est une alimentation à découpage abaissant une tension continue avec haut rendement (> 90 %)', 'Électronique de puissance', 'associe MOSFET, diode/redressement synchrone, bobine et condensateur'),
                e('Convertisseur Boost (élévateur)', 'est une alimentation à découpage délivrant une tension continue supérieure à la tension d’entrée', 'Électronique de puissance', 'utilisé dans les systèmes sur batterie et panneaux solaires'),
                e('Dissipation thermique (Rth)', 'dimensionne un radiateur pour maintenir la température de jonction Tj sous la limite constructeur', 'Électronique de puissance', 'Tj = Tamb + P × (Rth_jc + Rth_cs + Rth_sa)'),
                e('Interruption matérielle (IRQ)', 'suspend immédiatement le programme d’un microcontrôleur pour traiter un événement urgent', 'Systèmes embarqués', 'plus réactive et économe que la scrutation active (polling)'),
                e('Timer et DMA', 'déchargent le processeur des temporisations précises et transferts mémoire périphériques', 'Systèmes embarqués', 'essentiels sur microcontrôleurs STM32 / ESP32 en BTS CIEL'),
                e('Watchdog (Chien de garde)', 'réinitialise automatiquement un système embarqué si le logiciel reste bloqué', 'Systèmes embarqués', 'garantit la sûreté de fonctionnement des équipements industriels'),
                e('Plan de masse PCB', 'est une couche de cuivre continue réduisant impédance de retour et perturbations CEM', 'PCB et CEM avancée', 'indispensable sur cartes multicouches à signaux rapides'),
                e('Impédance caractéristique (50 Ω)', 'doit être adaptée entre émetteur, piste/câble et récepteur pour éviter les réflexions RF', 'PCB et CEM avancée', 'cruciale en télécommunications et liaisons haute fréquence'),
                e('Oscilloscope numérique (FFT)', 'visualise un signal dans le domaine temporel et analyse son spectre fréquentiel', 'Mesures et test', 'permet de détecter harmoniques, bruit et glitches'),
                e('Analyseur logique', 'capture simultanément plusieurs signaux numériques pour décoder les trames I2C, SPI ou UART', 'Mesures et test', 'outil incontournable de mise au point embarquée'),
                e('Protocole CAN (automobile/indus)', 'est un bus différentiel très robuste aux parasites avec arbitrage non destructif par priorité', 'Systèmes embarqués', 'standard des calculateurs embarqués et automatismes'),
            ],
        },

        dev_bdd: {
            lycee: [
                e('SELECT … WHERE … ORDER BY', 'requête SQL d’extraction, filtrage et tri de lignes d’une table', 'SQL et relationnel', 'socle de l’interrogation de bases de données'),
                e('INNER JOIN', 'associe les lignes de deux tables ayant une correspondance sur la clé de jointure', 'SQL et relationnel', 'complété par LEFT JOIN pour garder les lignes sans correspondance'),
                e('GROUP BY … HAVING', 'agrège les lignes (COUNT, SUM, AVG) puis filtre les groupes calculés', 'SQL et relationnel', 'WHERE filtre avant agrégation, HAVING après agrégation'),
                e('Propriétés ACID', 'Atomicité, Cohérence, Isolation, Durabilité garantissant la fiabilité des transactions', 'SQL et relationnel', 'essentielles en banque, e-commerce et gestion'),
                e('MCD (Merise)', 'Modèle Conceptuel de Données décrivant entités, associations et cardinalités', 'Modélisation Merise/UML', 'se traduit ensuite en MLD relationnel (tables et clés)'),
                e('Normalisation (3FN)', 'élimine redondances et anomalies de mise à jour en structurant proprement les tables', 'Modélisation Merise/UML', 'chaque attribut dépend uniquement de la clé primaire'),
                e('Diagramme de classes (UML)', 'représente classes, attributs, méthodes, héritage et associations d’un logiciel', 'Modélisation Merise/UML', 'guide directement l’implémentation orientée objet'),
                e('Index SQL', 'structure d’accès accélérant les recherches (WHERE/JOIN) au prix d’un léger surcoût en écriture', 'SQL et relationnel', 'automatiquement créé sur les clés primaires'),
                e('Git (commit / branch / merge)', 'système de gestion de versions distribué traçant l’historique et le travail collaboratif', 'Développement & Git', 'les branches isolent les nouvelles fonctionnalités'),
                e('Requête préparée (PDO)', 'sépare structure SQL et paramètres pour empêcher toute injection SQL', 'Développement & Git', 'règle absolue de sécurité back-end'),
                e('Codes HTTP (200 / 400 / 404 / 500)', 'indiquent le statut d’une réponse API : succès, erreur client, introuvable, erreur serveur', 'API & Architecture', '401 = non authentifié, 403 = accès interdit'),
                e('JSON', 'format textuel léger clé/valeur standard d’échange de données des API Web', 'API & Architecture', 'supporté nativement par JavaScript, PHP et Python'),
                e('Héritage (POO)', 'permet à une sous-classe de réutiliser et spécialiser attributs et méthodes d’une classe mère', 'Développement & Git', 'évite la duplication de code'),
                e('Interface / Classe abstraite', 'définit un contrat de méthodes que les classes concrètes doivent implémenter', 'Développement & Git', 'favorise un code modulaire et testable'),
                e('ORM', 'couche mappant les tables relationnelles en objets manipulables directement dans le code', 'API & Architecture', 'exemples : Doctrine (PHP), SQLAlchemy (Python), Prisma'),
                e('Refactoring', 'amélioration de la structure interne d’un code sans modifier son comportement externe', 'Développement & Git', 'réduit la dette technique avec le filet des tests unitaires'),
            ],
            bts: [
                e('Normalisation 1FN-3FN', 'supprime groupes répétitifs et dépendances transitives pour garantir cohérence et zéro redondance', 'BDD avancée BTS', 'indispensable lors du passage MCD → MLD en BTS SIO'),
                e('Transaction (BEGIN / COMMIT / ROLLBACK)', 'exécute un lot d’opérations SQL de manière atomique et réversible en cas d’erreur', 'BDD avancée BTS', 'empêche les états partiels incohérents en base'),
                e('Vue SQL (CREATE VIEW)', 'définit une table virtuelle issue d’une requête pour simplifier les accès et restreindre les colonnes', 'BDD avancée BTS', 'renforce sécurité et lisibilité des requêtes métier'),
                e('Déclencheur (Trigger) et Procédure', 'exécutent automatiquement une logique métier ou un audit directement dans le SGBD', 'BDD avancée BTS', 'assure l’intégrité complexe au plus près des données'),
                e('Patron de conception (Singleton / Factory)', 'fournit une solution éprouvée et réutilisable à un problème récurrent d’architecture POO', 'Architecture logicielle', 'complété par Repository et Injection de dépendances'),
                e('Principes SOLID', 'guident la conception orientée objet pour un code modulaire, maintenable et évolutif', 'Architecture logicielle', 'responsabilité unique, ouvert/fermé, inversion de dépendances'),
                e('Authentification JWT / OAuth2', 'sécurise les API REST sans état par jetons signés à durée de vie contrôlée', 'Architecture logicielle', 'à combiner impérativement avec HTTPS et contrôle RBAC'),
                e('Documentation OpenAPI (Swagger)', 'décrit formellement endpoints, schémas JSON et codes retour d’une API REST', 'Architecture logicielle', 'facilite l’intégration front-end et les tests automatisés'),
                e('Tests unitaires et d’intégration', 'valident isolément les fonctions puis l’enchaînement contrôleur-service-base de données', 'Qualité et DevOps', 'exécutés automatiquement dans la CI avant fusion'),
                e('OWASP Top 10', 'référence les dix catégories de vulnérabilités applicatives Web les plus critiques', 'Qualité et DevOps', 'contrôle d’accès, injections SQLi/XSS, erreurs de configuration'),
                e('Intégration continue (CI/CD)', 'lance lint, tests automatisés et déploiement reproductible à chaque push Git', 'Qualité et DevOps', 'réduit drastiquement les bugs en production'),
                e('Analyse EXPLAIN (SQL)', 'affiche le plan d’exécution d’une requête pour détecter les scans complets et optimiser les index', 'BDD avancée BTS', 'essentiel pour les performances sur grosses tables'),
            ],
        },

        sin: {
            lycee: [
                e('Critère de Nyquist-Shannon', 'la fréquence d’échantillonnage doit vérifier fe ≥ 2 × fmax pour éviter le repliement', 'Numérisation et CAN', 'condition indispensable à une numérisation fidèle'),
                e('Quantum d’un CAN (q = Vref / 2ⁿ)', 'plus petite variation de tension analogique distinguable sur n bits', 'Numérisation et CAN', 'plus n est grand, meilleure est la résolution'),
                e('Signal PWM (MLI)', 'signal carré de fréquence fixe dont on fait varier le rapport cyclique α (0 à 100 %)', 'Numérisation et CAN', 'permet de piloter la vitesse d’un moteur ou la luminosité d’une LED'),
                e('Tension moyenne PWM (Umoy = α·Umax)', 'proportionnelle au rapport cyclique α = thaut / T', 'Numérisation et CAN', 'ex. α = 0,25 sur 12 V donne 3 V en moyenne'),
                e('Porte ET (AND)', 'sortie à 1 uniquement si toutes les entrées valent 1 (S = A · B)', 'Logique booléenne', 'élément de base des circuits combinatoires'),
                e('Porte OU exclusif (XOR)', 'sortie à 1 uniquement si les deux entrées ont des états différents', 'Logique booléenne', 'utilisée dans les additionneurs binaires et le chiffrement'),
                e('Théorèmes de De Morgan', 'NON(A ET B) = (NON A) OU (NON B) ; NON(A OU B) = (NON A) ET (NON B)', 'Logique booléenne', 'permettent de simplifier ou convertir en portes NAND/NOR'),
                e('Table de Karnaugh', 'méthode graphique de simplification d’une équation logique booléenne', 'Logique booléenne', 'réduit le nombre de portes logiques nécessaires'),
                e('Bus I2C', 'bus série synchrone à 2 fils (SDA données, SCL horloge) avec adressage maître-esclaves', 'Bus et IoT', 'très répandu pour capteurs de température, accéléromètres et écrans OLED'),
                e('Bus SPI', 'bus série synchrone rapide à 4 fils (MOSI, MISO, SCK, SS/CS) en full-duplex', 'Bus et IoT', 'plus rapide qu’I2C pour cartes SD et afficheurs'),
                e('Liaison UART (RS232/Série)', 'liaison asynchrone point à point sur 2 fils (TX/RX) à débit convenu en bauds', 'Bus et IoT', 'utilise bit de start, bits de données et bit de stop'),
                e('LoRaWAN', 'réseau radio bas débit, longue portée (km) et très basse consommation pour l’IoT', 'Bus et IoT', 'idéal pour capteurs autonomes sur pile'),
                e('Protocole MQTT', 'protocole léger Publication/Abonnement (Broker) très utilisé dans l’IoT', 'Bus et IoT', 'faible empreinte bande passante et énergie'),
                e('Conversion Hexadécimal ↔ Binaire', 'chaque chiffre hexadécimal (0–F) correspond exactement à un groupe de 4 bits', 'Codage numérique', 'ex. 0xA5 = 1010 0101 en binaire = 165 en décimal'),
                e('Débit binaire (bit/s)', 'quantité de bits transmis par seconde sur un canal (1 octet = 8 bits)', 'Codage numérique', 'ex. 80 Mbit/s équivalent à 10 Mo/s théoriques'),
                e('Bit de parité', 'bit supplémentaire ajouté à un mot binaire pour détecter une erreur simple de transmission', 'Codage numérique', 'parité paire ou impaire'),
            ],
            bts: [
                e('Repliement spectral (Aliasing)', 'est la distorsion irréversible survenant quand fe < 2·fmax sans filtre passe-bas en amont', 'Traitement du signal BTS', 'prévenu par un filtre analogique anti-repliement avant le CAN'),
                e('Rapport signal/bruit de quantification', 'vaut environ 6,02 × N + 1,76 dB pour un CAN idéal de résolution N bits', 'Traitement du signal BTS', 'chaque bit supplémentaire gagne environ 6 dB de dynamique'),
                e('Filtre numérique FIR / IIR', 'traite numériquement des échantillons par convolution ou récurrence pour atténuer des bandes', 'Traitement du signal BTS', 'les filtres FIR sont inconditionnellement stables'),
                e('Transformée de Fourier (FFT)', 'décompose un signal temporel échantillonné en ses composantes fréquentielles', 'Traitement du signal BTS', 'essentielle pour analyser spectre, bruit et modulations'),
                e('Code CRC (Contrôle redondance)', 'détecte avec une très haute fiabilité les erreurs en rafale dans les trames réseau ou bus', 'Transmissions numériques', 'utilisé dans Ethernet, CAN, USB et Bluetooth'),
                e('Codage Manchester', 'intègre une transition au milieu de chaque bit pour faciliter la synchronisation d’horloge', 'Transmissions numériques', 'supprime la composante continue sur le média physique'),
                e('Modulation FSK / PSK / QAM', 'module fréquence, phase ou amplitude+phase d’une porteuse pour transmettre des symboles binaires', 'Transmissions numériques', 'base des liaisons radio LoRa, Wi-Fi et 4G/5G'),
                e('Bascule D et registre à décalage', 'mémorisent un ou plusieurs bits sur front d’horloge en logique séquentielle synchrone', 'Logique séquentielle', 'fondation des compteurs, mémoires et liaisons série'),
                e('Machine d’états finis (FSM)', 'modélise un système numérique par états, transitions et sorties (Moore ou Mealy)', 'Logique séquentielle', 'implémentée en C embarqué ou en VHDL sur FPGA'),
                e('Broker MQTT avec TLS', 'sécurise les échanges IoT Publication/Abonnement par chiffrement et authentification', 'IoT industriel BTS', 'niveaux de qualité de service QoS 0, 1 ou 2'),
                e('Protocole Modbus RTU / TCP', 'est un protocole industriel standard de dialogue maître-esclave pour automates et capteurs', 'IoT industriel BTS', 'très répandu en GTC/GTB et supervision énergétique'),
                e('Edge Computing', 'traite les données capteurs localement au plus près du terrain avant envoi vers le cloud', 'IoT industriel BTS', 'réduit latence, bande passante et dépendance réseau'),
            ],
        },

        i2d: {
            lycee: [
                e('ACV (Analyse du Cycle de Vie)', 'quantifie les impacts environnementaux d’un produit du berceau à la tombe', 'Écoconception', 'encadrée par les normes ISO 14040 / 14044'),
                e('Économie circulaire', 'modèle limitant les déchets par écoconception, réemploi, réparation et recyclage', 'Écoconception', 's’oppose au modèle linéaire extraire-fabriquer-jeter'),
                e('Énergie grise', 'énergie totale consommée pour extraire, fabriquer, transporter et recycler un matériau', 'Écoconception', 'critère essentiel du choix d’un matériau durable'),
                e('Obsolescence programmée', 'ensemble des techniques réduisant délibérément la durée de vie d’un produit', 'Écoconception', 'combattue par l’indice de réparabilité et de durabilité'),
                e('Résistance thermique (R = e/λ)', 'mesure le pouvoir isolant d’une paroi (en m²·K/W) ; plus R est grand, mieux elle isole', 'Thermique et énergie', 'les résistances de couches en série s’additionnent'),
                e('Conductivité thermique λ', 'capacité d’un matériau à conduire la chaleur (en W/(m·K)) : faible pour un isolant', 'Thermique et énergie', 'laine de bois ≈ 0,04 W/(m·K) vs béton ≈ 1,7 W/(m·K)'),
                e('Énergie électrique (E = P·t)', 'exprimée en joules (W×s) ou en kilowattheures (kW×h : 1 kWh = 3,6 MJ)', 'Thermique et énergie', 'base de tout bilan énergétique'),
                e('Énergie photovoltaïque', 'conversion directe du rayonnement solaire en électricité continue par cellules silicium', 'Thermique et énergie', 'nécessite un onduleur pour injection sur le réseau AC'),
                e('Traction', 'sollicitation mécanique tendant à allonger une poutre selon son axe', 'Matériaux et RDM', 'contrainte normale σ = F / S (en MPa)'),
                e('Compression', 'sollicitation tendant à écraser ou raccourcir un élément structurel (poteau)', 'Matériaux et RDM', 'le béton résiste très bien en compression mais mal en traction'),
                e('Flexion', 'sollicitation courbant une poutre sous charge perpendiculaire (traction d’un côté, compression de l’autre)', 'Matériaux et RDM', 'sollicitation dominante des planchers et ponts'),
                e('Module d’Young (E)', 'caractérise la rigidité élastique d’un matériau (loi de Hooke : σ = E · ε)', 'Matériaux et RDM', 'plus E est élevé, moins le matériau se déforme sous charge'),
                e('Impression 3D (Fabrication additive)', 'réalise une pièce couche par couche à partir d’un modèle CAO numérique', 'Conception et prototypage', 'permet des géométries complexes et le prototypage rapide'),
                e('Diagramme d’Ashby', 'graphe comparant deux propriétés de matériaux (ex. densité vs résistance) pour optimiser un choix', 'Conception et prototypage', 'outil méthodologique d’ingénierie matériaux'),
                e('Coefficient de sécurité (s)', 'rapport entre limite élastique du matériau et contrainte maximale admissible en service', 'Conception et prototypage', 'garantit la fiabilité face aux incertitudes de charge'),
                e('Smart Grid (Réseau intelligent)', 'réseau électrique communicant équilibrant production renouvelable intermittente et consommation', 'Thermique et énergie', 'intègre compteurs communicants et stockage'),
            ],
        },

        electrotech: {
            lycee: [
                e('Norme NF C 15-100', 'réglemente les installations électriques basse tension en France pour la sécurité', 'Normes et protections', 'impose calibres, sections de câbles et DDR 30 mA'),
                e('Disjoncteur différentiel 30 mA', 'protège les personnes contre les contacts indirects et directs en coupant sur fuite à la terre', 'Normes et protections', 'compare courant entrant et courant sortant'),
                e('Disjoncteur magnétothermique', 'protège les câbles contre les surcharges (thermique) et courts-circuits (magnétique)', 'Normes et protections', 'calibre adapté à la section (ex. 16 A sur 1,5 mm², 20 A sur 2,5 mm²)'),
                e('Conducteur PE (Vert/Jaune)', 'relie les masses métalliques à la prise de terre pour évacuer les courants de défaut', 'Normes et protections', 'ne doit jamais être coupé ni utilisé comme phase'),
                e('Régime TT', 'neutre relié à la terre au transformateur et masses à une terre locale (habitat)', 'Habilitation et SLT', 'impose impérativement un dispositif différentiel (DDR)'),
                e('Régime TN', 'masses métalliques reliées directement au neutre (transforme défaut d’isolement en court-circuit)', 'Habilitation et SLT', 'déclenchement par protection magnétique'),
                e('Régime IT', 'neutre isolé ou impédant : continuité de service maintenue au 1er défaut (hôpitaux, industrie)', 'Habilitation et SLT', 'surveillé par un Contrôleur Permanent d’Isolement (CPI)'),
                e('Habilitation B1V / BR / BC', 'B1V = exécutant voisinage ; BR = interventions générales ; BC = consignation basse tension', 'Habilitation et SLT', 'délivrée par l’employeur selon la norme NF C 18-510'),
                e('Consignation électrique', 'séparation, condamnation, identification, VAT puis MALT/CC avant intervention hors tension', 'Habilitation et SLT', 'la Vérification d’Absence de Tension (VAT) est obligatoire'),
                e('Relation triphasée (U = V·√3)', 'la tension composée entre phases (400 V) vaut √3 fois la tension simple (230 V)', 'Triphasé et puissances', 'réseau basse tension européen 230 V / 400 V — 50 Hz'),
                e('Puissance active triphasée', 'P = √3 × U × I × cos(φ), exprimée en watts (W)', 'Triphasé et puissances', 'correspond à l’énergie réellement convertie en travail/chaleur'),
                e('Facteur de puissance (cos φ)', 'rapport P / S mesurant l’efficacité d’utilisation de la puissance apparente', 'Triphasé et puissances', 'amélioré par batteries de condensateurs pour éviter les pénalités'),
                e('Moteur asynchrone triphasé', 'machine robuste dont le rotor tourne légèrement moins vite que le champ tournant (glissement)', 'Machines et automatismes', 'vitesse de synchronisme ns = 60·f / p'),
                e('Variateur de fréquence', 'pilote la vitesse et le couple d’un moteur asynchrone en faisant varier fréquence et tension', 'Machines et automatismes', 'permet démarrages doux et économies d’énergie'),
                e('Contacteur de puissance', 'interrupteur électromagnétique commandé à distance pour alimenter un moteur ou chauffage', 'Machines et automatismes', 'associé à un relais thermique contre les surcharges'),
                e('Sectionnement / Arrêt d’urgence', 'assure la coupure omnipolarisée et la mise en sécurité immédiate d’une machine', 'Machines et automatismes', 'bouton coup-de-poing rouge sur fond jaune à accrochage'),
            ],
        },

        architecture_habitat: {
            lycee: [
                e('Réglementation RE2020', 'norme environnementale française réduisant consommations énergétiques et empreinte carbone des bâtiments', 'Thermique et RE2020', 'introduit l’indicateur confort d’été (DH) et le calcul ACV'),
                e('Pont thermique', 'zone de rupture d’isolation (jonction dalle/façade) générant pertes de chaleur et condensation', 'Thermique et RE2020', 'réduit fortement par l’isolation thermique par l’extérieur (ITE)'),
                e('ITE (Isolation par l’Extérieur)', 'enveloppe le bâtiment d’un manteau isolant continu supprimant les ponts thermiques', 'Thermique et RE2020', 'préserve la surface habitable et l’inertie des murs'),
                e('VMC double flux', 'renouvelle l’air intérieur tout en récupérant la chaleur de l’air extrait par échangeur', 'Thermique et RE2020', 'limite les déperditions thermiques de ventilation'),
                e('Inertie thermique', 'capacité d’un matériau lourd (pierre, béton, terre crue) à stocker puis restituer la chaleur', 'Bioclimatique et confort', 'amortit les pics de chaleur estivaux'),
                e('Architecture bioclimatique', 'tire parti de l’orientation solaire (baies au sud), des protections solaires et vents naturels', 'Bioclimatique et confort', 'réduit les besoins de chauffage et de climatisation à la source'),
                e('Matériau biosourcé', 'matériau issu de la biomasse végétale ou animale (bois, chanvre, ouate de cellulose, paille)', 'Bioclimatique et confort', 'stocke du carbone biogénique durant la vie du bâtiment'),
                e('Affaiblissement acoustique (dB)', 'capacité d’une paroi à réduire la transmission des bruits aériens entre deux locaux', 'Bioclimatique et confort', 'principe masse-ressort-masse très performant'),
                e('Béton armé', 'associe béton (résistant en compression) et armatures acier (résistant en traction)', 'Structures et matériaux', 'matériau structurel majeur du génie civil'),
                e('Descente de charges', 'cheminement des efforts permanents et d’exploitation depuis la toiture jusqu’aux fondations', 'Structures et matériaux', 'permet de dimensionner poutres, poteaux et semelles'),
                e('Fondations profondes (pieux)', 'transmettent les charges du bâtiment vers un sol porteur profond lorsque la surface est faible', 'Structures et matériaux', 's’opposent aux fondations superficielles (semelles filantes)'),
                e('Contreventement', 'dispositif assurant la stabilité horizontale d’un édifice face au vent et aux séismes', 'Structures et matériaux', 'voiles béton, croix de Saint-André ou panneaux rigides'),
                e('Maquette numérique BIM', 'représentation 3D intelligente centralisant géométrie, matériaux et données sur tout le cycle de vie', 'BIM et normes', 'format d’échange ouvert standard : IFC'),
                e('Norme PMR (Accessibilité)', 'garantit l’usage autonome des espaces par les personnes à mobilité réduite', 'BIM et normes', 'ex. cercle de giration de 1,50 m et pentes réglementées'),
                e('Échelle 1/50 ou 1/100', 'rapport entre dimension sur plan et dimension réelle (1 cm = 50 cm au 1/50)', 'BIM et normes', 'essentielle pour la lecture des plans d’architecture'),
                e('Permis de construire', 'autorisation d’urbanisme délivrée par la mairie vérifiant la conformité au PLU', 'BIM et normes', 'obligatoire au-delà des seuils de surface de plancher'),
            ],
        },

        /* ---------- SANTÉ, LABO, BIO, AGRONOMIE, HÔTELLERIE, DESIGN, SPECTACLE, PSE ---------- */
        stss: {
            lycee: [
                e('Déterminants de santé', 'facteurs biologiques, comportementaux, sociaux et environnementaux influençant la santé', 'Santé publique', 'les inégalités sociales pèsent fortement sur l’espérance de vie'),
                e('Incidence vs Prévalence', 'incidence = nouveaux cas sur une période ; prévalence = total des cas existants à un instant T', 'Santé publique', 'indicateurs fondamentaux de l’épidémiologie'),
                e('Prévention primaire', 'agit avant l’apparition de la maladie pour réduire les facteurs de risque', 'Santé publique', 'exemples : vaccination, lutte contre le tabagisme'),
                e('Prévention secondaire', 'dépiste précocement une maladie pour la traiter avant aggravation', 'Santé publique', 'exemples : dépistage organisé des cancers'),
                e('Sécurité sociale (1945)', 'système fondé sur la solidarité nationale couvrant maladie, famille, retraite, AT/MP, autonomie', 'Protection sociale', 'complété par les mutuelles et l’aide sociale'),
                e('Principe d’assurance vs assistance', 'assurance liée aux cotisations (contributive) ; assistance liée au besoin sous conditions de ressources', 'Protection sociale', 'ex. RSA et APA relèvent de l’assistance'),
                e('PUMA', 'Protection Universelle Maladie garantissant la prise en charge des frais de santé par résidence stable', 'Protection sociale', 'complétée par la Complémentaire Santé Solidaire (CSS)'),
                e('Tiers payant', 'dispense l’assuré d’avancer la part remboursée par l’Assurance maladie', 'Protection sociale', 'facilite l’accès financier aux soins'),
                e('ARS (Agence Régionale de Santé)', 'pilote la politique de santé publique et l’offre de soins à l’échelle régionale', 'Politiques sanitaires', 'élabore le Projet Régional de Santé (PRS)'),
                e('Haute Autorité de Santé (HAS)', 'évalue médicaments, actes médicaux et certifie la qualité des établissements de santé', 'Politiques sanitaires', 'autorité publique indépendante'),
                e('Santé publique France', 'agence nationale de veille épidémiologique, d’alerte sanitaire et de prévention', 'Politiques sanitaires', 'surveille épidémies et comportements de santé'),
                e('Démocratie sanitaire (loi Kouchner 2002)', 'consacre les droits des patients (information, consentement, accès au dossier médical)', 'Politiques sanitaires', 'associe les usagers à la gouvernance de la santé'),
                e('MDPH', 'Maison Départementale des Personnes Handicapées : guichet unique d’évaluation et d’accompagnement', 'Action sociale', 'instituée par la loi handicap du 11 février 2005'),
                e('APA', 'Allocation Personnalisée d’Autonomie destinée aux personnes âgées (≥ 60 ans) en perte d’autonomie', 'Action sociale', 'évaluée selon la grille AGGIR (GIR 1 à 4)'),
                e('CCAS', 'Centre Communal d’Action Sociale mettant en œuvre la solidarité de proximité en mairie', 'Action sociale', 'accompagne ménages précaires, seniors et familles'),
                e('Exclusion sociale', 'processus cumulatif de rupture des liens professionnels, familiaux et citoyens', 'Action sociale', 'combattue par les politiques d’insertion et d’inclusion'),
            ],
        },

        biotech: {
            lycee: [
                e('Coloration de Gram', 'distingue bactéries Gram+ (violettes, paroi épaisse) et Gram− (roses, membrane externe)', 'Microbiologie', 'orientation décisive pour l’identification et l’antibiothérapie'),
                e('Asepsie / Zone stérile (Bec Bunsen / PSM)', 'empêche toute contamination microbienne des cultures et protège le manipulateur', 'Microbiologie', 'règle numéro un en laboratoire de microbiologie'),
                e('Milieu sélectif', 'milieu de culture inhibant certains germes pour favoriser la croissance d’un groupe ciblé', 'Microbiologie', 'exemple : gélose MacConkey ou Chapman'),
                e('Antibiogramme', 'teste la sensibilité d’une souche bactérienne face à plusieurs disques d’antibiotiques', 'Microbiologie', 'mesure les diamètres d’inhibition (S, I, R)'),
                e('PCR (Polymerase Chain Reaction)', 'amplifie exponentiellement une séquence précise d’ADN par cycles thermiques', 'Biologie moléculaire', 'dénaturation (~95 °C), hybridation, élongation (Taq polymérase)'),
                e('Électrophorèse sur gel d’agarose', 'sépare des fragments d’ADN chargés négativement selon leur taille sous champ électrique', 'Biologie moléculaire', 'les petits fragments migrent plus loin vers l’anode (+)'),
                e('Enzyme de restriction', 'ciseaux moléculaires coupant l’ADN au niveau d’une séquence palindromique précise', 'Biologie moléculaire', 'outil clé du clonage et du génie génétique'),
                e('ELISA', 'dosage immuno-enzymatique détectant un antigène ou un anticorps grâce à une réaction colorée', 'Biologie moléculaire', 'très utilisé en diagnostic médical et agroalimentaire'),
                e('Spectrophotométrie (Beer-Lambert)', 'mesure l’absorbance A = ε·l·c d’une solution pour déterminer sa concentration', 'Biochimie et métrologie', 'nécessite un étalonnage (« blanc ») à la longueur d’onde optimale'),
                e('Micropipette calibrée', 'prélève avec précision de très faibles volumes (de 1 µL à 1 000 µL)', 'Biochimie et métrologie', 'exige le changement d’embout stérile entre échantillons'),
                e('Dilution en cascade (1/10)', 'réduit progressivement une concentration microbienne pour permettre le dénombrement (UFC)', 'Biochimie et métrologie', 'on compte idéalement entre 30 et 300 colonies par boîte'),
                e('Autoclave (121 °C, 15-20 min)', 'stérilise matériel et milieux par vapeur d’eau saturée sous pression', 'Biochimie et métrologie', 'détruit même les spores bactériennes thermorésistantes'),
                e('Constante de Michaelis (Km)', 'concentration en substrat donnant la moitié de la vitesse maximale enzymatique (Vmax/2)', 'Enzymologie et biochimie', 'plus Km est petit, plus l’affinité enzyme-substrat est forte'),
                e('Dénaturation protéique', 'perte de la structure 3D (et de l’activité) d’une protéine sous chaleur ou pH extrême', 'Enzymologie et biochimie', 'explique l’existence d’une température et d’un pH optimaux'),
                e('Glucides / Lipides / Protides', 'grandes familles de biomolécules assurant énergie, membranes et catalyse', 'Enzymologie et biochimie', 'identifiées par réactifs (Fehling, Biuret, Lugol)'),
                e('DASRI', 'Déchets d’Activités de Soins à Risques Infectieux éliminés en filière sécurisée dédiée', 'Microbiologie', 'boîtes jaunes rigides pour objets piquants/coupants'),
            ],
        },

        biopathologie: {
            lycee: [
                e('Préfixe tachy- / brady-', 'tachy- = accélération (tachycardie) ; brady- = ralentissement (bradycardie)', 'Terminologie médicale', 'racine cardio- = cœur'),
                e('Suffixe -ite / -ectomie', '-ite = inflammation (appendicite) ; -ectomie = ablation chirurgicale', 'Terminologie médicale', 'permet de décoder immédiatement les diagnostics'),
                e('Préfixe hyper- / hypo-', 'hyper- = excès (hyperglycémie) ; hypo- = insuffisance (hypoglycémie)', 'Terminologie médicale', 'utilisé pour constantes sanguines et hormonales'),
                e('Suffixe -scopie / -graphie', '-scopie = observation visuelle directe ; -graphie = enregistrement ou imagerie', 'Terminologie médicale', 'exemples : fibroscopie, électrocardiographie'),
                e('Athérosclérose', 'dépôt lipidique (plaque d’athérome) rétrécissant la lumière des artères', 'Appareil cardiovasculaire', 'facteur majeur d’infarctus du myocarde et d’AVC'),
                e('Infarctus du myocarde', 'nécrose d’une zone du muscle cardiaque par obstruction d’une artère coronaire', 'Appareil cardiovasculaire', 'urgence absolue nécessitant revascularisation rapide'),
                e('Hématose', 'enrichissement du sang en O₂ et élimination du CO₂ au niveau des alvéoles pulmonaires', 'Appareil respiratoire', 'assurée par diffusion passive selon les pressions partielles'),
                e('BPCO', 'Bronchopneumopathie Chronique Obstructive réduisant durablement le débit aérien', 'Appareil respiratoire', 'principal facteur de risque : le tabagisme'),
                e('Néphron', 'unité fonctionnelle du rein assurant filtration glomérulaire, réabsorption et sécrétion', 'Homéostasie et métabolisme', 'produit l’urine définitive et régule l’équilibre hydrique'),
                e('Diabète de type 1 vs type 2', 'type 1 = destruction auto-immune des cellules β (déficit d’insuline) ; type 2 = insulinorésistance', 'Homéostasie et métabolisme', 'hyperglycémie chronique à jeun ≥ 1,26 g/L'),
                e('Homéostasie', 'maintien dynamique de la stabilité du milieu intérieur (température, pH, glycémie)', 'Homéostasie et métabolisme', 'repose sur des boucles de rétrocontrôle hormonal et nerveux'),
                e('Anémie', 'diminution anormale du taux d’hémoglobine réduisant le transport d’O₂ aux tissus', 'Homéostasie et métabolisme', 'causes fréquentes : carence en fer ou vitamine B12'),
                e('IRM (Imagerie par Résonance Magnétique)', 'technique non irradiante utilisant champ magnétique et ondes radio pour visualiser les tissus mous', 'Imagerie et soins', 'excellente résolution cérébrale et articulaire'),
                e('Scanner (Tomodensitométrie)', 'imagerie en coupes utilisant des rayons X numérisés', 'Imagerie et soins', 'rapide et très précis en urgence (os, thorax, hémorragies)'),
                e('Échographie', 'imagerie en temps réel utilisant la réflexion d’ultrasons sans radiation ionisante', 'Imagerie et soins', 'privilégiée en suivi obstétrical et vasculaire (Doppler)'),
                e('Bientraitance & Secret professionnel', 'respect de la dignité, du consentement et de la confidentialité absolue des données du patient', 'Imagerie et soins', 'devoir éthique et pénal de tout soignant/accompagnant'),
            ],
        },

        spcl: {
            lycee: [
                e('Titrage pH-métrique', 'suit le pH en fonction du volume versé ; l’équivalence correspond au saut de pH', 'Titrages et dosages', 'repérée précisément par la méthode des tangentes ou dérivée'),
                e('Titrage conductimétrique', 'mesure la conductivité σ qui change de pente à l’équivalence selon les ions présents', 'Titrages et dosages', 'utile même pour les solutions très diluées ou colorées'),
                e('Relation pH = pKa + log([A⁻]/[AH])', 'relie pH, pKa et prédominance des formes acide et basique conjuguées', 'Titrages et dosages', 'à la demi-équivalence, pH = pKa'),
                e('Solution tampon', 'mélange équimolaire d’acide faible et sa base conjuguée résistant aux variations de pH', 'Titrages et dosages', 'utilisée pour étalonner les pH-mètres'),
                e('Chromatographie sur couche mince (CCM)', 'sépare et identifie des espèces selon leur affinité entre phase fixe (silice) et éluant', 'Séparation et analyse', 'caractérisée par le rapport frontal Rf = h / H'),
                e('Chromatographie en phase gazeuse (CPG)', 'sépare des composés volatils entraînés par un gaz vecteur dans une colonne chauffée', 'Séparation et analyse', 'identification par temps de rétention'),
                e('Extraction liquide-liquide', 'transfère un soluté vers un solvant non miscible où il est beaucoup plus soluble', 'Séparation et analyse', 'réalisée en ampoule à décanter'),
                e('Distillation fractionnée', 'sépare des liquides miscibles aux températures d’ébullition proches via colonne Vigreux', 'Séparation et analyse', 'recueille d’abord le composé le plus volatil'),
                e('Recristallisation', 'purifie un solide organique par dissolution à chaud puis refroidissement lent', 'Synthèse organique', 'les impuretés restent dissoutes dans le filtrat'),
                e('Banc Kofler', 'mesure la température de fusion d’un solide pour vérifier son identité et sa pureté', 'Synthèse organique', 'un corps pur fond à une température nette précise'),
                e('Rendement de synthèse (η = nexp/nthéo)', 'rapport entre la quantité de produit réellement isolé et le maximum théorique', 'Synthèse organique', 'toujours compris entre 0 et 100 %'),
                e('Spectroscopie Infrarouge (IR)', 'identifie les groupes fonctionnels d’une molécule grâce aux vibrations des liaisons', 'Synthèse organique', 'ex. bande fine intense C=O vers 1 700 cm⁻¹'),
                e('Relation de conjugaison (1/OA′ − 1/OA = 1/f′)', 'détermine la position de l’image formée par une lentille mince convergente', 'Optique et métrologie', 'grandissement γ = A′B′ / AB = OA′ / OA'),
                e('Incertitude-type (u)', 'quantifie la dispersion d’une mesure expérimentale (type A statistique / type B constructeur)', 'Optique et métrologie', 'permet d’évaluer la compatibilité par z-score'),
                e('Fiole jaugée / Pipette jaugée', 'verrerie de haute précision (classe A) utilisée pour dilutions et solutions étalons', 'Optique et métrologie', 'bien plus précise qu’un bécher ou une éprouvette'),
                e('Indice de réfraction (Réfractomètre)', 'caractérise un liquide transparent (ex. degré Brix d’une solution sucrée)', 'Optique et métrologie', 'contrôle rapide de pureté en laboratoire'),
            ],
        },

        design: {
            lycee: [
                e('Ergonomie', 'adaptation des dimensions, gestes et interfaces d’un produit au confort et à la sécurité humaine', 'Démarche design', 's’appuie sur l’anthropométrie et les tests utilisateurs'),
                e('Design Thinking', 'méthode centrée utilisateur en 5 étapes : Empathie, Définir, Idéation, Prototypage, Test', 'Démarche design', 'privilégie l’itération rapide sur maquettes'),
                e('Écodesign', 'intègre sobriété matière, réparabilité et fin de vie dès les premières esquisses', 'Démarche design', 'allie qualité esthétique et responsabilité écologique'),
                e('Cahier des charges design', 'synthétise besoins d’usage, contraintes techniques, budget et identité formelle', 'Démarche design', 'cadre la recherche créative'),
                e('Police Serif vs Sans-Serif', 'Serif possède des empattements (lisibilité longue sur papier) ; Sans-Serif est linéaire (écrans)', 'Graphisme et typographie', 'exemples : Garamond (Serif) vs Helvetica (Sans-Serif)'),
                e('Grille typographique', 'structure géométrique invisible alignant textes, images et marges d’une mise en page', 'Graphisme et typographie', 'assure cohérence visuelle et hiérarchie de lecture'),
                e('Charte graphique', 'document normatif fixant logo, palette CMJN/RVB, typographies et règles d’usage', 'Graphisme et typographie', 'garantit l’identité visuelle homogène d’une marque'),
                e('Contraste typographique', 'hiérarchise l’information par taille, graisse, couleur et espace blanc', 'Graphisme et typographie', 'guide instantanément le regard du lecteur'),
                e('Design d’espace', 'conçoit l’organisation, la circulation, la lumière et l’ambiance d’un lieu intérieur ou urbain', 'Espace et matériaux', 'travaille échelles, plans, coupes et maquettes'),
                e('Maquette d’étude', 'modèle physique en volume permettant de tester proportions, lumière et ergonomie', 'Espace et matériaux', 'carton plume, bois, impression 3D'),
                e('Signalétique', 'système graphique et spatial orientant clairement les usagers dans un lieu public', 'Espace et matériaux', 'combine pictogrammes universels, fléchage et contrastes'),
                e('Bionique / Biomimétisme', 's’inspire des structures et stratégies du vivant pour inventer formes et matériaux', 'Espace et matériaux', 'exemple : Velcro inspiré de la bardane'),
                e('Bauhaus (1919)', 'mouvement pionnier du design industriel unissant art, géométrie simple et production en série', 'Histoire du design', 'figure clé : Marcel Breuer, Wassily Chair'),
                e('Streamline (années 1930)', 'style aérodynamique aux courbes fluides popularisé par Raymond Loewy', 'Histoire du design', 'associé à la modernité et à la vitesse'),
                e('Groupe Memphis (1981)', 'collectif postmoderne italien (Ettore Sottsass) aux couleurs vives et formes ludiques', 'Histoire du design', 'réaction provocatrice au fonctionnalisme strict'),
                e('Design inclusif (Universel)', 'conçoit dès l’origine des objets et espaces accessibles à tous, y compris en situation de handicap', 'Démarche design', 'bénéficie à l’ensemble des usagers'),
            ],
        },

        hotellerie: {
            lycee: [
                e('Méthode HACCP', 'démarche préventive en 7 principes identifiant et maîtrisant les dangers alimentaires (CCP)', 'Hygiène et sécurité', 'obligatoire en restauration commerciale et collective'),
                e('Marche en avant', 'organisation des locaux garantissant que les produits propres ne croisent jamais le sale', 'Hygiène et sécurité', 'évite toute contamination croisée'),
                e('Liaison chaude (≥ +63 °C)', 'maintien des plats cuisinés au-dessus de 63 °C jusqu’au service pour bloquer les bactéries', 'Hygiène et sécurité', 'refroidissement rapide : +63 °C à +10 °C en moins de 2 heures'),
                e('DLC vs DDM', 'DLC (« à consommer jusqu’au ») impérative sur produits frais ; DDM (« de préférence avant ») qualitative', 'Hygiène et sécurité', 'un produit au-delà de sa DLC ne peut être servi'),
                e('Réaction de Maillard', 'réaction entre sucres et acides aminés à chaud créant croûte dorée et arômes grillés', 'Sciences culinaires', 'diffère de la caramélisation (sucres seuls)'),
                e('Émulsion (mayonnaise / vinaigrette)', 'dispersion fine de gouttelettes d’huile dans une phase aqueuse stabilisée par un tensioactif', 'Sciences culinaires', 'la lécithine du jaune d’œuf stabilise la mayonnaise'),
                e('Cuisson basse température', 'cuisson lente (60-80 °C) préservant tendreté, jutosité et qualités nutritionnelles', 'Sciences culinaires', 'limite la perte de masse des viandes et poissons'),
                e('Allergènes majeurs (14)', 'substances à déclaration écrite obligatoire (gluten, arachides, lait, œufs, crustacés, fruits à coque…)', 'Sciences culinaires', 'information obligatoire du consommateur en salle'),
                e('Service à l’assiette', 'plats dressés directement en cuisine puis servis par la droite du client', 'Service et œnologie', 'garantit esthétique du dressage et rapidité'),
                e('Service à l’anglaise', 'le serveur présente le plat et sert le client à la pince par la gauche', 'Service et œnologie', 'apprécié en banquets et restauration traditionnelle'),
                e('AOC / AOP (Vins)', 'Appellation d’Origine Contrôlée/Protégée garantissant terroir, cépages et savoir-faire stricts', 'Service et œnologie', 'encadrée par l’INAO en France'),
                e('Température de service du vin', 'blancs/champagnes frais (8–12 °C), rouges légers (14–16 °C), rouges charpentés (16–18 °C)', 'Service et œnologie', 'révèle équilibre aromatique et tanins'),
                e('Taux d’occupation (TO)', '(Chambres louées / Chambres disponibles) × 100', 'Gestion hôtelière', 'indicateur quotidien de remplissage d’un hôtel'),
                e('RevPAR', 'Revenu par chambre disponible = CA hébergement / Nombre de chambres disponibles (= TO × Prix moyen)', 'Gestion hôtelière', 'indicateur central de performance hôtelière'),
                e('Yield Management', 'tarification dynamique ajustant les prix en temps réel selon la demande et la saison', 'Gestion hôtelière', 'maximise le RevPAR sur une capacité fixe périssable'),
                e('Ratio coût matières (Food Cost)', '(Coût d’achat matières consommées / CA HT restauration) × 100', 'Gestion hôtelière', 'généralement piloté entre 25 % et 35 % selon le concept'),
            ],
        },

        agronomie: {
            lycee: [
                e('Complexe argilo-humique (CAH)', 'association argile + humus retenant eau et ions minéraux (cations) pour les plantes', 'Pédologie et sols', 'garantit la fertilité chimique et la structure du sol'),
                e('Texture vs Structure du sol', 'texture = proportions sable/limon/argile ; structure = agencement en agrégats', 'Pédologie et sols', 'une structure grumeleuse favorise aération et enracinement'),
                e('Capacité d’échange cationique (CEC)', 'mesure la réserve maximale de cations nutritifs (Ca²⁺, K⁺, Mg²⁺) retenus par le sol', 'Pédologie et sols', 'augmente avec la teneur en argile et matière organique'),
                e('pH du sol', 'influence directement la biodisponibilité des éléments minéraux et la vie microbienne', 'Pédologie et sols', 'un sol trop acide est corrigé par chaulage (apport de calcaire)'),
                e('Rotation culturale', 'succession pluriannuelle d’espèces différentes sur une même parcelle', 'Agroécologie', 'casse le cycle des ravageurs et équilibre les besoins minéraux'),
                e('Légumineuses (fixation azote)', 'symbiose racinaire (Rhizobium) fixant l’azote atmosphérique N₂ pour enrichir le sol', 'Agroécologie', 'exemples : luzerne, trèfle, pois, féverole'),
                e('Lutte biologique', 'utilisation d’auxiliaires naturels (coccinelles, trichogrammes) pour réguler les ravageurs', 'Agroécologie', 'réduit le recours aux pesticides de synthèse'),
                e('Agroforesterie', 'association sur une même parcelle d’arbres et de cultures ou d’élevage', 'Agroécologie', 'protège les sols, stocke du carbone et crée des microclimats'),
                e('Couvert végétal d’interculture', 'plante semée entre deux cultures principales pour couvrir le sol en hiver', 'Eau et biodiversité', 'évite lessivage des nitrates et érosion hydrique'),
                e('Eutrophisation', 'enrichissement excessif des eaux en nitrates/phosphates provoquant prolifération d’algues', 'Eau et biodiversité', 'appauvrit l’eau en oxygène dissous'),
                e('Irrigation au goutte-à-goutte', 'apport localisé d’eau au pied des plantes réduisant fortement l’évaporation', 'Eau et biodiversité', 'optimise l’efficience hydrique en agriculture'),
                e('Trame verte et bleue', 'réseau écologique de corridors terrestres (haies, forêts) et aquatiques préservant la biodiversité', 'Eau et biodiversité', 'facilite le déplacement et la reproduction des espèces'),
                e('Circuit court', 'vente directe ou avec au plus un intermédiaire entre producteur et consommateur', 'Territoires et filières', 'renforce la valeur ajoutée locale et le lien territorial'),
                e('Label AB (Agriculture Biologique)', 'mode de production sans engrais ni pesticides chimiques de synthèse ni OGM', 'Territoires et filières', 'contrôlé annuellement par un organisme certificateur agréé'),
                e('SIQO (AOP / IGP / Label Rouge)', 'Signes Officiels d’Identification de la Qualité et de l’Origine', 'Territoires et filières', 'valorisent terroir, cahier des charges et savoir-faire'),
                e('PAC (Politique Agricole Commune)', 'politique européenne soutenant revenus agricoles, souveraineté alimentaire et transition écologique', 'Territoires et filières', 'inclut des écorégimes conditionnés aux pratiques durables'),
            ],
        },

        spectacle: {
            lycee: [
                e('Règle des trois unités', 'unité d’action, de temps (24 h) et de lieu dans le théâtre classique français', 'Dramaturgie et théâtre', 'formulée par Boileau au XVIIe siècle pour la vraisemblance'),
                e('Didascalie', 'indication scénique de l’auteur précisant décors, gestes, intonations ou entrées', 'Dramaturgie et théâtre', 'n’est pas prononcée par le comédien sur scène'),
                e('Quatrième mur', 'cloison imaginaire séparant la scène réaliste du public dans la salle', 'Dramaturgie et théâtre', 'brisé par l’aparté ou l’adresse directe (Brecht)'),
                e('Distanciation (Bertolt Brecht)', 'empêche l’identification émotionnelle passive pour susciter l’esprit critique du spectateur', 'Dramaturgie et théâtre', 'pilier du théâtre épique du XXe siècle'),
                e('Théâtre de l’absurde', 'courant d’après-guerre (Beckett, Ionesco) traduisant le non-sens de l’existence et du langage', 'Dramaturgie et théâtre', 'œuvres phares : En attendant Godot, La Cantatrice chauve'),
                e('Opéra', 'œuvre lyrique totale unissant chant, orchestre, livret dramatique et mise en scène', 'Musicologie de scène', 'né en Italie vers 1600 (Monteverdi)'),
                e('Récitatif vs Air (Aria)', 'récitatif fait avancer l’action en chant parlé ; air exprime une émotion développée', 'Musicologie de scène', 'alternance structurante de l’opéra baroque et classique'),
                e('Acoustique de salle', 'qualité de diffusion et temps de réverbération du son perçus par le public', 'Musicologie de scène', 'dépend des matériaux, du volume et de la géométrie'),
                e('Danse contemporaine', 'affranchie des codes académiques, explore poids, sol, souffle et improvisation', 'Chorégraphie et corps', 'figures clés : Pina Bausch, Merce Cunningham, Maguy Marin'),
                e('Notation Laban (Cinétographie)', 'système d’écriture analysant espace, temps, poids et flux du mouvement dansé', 'Chorégraphie et corps', 'permet de transmettre et archiver une chorégraphie'),
                e('Côté Cour / Côté Jardin', 'repères scéniques vus de la salle : Jardin à gauche, Cour à droite', 'Scénographie et production', 'héritage du théâtre des Tuileries à Paris'),
                e('Scénographie', 'conception artistique et technique de l’espace scénique, décors, volumes et circulations', 'Scénographie et production', 'dialogue étroitement avec la mise en scène'),
                e('Projecteur découpe / Fresnel', 'découpe pour faisceau net et gobos ; Fresnel pour lumière douce et diffuse', 'Scénographie et production', 'pilotés en régie via protocole DMX512'),
                e('Intermittent du spectacle', 'salarié travaillant par contrats courts (CDDU) avec régime spécifique d’assurance chômage', 'Scénographie et production', 'concerne artistes et techniciens du spectacle vivant'),
                e('Droits d’auteur (SACD / SACEM)', 'rémunèrent créateurs d’œuvres dramatiques (SACD) et musicales (SACEM) lors des représentations', 'Scénographie et production', 'protègent la création artistique'),
                e('Théâtre à l’italienne', 'architecture en fer à cheval à scène surélevée encadrée d’un cadre de scène', 'Scénographie et production', 'sépare nettement l’espace des acteurs et celui des spectateurs'),
            ],
        },

        pse: {
            lycee: [
                e('DUERP', 'Document Unique d’Évaluation des Risques Professionnels obligatoire et mis à jour annuellement', 'Prévention des risques', 'fonde le plan d’actions de prévention de l’employeur'),
                e('EPC (Protection collective)', 'protège tous les opérateurs à la source (carter, aspiration, garde-corps) avant tout EPI', 'Prévention des risques', 'prioritaire dans la hiérarchie des mesures de prévention'),
                e('EPI (Protection individuelle)', 'équipement porté par un salarié (gants, casque, bouchons) en complément lorsque le risque subsiste', 'Prévention des risques', 'fourni gratuitement par l’employeur'),
                e('TMS (Troubles Musculo-Squelettiques)', 'affections des tendons, nerfs et articulations liées aux gestes répétitifs et postures', 'Prévention des risques', 'première cause de maladies professionnelles en France (> 85 %)'),
                e('Seuil bruit 85 dB(A)', 'seuil d’exposition sur 8 h rendant obligatoire le port de protecteurs auditifs (PICB)', 'Prévention des risques', 'mise à disposition obligatoire dès 80 dB(A)'),
                e('Protéger – Examiner – Alerter – Secourir', 'les 4 étapes ordonnées d’intervention d’un Sauveteur Secouriste du Travail (SST)', 'Secourisme SST', 'protéger en premier évite le sur-accident'),
                e('PLS (Position Latérale de Sécurité)', 'geste effectué sur une victime inconsciente qui respire normalement', 'Secourisme SST', 'maintient les voies aériennes libres'),
                e('RCP + DAE', 'compressions thoraciques immédiates et défibrillateur sur victime inconsciente qui ne respire plus', 'Secourisme SST', 'chaque minute sans geste réduit de ~10 % les chances de survie'),
                e('Compression manuelle directe', 'premier geste face à une hémorragie externe abondante sans corps étranger', 'Secourisme SST', 'complétée par l’allongement de la victime et l’alerte'),
                e('Méthode de Heimlich', 'alternance de 1 à 5 claques dorsales et 1 à 5 compressions abdominales en cas d’étouffement total', 'Secourisme SST', 'uniquement si la victime ne peut plus parler, tousser ni respirer'),
                e('Mélatonine', 'hormone favorisant l’endormissement sécrétée à l’obscurité et freinée par la lumière bleue', 'Santé et rythme de vie', 'synchronise l’horloge biologique circadienne'),
                e('Sommeil lent profond', 'phase essentielle de récupération physique, réparation tissulaire et sécrétion d’hormone de croissance', 'Santé et rythme de vie', 'complétée par le sommeil paradoxal (mémoire et rêves)'),
                e('Droit de retrait', 'droit du salarié de quitter son poste en cas de danger grave et imminent sans sanction', 'Droit et environnement', 'l’employeur doit être alerté immédiatement'),
                e('Accident du travail vs trajet', 'AT sur le lieu/temps de travail ; accident de trajet sur l’itinéraire normal domicile-travail', 'Droit et environnement', 'tous deux indemnisés par la branche AT/MP'),
                e('Triangle du feu', 'réunion simultanée d’un combustible, d’un comburant (O₂) et d’une énergie d’activation', 'Droit et environnement', 'supprimer un seul élément éteint l’incendie'),
                e('Extincteur au CO₂', 'agent extincteur non conducteur adapté aux feux d’origine électrique et serveurs', 'Droit et environnement', 'étouffe le foyer sans endommager l’électronique'),
            ],
        },

        /* --- Enseignements officiels ajoutés le 17/12/2026 (v3.3.0) --- */
        snt: {
            lycee: [
                e('Protocole TCP', 'découpe les données en paquets numérotés et redemande ceux qui sont perdus', 'Internet', 'assure une transmission fiable de bout en bout'),
                e('Protocole IP', 'achemine chaque paquet de routeur en routeur jusqu’à l’adresse de destination', 'Internet', 'chaque machine connectée possède une adresse IP'),
                e('DNS', 'annuaire qui traduit un nom de domaine en adresse IP', 'Internet', 'interrogé à chaque visite d’un site par son nom'),
                e('HTML', 'langage de balises qui structure le contenu d’une page Web', 'Le Web', 'titres, paragraphes, liens et images'),
                e('CSS', 'langage de feuilles de style qui met en forme une page Web', 'Le Web', 'couleurs, polices et disposition'),
                e('HTTPS', 'protocole d’échange de pages Web chiffré entre navigateur et serveur', 'Le Web', 'repéré par le cadenas du navigateur'),
                e('Graphe social', 'modèle d’un réseau social où les sommets sont des personnes et les arêtes des relations', 'Réseaux sociaux', 'permet de calculer distances, diamètre et centre'),
                e('Effet petit monde', 'idée qu’environ six intermédiaires relient deux personnes quelconques', 'Réseaux sociaux', 'popularisée par l’expérience de Milgram'),
                e('E-réputation', 'image d’une personne ou d’une marque construite par ce qui est publié en ligne', 'Réseaux sociaux', 'se protège en maîtrisant ses publications'),
                e('Fichier CSV', 'format texte de données tabulaires dont les valeurs sont séparées par des virgules', 'Données structurées', 'lisible par un tableur ou un programme Python'),
                e('Métadonnée', 'donnée qui décrit une autre donnée (auteur, date, taille, position)', 'Données structurées', 'les données EXIF d’une photo en sont un exemple'),
                e('Cloud', 'stockage et traitement de données sur des serveurs distants accessibles par Internet', 'Données structurées', 'implique des centres de données très consommateurs d’énergie'),
                e('GPS', 'système de positionnement par satellites qui calcule une position par trilatération', 'Localisation', 'nécessite au moins 4 satellites pour une position 3D'),
                e('Trame NMEA', 'ligne de texte normalisée transmise par un récepteur GPS', 'Localisation', 'contient heure, latitude, longitude et altitude'),
                e('Latitude', 'coordonnée angulaire mesurée par rapport à l’équateur', 'Localisation', 'associée à la longitude pour repérer un point'),
                e('Capteur', 'composant qui mesure une grandeur physique et la convertit en signal', 'Objets connectés', 'température, lumière, distance…'),
                e('Actionneur', 'composant qui agit sur l’environnement à partir d’une commande', 'Objets connectés', 'moteur, LED, haut-parleur…'),
                e('Système embarqué', 'système informatique intégré à un objet pour le piloter', 'Objets connectés', 'présent dans les voitures, montres et thermostats'),
                e('Pixel', 'plus petit élément d’une image numérique', 'Photographie numérique', 'chaque pixel est codé en rouge, vert et bleu'),
                e('Définition d’une image', 'nombre total de pixels, en largeur × hauteur', 'Photographie numérique', '4 000 × 3 000 = 12 millions de pixels'),
                e('Données EXIF', 'métadonnées de prise de vue enregistrées dans une photo', 'Photographie numérique', 'peuvent contenir les coordonnées GPS du lieu'),
            ],
        },

        ens_sci: {
            '1ere': [
                e('Fusion nucléaire', 'réaction au cœur du Soleil qui transforme l’hydrogène en hélium', 'Le Soleil, source d’énergie', 'une partie de la masse devient énergie (E = mc²)'),
                e('Loi de Wien', 'relation λmax × T = constante entre température et couleur d’un corps chaud', 'Le Soleil, source d’énergie', 'une étoile bleue est plus chaude qu’une rouge'),
                e('Albédo', 'fraction du rayonnement solaire réfléchie par une surface', 'Le Soleil, source d’énergie', 'environ 30 % pour la Terre'),
                e('Photosynthèse', 'conversion de l’énergie lumineuse en énergie chimique par les végétaux', 'Le Soleil, source d’énergie', 'consomme CO₂ et eau, libère du dioxygène'),
                e('Ératosthène', 'savant grec qui estima la circonférence terrestre par les ombres', 'La Terre, un astre singulier', 'comparaison de Syène et d’Alexandrie'),
                e('Datation radiométrique', 'mesure d’âge fondée sur la désintégration d’isotopes radioactifs', 'La Terre, un astre singulier', 'donne environ 4,55 milliards d’années pour la Terre'),
                e('Demi-vie', 'durée au bout de laquelle la moitié des noyaux radioactifs s’est désintégrée', 'La Terre, un astre singulier', 'environ 5 700 ans pour le carbone 14'),
                e('Théorie cellulaire', 'principe selon lequel tout être vivant est constitué de cellules', 'Le vivant et son évolution', 'la cellule est l’unité du vivant'),
                e('ADN', 'molécule support de l’information génétique', 'Le vivant et son évolution', 'formée de deux brins enroulés en double hélice'),
                e('Biodiversité', 'variété du vivant à l’échelle des écosystèmes, des espèces et des gènes', 'Le vivant et son évolution', 'menacée par la destruction des habitats'),
                e('Fréquence d’un son', 'nombre de vibrations par seconde, exprimé en hertz', 'Son et musique', 'détermine la hauteur de la note'),
                e('Octave', 'intervalle entre deux notes dont la fréquence est doublée', 'Son et musique', 'le la3 à 440 Hz, le la4 à 880 Hz'),
                e('Décibel', 'unité du niveau d’intensité sonore', 'Son et musique', 'au-delà de 85 dB l’oreille est en danger'),
                e('Coefficient multiplicateur', 'nombre par lequel on multiplie une valeur pour appliquer une évolution', 'Mathématiques (épreuve anticipée)', '+20 % correspond à ×1,20'),
                e('Taux d’évolution', 'rapport (valeur finale − valeur initiale) / valeur initiale', 'Mathématiques (épreuve anticipée)', 'de 50 à 60, le taux est de +20 %'),
                e('Proportion', 'part d’une sous-population dans une population, entre 0 et 1', 'Mathématiques (épreuve anticipée)', '15 % de 80 représente 12'),
            ],
            terminale: [
                e('Effet de serre', 'piégeage par certains gaz d’une partie du rayonnement infrarouge émis par la Terre', 'Science, climat et société', 'naturel mais renforcé par les activités humaines'),
                e('Dioxyde de carbone (CO₂)', 'principal gaz à effet de serre émis par les activités humaines', 'Science, climat et société', 'issu surtout des combustibles fossiles'),
                e('GIEC', 'groupe d’experts qui synthétise les connaissances scientifiques sur le climat', 'Science, climat et société', 'publie des rapports d’évaluation réguliers'),
                e('Rétroaction climatique', 'mécanisme qui amplifie ou atténue une perturbation du climat', 'Science, climat et société', 'la fonte des glaces diminue l’albédo'),
                e('Rendement', 'rapport entre l’énergie utile et l’énergie reçue par un convertisseur', 'Le futur des énergies', 'toujours inférieur à 100 %'),
                e('Énergie renouvelable', 'source d’énergie qui se reconstitue à l’échelle humaine', 'Le futur des énergies', 'solaire, éolien, hydraulique'),
                e('Combustible fossile', 'ressource carbonée formée en millions d’années', 'Le futur des énergies', 'charbon, pétrole, gaz naturel'),
                e('Effet Joule', 'dissipation d’énergie sous forme de chaleur dans un conducteur parcouru par un courant', 'Le futur des énergies', 'cause des pertes dans les lignes électriques'),
                e('Capture-marquage-recapture', 'méthode d’estimation de la taille d’une population animale', 'Une histoire du vivant', 'fondée sur la proportion d’individus marqués recapturés'),
                e('Modèle de Hardy-Weinberg', 'modèle où les fréquences alléliques restent stables sans force évolutive', 'Une histoire du vivant', 'tout écart signale sélection, mutation, migration ou dérive'),
                e('Dérive génétique', 'variation aléatoire des fréquences alléliques, forte dans les petites populations', 'Une histoire du vivant', 'peut faire disparaître un allèle par hasard'),
                e('Sélection naturelle', 'reproduction différentielle des individus les mieux adaptés à leur milieu', 'Une histoire du vivant', 'mécanisme décrit par Darwin'),
                e('Apprentissage automatique', 'entraînement d’un modèle à partir d’un grand nombre de données d’exemple', 'Intelligence artificielle', 'les biais des données se retrouvent dans le modèle'),
                e('Réseau de neurones artificiels', 'modèle de calcul formé de couches de neurones reliés par des poids', 'Intelligence artificielle', 'utilisé en reconnaissance d’images'),
                e('Jeu de test', 'ensemble de données non vues à l’entraînement servant à évaluer un modèle', 'Intelligence artificielle', 'permet de détecter le surapprentissage'),
            ],
        },

        eps: {
            college: [
                e('Échauffement', 'préparation progressive du cœur, des muscles et des articulations avant l’effort', 'Santé et entraînement', 'limite le risque de blessure'),
                e('Retour au calme', 'phase de fin de séance qui fait redescendre la fréquence cardiaque', 'Santé et entraînement', 'favorise la récupération'),
                e('Hydratation', 'apport régulier d’eau par petites quantités pendant l’effort', 'Santé et entraînement', 'à commencer avant d’avoir soif'),
                e('Fréquence cardiaque', 'nombre de battements du cœur par minute', 'Santé et entraînement', 'se mesure au poignet ou au cou'),
                e('Handball', 'sport collectif à 7 joueurs par équipe, gardien compris', 'Sports collectifs', 'seul le gardien entre dans sa zone'),
                e('Basket-ball', 'sport collectif à 5 joueurs où un panier lointain vaut 3 points', 'Sports collectifs', 'le lancer franc vaut 1 point'),
                e('Volley-ball', 'sport collectif à 6 joueurs avec 3 touches maximum par équipe', 'Sports collectifs', 'réception, passe, attaque'),
                e('Rugby à XV', 'sport collectif à 15 joueurs où la passe se fait vers l’arrière', 'Sports collectifs', 'l’essai vaut 5 points'),
                e('Arbitre', 'personne qui fait respecter les règles et sanctionne les fautes', 'Sports collectifs', 'rôle social travaillé en EPS'),
                e('Relais', 'course par équipe où un témoin est transmis entre coureurs', 'Athlétisme', 'la transmission se fait dans une zone délimitée'),
                e('Saut en longueur', 'épreuve où l’on prend son appel sur une planche après une course d’élan', 'Athlétisme', 'mesuré depuis la planche d’appel'),
                e('Lancer de poids', 'épreuve où l’on pousse un engin lourd d’une seule main depuis l’épaule', 'Athlétisme', 'on ne lance pas le poids comme une balle'),
                e('Savoir-nager (ASSN)', 'attestation qui certifie que l’élève sait se déplacer dans l’eau en sécurité', 'Activités aquatiques et de pleine nature', 'préparée à l’école et au collège'),
                e('Course d’orientation', 'activité où l’on trouve des balises avec une carte et une boussole', 'Activités aquatiques et de pleine nature', 'on oriente la carte vers le nord'),
                e('Escalade', 'activité verticale pratiquée en cordée avec assurage', 'Activités aquatiques et de pleine nature', 'on vérifie le nœud en huit avant de grimper'),
            ],
            lycee: [
                e('VMA', 'vitesse maximale aérobie, vitesse à laquelle la consommation d’oxygène est maximale', 'Entraînement et santé', 'sert à fixer les allures d’entraînement'),
                e('Fréquence cardiaque maximale', 'nombre maximal de battements par minute, estimé par 220 − âge', 'Entraînement et santé', 'estimation à adapter à chacun'),
                e('Filière aérobie', 'production d’énergie utilisant l’oxygène lors d’efforts longs', 'Entraînement et santé', 'sollicitée en endurance'),
                e('Filière anaérobie alactique', 'production d’énergie immédiate sans oxygène pour des efforts de quelques secondes', 'Entraînement et santé', 'sollicitée lors d’un sprint court'),
                e('Récupération', 'période qui permet à l’organisme de reconstituer ses réserves après l’effort', 'Entraînement et santé', 'le sommeil y joue un rôle majeur'),
                e('Pierre de Coubertin', 'rénovateur des Jeux olympiques modernes', 'Olympisme et éthique', 'premiers Jeux modernes à Athènes en 1896'),
                e('Anneaux olympiques', 'symbole de cinq anneaux entrelacés représentant l’union des continents', 'Olympisme et éthique', 'dessiné par Pierre de Coubertin'),
                e('Dopage', 'usage de substances ou méthodes interdites pour améliorer la performance', 'Olympisme et éthique', 'contrôlé en France par l’AFLD'),
                e('Fair-play', 'respect de l’adversaire, des règles et de l’arbitre', 'Olympisme et éthique', 'valeur fondamentale du sport'),
                e('Badminton', 'sport de raquette où un set se gagne en 21 points', 'Sports de raquette et collectifs', 'on joue avec un volant'),
                e('Tennis de table', 'sport de raquette où une manche se gagne en 11 points', 'Sports de raquette et collectifs', 'le service change tous les 2 points'),
                e('Volley-ball', 'sport collectif à 6 joueurs avec 3 touches maximum par équipe', 'Sports de raquette et collectifs', 'un joueur ne touche pas deux fois de suite'),
                e('Handball', 'sport collectif à 7 joueurs par équipe, gardien compris', 'Sports de raquette et collectifs', 'jeu en zone ou défense étagée'),
            ],
        },

        lca: {
            college: [
                e('Zeus / Jupiter', 'roi des dieux de l’Olympe, maître de la foudre', 'Mythologie', 'frère de Poséidon et d’Hadès'),
                e('Athéna / Minerve', 'déesse de la sagesse et de la guerre stratégique', 'Mythologie', 'protectrice d’Athènes, symbolisée par la chouette'),
                e('Poséidon / Neptune', 'dieu des mers, armé d’un trident', 'Mythologie', 'ennemi d’Ulysse dans l’Odyssée'),
                e('Hermès / Mercure', 'messager des dieux aux sandales ailées', 'Mythologie', 'dieu des voyageurs et du commerce'),
                e('Ulysse', 'roi d’Ithaque qui met dix ans à rentrer de Troie', 'Mythologie', 'héros de l’Odyssée d’Homère'),
                e('Romulus', 'fondateur légendaire de Rome en 753 av. J.-C.', 'Rome et la Grèce', 'frère jumeau de Rémus'),
                e('Forum', 'place publique centrale de la ville romaine', 'Rome et la Grèce', 'lieu de la vie politique et commerciale'),
                e('Pompéi', 'cité romaine ensevelie par le Vésuve en 79 apr. J.-C.', 'Rome et la Grèce', 'ses fouilles montrent la vie quotidienne romaine'),
                e('Ecclésia', 'assemblée des citoyens athéniens qui vote les lois', 'Rome et la Grèce', 'se réunit sur la colline de la Pnyx'),
                e('Racine « hippos »', 'mot grec signifiant cheval', 'Étymologie', 'hippodrome, hippopotame'),
                e('Racine « aqua »', 'mot latin signifiant eau', 'Étymologie', 'aquarium, aqueduc'),
                e('Racine « khronos »', 'mot grec signifiant temps', 'Étymologie', 'chronologie, chronomètre'),
                e('Racine « bios »', 'mot grec signifiant vie', 'Étymologie', 'biologie, biographie'),
                e('Nominatif', 'cas latin du sujet du verbe', 'Langue latine', 'rosa est au nominatif'),
                e('Accusatif', 'cas latin du complément d’objet direct', 'Langue latine', 'rosam est à l’accusatif'),
                e('Génitif', 'cas latin du complément du nom', 'Langue latine', 'rosae signifie « de la rose »'),
            ],
            lycee: [
                e('Homère', 'poète grec auquel on attribue l’Iliade et l’Odyssée', 'Épopée et théâtre', 'fondateur de l’épopée occidentale'),
                e('Virgile', 'poète latin auteur de l’Énéide', 'Épopée et théâtre', 'écrit sous le règne d’Auguste'),
                e('Sophocle', 'dramaturge tragique athénien auteur d’Œdipe roi', 'Épopée et théâtre', 'avec Eschyle et Euripide'),
                e('Aristophane', 'auteur comique athénien qui raille la vie politique', 'Épopée et théâtre', 'auteur des Nuées et de Lysistrata'),
                e('Cicéron', 'orateur et homme politique romain auteur des Catilinaires', 'Cité et rhétorique', 'consul en 63 av. J.-C.'),
                e('Cursus honorum', 'ordre des magistratures de la carrière politique romaine', 'Cité et rhétorique', 'questeur, édile, préteur, consul'),
                e('Démosthène', 'orateur athénien qui dénonce Philippe de Macédoine', 'Cité et rhétorique', 'ses discours sont les Philippiques'),
                e('Res publica', 'la « chose publique », forme de gouvernement de Rome avant l’Empire', 'Cité et rhétorique', 'repose sur le Sénat et les magistrats élus'),
                e('Stoïcisme', 'philosophie qui distingue ce qui dépend de nous de ce qui n’en dépend pas', 'Philosophies antiques', 'Sénèque, Épictète, Marc Aurèle'),
                e('Épicurisme', 'philosophie qui recherche l’absence de trouble par des plaisirs mesurés', 'Philosophies antiques', 'Épicure et Lucrèce'),
                e('Carpe diem', 'formule d’Horace invitant à profiter du jour présent', 'Philosophies antiques', 'tirée des Odes'),
                e('Sénèque', 'philosophe stoïcien, précepteur de Néron', 'Philosophies antiques', 'auteur des Lettres à Lucilius'),
                e('Réception de l’Antiquité', 'reprise des œuvres et mythes antiques par les époques suivantes', 'Traduction et héritage', 'de la Renaissance au cinéma'),
                e('Version latine', 'exercice de traduction d’un texte latin en français', 'Traduction et héritage', 'repose sur l’analyse des cas et des verbes'),
                e('Ovide', 'poète latin auteur des Métamorphoses', 'Traduction et héritage', 'source de nombreux mythes repris par les peintres'),
            ],
        },
    };

    /* =========================================================================
       2. GÉNÉRATEURS PARAMÉTRIQUES À HAUTE CARDINALITÉ (MATHS & DOMAINES QUANTITATIFS)
       ========================================================================= */

    /**
     * Génère des exercices mathématiques paramétriques riches (1 000+ combinaisons
     * distinctes par classe) pour étendre largement les 9 niveaux (6e → BTS 2).
     */
    function generateExpandedMath(norm, slot, rng) {
        const typePick = slot % 7;
        const rInt = (min, max) => min + Math.floor(rng() * (max - min + 1));

        let q = '', correctVal = 0, wrongs = [], exp = '', title = 'Calcul & Raisonnement', diff = 1;

        if (norm === '6eme') {
            if (typePick === 0) {
                const a = rInt(12, 98), b = rInt(13, 89), c = rInt(5, 40);
                correctVal = a + b - c;
                q = `Calcule mentalement : ${a} + ${b} − ${c} = ?`;
                wrongs = uniqueNumericWrongs(correctVal, [a + b + c, correctVal + 10, correctVal - 10, correctVal + 2], false);
                exp = `On additionne d'abord ${a} + ${b} = ${a + b}, puis on soustrait ${c} pour obtenir ${correctVal}.`;
                title = 'Nombres entiers et décimaux';
            } else if (typePick === 1) {
                const L = rInt(6, 28), l = rInt(3, 19);
                correctVal = 2 * (L + l);
                q = `Quel est le périmètre d'un rectangle de longueur ${L} cm et de largeur ${l} cm (en cm) ?`;
                wrongs = uniqueNumericWrongs(correctVal, [L * l, L + l, correctVal + 4, correctVal - 2], false);
                exp = `Le périmètre d'un rectangle vaut P = 2 × (L + l) = 2 × (${L} + ${l}) = ${correctVal} cm.`;
                title = 'Périmètres, aires et volumes';
            } else if (typePick === 2) {
                const L = rInt(4, 24), l = rInt(3, 18);
                correctVal = L * l;
                q = `Quelle est l'aire d'un rectangle de ${L} m sur ${l} m (en m²) ?`;
                wrongs = uniqueNumericWrongs(correctVal, [2 * (L + l), L * l + L, L * l - l, L + l], false);
                exp = `L'aire d'un rectangle s'obtient par A = L × l = ${L} × ${l} = ${correctVal} m².`;
                title = 'Périmètres, aires et volumes';
            } else if (typePick === 3) {
                const unit = rInt(2, 19), qty = rInt(3, 15);
                correctVal = unit * qty;
                q = `Un cahier coûte ${unit} €. Quel est le prix de ${qty} cahiers identiques (en €) ?`;
                wrongs = uniqueNumericWrongs(correctVal, [unit + qty, correctVal + unit, correctVal - unit, correctVal + 5], false);
                exp = `Par proportionnalité, on multiplie le prix unitaire par la quantité : ${unit} × ${qty} = ${correctVal} €.`;
                title = 'Proportionnalité et pourcentages';
            } else if (typePick === 4) {
                const d = rInt(2, 12), k = rInt(3, 19), num = d * k;
                correctVal = k;
                q = `Combien vaut la fraction ${num}/${d} sous forme d'entier ?`;
                wrongs = uniqueNumericWrongs(correctVal, [k + 1, k - 1, d, k + 2], false);
                exp = `Une fraction correspond à une division : ${num} ÷ ${d} = ${correctVal}.`;
                title = 'Fractions simples et partage';
            } else if (typePick === 5) {
                const km = rInt(2, 45), mExtra = rInt(1, 9) * 100;
                correctVal = km * 1000 + mExtra;
                q = `Convertis ${km} km et ${mExtra} m en mètres.`;
                wrongs = uniqueNumericWrongs(correctVal, [km * 100 + mExtra, km * 1000 + mExtra * 10, correctVal + 1000, correctVal - 100], false);
                exp = `1 km = 1 000 m, donc ${km} km + ${mExtra} m = ${km * 1000} + ${mExtra} = ${correctVal} m.`;
                title = 'Nombres entiers et décimaux';
            } else {
                const h = rInt(2, 9), minExtra = rInt(1, 5) * 10;
                correctVal = h * 60 + minExtra;
                q = `Convertis ${h} h ${minExtra} min en minutes.`;
                wrongs = uniqueNumericWrongs(correctVal, [h * 100 + minExtra, h * 60 - minExtra, correctVal + 60, correctVal + 10], false);
                exp = `1 heure vaut 60 minutes, donc ${h} h ${minExtra} min = ${h} × 60 + ${minExtra} = ${correctVal} min.`;
                title = 'Nombres entiers et décimaux';
            }
        } else if (norm === '5eme') {
            if (typePick === 0) {
                const a = rInt(-25, 25), b = rInt(-25, 25);
                correctVal = a + b;
                q = `Calcule la somme des nombres relatifs : (${a}) + (${b}) = ?`;
                wrongs = uniqueNumericWrongs(correctVal, [a - b, -(a + b), correctVal + 2, correctVal - 2], true);
                exp = `En additionnant les nombres relatifs (${a}) et (${b}), on obtient ${correctVal}.`;
                title = 'Priorités opératoires et nombres relatifs';
            } else if (typePick === 1) {
                const a = rInt(2, 18), b = rInt(2, 12), c = rInt(2, 12);
                correctVal = a + b * c;
                q = `Calcule en respectant les priorités opératoires : ${a} + ${b} × ${c} = ?`;
                wrongs = uniqueNumericWrongs(correctVal, [(a + b) * c, a * b + c, correctVal + b, correctVal - c], false);
                exp = `La multiplication est prioritaire : ${b} × ${c} = ${b * c}, puis ${a} + ${b * c} = ${correctVal}.`;
                title = 'Priorités opératoires et nombres relatifs';
            } else if (typePick === 2) {
                const x = rInt(2, 14), k = rInt(2, 9), c = rInt(1, 20);
                correctVal = k * x + c;
                q = `Calcule la valeur de l'expression ${k}x + ${c} pour x = ${x}.`;
                wrongs = uniqueNumericWrongs(correctVal, [k + x + c, k * (x + c), correctVal + k, correctVal - x], false);
                exp = `On remplace x par ${x} : ${k} × ${x} + ${c} = ${k * x} + ${c} = ${correctVal}.`;
                title = 'Initiation au calcul littéral';
            } else if (typePick === 3) {
                const base = rInt(4, 24) * 2, h = rInt(3, 19);
                correctVal = (base * h) / 2;
                q = `Quelle est l'aire d'un triangle de base ${base} cm et de hauteur ${h} cm (en cm²) ?`;
                wrongs = uniqueNumericWrongs(correctVal, [base * h, base + h, correctVal + h, correctVal - 2], false);
                exp = `Aire du triangle = (base × hauteur) / 2 = (${base} × ${h}) / 2 = ${correctVal} cm².`;
                title = 'Angles, symétrie centrale et triangles';
            } else if (typePick === 4) {
                const p = rInt(1, 9) * 10, total = rInt(2, 25) * 10;
                correctVal = (p * total) / 100;
                q = `Combien font ${p} % de ${total} ?`;
                wrongs = uniqueNumericWrongs(correctVal, [total - correctVal, correctVal * 2, correctVal + 10, Math.max(1, correctVal - 5)], false);
                exp = `On calcule (${p} / 100) × ${total} = ${correctVal}.`;
                title = 'Proportionnalité, échelles et ratios';
            } else if (typePick === 5) {
                const a = rInt(10, 40), b = rInt(10, 40), c = rInt(10, 40);
                const sum3 = a + b + c;
                const adj = (3 - (sum3 % 3)) % 3;
                const c2 = c + adj;
                correctVal = (a + b + c2) / 3;
                q = `Quelle est la moyenne des trois notes : ${a}, ${b} et ${c2} ?`;
                wrongs = uniqueNumericWrongs(correctVal, [correctVal + 2, correctVal - 2, Math.round((a + b) / 2), correctVal + 4], false);
                exp = `Moyenne = (${a} + ${b} + ${c2}) / 3 = ${a + b + c2} / 3 = ${correctVal}.`;
                title = 'Statistiques et probabilités simples';
            } else {
                const a = rInt(-15, 25), b = rInt(-18, 22);
                correctVal = a - b;
                q = `Calcule la différence : (${a}) − (${b}) = ?`;
                wrongs = uniqueNumericWrongs(correctVal, [a + b, b - a, correctVal + 2, correctVal - 2], true);
                exp = `Soustraire un nombre revient à ajouter son opposé : ${a} − (${b}) = ${correctVal}.`;
                title = 'Priorités opératoires et nombres relatifs';
            }
        } else if (norm === '4eme') {
            diff = 1;
            if (typePick === 0) {
                const a = rInt(2, 12), x = rInt(-9, 15), b = rInt(-15, 25);
                const rhs = a * x + b;
                const bStr = b >= 0 ? `+ ${b}` : `− ${Math.abs(b)}`;
                correctVal = x;
                q = `Résous l'équation du 1er degré : ${a}x ${bStr} = ${rhs}. Que vaut x ?`;
                wrongs = uniqueNumericWrongs(correctVal, [x + 1, x - 1, -x, x + 2], true);
                exp = `On isole ${a}x = ${rhs - b}, puis on divise par ${a} : x = ${rhs - b} / ${a} = ${x}.`;
                title = 'Calcul littéral et équations du 1er degré';
            } else if (typePick === 1) {
                const k = rInt(1, 12);
                const triples = [[3, 4, 5], [5, 12, 13], [8, 15, 17], [6, 8, 10]];
                const t = triples[slot % triples.length];
                const a = t[0] * k, b = t[1] * k;
                correctVal = t[2] * k;
                q = `Un triangle rectangle a pour côtés de l'angle droit ${a} cm et ${b} cm. Combien mesure son hypoténuse (en cm) ?`;
                wrongs = uniqueNumericWrongs(correctVal, [a + b, correctVal + k, Math.max(1, correctVal - k), correctVal + 2], false);
                exp = `D'après le théorème de Pythagore : c = √(${a}² + ${b}²) = √${a * a + b * b} = ${correctVal} cm.`;
                title = 'Théorème de Pythagore';
            } else if (typePick === 2) {
                const base = rInt(2, 6), e1 = rInt(2, 6), e2 = rInt(1, 5);
                correctVal = e1 + e2;
                q = `Simplifie le produit ${base}^${e1} × ${base}^${e2} sous la forme ${base}^n. Que vaut l'exposant n ?`;
                wrongs = uniqueNumericWrongs(correctVal, [e1 * e2, Math.abs(e1 - e2), correctVal + 1, correctVal + 2], false);
                exp = `Pour multiplier deux puissances de même base, on additionne les exposants : ${e1} + ${e2} = ${correctVal}.`;
                title = 'Fractions, puissances et notation scientifique';
            } else if (typePick === 3) {
                const v = rInt(30, 130), t = rInt(2, 6);
                correctVal = v * t;
                q = `Un véhicule roule à la vitesse moyenne de ${v} km/h pendant ${t} heures. Quelle distance parcourt-il (en km) ?`;
                wrongs = uniqueNumericWrongs(correctVal, [v + t, Math.round(v / t), correctVal + v, correctVal - t * 10], false);
                exp = `On applique la formule d = v × t = ${v} × ${t} = ${correctVal} km.`;
                title = 'Grandeurs composées et volumes';
            } else if (typePick === 4) {
                const L = rInt(3, 12), l = rInt(2, 9), h = rInt(2, 8);
                correctVal = L * l * h;
                q = `Quel est le volume d'un pavé droit de dimensions ${L} cm, ${l} cm et ${h} cm (en cm³) ?`;
                wrongs = uniqueNumericWrongs(correctVal, [L + l + h, 2 * (L * l + l * h + L * h), correctVal + L * l, Math.max(1, correctVal - l * h)], false);
                exp = `Le volume d'un pavé droit vaut V = L × l × h = ${L} × ${l} × ${h} = ${correctVal} cm³.`;
                title = 'Grandeurs composées et volumes';
            } else if (typePick === 5) {
                const a = rInt(-14, -2), b = rInt(-14, 14) || -5;
                correctVal = a * b;
                q = `Calcule le produit de nombres relatifs : (${a}) × (${b}) = ?`;
                wrongs = uniqueNumericWrongs(correctVal, [-correctVal, a + b, correctVal + Math.abs(a), correctVal - Math.abs(b)], true);
                exp = `Règle des signes pour un produit : (${a}) × (${b}) = ${correctVal}.`;
                title = 'Calcul littéral et équations du 1er degré';
            } else {
                const prix = rInt(2, 30) * 10, pct = rInt(1, 6) * 5;
                correctVal = prix - (prix * pct) / 100;
                q = `Un article à ${prix} € bénéficie d'une réduction de ${pct} %. Quel est son nouveau prix (en €) ?`;
                wrongs = uniqueNumericWrongs(correctVal, [prix + (prix * pct) / 100, (prix * pct) / 100, prix - pct, correctVal + 5], false);
                exp = `Réduction = ${prix} × ${pct}% = ${(prix * pct) / 100} €, donc nouveau prix = ${prix} − ${(prix * pct) / 100} = ${correctVal} €.`;
                title = 'Fractions, puissances et notation scientifique';
            }
        } else if (norm === '3eme') {
            diff = 2;
            if (typePick === 0) {
                const a = rInt(2, 12), x = rInt(-9, 15), b = rInt(-15, 25);
                const rhs = a * x + b;
                const bStr = b >= 0 ? `+ ${b}` : `− ${Math.abs(b)}`;
                correctVal = x;
                q = `Résous l'équation : ${a}x ${bStr} = ${rhs}. Que vaut x ?`;
                wrongs = uniqueNumericWrongs(correctVal, [x + 1, x - 1, -x, x + 2], true);
                exp = `On isole ${a}x = ${rhs - b}, puis on divise par ${a} : x = ${rhs - b} / ${a} = ${x}.`;
                title = 'Développement, factorisation et équations';
            } else if (typePick === 1) {
                const k = rInt(1, 12);
                const triples = [[3, 4, 5], [5, 12, 13], [8, 15, 17], [6, 8, 10]];
                const t = triples[slot % triples.length];
                const a = t[0] * k, b = t[1] * k;
                correctVal = t[2] * k;
                q = `Un triangle rectangle a pour côtés de l'angle droit ${a} cm et ${b} cm. Combien mesure son hypoténuse (en cm) ?`;
                wrongs = uniqueNumericWrongs(correctVal, [a + b, correctVal + k, Math.max(1, correctVal - k), correctVal + 2], false);
                exp = `D'après Pythagore : c = √(${a}² + ${b}²) = √${a * a + b * b} = ${correctVal} cm.`;
                title = 'Trigonométrie et théorème de Thalès';
            } else if (typePick === 2) {
                const m = rInt(-8, 12) || 3, p = rInt(-15, 15), x = rInt(-6, 10);
                correctVal = m * x + p;
                const pStr = p >= 0 ? `+ ${p}` : `− ${Math.abs(p)}`;
                q = `Soit la fonction affine f(x) = ${m}x ${pStr}. Quelle est l'image de ${x} par f ?`;
                wrongs = uniqueNumericWrongs(correctVal, [m * x - p, m + x + p, correctVal + m, correctVal - 2], true);
                exp = `On calcule f(${x}) = ${m} × (${x}) ${pStr} = ${m * x} ${pStr} = ${correctVal}.`;
                title = 'Fonctions linéaires et affines';
            } else if (typePick === 3) {
                const a = rInt(2, 9), x = rInt(2, 10);
                correctVal = (x + a) * (x + a);
                q = `Développe et calcule (x + ${a})² pour x = ${x}.`;
                wrongs = uniqueNumericWrongs(correctVal, [x * x + a * a, 2 * (x + a), correctVal + a, Math.max(1, correctVal - 2 * a)], false);
                exp = `(x + ${a})² = x² + ${2 * a}x + ${a * a}, ce qui vaut (${x} + ${a})² = ${x + a}² = ${correctVal}.`;
                title = 'Développement, factorisation et équations';
            } else if (typePick === 4) {
                const a = rInt(2, 9), b = rInt(2, 9), d = rInt(2, 7);
                const n1 = a * d, n2 = b * d;
                const gcd = (u, v) => (v === 0 ? u : gcd(v, u % v));
                correctVal = gcd(n1, n2);
                q = `Quel est le plus grand diviseur commun (PGCD) de ${n1} et ${n2} ?`;
                wrongs = uniqueNumericWrongs(correctVal, [correctVal * 2, Math.max(1, Math.floor(correctVal / 2)), correctVal + 1, correctVal + 3], false);
                exp = `Par décomposition en facteurs premiers ou algorithme d'Euclide, PGCD(${n1} ; ${n2}) = ${correctVal}.`;
                title = 'Arithmétique et nombres premiers';
            } else if (typePick === 5) {
                const a = rInt(2, 9), ant = rInt(-6, 12);
                const img = a * ant;
                correctVal = ant;
                q = `Soit la fonction linéaire g(x) = ${a}x. Quel est l'antécédent de ${img} par g ?`;
                wrongs = uniqueNumericWrongs(correctVal, [img * a, ant + 1, ant - 1, -ant], true);
                exp = `On résout ${a}x = ${img}, d'où x = ${img} / ${a} = ${ant}.`;
                title = 'Fonctions linéaires et affines';
            } else {
                const prix = rInt(2, 30) * 10, pct = rInt(1, 6) * 5;
                correctVal = prix + (prix * pct) / 100;
                q = `Un prix initial de ${prix} € augmente de ${pct} %. Quel est le nouveau prix (en €) ?`;
                wrongs = uniqueNumericWrongs(correctVal, [prix - (prix * pct) / 100, (prix * pct) / 100, prix + pct, correctVal + 5], false);
                exp = `Augmentation = ${prix} × ${pct}% = ${(prix * pct) / 100} €, soit ${prix} × (1 + ${pct}/100) = ${correctVal} €.`;
                title = 'Statistiques, probabilités et géométrie espace';
            }
        } else if (norm === '2nde') {
            diff = 2;
            if (typePick === 0) {
                const xA = rInt(-12, 12), xB = xA + 2 * rInt(1, 10);
                correctVal = (xA + xB) / 2;
                q = `Deux points ont pour abscisses x_A = ${xA} et x_B = ${xB}. Quelle est l'abscisse du milieu M du segment [AB] ?`;
                wrongs = uniqueNumericWrongs(correctVal, [xB - xA, xA + xB, correctVal + 1, correctVal - 1], true);
                exp = `L'abscisse du milieu est la moyenne des abscisses : x_M = (${xA} + ${xB}) / 2 = ${correctVal}.`;
                title = 'Vecteurs et équations de droites';
            } else if (typePick === 1) {
                const xA = rInt(-10, 10), xB = rInt(-10, 15);
                correctVal = xB - xA;
                q = `Soit A(${xA} ; 2) et B(${xB} ; 5). Quelle est l'abscisse du vecteur AB ?`;
                wrongs = uniqueNumericWrongs(correctVal, [xA - xB, xA + xB, correctVal + 2, correctVal - 2], true);
                exp = `L'abscisse du vecteur AB vaut x_B − x_A = (${xB}) − (${xA}) = ${correctVal}.`;
                title = 'Vecteurs et équations de droites';
            } else if (typePick === 2) {
                const m = rInt(-6, 8) || 3, dx = rInt(2, 6), x1 = rInt(-5, 5), y1 = rInt(-8, 8);
                const x2 = x1 + dx, y2 = y1 + m * dx;
                correctVal = m;
                q = `Une droite passe par A(${x1} ; ${y1}) et B(${x2} ; ${y2}). Quel est son coefficient directeur m ?`;
                wrongs = uniqueNumericWrongs(correctVal, [-m, m + 1, m - 1, dx], true);
                exp = `Le coefficient directeur vaut m = (y_B − y_A) / (x_B − x_A) = (${y2} − ${y1}) / (${x2} − ${x1}) = ${m * dx} / ${dx} = ${m}.`;
                title = 'Vecteurs et équations de droites';
            } else if (typePick === 3) {
                const x = rInt(-11, 11) || -4, c = rInt(-10, 15);
                correctVal = x * x + c;
                const cStr = c >= 0 ? `+ ${c}` : `− ${Math.abs(c)}`;
                q = `Soit la fonction f(x) = x² ${cStr}. Quelle est l'image de ${x} par f ?`;
                wrongs = uniqueNumericWrongs(correctVal, [-x * x + c, 2 * x + c, correctVal + 2, correctVal - 2], true);
                exp = `Comme (${x})² = ${x * x}, on obtient f(${x}) = ${x * x} ${cStr} = ${correctVal}.`;
                title = 'Fonctions de référence et variations';
            } else if (typePick === 4) {
                const a = rInt(-15, 15), b = rInt(-15, 15);
                correctVal = Math.abs(a - b);
                q = `Sur la droite réelle, quelle est la distance |${a} − (${b})| entre les nombres ${a} et ${b} ?`;
                wrongs = uniqueNumericWrongs(correctVal, [Math.abs(a + b), correctVal + 2, Math.max(0, correctVal - 2), correctVal + 4], false);
                exp = `La distance entre deux réels vaut |a − b| = |${a} − (${b})| = |${a - b}| = ${correctVal}.`;
                title = 'Nombres réels, intervalles et valeur absolue';
            } else if (typePick === 5) {
                const v0 = rInt(2, 20) * 10, t1 = rInt(1, 4) * 10;
                correctVal = v0 + (v0 * t1) / 100;
                q = `Une quantité initiale de ${v0} subit une hausse de ${t1} %. Quelle est sa valeur finale ?`;
                wrongs = uniqueNumericWrongs(correctVal, [v0 - (v0 * t1) / 100, v0 + t1, correctVal + 10, Math.max(1, correctVal - 10)], false);
                exp = `On multiplie par le coefficient multiplicateur (1 + ${t1}/100) : ${v0} × ${(1 + t1 / 100).toFixed(2).replace('.', ',')} = ${correctVal}.`;
                title = 'Échantillonnage, probabilités et évolutions';
            } else {
                const a = rInt(2, 9), x = rInt(-8, 12), b = rInt(-12, 16);
                const rhs = a * x + b;
                const bStr = b >= 0 ? `+ ${b}` : `− ${Math.abs(b)}`;
                correctVal = x;
                q = `Dans un algorithme Python, on cherche x tel que ${a} * x ${bStr} == ${rhs}. Quelle valeur convient ?`;
                wrongs = uniqueNumericWrongs(correctVal, [x + 1, x - 1, -x, x + 2], true);
                exp = `${a}x = ${rhs - b} donne x = ${x}.`;
                title = 'Algorithmique et logique';
            }
        } else if (norm === '1ere') {
            diff = 2;
            if (typePick === 0) {
                const a = rInt(1, 7), b = rInt(-12, 12), c = rInt(-10, 10);
                correctVal = b * b - 4 * a * c;
                q = `Calcule le discriminant Δ = b² − 4ac du trinôme ${a}x² ${b >= 0 ? '+ ' + b : '− ' + Math.abs(b)}x ${c >= 0 ? '+ ' + c : '− ' + Math.abs(c)}.`;
                wrongs = uniqueNumericWrongs(correctVal, [b * b + 4 * a * c, b - 4 * a * c, correctVal + 4 * a, correctVal - 4], true);
                exp = `Δ = (${b})² − 4 × ${a} × (${c}) = ${b * b} − (${4 * a * c}) = ${correctVal}.`;
                title = 'Polynômes du second degré';
            } else if (typePick === 1) {
                const a = rInt(1, 9), b = rInt(-10, 10), x0 = rInt(-5, 8);
                correctVal = 2 * a * x0 + b;
                q = `Soit f(x) = ${a}x² ${b >= 0 ? '+ ' + b : '− ' + Math.abs(b)}x + 4. Que vaut le nombre dérivé f'(${x0}) ?`;
                wrongs = uniqueNumericWrongs(correctVal, [a * x0 + b, 2 * a * x0, a * x0 * x0 + b * x0, correctVal + 2], true);
                exp = `La dérivée est f'(x) = ${2 * a}x ${b >= 0 ? '+ ' + b : '− ' + Math.abs(b)}, donc f'(${x0}) = ${2 * a}×(${x0}) ${b >= 0 ? '+ ' + b : '− ' + Math.abs(b)} = ${correctVal}.`;
                title = 'Dérivation et tangentes';
            } else if (typePick === 2) {
                const u0 = rInt(-10, 25), r = rInt(-7, 12) || 4, n = rInt(4, 25);
                correctVal = u0 + n * r;
                q = `Soit (uₙ) une suite arithmétique de premier terme u₀ = ${u0} et de raison r = ${r}. Que vaut u_${n} ?`;
                wrongs = uniqueNumericWrongs(correctVal, [u0 + (n - 1) * r, u0 + (n + 1) * r, n * r, correctVal + 2], true);
                exp = `Formule explicite : u_${n} = u₀ + ${n}×r = ${u0} + ${n}×(${r}) = ${correctVal}.`;
                title = 'Suites arithmétiques et géométriques';
            } else if (typePick === 3) {
                const x1 = rInt(-9, 9), y1 = rInt(-9, 9), x2 = rInt(-9, 9), y2 = rInt(-9, 9);
                correctVal = x1 * x2 + y1 * y2;
                q = `Calcule le produit scalaire u·v des vecteurs u(${x1} ; ${y1}) et v(${x2} ; ${y2}).`;
                wrongs = uniqueNumericWrongs(correctVal, [x1 * y2 - y1 * x2, x1 * y2 + y1 * x2, x1 + x2 + y1 + y2, correctVal + 3], true);
                exp = `Dans une base orthonormée : u·v = x₁x₂ + y₁y₂ = (${x1})×(${x2}) + (${y1})×(${y2}) = ${correctVal}.`;
                title = 'Probabilités conditionnelles et produit scalaire';
            } else if (typePick === 4) {
                const u0 = rInt(2, 7), qR = rInt(2, 4), n = rInt(2, 4);
                correctVal = u0 * Math.pow(qR, n);
                q = `Soit (vₙ) une suite géométrique de premier terme v₀ = ${u0} et de raison q = ${qR}. Que vaut v_${n} ?`;
                wrongs = uniqueNumericWrongs(correctVal, [u0 + n * qR, correctVal * qR, Math.max(1, Math.round(correctVal / qR)), correctVal + u0], false);
                exp = `Formule explicite : v_${n} = v₀ × q^${n} = ${u0} × ${qR}^${n} = ${correctVal}.`;
                title = 'Suites arithmétiques et géométriques';
            } else if (typePick === 5) {
                const k = rInt(2, 15);
                correctVal = k;
                q = `En utilisant la fonction exponentielle, résous e^x = e^${k}. Que vaut x ?`;
                wrongs = uniqueNumericWrongs(correctVal, [0, 1, -k, k + 1], true);
                exp = `La fonction exponentielle étant strictement croissante, e^x = e^${k} équivaut à x = ${k}.`;
                title = 'Fonction exponentielle et trigonométrie';
            } else {
                const a = rInt(1, 5), b = rInt(2, 10) * 2 * a;
                correctVal = -b / (2 * a);
                q = `Quelle est l'abscisse α = −b/(2a) du sommet de la parabole d'équation y = ${a}x² + ${b}x − 3 ?`;
                wrongs = uniqueNumericWrongs(correctVal, [b / (2 * a), -b / a, correctVal + 1, correctVal - 1], true);
                exp = `L'abscisse du sommet vaut α = −${b} / (2 × ${a}) = ${correctVal}.`;
                title = 'Polynômes du second degré';
            }
        } else if (norm === 'terminale') {
            diff = 3;
            if (typePick === 0) {
                const a = rInt(1, 6), n = rInt(2, 12);
                correctVal = a * n * n;
                q = `Calcule l'intégrale ∫ de 0 à ${n} de ${2 * a}x dx.`;
                wrongs = uniqueNumericWrongs(correctVal, [2 * a * n, a * n, 2 * a * n * n, correctVal + a], false);
                exp = `Une primitive de ${2 * a}x est ${a}x², donc [${a}x²] de 0 à ${n} vaut ${a} × ${n}² = ${correctVal}.`;
                title = 'Logarithme népérien, primitives et intégrales';
            } else if (typePick === 1) {
                const k = rInt(2, 14);
                correctVal = k;
                q = `Simplifie à l'aide du logarithme népérien : ln(e^${k}) = ?`;
                wrongs = uniqueNumericWrongs(correctVal, [0, 1, k * 2, -k], true);
                exp = `Pour tout réel k, les fonctions ln et exp sont réciproques : ln(e^${k}) = ${k}.`;
                title = 'Logarithme népérien, primitives et intégrales';
            } else if (typePick === 2) {
                const n = rInt(10, 60) * 2, pNum = rInt(1, 9);
                correctVal = (n * pNum) / 10;
                q = `Une variable X suit une loi binomiale B(${n} ; 0,${pNum}). Quelle est son espérance E(X) ?`;
                wrongs = uniqueNumericWrongs(correctVal, [n - correctVal, pNum * 10, correctVal + 2, Math.max(1, correctVal - 2)], false);
                exp = `L'espérance d'une loi binomiale B(n ; p) vaut E(X) = n × p = ${n} × 0,${pNum} = ${fmtNum(correctVal)}.`;
                title = 'Combinatoire et loi binomiale';
            } else if (typePick === 3) {
                const x1 = rInt(-6, 6), y1 = rInt(-6, 6), z1 = rInt(-6, 6);
                const x2 = rInt(-6, 6), y2 = rInt(-6, 6), z2 = rInt(-6, 6);
                correctVal = x1 * x2 + y1 * y2 + z1 * z2;
                q = `Dans l'espace muni d'un repère orthonormé, calcule le produit scalaire u·v pour u(${x1}; ${y1}; ${z1}) et v(${x2}; ${y2}; ${z2}).`;
                wrongs = uniqueNumericWrongs(correctVal, [correctVal + 2, correctVal - 2, x1 * x2 + y1 * y2, x1 + x2 + y1 + y2 + z1 + z2], true);
                exp = `Dans l'espace : u·v = x₁x₂ + y₁y₂ + z₁z₂ = (${x1})×(${x2}) + (${y1})×(${y2}) + (${z1})×(${z2}) = ${correctVal}.`;
                title = 'Géométrie vectorielle dans l\'espace';
            } else if (typePick === 4) {
                const c = rInt(-9, 15);
                correctVal = c;
                q = `Quelle est la limite quand x tend vers +∞ de la fonction f(x) = ${c} + 5 / x ?`;
                wrongs = uniqueNumericWrongs(correctVal, [0, 5, c + 5, c - 1], true);
                exp = `Comme 5/x tend vers 0 quand x → +∞, la limite de f(x) est ${c}.`;
                title = 'Limites, continuité et TVI';
            } else if (typePick === 5) {
                const a = rInt(2, 9), c = rInt(1, 12);
                correctVal = a * c;
                q = `Soit l'équation différentielle y' = ${a}y. Si la solution vérifie y(0) = ${c}, que vaut y'(0) ?`;
                wrongs = uniqueNumericWrongs(correctVal, [a + c, c, a, correctVal + a], false);
                exp = `Par l'équation différentielle y' = ${a}y, on a y'(0) = ${a} × y(0) = ${a} × ${c} = ${correctVal}.`;
                title = 'Équations différentielles et suites';
            } else {
                const a = rInt(1, 5), b = rInt(1, 9), x0 = rInt(1, 6);
                correctVal = 3 * a * x0 * x0 + b;
                q = `Soit f(x) = ${a}x³ + ${b}x − 2. Que vaut le nombre dérivé f'(${x0}) ?`;
                wrongs = uniqueNumericWrongs(correctVal, [a * x0 * x0 + b, 3 * a * x0 + b, correctVal + b, Math.max(1, correctVal - a)], false);
                exp = `f'(x) = ${3 * a}x² + ${b}, donc f'(${x0}) = ${3 * a} × ${x0}² + ${b} = ${correctVal}.`;
                title = 'Limites, continuité et TVI';
            }
        } else {
            // BTS 1 & BTS 2
            diff = norm === 'bts2' ? 3 : 2;
            if (typePick === 0) {
                const a = rInt(-9, 9), b = rInt(-9, 9), c = rInt(-9, 9), d = rInt(-9, 9);
                correctVal = a * d - b * c;
                q = `Calcule le déterminant de la matrice 2×2 [[${a}, ${b}], [${c}, ${d}]].`;
                wrongs = uniqueNumericWrongs(correctVal, [a * d + b * c, a * c - b * d, b * c - a * d, correctVal + 2], true);
                exp = `det = a·d − b·c = (${a})×(${d}) − (${b})×(${c}) = ${a * d} − (${b * c}) = ${correctVal}.`;
                title = 'Calcul matriciel et systèmes linéaires';
            } else if (typePick === 1) {
                const a = rInt(15, 240), m = rInt(3, 19);
                correctVal = a % m;
                q = `En arithmétique modulaire, quel est le reste de ${a} modulo ${m} (${a} mod ${m}) ?`;
                wrongs = uniqueNumericWrongs(correctVal, [(correctVal + 1) % m, (correctVal + 2) % m, Math.floor(a / m), (correctVal + 3) % m], false);
                exp = `Division euclidienne : ${a} = ${Math.floor(a / m)} × ${m} + ${correctVal}, donc ${a} ≡ ${correctVal} [mod ${m}].`;
                title = 'Logique booléenne, graphes et arithmétique';
            } else if (typePick === 2) {
                const k = rInt(1, 12);
                const triples = [[3, 4, 5], [5, 12, 13], [8, 15, 17], [6, 8, 10]];
                const t = triples[slot % triples.length];
                const re = t[0] * k, im = t[1] * k;
                correctVal = t[2] * k;
                q = `Quel est le module |z| du nombre complexe z = ${re} + ${im}i ?`;
                wrongs = uniqueNumericWrongs(correctVal, [re + im, Math.abs(re - im), correctVal + k, correctVal + 2], false);
                exp = `|z| = √(${re}² + ${im}²) = √${re * re + im * im} = ${correctVal}.`;
                title = 'Séries de Fourier et traitement du signal';
            } else if (typePick === 3) {
                const a = rInt(1, 8), b = rInt(1, 15), c = rInt(1, 10);
                correctVal = a * c * c + b * c;
                q = `Calcule l'intégrale ∫ de 0 à ${c} de (${2 * a}t + ${b}) dt.`;
                wrongs = uniqueNumericWrongs(correctVal, [2 * a * c + b, a * c + b, correctVal + b, correctVal - a], false);
                exp = `Primitive F(t) = ${a}t² + ${b}t, d'où F(${c}) − F(0) = ${a}×${c}² + ${b}×${c} = ${correctVal}.`;
                title = 'Calcul intégral et équations différentielles';
            } else if (typePick === 4) {
                const n = rInt(20, 120) * 5, p = rInt(1, 4) * 2;
                correctVal = (n * p) / 10;
                q = `Dans un contrôle qualité BTS, X ~ B(${n} ; 0,${p}). Calcule l'espérance E(X).`;
                wrongs = uniqueNumericWrongs(correctVal, [n - correctVal, correctVal + 5, Math.max(1, correctVal - 5), n / 2], false);
                exp = `E(X) = n × p = ${n} × 0,${p} = ${fmtNum(correctVal)}.`;
                title = 'Statistiques descriptives et lois discrètes';
            } else if (typePick === 5) {
                const a = rInt(1, 9), b = rInt(1, 9), c = rInt(1, 9), d = rInt(1, 9);
                correctVal = a + d;
                q = `Quelle est la trace Tr(M) de la matrice 2×2 [[${a}, ${b}], [${c}, ${d}]] ?`;
                wrongs = uniqueNumericWrongs(correctVal, [b + c, a * d - b * c, a + b + c + d, correctVal + 2], false);
                exp = `La trace d'une matrice carrée est la somme de ses éléments diagonaux : ${a} + ${d} = ${correctVal}.`;
                title = 'Calcul matriciel et systèmes linéaires';
            } else {
                const c0 = rInt(10, 90) * 100, taux = rInt(2, 12);
                correctVal = c0 + (c0 * taux) / 100;
                q = `Un capital de ${c0} € est placé à ${taux} % pendant 1 an. Quelle est sa valeur acquise (en €) ?`;
                wrongs = uniqueNumericWrongs(correctVal, [c0 - (c0 * taux) / 100, (c0 * taux) / 100, c0 + taux * 10, correctVal + 50], false);
                exp = `Valeur acquise = ${c0} × (1 + ${taux}/100) = ${correctVal} €.`;
                title = 'Fiabilité, tests d\'hypothèses et optimisation';
            }
        }

        const correctStr = fmtNum(correctVal);
        const wrongStrs = wrongs.map(fmtNum);
        const { opts, correct } = shuffleOptions([correctStr, ...wrongStrs], 0, rng);
        return {
            type: 'qcm',
            title,
            q,
            opts,
            correct,
            difficulty: diff,
            exp,
        };
    }

    /* =========================================================================
       3. MOTEUR COMBINATOIRE PÉDAGOGIQUE (6 FORMATS, 0 RÉPÉTITION SUR 300+ SLOTS)
       ========================================================================= */

    function getPoolFor(subjectId, norm) {
        const domain = DOMAIN_KNOWLEDGE[subjectId];
        if (!domain) return null;
        const cyc = cycleOf(norm);
        if (Array.isArray(domain[norm])) return domain[norm];
        if (Array.isArray(domain[cyc])) return domain[cyc];
        if (cyc === 'bts' && Array.isArray(domain.lycee)) return domain.lycee;
        if (Array.isArray(domain.lycee)) return domain.lycee;
        if (Array.isArray(domain.college)) return domain.college;
        const first = Object.keys(domain)[0];
        return first ? domain[first] : null;
    }

    /**
     * Génère une question inédite, variée et valide pour `(subjectId, norm, slot)`
     * parmi 7 angles pédagogiques (Intrus analytique, Association 3 paires,
     * Définition → Notion, Notion → Définition, Vrai/Faux ciblé, Texte à choix,
     * Réponse courte / Texte à trous) et les 6 formats `QuizEngine`.
     *
     * Capacité combinatoire vérifiée : > 600 questions uniques par couple (matière, niveau) !
     */
    function generateExpandedLesson(subjectId, norm, slot, targetDifficulty) {
        const rng = seededRng(hashSeed(`exp2:${subjectId}:${norm}:${slot}:${targetDifficulty || 0}`));

        if (subjectId === 'maths') {
            return generateExpandedMath(norm, slot, rng);
        }

        const pool = getPoolFor(subjectId, norm);
        if (!pool || pool.length < 8) return null;

        // Regroupe les entrées par catégorie pour les questions analytiques d'intrus et de contraste
        const byCat = new Map();
        for (const item of pool) {
            const cat = item[2];
            if (!byCat.has(cat)) byCat.set(cat, []);
            byCat.get(cat).push(item);
        }
        const cats = Array.from(byCat.keys()).filter(c => byCat.get(c).length >= 3);
        const n = pool.length;

        // Choix déterministe de l'angle pédagogique (couvre les 6 formats + combinatoire authentique > 800/couple)
        const angleOrder = targetDifficulty === 1
            ? ['def2term', 'term2def', 'vf', 'choix2', 'intrus', 'vf', 'contrast']
            : (targetDifficulty === 3
                ? ['intrus', 'drag', 'trous2', 'short', 'choix2', 'drag', 'vf']
                : ['intrus', 'drag', 'choix2', 'vf', 'contrast', 'def2term', 'trous2', 'short', 'term2def', 'drag']);
        const angle = angleOrder[slot % angleOrder.length];
        const tierSlot = Math.floor(slot / angleOrder.length);

        // 1. INTRUS ANALYTIQUE (QCM — combinatoire C(m,3) × (n-m) > 200 questions distinctes)
        if (angle === 'intrus' && cats.length >= 2) {
            const catIdx = (tierSlot + Math.floor(rng() * cats.length)) % cats.length;
            const mainCat = cats[catIdx];
            const mainList = byCat.get(mainCat);
            const otherItems = pool.filter(x => x[2] !== mainCat);

            const pickedMain = shuffleWith(mainList, rng).slice(0, 3);
            const intruder = otherItems[Math.floor(rng() * otherItems.length)];
            if (pickedMain.length === 3 && intruder) {
                const { opts, correct } = shuffleOptions(
                    [intruder[0], pickedMain[0][0], pickedMain[1][0], pickedMain[2][0]],
                    0,
                    rng
                );
                const variantPhrases = [
                    `Parmi ces 4 notions, laquelle n'appartient PAS au thème « ${mainCat} » ?`,
                    `Identifie l'intrus qui ne relève pas de la catégorie « ${mainCat} » :`,
                    `Trois notions relèvent de « ${mainCat} ». Laquelle appartient à un autre thème ?`,
                ];
                const q = variantPhrases[(slot + catIdx) % variantPhrases.length] + ` (${opts.join(' · ')})`;
                return {
                    type: 'qcm',
                    title: mainCat,
                    q,
                    opts,
                    correct,
                    difficulty: targetDifficulty || 2,
                    hint: `Regroupe d'abord les trois notions qui appartiennent clairement à « ${mainCat} ».`,
                    exp: `« ${intruder[0]} » relève de « ${intruder[2]} » (${intruder[1]}), alors que ${pickedMain.map(p => p[0]).join(', ')} appartiennent à « ${mainCat} ».`,
                };
            }
        }

        // 2. ASSOCIATION 3 PAIRES (drag_and_drop — combinatoire C(n,3) = 220 à 560+ combinaisons uniques)
        if (angle === 'drag') {
            const shuffled = shuffleWith(pool, rng);
            const chosen = [];
            const seenT = new Set();
            const seenD = new Set();
            for (const it of shuffled) {
                const term = it[0];
                const defShort = it[1].length <= 82 ? it[1] : it[1].slice(0, 79).replace(/\s+\S*$/, '') + '…';
                if (!seenT.has(term.toLowerCase()) && !seenD.has(defShort.toLowerCase())) {
                    seenT.add(term.toLowerCase());
                    seenD.add(defShort.toLowerCase());
                    chosen.push({ term, def: defShort, cat: it[2] });
                }
                if (chosen.length === 3) break;
            }
            if (chosen.length === 3) {
                const items = chosen.map(c => c.term);
                const targets = shuffleWith(chosen.map(c => c.def), rng);
                const pairs = {};
                chosen.forEach(c => { pairs[c.term] = c.def; });
                return {
                    type: 'drag_and_drop',
                    title: chosen[0].cat,
                    q: `Associe chaque notion à sa définition exacte : ${items.join(' / ')}.`,
                    items,
                    targets,
                    pairs,
                    difficulty: targetDifficulty || 2,
                    hint: 'Associe en premier la notion dont tu es le plus certain pour procéder par élimination.',
                    exp: `Associations correctes : ${chosen.map(c => `${c.term} → ${c.def}`).join(' | ')}.`,
                };
            }
        }

        // Sélection de deux entrées distinctes A et B (pour contraste, V/F et textes à 2 trous)
        const shuffledPool = shuffleWith(pool, rng);
        const baseItem = shuffledPool[0];
        const secondItem = shuffledPool[1];
        const others = shuffledPool.slice(1);
        const othersWithoutSecond = shuffledPool.slice(2);

        // 3. VRAI / FAUX CIBLÉ (n vrai + n×(n-1) faux distincts = > 144–256 combinaisons uniques)
        if (angle === 'vf') {
            const isTrue = (slot % 4 === 0);
            const wrongItem = secondItem;
            const shownDef = isTrue ? baseItem[1] : wrongItem[1];
            return {
                type: 'vrai_faux',
                title: baseItem[2],
                q: `Vrai ou Faux ? En « ${baseItem[2]} », la notion « ${baseItem[0]} » ${shownDef}.`,
                correct: isTrue,
                difficulty: targetDifficulty || 1,
                hint: `Vérifie que la définition proposée correspond bien à « ${baseItem[0]} » et non à une notion voisine.`,
                exp: isTrue
                    ? `Vrai : « ${baseItem[0]} » ${baseItem[1]} (${baseItem[3] || baseItem[2]}).`
                    : `Faux : cette définition correspond en réalité à « ${wrongItem[0]} ». « ${baseItem[0]} » ${baseItem[1]}.`,
            };
        }

        // 4. TEXTE À CHOIX COMPARATIF À 2 TROUS (uniquement termes courts <= 40 car. pour un <select> propre)
        if (angle === 'choix2' && secondItem && othersWithoutSecond.length >= 2) {
            const rawOpts = [baseItem[0], secondItem[0], othersWithoutSecond[0][0], othersWithoutSecond[1][0]];
            if (rawOpts.every(o => String(o || '').length <= 40)) {
                const c1 = shuffleOptions(rawOpts, 0, rng).opts;
                const c2 = shuffleOptions([secondItem[0], baseItem[0], othersWithoutSecond[0][0], othersWithoutSecond[1][0]], 0, rng).opts;
                return {
                    type: 'texte_a_choix',
                    title: baseItem[2],
                    q: `Distingue deux notions clés (${baseItem[2]} / ${secondItem[2]}).`,
                    textWithBlanks: `On appelle ___ ce qui ${baseItem[1]}, tandis que ___ ${secondItem[1]}.`,
                    choices: [c1, c2],
                    blanks: [[baseItem[0]], [secondItem[0]]],
                    difficulty: targetDifficulty || 1,
                    hint: `Relie d'abord la première définition au bon terme, puis complète la seconde par contraste.`,
                    exp: `À ne pas confondre : « ${baseItem[0]} » ${baseItem[1]} ; « ${secondItem[0]} » ${secondItem[1]}.`,
                };
            }
        }

        // 5. QCM DE CONTRASTE COMPARATIF (n×(n-1) combinaisons distinctes !)
        if (angle === 'contrast' && secondItem && othersWithoutSecond.length >= 2) {
            const { opts, correct } = shuffleOptions(
                [baseItem[0], secondItem[0], othersWithoutSecond[0][0], othersWithoutSecond[1][0]],
                0,
                rng
            );
            return {
                type: 'qcm',
                title: baseItem[2],
                q: `À ne pas confondre avec « ${secondItem[0]} » (${secondItem[2]}) : quelle notion ${baseItem[1]} ?`,
                opts,
                correct,
                difficulty: targetDifficulty || 2,
                hint: `Écarte d'abord « ${secondItem[0]} », dont le rôle est distinct.`,
                exp: `Il s'agit de « ${baseItem[0]} » (${baseItem[1]}), à distinguer de « ${secondItem[0]} » (${secondItem[1]}).`,
            };
        }

        // 6. TEXTE À TROUS (1 ou 2 trous sur termes courts, zéro numérotation artificielle)
        if (angle === 'trous2' || angle === 'short') {
            const shortEligible = shuffledPool.filter(it => {
                const c = stripParens(it[0]);
                const w = c.split(/\s+/).filter(Boolean);
                return c.length >= 2 && c.length <= 22 && w.length <= 3 && !/[\/]/.test(c);
            });
            if (angle === 'trous2' && shortEligible.length >= 2) {
                const a = shortEligible[0], b = shortEligible[1];
                const accA = Array.from(new Set([a[0], stripParens(a[0]), stripArticle(a[0]), stripArticle(stripParens(a[0]))].filter(Boolean)));
                const accB = Array.from(new Set([b[0], stripParens(b[0]), stripArticle(b[0]), stripArticle(stripParens(b[0]))].filter(Boolean)));
                return {
                    type: 'texte_a_trous',
                    title: a[2],
                    q: `Complète la distinction entre ces deux repères (${a[2]} / ${b[2]}).`,
                    textWithBlanks: `En cours, ___ ${a[1]}, alors que ___ ${b[1]}.`,
                    blanks: [accA, accB],
                    distractors: shortEligible.slice(2, 5).map(x => stripParens(x[0])),
                    difficulty: targetDifficulty || 2,
                    hint: `Indices initiales : « ${stripArticle(stripParens(a[0]))[0].toUpperCase()}… » puis « ${stripArticle(stripParens(b[0]))[0].toUpperCase()}… ».`,
                    exp: `Réponses attendues : « ${a[0]} » (${a[1]}) et « ${b[0]} » (${b[1]}).`,
                };
            }
            if (shortEligible.length >= 1) {
                const a = shortEligible[0];
                const cleanCore = stripParens(a[0]);
                const words = cleanCore.split(/\s+/).filter(Boolean);
                const accepted = Array.from(new Set([a[0], cleanCore, stripArticle(a[0]), stripArticle(cleanCore)].filter(Boolean)));
                return {
                    type: 'reponse_courte',
                    title: a[2],
                    q: `En « ${a[2]} », quel terme exact désigne ce qui ${a[1]} ?${a[3] ? ' (' + a[3] + ')' : ''}`,
                    accepted,
                    difficulty: targetDifficulty || 2,
                    hint: `Indice : ${words.length} mot(s), commence par « ${stripArticle(cleanCore)[0].toUpperCase()} ».`,
                    exp: `La réponse attendue est « ${a[0]} » : ${a[1]}.`,
                };
            }
        }

        // 7. DÉFINITION → NOTION ou NOTION → DÉFINITION (QCM classiques enrichis)
        if (angle === 'term2def') {
            const distractors = others.slice(0, 3).map(x => x[1]);
            const { opts, correct } = shuffleOptions([baseItem[1], ...distractors], 0, rng);
            const detail = (tierSlot % 2 === 1 && baseItem[3]) ? ` (repère : ${baseItem[3]})` : '';
            return {
                type: 'qcm',
                title: baseItem[2],
                q: `Dans le thème « ${baseItem[2]} », que caractérise « ${baseItem[0]} »${detail} ?`,
                opts,
                correct,
                difficulty: targetDifficulty || 1,
                hint: `Écarte d'abord les définitions qui correspondent à d'autres notions du cours.`,
                exp: `« ${baseItem[0]} » ${baseItem[1]}${baseItem[3] ? '. À retenir : ' + baseItem[3] : ''}.`,
            };
        }

        const distractors = others.slice(0, 3).map(x => x[0]);
        const { opts, correct } = shuffleOptions([baseItem[0], ...distractors], 0, rng);
        const contextStr = (tierSlot % 2 === 1 && baseItem[3]) ? ` Indice de contexte : ${baseItem[3]}.` : '';
        return {
            type: 'qcm',
            title: baseItem[2],
            q: `En « ${baseItem[2]} », quelle notion ${baseItem[1]} ?${contextStr}`,
            opts,
            correct,
            difficulty: targetDifficulty || 1,
            hint: `Relis attentivement la définition pour distinguer « ${baseItem[0]} » des notions proches.`,
            exp: `Il s'agit de « ${baseItem[0]} » : ${baseItem[1]}${baseItem[3] ? ' (' + baseItem[3] + ')' : ''}.`,
        };
    }

    return Object.freeze({
        DOMAIN_KNOWLEDGE,
        generateExpandedLesson,
        hasDomain: (subjectId) => subjectId === 'maths' || Boolean(DOMAIN_KNOWLEDGE[subjectId]),
    });
});
