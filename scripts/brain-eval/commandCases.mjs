// The command section of the eval: phrases the world answers by itself, with no model, on the fixture worlds
// (service -> repository -> database; two databases; no route). Each case says what the command layer must do.
// `expect.type` is 'answer' (a command ran: its name, and its actions) or 'handoff' (the reason, and words the note says).
export const COMMAND_CASES = [
  { world: 'chain', q: 'zoom in on the orders service', expect: { type: 'answer', command: 'focus', actions: [{ type: 'focus', ids: ['svc'] }] } },
  { world: 'chain', q: 'show me the order repository', expect: { type: 'answer', command: 'focus', actions: [{ type: 'focus', ids: ['repo'] }] } },
  { world: 'chain', q: 'show the path this app takes to pass data to the database', expect: { type: 'answer', command: 'flow', actions: [{ type: 'focus', ids: ['web', 'db'] }, { type: 'flow', edgeIds: ['e-web-svc', 'e-svc-repo', 'e-repo-db'] }] } },
  { world: 'chain', q: 'how does the orders service get to the orders store', expect: { type: 'answer', command: 'flow', actions: [{ type: 'focus', ids: ['svc', 'db'] }, { type: 'flow', edgeIds: ['e-svc-repo', 'e-repo-db'] }] } },
  { world: 'chain', q: 'what calls the order repository', expect: { type: 'answer', command: 'neighbours', actions: [{ type: 'focus', ids: ['repo', 'svc'] }, { type: 'flow', edgeIds: ['e-svc-repo'] }] } },
  { world: 'chain', q: 'what talks to the database?', expect: { type: 'answer', command: 'neighbours', actions: [{ type: 'focus', ids: ['db', 'repo'] }, { type: 'flow', edgeIds: ['e-repo-db'] }] } },
  { world: 'chain', q: 'how does the web screen get to the report builder', expect: { type: 'handoff', reason: 'no-route', says: ['Web screen', 'Report builder'] } },
  { world: 'chain', q: 'path from the orders store to the web screen', expect: { type: 'handoff', reason: 'no-route', says: [] } },
  { world: 'chain', q: 'what calls the web screen', expect: { type: 'handoff', reason: 'no-route', says: [] } },
  { world: 'twoDatabase', q: 'show the path this app takes to pass data to the database', expect: { type: 'handoff', reason: 'ambiguous', says: ['Orders store', 'Audit log'] } },
  { world: 'twoDatabase', q: 'what calls the database', expect: { type: 'handoff', reason: 'ambiguous', says: [] } },
  { world: 'tie', q: 'path from the orders service to the orders store', expect: { type: 'answer', command: 'flow', actions: [{ type: 'focus', ids: ['svc', 'db'] }, { type: 'flow', edgeIds: ['e-svc-repo', 'e-repo-db'] }] } },
  // Plain questions are not commands: they go on to retrieval.
  { world: 'chain', q: 'how does the orders service save orders', expect: { type: 'none' } }
]
