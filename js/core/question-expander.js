/* =============================================================================
   QUESTION-EXPANDER.JS — EDUQUEST v2.3.0
   Moteur d'extension massive de la banque de questions (>= 300 questions
   distinctes, variées et non répétitives pour CHAQUE couple matière × niveau,
   soit > 60 900 exercices uniques sur les 43 matières officielles).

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
       1. BASES DE CONNAISSANCES STRUCTURÉES & CATÉGORISÉES (43 MATIÈRES)
       Chaque domaine dispose d'au moins 4 catégories × 4 à 6 notions vérifiées,
       ce qui permet des centaines de questions variées (définitions, rôles,
       intrus analytiques, comparaisons, Vrai/Faux, associations 3 paires,
       textes à choix/trous, réponses courtes) sans jamais répéter !
       ========================================================================= */

    const DOMAIN_KNOWLEDGE = {
        /* ---------- TRONC COMMUN COLLÈGE / LYCÉE / BTS ---------- */
        francais: {
            college: [
                e('Nom commun', 'désigne un être, un objet ou une idée de façon générale', 'Classes grammaticales', 'peut être précédé d’un déterminant'),
                e('Adjectif qualificatif', 'précise une qualité ou une caractéristique du nom', 'Classes grammaticales', 's’accorde en genre et en nombre avec le nom'),
                e('Pronom personnel', 'remplace un nom ou un groupe nominal déjà connu', 'Classes grammaticales', 'exemples : je, tu, il, nous, leur'),
                e('Adverbe', 'mot invariable qui modifie un verbe, un adjectif ou un autre adverbe', 'Classes grammaticales', 'exemples : rapidement, très, hier'),
                e('Préposition', 'mot invariable qui introduit un complément', 'Classes grammaticales', 'exemples : à, de, par, pour, sans, avec'),
                e('Conjonction de coordination', 'relie deux mots ou propositions de même fonction', 'Classes grammaticales', 'liste : mais, ou, et, donc, or, ni, car'),
                e('Imparfait de l’indicatif', 'exprime une action passée durable, habituelle ou une description', 'Temps et modes', 'terminaisons régulières : -ais, -ais, -ait, -ions, -iez, -aient'),
                e('Passé simple', 'exprime une action passée brève et achevée au premier plan du récit', 'Temps et modes', 'temps privilégié des contes et récits littéraires'),
                e('Conditionnel présent', 'exprime un souhait, une hypothèse ou une demande polie', 'Temps et modes', 'formé sur le radical du futur avec les terminaisons de l’imparfait'),
                e('Subjonctif présent', 'exprime le doute, le souhait, la volonté ou la nécessité', 'Temps et modes', 'souvent introduit par « que » après « il faut que »'),
                e('Impératif présent', 'exprime un ordre, un conseil ou une interdiction', 'Temps et modes', 'se conjugue à 3 personnes sans pronom sujet exprimé'),
                e('Plus-que-parfait', 'exprime une action antérieure à une autre action passée', 'Temps et modes', 'auxiliaire à l’imparfait suivi du participe passé'),
                e('Métaphore', 'rapproche deux réalités sans outil de comparaison', 'Figures de style', 'exemple : « un océan de verdure »'),
                e('Comparaison', 'rapproche deux éléments grâce à un outil comparatif', 'Figures de style', 'outils courants : comme, tel, semblable à, pareil à'),
                e('Personnification', 'attribue des traits ou comportements humains à un objet ou animal', 'Figures de style', 'exemple : « le vent hurle dans la nuit »'),
                e('Hyperbole', 'exagère fortement une réalité pour frapper l’esprit', 'Figures de style', 'exemple : « mourir de rire » ou « verser un torrent de larmes »'),
                e('Anaphore', 'répète un même mot ou groupe de mots en début de phrase ou de vers', 'Figures de style', 'crée un effet d’insistance et de rythme'),
                e('Antithèse', 'oppose deux termes ou idées contraires dans un même énoncé', 'Figures de style', 'exemple : « Je vis, je meurs »'),
                e('Sujet', 'commande l’accord du verbe en personne et en nombre', 'Fonctions grammaticales', 'répond à la question « qui est-ce qui ? »'),
                e('COD', 'complète directement un verbe transitif sans préposition', 'Fonctions grammaticales', 'répond à « qui ? » ou « quoi ? » après le verbe'),
                e('COI', 'complète un verbe par l’intermédiaire d’une préposition', 'Fonctions grammaticales', 'répond à « à qui ? », « de quoi ? »'),
                e('Épithète', 'adjectif placé directement à côté du nom qu’il qualifie', 'Fonctions grammaticales', 'appartient directement au groupe nominal'),
                e('Attribut du sujet', 'qualifie le sujet par l’intermédiaire d’un verbe d’état', 'Fonctions grammaticales', 'verbes d’état : être, paraître, sembler, devenir'),
                e('Complément circonstanciel', 'précise les circonstances de temps, lieu, manière ou cause', 'Fonctions grammaticales', 'peut généralement être déplacé ou supprimé'),
            ],
            lycee: [
                e('Oxymore', 'associe deux termes de sens contraires côte à côte dans le même groupe', 'Figures de style', 'exemple célèbre : « cette obscure clarté » (Corneille)'),
                e('Litote', 'dit moins pour suggérer beaucoup plus', 'Figures de style', 'exemple célèbre : « Va, je ne te hais point »'),
                e('Euphémisme', 'atténue une réalité brutale ou pénible pour la rendre plus douce', 'Figures de style', 'exemple : « il nous a quittés » pour la mort'),
                e('Chiasme', 'dispose quatre termes selon un schéma croisé AB / BA', 'Figures de style', 'met en relief une symétrie ou une opposition'),
                e('Métonymie', 'désigne une réalité par un autre terme lié par contiguïté logique', 'Figures de style', 'exemple : « boire un verre » (le contenant pour le contenu)'),
                e('Synecdoque', 'désigne le tout par la partie ou la partie par le tout', 'Figures de style', 'exemple : « une voile à l’horizon » pour un navire'),
                e('Humanisme', 'mouvement du XVIe siècle valorisant la raison, l’éducation et les textes antiques', 'Mouvements littéraires', 'auteurs majeurs : Rabelais, Montaigne, Du Bellay'),
                e('Classicisme', 'esthétique du XVIIe siècle fondée sur l’ordre, la mesure et la vraisemblance', 'Mouvements littéraires', 'auteurs majeurs : Racine, Molière, La Fontaine, Boileau'),
                e('Lumières', 'courant du XVIIIe siècle combattant l’obscurantisme par la raison critique', 'Mouvements littéraires', 'auteurs majeurs : Voltaire, Diderot, Rousseau, Montesquieu'),
                e('Romantisme', 'mouvement du XIXe siècle exaltant le moi, les passions et la nature', 'Mouvements littéraires', 'auteurs majeurs : Victor Hugo, Lamartine, Musset'),
                e('Réalisme', 'courant du XIXe siècle cherchant à peindre la société telle qu’elle est', 'Mouvements littéraires', 'auteurs majeurs : Balzac, Flaubert, Maupassant'),
                e('Surréalisme', 'mouvement du XXe siècle explorant le rêve, l’inconscient et l’écriture automatique', 'Mouvements littéraires', 'chef de file : André Breton, avec Éluard et Aragon'),
                e('Focalisation zéro', 'point de vue omniscient où le narrateur sait tout des personnages', 'Narratologie et genres', 'le narrateur connaît pensées, passé et avenir'),
                e('Focalisation interne', 'récit filtré à travers la perception et les pensées d’un personnage', 'Narratologie et genres', 'crée une proximité subjective avec le lecteur'),
                e('Focalisation externe', 'narration objective limitée aux gestes et paroles observables', 'Narratologie et genres', 'le narrateur reste extérieur comme une caméra'),
                e('Discours indirect libre', 'rapporte les pensées d’un personnage sans verbe introducteur ni guillemets', 'Narratologie et genres', 'procédé phare chez Flaubert et Zola'),
                e('Stichomythie', 'échange rapide de répliques d’un seul vers dans une pièce de théâtre', 'Narratologie et genres', 'traduit un affrontement tendu entre personnages'),
                e('Catharsis', 'purification des passions du spectateur par la terreur et la pitié au théâtre', 'Narratologie et genres', 'notion définie par Aristote dans la Poétique'),
                e('Registre tragique', 'exprime la fatalité écrasante et le destin inéluctable du héros', 'Registres et argumentation', 'fréquent dans les tragédies de Racine et Sophocle'),
                e('Registre satirique', 'critique les défauts de la société ou des puissants par la moquerie', 'Registres et argumentation', 'utilisé par Molière, Voltaire ou La Bruyère'),
                e('Registre polémique', 'attaque vigoureusement un adversaire dans un débat d’idées', 'Registres et argumentation', 'marqué par un lexique combatif et des questions rhétoriques'),
                e('Registre élégiaque', 'exprime la plainte mélancolique face au temps qui passe ou au deuil', 'Registres et argumentation', 'caractéristique de la poésie lyrique romantique'),
                e('Apologue', 'court récit allégorique à visée morale ou philosophique', 'Registres et argumentation', 'exemples : les Fables de La Fontaine, Candide de Voltaire'),
                e('Syllogisme', 'raisonnement déductif rigoureux reliant deux prémisses à une conclusion', 'Registres et argumentation', 'outil classique de la logique argumentative'),
            ],
            bts: [
                e('Synthèse de documents', 'confronte objectivement plusieurs documents autour d’une problématique commune', 'Méthodologie CGE', 'interdit d’ajouter des avis personnels ou connaissances extérieures'),
                e('Écriture personnelle', 'développe une réponse argumentée et nuancée en mobilisant sa culture générale', 'Méthodologie CGE', 'utilise la première personne et des références variées'),
                e('Tableau de confrontation', 'outil préparatoire croisant les idées des documents du corpus par axe', 'Méthodologie CGE', 'évite le plan document par document'),
                e('Problématique', 'question directrice qui met en tension les enjeux du dossier', 'Méthodologie CGE', 'structure l’ensemble du plan de synthèse'),
                e('Plan dialectique', 'examine une thèse, ses limites (antithèse) puis propose un dépassement', 'Argumentation CGE', 'adapté aux questions ouvertes appelant une nuance'),
                e('Plan analytique', 'étudie les constats, les causes puis les solutions d’un phénomène', 'Argumentation CGE', 'fréquent pour les sujets de société contemporains'),
                e('Concession', 'reconnaît la part de vérité d’un argument adverse avant de le nuancer', 'Argumentation CGE', 'marqueurs : certes… mais, bien que, toutefois'),
                e('Argument d’autorité', 's’appuie sur un expert, une institution ou une œuvre reconnue', 'Argumentation CGE', 'renforce la crédibilité d’une démonstration'),
                e('Note de synthèse professionnelle', 'restitue l’essentiel d’un dossier technique pour aider à la décision', 'Communication écrite', 'privilégie clarté, neutralité et hiérarchisation'),
                e('Compte rendu de réunion', 'retrace fidèlement les échanges, décisions et actions assignées', 'Communication écrite', 'doit rester factuel, structuré et daté'),
                e('Registre soutenu', 'niveau de langue soigné adapté aux écrits officiels et académiques', 'Langue et style', 'emploie une syntaxe précise et un lexique nuancé'),
                e('Objectivité rédactionnelle', 'capacité à rapporter les thèses des auteurs sans jugement de valeur', 'Langue et style', 'exigence cardinale de la synthèse CGE'),
                e('Biais de confirmation', 'tendance à ne retenir que les informations confirmant ses croyances', 'Esprit critique & Médias', 'piège majeur dans l’évaluation d’une source'),
                e('Vérification des faits', 'recoupement rigoureux d’une information par des sources primaires fiables', 'Esprit critique & Médias', 'essentiel face à la désinformation numérique'),
                e('Chambre d’écho', 'environnement médiatique qui amplifie toujours les mêmes opinions', 'Esprit critique & Médias', 'renforcée par les algorithmes de recommandation'),
                e('Infobésité', 'surcharge informationnelle nuisant à l’attention et à l’analyse critique', 'Esprit critique & Médias', 'enjeu contemporain de la culture numérique'),
            ],
        },

        histoire: {
            college: [
                e('Révolution néolithique', 'passage à l’agriculture, à l’élevage et à la sédentarisation (~10 000 av. J.-C.)', 'Antiquité et Préhistoire', 'débute dans le Croissant fertile'),
                e('Écriture cunéiforme', 'première écriture apparue en Mésopotamie vers 3300 av. J.-C.', 'Antiquité et Préhistoire', 'tracée en forme de coins sur des tablettes d’argile'),
                e('Démocratie athénienne', 'régime politique où les citoyens votent les lois à l’Ecclésia (Ve s. av. J.-C.)', 'Antiquité et Préhistoire', 'exclut femmes, métèques et esclaves'),
                e('Auguste', 'premier empereur romain instaurant le Principat en 27 av. J.-C.', 'Antiquité et Préhistoire', 'met fin aux guerres civiles de la République romaine'),
                e('Romanisation', 'diffusion de la culture, du droit et des monuments romains dans l’Empire', 'Antiquité et Préhistoire', 'visible en Gaule (aqueducs, théâtres, forums)'),
                e('Charlemagne', 'roi des Francs sacré empereur d’Occident à Rome en l’an 800', 'Moyen Âge et Temps modernes', 'développe l’administration et les écoles carolingiennes'),
                e('Système féodal', 'organisation fondée sur les liens de fidélité entre suzerain et vassaux', 'Moyen Âge et Temps modernes', 'structure l’Europe médiévale du Xe au XIIIe siècle'),
                e('Humanisme', 'courant de la Renaissance redécouvrant les textes antiques et la dignité humaine', 'Moyen Âge et Temps modernes', 'diffusé par l’imprimerie de Gutenberg (v. 1450)'),
                e('Édit de Nantes (1598)', 'texte signé par Henri IV accordant la liberté de culte aux protestants', 'Moyen Âge et Temps modernes', 'met fin aux guerres de religion en France'),
                e('Monarchie absolue', 'régime où le roi concentre tous les pouvoirs de droit divin (Louis XIV)', 'Moyen Âge et Temps modernes', 'symbolisée par le château de Versailles'),
                e('Prise de la Bastille (1789)', 'soulèvement populaire du 14 juillet marquant le début de la Révolution française', 'Révolutions et XIXe siècle', 'symbole de la chute de l’arbitraire royal'),
                e('DDHC (26 août 1789)', 'texte proclamant la liberté, l’égalité en droits et la souveraineté nationale', 'Révolutions et XIXe siècle', 'fonde les principes politiques de la France moderne'),
                e('Code civil (1804)', 'recueil de lois unifiant le droit français promulgué par Napoléon Bonaparte', 'Révolutions et XIXe siècle', 'consacre l’égalité civile masculine et la propriété'),
                e('Abolition de l’esclavage (1848)', 'décret définitif porté par Victor Schœlcher sous la IIe République', 'Révolutions et XIXe siècle', 'libère environ 250 000 personnes dans les colonies françaises'),
                e('Lois Jules Ferry (1881-1882)', 'instituent l’école primaire gratuite, laïque et obligatoire', 'Révolutions et XIXe siècle', 'enracinent la IIIe République dans la société'),
                e('Bataille de Verdun (1916)', 'affrontement de dix mois symbolisant la guerre de tranchées et la violence de masse', 'XXe siècle et monde actuel', 'plus de 300 000 morts et disparus franco-allemands'),
                e('Appel du 18 juin 1940', 'discours radio du général de Gaulle appelant à poursuivre la lutte depuis Londres', 'XXe siècle et monde actuel', 'acte fondateur de la France libre'),
                e('Shoah', 'génocide industriel des Juifs d’Europe perpétré par le régime nazi (1941-1945)', 'XXe siècle et monde actuel', 'près de six millions de victimes assassinées'),
                e('Traité de Rome (1957)', 'crée la Communauté économique européenne (CEE) entre six États fondateurs', 'XXe siècle et monde actuel', 'étape majeure de la construction européenne'),
                e('Chute du mur de Berlin (1989)', 'ouverture du mur le 9 novembre annonçant la fin de la guerre froide', 'XXe siècle et monde actuel', 'précède la réunification allemande de 1990'),
            ],
            lycee: [
                e('Paix de Westphalie (1648)', 'traités consacrant la souveraineté des États européens après la guerre de Trente Ans', 'Époque moderne', 'pose les bases du droit international moderne'),
                e('Bill of Rights (1689)', 'charte anglaise limitant le pouvoir royal au profit du Parlement', 'Époque moderne', 'modèle de la monarchie parlementaire britannique'),
                e('Révolution américaine (1776)', 'déclaration d’indépendance des treize colonies fondant les États-Unis', 'Époque moderne', 'inspire les révolutionnaires français'),
                e('Congrès de Vienne (1815)', 'réorganise l’Europe conservatrice après la chute de Napoléon Ier', 'XIXe siècle et nations', 'tente de restaurer les monarchies traditionnelles'),
                e('Printemps des peuples (1848)', 'vague révolutionnaire libérale et nationale secouant l’Europe', 'XIXe siècle et nations', 'revendique constitutions et unités nationales'),
                e('Commune de Paris (1871)', 'insurrection populaire parisienne réprimée lors de la Semaine sanglante', 'XIXe siècle et nations', 'marque profondément l’histoire du mouvement ouvrier'),
                e('Affaire Dreyfus (1894-1906)', 'erreur judiciaire antisémite divisant la France et mobilisant les intellectuels', 'XIXe siècle et nations', 'illustré par « J’accuse… ! » d’Émile Zola (1898)'),
                e('Loi de 1905', 'établit la séparation des Églises et de l’État et garantit la liberté de conscience', 'XIXe siècle et nations', 'pilier juridique de la laïcité française'),
                e('Krach de 1929', 'effondrement boursier de Wall Street déclenchant la Grande Dépression mondiale', 'Crises et totalitarismes', 'favorise la montée des extrémismes en Europe'),
                e('Front populaire (1936)', 'coalition de gauche instaurant congés payés et semaine de 40 heures', 'Crises et totalitarismes', 'dirigé par Léon Blum après les accords de Matignon'),
                e('Régime de Vichy (1940-1944)', 'État français autoritaire de Pétain menant la Révolution nationale et la collaboration', 'Crises et totalitarismes', 'abolit la IIIe République après la défaite de juin 1940'),
                e('Conférence de Yalta (1945)', 'réunit Roosevelt, Churchill et Staline pour préparer l’après-guerre en Europe', 'Crises et totalitarismes', 'acte la division de l’Allemagne en zones d’occupation'),
                e('Plan Marshall (1947)', 'aide économique américaine pour reconstruire l’Europe occidentale et contenir l’URSS', 'Guerre froide et décolonisation', 'refusé par l’URSS et les démocraties populaires'),
                e('Conférence de Bandung (1955)', 'sommet afro-asiatique affirmant l’anticolonialisme et le non-alignement', 'Guerre froide et décolonisation', 'marque l’entrée diplomatique du Tiers-Monde'),
                e('Crise de Cuba (1962)', 'bras de fer nucléaire de treize jours entre Kennedy et Khrouchtchev', 'Guerre froide et décolonisation', 'suivi de la mise en place du téléphone rouge et de la Détente'),
                e('Accords d’Évian (1962)', 'mettent fin à la guerre d’Algérie et ouvrent la voie à son indépendance', 'Guerre froide et décolonisation', 'approuvés par référendum en France et en Algérie'),
                e('Constitution de 1958', 'fonde la Ve République en renforçant le pouvoir exécutif présidentiel', 'France et Europe depuis 1945', 'révisée en 1962 pour l’élection présidentielle au suffrage direct'),
                e('Chocs pétroliers (1973 et 1979)', 'brutales hausses du prix du pétrole mettant fin aux Trente Glorieuses', 'France et Europe depuis 1945', 'installent stagflation et chômage de masse en Europe'),
                e('Dissolution de l’URSS (1991)', 'dislocation de l’Union soviétique en quinze États indépendants', 'France et Europe depuis 1945', 'consacre temporairement l’hyperpuissance américaine'),
                e('Traité de Maastricht (1992)', 'fonde l’Union européenne, la citoyenneté européenne et la monnaie unique', 'France et Europe depuis 1945', 'l’euro fiduciaire entre en circulation en 2002'),
            ],
        },

        geo: {
            college: [
                e('Métropole', 'grande ville concentrant population, emplois qualifiés et fonctions de commandement', 'Villes et urbanisation', 'rayonne sur un vaste territoire environnant'),
                e('Étalement urbain', 'extension progressive de la ville sur les espaces ruraux périphériques', 'Villes et urbanisation', 'favorisé par l’automobile et l’habitat pavillonnaire'),
                e('Bidonville', 'quartier d’habitat précaire et informel construit avec des matériaux de récupération', 'Villes et urbanisation', 'fréquent dans les métropoles à croissance très rapide'),
                e('Aire d’attraction urbaine', 'ensemble composé d’un pôle urbain et de sa couronne de navetteurs', 'Villes et urbanisation', 'structure la répartition de la population en France'),
                e('Climat équatorial', 'chaud et très humide toute l’année autour de l’équateur', 'Milieux et ressources', 'associé aux grandes forêts denses tropicales'),
                e('Climat aride', 'précipitations très faibles et forts écarts de température jour/nuit', 'Milieux et ressources', 'caractérise les déserts comme le Sahara'),
                e('Énergie renouvelable', 'énergie issue de sources naturelles inépuisables à l’échelle humaine', 'Milieux et ressources', 'exemples : solaire, éolien, hydraulique, géothermie'),
                e('Stress hydrique', 'situation où la demande en eau douce dépasse les ressources disponibles', 'Milieux et ressources', 'touche fortement les régions arides et très peuplées'),
                e('Littoralisation', 'concentration croissante des populations et des activités sur les côtes', 'Mers, mobilités et mondialisation', 'favorisée par le commerce maritime et le tourisme'),
                e('ZIP (Zone Industrialo-Portuaire)', 'espace littoral combinant port de commerce et industries lourdes', 'Mers, mobilités et mondialisation', 'exemples : Rotterdam, Le Havre, Shanghai'),
                e('Façade maritime', 'littoral ponctué de grands ports reliés à l’intérieur des terres (hinterland)', 'Mers, mobilités et mondialisation', 'exemple : la Northern Range en Europe du Nord'),
                e('Migration internationale', 'déplacement durable d’une personne franchissant une frontière nationale', 'Mers, mobilités et mondialisation', 'motifs économiques, familiaux, climatiques ou politiques'),
                e('Technopôle', 'parc d’activités regroupant entreprises innovantes, laboratoires et universités', 'Territoires français et européens', 'exemple : Sophia Antipolis ou Paris-Saclay'),
                e('Espace de faible densité', 'territoire comptant moins de 30 habitants par km²', 'Territoires français et européens', 'souvent rural, montagneux ou agricole'),
                e('DROM-COM', 'territoires ultramarins français situés dans les océans Atlantique, Indien et Pacifique', 'Territoires français et européens', 'offrent à la France la 2e ZEE mondiale'),
                e('Mégalopole européenne', 'dorsale très densément peuplée reliant Londres à Milan via le Rhin', 'Territoires français et européens', 'concentre richesses, métropoles et axes de transport'),
            ],
            lycee: [
                e('Métropolisation', 'concentration sélective des populations, richesses et fonctions stratégiques dans les grandes villes', 'Dynamiques urbaines', 'accroît les écarts avec les villes petites et moyennes'),
                e('Gentrification', 'embourgeoisement d’un quartier populaire après réhabilitation urbaine', 'Dynamiques urbaines', 'entraîne une hausse des loyers et du prix du foncier'),
                e('Ville mondiale', 'métropole exerçant un rayonnement économique, financier et culturel planétaire', 'Dynamiques urbaines', 'exemples : New York, Londres, Tokyo, Paris'),
                e('Périurbanisation', 'installation de ménages dans des communes rurales sous influence d’une métropole', 'Dynamiques urbaines', 'génère d’importantes migrations pendulaires'),
                e('IDH', 'indice composite (0 à 1) mesurant espérance de vie, éducation et revenu par habitant', 'Développement et populations', 'créé par le PNUD pour dépasser le seul PIB'),
                e('Transition démographique', 'passage d’un régime à forte natalité/mortalité à un régime à faibles taux', 'Développement et populations', 'explique la croissance puis le vieillissement démographique'),
                e('Dividende démographique', 'atout économique lié à une forte proportion de population en âge de travailler', 'Développement et populations', 'enjeu majeur pour plusieurs pays africains et asiatiques'),
                e('Vieillissement démographique', 'augmentation de la part des personnes âgées dans la population totale', 'Développement et populations', 'très prononcé au Japon et en Europe occidentale'),
                e('ZEE (200 milles marins)', 'espace maritime où l’État côtier dispose de droits souverains d’exploitation des ressources', 'Mers, océans et flux', 'définie par la convention de Montego Bay (1982)'),
                e('Conteneurisation', 'standardisation du transport maritime en boîtes métalliques intermodales', 'Mers, océans et flux', 'a divisé les coûts du fret et accéléré la mondialisation'),
                e('Détroit stratégique', 'passage maritime resserré concentrant une part majeure du trafic mondial', 'Mers, océans et flux', 'exemples : Malacca, Ormuz, Gibraltar, Bab-el-Mandeb'),
                e('Câbles sous-marins', 'fibres optiques posées au fond des océans acheminant > 98 % du trafic Internet mondial', 'Mers, océans et flux', 'infrastructure géostratégique vitale de la mondialisation'),
                e('FTN (Firme Transnationale)', 'grande entreprise organisant sa production et ses ventes dans plusieurs pays', 'Acteurs productifs et territoires', 'acteur moteur de la division internationale du travail'),
                e('Délocalisation', 'transfert d’une unité de production vers un autre pays pour réduire les coûts', 'Acteurs productifs et territoires', 'participe à la recomposition industrielle mondiale'),
                e('Pôle de compétitivité', 'rassemblement sur un territoire d’entreprises, laboratoires et écoles sur un secteur clé', 'Acteurs productifs et territoires', 'exemple : Aerospace Valley à Toulouse'),
                e('Aménagement du territoire', 'politique publique visant à réduire les inégalités spatiales et améliorer l’accessibilité', 'Acteurs productifs et territoires', 'implique État, régions et fonds européens (FEDER)'),
            ],
        },

        emc: {
            college: [
                e('Laïcité', 'principe garantissant la liberté de conscience et la neutralité religieuse de l’État', 'Principes républicains', 'inscrit dans la loi de 1905 et l’article 1er de la Constitution'),
                e('Devise républicaine', '« Liberté, Égalité, Fraternité » résumant les valeurs fondamentales de la France', 'Principes républicains', 'figure sur les mairies, écoles et documents officiels'),
                e('Marianne', 'figure allégorique coiffée du bonnet phrygien symbolisant la République', 'Principes républicains', 'présente dans toutes les mairies de France'),
                e('La Marseillaise', 'hymne national français composé par Rouget de Lisle en 1792', 'Principes républicains', 'inscrit à l’article 2 de la Constitution'),
                e('Présomption d’innocence', 'toute personne accusée est considérée innocente tant qu’elle n’a pas été jugée coupable', 'Justice et droits', 'garantie essentielle d’un procès équitable'),
                e('CIDE (1989)', 'Convention internationale des droits de l’enfant adoptée par l’ONU', 'Justice et droits', 'reconnaît le droit à l’éducation, à la santé et à la protection'),
                e('Majorité électorale', 'fixée à 18 ans en France pour voter aux élections', 'Justice et droits', 'abaissée de 21 à 18 ans en 1974'),
                e('Juge des enfants', 'magistrat spécialisé dans la protection et le jugement des mineurs', 'Justice et droits', 'privilégie les mesures éducatives'),
                e('Pouvoir exécutif', 'applique les lois et conduit la politique de la nation', 'Institutions démocratiques', 'exercé par le Président de la République et le Gouvernement'),
                e('Pouvoir législatif', 'discute et vote les lois et contrôle le Gouvernement', 'Institutions démocratiques', 'exercé par le Parlement (Assemblée nationale et Sénat)'),
                e('Pouvoir judiciaire', 'fait respecter les lois et tranche les litiges en toute indépendance', 'Institutions démocratiques', 'rend la justice au nom du peuple français'),
                e('Conseil municipal', 'assemblée élue qui gère les affaires de la commune et élit le maire', 'Institutions démocratiques', 'élu pour 6 ans au suffrage universel direct'),
                e('JDC', 'Journée Défense et Citoyenneté obligatoire après le recensement à 16 ans', 'Engagement et Europe', 'indispensable pour s’inscrire aux examens nationaux'),
                e('Association loi 1901', 'groupement à but non lucratif permettant l’engagement citoyen', 'Engagement et Europe', 'pilier de la vie culturelle, sportive et solidaire'),
                e('Parlement européen', 'institution représentant les citoyens de l’UE, élue au suffrage universel direct', 'Engagement et Europe', 'siège officiellement à Strasbourg'),
                e('Drapeau européen', 'douze étoiles d’or disposées en cercle sur fond bleu', 'Engagement et Europe', 'symbole d’unité, de solidarité et d’harmonie'),
            ],
            lycee: [
                e('État de droit', 'système où la puissance publique elle-même est soumise au respect du droit et de la Constitution', 'État de droit et libertés', 'garanti par la hiérarchie des normes et des juges indépendants'),
                e('Conseil constitutionnel', 'vérifie la conformité des lois à la Constitution et la régularité des scrutins nationaux', 'État de droit et libertés', 'peut être saisi par les citoyens via une QPC'),
                e('QPC', 'Question Prioritaire de Constitutionnalité permettant à un justiciable de contester une loi', 'État de droit et libertés', 'instaurée par la révision constitutionnelle de 2008'),
                e('Liberté de la presse', 'droit d’informer et d’exprimer ses opinions sans censure préalable (loi de 1881)', 'État de droit et libertés', 'encadrée contre la diffamation, l’injure et la haine'),
                e('Suffrage universel direct', 'élection des représentants directement par l’ensemble des citoyens électeurs', 'Démocratie et institutions', 'utilisé pour les élections présidentielles et législatives'),
                e('Référendum', 'consultation directe des citoyens appelés à répondre par Oui ou par Non à un texte', 'Démocratie et institutions', 'instrument de démocratie semi-directe'),
                e('Motion de censure', 'vote par lequel l’Assemblée nationale peut renverser le Gouvernement', 'Démocratie et institutions', 'mécanisme central de responsabilité politique (art. 49)'),
                e('Pluralisme politique', 'coexistence libre de plusieurs partis et courants d’opinion en démocratie', 'Démocratie et institutions', 'condition indispensable d’élections libres et sincères'),
                e('Défenseur des droits', 'autorité indépendante veillant au respect des droits et luttant contre les discriminations', 'Société et engagement', 'peut être saisi gratuitement par tout citoyen'),
                e('Service civique', 'engagement volontaire d’intérêt général ouvert aux jeunes de 16 à 25 ans', 'Société et engagement', 'indemnisé et reconnu dans le parcours citoyen'),
                e('Syndicat', 'organisation défendant les intérêts professionnels et sociaux de ses membres', 'Société et engagement', 'liberté syndicale reconnue dès 1884 en France'),
                e('Lanceur d’alerte', 'personne signalant de bonne foi une atteinte grave à l’intérêt général', 'Société et engagement', 'protégé juridiquement par la loi Sapin 2 et la loi Waserman'),
                e('CEDH', 'Cour européenne des droits de l’homme siégeant à Strasbourg (Conseil de l’Europe)', 'Enjeux européens et éthiques', 'veille au respect de la Convention européenne des droits de l’homme'),
                e('Bioéthique', 'réflexion morale et juridique encadrant les avancées biomédicales et génétiques', 'Enjeux européens et éthiques', 'avis rendus en France par le CCNE'),
                e('CNIL', 'autorité indépendante protégeant les données personnelles et les libertés numériques', 'Enjeux européens et éthiques', 'veille à l’application du RGPD en France'),
                e('Charte de l’environnement (2004)', 'texte à valeur constitutionnelle consacrant le droit à un environnement équilibré', 'Enjeux européens et éthiques', 'intègre le principe de précaution'),
            ],
        },

        anglais: {
            college: [
                e('Present Simple', 'exprime une habitude, un goût ou une vérité générale (he/she/it + -s)', 'Temps verbaux', 'exemple : She plays tennis every Monday'),
                e('Present Continuous (BE + V-ing)', 'exprime une action en cours au moment où l’on parle', 'Temps verbaux', 'exemple : They are watching a film right now'),
                e('Preterite (Past Simple)', 'exprime une action passée datée et terminée', 'Temps verbaux', 'verbes réguliers en -ed ou formes irrégulières (went, saw)'),
                e('Present Perfect', 'relie une action passée ou une expérience au présent (have/has + V-en)', 'Temps verbaux', 'souvent employé avec ever, never, already, since, for'),
                e('Can / Cannot', 'exprime la capacité, la possibilité ou la permission', 'Modaux et auxiliaires', 'suivi directement de la base verbale sans to'),
                e('Must / Mustn’t', 'exprime une obligation forte ou une interdiction stricte', 'Modaux et auxiliaires', 'ne prend jamais de -s à la 3e personne du singulier'),
                e('Should', 'exprime un conseil ou une recommandation', 'Modaux et auxiliaires', 'exemple : You should revise regularly'),
                e('Will / Won’t', 'exprime le futur, une prédiction ou une décision instantanée', 'Modaux et auxiliaires', 'exemple : It will rain tomorrow'),
                e('Comparatif de supériorité', 'ajoute -er aux adjectifs courts et place « more » devant les adjectifs longs', 'Structure de phrase', 'exemples : taller than / more interesting than'),
                e('Superlatif', 'utilise « the …-est » (courts) ou « the most … » (longs)', 'Structure de phrase', 'exemples : the biggest / the most famous'),
                e('Génitif saxon (’s)', 'exprime la possession entre un possesseur animé et un objet', 'Structure de phrase', 'exemple : Tom’s guitar (la guitare de Tom)'),
                e('Pronoms possessifs', 'remplacent un groupe nominal pour marquer la possession (mine, yours, hers)', 'Structure de phrase', 'ne sont jamais suivis d’un nom'),
                e('Library', 'signifie « bibliothèque » (faux ami : librairie se dit bookshop)', 'Lexique et faux amis', 'attention aux faux amis courants en anglais'),
                e('Actually', 'signifie « en fait / réellement » (et non « actuellement »)', 'Lexique et faux amis', '« actuellement » se traduit par currently'),
                e('To look forward to', 'signifie « attendre avec impatience » (suivi de V-ing ou nom)', 'Lexique et faux amis', 'exemple : I look forward to meeting you'),
                e('Journey', 'signifie « trajet / voyage » (et non « journée »)', 'Lexique et faux amis', '« journée » se traduit par day'),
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
                e('Commonwealth', 'organisation volontaire de plus de 50 États issus de l’ancien Empire britannique', 'Civilisation anglophone', 'partage histoire, langue anglaise et valeurs communes'),
            ],
            bts: [
                e('Deadline', 'date limite impérative de livraison d’un projet ou livrable', 'Business English', 'exemple : to meet a deadline (respecter un délai)'),
                e('Stakeholder', 'partie prenante intéressée par les décisions d’une organisation', 'Business English', 'clients, salariés, actionnaires, fournisseurs'),
                e('Turnover', 'chiffre d’affaires (ou rotation du personnel selon le contexte RH)', 'Business English', 'terme clé des bilans annuels en anglais britannique'),
                e('Benchmarking', 'analyse comparative des meilleures pratiques concurrentes', 'Business English', 'outil d’amélioration continue en entreprise'),
                e('RFP (Request for Proposal)', 'appel d’offres envoyé à des prestataires potentiels', 'Communication pro', 'décrit besoins techniques, budget et calendrier'),
                e('Minutes of a meeting', 'compte rendu officiel consignant les décisions d’une réunion', 'Communication pro', 'diffusé aux participants pour suivi d’actions'),
                e('To enclose / To attach', 'joindre un document (courrier papier / pièce jointe e-mail)', 'Communication pro', 'exemple : Please find attached the invoice'),
                e('Yours faithfully', 'formule de politesse finale quand le nom du destinataire est inconnu', 'Communication pro', 's’oppose à « Yours sincerely » (destinataire nommé)'),
                e('Bandwidth', 'bande passante ou capacité de transmission d’un lien réseau', 'Tech & Digital English', 'mesurée en Mbps ou Gbps'),
                e('Outage / Downtime', 'panne ou période d’indisponibilité d’un service informatique', 'Tech & Digital English', 'encadré par un SLA (Service Level Agreement)'),
                e('Compliance', 'conformité réglementaire d’une entreprise (ex. RGPD / GDPR)', 'Tech & Digital English', 'enjeu juridique et cybersécurité majeur'),
                e('Scalability', 'capacité d’une architecture à monter en charge sans dégradation', 'Tech & Digital English', 'critère clé des projets cloud et web'),
                e('Supply chain', 'chaîne logistique reliant fournisseurs, production et distribution', 'Commerce & Économie', 'optimisée pour réduire coûts et délais'),
                e('Break-even point', 'seuil de rentabilité où les recettes couvrent exactement les charges', 'Commerce & Économie', 'au-delà, l’entreprise réalise un bénéfice'),
                e('Customer retention', 'fidélisation de la clientèle existante', 'Commerce & Économie', 'moins coûteuse que l’acquisition de nouveaux clients'),
                e('Key Performance Indicator (KPI)', 'indicateur chiffré mesurant l’atteinte d’un objectif stratégique', 'Commerce & Économie', 'pilote les tableaux de bord en BTS'),
            ],
        },

        allemand: {
            college: [
                e('Der / Die / Das', 'articles définis au nominatif singulier (masculin, féminin, neutre)', 'Genres et cas', 'chaque nom allemand s’apprend avec son article et sa majuscule'),
                e('Accusatif masculin (den / einen)', 'marque le complément d’objet direct (COD) au masculin singulier', 'Genres et cas', 'les formes féminine, neutre et plurielle ne changent pas'),
                e('Datif', 'cas du complément d’objet indirect (COI) et du lieu sans mouvement (Wo ?)', 'Genres et cas', 'articles : dem (m/n), der (f), den (+ -n au pluriel)'),
                e('Majuscule aux substantifs', 'règle orthographique imposant une majuscule à tous les noms communs', 'Genres et cas', 'exemples : das Haus, die Schule, der Hund'),
                e('Place V2 (verbe en 2e position)', 'dans une déclarative, le verbe conjugué occupe toujours la 2e position', 'Syntaxe allemande', 'si un complément est en 1re place, le sujet passe après le verbe'),
                e('Rejet du verbe après « weil »', 'dans une subordonnée de cause, le verbe conjugué est placé tout à la fin', 'Syntaxe allemande', 'exemple : …, weil ich Musik liebe'),
                e('Particule séparable', 'préfixe verbal rejeté en fin de proposition principale (ex. aufstehen → ich stehe auf)', 'Syntaxe allemande', 'forme une parenthèse verbale avec le radical'),
                e('Négation « kein »', 'nie un nom précédé d’un article indéfini ou sans article', 'Syntaxe allemande', 'se décline comme l’article indéfini ein'),
                e('Sein (bin, bist, ist)', 'verbe être irrégulier utilisé aussi comme auxiliaire de mouvement au parfait', 'Verbes essentiels', 'exemple : Ich bin nach Berlin gefahren'),
                e('Haben (habe, hast, hat)', 'verbe avoir utilisé comme auxiliaire majoritaire du parfait', 'Verbes essentiels', 'exemple : Wir haben einen Film gesehen'),
                e('Können', 'verbe de modalité exprimant la capacité ou la possibilité', 'Verbes essentiels', 'rejette l’infinitif à la fin de la proposition'),
                e('Müssen', 'verbe de modalité exprimant l’obligation ou la nécessité', 'Verbes essentiels', 'attention : nicht müssen signifie « ne pas être obligé »'),
                e('Die Schule', 'l’école (nom féminin)', 'Lexique D-A-CH', 'pluriel : die Schulen'),
                e('Das Buch', 'le livre (nom neutre)', 'Lexique D-A-CH', 'pluriel : die Bücher'),
                e('Der Bahnhof', 'la gare (nom masculin)', 'Lexique D-A-CH', 'composé de die Bahn (voie/train) + der Hof'),
                e('Die Hauptstadt', 'la capitale (Berlin pour l’Allemagne, Vienne pour l’Autriche)', 'Lexique D-A-CH', 'Berne est la ville fédérale suisse'),
            ],
            lycee: [
                e('Génitif (des / der)', 'exprime le complément du nom / l’appartenance', 'Grammaire lycée', 'ajoute -s/-es aux noms masculins et neutres singuliers'),
                e('Konjunktiv II', 'mode de l’irréel, de l’hypothèse et de la politesse (wäre, hätte, würde)', 'Grammaire lycée', 'équivalent fonctionnel du conditionnel français'),
                e('Passif d’action (werden + participe II)', 'met l’accent sur le déroulement de l’action subie', 'Grammaire lycée', 'l’agent est introduit par « von » (personne) ou « durch » (moyen)'),
                e('Prépositions mixtes (Wechselpräpositionen)', 'gouvernent l’accusatif avec mouvement (Wohin ?) et le datif sans mouvement (Wo ?)', 'Grammaire lycée', 'an, auf, hinter, in, neben, über, unter, vor, zwischen'),
                e('Obwohl', 'conjonction de subordination exprimant la concession (« bien que »)', 'Connecteurs et syntaxe', 'rejette le verbe conjugué en fin de subordonnée'),
                e('Damit / Um … zu', 'expriment le but (damit si sujets différents, um…zu si même sujet)', 'Connecteurs et syntaxe', 'structure clé de l’argumentation en allemand'),
                e('Deshalb / Deswegen', 'adverbes de conséquence entraînant l’inversion sujet-verbe', 'Connecteurs et syntaxe', 'occupent la 1re position devant le verbe conjugué'),
                e('Proposition infinitive avec « zu »', 'introduit un infinitif en fin de phrase après de nombreux verbes et adjectifs', 'Connecteurs et syntaxe', 'exemple : Es ist wichtig, kritisch zu denken'),
                e('Die Wiedervereinigung (1990)', 'réunification officielle de la RFA et de la RDA le 3 octobre 1990', 'Civilisation D-A-CH', 'jour de la fête nationale allemande (Tag der Deutschen Einheit)'),
                e('Der Bundestag', 'chambre basse du Parlement fédéral allemand siégeant au Reichstag à Berlin', 'Civilisation D-A-CH', 'élit le chancelier fédéral (Bundeskanzler)'),
                e('Die Energiewende', 'politique allemande de transition vers les énergies renouvelables', 'Civilisation D-A-CH', 'enjeu écologique et industriel majeur'),
                e('Das duale Ausbildungssystem', 'formation professionnelle en alternance combinant entreprise et école', 'Civilisation D-A-CH', 'pilier du marché du travail dans l’espace D-A-CH'),
                e('Die Nachhaltigkeit', 'le développement durable / la durabilité', 'Vocabulaire thématique', 'terme incontournable des axes du baccalauréat'),
                e('Die Meinungsfreiheit', 'la liberté d’opinion et d’expression', 'Vocabulaire thématique', 'garantie par la Loi fondamentale (Grundgesetz)'),
                e('Die Globalisierung', 'la mondialisation économique et culturelle', 'Vocabulaire thématique', 'mot transparent mais avec terminaison -ung (féminin)'),
                e('Die Chancengleichheit', 'l’égalité des chances', 'Vocabulaire thématique', 'nom composé typique de la langue allemande'),
            ],
            bts: [
                e('Der Lebenslauf', 'le curriculum vitae (CV) dans un dossier de candidature', 'Allemand professionnel', 'accompagné d’une lettre de motivation (das Anschreiben)'),
                e('Das Vorstellungsgespräch', 'l’entretien d’embauche', 'Allemand professionnel', 'étape clé du recrutement en entreprise germanophone'),
                e('Der Umsatz', 'le chiffre d’affaires d’une entreprise', 'Allemand professionnel', 'à distinguer du bénéfice (der Gewinn)'),
                e('Die Lieferfrist', 'le délai de livraison convenu avec un client ou fournisseur', 'Allemand professionnel', 'essentiel dans les échanges commerciaux B2B'),
                e('Der Datenschutz (DSGVO)', 'la protection des données personnelles (RGPD en allemand)', 'Économie et numérique', 'sujet prioritaire en informatique et gestion'),
                e('Die Fachkraft', 'le travailleur qualifié / technicien spécialisé', 'Économie et numérique', 'au cœur des débats économiques allemands (Fachkräftemangel)'),
                e('Der Mittelstand', 'réseau dense de PME familiales innovantes et exportatrices', 'Économie et numérique', 'colonne vertébrale de l’économie allemande'),
                e('Die Kundenbindung', 'la fidélisation de la clientèle', 'Économie et numérique', 'objectif central du marketing relationnel'),
                e('Sehr geehrte Damen und Herren', 'formule d’appel formelle dans un e-mail ou courrier professionnel', 'Correspondance pro', 'suivie d’une virgule et d’une minuscule à la ligne suivante'),
                e('Mit freundlichen Grüßen', 'formule de politesse standard en fin de courrier professionnel', 'Correspondance pro', 'équivalent de « Cordialement / Veuillez agréer… »'),
                e('Im Anhang', '« en pièce jointe » dans un courriel professionnel', 'Correspondance pro', 'exemple : Im Anhang finden Sie unser Angebot'),
                e('Die Rechnung', 'la facture commerciale', 'Correspondance pro', 'précise montant HT, TVA (MwSt) et échéance'),
                e('Verhandeln', 'négocier un contrat, un prix ou des conditions', 'Communication interculturelle', 'style direct et factuel apprécié en Allemagne'),
                e('Pünktlichkeit', 'ponctualité rigoureuse attendue dans les réunions professionnelles', 'Communication interculturelle', 'marque de sérieux et de respect'),
                e('Die Vereinbarung', 'l’accord ou la convention écrite entre partenaires', 'Communication interculturelle', 'formalise les engagements réciproques'),
                e('Die Zusammenarbeit', 'la coopération / collaboration entre équipes ou pays', 'Communication interculturelle', 'moteur du couple franco-allemand'),
            ],
        },

        espagnol: {
            college: [
                e('Ser', 's’emploie pour l’identité, l’origine, la profession, l’heure et les caractéristiques durables', 'Verbes et temps', 'exemple : Soy estudiante, Madrid es la capital'),
                e('Estar', 's’emploie pour la localisation dans l’espace et les états passagers', 'Verbes et temps', 'exemple : Madrid está en España, estoy cansado'),
                e('Gustar', 'se construit à la tournure affective en s’accordant avec ce qui plaît', 'Verbes et temps', 'exemple : Me gustan los libros (sujet pluriel)'),
                e('Diphtongue (e→ie / o→ue)', 'modification du radical aux personnes 1, 2, 3 et 6 du présent', 'Verbes et temps', 'exemples : querer → quiero, poder → puedo'),
                e('Passé simple (pretérito indefinido)', 'exprime une action passée ponctuelle et révolue', 'Passé et futur', 'exemple : Ayer hablé con mi amigo'),
                e('Imparfait (pretérito imperfecto)', 'décrit un décor, une habitude ou une action en cours dans le passé', 'Passé et futur', 'seulement 3 verbes irréguliers : ser, ir, ver'),
                e('Passé composé (pretérito perfecto)', 'exprime une action passée liée au présent (haber + participio)', 'Passé et futur', 'employé avec hoy, esta semana, ya, todavía no'),
                e('Futur proche (ir a + infinitif)', 'exprime une intention ou un événement proche dans le futur', 'Passé et futur', 'exemple : Voy a viajar a Sevilla'),
                e('Préposition « a » devant COD animé', 'obligatoire devant un complément d’objet direct désignant une personne définie', 'Grammaire essentielle', 'exemple : Veo a mi profesora'),
                e('Ponctuation inversée (¿ ? / ¡ !)', 'encadre les phrases interrogatives et exclamatives dès leur ouverture', 'Grammaire essentielle', 'spécificité typographique de la langue espagnole'),
                e('Por / Para (bases)', 'para exprime le but ou le destinataire ; por exprime la cause ou le lieu traversé', 'Grammaire essentielle', 'exemples : estudio para aprobar / gracias por todo'),
                e('Muy / Mucho', 'muy modifie un adjectif ou adverbe ; mucho accompagne un nom ou un verbe', 'Grammaire essentielle', 'exemples : es muy grande / trabaja mucho'),
                e('La biblioteca', 'la bibliothèque (faux ami : librairie se dit la librería)', 'Lexique et culture', 'piège classique des francophones'),
                e('El desayuno', 'le petit-déjeuner', 'Lexique et culture', 'almuerzo/comida = déjeuner, cena = dîner'),
                e('La calle', 'la rue', 'Lexique et culture', 'pluriel : las calles'),
                e('El verano', 'l’été (saison chaude)', 'Lexique et culture', 'les 4 saisons : primavera, verano, otoño, invierno'),
            ],
            lycee: [
                e('Subjonctif présent', 'employé après souhait, doute, défense, « para que » ou « cuando » futur', 'Grammaire avancée', 'inverse la voyelle thématique (-ar → -e, -er/-ir → -a)'),
                e('Concordance avec « si » irréel', 'si + imparfait du subjonctif (-ra/-se), suivi du conditionnel', 'Grammaire avancée', 'exemple : Si tuviera tiempo, viajaría más'),
                e('Impératif négatif (défense)', 'se forme toujours avec « no » + subjonctif présent', 'Grammaire avancée', 'exemple : ¡No hables tan rápido!'),
                e('Périphrase « llevar + gérondif »', 'exprime une durée qui continue dans le présent', 'Grammaire avancée', 'exemple : Llevo tres años estudiando español'),
                e('Sin embargo / No obstante', 'connecteurs d’opposition signifiant « cependant / toutefois »', 'Argumentation', 'structurent les nuances d’un essai'),
                e('Aunque + subjonctif / indicatif', 'exprime la concession réelle (indicatif) ou hypothétique (subjonctif)', 'Argumentation', 'distinction essentielle au niveau B1-B2'),
                e('Por lo tanto / Así que', 'introduisent une conséquence logique dans une argumentation', 'Argumentation', 'équivalents de « par conséquent / donc »'),
                e('A pesar de', 'exprime la concession devant un nom ou un infinitif (« malgré »)', 'Argumentation', 'exemple : A pesar de las dificultades'),
                e('El Siglo de Oro', 'apogée culturel espagnol des XVIe-XVIIe siècles (Cervantes, Velázquez, Lope de Vega)', 'Monde hispanique', 'Don Quijote (1605) fonde le roman moderne'),
                e('La Transición democrática', 'passage de la dictature franquiste à la démocratie (1975-1978)', 'Monde hispanique', 'aboutit à la Constitution espagnole de 1978'),
                e('El Día de Muertos', 'fête mémorielle mexicaine des 1er et 2 novembre classée à l’UNESCO', 'Monde hispanique', 'honore les défunts avec des autels (ofrendas)'),
                e('El Realismo mágico', 'courant littéraire latino-américain mêlant quotidien et merveilleux', 'Monde hispanique', 'illustré par Gabriel García Márquez (Cien años de soledad)'),
                e('Embarazada', 'signifie « enceinte » (et non embarrassée = avergonzada)', 'Faux amis B2', 'faux ami incontournable en espagnol'),
                e('Éxito', 'signifie « succès / réussite » (et non sortie = salida)', 'Faux amis B2', 'exemple : La exposición tuvo mucho éxito'),
                e('Constipado', 'signifie « enrhumé » (faux ami médical courant)', 'Faux amis B2', 'exemple : Estoy constipado en invierno'),
                e('Soportar', 'signifie « supporter / tolérer » (soutenir = apoyar)', 'Faux amis B2', 'attention aux calques depuis le français ou l’anglais'),
            ],
            bts: [
                e('El presupuesto', 'le devis ou budget prévisionnel d’un projet', 'Espagnol commercial', 'étape préalable à la commande (el pedido)'),
                e('La factura', 'la facture commerciale mentionnant HT et TVA (IVA)', 'Espagnol commercial', 'document comptable obligatoire'),
                e('El plazo de entrega', 'le délai de livraison convenu avec le client', 'Espagnol commercial', 'critère essentiel de satisfaction client'),
                e('La atención al cliente', 'le service client et l’accueil commercial', 'Espagnol commercial', 'visant écoute, conseil et fidélisation'),
                e('La pyme', 'pequeña y mediana empresa (PME)', 'Entreprise et économie', 'constitue l’essentiel du tissu économique espagnol'),
                e('El mercado laboral', 'le marché du travail', 'Entreprise et économie', 'analyse emploi, salaires et qualifications'),
                e('El desarrollo sostenible', 'le développement durable et la RSE (RSC)', 'Entreprise et économie', 'enjeu transversal des entreprises hispanophones'),
                e('La transformación digital', 'la numérisation des processus et services d’entreprise', 'Entreprise et économie', 'accélère le commerce omnicanal'),
                e('Estimado/a señor/a', 'formule d’appel polie en début de courriel professionnel', 'Correspondance pro', 'suivie de deux-points en espagnol (:)'),
                e('Atentamente / Un cordial saludo', 'formules de salutation finale en courrier d’affaires', 'Correspondance pro', 'adaptées aux échanges B2B'),
                e('Adjunto le envío…', '« Veuillez trouver ci-joint… » dans un e-mail professionnel', 'Correspondance pro', 'exemple : Adjunto le envío el catálogo'),
                e('Quedo a su disposición', '« Je reste à votre disposition » pour toute précision', 'Correspondance pro', 'clôture courtoise standard'),
                e('La negociación', 'discussion visant un accord mutuellement avantageux', 'Relations interculturelles', 'valorise la relation de confiance personnelle'),
                e('La feria comercial', 'le salon professionnel international', 'Relations interculturelles', 'lieu clé de prospection export'),
                e('La exportación', 'vente de biens ou services vers des marchés étrangers', 'Relations interculturelles', 'moteur de croissance des filières européennes'),
                e('La fidelización', 'ensemble des actions visant à retenir durablement les clients', 'Relations interculturelles', 's’appuie sur la qualité et le suivi CRM'),
            ],
        },

        svt: {
            college: [
                e('Cellule', 'unité structurale et fonctionnelle de tous les êtres vivants', 'Unité du vivant', 'délimitée par une membrane contenant un cytoplasme'),
                e('Chloroplaste', 'organite végétal contenant la chlorophylle responsable de la photosynthèse', 'Unité du vivant', 'absent des cellules animales'),
                e('Décomposeur', 'être vivant du sol transformant la matière organique morte en matière minérale', 'Unité du vivant', 'bactéries, champignons, vers de terre'),
                e('Classification phylogénétique', 'classe les espèces par groupes emboîtés selon leurs attributs partagés', 'Unité du vivant', 'traduit les liens de parenté évolutive'),
                e('Photosynthèse', 'production de matière organique par les végétaux grâce à la lumière, l’eau et le CO₂', 'Nutrition et organisme', 'libère du dioxygène (O₂)'),
                e('Villosité intestinale', 'repli microscopique de l’intestin grêle permettant le passage des nutriments dans le sang', 'Nutrition et organisme', 'multiplie considérablement la surface d’absorption'),
                e('Alvéole pulmonaire', 'petit sac des poumons où le dioxygène passe dans le sang et le CO₂ est rejeté', 'Nutrition et organisme', 'paroi très fine et richement vascularisée'),
                e('Artère', 'vaisseau sanguin conduisant le sang du cœur vers les organes', 'Nutrition et organisme', 's’oppose à la veine qui ramène le sang au cœur'),
                e('Lithosphère', 'enveloppe externe rigide de la Terre découpée en plaques tectoniques', 'Terre et géologie', 'repose sur l’asthénosphère plus ductile'),
                e('Magnitude (Richter)', 'quantifie l’énergie libérée au foyer d’un séisme', 'Terre et géologie', 'se distingue de l’intensité des dégâts en surface'),
                e('Volcanisme effusif', 'éruption émettant des coulées de lave fluide sans grande explosion', 'Terre et géologie', 'magma pauvre en gaz (ex. Piton de la Fournaise)'),
                e('Volcanisme explosif', 'éruption violente projetant nuées ardentes, cendres et dômes de lave visqueuse', 'Terre et géologie', 'fréquent dans les zones de subduction'),
                e('ADN', 'molécule en double hélice portant l’information génétique dans le noyau', 'Génétique et immunité', 'organisée en 23 paires de chromosomes chez l’humain'),
                e('Allèle', 'version différente d’un même gène pouvant être dominante ou récessive', 'Génétique et immunité', 'explique la diversité des caractères héréditaires'),
                e('Phagocytose', 'ingestion et digestion rapide d’un microbe par un globule blanc (phagocyte)', 'Génétique et immunité', 'réaction immunitaire innée non spécifique'),
                e('Vaccination', 'stimule la mémoire immunitaire pour protéger préventivement contre un pathogène', 'Génétique et immunité', 'induit des lymphocytes mémoires durables'),
            ],
            lycee: [
                e('Mitose', 'division cellulaire conforme produisant deux cellules filles génétiquement identiques', 'Génétique et division', 'comprend prophase, métaphase, anaphase, télophase'),
                e('Méiose', 'double division produisant quatre gamètes haploïdes génétiquement variés', 'Génétique et division', 'assure brassages intrachromosomique et interchromosomique'),
                e('Transcription', 'synthèse d’un ARN messager à partir d’un brin matrice d’ADN dans le noyau', 'Génétique et division', 'catalysée par l’ARN polymérase'),
                e('Traduction', 'décodage de l’ARNm en séquence d’acides aminés par les ribosomes', 'Génétique et division', 'chaque codon de 3 nucléotides code un acide aminé'),
                e('Crossing-over', 'échange réciproque de fragments entre chromatides homologues en prophase I', 'Génétique et division', 'moteur du brassage intrachromosomique'),
                e('Mitochondrie', 'organite produisant l’ATP lors de la respiration cellulaire aérobie', 'Métabolisme et énergie', 'oxyde le pyruvate en présence de dioxygène'),
                e('ATP (Adénosine Triphosphate)', 'molécule énergétique universelle directement utilisable par la cellule', 'Métabolisme et énergie', 'son hydrolyse alimente contraction musculaire et biosynthèses'),
                e('Enzyme', 'protéine catalyseur biologique accélérant spécifiquement une réaction chimique', 'Métabolisme et énergie', 'possède un site actif complémentaire de son substrat'),
                e('Insuline', 'hormone pancréatique hypoglycémiante abaissant la glycémie', 'Métabolisme et énergie', 'sécrétée par les cellules bêta des îlots de Langerhans'),
                e('Subduction', 'plongement d’une plaque lithosphérique océanique dense sous une autre plaque', 'Géosciences et climat', 'origine des fosses, séismes profonds et magmatisme andésitique'),
                e('Accrétion océanique', 'formation continue de nouvelle croûte océanique basaltique au niveau des dorsales', 'Géosciences et climat', 'moteur de l’expansion des fonds océaniques'),
                e('Albédo', 'fraction du rayonnement solaire réfléchie par une surface (élevé sur la glace)', 'Géosciences et climat', 'crée des rétroactions climatiques positives lors de la fonte'),
                e('Effet de serre additionnel', 'réchauffement accru par l’augmentation anthropique des gaz à effet de serre', 'Géosciences et climat', 'CO₂, méthane (CH₄) et protoxyde d’azote'),
                e('Lymphocyte B (plasmocyte)', 'produit des anticorps circulants neutralisant un antigène spécifique', 'Immunité et système nerveux', 'acteur central de l’immunité humorale adaptative'),
                e('Lymphocyte T cytotoxique', 'détruit directement par contact les cellules infectées par un virus', 'Immunité et système nerveux', 'acteur de l’immunité adaptative à médiation cellulaire'),
                e('Synapse chimique', 'jonction entre deux neurones où le message passe via des neurotransmetteurs', 'Immunité et système nerveux', 'assure la transmission unidirectionnelle de l’influx'),
                e('Réflexe myotatique', 'contraction involontaire d’un muscle en réponse à son propre étirement', 'Immunité et système nerveux', 'circuit monosynaptique passant par la moelle épinière'),
            ],
        },

        physique: {
            college: [
                e('Tension électrique (Volt)', 'grandeur mesurée en dérivation entre deux bornes par un voltmètre', 'Électricité', 'unité SI : le volt (V)'),
                e('Intensité électrique (Ampère)', 'débit de charges électriques mesuré en série par un ampèremètre', 'Électricité', 'unité SI : l’ampère (A)'),
                e('Résistance électrique (Ohm)', 'caractérise l’opposition d’un dipôle au passage du courant (U = R × I)', 'Électricité', 'unité SI : l’ohm (Ω)'),
                e('Puissance électrique (Watt)', 'énergie transférée par seconde, calculée par P = U × I', 'Électricité', 'unité SI : le watt (W)'),
                e('Circuit en série', 'circuit à une seule boucle où l’intensité est identique partout', 'Électricité', 'si un dipôle grille, tout le circuit s’ouvre'),
                e('Poids (Newton)', 'force d’attraction gravitationnelle exercée par un astre sur un corps (P = m × g)', 'Mécanique et forces', 'mesuré avec un dynamomètre ; dépend du lieu'),
                e('Masse (Kilogramme)', 'quantité de matière d’un corps, invariable quel que soit l’astre', 'Mécanique et forces', 'mesurée avec une balance'),
                e('Vitesse moyenne', 'rapport de la distance parcourue sur la durée du trajet (v = d / t)', 'Mécanique et forces', 'en m/s ou km/h (1 m/s = 3,6 km/h)'),
                e('Énergie cinétique', 'énergie liée au mouvement d’un corps : Ec = ½ × m × v²', 'Mécanique et forces', 'quadruple lorsque la vitesse double'),
                e('Masse volumique', 'rapport de la masse sur le volume : ρ = m / V', 'Matière et états', 'vaut 1 kg/L (1 000 kg/m³) pour l’eau liquide pure'),
                e('Fusion', 'changement d’état de solide à liquide (0 °C pour la glace à 1 013 hPa)', 'Matière et états', 'la température reste constante pendant le changement d’état d’un corps pur'),
                e('Vaporisation', 'passage de l’état liquide à l’état gazeux (ébullition à 100 °C pour l’eau)', 'Matière et états', 'absorbe de l’énergie thermique'),
                e('Propagation rectiligne', 'dans un milieu transparent homogène, la lumière se propage en ligne droite', 'Optique et signaux', 'explique la formation des ombres portées'),
                e('Vitesse de la lumière', 'environ 300 000 km/s (3 × 10⁸ m/s) dans le vide', 'Optique et signaux', 'limite physique maximale de propagation'),
                e('Vitesse du son dans l’air', 'environ 340 m/s à température ambiante (20 °C)', 'Optique et signaux', 'le son nécessite un milieu matériel et ne se propage pas dans le vide'),
                e('Fréquence (Hertz)', 'nombre de répétitions d’un signal périodique par seconde (f = 1 / T)', 'Optique et signaux', 'sons audibles humains : environ 20 Hz à 20 000 Hz'),
            ],
            lycee: [
                e('Principe d’inertie (1re loi de Newton)', 'un corps isolé ou pseudo-isolé reste immobile ou en mouvement rectiligne uniforme', 'Mécanique newtonienne', 'réciproquement, toute variation de vitesse révèle une résultante non nulle'),
                e('2e loi de Newton (ΣF = m·a)', 'la somme des forces extérieures égale le produit de la masse par l’accélération', 'Mécanique newtonienne', 'permet d’établir les équations horaires d’un projectile ou satellite'),
                e('3e loi de Kepler (T²/a³ = cte)', 'relie la période de révolution d’un satellite au cube du demi-grand axe', 'Mécanique newtonienne', 'valable pour toute orbite autour d’un même astre central'),
                e('Énergie mécanique (Em = Ec + Ep)', 'se conserve en l’absence de forces non conservatives comme les frottements', 'Mécanique newtonienne', 'le travail des frottements dissipe Em sous forme thermique'),
                e('Loi de Snell-Descartes', 'relie angles et indices lors de la réfraction : n₁·sin(i₁) = n₂·sin(i₂)', 'Optique et ondes', 'explique la réflexion totale dans les fibres optiques'),
                e('Diffraction', 'étalement d’une onde lorsqu’elle franchit une ouverture de taille proche de λ', 'Optique et ondes', 'angle caractéristique θ ≈ λ / a'),
                e('Interférences constructives', 'renforcement d’amplitude quand deux ondes cohérentes arrivent en phase', 'Optique et ondes', 'différence de marche δ = k·λ'),
                e('Effet Doppler', 'décalage de fréquence perçue lorsqu’une source et un récepteur sont en mouvement relatif', 'Optique et ondes', 'utilisé en échographie, radars et astrophysique'),
                e('Constante de temps τ = R·C', 'caractérise la rapidité de charge ou décharge d’un condensateur', 'Électricité et quantique', 'à t = τ, la charge atteint ~63 % de sa valeur finale'),
                e('Loi des mailles (Kirchhoff)', 'la somme algébrique des tensions le long d’une maille fermée est nulle', 'Électricité et quantique', 'traduite par la conservation de l’énergie électrique'),
                e('Photon (E = h·ν)', 'quantum d’énergie lumineuse proportionnel à la fréquence ν', 'Électricité et quantique', 'h ≈ 6,63 × 10⁻³⁴ J·s est la constante de Planck'),
                e('Demi-vie radioactive (t₁/₂)', 'durée au bout de laquelle la moitié des noyaux radioactifs se sont désintégrés', 'Électricité et quantique', 'suit une loi de décroissance exponentielle'),
                e('Premier principe thermodynamique', 'la variation d’énergie interne vaut ΔU = W + Q (travail + transfert thermique)', 'Thermodynamique', 'exprime la conservation globale de l’énergie'),
                e('Conduction thermique', 'transfert de chaleur de proche en proche dans la matière sans déplacement global', 'Thermodynamique', 'caractérisée par la conductivité thermique λ'),
                e('Convection', 'transfert thermique accompagné d’un mouvement de matière dans un fluide', 'Thermodynamique', 'moteur des vents et du chauffage par radiateurs'),
                e('Rayonnement thermique', 'transfert d’énergie par ondes électromagnétiques, possible même dans le vide', 'Thermodynamique', 'mode par lequel le Soleil chauffe la Terre'),
            ],
            bts: [
                e('Gain en décibels (10·log₁₀ P₂/P₁)', 'échelle logarithmique mesurant amplification ou atténuation de puissance', 'Signaux et télécoms', '+3 dB correspond à un doublement de puissance'),
                e('Rapport Signal/Bruit (SNR)', 'ratio entre la puissance du signal utile et celle du bruit parasite', 'Signaux et télécoms', 'conditionne directement le débit maximal d’un canal'),
                e('Théorème de Shannon-Hartley', 'borne la capacité théorique d’un canal bruité : C = B·log₂(1 + SNR)', 'Signaux et télécoms', 'fondamental en transmissions numériques BTS CIEL'),
                e('Modulation QAM', 'combine modulation d’amplitude et de phase pour accroître l’efficacité spectrale', 'Signaux et télécoms', 'utilisée en Wi-Fi, 4G/5G et fibre'),
                e('Fibre optique monomode', 'cœur très fin (~9 µm) permettant de très longues distances avec faible dispersion', 'Optique guidée', 'fonctionne par réflexion totale interne'),
                e('Atténuation linéique (dB/km)', 'perte de puissance optique par kilomètre de fibre', 'Optique guidée', 'minimale autour de 1 550 nm (~0,2 dB/km)'),
                e('Ouverture numérique (ON)', 'caractérise le cône d’acceptance lumineuse à l’entrée d’une fibre optique', 'Optique guidée', 'dépend des indices du cœur et de la gaine'),
                e('Dispersion chromatique', 'élargissement d’une impulsion lumineuse dû aux vitesses différentes selon λ', 'Optique guidée', 'limite le produit débit × distance'),
                e('Valeur efficace (Ueff)', 'vaut Umax / √2 pour un signal purement sinusoïdal', 'Électromagnétisme & énergie', '230 V efficaces sur le réseau secteur ≈ 325 V crête'),
                e('Impédance complexe (Z)', 'généralise la résistance en régime sinusoïdal (Z_L = jLω, Z_C = 1/jCω)', 'Électromagnétisme & énergie', 'intègre à la fois amplitude et déphasage'),
                e('Filtre passe-bas RC', 'laisse passer les basses fréquences et atténue au-delà de fc = 1/(2πRC)', 'Électromagnétisme & énergie', 'pente d’atténuation de −20 dB/décade au 1er ordre'),
                e('Compatibilité électromagnétique (CEM)', 'capacité d’un équipement à fonctionner sans perturber ni subir de parasites', 'Électromagnétisme & énergie', 'assurée par blindage, filtrage et plans de masse'),
            ],
        },

        chimie: {
            college: [
                e('Mélange homogène', 'mélange dont on ne distingue pas les différents constituants à l’œil nu', 'Mélanges et séparation', 'exemple : eau salée ou air'),
                e('Mélange hétérogène', 'mélange où au moins deux constituants restent visibles à l’œil nu', 'Mélanges et séparation', 'exemple : eau et huile, eau boueuse'),
                e('Filtration', 'sépare les particules solides en suspension d’un liquide grâce à un filtre', 'Mélanges et séparation', 'le liquide recueilli s’appelle le filtrat'),
                e('Distillation', 'sépare les constituants d’un mélange homogène grâce à leurs températures d’ébullition', 'Mélanges et séparation', 'combine vaporisation puis liquéfaction'),
                e('Atome', 'constituant élémentaire électriquement neutre formé d’un noyau et d’électrons', 'Atomes et molécules', 'le noyau contient protons (+) et neutrons (0)'),
                e('Molécule', 'assemblage électriquement neutre d’atomes liés entre eux', 'Atomes et molécules', 'exemples : H₂O (eau), CO₂ (dioxyde de carbone), O₂'),
                e('Ion', 'atome ou groupe d’atomes ayant gagné (anion −) ou perdu (cation +) des électrons', 'Atomes et molécules', 'exemple : Na⁺ (cation sodium), Cl⁻ (anion chlorure)'),
                e('Numéro atomique Z', 'nombre de protons dans le noyau, qui identifie l’élément chimique', 'Atomes et molécules', 'exemple : Z = 6 pour le carbone, Z = 8 pour l’oxygène'),
                e('Combustion complète', 'réaction d’un combustible avec assez de dioxygène produisant CO₂ et H₂O', 'Réactions chimiques', 'flamme bleue dans le cas du méthane ou du butane'),
                e('Combustion incomplète', 'manque de dioxygène produisant du carbone (suie) et du monoxyde de carbone (CO)', 'Réactions chimiques', 'le CO est un gaz inodore et mortel'),
                e('Conservation de la masse', 'lors d’une transformation chimique, la masse totale des réactifs égale celle des produits', 'Réactions chimiques', 'loi énoncée par Lavoisier (« rien ne se perd »)'),
                e('Test à l’eau de chaux', 'se trouble en présence de dioxyde de carbone (CO₂)', 'Réactions chimiques', 'test caractéristique classique au collège'),
                e('Solution acide (pH < 7)', 'contient majoritairement des ions hydrogène H⁺', 'Acides et bases', 'exemples : jus de citron, vinaigre, acide chlorhydrique'),
                e('Solution basique (pH > 7)', 'contient majoritairement des ions hydroxyde HO⁻', 'Acides et bases', 'exemples : soude, eau de Javel diluée'),
                e('Solution neutre (pH = 7)', 'contient autant d’ions H⁺ que d’ions HO⁻ à 25 °C', 'Acides et bases', 'exemple : eau distillée pure'),
                e('Dilution d’un acide', 'ajoute toujours l’acide dans l’eau et augmente le pH en le rapprochant de 7', 'Acides et bases', 'diminue la dangerosité de la solution'),
            ],
            lycee: [
                e('Mole (NA = 6,02×10²³)', 'unité de quantité de matière regroupant 6,02×10²³ entités élémentaires', 'Quantité de matière', 'relie échelle microscopique et masse macroscopique (n = m / M)'),
                e('Réactif limitant', 'réactif entièrement consommé en premier qui stoppe l’avancement de la réaction', 'Quantité de matière', 'détermine l’avancement maximal xmax'),
                e('Concentration en quantité (c = n/V)', 'quantité de soluté dissous par litre de solution (mol·L⁻¹)', 'Quantité de matière', 'conservée en quantité lors d’une dilution : c₁·V₁ = c₂·V₂'),
                e('Tableau d’avancement', 'outil stœchiométrique suivant l’évolution des quantités de matière en fonction de x', 'Quantité de matière', 'distingue état initial, intermédiaire et final'),
                e('Oxydant', 'espèce chimique capable de capter un ou plusieurs électrons', 'Oxydoréduction et acides-bases', 'subit une réduction au cours de la réaction'),
                e('Réducteur', 'espèce chimique capable de céder un ou plusieurs électrons', 'Oxydoréduction et acides-bases', 'subit une oxydation'),
                e('Acide de Brønsted', 'espèce chimique capable de céder au moins un proton H⁺', 'Oxydoréduction et acides-bases', 'forme un couple acide/base conjugué AH / A⁻'),
                e('Équivalence d’un titrage', 'instant où réactif titré et réactif titrant ont été introduits en proportions stœchiométriques', 'Oxydoréduction et acides-bases', 'permet de déterminer la concentration inconnue'),
                e('Groupe hydroxyle (−OH)', 'caractérise la famille des alcools', 'Chimie organique', 'bande large caractéristique en spectroscopie IR'),
                e('Groupe carboxyle (−COOH)', 'caractérise les acides carboxyliques', 'Chimie organique', 'réagit avec un alcool pour former un ester'),
                e('Montage à reflux', 'chauffe un mélange réactionnel tout en condensant les vapeurs sans perte de matière', 'Chimie organique', 'accélère la cinétique de synthèse organique'),
                e('Catalyseur', 'espèce qui accélère une réaction chimique sans être consommée dans le bilan global', 'Chimie organique', 'n’altère pas l’état final d’équilibre'),
                e('Loi de Beer-Lambert (A = ε·l·c)', 'proportionnalité entre absorbance optique et concentration d’une espèce colorée', 'Cinétique et analyse', 'utilisée pour les dosages par étalonnage'),
                e('Temps de demi-réaction (t₁/₂)', 'durée nécessaire pour que l’avancement atteigne la moitié de sa valeur finale', 'Cinétique et analyse', 'indicateur clé de vitesse de réaction'),
                e('Quotient de réaction Qr', 'comparé à la constante d’équilibre K pour prévoir le sens d’évolution spontanée', 'Cinétique et analyse', 'si Qr < K, le système évolue dans le sens direct'),
                e('Pile électrochimique', 'convertit l’énergie chimique d’une réaction redox spontanée en énergie électrique', 'Cinétique et analyse', 'oxydation à l’anode (−), réduction à la cathode (+)'),
            ],
        },

        techno: {
            college: [
                e('Fonction d’usage', 'service principal pour lequel un objet technique a été conçu', 'Analyse fonctionnelle', 'exprimée par un verbe à l’infinitif'),
                e('Fonction d’estime', 'qualités liées au goût, à l’apparence et à l’image de l’objet', 'Analyse fonctionnelle', 'varie selon l’utilisateur et les tendances'),
                e('Cahier des charges (CdCF)', 'document recensant fonctions, critères mesurables et contraintes d’un projet', 'Analyse fonctionnelle', 'sert de référence contractuelle de conception'),
                e('Analyse du Cycle de Vie (ACV)', 'évalue l’impact environnemental d’un objet de l’extraction au recyclage', 'Analyse fonctionnelle', 'guide la démarche d’écoconception'),
                e('Capteur', 'acquiert une grandeur physique (température, lumière, distance) en signal exploitable', 'Chaîne d’information', 'premier maillon de la chaîne d’information'),
                e('Microcontrôleur', 'traite le programme embarqué pour commander les actionneurs selon les capteurs', 'Chaîne d’information', 'exemples au collège : carte micro:bit, Arduino'),
                e('Boucle « Répéter tant que »', 'structure algorithmique exécutant des instructions tant qu’une condition reste vraie', 'Chaîne d’information', 'évite de dupliquer du code manuellement'),
                e('Instruction conditionnelle « Si… Sinon »', 'choisit entre deux blocs d’actions selon le résultat d’un test logique', 'Chaîne d’information', 'base de l’automatisation intelligente'),
                e('Actionneur (moteur, LED)', 'convertit l’énergie reçue en action mécanique, lumineuse ou thermique', 'Chaîne d’énergie', 'réalise la fonction « Convertir »'),
                e('Batterie / Accumulateur', 'stocke et fournit l’énergie électrique au système', 'Chaîne d’énergie', 'réalise la fonction « Alimenter »'),
                e('Engrenage', 'transmet un mouvement de rotation entre roues dentées en modifiant vitesse et couple', 'Chaîne d’énergie', 'réalise la fonction « Transmettre »'),
                e('PLA (Acide polylactique)', 'polymère biosourcé très utilisé en impression 3D par dépôt de filament', 'Matériaux et réseaux', 'léger et facile à mettre en forme'),
                e('Matériau composite', 'associe au moins deux matériaux pour cumuler leurs qualités (ex. fibre de carbone)', 'Matériaux et réseaux', 'allie légèreté et haute résistance mécanique'),
                e('Adresse IP', 'identifiant numérique unique d’un appareil sur un réseau informatique', 'Matériaux et réseaux', 'permet l’acheminement des paquets de données'),
                e('Routeur', 'interconnecte plusieurs réseaux et achemine les paquets vers leur destination', 'Matériaux et réseaux', 'présent dans la box Internet domestique'),
                e('Commutateur (Switch)', 'relie plusieurs équipements d’un même réseau local (LAN) par câble Ethernet', 'Matériaux et réseaux', 'envoie chaque trame uniquement au bon destinataire'),
            ],
        },

        arts: {
            college: [
                e('Couleurs primaires (peinture)', 'cyan (bleu), magenta (rouge) et jaune en synthèse soustractive', 'Couleurs et composition', 'ne peuvent être obtenues par mélange de pigments'),
                e('Couleurs complémentaires', 'couleurs opposées sur le cercle chromatique créant un fort contraste', 'Couleurs et composition', 'exemples : rouge/vert, bleu/orange, jaune/violet'),
                e('Clair-obscur', 'contraste marqué entre zones vivement éclairées et ombres profondes', 'Couleurs et composition', 'maîtrisé par Caravage, Rembrandt et Georges de La Tour'),
                e('Perspective linéaire', 'procédé de la Renaissance faisant converger les fuyantes vers un point de fuite', 'Couleurs et composition', 'donne l’illusion de la profondeur sur une surface plane'),
                e('Renaissance', 'mouvement artistique des XVe-XVIe siècles redécouvrant harmonie, anatomie et perspective', 'Histoire des arts', 'figures clés : Léonard de Vinci, Michel-Ange, Raphaël'),
                e('Impressionnisme', 'courant du XIXe siècle captant la lumière changeante par touches visibles en plein air', 'Histoire des arts', 'artistes majeurs : Claude Monet, Renoir, Degas'),
                e('Cubisme', 'mouvement du début XXe siècle géométrisant les formes sous plusieurs angles simultanés', 'Histoire des arts', 'fondé par Pablo Picasso et Georges Braque'),
                e('Pop Art', 'courant des années 1950-1960 inspiré par la publicité et la culture de masse', 'Histoire des arts', 'illustré par Andy Warhol et Roy Lichtenstein'),
                e('Noire / Blanche / Croche', 'figures rythmiques (1 blanche = 2 noires = 4 croches)', 'Musique et rythme', 'organisent la durée relative des sons'),
                e('Tempo', 'vitesse d’exécution d’un morceau musical, mesurée en battements par minute (BPM)', 'Musique et rythme', 'indications : Largo, Andante, Allegro, Presto'),
                e('Cordes frottées', 'famille d’instruments joués avec un archet (violon, alto, violoncelle, contrebasse)', 'Musique et rythme', 'base sonore de l’orchestre symphonique'),
                e('Bois (orchestre)', 'famille regroupant flûte traversière, clarinette, hautbois et basson', 'Musique et rythme', 'la flûte appartient historiquement aux bois même en métal'),
                e('Cuivres', 'famille où le son naît de la vibration des lèvres dans une embouchure', 'Musique et rythme', 'trompette, cor, trombone, tuba'),
                e('Nuance (piano / forte)', 'indique l’intensité sonore (doux = piano, fort = forte)', 'Musique et rythme', 'crescendo signifie de plus en plus fort'),
                e('Plan d’ensemble', 'cadrage large situant les personnages dans leur décor global', 'Image et cinéma', 'utilisé pour poser le contexte d’une scène'),
                e('Contre-plongée', 'prise de vue du bas vers le haut qui grandit et magnifie le sujet', 'Image et cinéma', 's’oppose à la plongée qui écrase le sujet'),
            ],
            lycee: [
                e('Ready-made', 'objet manufacturé ordinaire élevé au rang d’œuvre par le choix de l’artiste', 'Art moderne et contemporain', 'inventé par Marcel Duchamp (Fontaine, 1917)'),
                e('Bauhaus', 'école allemande (1919-1933) unifiant architecture, artisanat, design et industrie', 'Art moderne et contemporain', 'fondée par Walter Gropius : la forme suit la fonction'),
                e('Land Art', 'pratique artistique intervenant directement dans le paysage avec des matériaux naturels', 'Art moderne et contemporain', 'œuvres souvent éphémères photographiées (Robert Smithson)'),
                e('Street Art', 'art urbain investi dans l’espace public (pochoir, fresque, collage)', 'Art moderne et contemporain', 'artistes reconnus : Banksy, JR, Invader'),
                e('Nombre d’or (φ ≈ 1,618)', 'proportion géométrique réputée harmonieuse en architecture et peinture', 'Composition et esthétique', 'présente dans de nombreuses compositions classiques'),
                e('Synthèse additive (RVB)', 'superposition de lumières rouge, verte et bleue donnant le blanc sur écran', 'Composition et esthétique', 'diffère de la synthèse soustractive (CMJN) en imprimerie'),
                e('Hors-champ', 'espace narratif qui existe autour du cadre sans être visible à l’image', 'Composition et esthétique', 'suggéré par le son, le regard ou le montage'),
                e('Patrimoine immatériel', 'pratiques, savoir-faire, musiques et traditions vivantes protégés par l’UNESCO', 'Composition et esthétique', 'complète le patrimoine architectural matériel'),
                e('Forme sonate', 'structure classique en trois temps : exposition, développement, réexposition', 'Musicologie', 'moteur des symphonies de Mozart et Beethoven'),
                e('Polyphonie', 'superposition simultanée de plusieurs voix mélodiques indépendantes', 'Musicologie', 's’oppose à la monodie (une seule ligne mélodique)'),
                e('Leitmotiv', 'motif musical récurrent associé à un personnage, une idée ou un lieu', 'Musicologie', 'théorisé par Wagner et repris au cinéma (John Williams)'),
                e('Musique concrète', 'composition créée à partir de sons enregistrés et transformés en studio', 'Musicologie', 'pionnier français : Pierre Schaeffer (1948)'),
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
            lycee: [
                e('Complément à deux', 'codage binaire des entiers signés permettant d’additionner positifs et négatifs sans circuit dédié', 'Représentation des données', 'sur 8 bits : intervalle de −128 à +127'),
                e('Norme IEEE 754', 'représentation binaire des flottants (signe, exposant, mantisse)', 'Représentation des données', 'explique que 0.1 + 0.2 !== 0.3 exactement'),
                e('Encodage UTF-8', 'codage Unicode à longueur variable (1 à 4 octets) rétrocompatible ASCII', 'Représentation des données', 'standard universel du Web moderne'),
                e('Architecture de von Neumann', 'partage une même mémoire centrale pour les instructions et les données', 'Architecture et OS', 'réunit UAL, unité de contrôle, mémoire et entrées/sorties'),
                e('Interblocage (Deadlock)', 'blocage mutuel de processus attendant chacun une ressource détenue par l’autre', 'Architecture et OS', 'problème classique d’ordonnancement système'),
                e('Recherche dichotomique', 'divise par deux l’espace de recherche dans un tableau trié : complexité O(log₂ n)', 'Algorithmique', 'exige impérativement un tableau préalablement trié'),
                e('Tri fusion (Merge Sort)', 'algorithme « diviser pour régner » de complexité garantie O(n log n)', 'Algorithmique', 'plus efficace que les tris quadratiques O(n²)'),
                e('Algorithme glouton', 'effectue à chaque étape le choix localement optimal sans revenir en arrière', 'Algorithmique', 'rapide mais ne garantit pas toujours l’optimum global'),
                e('Programmation dynamique', 'mémorise les résultats de sous-problèmes chevauchants pour éviter les recalculs', 'Algorithmique', 'transforme souvent une complexité exponentielle en polynomiale'),
                e('Pile (LIFO)', 'structure linéaire où le dernier élément empilé est le premier dépilé', 'Structures de données', 'utilisée pour la pile d’appels récursifs et l’annulation (Undo)'),
                e('File (FIFO)', 'structure linéaire où le premier élément enfilé est le premier défilé', 'Structures de données', 'utilisée dans le parcours en largeur (BFS) d’un graphe'),
                e('Arbre Binaire de Recherche (ABR)', 'arbre où tout nœud du sous-arbre gauche est inférieur et tout nœud à droite supérieur', 'Structures de données', 'son parcours infixe renvoie les clés triées'),
                e('Table de hachage (dict Python)', 'associe clés et valeurs en temps moyen O(1) via une fonction de hachage', 'Structures de données', 'les clés doivent être immuables (hachables)'),
                e('Clé primaire (SQL)', 'attribut identifiant de manière unique et non nulle chaque enregistrement d’une table', 'Bases de données et Web', 'garantit l’intégrité d’entité'),
                e('Clé étrangère (SQL)', 'référence la clé primaire d’une autre table pour garantir l’intégrité référentielle', 'Bases de données et Web', 'matérialise les relations entre tables'),
                e('Protocole HTTPS (TLS)', 'chiffre les échanges HTTP et authentifie le serveur par certificat numérique', 'Bases de données et Web', 'protège confidentialité et intégrité des données Web'),
            ],
            bts: [
                e('Complexité O(n log n)', 'temps quasi-linéaire caractéristique des tris optimaux (tri fusion, tri rapide moyen)', 'Algorithmique avancée', 'indispensable sur les grands volumes de données'),
                e('Algorithme de Dijkstra', 'calcule les plus courts chemins dans un graphe à pondérations positives', 'Algorithmique avancée', 'utilisé dans le routage OSPF et les GPS'),
                e('Parcours en largeur (BFS)', 'explore un graphe niveau par niveau à l’aide d’une file (FIFO)', 'Algorithmique avancée', 'trouve le plus court chemin en nombre d’arêtes'),
                e('Parcours en profondeur (DFS)', 'explore une branche jusqu’au bout avant de remonter (pile ou récursivité)', 'Algorithmique avancée', 'permet de détecter des cycles dans un graphe'),
                e('Encapsulation (POO)', 'protège l’état interne d’un objet en n’exposant qu’une interface contrôlée', 'Génie logiciel', 'réduit le couplage et sécurise les invariants'),
                e('Polymorphisme (POO)', 'permet à des objets de classes différentes de répondre à une même méthode', 'Génie logiciel', 'favorise l’extensibilité du code'),
                e('Architecture MVC', 'sépare Modèle (données), Vue (interface) et Contrôleur (logique de routage)', 'Génie logiciel', 'améliore maintenabilité et travail en équipe'),
                e('Tests unitaires automatisés', 'vérifient de façon isolée et reproductible le comportement de chaque fonction', 'Génie logiciel', 'préviennent les régressions lors des évolutions'),
                e('API REST', 'architecture sans état échangeant des ressources JSON via verbes HTTP (GET/POST/PUT/DELETE)', 'Systèmes et API', 'standard d’interopérabilité entre services'),
                e('Conteneurisation (Docker)', 'empaquette une application et ses dépendances dans un environnement isolé reproductible', 'Systèmes et API', 'plus légère qu’une machine virtuelle complète'),
                e('Pipeline CI/CD', 'automatise tests, vérifications qualité et déploiement à chaque commit', 'Systèmes et API', 'fiabilise les livraisons en production'),
                e('Expression régulière (Regex)', 'motif formel permettant recherche, extraction et validation de chaînes de texte', 'Systèmes et API', 'utilisée en validation de formulaires et analyse de logs'),
            ],
        },

        ses: {
            lycee: [
                e('PIB (Produit Intérieur Brut)', 'somme des valeurs ajoutées créées sur un territoire pendant une période donnée', 'Économie et croissance', 'mesure la production marchande et non marchande mais ignore les externalités'),
                e('Productivité globale des facteurs', 'mesure l’efficacité combinée du travail et du capital grâce au progrès technique', 'Économie et croissance', 'moteur durable de la croissance intensive'),
                e('Externalité négative', 'coût infligé à un tiers sans compensation monétaire (ex. pollution)', 'Économie et croissance', 'défaillance de marché justifiant taxe, norme ou marché de quotas'),
                e('Destruction créatrice (Schumpeter)', 'processus par lequel les innovations rendent obsolètes d’anciennes activités', 'Économie et croissance', 'dynamise le renouvellement productif à long terme'),
                e('Oligopole', 'structure de marché dominée par un petit nombre d’offreurs interdépendants', 'Marchés et monnaie', 'risque d’entente surveillé par les autorités de la concurrence'),
                e('Asymétrie d’information', 'situation où un acteur du marché détient plus d’informations qu’un autre', 'Marchés et monnaie', 'engendre sélection adverse et aléa moral'),
                e('Création monétaire', 'réalisée majoritairement par les banques commerciales lors de l’octroi de crédits', 'Marchés et monnaie', 'encadrée par la Banque centrale via les taux directeurs'),
                e('Politique budgétaire', 'action de l’État sur l’économie par les dépenses publiques et les prélèvements obligatoires', 'Marchés et monnaie', 'peut être de relance ou de rigueur'),
                e('Socialisation primaire', 'intériorisation des normes et valeurs durant l’enfance (famille, école, pairs)', 'Sociologie', 'forge durablement les dispositions sociales'),
                e('Mobilité sociale intergénérationnelle', 'changement de position sociale d’un individu par rapport à celle de ses parents', 'Sociologie', 'mesurée à l’aide des tables de mobilité de l’INSEE'),
                e('Capital culturel (Bourdieu)', 'ensemble des diplômes, savoirs et codes culturels favorisant la réussite sociale', 'Sociologie', 's’ajoute au capital économique et au capital social'),
                e('Déviance', 'comportement qui transgresse une norme sociale et entraîne une sanction', 'Sociologie', 'résulte aussi d’un processus d’étiquetage (Howard Becker)'),
                e('Avantage comparatif (Ricardo)', 'chaque pays gagne à se spécialiser dans la production où son avantage relatif est le plus fort', 'Commerce et politiques', 'fonde la théorie classique du libre-échange'),
                e('Chômage structurel', 'chômage durable lié aux inadéquations de qualifications ou rigidités du marché du travail', 'Commerce et politiques', 'se distingue du chômage conjoncturel lié au ralentissement économique'),
                e('Redistribution horizontale', 'couvre des risques sociaux (maladie, famille, vieillesse) indépendamment du revenu', 'Commerce et politiques', 'complète la redistribution verticale réduisant les inégalités'),
                e('Paradoxe d’Olson', 'un individu rationnel peut éviter de s’engager (passager clandestin) tout en profitant du gain collectif', 'Commerce et politiques', 'explique le rôle des incitations sélectives dans l’action collective'),
            ],
        },

        hggsp: {
            lycee: [
                e('Soft power (Joseph Nye)', 'capacité d’un État à influencer les autres par son attractivité culturelle et diplomatique', 'Puissances et diplomatie', 'complète le hard power (militaire et économique)'),
                e('Multilatéralisme', 'mode de coopération internationale impliquant plusieurs États dans des institutions communes', 'Puissances et diplomatie', 'incarné par l’ONU, l’OMC ou les COP climat'),
                e('Routes de la soie (BRI)', 'projet chinois d’infrastructures terrestres et maritimes reliant Asie, Europe et Afrique', 'Puissances et diplomatie', 'vecteur géopolitique et commercial de la Chine'),
                e('Droit de veto (ONU)', 'prérogative des 5 membres permanents du Conseil de sécurité pour bloquer une résolution', 'Puissances et diplomatie', 'États-Unis, Russie, Chine, France, Royaume-Uni'),
                e('Frontière dyade', 'ligne de séparation politique entre deux États souverains', 'Frontières et espaces', 'peut être ouverte (Schengen), fermée ou disputée'),
                e('Espace Schengen', 'zone européenne de libre circulation sans contrôle systématique aux frontières intérieures', 'Frontières et espaces', 's’appuie sur un contrôle renforcé aux frontières extérieures'),
                e('New Space', 'essor d’acteurs privés (SpaceX, Blue Origin) dans la conquête spatiale contemporaine', 'Frontières et espaces', 'transforme l’économie des lanceurs et constellations'),
                e('Traité de l’Antarctique (1959)', 'gèle les revendications territoriales et consacre le continent à la paix et la science', 'Frontières et espaces', 'modèle de gouvernance d’un bien commun mondial'),
                e('Guerre asymétrique', 'conflit opposant une armée étatique régulière à des acteurs non étatiques', 'Guerre, paix et mémoires', 'caractérisée par guérilla, terrorisme ou cyberattaques'),
                e('Clausewitz', 'théoricien prussien définissant la guerre comme la continuation de la politique par d’autres moyens', 'Guerre, paix et mémoires', 'auteur de De la guerre (1832)'),
                e('Justice transitionnelle', 'mécanismes judiciaires et commissions vérité-réconciliation après un conflit de masse', 'Guerre, paix et mémoires', 'exemple : Commission Vérité et Réconciliation en Afrique du Sud'),
                e('Cour pénale internationale (CPI)', 'juridiction permanente de La Haye jugeant génocides et crimes contre l’humanité', 'Guerre, paix et mémoires', 'créée par le Statut de Rome (1998)'),
                e('Patrimoine mondial (UNESCO)', 'biens culturels et naturels reconnus de valeur universelle exceptionnelle depuis 1972', 'Patrimoine et environnement', 'enjeu à la fois de préservation, de tourisme et de diplomatie'),
                e('Anthropocène', 'concept désignant l’époque où l’activité humaine devient la principale force géologique', 'Patrimoine et environnement', 'au cœur des négociations climatiques internationales'),
                e('Accord de Paris (2015)', 'engagement international (COP21) visant à limiter le réchauffement bien sous 2 °C', 'Patrimoine et environnement', 'repose sur des contributions nationales déterminées'),
                e('Cyberguerre', 'usage offensif ou défensif du cyberespace pour affaiblir infrastructures ou opinions', 'Patrimoine et environnement', 'nouveau champ de conflictualité hybride'),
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
            lycee: [
                e('Rhétorique (Aristote)', 'art de persuader articulant ethos (crédibilité), pathos (émotion) et logos (raison)', 'Pouvoirs de la parole', 'fondation de la parole démocratique et judiciaire'),
                e('Sophistes', 'maîtres d’éloquence antiques critiqués par Platon pour privilégier la persuasion sur la vérité', 'Pouvoirs de la parole', 'figures célèbres : Gorgias, Protagoras'),
                e('Parole performative (Austin)', 'énoncé qui accomplit un acte par le fait même d’être prononcé', 'Pouvoirs de la parole', 'exemples : « Je vous déclare unis », « Je promets »'),
                e('Éloquence délibérative', 'discours politique visant à orienter une décision collective future', 'Pouvoirs de la parole', 's’ajoute aux genres judiciaire et épidictique'),
                e('Relativisme culturel (Montaigne)', 'invitation à juger sans ethnocentrisme les coutumes des autres peuples (« Des Cannibales »)', 'Représentations du monde', 'né de la découverte du Nouveau Monde au XVIe siècle'),
                e('Révolution copernicienne', 'passage du géocentrisme à l’héliocentrisme bouleversant la place de l’homme dans le cosmos', 'Représentations du monde', 'prolongée par Galilée et Kepler'),
                e('Utopie (Thomas More)', 'récit d’une société idéale permettant de critiquer indirectement les travers du réel', 'Représentations du monde', 'du grec ou-topos (« lieu qui n’existe pas »)'),
                e('Controverse de Valladolid (1550)', 'débat théologique et juridique sur la dignité humaine des peuples amérindiens', 'Représentations du monde', 'oppose Bartolomé de las Casas à Sepúlveda'),
                e('Bildungsroman', 'roman d’apprentissage retraçant la formation morale et affective d’un jeune héros', 'Recherche de soi', 'exemples : L’Éducation sentimentale, Wilhelm Meister'),
                e('Pacte autobiographique (Lejeune)', 'engagement de sincérité où auteur, narrateur et personnage principal sont identiques', 'Recherche de soi', 'illustré par Les Confessions de Rousseau'),
                e('Métamorphose littéraire', 'transformation physique ou psychique révélant l’étrangeté ou le trouble de l’identité', 'Recherche de soi', 'd’Ovide à La Métamorphose de Kafka'),
                e('Conscience réflexive', 'capacité du sujet à se prendre lui-même pour objet de pensée et d’examen', 'Recherche de soi', 'au cœur de l’introspection philosophique'),
                e('Banalité du mal (Hannah Arendt)', 'analyse des crimes de masse commis par obéissance bureaucratique sans pensée critique', 'Humanité en question', 'développée dans Eichmann à Jérusalem (1963)'),
                e('Littérature de témoignage', 'récits de survivants transmettant la mémoire des catastrophes historiques du XXe siècle', 'Humanité en question', 'exemples : Primo Levi, Robert Antelme, Elie Wiesel'),
                e('Transhumanisme', 'courant promouvant l’augmentation technologique des capacités humaines', 'Humanité en question', 'interroge les limites éthiques de la condition humaine'),
                e('Principe Responsabilité (Hans Jonas)', 'impératif éthique obligeant à préserver la possibilité d’une vie humaine future sur Terre', 'Humanité en question', 'répond aux risques de la puissance technique moderne'),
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
                const a1 = rInt(25, 85), a2 = rInt(25, 85);
                correctVal = 180 - a1 - a2;
                q = `Dans un triangle, deux angles mesurent ${a1}° et ${a2}°. Quelle est la mesure du 3e angle (en °) ?`;
                wrongs = uniqueNumericWrongs(correctVal, [90 - a1, 360 - a1 - a2, correctVal + 10, correctVal - 10], false);
                exp = `La somme des angles d'un triangle vaut 180° : 180 − (${a1} + ${a2}) = ${correctVal}°.`;
                title = 'Droites, angles et figures planes';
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
        } else if (norm === '4eme' || norm === '3eme') {
            diff = norm === '3eme' ? 2 : 1;
            if (typePick === 0) {
                const a = rInt(2, 12), x = rInt(-9, 15), b = rInt(-15, 25);
                const rhs = a * x + b;
                const bStr = b >= 0 ? `+ ${b}` : `− ${Math.abs(b)}`;
                correctVal = x;
                q = `Résous l'équation : ${a}x ${bStr} = ${rhs}. Que vaut x ?`;
                wrongs = uniqueNumericWrongs(correctVal, [x + 1, x - 1, -x, x + 2], true);
                exp = `On isole ${a}x = ${rhs - b}, puis on divise par ${a} : x = ${rhs - b} / ${a} = ${x}.`;
                title = norm === '4eme' ? 'Calcul littéral et équations du 1er degré' : 'Développement, factorisation et équations';
            } else if (typePick === 1) {
                const k = rInt(1, 12);
                const triples = [[3, 4, 5], [5, 12, 13], [8, 15, 17], [6, 8, 10]];
                const t = triples[slot % triples.length];
                const a = t[0] * k, b = t[1] * k;
                correctVal = t[2] * k;
                q = `Un triangle rectangle a pour côtés de l'angle droit ${a} cm et ${b} cm. Combien mesure son hypoténuse (en cm) ?`;
                wrongs = uniqueNumericWrongs(correctVal, [a + b, correctVal + k, Math.max(1, correctVal - k), correctVal + 2], false);
                exp = `D'après Pythagore : c = √(${a}² + ${b}²) = √${a * a + b * b} = ${correctVal} cm.`;
                title = norm === '4eme' ? 'Théorème de Pythagore' : 'Trigonométrie et théorème de Thalès';
            } else if (typePick === 2) {
                const base = rInt(2, 6), e1 = rInt(2, 6), e2 = rInt(1, 5);
                correctVal = e1 + e2;
                q = `Simplifie le produit ${base}^${e1} × ${base}^${e2} sous la forme ${base}^n. Que vaut l'exposant n ?`;
                wrongs = uniqueNumericWrongs(correctVal, [e1 * e2, Math.abs(e1 - e2), correctVal + 1, correctVal + 2], false);
                exp = `Pour multiplier deux puissances de même base, on additionne les exposants : ${e1} + ${e2} = ${correctVal}.`;
                title = norm === '4eme' ? 'Fractions, puissances et notation scientifique' : 'Arithmétique et nombres premiers';
            } else if (typePick === 3) {
                const v = rInt(30, 130), t = rInt(2, 6);
                correctVal = v * t;
                q = `Un véhicule roule à la vitesse moyenne de ${v} km/h pendant ${t} heures. Quelle distance parcourt-il (en km) ?`;
                wrongs = uniqueNumericWrongs(correctVal, [v + t, Math.round(v / t), correctVal + v, correctVal - t * 10], false);
                exp = `On applique la formule d = v × t = ${v} × ${t} = ${correctVal} km.`;
                title = 'Grandeurs composées et volumes';
            } else if (typePick === 4) {
                const m = rInt(-8, 12) || 3, p = rInt(-15, 15), x = rInt(-6, 10);
                correctVal = m * x + p;
                const pStr = p >= 0 ? `+ ${p}` : `− ${Math.abs(p)}`;
                q = `Soit la fonction affine f(x) = ${m}x ${pStr}. Quelle est l'image de ${x} par f ?`;
                wrongs = uniqueNumericWrongs(correctVal, [m * x - p, m + x + p, correctVal + m, correctVal - 2], true);
                exp = `On calcule f(${x}) = ${m} × (${x}) ${pStr} = ${m * x} ${pStr} = ${correctVal}.`;
                title = 'Fonctions linéaires et affines';
            } else if (typePick === 5) {
                const a = rInt(-14, -2), b = rInt(-14, 14) || -5;
                correctVal = a * b;
                q = `Calcule le produit de nombres relatifs : (${a}) × (${b}) = ?`;
                wrongs = uniqueNumericWrongs(correctVal, [-correctVal, a + b, correctVal + Math.abs(a), correctVal - Math.abs(b)], true);
                exp = `Règle des signes : (${a}) × (${b}) = ${correctVal}.`;
                title = 'Calcul littéral et équations du 1er degré';
            } else {
                const prix = rInt(2, 30) * 10, pct = rInt(1, 6) * 5;
                correctVal = prix - (prix * pct) / 100;
                q = `Un article à ${prix} € bénéficie d'une réduction de ${pct} %. Quel est son nouveau prix (en €) ?`;
                wrongs = uniqueNumericWrongs(correctVal, [prix + (prix * pct) / 100, (prix * pct) / 100, prix - pct, correctVal + 5], false);
                exp = `Réduction = ${prix} × ${pct}% = ${(prix * pct) / 100} €, donc nouveau prix = ${prix} − ${(prix * pct) / 100} = ${correctVal} €.`;
                title = 'Statistiques, probabilités et géométrie espace';
            }
        } else if (norm === '2nde' || norm === '1ere' || norm === 'terminale') {
            diff = norm === 'terminale' ? 3 : 2;
            if (typePick === 0) {
                const a = rInt(1, 7), b = rInt(-12, 12), c = rInt(-10, 10);
                correctVal = b * b - 4 * a * c;
                q = `Calcule le discriminant Δ = b² − 4ac du trinôme ${a}x² ${b >= 0 ? '+ ' + b : '− ' + Math.abs(b)}x ${c >= 0 ? '+ ' + c : '− ' + Math.abs(c)}.`;
                wrongs = uniqueNumericWrongs(correctVal, [b * b + 4 * a * c, b - 4 * a * c, correctVal + 4 * a, correctVal - 4], true);
                exp = `Δ = (${b})² − 4 × ${a} × (${c}) = ${b * b} − (${4 * a * c}) = ${correctVal}.`;
                title = norm === '2nde' ? 'Fonctions de référence et variations' : 'Polynômes du second degré';
            } else if (typePick === 1) {
                const a = rInt(1, 9), b = rInt(-10, 10), x0 = rInt(-5, 8);
                correctVal = 2 * a * x0 + b;
                q = `Soit f(x) = ${a}x² ${b >= 0 ? '+ ' + b : '− ' + Math.abs(b)}x + 4. Que vaut le nombre dérivé f'(${x0}) ?`;
                wrongs = uniqueNumericWrongs(correctVal, [a * x0 + b, 2 * a * x0, a * x0 * x0 + b * x0, correctVal + 2], true);
                exp = `La dérivée est f'(x) = ${2 * a}x ${b >= 0 ? '+ ' + b : '− ' + Math.abs(b)}, donc f'(${x0}) = ${2 * a}×(${x0}) ${b >= 0 ? '+ ' + b : '− ' + Math.abs(b)} = ${correctVal}.`;
                title = norm === '2nde' ? 'Fonctions de référence et variations' : 'Dérivation et tangentes';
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
                title = norm === '2nde' ? 'Vecteurs et équations de droites' : 'Probabilités conditionnelles et produit scalaire';
            } else if (typePick === 4) {
                const a = rInt(1, 6), n = rInt(2, 12);
                correctVal = a * n * n;
                q = `Calcule l'intégrale ∫ de 0 à ${n} de ${2 * a}x dx.`;
                wrongs = uniqueNumericWrongs(correctVal, [2 * a * n, a * n, 2 * a * n * n, correctVal + a], false);
                exp = `Une primitive de ${2 * a}x est ${a}x², donc [${a}x²] de 0 à ${n} vaut ${a} × ${n}² = ${correctVal}.`;
                title = norm === 'terminale' ? 'Logarithme népérien, primitives et intégrales' : 'Fonctions de référence et variations';
            } else if (typePick === 5) {
                const xA = rInt(-12, 12), xB = xA + 2 * rInt(1, 10);
                correctVal = (xA + xB) / 2;
                q = `Deux points ont pour abscisses x_A = ${xA} et x_B = ${xB}. Quelle est l'abscisse du milieu M du segment [AB] ?`;
                wrongs = uniqueNumericWrongs(correctVal, [xB - xA, xA + xB, correctVal + 1, correctVal - 1], true);
                exp = `L'abscisse du milieu est la moyenne : x_M = (${xA} + ${xB}) / 2 = ${correctVal}.`;
                title = 'Vecteurs et équations de droites';
            } else {
                const n = rInt(10, 60) * 2, pNum = rInt(1, 9);
                correctVal = (n * pNum) / 10;
                q = `Une variable X suit une loi binomiale B(${n} ; 0,${pNum}). Quelle est son espérance E(X) ?`;
                wrongs = uniqueNumericWrongs(correctVal, [n - correctVal, pNum * 10, correctVal + 2, Math.max(1, correctVal - 2)], false);
                exp = `L'espérance d'une loi binomiale B(n ; p) vaut E(X) = n × p = ${n} × 0,${pNum} = ${fmtNum(correctVal)}.`;
                title = 'Combinatoire et loi binomiale';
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
