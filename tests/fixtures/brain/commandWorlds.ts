// Small worlds for the brain's command layer: a service, a repository and a database in a line; the same with a
// second database (a name that fits two parts); and a part nothing connects to (no route).
import type { Building, WorldDoc } from '../../../src/shared/world/types'
import { building, claim, edge, minimal } from '../../renderer/world/helpers'

const named = (id: string, name: string, over: Partial<Building> = {}): Building =>
  building(id, { name, why: [], how: [{ text: `${name} does its own work in the app.`, state: 'observed', evidence: [{ kind: 'file', ref: `src/${id}.ts` }] }], ...over })

/** web screen -> orders service -> order repository -> orders store (SQLite). Also a lone report builder. */
export function chainWorld(): WorldDoc {
  const doc = minimal()
  doc.buildings = [
    named('web', 'Web screen'),
    named('svc', 'Orders service', { stack: ['Express'], techLabel: 'Express' }),
    named('repo', 'Order repository'),
    named('db', 'Orders store', { stack: ['SQLite'], techLabel: 'SQLite' }),
    named('rep', 'Report builder')
  ]
  doc.districts = [{ id: 'd1', name: 'Core', subtitle: 'The app', hue: 10, members: ['web', 'svc', 'repo', 'db', 'rep'], nameState: 'observed' }]
  doc.externals = []
  doc.edges = [
    edge('e-web-svc', 'web', 'svc', { how: [claim('The screen asks the service for orders.')] }),
    edge('e-svc-repo', 'svc', 'repo', { how: [claim('The service saves an order through the repository.')] }),
    edge('e-repo-db', 'repo', 'db', { how: [claim('The repository writes rows to the store.')] })
  ]
  doc.glossary = {}
  doc.tours = []
  doc.layers.plan = []
  return doc
}

/** The chain plus an audit log kept in PostgreSQL: "the database" now fits two parts. */
export function twoDatabaseWorld(): WorldDoc {
  const doc = chainWorld()
  doc.buildings.push(named('audit', 'Audit log', { stack: ['PostgreSQL'], techLabel: 'PostgreSQL' }))
  doc.edges.push(edge('e-svc-audit', 'svc', 'audit', { how: [claim('The service records each change in the audit log.')] }))
  return doc
}

/** The chain with a second route that is longer but better described, and a shortcut: for the tie-breaks. */
export function tieWorld(): WorldDoc {
  const doc = chainWorld()
  doc.buildings.push(named('cache', 'Order cache', { stack: ['Redis'], techLabel: 'Redis' }))
  // svc -> cache -> db is as long as svc -> repo -> db; the repo line says more, so it wins.
  doc.edges.push(edge('e-svc-cache', 'svc', 'cache', { how: [claim('one')] }))
  doc.edges.push(edge('e-cache-db', 'cache', 'db', { how: [claim('two')] }))
  doc.edges.find((e) => e.id === 'e-repo-db')!.why = [claim('It keeps orders after a restart.')]
  return doc
}
