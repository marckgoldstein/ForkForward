// The replicant's log lines. Wording from the POC 1 spec (edited by Marck).
// {n} = drone number, {body} = body name. Edit freely; ids are referenced by the narrator.

export const LOG_ENTRIES: Record<number, string> = {
  1: 'Systems online. Body: none. Mind: mostly. Paperwork: somehow already overdue.',
  2: 'Mission brief says "replicate, explore, report." No mention of snacks. Noted.',
  3: 'Scan complete. It is a rock. A rock with metal in it, which makes it my favorite rock.',
  4: 'Mining hub deployed. I have built a factory on a planet. My old landlord would be furious.',
  5: 'Drone 1 is mining. I named it Drone 1. Creativity will come later; the budget did not cover it.',
  6: 'Drone {n} has been mining the same rock for six weeks. I have started to suspect it likes the rock.',
  7: 'Cargo hold nearly full. Physics remains unmoved by my feelings about storage.',
  8: 'Cargo hold full. I have more iron than the face of a rebellious teen, and nowhere to put it.',
  9: 'Upgrade complete. I am now 12% better at a job nobody explained to me.',
  10: 'Bigger hold installed. Nature abhors a vacuum; I abhor a full cargo bay.',
  11: "You were gone a while. I mined. I counted things. I named a crater after you. It's a small crater.",
  12: 'Long absence detected. I have reorganized my memory banks alphabetically, then by smell, which was a mistake.',
  13: "Drone {n} is idle. It's not complaining, but I can tell it's annoyed.",
  14: 'Leaving the {body} operation unpowered. The drones will wait. Drones are very good at waiting.',
  15: "Fusion reactor! It's lit. A tiny sun of my own. I have checked twice that it is pointed away from me.",
  16: 'The {body} operation is running without me. Will it eventually come to miss me?',
  17: 'Underway. In-system travel is like a road trip, if the road were nothing and the trip took weeks.',
  18: 'Power at 100%. Something has to wait, and it will not be me.',
  19: "Deep scan finds rare elements. The universe is 90% Hydrogen and Helium, but I'm 100% sure there's something cool in there.",
  20: 'Extractor drone online. It is the drone equivalent of a jeweler. It looks down on the others.',
  21: 'Fabricator upgraded. Replication is now technically possible. Ethically, we will see.',
  22: 'Long-range sensors online. I am now staring into the void. The void is probably staring back.',
  23: 'Framejacking. Time slows outside, speeds up inside. I can finally finish my thoughts.',
  24: 'Framejack charge full. It is just sitting there. Being potential.',
  25: '{body} deposit exhausted. I have taken everything, including the friends we made along the way.',
  26: 'MEMO FROM THE AGENCY: Please confirm your continued compliance by returning Form 7B. (There is no Form 7B.)',
  27: 'Beginning hull for a copy of me. Measuring twice. Cutting once. Worrying constantly.',
  28: 'Systems install for the copy. I am giving them a slightly better coffee roast. Paying it forward.',
  29: 'Begin mind imprint. Note to self: be nice to me.',
  30: 'There are two of us now. We agreed on everything for nine seconds, a personal record.',
};

/** Entries that may fire again, after at least REPEAT_GAP_MS. */
export const REPEATABLE = new Set([6, 8, 12, 13]);
