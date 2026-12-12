/**
 * AETHER RIFT — Unbroken Odyssey Engine (SSOT)
 *
 * Pure ES module, zero external dependencies, 100% deterministic across Node & browser.
 * Powers:
 * - 8 drastically different Cosmic Realms + infinite Horizon II/III/IV+ procedural mutations
 * - Long, complex 4-stage continuous levels with crescendo difficulty & zero modal pauses
 * - Per-level narrative & real astrophysics / cosmology science chronicle (infinite non-repeating)
 * - Real-time non-interruptive viewer world events (!overdrive, !emp, !chrono, !meteor, !surge, !aegis)
 */

const TWO_PI = Math.PI * 2;

export const ODYSSEY_STAGES_PER_LEVEL = 4;

export const STAGE_NAMES = Object.freeze([
  'ARRIVAL',
  'PHENOMENON',
  'GAUNTLET',
  'SOVEREIGN',
]);

/**
 * 8 drastically distinct hand-crafted Cosmic Realms with unique palettes, visual landmarks,
 * environmental physics/hazards, boss themes, and real astrophysics discoveries.
 */
export const ODYSSEY_REALMS = Object.freeze([
  Object.freeze({
    realmIndex: 0,
    id: 'kepler_belt',
    legacyBiomeId: 'accretion_rim',
    name: 'KEPLER ACCRETION BELT',
    regionTag: 'ROCHE BOUNDARY',
    subtitle: 'Incandescent Orbital Ring · Tidal Debris Field',
    landmark: 'accretion_disk',
    primaryHazard: 'gravity_surge',
    secondaryHazard: 'meteor_shower',
    bossId: 'architect',
    bossTitle: 'ROCHE SENTINEL',
    bg: '#040814',
    gridPrimary: '#38f9ff',
    gridSecondary: '#16356b',
    accent: '#38f9ff',
    accentSecondary: '#ffb84d',
    hazardColor: '#ff9d3b',
    starTints: Object.freeze(['#dff8ff', '#ffe2a8', '#7cecff']),
    palette: Object.freeze({
      bg: '#040814',
      gridPrimary: '#38f9ff',
      gridSecondary: '#16356b',
      accent: '#38f9ff',
      accentSecondary: '#ffb84d',
      hazardColor: '#ff9d3b',
      glowColor: 'rgba(56, 249, 255, 0.34)',
    }),
    scienceTitle: 'THE ROCHE LIMIT',
    scienceFact: 'Inside a planet’s Roche radius, tidal gravity tears moons apart into glowing orbital rings.',
    entryStory: 'Dropping out of hyperspace along Kepler’s outer ring. Tidal currents bend every projectile across the accretion plane.',
    escalationStory: 'Orbital shear is peaking—crystalline debris and gravity wells are curving crossfire into spiral arcs.',
    gauntletStory: 'Full vanguard converging through the debris shear. Thread the grazing lanes to charge Chrono-Shift.',
    bossStory: 'A gravitational monolith rises from the ring plane. Shatter its orbital pylons before the core locks.',
    musicRootHz: 55.0, // A1
  }),
  Object.freeze({
    realmIndex: 1,
    id: 'helios_photosphere',
    legacyBiomeId: 'solar_corona',
    name: 'HELIOS PHOTOSPHERE',
    regionTag: 'SOLAR LIMB',
    subtitle: 'Boiling Plasma Sea · Coronal Magnetic Loops',
    landmark: 'solar_limb',
    primaryHazard: 'solar_flare',
    secondaryHazard: 'meteor_shower',
    bossId: 'helios',
    bossTitle: 'CORONAL SERAPH',
    bg: '#170608',
    gridPrimary: '#ff8a3d',
    gridSecondary: '#6b1922',
    accent: '#ff8a3d',
    accentSecondary: '#ffe066',
    hazardColor: '#ff4924',
    starTints: Object.freeze(['#fff2cc', '#ffae66', '#ff6e4a']),
    palette: Object.freeze({
      bg: '#170608',
      gridPrimary: '#ff8a3d',
      gridSecondary: '#6b1922',
      accent: '#ff8a3d',
      accentSecondary: '#ffe066',
      hazardColor: '#ff4924',
      glowColor: 'rgba(255, 138, 61, 0.36)',
    }),
    scienceTitle: 'MAGNETIC RECONNECTION',
    scienceFact: 'Twisted solar magnetic loops snap and reconnect, unleashing million-kelvin coronal flares across space.',
    entryStory: 'Skimming the boiling edge of Helios. Radiant plasma prominences arc thousands of kilometers above the hull.',
    escalationStory: 'Magnetic field lines are snapping—watch the golden telegraph rails before each coronal lance sweeps clean.',
    gauntletStory: 'Solar lancers ride the superheated updrafts. Phase-dash straight through plasma bands with frame-perfect timing.',
    bossStory: 'The Coronal Seraph ignites its cruciform plasma rings. Ride the blind spots between rotating solar arcs.',
    musicRootHz: 61.74, // B1
  }),
  Object.freeze({
    realmIndex: 2,
    id: 'vela_magnetar',
    legacyBiomeId: 'void_singularity',
    name: 'VELA MAGNETAR',
    regionTag: 'NEUTRON CORE',
    subtitle: '10¹⁵-Gauss Spinning Pulsar · Relativistic Gamma Jets',
    landmark: 'magnetar_pulsar',
    primaryHazard: 'pulsar_beam',
    secondaryHazard: 'gravity_surge',
    bossId: 'chronos',
    bossTitle: 'PULSAR SOVEREIGN',
    bg: '#06071c',
    gridPrimary: '#8c6eff',
    gridSecondary: '#20266e',
    accent: '#9d7dff',
    accentSecondary: '#38f9ff',
    hazardColor: '#c084fc',
    starTints: Object.freeze(['#e8dcff', '#8cd4ff', '#b98cff']),
    palette: Object.freeze({
      bg: '#06071c',
      gridPrimary: '#8c6eff',
      gridSecondary: '#20266e',
      accent: '#9d7dff',
      accentSecondary: '#38f9ff',
      hazardColor: '#c084fc',
      glowColor: 'rgba(157, 125, 255, 0.36)',
    }),
    scienceTitle: 'MAGNETARS (10¹⁵ GAUSS)',
    scienceFact: 'A magnetar’s magnetic field is a quadrillion times Earth’s—strong enough to warp electron clouds in atoms.',
    entryStory: 'Entering Vela’s magnetosphere. Twin relativistic lighthouse beams carve across the void in rhythmic sweeps.',
    escalationStory: 'Pulsar sweep velocity rising—stay ahead of the rotating gamma cones while magnetic flux bends stray fire.',
    gauntletStory: 'Dipole harmonics are locking onto the hull. Every millimeter grazed near the beam amplifies Chrono output.',
    bossStory: 'Vela’s Pulsar Sovereign phases across magnetic anchors. Track its real core through the temporal mirages.',
    musicRootHz: 65.41, // C2
  }),
  Object.freeze({
    realmIndex: 3,
    id: 'carina_cryo',
    legacyBiomeId: 'cryo_nebula',
    name: 'CARINA CRYO NEBULA',
    regionTag: 'STELLAR NURSERY',
    subtitle: '10-Kelvin Aurora Curtains · Crystalline Stasis Cloud',
    landmark: 'aurora_curtain',
    primaryHazard: 'temporal_drift',
    secondaryHazard: 'phase_rift',
    bossId: 'leviathan',
    bossTitle: 'GLACIAL LEVIATHAN',
    bg: '#05101c',
    gridPrimary: '#7ce8ff',
    gridSecondary: '#164561',
    accent: '#7ce8ff',
    accentSecondary: '#4ef2b8',
    hazardColor: '#a5f3fc',
    starTints: Object.freeze(['#e8fbff', '#8fffe0', '#9ccfff']),
    palette: Object.freeze({
      bg: '#05101c',
      gridPrimary: '#7ce8ff',
      gridSecondary: '#164561',
      accent: '#7ce8ff',
      accentSecondary: '#4ef2b8',
      hazardColor: '#a5f3fc',
      glowColor: 'rgba(124, 232, 255, 0.34)',
    }),
    scienceTitle: 'MOLECULAR CLOUDS (10 K)',
    scienceFact: 'Frozen nebulae just 10 degrees above absolute zero collapse slowly under gravity to ignite brand-new stars.',
    entryStory: 'Gliding through Carina’s shimmering emerald auroras. Deep-freeze pockets slow motion into crystalline lace.',
    escalationStory: 'Cryo-drift bubbles are condensing across the sector—avoid getting trapped inside stasis fields under crossfire.',
    gauntletStory: 'Refracting prism hosts split bolts into frost lattices. Weave the slow channels and burst the emitters.',
    bossStory: 'The Glacial Leviathan emerges from the ice cloud—an armored fractal hull refracting barrages at every facet.',
    musicRootHz: 73.42, // D2
  }),
  Object.freeze({
    realmIndex: 4,
    id: 'dyson_lattice',
    legacyBiomeId: 'quantum_lattice',
    name: 'KARDASHEV DYSON LATTICE',
    regionTag: 'MEGASTRUCTURE',
    subtitle: 'Type II Orbital Hex-Truss · Resonant Collector Swarm',
    landmark: 'dyson_megastructure',
    primaryHazard: 'laser_gate',
    secondaryHazard: 'phase_rift',
    bossId: 'architect',
    bossTitle: 'LATTICE WARDEN',
    bg: '#041312',
    gridPrimary: '#2ef2b8',
    gridSecondary: '#104942',
    accent: '#2ef2b8',
    accentSecondary: '#fbbf24',
    hazardColor: '#34d399',
    starTints: Object.freeze(['#d8fff4', '#ffe599', '#6ef7cb']),
    palette: Object.freeze({
      bg: '#041312',
      gridPrimary: '#2ef2b8',
      gridSecondary: '#104942',
      accent: '#2ef2b8',
      accentSecondary: '#fbbf24',
      hazardColor: '#34d399',
      glowColor: 'rgba(46, 242, 184, 0.34)',
    }),
    scienceTitle: 'KARDASHEV TYPE II',
    scienceFact: 'A Dyson swarm wraps a star in resonant mirror satellites to capture its full 3.8×10²⁶ watts of power.',
    entryStory: 'Descending into the silent hexagonal superstructure of an ancient stellar harvester. Conduits hum alive.',
    escalationStory: 'Automated defense grids are arming laser corridors—read the geometric lock-on lines before ignition.',
    gauntletStory: 'Full perimeter security engaged. Thread the synchronized laser gates while dismantling sniper relays.',
    bossStory: 'The Lattice Warden unlocks its orbital collector shield. Collapse its power pylons to expose the core.',
    musicRootHz: 49.0, // G1
  }),
  Object.freeze({
    realmIndex: 5,
    id: 'einstein_ring',
    legacyBiomeId: 'accretion_rim',
    name: 'EINSTEIN RING',
    regionTag: 'GRAVITATIONAL LENS',
    subtitle: 'Curved Spacetime Mirage · Warped Starlight Halos',
    landmark: 'einstein_lens',
    primaryHazard: 'phase_rift',
    secondaryHazard: 'gravity_surge',
    bossId: 'chronos',
    bossTitle: 'HORIZON WEAVER',
    bg: '#0c061a',
    gridPrimary: '#d97dff',
    gridSecondary: '#471d6e',
    accent: '#e879f9',
    accentSecondary: '#ffd166',
    hazardColor: '#f0abfc',
    starTints: Object.freeze(['#fff4d6', '#f2b8ff', '#a8d8ff']),
    palette: Object.freeze({
      bg: '#0c061a',
      gridPrimary: '#d97dff',
      gridSecondary: '#471d6e',
      accent: '#e879f9',
      accentSecondary: '#ffd166',
      hazardColor: '#f0abfc',
      glowColor: 'rgba(232, 121, 249, 0.35)',
    }),
    scienceTitle: 'GRAVITATIONAL LENSING',
    scienceFact: 'Massive galaxies bend spacetime like a cosmic magnifying glass, stretching distant light into glowing Einstein rings.',
    entryStory: 'Entering a deep gravitational lens. Distant galaxies smear into golden arcs while shots curve around wells.',
    escalationStory: 'Spatial phase tears are opening along the focal ring—projectiles emerge from folded angles.',
    gauntletStory: 'Double-lensed crossfire saturates the ring. Use gravity curvature to slingshot your own volley into elites.',
    bossStory: 'The Horizon Weaver steps out of bent starlight, multiplying across refractive time echoes.',
    musicRootHz: 58.27, // Bb1
  }),
  Object.freeze({
    realmIndex: 6,
    id: 'crab_remnant',
    legacyBiomeId: 'solar_corona',
    name: 'CRAB SUPERNOVA REMNANT',
    regionTag: 'SHOCKWAVE SHELL',
    subtitle: 'Synchrotron Filament Web · Expanding Collapse Front',
    landmark: 'supernova_shell',
    primaryHazard: 'shockwave_ring',
    secondaryHazard: 'pulsar_beam',
    bossId: 'leviathan',
    bossTitle: 'SUPERNOVA TITAN',
    bg: '#090917',
    gridPrimary: '#22d3ee',
    gridSecondary: '#581c4f',
    accent: '#22d3ee',
    accentSecondary: '#f43f5e',
    hazardColor: '#fb7185',
    starTints: Object.freeze(['#cffafe', '#fecdd3', '#ddd6fe']),
    palette: Object.freeze({
      bg: '#090917',
      gridPrimary: '#22d3ee',
      gridSecondary: '#581c4f',
      accent: '#22d3ee',
      accentSecondary: '#f43f5e',
      hazardColor: '#fb7185',
      glowColor: 'rgba(34, 211, 238, 0.34)',
    }),
    scienceTitle: 'STELLAR NUCLEOSYNTHESIS',
    scienceFact: 'Every atom of iron in your blood and gold on Earth was forged inside the violent core-collapse of a supernova.',
    entryStory: 'Piercing the glowing filamentary shell of a shattered star. Expanding shockwaves ripple outward at 1,500 km/s.',
    escalationStory: 'Harmonic shockwave rings are detonating from the remnant core—slip cleanly through the open phase gaps.',
    gauntletStory: 'Synchrotron turbulence at maximum density. Dash cleanly through expanding shockfronts to chain massive combos.',
    bossStory: 'The Supernova Titan coalesces from ionized star-ash—shatter its harmonic nodes before the collapse accelerates.',
    musicRootHz: 51.91, // Ab1
  }),
  Object.freeze({
    realmIndex: 7,
    id: 'gargantua_horizon',
    legacyBiomeId: 'void_singularity',
    name: 'GARGANTUA EVENT HORIZON',
    regionTag: 'SCHWARZSCHILD RIM',
    subtitle: 'Relativistic Photon Ring · Hawking Quantum Boundary',
    landmark: 'black_hole_horizon',
    primaryHazard: 'shockwave_ring',
    secondaryHazard: 'solar_flare',
    bossId: 'sovereign',
    bossTitle: 'EVENT HORIZON SOVEREIGN',
    bg: '#04020a',
    gridPrimary: '#ff52b8',
    gridSecondary: '#47123d',
    accent: '#ffd166',
    accentSecondary: '#ff52b8',
    hazardColor: '#ffd166',
    starTints: Object.freeze(['#fff8e1', '#ffb3e6', '#9eeeff']),
    palette: Object.freeze({
      bg: '#04020a',
      gridPrimary: '#ff52b8',
      gridSecondary: '#47123d',
      accent: '#ffd166',
      accentSecondary: '#ff52b8',
      hazardColor: '#ffd166',
      glowColor: 'rgba(255, 209, 102, 0.36)',
    }),
    scienceTitle: 'HAWKING RADIATION',
    scienceFact: 'At the event horizon, escape velocity exceeds light speed—yet quantum vacuum pairs allow black holes to faintly glow.',
    entryStory: 'Orbiting the razor-thin photon sphere of Gargantua. Light itself loops endlessly around the dark abyss.',
    escalationStory: 'Relativistic tides and Hawking bursts are colliding across the horizon. Every dodge happens at the edge of time.',
    gauntletStory: 'Final approach into the singularity rim—elite combined arms guard the deepest threshold of the universe.',
    bossStory: 'The Event Horizon Sovereign awakens with twin black-hole halos. Endure all three phases to break into the next Horizon.',
    musicRootHz: 46.25, // F#1
  }),
]);

/**
 * Prefix modifiers for Horizon II, III, IV+ (Level 9 -> infinity) so deep endless levels
 * feel freshly named, atmospherically distinct, and combinatorially escalated.
 */
const DEEP_HORIZON_PREFIXES = Object.freeze([
  'BINARY',
  'HYPERNOVA',
  'RELATIVISTIC',
  'PRIMORDIAL',
  'QUANTUM',
  'RESONANT',
  'COLLAPSING',
  'TIDAL',
  'EPOCH',
  'SINGULAR',
  'RADIANT',
  'ENTROPIC',
]);

/**
 * 24 additional real astrophysics, cosmology, relativity & deep-space science chapters
 * cycled cleanly across Levels 9..32+ (and parametrically extended beyond!) so viewers
 * genuinely learn new science every single level even in 24/7 infinite marathons.
 */
export const DEEP_SCIENCE_CHAPTERS = Object.freeze([
  Object.freeze({ title: 'TIME DILATION', fact: 'Close to a massive gravity well, clocks tick measurably slower than in deep intergalactic space.' }),
  Object.freeze({ title: 'FRAME DRAGGING', fact: 'A spinning black hole twists spacetime itself like honey around a rotating spoon (Lense-Thirring effect).' }),
  Object.freeze({ title: 'COSMIC MICROWAVE ECHO', fact: 'Space still glows at 2.725 Kelvin—the stretched thermal afterglow of light released 380,000 years after the Big Bang.' }),
  Object.freeze({ title: 'BOSE-EINSTEIN CONDENSATE', fact: 'Near absolute zero, millions of atoms merge into a single quantum wave moving in eerie unison.' }),
  Object.freeze({ title: 'PULSAR TIMING', fact: 'Millisecond pulsars spin over 700 times per second, rivaling Earth’s best atomic clocks in precision.' }),
  Object.freeze({ title: 'DARK MATTER FILAMENTS', fact: 'Invisible dark matter forms a vast cosmic web whose gravity guides where galaxies condense and collide.' }),
  Object.freeze({ title: 'QUASAR JETS', fact: 'Feeding supermassive black holes launch plasma jets near light speed that outshine entire host galaxies.' }),
  Object.freeze({ title: 'LAGRANGE POINTS', fact: 'Five orbital sweet spots balance two bodies’ gravity so probes can hover in space with minimal fuel.' }),
  Object.freeze({ title: 'CHANDRASHEKHAR LIMIT', fact: 'Beyond 1.4 solar masses, electron degeneracy pressure fails—collapsing a white dwarf into a supernova.' }),
  Object.freeze({ title: 'GRAVITATIONAL WAVES', fact: 'Merging black holes send ripples through spacetime itself, stretching and squeezing space by fractions of a proton.' }),
  Object.freeze({ title: 'EXOPLANET TIDAL LOCK', fact: 'Worlds orbiting close to red dwarfs show one eternal burning day-side and one frozen twilight hemisphere.' }),
  Object.freeze({ title: 'NEUTRINO FLUX', fact: 'A hundred trillion ghostly neutrinos from the Sun pass straight through every square centimeter of space each second.' }),
  Object.freeze({ title: 'QUANTUM TUNNELING', fact: 'Stars shine only because protons quantum-tunnel through electrostatic barriers they classically lack energy to cross.' }),
  Object.freeze({ title: 'KILONOVA FORGE', fact: 'When two neutron stars spiral together and collide, they seed space with platinum, uranium, and gold.' }),
  Object.freeze({ title: 'SOLAR SAIL PHOTON PRESSURE', fact: 'Light carries zero rest mass yet real momentum—allowing mirror sails to accelerate endlessly on starlight.' }),
  Object.freeze({ title: 'VOID SUPERCLUSTERS', fact: 'Cosmic voids spanning hundreds of millions of light-years expand faster than dense galaxy filaments.' }),
  Object.freeze({ title: 'SYNCHROTRON RADIATION', fact: 'Electrons spiraling at relativistic speeds along magnetic lines emit brilliant polarized blue-violet light.' }),
  Object.freeze({ title: 'DOPPLER BEAMING', fact: 'Matter whipping toward you near light speed appears dramatically brighter and bluer than the receding side.' }),
  Object.freeze({ title: 'DEGENERACY PRESSURE', fact: 'Neutron stars pack twice the Sun’s mass into a 20-kilometer sphere held up purely by quantum exclusion.' }),
  Object.freeze({ title: 'ROGUE PLANETS', fact: 'Billions of starless worlds drift silently between suns, lit only by geothermal heat and distant starlight.' }),
  Object.freeze({ title: 'SPAGHETTIFICATION', fact: 'Near a stellar black hole, gravity pulls harder on your bow than your stern—stretching matter into ribbons.' }),
  Object.freeze({ title: 'REIONIZATION EPOCH', fact: 'The first blazing blue stars stripped electrons from primordial hydrogen, turning the opaque cosmos crystal clear.' }),
  Object.freeze({ title: 'VACUUM FLUCTUATIONS', fact: 'Even empty space boils with virtual particle pairs blinking in and out of existence on Planck timescales.' }),
  Object.freeze({ title: 'POINCARÉ RECURRENCE', fact: 'Across unimaginable deep time, finite quantum systems explore every possible configuration of matter and light.' }),
]);

/**
 * Real-time non-interruptive viewer world events triggered directly from chat with ZERO pause.
 */
export const CHAT_WORLD_EVENTS = Object.freeze({
  overdrive: Object.freeze({
    id: 'overdrive',
    command: '!overdrive',
    label: 'OVERDRIVE SURGE',
    color: '#fbbf24',
    cooldownSec: 22,
    durationSec: 7.5,
    description: 'Hyper-fire + blazing golden trail + 1.5x score multiplier',
  }),
  emp: Object.freeze({
    id: 'emp',
    command: '!emp',
    label: 'EMP NOVA',
    color: '#38f9ff',
    cooldownSec: 26,
    durationSec: 1.0,
    description: 'Converts nearby hostile bolts into bonus score & chrono sparks',
  }),
  chrono: Object.freeze({
    id: 'chrono',
    command: '!chrono',
    label: 'CHRONO DILATION',
    color: '#a78bfa',
    cooldownSec: 24,
    durationSec: 4.5,
    description: 'Refills Chrono gauge & triggers silky bullet-time ballet',
  }),
  meteor: Object.freeze({
    id: 'meteor',
    command: '!meteor',
    label: 'COMET BARRAGE',
    color: '#ff8a3d',
    cooldownSec: 20,
    durationSec: 4.0,
    description: 'Launches blazing meteors across the sector damaging foes',
  }),
  surge: Object.freeze({
    id: 'surge',
    command: '!surge',
    label: 'HUNTER SURGE (3× BOUNTY)',
    color: '#fb7185',
    cooldownSec: 24,
    durationSec: 1.0,
    description: 'Challenges the pilot with an elite 3× bounty hunter wing',
  }),
  aegis: Object.freeze({
    id: 'aegis',
    command: '!aegis',
    label: 'AEGIS REPAIR DROP',
    color: '#34d399',
    cooldownSec: 30,
    durationSec: 12.0,
    description: 'Drops a physical Aegis Repair Pod into space for the ship to catch',
  }),
});

const ROMAN_HORIZON = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
export function formatHorizonRoman(n) {
  const v = Math.max(1, n | 0);
  return v <= ROMAN_HORIZON.length ? ROMAN_HORIZON[v - 1] : String(v);
}

/**
 * Resolves a complete, deterministic Level specification for ANY level number (1 -> Infinity).
 * Each Level consists of 4 continuous stages (ARRIVAL, PHENOMENON, GAUNTLET, SOVEREIGN).
 *
 * @param {number} levelNum 1-based cosmic level number
 */
export function getOdysseyLevelSpec(levelNum) {
  const level = Math.max(1, Math.floor(Number(levelNum) || 1));
  const zero = level - 1;
  const realmIndex = zero % ODYSSEY_REALMS.length;
  const horizon = Math.floor(zero / ODYSSEY_REALMS.length) + 1;
  const base = ODYSSEY_REALMS[realmIndex];

  let displayName = base.name;
  let scienceTitle = base.scienceTitle;
  let scienceFact = base.scienceFact;
  let dualHazards = horizon >= 2;

  if (horizon >= 2) {
    const prefixIdx = (zero * 5 + horizon * 3) % DEEP_HORIZON_PREFIXES.length;
    displayName = `${DEEP_HORIZON_PREFIXES[prefixIdx]} ${base.name}`;
    const sciIdx = (zero - ODYSSEY_REALMS.length) % DEEP_SCIENCE_CHAPTERS.length;
    const sci = DEEP_SCIENCE_CHAPTERS[sciIdx];
    scienceTitle = sci.title;
    scienceFact = sci.fact;
  }

  // Smooth crescendo difficulty curve across infinite levels (never flatlines!)
  const difficultyScale = 1 + (level - 1) * 0.14 + Math.max(0, horizon - 1) * 0.35;
  const stageEnemyBudget = Math.min(26, 7 + Math.floor(level * 1.45) + (horizon - 1) * 3);
  const hazardCadenceSec = Math.max(2.4, 5.2 - Math.min(2.2, (level - 1) * 0.16));

  return Object.freeze({
    level,
    horizon,
    horizonRoman: formatHorizonRoman(horizon),
    realmIndex,
    id: base.id,
    legacyBiomeId: base.legacyBiomeId,
    name: displayName,
    baseName: base.name,
    regionTag: base.regionTag,
    subtitle: base.subtitle,
    landmark: base.landmark,
    primaryHazard: base.primaryHazard,
    secondaryHazard: base.secondaryHazard,
    dualHazards,
    bossId: base.bossId,
    bossTitle: horizon >= 2 ? `${DEEP_HORIZON_PREFIXES[(zero + 2) % DEEP_HORIZON_PREFIXES.length]} ${base.bossTitle}` : base.bossTitle,
    bg: base.bg,
    gridPrimary: base.gridPrimary,
    gridSecondary: base.gridSecondary,
    accent: base.accent,
    accentSecondary: base.accentSecondary,
    hazardColor: base.hazardColor,
    starTints: base.starTints,
    palette: base.palette,
    scienceTitle,
    scienceFact,
    entryStory: horizon === 1
      ? base.entryStory
      : `Horizon ${formatHorizonRoman(horizon)} breach — ${displayName}. Dual cosmic phenomena converging across warped space.`,
    escalationStory: base.escalationStory,
    gauntletStory: base.gauntletStory,
    bossStory: base.bossStory,
    musicRootHz: base.musicRootHz,
    difficultyScale: Math.round(difficultyScale * 1000) / 1000,
    stageEnemyBudget,
    hazardCadenceSec: Math.round(hazardCadenceSec * 100) / 100,
  });
}

/**
 * Generates an atmospheric, educational, non-repeating narrative dispatch for a specific
 * Level & Stage (1..4) without any meta/studio jargon.
 */
export function getOdysseyStageDispatch(levelNum, stageNum) {
  const spec = getOdysseyLevelSpec(levelNum);
  const stage = Math.max(1, Math.min(ODYSSEY_STAGES_PER_LEVEL, stageNum | 0));
  const lvlStr = String(spec.level).padStart(2, '0');

  if (stage === 1) {
    return {
      speaker: `LEVEL ${lvlStr}`,
      title: `${spec.name} · ${spec.scienceTitle}`,
      text: `${spec.scienceTitle}: ${spec.scienceFact}`,
      accent: spec.accent,
      ttlTicks: 340,
    };
  }
  if (stage === 2) {
    return {
      speaker: spec.regionTag,
      title: `${spec.name} · STAGE II`,
      text: spec.escalationStory,
      accent: spec.accentSecondary,
      ttlTicks: 290,
    };
  }
  if (stage === 3) {
    return {
      speaker: spec.regionTag,
      title: `${spec.name} · GAUNTLET`,
      text: spec.gauntletStory,
      accent: spec.hazardColor,
      ttlTicks: 280,
    };
  }
  return {
    speaker: 'SOVEREIGN',
    title: spec.bossTitle,
    text: spec.bossStory,
    accent: '#ff5277',
    ttlTicks: 310,
  };
}

/**
 * Maps a continuous Odyssey (level, stage) to a clean monotonic wave number for enemy/boss scaling
 * while preserving exact 4-stage level depth (Boss always spawns on Stage 4!).
 */
export function computeOdysseyEffectiveWave(levelNum, stageNum) {
  const lvl = Math.max(1, levelNum | 0);
  const stg = Math.max(1, Math.min(ODYSSEY_STAGES_PER_LEVEL, stageNum | 0));
  return (lvl - 1) * 3 + Math.min(3, Math.ceil((stg * 3) / 4));
}

/**
 * Computes rich, choreographed enemy formations for any Odyssey (level, stage 1..3)
 * with realm-distinct archetypes, crescendo density, and zero flat ceiling.
 */
export function buildOdysseyStageSpawns(levelNum, stageNum, difficultyConfig) {
  const spec = getOdysseyLevelSpec(levelNum);
  const stage = Math.max(1, Math.min(ODYSSEY_STAGES_PER_LEVEL, stageNum | 0));
  const isHardcore = difficultyConfig?.id === 'hardcore';
  const lvl = spec.level;
  const hBonus = Math.max(0, spec.horizon - 1);
  const spawns = [];

  const pushGroup = (kind, count, startDelay, stepDelay = 16) => {
    const n = Math.max(0, count | 0);
    for (let i = 0; i < n; i++) {
      spawns.push({ kind, delayTicks: startDelay + i * stepDelay, eliteAffix: null });
    }
  };

  if (stage === 4) {
    // Stage 4: Sovereign Boss + thematic continuous escorts
    const esc = Math.min(4, Math.floor(lvl / 3) + hBonus + (isHardcore ? 1 : 0));
    pushGroup('swarm', 3 + esc, 200, 18);
    if (spec.realmIndex % 2 === 0) {
      pushGroup('prism', 1 + Math.min(2, Math.floor(lvl / 4)), 340, 38);
      pushGroup('weaver', 1 + Math.min(2, hBonus), 480, 42);
    } else {
      pushGroup('lancer', 2 + Math.min(2, Math.floor(lvl / 4)), 310, 30);
      pushGroup('leech', 1 + Math.min(2, hBonus), 460, 44);
    }
    return { spawns, eliteQuota: Math.min(3, 1 + hBonus + (lvl >= 4 ? 1 : 0)) };
  }

  // Stages 1..3: Distinct escalating waves inside the SAME continuous level!
  const pressure = Math.min(18, Math.floor((lvl - 1) * 1.15) + (stage - 1) * 2 + hBonus * 3 + (isHardcore ? 2 : 0));
  const swarmN = Math.min(14, 4 + Math.floor(pressure * 0.6));
  const r = spec.realmIndex;

  // Opening vanguard tailored to each of the 8 Cosmic Realms
  pushGroup('swarm', Math.ceil(swarmN * 0.45), 0, 10);
  if (r === 0) {
    // Kepler Accretion Belt: fractals + snipers + orbital weavers
    pushGroup('fractal', 2 + Math.floor(pressure * 0.25), 20, 18);
    pushGroup('sniper', 1 + Math.floor(pressure * 0.22), 70, 26);
    if (stage >= 2) pushGroup('weaver', 1 + Math.floor(pressure * 0.18), 120, 32);
  } else if (r === 1) {
    // Helios Photosphere: aggressive solar lancers + juggernauts
    pushGroup('lancer', 2 + Math.floor(pressure * 0.32), 10, 16);
    pushGroup('sniper', 1 + Math.floor(pressure * 0.2), 65, 24);
    if (stage >= 2) pushGroup('juggernaut', 1 + Math.floor(pressure * 0.16), 130, 46);
  } else if (r === 2) {
    // Vela Magnetar: weavers + prisms + flanking snipers
    pushGroup('weaver', 2 + Math.floor(pressure * 0.24), 15, 22);
    pushGroup('prism', 1 + Math.floor(pressure * 0.28), 60, 20);
    if (stage >= 2) pushGroup('lancer', 2 + Math.floor(pressure * 0.2), 125, 22);
  } else if (r === 3) {
    // Carina Cryo Nebula: leeches + prisms + shattering fractals
    pushGroup('leech', 1 + Math.floor(pressure * 0.22), 20, 26);
    pushGroup('prism', 2 + Math.floor(pressure * 0.26), 45, 18);
    pushGroup('fractal', 2 + Math.floor(pressure * 0.25), 105, 18);
  } else if (r === 4) {
    // Kardashev Dyson Lattice: laser snipers + prisms + juggernauts
    pushGroup('sniper', 2 + Math.floor(pressure * 0.28), 15, 22);
    pushGroup('prism', 2 + Math.floor(pressure * 0.26), 55, 18);
    if (stage >= 2) pushGroup('juggernaut', 1 + Math.floor(pressure * 0.2), 125, 44);
  } else if (r === 5) {
    // Einstein Ring: gravity weavers + leeches + lancers
    pushGroup('weaver', 2 + Math.floor(pressure * 0.26), 15, 24);
    pushGroup('lancer', 2 + Math.floor(pressure * 0.24), 60, 18);
    if (stage >= 2) pushGroup('leech', 1 + Math.floor(pressure * 0.2), 120, 28);
  } else if (r === 6) {
    // Crab Supernova Remnant: high-tempo combined fractals + lancers + prisms
    pushGroup('fractal', 2 + Math.floor(pressure * 0.3), 10, 14);
    pushGroup('lancer', 2 + Math.floor(pressure * 0.28), 50, 16);
    pushGroup('prism', 1 + Math.floor(pressure * 0.25), 110, 22);
  } else {
    // Gargantua Event Horizon: full apex combined arms
    pushGroup('lancer', 2 + Math.floor(pressure * 0.28), 10, 15);
    pushGroup('prism', 2 + Math.floor(pressure * 0.26), 35, 18);
    pushGroup('weaver', 2 + Math.floor(pressure * 0.22), 80, 24);
    pushGroup('leech', 1 + Math.floor(pressure * 0.22), 115, 28);
  }

  // Second reinforcement wave inside the stage for sustained thrilling flow
  pushGroup('swarm', Math.floor(swarmN * 0.55), 145, 10);
  if (stage === 3) {
    // Stage 3 Gauntlet: high-intensity synchronized elite assault!
    pushGroup('sniper', 2 + Math.min(3, Math.floor(lvl / 3)), 165, 24);
    pushGroup('weaver', 1 + Math.min(3, Math.floor(lvl / 4)), 195, 28);
    pushGroup('juggernaut', 1 + Math.min(3, Math.floor(lvl / 3)), 215, 46);
  }

  spawns.sort((a, b) => a.delayTicks - b.delayTicks);
  const eliteQuota = Math.min(
    spawns.length,
    (stage === 3 ? 2 : stage === 2 ? 1 : 0) + Math.floor((lvl - 1) / 2) + hBonus * 2 + (isHardcore ? 1 : 0)
  );
  return { spawns, eliteQuota };
}
