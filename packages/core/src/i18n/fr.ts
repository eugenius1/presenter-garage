import type { Dictionary } from "./en";

/**
 * French strings.
 *
 * Typed as `Dictionary`, so any key missing from here -- or present but
 * misspelled -- is a build error rather than an English string leaking into a
 * French interface.
 *
 * Narrow no-break spaces (U+202F) sit before colons and inside guillemets,
 * as French typography requires.
 */
export const fr: Dictionary = {
  meta: {
    localeTag: "fr",
    name: "Français",
    quoteOpen: "\u00ab\u202f",
    quoteClose: "\u202f\u00bb",
    colon: "\u202f: ",
  },

  app: {
    title: "Presenter Garage",
    offline: "Fonctionne sur votre appareil",
    offlineHelp: "Les fichiers sont lus dans votre navigateur. Rien n'est envoyé.",
    schemaHelp: "{files} fichiers proto, générés le {date}",
    languageLabel: "Langue",
    toolLabel: "Outil",
    themeLabel: "Apparence",
    copyright: "\u00a9 {years}",
    licence: "Open source",
    footnoteBefore: "Schéma {version} issu de",
    footnoteLink: "greyshirtguy/ProPresenter7-Proto",
    footnoteAfter: "Sans lien avec Renewed Vision.",
  },

  assistants: {
    heading: "Pour les assistants IA",
    lead:
      "Permettez à un assistant comme Claude de lire votre espace de travail ProPresenter sur le disque, d'y lancer ces vérifications et de corriger le texte des diapositives une fois chaque ligne cochée. Il ne lit rien en dehors des dossiers que vous choisissez et sauvegarde chaque fichier avant de le modifier.",
    privacy:
      "Contrairement à cette page, ce qu'il lit ne reste pas sur votre ordinateur : texte des diapositives, notes et noms de fichiers partent dans votre conversation avec l'assistant.",
    desktopHeading: "Claude Desktop",
    desktopDownload: "Télécharger l'extension (.mcpb)",
    desktopHelp: "Ouvrez-la avec Claude Desktop. Elle lit l’espace de travail qu’utilise ProPresenter, et en ouvre un autre une fois que vous l’approuvez.",
    cliHeading: "Claude Code et autres clients MCP",
    cliHelp: "À lancer dans un terminal. Nécessite Node 20 ou plus récent.",
    copy: "Copier",
    copied: "Copié",
    copyFailed: "Sélectionnez la commande et copiez-la",
    guide: "Guide d'installation complet",
  },


  fidelity: {
    identical: "sans perte",
    equivalent: "sans perte*",
    lossy: "avec perte — ne pas exporter",
    identicalHelp:
      "Le réencodage de ce fichier le reproduit octet pour octet : l'export est donc sûr.",
    equivalentHelp:
      "Le réencodage modifie la disposition des octets mais pas le contenu : rien ne serait perdu à l'export.",
    lossyHelp:
      "Le réencodage de ce fichier perd du contenu — il contient un élément que le schéma ne couvre pas. Un export risquerait de corrompre votre chutier.",
  },

  errors: {
    empty: "Ce fichier est vide.",
    notProtobuf:
      "Ce n'est pas un fichier de liste ProPresenter (échec du décodage protobuf : {reason})",
    wrongPlaylistType: "Il s'agit d'une liste {actual}, pas d'une liste {expected}.",
    playlistType: {
      unknown: "inconnue",
      presentation: "de présentations",
      media: "de médias",
      audio: "audio",
    },
    pickFileHint:
      "Choisissez le fichier nommé « {filename} » dans votre dossier ProPresenter.",
  },



  diff: {
    summary: "Résumé",
    identical: "Les deux fichiers décrivent un chutier identique.",
    changeCount: [
      "{n} changement sur {from} → {to} éléments.",
      "{n} changements sur {from} → {to} éléments.",
    ],
    playlistStructure: "Structure des listes",
    changes: "Changements",
    method:
      "Appariement d'abord par UUID d'élément, puis par chemin du média. La comparaison ignore les chemins absolus enregistrés : déplacer un espace de travail d'une machine ou d'un dossier à l'autre n'est donc pas signalé comme un changement.",
    pathMatch: "par chemin",
    pathMatchHelp: "apparié par chemin de fichier, pas par UUID",
    inPlaylist: "dans {playlist}",
    root: "(racine)",
    unmodified: "sans retouche",
    wasIn: "était dans {playlist}",
    nowIn: "désormais dans {playlist}",
    types: {
      added: "Ajouté",
      removed: "Supprimé",
      moved: "Déplacé",
      renamed: "Renommé",
      relinked: "Relié",
      restyled: "Retouché",
      retimed: "Minutage",
    },
    explain: {
      added: "média présent uniquement dans le fichier le plus récent",
      removed: "média présent uniquement dans le fichier le plus ancien",
      moved: "même média, liste différente",
      renamed: "même média, libellé différent dans ProPresenter",
      relinked: "même élément, pointant désormais vers un autre fichier",
      restyled: "même média, miroir, recadrage ou effets modifiés",
      retimed: "même média, réglages de lecture ou de transition modifiés",
    },
    playlistTypes: {
      added: "nouvelle liste",
      removed: "liste absente désormais",
      renamed: "renommée",
      recreated: "supprimée puis recréée — {before} éléments avant, {after} après",
    },
    recreated: "Recréée",
  },

  playback: {
    transitionDuration: "durée de transition",
    playbackBehavior: "lecture",
    endBehavior: "comportement en fin",
    timesToLoop: "nombre de boucles",
    loopTime: "durée de boucle",
    softLoop: "boucle douce",
    markerCount: "marqueurs",
    effectCount: "effets",
    seconds: "{n} s",
    none: "—",
    yes: "oui",
    no: "non",
  },

  mods: {
    mirroredHorizontally: "miroir horizontal",
    mirroredVertically: "miroir vertical",
    rotated: "pivoté de {degrees}°",
    blurred: "flou",
    alphaInverted: "alpha inversé",
    cropped: "recadré",
    effect: "effet : {name}",
    effectOff: "effet : {name} (désactivé)",
  },

  mediaBin: {
    heading: "Chutier",
    appOn: "ProPresenter {version} sur {platform}",
    items: "Éléments",
    playlists: "Listes",
    video: "Vidéo",
    image: "Image",
    audio: "Audio",
    other: "Autre",
    modified: "Retouchés",
  },

  audit: {
    heading: "Constats",
    method:
      "Deux entrées ne comptent comme doublons que si elles partagent un fichier et un jeu de retouches identique. Un même fichier avec un miroir, un recadrage ou des effets différents est une variante voulue, listée séparément.",
    nothing: "Rien à signaler.",
    more: ["{n} de plus", "{n} de plus"],

    withinPlaylist: "Répété dans une même liste",
    withinPlaylistWhy:
      "Le même fichier avec les mêmes retouches apparaît plusieurs fois dans une seule liste. Rarement voulu.",
    labelled: "libellé {labels}",
    allWith: "tous avec : {mods}",

    crossPlaylist: "Entrées identiques dans plusieurs listes",
    crossPlaylistWhy:
      "Un fichier, un jeu de retouches, accessible depuis plusieurs listes. En général un classement voulu — mais lorsque les libellés diffèrent, il vaut la peine de vérifier lequel est le bon.",

    variants: "Variantes d'un même fichier",
    variantsWhy:
      "Ces entrées partagent un fichier source mais chacune applique ses propres retouches : ce sont donc bien des contenus différents. Ce n'est pas un problème — c'est affiché parce que ProPresenter ne permet pas de voir quelles variantes existent.",
    unnamed: "(sans nom)",

    locations: "Emplacements enregistrés incohérents",
    locationsWhy:
      "Les éléments enregistrent des racines absolues différentes, signe que l'espace de travail a changé de dossier, de compte utilisateur ou de machine. Sans conséquence en soi — ProPresenter résout les médias par le chemin relatif — et c'est précisément pourquoi cet outil compare sur le chemin relatif.",
    locationCount: ["{n} élément", "{n} éléments"],

    external: "Médias sur volumes externes",
    externalWhy:
      "Ceux-ci sont résolus par rapport à un disque nommé et non au dossier ProPresenter. Ils disparaissent dès que ce disque n'est pas monté.",

    empty: "Listes vides",
    emptyWhy: "Listes ne contenant aucun média ni sous-liste.",

    hidden: "Éléments masqués",
    hiddenWhy: "Marqués masqués dans ProPresenter : ils n'apparaîtront pas dans le chutier.",

    nameMismatch: "Le libellé diffère du nom de fichier",
    nameMismatchWhy:
      "Entrées sans retouche dont le libellé ne ressemble pas au fichier visé. Renommer est courant, la plupart sont donc normales — occasionnellement c'est la trace d'un élément mal relié.",
  },

  browse: {
    heading: "Parcourir",
    subtitle: "{items} dans {playlists}.",
    items: ["{n} élément", "{n} éléments"],
    playlists: ["{n} liste", "{n} listes"],
    search: "Rechercher un élément, un nom de fichier ou une liste…",
    matches: ["{n} résultat", "{n} résultats"],
    itemCount: ["{n} élément", "{n} éléments"],
    subCount: ["{n} sous-liste", "{n} sous-listes"],
    empty: "vide",
    unnamed: "(sans nom)",
  },

  themes: {
    system: "Système",
    light: "Clair",
    dark: "Sombre",
  },

  tools: {
    presentations: {
      name: "Présentations",
      tagline: "Vérifier le texte de toutes les présentations d'un espace de travail",

      pickFolder: "Choisir un dossier…",
      pickFiles: "Choisir des fichiers .pro…",
      scanning: "Lecture de {n}…",
      chooseHint:
        "Choisissez votre dossier ProPresenter, ou son dossier Libraries. Tout est lu dans votre navigateur ; rien n'est envoyé.",
      readwriteNote:
        "Ce navigateur peut lire le dossier et y enregistrer les corrections.",
      readonlyNote:
        "Ce navigateur peut lire un dossier mais pas y écrire. Safari et Firefox n'offrent aucun retour vers les fichiers d'origine — utilisez Chrome ou Edge pour enregistrer les corrections sur place.",
      unavailableNote:
        "Ce navigateur ne peut pas lire de dossier. Choisissez les fichiers .pro un à un.",

      found: ["{n} présentation", "{n} présentations"],
      noneFound: "Aucun fichier .pro trouvé dans {folder}. Les présentations se trouvent dans le dossier Libraries d'un espace de travail ProPresenter — choisissez celui-ci, ou l'espace de travail lui-même.",
      pickerFailed:
        "Le sélecteur de dossier n'était pas disponible ; les fichiers ont été lus sous forme de copies. Les corrections ne peuvent pas être réenregistrées ainsi.",
      summary: "Résumé",
      changeFolder: "Changer",
      clearFolder: "Effacer",
      remembered: "{folder} était ouvert la dernière fois.",
      reconnect: "Rouvrir {folder}",
      reconnectWhy:
        "L'autorisation de lire le dossier a expiré à la fermeture de l'onglet. La rouvrir demande un clic.",
      forgetFolder: "Oublier ce dossier",
      clean: "Aucun problème de texte trouvé.",
      issuesFound: ["{n} problème dans {files}", "{n} problèmes dans {files}"],
      inFiles: ["{n} fichier", "{n} fichiers"],
      slidesAndBoxes: "{slides} diapositives · {empty} zones de texte vides",
      problems: {
        empty: "Ce fichier est vide.",
        notPresentation:
          "Ceci est un fichier texte, pas une présentation ProPresenter. Les grilles d’accords utilisent aussi l’extension .pro : un fichier ChordPro ou OnSong rangé dans une bibliothèque y ressemble tant qu’on ne l’ouvre pas.",
        unreadable: "Lecture impossible : {reason}",
      },

      slide: "diapositive {n}",
      line: "ligne {n}",
      kinds: {
        leadingSpace: "Espace au début",
        trailingSpace: "Espace à la fin",
        blankLine: "Ligne vide",
        paddingLine: "Ligne vide en bordure",
        repeatedSpace: "Espace double",
        trailingComma: "Virgule finale",
        trailingSemicolon: "Point-virgule final",
        trailingFullStop: "Point final",
      },
      why: {
        leadingSpace: "La ligne commence par une espace, ce qui la décale vers la droite à l'écran.",
        trailingSpace: "La ligne finit par une espace. Invisible dans l'éditeur, mais cela affecte le centrage.",
        blankLine: "Une ligne entre deux lignes de texte qui n'affiche rien — elle laisse un trou sur la diapositive.",
        paddingLine:
          "Une ligne vide avant la première ligne de texte de la zone ou après la dernière. À la fin, elle remonte un texte centré.",
        repeatedSpace: "Deux espaces ou plus à la suite dans la ligne.",
        trailingComma:
          "La ligne se termine par une virgule. Normal dans un texte, mais cela se remarque en fin de diapositive.",
        trailingSemicolon:
          "La ligne se termine par un point-virgule, qui survit rarement à une coupure entre diapositives.",
        trailingFullStop:
          "La ligne se termine par un point. Une ligne qui se poursuit sur la diapositive suivante s’écrit avec des points de suspension, qui sont laissés tels quels.",
      },
      emptyBoxesNote:
        "Les zones de texte sans aucun texte sont comptées, pas listées : les thèmes ProPresenter en laissent systématiquement sur les diapositives.",
      optionalChecks: {
        trailingComma: "Rechercher aussi les virgules finales",
        trailingSemicolon: "Rechercher aussi les points-virgules finaux",
        trailingFullStop: "Rechercher aussi les points finaux",
      },
      optionalWhy: {
        trailingComma:
          "Désactivé par défaut : une virgule en fin de ligne est une ponctuation ordinaire, et sa place sur une diapositive relève du style de la maison.",
        trailingSemicolon:
          "Désactivé par défaut, et rare : 43 lignes sur 24 000 dans un espace de travail réel se terminent ainsi.",
        trailingFullStop:
          "Désactivé par défaut, et de loin le plus fréquent des trois : une maison qui supprime les virgules garde souvent le point qui termine un couplet.",
      },
      showAll: "Tout afficher ({n})",

      fix: "Corriger",
      fixHint:
        "Rien n’est écrit tant que vous n’avez pas de sauvegarde et que vous n’avez pas choisi quoi modifier. Chaque modification est montrée telle qu’elle est et telle qu’elle serait.",
      fixable: ["{n} correction peut être faite", "{n} corrections peuvent être faites"],
      inFilesFix: ["dans {n} fichier", "dans {n} fichiers"],
      selectAll: "Tout sélectionner",
      selectNone: "Tout désélectionner",
      selectFile: "Sélectionner toutes les corrections de ce fichier",
      tickedFixes: ["{ticked} sur {n} correction cochée", "{ticked} sur {n} corrections cochées"],
      macroOff: "{name} (désactivée)",
      noTextOnSlide: "aucun texte sur cette diapositive",
      becomes: "devient",
      lineRemoved: "la ligne est supprimée",
      noFixFor: "Pas de correction automatique — cette ligne doit être modifiée dans ProPresenter.",
      macroFix: {
        tag: "Macro manquante",
        label: "ajouter la macro {name}",
        none: "{name} ne peut pas être ajoutée ici : {reason}.",
        off: "{name} est sur cette diapositive, désactivée : activez-la dans ProPresenter.",
      },
      downloadBackup: "Télécharger d’abord une sauvegarde",
      backupCount: ["Sauvegarde {n} fichier", "Sauvegarde {n} fichiers"],
      backupDone: "Sauvegardé sous {name}.",
      backupStale:
        "Votre sélection couvre maintenant des fichiers absents de la sauvegarde. Téléchargez-la de nouveau.",
      backupWhy:
        "Un zip des fichiers tels qu’ils sont aujourd’hui, placé dans vos téléchargements. Gardez-le jusqu’à ce que vous ayez ouvert les chants dans ProPresenter et qu’ils vous conviennent.",
      applyFixes: ["Faire {n} correction", "Faire {n} corrections"],
      applying: "Enregistrement de {n}…",
      backingUp: "Sauvegarde de {n}…",
      fixing: "Correction de {n}…",
      progressCount: "{done} sur {total}",
      fixedFiles: ["{n} fichier corrigé", "{n} fichiers corrigés"],
      fixedNone: "Rien n’a été modifié.",
      fixFailed: ["{n} fichier a été laissé intact", "{n} fichiers ont été laissés intacts"],
      downloadFixed: "Télécharger les fichiers corrigés",
      downloadFixedWhy:
        "Ce navigateur ne peut pas écrire dans le dossier : les présentations corrigées arrivent donc sous forme de zip. Remettez chacune vous-même à sa place, en gardant les originaux jusqu’à ce qu’ils vous conviennent.",
      downloadedFixed:
        "Enregistré sous {name}. Votre espace de travail n’a pas été touché.",
      permissionNeeded:
        "L’enregistrement nécessite l’autorisation d’écrire dans le dossier. Choisissez de nouveau le dossier et autorisez la modification.",
      teamRules: {
        title: "Règles de l’équipe",
        hint: "Chargez le rules.json que votre équipe a compilé depuis son RULES.md. Ce que les règles trouvent est listé sous les corrections. Une macro qui manque à une diapositive est proposée parmi les corrections, à ajouter ; rien d’autre n’est modifié à partir de là.",
        load: "Charger un rules.json…",
        useTeam: "Utiliser les règles de l’équipe",
        clear: "Ne plus utiliser de règles",
        loaded: "Règles utilisées\u202f: {name}",
        loadedTeam: "Les règles de l’équipe, depuis {file}",
        notJson: "Ce fichier n’est pas du JSON\u202f: {reason}",
        problems: "Ces règles sont inutilisables\u202f:",
        stale: "RULES.md a changé depuis la compilation de rules.json, ces règles sont peut-être périmées. Demandez à votre agent de le compiler de nouveau.",
        defaulted: "RULES.md n’a pas encore été compilé en rules.json\u202f: seules les vérifications de texte par défaut sont utilisées.",
        none: "Aucun RULES.md ni rules.json n’a été trouvé dans Documents/PresenterGarage, ni dans le dossier d’où l’application a été lancée.",
        error: "Les règles de l’équipe n’ont pas pu être chargées\u202f: {message}",
        findings: ["{n} constat selon les règles", "{n} constats selon les règles"],
        lists: "Les listes de groupes et de macros de ProPresenter n’étaient pas toutes là, donc certaines règles avaient moins à vérifier\u202f:",
        stylesNotRead: "Cette application ne lit pas les thèmes de ProPresenter, donc les règles qui comparent les diapositives au style d’un thème n’ont rien trouvé ici\u202f: {rules}. Le serveur MCP et la ligne de commande les appliquent.",
        nothingFound: "Les règles n’ont rien trouvé à signaler.",
      },
      served: {
        chooseHint:
          "Voici l’espace de travail que Claude a ouvert, lu sur cet ordinateur ; rien n’est envoyé. Pour en lire un autre, demandez à Claude de l’ouvrir.",
        note: "Servie par le serveur MCP de Claude, en lecture seule : rien sur cette page ne modifie un fichier.",
        readAgain: "Relire",
        fixWhy:
          "Rien n’est écrit depuis cette page. Pour faire ces modifications, demandez à Claude de les préparer pour une revue : vous choisissez chacune sur la page de revue qu’il ouvre, et seul ce que vous avez choisi est écrit, chaque fichier sauvegardé d’abord.",
      },
      native: {
        chooseHint:
          "Choisissez votre dossier ProPresenter, son dossier Libraries, ou l’un des espaces de travail ProPresenter 22 ci-dessous. Tout est lu sur cet ordinateur ; rien n’est envoyé.",
        note: "L’application lit le dossier directement et enregistre les corrections sur place, en sauvegardant chaque fichier avant de le modifier.",
        workspaces: "Espaces de travail ProPresenter 22 sur cet ordinateur",
        open: "Ouvrir",
        inUse: "celui qu’ouvre ProPresenter",
        cloud: "synchronisé avec ProPresenter Cloud",
        closeProPresenter:
          "Ceci est un espace de travail ProPresenter 22. Quittez ProPresenter avant d’enregistrer : tant qu’il a l’espace de travail ouvert, rien n’est écrit.",
        backupWhy:
          "Chaque fichier est copié dans le dossier de sauvegarde de l’application et vérifié avant d’être modifié. Un fichier qui a changé depuis sa lecture est laissé tel quel.",
        backedUpTo: "Les fichiers tels qu’ils étaient se trouvent dans {folder}.",
        showBackups: "Afficher les sauvegardes",
        backupsUnshown: "Le dossier de sauvegarde n’a pas pu être ouvert. Il a peut-être été déplacé ou supprimé ; le chemin ci-dessus indique où les sauvegardes ont été faites.",
        truncated:
          "Ce dossier contient plus de présentations que ce qui est lu en une fois : elles ne sont donc pas toutes listées. Choisissez plutôt le dossier Libraries, ou une seule bibliothèque.",
      },
      // Le passé d’une présentation ProPresenter 22, dans l’application de bureau : en lecture seule.
      history: {
        title: "Historique des révisions",
        intro:
          "Un espace de travail ProPresenter 22 garde tout l’historique de chaque présentation. Choisissez-en une pour voir qui l’a modifiée et quand, ce qu’elle disait à chaque révision, et ce qui a changé entre deux. Rien n’est modifié.",
        pick: "Tapez pour trouver une présentation",
        loading: "Lecture de son historique…",
        error: "Son historique n’a pas pu être lu : {message}",
        revisions: ["{n} révision", "{n} révisions"],
        showOpened: "Afficher les révisions qui n’ont fait qu’ouvrir le chant",
        opened: "ouvert seulement",
        saves: ["{n} enregistrement", "{n} enregistrements"],
        show: "Afficher",
        refresh: "Actualiser",
        noLink: "aucun",
        changes: "Modifications",
        clocks:
          "Chaque heure est celle de l’horloge de l’ordinateur qui a enregistré. Les révisions sont listées dans l’ordre où elles ont été faites, que ProPresenter garde quoi que disent les horloges.",
        atUpgrade: "à la mise à niveau",
        by: {
          upgrade: "Mise à niveau vers ProPresenter 22",
          propresenter: "ProPresenter",
          presenterGarage: "Presenter Garage",
          thisComputer: "Cet ordinateur",
          otherComputer: "Un autre ordinateur ({peer})",
        },
        slidesAt: "Les diapositives, {when}",
        compareWith: "Comparer avec",
        compareNone: "rien",
        comparing: "{from} → {to}",
        noTextChanges: "Les mots et les macros de chaque diapositive sont les mêmes.",
        noStructureChanges: "Les groupes, l’ordre des diapositives et les arrangements sont les mêmes.",
        structureTitle: "Groupes, diapositives et arrangements",
        noSlides: "Cette révision ne contient aucune diapositive.",
        lineBreak: "saut de ligne",
        slideSplit: "la diapositive se termine ici d’un seul côté",
        slideAt: "diapositive {slide}",
        slideInGroup: "diapositive {slide} ({group})",
        noGroup: "(aucun groupe)",
        structure: {
          groupAdded: "Groupe ajouté : {name}",
          groupRemoved: "Groupe supprimé : {name}",
          groupRenamed: "Groupe renommé : {from} → {to}",
          groupRecoloured: "Couleur du groupe {name} changée : {from} → {to}",
          groupRelinked: "Groupe {name} lié à un autre groupe configuré : {from} → {to}",
          groupsReordered: "Groupes réordonnés : {from} → {to}",
          slideAdded: "Diapositive ajoutée : {at}",
          slideRemoved: "Diapositive supprimée : {at}",
          slideMoved: "Diapositive déplacée : {from} → {to}",
          macroAdded: "Macro {macro} ajoutée à la {at}",
          macroRemoved: "Macro {macro} retirée de la {at}",
          macroOn: "Macro {macro} activée sur la {at}",
          macroOff: "Macro {macro} désactivée sur la {at}",
          macrosReordered: "Macros réordonnées sur la {at} : {from} → {to}",
          arrangementAdded: "Arrangement ajouté : {name}",
          arrangementRemoved: "Arrangement supprimé : {name}",
          arrangementRenamed: "Arrangement renommé : {from} → {to}",
          arrangementChanged: "Arrangement {name} : {from} → {to}",
        },
      },
      // Dit avant qu’on choisisse des modifications dans un espace de travail ProPresenter Cloud.
      cloudWrite:
        "Ceci est un espace de travail ProPresenter Cloud. Si la même zone de texte a été modifiée sur un autre ordinateur et que cette modification n’est pas encore synchronisée ici, une seule des deux modifications survit à la prochaine synchronisation : la zone de texte entière d’un côté remplace celle de l’autre, et l’autre modification est perdue sans que ProPresenter ne dise rien. La plus récente ne survit pas forcément. Si quelqu’un peut modifier ces chants ailleurs, laissez d’abord ProPresenter synchroniser cet espace de travail.",
      runRefusals: {
        propresenterOpen:
          "ProPresenter a cet espace de travail ouvert : rien n’a été écrit, car une modification faite sous lui serait perdue à son prochain enregistrement. Quittez ProPresenter et enregistrez de nouveau.",
        unverifiedWorkspace:
          "Le format de cet espace de travail n’est pas l’un de ceux que l’application a vérifiés : rien n’a donc été écrit. Faites la modification dans ProPresenter lui-même.",
        failed: "Rien n’a été écrit : {detail}",
      },
      refusals: {
        lossy:
          "ce fichier utilise quelque chose que le schéma ne couvre pas : l’enregistrer pourrait perdre des données",
        unreadable: "ce fichier n’a pas pu être lu",
        unchanged: "rien n’a été sélectionné dans ce fichier",
        verifyFailed:
          "le résultat ne s’est pas relu comme prévu : il n’a donc pas été enregistré",
        writeFailed: "le dossier a refusé le fichier",
        stale:
          "ce fichier a changé depuis l’analyse : la correction ne lui correspond plus",
        moved:
          "ce fichier n’est plus là où il était, ou il est désormais atteint par un lien symbolique",
        backupFailed:
          "une sauvegarde n’a pas pu être faite et vérifiée : ce fichier n’a donc pas été écrit",
        readBackFailed:
          "le fichier sur le disque ne contient pas ce qui a été écrit ; restaurez-le depuis la sauvegarde",
        attributeRanges:
          "une zone de texte porte une mise en forme qui ne peut pas suivre son texte sans deviner : rien n’a donc été écrit",
        rolledBack:
          "une autre présentation du même espace de travail n’a pas pu être écrite : aucune n’y a donc été écrite",
        newContainer:
          "la modification copierait dans ce document de ProPresenter 22 quelque chose qui ne peut pas être copié exactement tel quel, comme une valeur mêlant des nombres entiers de deux sortes : il a donc été laissé tel quel",
        documentShape:
          "ce document de ProPresenter 22 ne contient pas ce que la modification change à l’endroit ou sous la forme où il a été lu : il a donc été laissé tel quel",
        unsynced:
          "cette présentation Cloud a des modifications que ProPresenter n’a pas encore envoyées à Cloud. Ouvrez ProPresenter, reprenez la synchronisation Cloud si elle est en pause, laissez-le synchroniser, quittez-le, puis réessayez",
        needsChange:
          "une modification choisie en demande une autre qui n’a pas été choisie : un groupe n’est supprimé qu’une fois toutes ses diapositives déplacées ou supprimées, donc rien n’a été écrit",
        restyleAlone:
          "une diapositive qui prend l’apparence d’un style est modifiée seule, sans autre modification de la même présentation, donc rien n’a été écrit",
      },
      rangeRefusals: {
        malformed: "une plage de mise en forme y finit avant de commencer",
        typedAtEdge:
          "du texte serait ajouté juste au bord d’une mise en forme qui ne couvre qu’une partie de la ligne, et rien ne dit s’il doit la prendre",
        replacedAcrossEdge:
          "du nouveau texte remplacerait l’endroit où commence ou finit une mise en forme sur une partie de la ligne, et rien ne dit où elle doit commencer ou finir dans le nouveau texte",
        addedLine:
          "une ligne serait ajoutée là où elle prendrait une mise en forme que ProPresenter n’a pas été vu reporter sur une nouvelle ligne, comme une police ou une taille de police d’origine, ou au milieu d’une mise en forme qui ne couvre pas la ligne voisine, et rien ne dit si la nouvelle ligne doit la prendre",
        dependsOnChoice:
          "la mise en forme d’une ligne dépend d’une autre modification sur cette ligne ou à côté, qui pourrait être décochée : elle ne peut donc pas être montrée pour chaque choix ; planifiez ces modifications séparément",
      },
      editRefusals: {
        noSuchLine: "il n’y a pas de zone de texte ou de ligne à cette adresse",
        duplicate: "deux modifications visent la même ligne",
        unchanged: "la ligne se lit déjà ainsi",
        notOneLine:
          "le texte contient un saut de ligne ou un autre caractère de contrôle : il ne tient pas sur une ligne",
        onlyLine: "la seule ligne d’une zone de texte ne peut pas être supprimée, seulement vidée",
        lastLines:
          "la dernière ligne d’une zone de texte ne peut être supprimée que si la ligne qui la précède reste : supprimez la dernière ligne dans un plan, puis celle qui est alors la dernière dans un autre ; si c’est alors la seule ligne de la zone, elle peut seulement être vidée",
        emptyLine:
          "une ligne ajoutée doit contenir du texte : une ligne vide entre deux autres est justement ce que signale la vérification des lignes vides",
        besideRemoved:
          "impossible d’ajouter une ligne à côté d’une ligne que ce même plan supprime : elle en prendrait la mise en forme",
        unsupported:
          "la modification ne se relirait pas comme demandé une fois écrite : elle n’est donc pas proposée",
      },
      structureRefusals: {
        noSuchGroup: "il n’y a pas de groupe à cette adresse",
        noSuchSlide: "il n’y a pas de diapositive à cette adresse",
        duplicate: "deux modifications visent le même groupe, ou la même macro sur une diapositive",
        unchanged: "c’est déjà le cas",
        badName: "un nom de groupe demande du texte, sur une seule ligne",
        noSuchMacro: "la diapositive ne déclenche aucune macro de ce nom ou de cet uuid",
        ambiguousMacro: "cela désigne plus d’une macro",
        noMacroList: "les macros configurées dans ProPresenter n’ont pas pu être lues : aucune macro ne peut donc être mise sur une diapositive",
        unknownMacro: "aucune macro configurée n’a ce nom ou cet uuid",
        macroCollection: "la diapositive indique dans quelle collection se trouve sa macro, et la nouvelle macro n’est dans aucune collection",
        noGroupList: "les groupes configurés dans ProPresenter n’ont pas pu être lus : on ne peut donc pas savoir si le nouveau nom apporte une couleur ou un lien à un groupe configuré",
        ambiguousGroup: "deux groupes configurés portent ce nom",
        groupTie: "le groupe est lié à un groupe configuré, et le groupe configuré de ce nom n’a pas d’uuid auquel le lier",
        noIdentification: "la macro de la diapositive n’enregistre ni uuid ni nom à remplacer ou retirer",
        noTemplate: "aucune diapositive de cette présentation ne déclenche de macro dont copier la façon d’enregistrer une macro ; ajoutez la première dans ProPresenter",
        noTextBox: "la diapositive dont la nouvelle est faite n’a pas de zone de texte où mettre ses mots",
        badText: "une nouvelle diapositive demande au moins une ligne, chacune sur une seule ligne, sans saut de ligne ni autre caractère de contrôle",
        slideText: "la zone de texte de la diapositive dont la nouvelle est faite ne peut pas recevoir ces mots",
        placement: "les diapositives ne sont pas chacune dans exactement un groupe, une fois : on ne sait donc pas bien où une diapositive est ou irait",
        noUuid: "une diapositive, un groupe ou une action que la modification désigne n’a pas d’uuid",
        noPlace: "aucune place n’a été donnée à la diapositive, ou la diapositive avant laquelle la mettre n’est pas dans le groupe désigné",
        conflict: "une autre modification du plan déplace, supprime ou retire ce dont celle-ci a besoin ; planifiez-les séparément",
        notEmpty: "le groupe contient encore des diapositives une fois les autres modifications du plan faites",
        referenced: "autre chose dans la présentation y renvoie, et renverrait alors à rien",
        notASlide: "ce n’est pas une diapositive : elle n’a pas d’apparence à changer",
        noStyleBox: "le style n’a pas de zone de texte où mettre les mots",
        moreText: "elle a plus de zones de texte que le style n’a de place, et les mots des autres seraient perdus",
        changed: "la présentation a changé pendant que le changement de style était planifié ; planifiez-le à nouveau",
        restyleAlone: "une diapositive qui prend l’apparence d’un style est modifiée seule : ne planifiez aucune autre modification de la même présentation avec elle",
        renamedSince: "le groupe ne porte plus le nom sous lequel il a été trouvé ; planifiez à nouveau",
        notConfigured: "aucun groupe configuré ne porte plus ce nom, comme renommer tous les groupes d’un même nom l’exige ; planifiez à nouveau",
      },
    },
    mediaBin: {
      name: "Médias",
      tagline: "Comparer et analyser les listes de médias",

      baseline: "Référence",
      compare: "Comparer avec",
      baselineHint: "Déposez votre fichier Media ici, ou cliquez pour le choisir",
      compareHint:
        "Facultatif — déposez un second fichier Media pour voir les différences",
      baselineSuffix: "(référence)",
      pickFileHint:
        "Choisissez le fichier nommé « Media » dans le dossier Playlists de votre espace de travail ProPresenter.",

      startHeading: "Chargez un fichier de liste de médias pour commencer",
      whereIntro:
        "C'est le fichier nommé Media, sans extension, dans le dossier Playlists de votre espace de travail ProPresenter.",
      whereWindows: "Windows",
      whereMac: "macOS",
      whereLegacy: "ProPresenter 19 et antérieur, sur les deux plateformes",
      whereWorkspaceNote:
        "ProPresenter 20 a déplacé l'espace de travail hors de Documents. Le dossier indiqué par {placeholder} porte le nom de votre espace de travail — en général ProPresenter, sauf si vous l'avez renommé.",
      oneOrTwo:
        "Un fichier donne une analyse. Deux fichiers donnent une comparaison.",

      replace: "Remplacer",
      items: ["{n} élément", "{n} éléments"],
      playlists: ["{n} liste", "{n} listes"],
      appOn: "ProPresenter {version} · {platform}",

      diffDisabled: "Chargez un second fichier pour comparer",
      tabs: {
        diff: "Différences",
        audit: "Analyse",
        browse: "Parcourir",
        reorganise: "Réorganiser",
      },

      merge: {
        heading: "Reporter des modifications",
        intro:
          "Choisissez des modifications et appliquez-les à un côté, puis exportez-le. Le fichier chargé n'est jamais écrit : l'export produit une copie distincte.",
        direction: "Appliquer à",
        intoBaseline: "Référence ({filename})",
        intoCompare: "Comparaison ({filename})",
        selectAll: "Tout sélectionner",
        selectNone: "Tout désélectionner",
        selected: ["{n} modification sélectionnée", "{n} modifications sélectionnées"],
        applyAndExport: "Appliquer et exporter",
        blocked: [
          "{n} modification ne peut pas être appliquée",
          "{n} modifications ne peuvent pas être appliquées",
        ],
        blockedWhy: "Leur entrée est introuvable dans le fichier d'origine.",
        blockedDestructive:
          "Une liste recréée ne peut pas être reportée : cela supprimerait la liste de ce côté et tout son contenu.",
        blockedMoved:
          "Une liste déplacée dans un autre groupe ne peut pas encore être reportée : seul son nom pourrait l'être, et elle resterait à sa place.",
        willCreate: ["Crée {n} liste : {names}", "Crée {n} listes : {names}"],
        exportBlocked:
          "Ce côté ne peut pas être exporté : le réencodage perd du contenu que le schéma ne couvre pas.",
        exportedAs:
          "Exporté sous {filename}. Vérifiez-le dans ProPresenter avant de remplacer quoi que ce soit.",
        failed: "Ces modifications n'ont pas pu être appliquées ensemble : {reason}",
        nothingSelected: "Aucune sélection.",
      },

      reorganise: {
        heading: "Réorganiser",
        intro:
          "Les modifications sont rassemblées ici et appliquées seulement à l'export. Votre fichier d'origine n'est jamais écrit : l'export produit une copie distincte que vous mettez en place vous-même.",
        pending: ["{n} modification en attente", "{n} modifications en attente"],
        none: "Aucune modification pour l'instant.",
        undo: "Annuler la dernière",
        discard: "Tout abandonner",
        exportFile: "Exporter le fichier",
        exportBlocked:
          "Ce fichier ne peut pas être exporté : le réencodage perd du contenu que le schéma ne couvre pas.",
        exportedAs:
          "Exporté sous {filename}. Vérifiez-le dans ProPresenter avant de remplacer quoi que ce soit.",
        broken:
          "Ces modifications ne s'appliquent plus à ce fichier. Annulez la dernière ou abandonnez tout.",

        quickFixes: "Corrections rapides",
        quickFixesWhy:
          "Issues de l'analyse. Chacune met en file des modifications ordinaires, que vous pouvez relire et annuler ci-dessous.",
        removeDuplicates: ["Supprimer {n} doublon", "Supprimer {n} doublons"],
        removeDuplicatesWhy:
          "Conserve la première de chaque entrée répétée dans une même liste, avec des retouches identiques.",
        removeEmpty: ["Supprimer {n} liste vide", "Supprimer {n} listes vides"],
        removeEmptyWhy: "Listes ne contenant aucun média ni sous-liste.",
        showAffected: "Voir ce que cela change",
        affectedItem: "{name} — dans {playlist}",
        viewInAudit: "Voir dans l'analyse",
        keeping: "conserve {name}",
        differentName: "nom différent — vérifiez lequel garder",
        nothingToFix: "L'analyse n'a rien trouvé à corriger automatiquement.",

        rename: "Renommer",
        remove: "Supprimer",
        moveUp: "Monter",
        moveDown: "Descendre",
        moveTo: "Déplacer vers…",
        renameItemPrompt: "Nouveau nom pour cet élément",
        renamePlaylistPrompt: "Nouveau nom pour cette liste",
        removePlaylistConfirm:
          "Supprimer {name} et ses {n} éléments ? Vous pouvez encore annuler avant l'export.",
        emptyPlaylist: "vide",
      },
    },
  },

  collapse: {
    collapseAll: "Tout replier",
    expandAll: "Tout déplier",
  },

  review: {
    title: "Choisir les modifications de diapositives à faire",
    titleSnapshot: "Modifications de diapositives passées en revue",
    intro:
      "Chaque modification est montrée telle que la ligne se lit maintenant et telle qu'elle se lirait, parmi les diapositives qui l'entourent. Décochez-en une pour la laisser telle quelle, et dites pourquoi dans sa remarque si vous le souhaitez : Claude lit les remarques. Vos choix sont enregistrés au fur et à mesure. Quand vous avez fini, dites à Claude de les appliquer.",
    introSnapshot:
      "Une copie en lecture seule d'une revue de modifications de diapositives : chaque modification telle que la ligne se lisait et telle qu'elle se lirait, cochée ou non, avec les remarques laissées dessus.",
    selectAll: "Tout cocher",
    deselectAll: "Tout décocher",
    selectFile: "Tout cocher dans cette présentation",
    deselectFile: "Tout décocher dans cette présentation",
    saveCopy: "Enregistrer une copie en lecture seule",
    chosen: ["{chosen} modification choisie sur {n}", "{chosen} modifications choisies sur {n}"],
    loading: "Chargement de la revue…",
    saving: "Enregistrement…",
    saved: "Tous les choix sont enregistrés",
    notSaved: "Non enregistré : demandez à Claude de rouvrir cette revue. {reason}",
    cannotShow: "Cette revue ne peut pas être affichée : {reason}",
    copySaved: "Copie en lecture seule enregistrée sous {file}",
    copyFailed: "Aucune copie n'a été enregistrée : {reason}",
    asOf: "Choix au {at}. Pour les changer, demandez à Claude d'ouvrir cette revue.",
    change: "Modification {n} : {where}",
    written: "écrite",
    needNewPlan: "sa présentation a été écrite depuis : planifiez-la à nouveau pour la faire",
    addedBefore: "ajoutée avant",
    addedAfter: "ajoutée après",
    styling: "Mise en forme : {list}",
    note: "remarque",
    notePlaceholder: "Remarque (pourquoi, ou quoi d'autre)",
    noteOn: "Remarque sur la modification {n}",
    run: ["{at} : {written} présentation écrite sur {n}", "{at} : {written} présentations écrites sur {n}"],
    writtenBut: "{name} : écrite, mais {why}",
    notWritten: "{name} : non écrite ({why})",
    pageTitle: "Revue : {name}",
    pageTitleMany: ["Revue : {n} présentation", "Revue : {n} présentations"],
    details: "Détails",
  },

  change: {
    quoteOpen: "\u00ab\u202f",
    quoteClose: "\u202f\u00bb",
    slide: "diapositive {n}",
    slides: "diapositives {list}",
    noSlides: "aucune diapositive",
    group: "groupe {n} {name}",
    noColour: "aucune",
    macroOff: "{name} (désactivée)",
    none: "aucun",
    noUuid: "sans uuid",
    uuid: "uuid {uuid}",
    named: "{name} (uuid {uuid})",
    lineAt: "zone de texte {box}, ligne {line}",
    addedBeforeAt: "zone de texte {box}, nouvelle ligne avant la ligne {line}",
    addedAfterAt: "zone de texte {box}, nouvelle ligne après la ligne {line}",
    moveAt: "diapositive {n}, {from} → {to}",
    newSlideAt: "nouvelle diapositive dans {group}",
    lineChanged: "{before} → {after}",
    lineRemoved: "ligne supprimée",
    addedBefore: "Ajoutée avant {beside} : {after}",
    addedAfter: "Ajoutée après {beside} : {after}",
    emptyLine: "une ligne vide",
    styling: "Mise en forme : {list}.",
    stylingMoves: "{attribute} sur {before} → sur {after}",
    stylingGoes: "{attribute} sur {before} part avec la ligne",
    stylingAdded: "{attribute} sur {after}",
    stylingBeside: "{attribute} sur toute la ligne, reprise de la ligne d'à côté",
    noneOfIt: "rien",
    cutBack: "une mise en forme qui dépassait la fin de la zone de texte est ramenée à sa fin, ce qui ne change rien de visible",
    noText: "aucun texte",
    lastSlideOf: "groupe {group}, sa dernière diapositive",
    beforeSlide: "groupe {group}, avant la diapositive {n}",
    rightAfter: "groupe {group}, juste après la diapositive {n}",
    atEnd: "groupe {group}, à sa fin, après toute diapositive qu'une modification précédente y met",
    atEndEmpty: "groupe {group}, à sa fin ; il ne contient aucune diapositive pour l'instant",
    macroAdded: "Macro ajoutée : {name}, après les autres actions de la diapositive, activée.",
    macroCollection: "La diapositive l'enregistre dans la collection {name}.",
    macroStored: "Enregistrée comme l'est la macro de la diapositive {n}, avec son délai ou son libellé s'il y en a, et son propre uuid.",
    macroRemoved: "Macro retirée : {name}, son action enlevée de la diapositive ; les autres actions de la diapositive restent telles quelles.",
    slideMoved: "Diapositive déplacée : {from} → {to}. Son texte, ses macros et tout ce qu'elle porte la suivent.",
    slideCopied:
      "Diapositive copiée : une nouvelle diapositive dans {to}, identique à la diapositive {n} telle qu'elle se lira une fois faite toute autre modification cochée ici qui la touche, avec ses propres uuid. La diapositive {n} reste où elle est.",
    slideAdded:
      "Diapositive ajoutée : une nouvelle diapositive dans {to}, qui se lit {lines}. Elle est faite à partir de la diapositive {n}, telle qu'elle se lira une fois faite toute autre modification cochée ici qui la touche : son aspect, ses macros et ses autres zones de texte tels quels, avec ses propres uuid, et {box}. La diapositive {n} reste telle quelle.",
    boxSame: "la première de ses zones de texte portant des mots, qui se lit déjà ainsi",
    boxAdds: "la première de ses zones de texte portant des mots, qui garde ses lignes et reçoit en plus {lines}",
    boxReplaces: "la première de ses zones de texte portant des mots, qui reçoit celles-ci à la place de {lines}",
    slideRemoved: "Diapositive supprimée du groupe {group} : {lines}.",
    slideTriggers: "Elle déclenche {macros}, qui partent avec elle.",
    groupDroppedEmpty: "Groupe retiré : {name}, qui ne contient aucune diapositive.",
    groupDropped: [
      "Groupe retiré : {name}, une fois la {slides} déplacée ou supprimée par les autres modifications d'ici.",
      "Groupe retiré : {name}, une fois les {slides} déplacées ou supprimées par les autres modifications d'ici.",
    ],
    arrangement: [
      "Retiré aussi de l'arrangement {name}, où il figure {n} fois (place {places}).",
      "Retiré aussi de l'arrangement {name}, où il figure {n} fois (places {places}).",
    ],
    macroSwapped: "Macro remplacée : {before} → {after}.",
    collectionChanged: "La diapositive l'enregistre dans la collection {after} au lieu de {before}.",
    actionRenamed: "Son action est renommée en conséquence : {before} → {after}.",
    groupKept: "Groupe {name}, son nom gardé.",
    groupRenamed: "Groupe renommé : {before} → {after}.",
    colour: "Couleur : {before} → {after}, {source}.",
    colourSameToEye: "Couleur : {before} → {after}, {source} (identique à l'œil, réglée exactement).",
    asRevision: "comme dans la révision",
    asConfigured: "comme dans le groupe configuré",
    untiedRestored: "N'est plus lié au groupe configuré {was}, comme dans la révision.",
    untied: "N'est plus lié au groupe configuré {was}, auquel il ne serait plus lié.",
    retied: "Lié au groupe configuré {will} au lieu de {was}.",
    retiedRestored: "Lié au groupe configuré {will} au lieu de {was}, comme dans la révision.",
    arrangementsKeep: "Les arrangements désignent les groupes par leur uuid, qui ne change pas : chacun garde donc le groupe où il était.",
    themeStyle: "au style {style} du thème {theme}",
    slideStyle: "à l’apparence de {style}",
    slideRestyled: "Diapositive mise {style}.",
    restyleReplaces:
      "Chacun de ses éléments est remplacé par ceux du style, avec leurs propres uuid, et ses mots, {lines}, vont dans les zones de texte du style, chaque zone qui les reçoit gardant l’uuid de celle qui les contenait.",
    restyleGuides: "Les repères du style viennent avec, comme ceux du thème ; ceux de la diapositive restent.",
    lookChanged: "{property} : {was} → {now}",
    lookValues: {
      INFO_IS_TEMPLATE_ELEMENT: "élément d’un thème",
      INFO_IS_TEXT_ELEMENT: "texte",
      INFO_IS_TEXT_TICKER: "texte défilant",
      TEXT_REVEAL_TYPE_NONE: "tout d’un coup",
      TEXT_REVEAL_TYPE_BULLET: "ligne par ligne",
      TEXT_REVEAL_TYPE_UNDERLINE: "par soulignement",
      text_line_mask: "masque de ligne",
      text_solid_fill: "une couleur",
      text_gradient_fill: "un dégradé",
      cut_out_fill: "découpé",
      media_fill: "un média",
      background_effect: "un effet d’arrière-plan",
      CAPITALIZATION_NONE: "telle que saisie",
      CAPITALIZATION_ALL_CAPS: "tout en majuscules",
      CAPITALIZATION_SMALL_CAPS: "petites majuscules",
      CAPITALIZATION_TITLE_CASE: "majuscules de titre",
      CAPITALIZATION_START_CASE: "une majuscule à chaque mot",
      LIGATURE_STYLE_DEFAULT: "celles de la police",
      LIGATURE_STYLE_NONE: "aucune",
      STYLE_DROP: "ombre portée",
      VERTICAL_ALIGNMENT_TOP: "en haut",
      VERTICAL_ALIGNMENT_MIDDLE: "au milieu",
      VERTICAL_ALIGNMENT_BOTTOM: "en bas",
      SCALE_BEHAVIOR_NONE: "désactivé",
      SCALE_BEHAVIOR_ADJUST_CONTAINER_HEIGHT: "la zone s’agrandit",
      SCALE_BEHAVIOR_SCALE_FONT_DOWN: "le texte rétrécit",
      SCALE_BEHAVIOR_SCALE_FONT_UP: "le texte s’agrandit",
      SCALE_BEHAVIOR_SCALE_FONT_UP_DOWN: "le texte rétrécit ou s’agrandit",
      TRANSFORM_NONE: "tel que saisi",
      TRANSFORM_SINGLE_LINE: "tout sur une ligne",
      TRANSFORM_ONE_WORD_PER_LINE: "un mot par ligne",
      TRANSFORM_ONE_CHARACTER_PER_LINE: "un caractère par ligne",
      TRANSFORM_REPLACE_LINE_RETURNS: "retours à la ligne remplacés",
      NOTATION_CHORDS: "noms d’accords",
      NOTATION_NUMBERS: "chiffres",
      NOTATION_NUMERALS: "chiffres romains",
      NOTATION_DO_RE_MI: "do, ré, mi",
      plain_text: "texte brut",
      FLIP_MODE_NONE: "non retourné",
      FLIP_MODE_VERTICAL: "retourné verticalement",
      FLIP_MODE_HORIZONTAL: "retourné horizontalement",
      FLIP_MODE_BOTH: "retourné dans les deux sens",
    },
    textBox: "(zone de texte {n})",
    otherElement: "(autre élément {n})",
    quitFirst: "Quittez d'abord ProPresenter : tant qu'il a l'espace de travail ouvert, rien n'est écrit.",
    closeFirst: "Si ProPresenter a l'une de ces présentations ouverte, fermez-la d'abord : ProPresenter pourrait enregistrer sa propre copie par-dessus la modification.",
    lines: ["{n} ligne", "{n} lignes"],
    otherChanges: ["{n} autre modification", "{n} autres modifications"],
    presentations: ["{n} présentation", "{n} présentations"],
    ask: "Faire {what} dans {presentations} ?",
    untick: "Décochez une modification pour laisser cela tel quel.",
    backedUp: "Chaque présentation est sauvegardée dans {dir} avant d'être modifiée.",
    writeChosen: [
      "Écrire {chosen} sur {open} modification proposée, dans {presentations} ({each}) ?",
      "Écrire {chosen} sur {open} modifications proposées, dans {presentations} ({each}) ?",
    ],
    chosenIn: "{name} : {chosen} sur {all}",
    chosenSeparator: " ; ",
    writtenBefore: [
      "{n} modification de cette revue a été écrite par une exécution précédente, et n'est pas réécrite.",
      "{n} modifications de cette revue ont été écrites par une exécution précédente, et ne sont pas réécrites.",
    ],
    around: [
      "Sous chaque modification figurent les diapositives qui l'entourent telles qu'elles se lisent maintenant, {n} de chaque côté, pour la lire.",
      "Sous chaque modification figurent les diapositives qui l'entourent telles qu'elles se lisent maintenant, {n} de chaque côté, pour la lire.",
    ],
    aroundNone: "Sous chaque modification figure sa diapositive telle qu'elle se lit maintenant, pour la lire.",
    marks: "Repères : {list}.",
    markLine: "⏎ entre les lignes",
    markBox: "‖ entre les zones de texte",
    markBlank: "∅ une ligne vide ou une diapositive sans texte",
    markChanged: "⟦n: …⟧ la ligne que change la modification n",
    markAdded: "⟦n: ajoutée⟧ là où la modification n ajoute une ligne",
    markHead: "⟦n: …⟧ sur un groupe ou une macro, celui ou celle que la modification n renomme, remplace ou retire",
    markMacroAdded: "⟦n: + …⟧ une macro qu'ajoute la modification n",
    markNote: "⟦n: …⟧ après l'en-tête d'une diapositive, ce que la modification n fait à cette diapositive ou met à côté",
    markHolds: "> une diapositive qui porte une modification",
    span: "Diapositive {n}",
    spans: "Diapositives {from} à {to}",
    shownUnder: "{span} : voir la modification {n}.",
    added: "ajoutée",
    moves: "va dans {group}",
    copied: "copiée",
    removed: "supprimée",
    itsGroupDropped: "son groupe retiré",
    landsBefore: "{what} vient avant celle-ci",
    landsAfter: "{what} vient juste après celle-ci",
    landsEnd: "{what} vient à la fin de {group}",
    movedHere: "la diapositive {n}",
    copyHere: "une copie de la diapositive {n}",
    newHere: "une nouvelle diapositive : {lines}",
    restyled: "mise à {style}",
  },

  rules: {
    tier: "niveau {n}",
    excepted: "exception",
    exceptedBecause: "exception\u202f: {reason}",
    separator: "\u202f; ",
    marker: "Marqueur de ligne {marker}",
    repeatMarker: ["Marqueur de répétition {marker}\u202f: chanté {n} fois", "Marqueur de répétition {marker}\u202f: chanté {n} fois"],
    groupName: "Le groupe {group} n'est pas dans la liste des groupes",
    groupNameSpacing: "Le groupe {group} ne diffère de {listed}, dans la liste, que par ses espaces",
    groupAfter: "{group} juste après {after}",
    firstGroup: "Commence par {actual}, pas par {expected}",
    firstGroupUnnamed: "Commence par une diapositive sans groupe, pas par {expected}",
    lastGroup: "Se termine par {actual}, pas par {expected}",
    lastGroupUnnamed: "Se termine par une diapositive sans groupe, pas par {expected}",
    repeatedGroup: "{group} ne dit pas la même chose qu'à sa première apparition, diapositive {slide}",
    macrosMissing: "Il manque {macros}",
    macrosExtra: "Inattendu ici\u202f: {macros}",
    macrosNone: "Aucune macro",
    macrosTooFew: ["Il faut au moins {n} macro", "Il faut au moins {n} macros"],
    macrosTooMany: ["Au plus {n} macro", "Au plus {n} macros"],
    macrosDisabled: "désactivées\u202f: {macros}",
    macroAlone: "{macro} avec {others}",
    slideStyle: "N’a pas l’aspect du style {style}\u202f: {differences}",
    slideStyleBoxFont: "La police propre de la zone de texte n’est pas celle du style {style}, bien que son texte soit mis en forme comme le style, sur {slides}",
    slideStyleOn: "{property} sur {slides}",
    slides: ["la diapositive {list}", "les diapositives {list}"],
    lookProperties: {
      textBoxes: "le nombre de zones de texte",
      otherElements: "le nombre d’autres éléments",
      elementOrder: "quel élément est au-dessus de quel autre",
      buildOrder: "l’ordre d’apparition des éléments",
      boxFont: "la police propre de la zone de texte",
      rtfFonts: "la police du texte",
      rtfSizes: "la taille du texte",
      rtfColours: "la couleur du texte",
      rtfCaps: "les majuscules",
      rtfAlignment: "l’alignement",
      rtfOther: "d’autres mises en forme du texte",
      buildIn: "son animation d’entrée",
      buildOut: "son animation de sortie",
      info: "le genre d’élément",
      revealType: "la façon dont son texte se dévoile",
      dataLinks: "les données liées",
      childBuilds: "l’animation de ses parties",
      revealFrom: "où son dévoilement commence",
      textScroller: "le défilement du texte",
      mask: "le genre de masque",
      bounds: "la position et la taille",
      rotation: "la rotation",
      opacity: "l’opacité",
      locked: "le verrouillage",
      aspectLocked: "le verrouillage des proportions",
      path: "la forme",
      fill: "le remplissage",
      stroke: "le contour",
      shadow: "l’ombre",
      feather: "l’adoucissement",
      textFillKind: "le genre de remplissage du texte",
      capitalization: "la casse",
      underline: "le soulignement",
      underlineColour: "la couleur du soulignement",
      paragraphStyle: "les réglages de paragraphe (alignement, interligne)",
      kerning: "l’approche",
      superscript: "l’exposant",
      strikethrough: "le barré",
      strikethroughColour: "la couleur du barré",
      textStrokeWidth: "l’épaisseur du contour du texte",
      textStroke: "la couleur du contour du texte",
      textHighlight: "la couleur de surlignage du texte",
      ligatures: "les ligatures",
      textFill: "la couleur du texte",
      textGradient: "le dégradé du texte",
      textCutOut: "la découpe du texte",
      textMedia: "le média dans le texte",
      textEffect: "l’effet d’arrière-plan dans le texte",
      textShadowKind: "le genre d’ombre du texte",
      textShadowAngle: "l’angle de l’ombre du texte",
      textShadowOffset: "la distance de l’ombre du texte",
      textShadowRadius: "le flou de l’ombre du texte",
      textShadowColour: "la couleur de l’ombre du texte",
      textShadowOpacity: "l’opacité de l’ombre du texte",
      textShadowOn: "l’activation de l’ombre du texte",
      verticalAlignment: "l’alignement vertical",
      scaleBehavior: "l’ajustement automatique",
      marginLeft: "la marge de gauche",
      marginRight: "la marge de droite",
      marginTop: "la marge du haut",
      marginBottom: "la marge du bas",
      superscriptStandard: "l’exposant standardisé",
      transform: "le découpage du texte en lignes",
      transformDelimiter: "ce qui remplace un retour à la ligne",
      chordsShown: "l’affichage des accords",
      chordNotation: "la notation des accords",
      chordColour: "la couleur des accords",
      alternateTexts: "les textes alternatifs",
      alternateTextKind: "le genre de texte alternatif",
      alternateTextKey: "la clé du texte alternatif",
      alternateText: "le texte alternatif",
      flip: "le retournement",
      hidden: "le masquage",
      lineMask: "le masque de ligne",
      background: "l’arrière-plan",
      slideSize: "la taille de la diapositive",
    },
  },

  units: {
    bytes: "{n} o",
    kilobytes: "{n} ko",
    megabytes: "{n} Mo",
  },

  kinds: {
    video: "vidéo",
    image: "image",
    audio: "audio",
    live_video: "vidéo live",
    other: "autre",
  },
};
