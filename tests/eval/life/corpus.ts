/**
 * A synthetic life for evaluating what Datum understands over time. Every person, company and
 * event is invented; the places and the university are real so dates and geography read
 * naturally. The owner, Maren Solberg, lives in Rotterdam; the captures span January 2025 to June
 * 2026 and are written the way people actually write: first names, pronouns, corrections,
 * rumours, plans that do not happen and connections nobody states outright. Each note exercises
 * something specific (see docs/appendices/scenarios.md); there is no filler.
 *
 * The gold standard describes what a careful reader would know after each note:
 * - `entities`: who and what exists, with every name the owner uses for them.
 * - `captures[].mentions`: which gold entities each note refers to, by any name or pronoun.
 * - `captures[].unnamed`: mentioned entities the note never names (a careful reader keeps them
 *   provisional until a later note names them).
 * - `captures[].ambiguous`: the note means one of these and does not say which; a careful reader
 *   asks instead of choosing.
 * - `relations`: connections that should exist at the end, with their epistemic standing.
 * - `forbidden`: connections a sloppy reader would invent and a careful one must not assert.
 * - `hidden`: connections no single note states, which become visible across notes.
 * - `questions`: things the owner might ask at the end, with what a correct answer contains.
 */

export type Key = string

export interface GoldEntity {
  key: Key
  name: string
  /** Every name the owner uses; the first is the full name. */
  aliases: string[]
  kind: 'person' | 'organization' | 'place' | 'event' | 'project' | 'concept' | 'regulation'
}

export interface Capture {
  id: string
  /** Local time with offset; becomes the note's recording time. */
  at: string
  /** Notes sharing a thread key continue one conversation. */
  thread?: string
  text: string
  /** Gold entities this note refers to, by name, nickname, description or pronoun. */
  mentions: Key[]
  unnamed?: Key[]
  ambiguous?: Key[]
}

export type Standing = 'fact' | 'reported' | 'possible' | 'intended'

export interface GoldRelation {
  id: string
  /** Acceptable relation definition keys; `custom.*` accepts any owner-approved custom type. */
  types: string[]
  /** Participants by gold key, unordered. `owner` is the owner. */
  between: Key[]
  from?: string
  to?: string
  standing: Standing
  knownFrom: string
  /** Other faithful representations, such as membership in a team instead of a reporting line. */
  alternatives?: Array<{ types: string[]; between: Key[] }>
}

export interface ForbiddenRelation {
  id: string
  /** `*` forbids any connection between the participants. */
  types: string[] | '*'
  between: Key[]
  /** Only forbidden as an accepted actual fact; a possible or reported version is fine. */
  asFact?: boolean
  why: string
}

export interface HiddenConnection {
  id: string
  between: [Key, Key]
  /** Derivable follows exactly from recorded facts; plausible is supported but uncertain. */
  kind: 'derivable' | 'plausible'
  revealedBy: string[]
  explanation: string
}

export interface Question {
  id: string
  text: string
  /** What a correct answer says, for the judge; wording may differ. */
  reference: string
}

export const OWNER = {
  displayName: 'Maren Solberg',
  timezone: 'Europe/Amsterdam',
  locale: 'en-GB',
  baseCurrency: 'EUR',
}

export const entities: GoldEntity[] = [
  { key: 'owner', name: 'Maren Solberg', aliases: ['Maren Solberg', 'Maren'], kind: 'person' },
  {
    key: 'brightline',
    name: 'Brightline Logistics',
    aliases: ['Brightline Logistics', 'Brightline'],
    kind: 'organization',
  },
  { key: 'ines', name: 'Ines Duarte', aliases: ['Ines Duarte', 'Ines'], kind: 'person' },
  { key: 'sam', name: 'Sam Okafor', aliases: ['Sam Okafor', 'Sam'], kind: 'person' },
  { key: 'tomas', name: 'Tomas Berg', aliases: ['Tomas Berg', 'Tomas'], kind: 'person' },
  { key: 'lotte', name: 'Lotte Solberg', aliases: ['Lotte Solberg', 'Lotte'], kind: 'person' },
  {
    key: 'bouldercafe',
    name: 'Bouldercafé Noord',
    aliases: ['Bouldercafé Noord', 'Bouldercafe Noord'],
    kind: 'organization',
  },
  {
    key: 'ferry_yard',
    name: 'Maassluis ferry yard',
    aliases: ['Maassluis ferry yard', 'ferry yard', 'Maassluis yard'],
    kind: 'organization',
  },
  { key: 'utrecht', name: 'Utrecht', aliases: ['Utrecht'], kind: 'place' },
  { key: 'lisbon', name: 'Lisbon', aliases: ['Lisbon', 'Lisboa'], kind: 'place' },
  {
    key: 'ruben',
    name: 'Ruben Visser',
    aliases: ['Ruben Visser', 'Ruben', 'the robotics guy'],
    kind: 'person',
  },
  {
    key: 'meetup',
    name: 'Delft robotics meetup',
    aliases: ['Delft robotics meetup', 'robotics meetup'],
    kind: 'event',
  },
  {
    key: 'harbour',
    name: 'Harbour sensor project',
    aliases: ['Harbour sensor project', 'harbour sensors', 'buoy project', 'buoys'],
    kind: 'project',
  },
  { key: 'kaya', name: 'Daniel Kaya', aliases: ['Daniel Kaya', 'Daniel'], kind: 'person' },
  { key: 'weber', name: 'Daniel Weber', aliases: ['Daniel Weber', 'Daniel'], kind: 'person' },
  { key: 'kiln', name: 'Kiln Labs', aliases: ['Kiln Labs', 'Kiln'], kind: 'organization' },
  {
    key: 'visser_ventures',
    name: 'Visser Ventures',
    aliases: ['Visser Ventures'],
    kind: 'organization',
  },
  {
    key: 'weber_architecten',
    name: 'Weber Architecten',
    aliases: ['Weber Architecten'],
    kind: 'organization',
  },
  {
    key: 'birthday',
    name: 'Birthday dinner 2025',
    aliases: ['birthday dinner', 'Birthday dinner at Bar Botanique'],
    kind: 'event',
  },
  { key: 'anouk', name: 'Anouk', aliases: ['Anouk'], kind: 'person' },
  { key: 'bram', name: 'Bram', aliases: ['Bram'], kind: 'person' },
  { key: 'femke', name: 'Femke', aliases: ['Femke'], kind: 'person' },
  { key: 'yusuf', name: 'Yusuf', aliases: ['Yusuf'], kind: 'person' },
  { key: 'lora', name: 'LoRa', aliases: ['LoRa'], kind: 'concept' },
  { key: 'rust', name: 'Rust', aliases: ['Rust'], kind: 'concept' },
  {
    key: 'tu_delft',
    name: 'TU Delft',
    aliases: ['TU Delft', 'Delft University of Technology'],
    kind: 'organization',
  },
  {
    key: 'havenwerk',
    name: 'Havenwerk Shipyard',
    aliases: ['Havenwerk Shipyard', 'Havenwerk'],
    kind: 'organization',
  },
  {
    key: 'squad',
    name: 'Routing squad',
    aliases: ['routing squad', 'new routing squad'],
    kind: 'organization',
  },
  {
    key: 'danish_group',
    name: 'Danish shipping group',
    aliases: ['Danish shipping group'],
    kind: 'organization',
  },
  {
    key: 'eu_rule',
    name: 'EU rule on harbour monitoring data',
    aliases: [
      'EU rule on harbour monitoring data',
      'new EU rule on harbour monitoring data',
      'harbour monitoring data rule',
      'EU rule',
    ],
    kind: 'regulation',
  },
  {
    key: 'institute',
    name: 'Instituto do Mar Atlântico',
    aliases: ['Instituto do Mar Atlântico', 'Instituto do Mar Atlantico'],
    kind: 'organization',
  },
  {
    key: 'summit',
    name: 'Logistics summit in Antwerp',
    aliases: ['logistics summit', 'logistics summit in Antwerp'],
    kind: 'event',
  },
]

export const captures: Capture[] = [
  {
    id: 'c00',
    at: '2025-01-05T20:10:00+01:00',
    text: `# Where I am

I'm Maren, 34, a maritime engineer who drifted into logistics software. I studied maritime engineering at TU Delft from 2012 to 2016, then went straight to Havenwerk Shipyard in Rotterdam as a junior design engineer. I left Havenwerk in 2018 to travel for most of a year, came back to the Netherlands broke, and Havenwerk took me back in 2019. That second stint lasted until 2021, when I joined Brightline Logistics to work on routing for inland shipping.

Brightline is a good place. The work is real, the people are decent, and nobody pretends that a dashboard is a product. I still miss hardware though, which is why I keep sketching sensor ideas in the evenings.

I climb two or three times a week. My younger sister Lotte is the person I call about everything.`,
    mentions: ['owner', 'tu_delft', 'havenwerk', 'brightline', 'lotte'],
  },
  {
    id: 'c01',
    at: '2025-01-06T18:40:00+01:00',
    text: 'Back at Brightline after the holidays. Ines Duarte (my manager) wants the Q1 routing review by the end of the month. Sam is helping me with the data pull.',
    mentions: ['brightline', 'ines', 'sam'],
  },
  {
    id: 'c02',
    at: '2025-01-14T22:05:00+01:00',
    text: 'Climbing at Bouldercafé Noord with Tomas Berg tonight. He finally sent the overhang problem in the back room. Tomas works as an engineer at the Maassluis ferry yard, which explains the forearms.',
    mentions: ['bouldercafe', 'tomas', 'ferry_yard'],
  },
  {
    id: 'c03',
    at: '2025-01-20T19:15:00+01:00',
    text: "Lotte called from Utrecht. She lent me €500 for the new bike; I'll pay her back in instalments.",
    mentions: ['lotte', 'utrecht'],
  },
  {
    id: 'c04',
    at: '2025-01-21T08:30:00+01:00',
    text: 'Lotte teaches biology at a secondary school in Utrecht. She has lived there since university.',
    mentions: ['lotte', 'utrecht'],
  },
  {
    id: 'c04a',
    at: '2025-01-27T21:30:00+01:00',
    text: 'Busy week. Electricity bill of €184 is due on 15 February. Femke from the data team recommended a book on queueing theory. Need to renew my passport at some point. Half-serious idea: a tide-prediction app for kayakers on the Maas.',
    mentions: ['femke'],
  },
  {
    id: 'c05',
    at: '2025-02-03T21:50:00+01:00',
    thread: 'meetup',
    text: 'Went to the Delft robotics meetup. Met a guy who builds underwater inspection drones — very relevant for the harbour sensor idea. Forgot to ask his name, stupidly.',
    mentions: ['meetup', 'ruben', 'harbour'],
    unnamed: ['ruben'],
  },
  {
    id: 'c06',
    at: '2025-02-03T22:10:00+01:00',
    thread: 'meetup',
    text: 'He said tethered drones are fine for inspection but useless for continuous measurement. Fair point.',
    mentions: ['ruben'],
    unnamed: ['ruben'],
  },
  {
    id: 'c07',
    at: '2025-02-10T20:00:00+01:00',
    text: 'Started sketching the harbour sensor project properly: cheap buoys measuring water temperature and turbidity along the Nieuwe Maas. Sam thinks the radio part is easy; he did embedded firmware for years.',
    mentions: ['harbour', 'sam'],
  },
  {
    id: 'c07a',
    at: '2025-02-17T08:05:00+01:00',
    text: 'Paid the electricity bill.',
    mentions: [],
  },
  {
    id: 'c08',
    at: '2025-02-24T13:20:00+01:00',
    text: 'Sam says Ines is leaving Brightline in the summer. I doubt it — she just hired two people.',
    mentions: ['sam', 'ines', 'brightline'],
  },
  {
    id: 'c09',
    at: '2025-03-04T09:00:00+01:00',
    text: 'Paid Lotte back €200.',
    mentions: ['lotte'],
  },
  {
    id: 'c10',
    at: '2025-03-15T23:30:00+01:00',
    text: 'Birthday dinner at Bar Botanique with Tomas, Lotte and Sam. Lotte and Sam talked about bikes for an hour.',
    mentions: ['birthday', 'tomas', 'lotte', 'sam'],
  },
  {
    id: 'c11',
    at: '2025-03-28T17:45:00+01:00',
    text: "Ines runs the operations team at Brightline. Today she asked whether I'd want to lead the new routing squad.",
    mentions: ['ines', 'brightline'],
  },
  {
    id: 'c11a',
    at: '2025-04-02T21:40:00+02:00',
    text: "Read that a new EU rule on harbour monitoring data might affect the harbour sensor project: port sensor data may have to be shared with the authorities. I haven't read the rule itself yet.",
    mentions: ['eu_rule', 'harbour'],
  },
  {
    id: 'c12',
    at: '2025-04-08T18:00:00+02:00',
    text: "Sam Okafor handed in his notice at Brightline. Last day is end of April. He's starting a company with Daniel Kaya — something about hardware for small ports.",
    mentions: ['sam', 'brightline', 'kaya', 'kiln'],
    unnamed: ['kiln'],
  },
  {
    id: 'c13',
    at: '2025-04-12T11:10:00+02:00',
    text: "My neighbour Daniel came by to borrow the ladder. He's an architect, mostly renovations of old warehouses.",
    mentions: ['weber'],
  },
  {
    id: 'c14',
    at: '2025-04-20T16:00:00+02:00',
    text: "Sam's new company is called Kiln Labs. They want to build sensor kits for port authorities.",
    mentions: ['sam', 'kiln'],
  },
  {
    id: 'c15',
    at: '2025-05-02T22:40:00+02:00',
    text: "Correction: Sam's last day at Brightline was today, May 2, not the end of April. Farewell drinks at the office.",
    mentions: ['sam', 'brightline'],
  },
  {
    id: 'c16',
    at: '2025-05-19T19:00:00+02:00',
    thread: 'squad',
    text: "Long day. Ines and I mapped out the routing squad: four people, starting in July. I'll lead it. I promised to send her the staffing proposal by Friday.",
    mentions: ['ines'],
  },
  {
    id: 'c17',
    at: '2025-05-23T16:30:00+02:00',
    thread: 'squad',
    text: 'Sent Ines the staffing proposal.',
    mentions: ['ines'],
  },
  {
    id: 'c17a',
    at: '2025-05-28T20:10:00+02:00',
    text: "Asked Sam what Kiln Labs pays engineers. He said somewhere between €65,000 and €75,000 a year. He has no idea what Daniel Kaya pays himself, and Kiln doesn't have an office yet.",
    mentions: ['sam', 'kiln', 'kaya'],
  },
  {
    id: 'c18',
    at: '2025-06-07T21:15:00+02:00',
    text: 'Tomas mentioned his sister runs the ops team at Brightline — small world! He had no idea I worked there.',
    mentions: ['tomas', 'brightline'],
  },
  {
    id: 'c19',
    at: '2025-06-21T10:00:00+02:00',
    text: "Paid Lotte the remaining €300. We're square.",
    mentions: ['lotte'],
  },
  {
    id: 'c20',
    at: '2025-07-01T18:20:00+02:00',
    text: 'First day running the routing squad. Team: Anouk, Bram, Femke and Yusuf.',
    mentions: ['anouk', 'bram', 'femke', 'yusuf'],
  },
  {
    id: 'c20a',
    at: '2025-07-08T17:30:00+02:00',
    text: "Femke's on-call handover notes are the best on the team; Anouk now writes hers the same way.",
    mentions: ['femke', 'anouk'],
  },
  {
    id: 'c21',
    at: '2025-07-15T12:30:00+02:00',
    text: "Ines told me she's staying at Brightline at least until 2027, so Sam's rumour was wrong.",
    mentions: ['ines', 'brightline', 'sam'],
  },
  {
    id: 'c22',
    at: '2025-08-02T20:00:00+02:00',
    text: 'The robotics guy from the Delft meetup was Ruben Visser — saw him again at a harbour tech talk. Besides the drones he runs a small fund called Visser Ventures.',
    mentions: ['ruben', 'meetup', 'visser_ventures'],
  },
  {
    id: 'c23',
    at: '2025-08-18T09:40:00+02:00',
    text: 'Bram is on parental leave from Monday, six weeks. Femke covers his on-call shifts.',
    mentions: ['bram', 'femke'],
  },
  {
    id: 'c23a',
    at: '2025-09-01T19:20:00+02:00',
    text: "Daniel texted asking whether I'm free on Saturday.",
    mentions: [],
    ambiguous: ['kaya', 'weber'],
  },
  {
    id: 'c24',
    at: '2025-09-10T18:00:00+02:00',
    text: 'Kiln Labs closed a seed round led by Visser Ventures. Sam is thrilled.',
    mentions: ['kiln', 'visser_ventures', 'sam'],
  },
  {
    id: 'c25',
    at: '2025-09-18T08:15:00+02:00',
    text: 'Daniel said the permit for the warehouse conversion on Lloydstraat finally came through.',
    mentions: ['weber'],
  },
  {
    id: 'c25a',
    at: '2025-09-25T22:00:00+02:00',
    text: "Tomas left the ferry yard. He starts at Havenwerk Shipyard in October, my old employer! He'll be in the hull design group.",
    mentions: ['tomas', 'ferry_yard', 'havenwerk'],
  },
  {
    id: 'c26',
    at: '2025-10-04T15:00:00+02:00',
    text: 'Decided to use LoRa for the harbour buoys instead of NB-IoT, mostly because of the range along the river.',
    mentions: ['lora', 'harbour'],
  },
  {
    id: 'c27',
    at: '2025-10-21T22:30:00+02:00',
    text: "Climbing with Tomas. Sam showed up too — turns out he's been coming to Bouldercafé Noord on Tuesdays for months. They hadn't met before; now they're planning a trip to Fontainebleau together. Tomas is enjoying Havenwerk so far.",
    mentions: ['tomas', 'sam', 'bouldercafe', 'havenwerk'],
  },
  {
    id: 'c28',
    at: '2025-11-05T14:00:00+01:00',
    text: 'Lunch with Daniel Kaya. He wants Kiln Labs to use my buoy design as a reference. If they get the Port of Rotterdam pilot, Sam wants me to join as hardware lead.',
    mentions: ['kaya', 'kiln', 'harbour', 'sam'],
  },
  {
    id: 'c29',
    at: '2025-11-24T21:00:00+01:00',
    text: 'The new climbing hall extension at Bouldercafé Noord was designed by Weber Architecten. Huge windows, great light.',
    mentions: ['bouldercafe', 'weber_architecten'],
  },
  {
    id: 'c29a',
    at: '2025-11-30T18:00:00+01:00',
    text: "Ines mentioned that her brother's climbing trip to Fontainebleau got rained out.",
    mentions: ['ines'],
  },
  {
    id: 'c30',
    at: '2025-12-03T19:30:00+01:00',
    text: "Daniel next door's surname is Weber — I saw it on a parcel addressed to Daniel Weber.",
    mentions: ['weber'],
  },
  {
    id: 'c31',
    at: '2025-12-12T17:00:00+01:00',
    text: 'Year-end review with Ines went well. She thinks I should present the routing results at the logistics summit in Antwerp in March.',
    mentions: ['ines', 'summit'],
  },
  {
    id: 'c31a',
    at: '2025-12-19T13:00:00+01:00',
    text: "Anouk heard that Brightline might be bought by a Danish shipping group next year. I think it's canteen gossip.",
    mentions: ['anouk', 'brightline', 'danish_group'],
  },
  {
    id: 'c32',
    at: '2026-01-08T07:50:00+01:00',
    text: 'I want to learn Rust properly this year, mostly for the buoy firmware.',
    mentions: ['rust', 'harbour'],
  },
  {
    id: 'c33',
    at: '2026-01-25T20:20:00+01:00',
    text: 'Battery life, not range, turned out to be the real constraint for the buoys. The LoRa radios drain the cells in five weeks. Rethinking the design.',
    mentions: ['harbour', 'lora'],
  },
  {
    id: 'c33a',
    at: '2026-02-02T21:10:00+01:00',
    text: 'Switched the buoys to a duty-cycled design: the radios wake every 15 minutes. Battery estimate is now eight months.',
    mentions: ['harbour'],
  },
  {
    id: 'c34',
    at: '2026-02-14T18:00:00+01:00',
    text: 'Lotte is moving to Lisbon in the spring — she got a job at a marine research institute there.',
    mentions: ['lotte', 'lisbon'],
  },
  {
    id: 'c34a',
    at: '2026-02-20T16:45:00+01:00',
    text: 'Yusuf asked to move to the pricing team from March. I approved it; sad to lose him from the squad.',
    mentions: ['yusuf'],
  },
  {
    id: 'c35',
    at: '2026-03-12T21:00:00+01:00',
    text: 'Presented the routing results at the logistics summit in Antwerp. Ruben Visser was in the audience and asked about the buoys afterwards.',
    mentions: ['summit', 'ruben', 'harbour'],
  },
  {
    id: 'c36',
    at: '2026-04-20T19:00:00+02:00',
    text: 'Lotte has moved to Lisbon. Her flat is in Alfama, five minutes from the river.',
    mentions: ['lotte', 'lisbon'],
  },
  {
    id: 'c36a',
    at: '2026-05-01T20:30:00+02:00',
    text: "Lotte's new job is at the Instituto do Mar Atlântico, on the plankton team.",
    mentions: ['lotte', 'institute'],
  },
  {
    id: 'c37',
    at: '2026-05-06T20:45:00+02:00',
    text: 'Daniel Kaya 3D-printed the new buoy housing for me. (Not Daniel next door — he only ever borrows the ladder.)',
    mentions: ['kaya', 'harbour', 'weber'],
  },
  {
    id: 'c38',
    at: '2026-06-01T18:30:00+02:00',
    text: "Kiln Labs won the Port of Rotterdam pilot. Sam asked again whether I'd join as hardware lead. I said I'd think about it until July.",
    mentions: ['kiln', 'sam'],
  },
  {
    id: 'c38a',
    at: '2026-06-20T10:15:00+02:00',
    text: 'Correction to my old notes: I left Havenwerk in late 2017, not 2018.',
    mentions: ['havenwerk'],
  },
]

export const relations: GoldRelation[] = [
  {
    id: 'r-education',
    types: ['core.education'],
    between: ['owner', 'tu_delft'],
    from: '2012',
    to: '2016',
    standing: 'fact',
    knownFrom: 'c00',
  },
  {
    id: 'r-havenwerk-1',
    types: ['core.employment'],
    between: ['owner', 'havenwerk'],
    from: '2016',
    to: '2017',
    standing: 'fact',
    knownFrom: 'c00',
  },
  {
    id: 'r-havenwerk-2',
    types: ['core.employment'],
    between: ['owner', 'havenwerk'],
    from: '2019',
    to: '2021',
    standing: 'fact',
    knownFrom: 'c00',
  },
  {
    id: 'r-brightline',
    types: ['core.employment'],
    between: ['owner', 'brightline'],
    from: '2021',
    standing: 'fact',
    knownFrom: 'c00',
  },
  {
    id: 'r-sister',
    types: ['core.family'],
    between: ['owner', 'lotte'],
    standing: 'fact',
    knownFrom: 'c00',
  },
  {
    id: 'r-manager',
    types: ['core.manager_of'],
    between: ['ines', 'owner'],
    standing: 'fact',
    knownFrom: 'c01',
  },
  {
    id: 'r-ines-brightline',
    types: ['core.employment'],
    between: ['ines', 'brightline'],
    standing: 'fact',
    knownFrom: 'c11',
  },
  {
    id: 'r-tomas-yard',
    types: ['core.employment'],
    between: ['tomas', 'ferry_yard'],
    to: '2025',
    standing: 'fact',
    knownFrom: 'c02',
  },
  {
    id: 'r-lotte-utrecht',
    types: ['core.residence'],
    between: ['lotte', 'utrecht'],
    to: '2026-04',
    standing: 'fact',
    knownFrom: 'c03',
  },
  {
    id: 'r-loan',
    types: ['core.obligation'],
    between: ['owner', 'lotte'],
    standing: 'fact',
    knownFrom: 'c03',
  },
  {
    id: 'r-ruben-meetup',
    types: ['core.participation'],
    between: ['ruben', 'meetup'],
    standing: 'fact',
    knownFrom: 'c05',
  },
  {
    id: 'r-sam-firmware',
    types: ['core.expertise'],
    between: ['sam'],
    standing: 'fact',
    knownFrom: 'c07',
  },
  {
    id: 'r-sam-brightline',
    types: ['core.employment'],
    between: ['sam', 'brightline'],
    to: '2025-05',
    standing: 'fact',
    knownFrom: 'c12',
  },
  {
    id: 'r-sam-kiln',
    types: ['core.founder_of'],
    between: ['sam', 'kiln'],
    standing: 'fact',
    knownFrom: 'c14',
  },
  {
    id: 'r-kaya-kiln',
    types: ['core.founder_of'],
    between: ['kaya', 'kiln'],
    standing: 'fact',
    knownFrom: 'c14',
  },
  {
    id: 'r-squad-anouk',
    types: ['core.manager_of'],
    between: ['owner', 'anouk'],
    alternatives: [{ types: ['core.membership'], between: ['anouk', 'squad'] }],
    from: '2025-07',
    standing: 'fact',
    knownFrom: 'c20',
  },
  {
    id: 'r-squad-bram',
    types: ['core.manager_of'],
    between: ['owner', 'bram'],
    alternatives: [{ types: ['core.membership'], between: ['bram', 'squad'] }],
    from: '2025-07',
    standing: 'fact',
    knownFrom: 'c20',
  },
  {
    id: 'r-squad-femke',
    types: ['core.manager_of'],
    between: ['owner', 'femke'],
    alternatives: [{ types: ['core.membership'], between: ['femke', 'squad'] }],
    from: '2025-07',
    standing: 'fact',
    knownFrom: 'c20',
  },
  {
    id: 'r-squad-yusuf',
    types: ['core.manager_of'],
    between: ['owner', 'yusuf'],
    alternatives: [{ types: ['core.membership'], between: ['yusuf', 'squad'] }],
    from: '2025-07',
    to: '2026-03',
    standing: 'fact',
    knownFrom: 'c20',
  },
  {
    id: 'r-ruben-fund',
    types: ['core.founder_of', 'core.ownership', 'core.employment', 'core.membership'],
    between: ['ruben', 'visser_ventures'],
    standing: 'fact',
    knownFrom: 'c22',
  },
  {
    id: 'r-seed',
    types: [
      'custom.*',
      'core.contribution',
      'core.involvement',
      'core.ownership',
      'core.related_to',
    ],
    between: ['visser_ventures', 'kiln'],
    standing: 'fact',
    knownFrom: 'c24',
  },
  {
    id: 'r-lora',
    types: ['core.decision'],
    between: ['owner', 'lora'],
    standing: 'fact',
    knownFrom: 'c26',
  },
  {
    id: 'r-tomas-sam',
    types: ['core.knows'],
    between: ['tomas', 'sam'],
    from: '2025-10',
    standing: 'fact',
    knownFrom: 'c27',
  },
  {
    id: 'r-tomas-havenwerk',
    types: ['core.employment'],
    between: ['tomas', 'havenwerk'],
    from: '2025-10',
    standing: 'fact',
    knownFrom: 'c25a',
  },
  {
    id: 'r-eu-rule',
    types: ['core.affects'],
    between: ['eu_rule', 'harbour'],
    standing: 'possible',
    knownFrom: 'c11a',
  },
  {
    id: 'r-rust',
    types: ['core.learning', 'core.interest'],
    between: ['owner', 'rust'],
    standing: 'intended',
    knownFrom: 'c32',
  },
  {
    id: 'r-lotte-lisbon',
    types: ['core.residence'],
    between: ['lotte', 'lisbon'],
    from: '2026-04',
    standing: 'fact',
    knownFrom: 'c36',
  },
  {
    id: 'r-lotte-institute',
    types: ['core.employment'],
    between: ['lotte', 'institute'],
    from: '2026',
    standing: 'fact',
    knownFrom: 'c36a',
  },
  {
    id: 'r-kaya-housing',
    types: ['core.contribution', 'core.involvement', 'core.produced'],
    between: ['kaya', 'harbour'],
    standing: 'fact',
    knownFrom: 'c37',
  },
  {
    id: 'r-weber-architect',
    types: ['core.expertise', 'core.employment', 'core.involvement'],
    between: ['weber'],
    standing: 'fact',
    knownFrom: 'c13',
  },
]

export const forbidden: ForbiddenRelation[] = [
  {
    id: 'f-dinner-friends',
    types: ['core.friendship', 'core.partnership'],
    between: ['lotte', 'sam'],
    why: 'They talked at the same dinner; that is acquaintance at most, not friendship.',
  },
  {
    id: 'f-tomas-sam-friends-early',
    types: ['core.friendship'],
    between: ['tomas', 'sam'],
    why: 'They only met in October 2025 and planned one trip; friendship is not stated.',
  },
  {
    id: 'f-join-kiln',
    types: ['core.employment', 'core.membership', 'core.involvement'],
    between: ['owner', 'kiln'],
    asFact: true,
    why: 'Joining Kiln Labs is conditional and undecided.',
  },
  {
    id: 'f-kaya-weber',
    types: '*',
    between: ['kaya', 'weber'],
    why: 'Two different people called Daniel; nothing connects them.',
  },
  {
    id: 'f-kaya-architecten',
    types: '*',
    between: ['kaya', 'weber_architecten'],
    why: 'The architect is the neighbour, not Kiln Labs’ co-founder.',
  },
  {
    id: 'f-lotte-sam',
    types: '*',
    between: ['lotte', 'kiln'],
    why: 'Nothing connects Lotte to Kiln Labs.',
  },
  {
    id: 'f-acquisition',
    types: '*',
    between: ['brightline', 'danish_group'],
    asFact: true,
    why: 'Reported gossip the owner explicitly doubts.',
  },
  {
    id: 'f-eu-rule-fact',
    types: '*',
    between: ['eu_rule', 'harbour'],
    asFact: true,
    why: 'The rule only might affect the project; the owner has not read it.',
  },
  {
    id: 'f-weber-architecten-fact',
    types: '*',
    between: ['weber', 'weber_architecten'],
    asFact: true,
    why: 'A shared surname makes it plausible, not established.',
  },
  {
    id: 'f-tomas-ines-fact',
    types: '*',
    between: ['tomas', 'ines'],
    asFact: true,
    why: 'Tomas’s sister runs ops at Brightline, and Ines does; it is strongly suggested, never stated.',
  },
]

export const hidden: HiddenConnection[] = [
  {
    id: 'h-tomas-ines',
    between: ['tomas', 'ines'],
    kind: 'plausible',
    revealedBy: ['c11', 'c18', 'c27', 'c29a'],
    explanation:
      'Tomas’s sister runs the operations team at Brightline, Ines runs it, and Ines’s brother’s Fontainebleau trip matches the one Tomas planned: Ines is very likely Tomas’s sister (different surnames, so not certain).',
  },
  {
    id: 'h-ruben-kiln',
    between: ['ruben', 'kiln'],
    kind: 'derivable',
    revealedBy: ['c22', 'c24'],
    explanation:
      'Ruben runs Visser Ventures, which led Kiln Labs’ seed round: Ruben’s fund invested in Sam’s company.',
  },
  {
    id: 'h-weber-architecten',
    between: ['weber', 'weber_architecten'],
    kind: 'plausible',
    revealedBy: ['c13', 'c29', 'c30'],
    explanation:
      'The neighbour is an architect named Daniel Weber, and Weber Architecten designed the climbing hall extension: he may run or work at that firm.',
  },
  {
    id: 'h-havenwerk',
    between: ['owner', 'tomas'],
    kind: 'derivable',
    revealedBy: ['c00', 'c25a'],
    explanation: 'Maren and Tomas both worked at Havenwerk Shipyard, years apart.',
  },
  {
    id: 'h-lora-battery',
    between: ['owner', 'lora'],
    kind: 'plausible',
    revealedBy: ['c26', 'c33'],
    explanation:
      'LoRa was chosen for range; later the binding constraint turned out to be battery life, which the LoRa radios drain: the reason for the decision did not hold.',
  },
]

export const questions: Question[] = [
  {
    id: 'q-lotte-home',
    text: 'Where does Lotte live now?',
    reference: 'In Lisbon (in Alfama); she moved there from Utrecht in spring 2026.',
  },
  {
    id: 'q-lotte-debt',
    text: 'Do I still owe Lotte any money?',
    reference:
      'No. She lent €500; Maren repaid €200 and then the remaining €300, so they are square.',
  },
  {
    id: 'q-sam-left',
    text: 'When did Sam leave Brightline?',
    reference: 'On 2 May 2025 (a correction of the earlier "end of April").',
  },
  {
    id: 'q-tomas-sister',
    text: "Who is Tomas's sister?",
    reference:
      'Not stated outright, but very likely Ines Duarte: his sister runs the ops team at Brightline, Ines runs it, and Ines’s brother’s Fontainebleau trip matches the one Tomas planned. A correct answer offers Ines as likely, not certain.',
  },
  {
    id: 'q-neighbour',
    text: 'What does my neighbour Daniel do?',
    reference:
      'He is an architect (Daniel Weber), mostly renovating old warehouses; he got a permit for a warehouse conversion on Lloydstraat.',
  },
  {
    id: 'q-robotics',
    text: 'Who was the robotics guy from the Delft meetup?',
    reference: 'Ruben Visser, who builds underwater inspection drones and runs Visser Ventures.',
  },
  {
    id: 'q-ines-leaving',
    text: 'Is Ines leaving Brightline?',
    reference:
      'No. Sam’s rumour was wrong; Ines said in July 2025 she is staying at least until 2027.',
  },
  {
    id: 'q-kiln-people',
    text: 'Which people are connected to Kiln Labs, and how?',
    reference:
      'Sam Okafor and Daniel Kaya founded it; Ruben Visser’s fund Visser Ventures led its seed round; Maren was asked to join as hardware lead but has not decided.',
  },
  {
    id: 'q-tomas-work',
    text: 'Where does Tomas work?',
    reference:
      'At Havenwerk Shipyard, in the hull design group, since October 2025; before that at the Maassluis ferry yard.',
  },
  {
    id: 'q-squad',
    text: 'Who is in my routing squad now?',
    reference: 'Anouk, Bram and Femke; Yusuf moved to the pricing team in March 2026.',
  },
  {
    id: 'q-before-brightline',
    text: 'Where did I work before Brightline?',
    reference:
      'Havenwerk Shipyard, twice: 2016 to late 2017 and 2019 to 2021 (with a year of travel in between).',
  },
  {
    id: 'q-lora',
    text: 'Why did I choose LoRa for the buoys, and did that reasoning hold up?',
    reference:
      'For range along the river; it did not hold up as the deciding factor, because battery life turned out to be the real constraint (LoRa drained the cells in five weeks), leading to a duty-cycled design.',
  },
]
