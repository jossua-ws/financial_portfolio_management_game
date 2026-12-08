---
name: Jeu de gestion de portefeuille
description: Charte A « Salle de marché » — bleu nuit sobre, or réservé aux récompenses
colors:
  page: "#020617"
  card: "#0E1223"
  raised: "#1A1E2F"
  border: "#334155"
  text: "#F8FAFC"
  text-secondary: "#94A3B8"
  accent: "#2563EB"
  on-accent: "#FFFFFF"
  accent-soft: "#60A5FA"
  up: "#26A69A"
  down: "#EF5350"
  reward: "#FBBF24"
  on-reward: "#0E1223"
  series-player: "#338CED"
  series-bot: "#E76624"
typography:
  title:
    fontFamily: "Inter, system-ui, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "1.75rem"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  heading:
    fontFamily: "Inter, system-ui, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "1.25rem"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "-0.01em"
  price:
    fontFamily: "Inter, system-ui, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "1.375rem"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Inter, system-ui, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0em"
  label:
    fontFamily: "Inter, system-ui, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1.35
    letterSpacing: "0em"
rounded:
  control: "8px"
  card: "12px"
  panel: "16px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  xxl: "32px"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.on-accent}"
    rounded: "{rounded.control}"
    height: "42px"
  input:
    backgroundColor: "{colors.page}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    height: "38px"
  card:
    backgroundColor: "{colors.card}"
    textColor: "{colors.text}"
    rounded: "{rounded.card}"
  segmented-selected:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.text}"
  badge:
    textColor: "{colors.text}"
    rounded: "{rounded.pill}"
    height: "32px"
---

# Design System: Jeu de gestion de portefeuille

## Overview

Charte A, « Salle de marché », validée par l'utilisateur le 2026-12-08 sur la page `design/charte-apercu.html`. L'écran est un outil : un fond bleu nuit, des surfaces sobres, et des cours qui restent ce qu'il y a de plus lisible. Le jeu se montre par touches : l'or n'apparaît que pour l'XP, les niveaux et les badges, ce qui les fait ressortir sans décor supplémentaire.

Les valeurs de cette charte vivent dans `apps/web/src/styles/tokens.css`. Aucun composant n'écrit une couleur en dur.

## Colors

### Primary
- **Accent** `#2563EB` : boutons d'action principale, texte blanc dessus (5,2:1).
- **Accent clair** `#60A5FA` : liens, sélection, anneau de focus, moyenne mobile sur le graphique (7,3:1 sur carte).

### Secondary
- **Récompense** `#FBBF24` : barre d'XP, niveaux, badges. Seule couleur chaude de l'interface.

### Tertiary
- **Hausse** `#26A69A` et **baisse** `#EF5350` : sens de variation d'un cours, gain ou perte. Paire validée pour les daltoniens (écart perceptuel 11,6 en vision deutéranope, contre 7,4 pour le vert et le rouge classiques).
- **Courbe du joueur** `#338CED` et **courbe du bot** `#E76624` : uniquement pour les séries du graphique de valeur du portefeuille.

### Neutral
- **Page** `#020617`, **carte** `#0E1223`, **relief** `#1A1E2F` (survol, état sélectionné, pastilles), **bordure** `#334155`.
- **Texte** `#F8FAFC` (17,8:1 sur carte), **texte secondaire** `#94A3B8` (7,3:1 sur carte).

### Named Rules
- **La hausse et la baisse ne sont jamais seules.** Toute variation porte un signe (+ ou −) et une flèche, en plus de la couleur.
- **L'or se mérite.** Il ne sert jamais à un bouton, un lien ou un cours.
- **Le bleu agit, il ne décrit pas.** L'accent désigne ce sur quoi on peut agir ; il n'indique jamais une hausse.
- **Les séries gardent leur couleur.** Le joueur est toujours bleu en trait plein, le bot toujours orange en pointillés, quel que soit l'écran.

## Typography

Une seule famille, Inter, avec repli sur la police système. Les chiffres qui s'alignent (prix, montants, pourcentages, axes) utilisent `font-variant-numeric: tabular-nums`.

### Hierarchy
- **Titre de page** 28 px, graisse 600.
- **Titre de section** 20 px, graisse 600.
- **Prix courant** 22 px, graisse 600.
- **Corps** 14 px, interligne 1,5. Mesure de lecture limitée à 72 caractères.
- **Libellé** 12 px en texte secondaire. Jamais de texte sous 12 px, y compris dans les graphiques.

### Named Rules
- **Le titre parle seul.** Pas de sur-titre au-dessus d'un titre.
- **L'emphase vient de la graisse ou de la taille**, jamais d'un dégradé.

## Layout

- Grille de partie : graphique à gauche (environ les deux tiers), ticket d'ordre et positions à droite ; une seule colonne sous 640 px, graphique d'abord.
- Barre du haut : nom du défi et jour courant, commandes du temps, porte-monnaie.
- Espacements sur la grille 4, 8, 12, 16, 24, 32 px. Groupes serrés, séparations généreuses.
- Largeurs de contrôle : 375, 768 et 1440 px, sans défilement horizontal.

## Elevation & Depth

La profondeur vient des surfaces (page, carte, relief) et de bordures fines. Une seule ombre, douce et décalée, sous les éléments qui flottent réellement : cadre de partie, infobulle, menu.

### Named Rules
- **Pas de halo coloré.** Une ombre a un décalage et un flou ; elle n'est jamais une lueur.

## Shapes

Rayons : 8 px pour les contrôles, 12 px pour les cartes, 16 px pour les panneaux, pastille complète pour les badges et la barre d'XP. Icônes en trait de 1,75 px, bouts arrondis, toutes de la même bibliothèque ; aucun émoji.

## Components

### Buttons
- **Action principale** : fond accent, texte blanc, 42 px de haut ; au survol, légèrement plus clair ; à l'appui, un pixel plus bas.
- **Contrôle segmenté** (sens de l'ordre, vitesse) : bordure fine, option choisie sur fond relief en graisse 600.

### Chips
- **Badge** : pastille de 32 px, bord et fond teintés d'or, icône or, texte en couleur de texte.
- **Porte-monnaie** : pastille sur fond relief, icône en accent clair, montant en graisse 600.

### Cards / Containers
- Carte sur fond carte avec bordure fine. Jamais de carte dans une carte ; jamais de barre colorée sur un seul côté.

### Inputs / Fields
- Champ sur fond page, bordure fine, 38 px de haut, libellé toujours visible au-dessus. Curseur et focus en accent clair.

### Navigation
- Liens en accent clair. Focus visible partout : contour de 2 px en accent clair, décalé de 2 px.

### Graphiques
- Chandeliers : hausse et baisse aux couleurs dédiées, mèche fine.
- Lignes de 2 px ; la série du bot est en pointillés pour ne pas dépendre de la couleur.
- Quadrillage en bordure atténuée, axes et légende en texte secondaire, valeurs en couleur de texte.
- Infobulle sur fond relief avec bordure ; légende présente dès deux séries, avec libellé direct en bout de ligne.
- Un seul axe vertical par graphique.

## Do's and Don'ts

### Do:
- Écrire les montants au format français, avec espace insécable avant l'unité.
- Thémer la sélection de texte, le curseur, les barres de défilement et l'anneau de focus à partir de la palette.
- Respecter `prefers-reduced-motion`.

### Don't:
- Utiliser le vert et le rouge classiques pour les hausses et baisses.
- Employer l'or ailleurs que pour les récompenses.
- Colorer un texte courant avec une couleur de série.
- Mettre un texte en dégradé, un effet de verre décoratif, ou un émoji à la place d'une icône.
