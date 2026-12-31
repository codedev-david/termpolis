import { describe, expect, it } from 'vitest'
import { loopCalls, MAX_LOOP_CALLS } from '../../src/main/world/loopCalls'

const at = (file: string, text: string): string[] => loopCalls(file, text).map((c) => `${c.kind} ${c.line} in ${c.loopLine}`)

describe('loopCalls: a call made once per item', () => {
  it('finds a web call in a for loop', () => {
    expect(at('a.ts', 'for (const u of urls) {\n  await fetch(u)\n}')).toEqual(['web 2 in 1'])
  })
  it('finds a database call in a while loop', () => {
    expect(at('a.ts', 'while (more) {\n  if (x) {\n    await db.query(q)\n  }\n}')).toEqual(['database 3 in 1'])
  })
  it('names the nearest loop', () => {
    expect(at('a.ts', 'for (const a of as) {\n  for (const b of bs) {\n    axios.get(b)\n  }\n}')).toEqual(['web 3 in 2'])
  })
  it('finds one in a callback run per item', () => {
    expect(at('a.ts', 'await Promise.all(ids.map(async (id) => {\n  return prisma.user.findUnique(id)\n}))')).toEqual(['database 2 in 1'])
  })
  it('finds one in a loop with no braces, and stops at its end', () => {
    expect(at('a.ts', 'for (const u of urls) await fetch(u)\nfetch(last)')).toEqual(['web 1 in 1'])
    expect(at('a.ts', 'for (const u of urls)\n  fetch(u);\nfetch(last);')).toEqual(['web 2 in 1'])
  })
  it('reads Go, Rust, Java and C# loops', () => {
    expect(at('a.go', 'for _, id := range ids {\n\trow := db.QueryRow(q, id)\n}')).toEqual(['database 2 in 1'])
    expect(at('a.rs', "fn f<'a>(x: &'a str) {\n  for u in urls {\n    client.execute(u);\n  }\n}")).toEqual(['database 3 in 2'])
    expect(at('A.java', 'for (Order o : orders) {\n  statement.executeQuery(sql);\n}')).toEqual(['database 2 in 1'])
    expect(at('A.cs', 'foreach (var id in ids)\n{\n  await _http.GetAsync(id);\n  await _context.SaveChangesAsync();\n}')).toEqual(['web 3 in 1', 'database 4 in 1'])
  })
  it('reads Python loops and comprehensions', () => {
    expect(at('a.py', 'for u in urls:\n    # fetch it\n    requests.get(u)\nrequests.get(last)')).toEqual(['web 3 in 1'])
    expect(at('a.py', 'rows = [cursor.execute(q, i) for i in ids]')).toEqual(['database 1 in 1'])
    expect(at('a.py', 'async for x in xs:\n\n    if x:\n        session.execute(x)')).toEqual(['database 4 in 1'])
  })
})

describe('loopCalls: a call one step away', () => {
  it('takes a repository for the database', () => {
    expect(at('A.cs', 'foreach (var id in ids)\n{\n  var t = await _taskRepository.GetByIdAsync(id);\n}')).toEqual(['database 3 in 1'])
    expect(at('a.ts', 'for (const id of ids) {\n  await this.userRepo.findOne(id)\n}')).toEqual(['database 2 in 1'])
  })
  it('knows the calls of Dapper', () => {
    expect(at('A.cs', 'foreach (var id in ids)\n{\n  await cn.QueryFirstOrDefaultAsync<Row>(sql, id);\n}')).toEqual(['database 3 in 1'])
  })
  it('follows a function of the same file that makes the call', () => {
    const text = 'async function load(id: string): Promise<Row> {\n  return db.query(id)\n}\nconst get = async (u) => {\n  return fetch(u)\n}\nfor (const id of ids) {\n  await load(id)\n  await get(id)\n}'
    expect(loopCalls('a.ts', text).map((c) => `${c.kind} ${c.call} ${c.line} via ${c.via}`)).toEqual(['database load 8 via 2', 'web get 9 via 5'])
  })
  it('follows a method and a Python function', () => {
    expect(at('A.cs', 'private async Task<Row> Load(int id)\n{\n  return await _db.Rows.FirstOrDefaultAsync(id);\n}\nvoid All()\n{\n  foreach (var i in ids)\n  {\n    await Load(i);\n  }\n}')).toEqual(['database 9 in 7'])
    expect(at('a.py', 'def load(u):\n    return requests.get(u)\n\nfor u in urls:\n    load(u)')).toEqual(['web 5 in 4'])
  })
  it('does not follow a function that makes no such call, nor one that only defines another', () => {
    expect(at('a.ts', 'function add(a) {\n  return a + 1\n}\nfetch(u)\nfor (const a of as) {\n  add(a)\n}')).toEqual([])
  })
  it('does not count the function itself when its own body is the loop', () => {
    expect(at('a.ts', 'function all() {\n  for (const u of us) {\n    fetch(u)\n  }\n}\nall()')).toEqual(['web 3 in 2'])
  })
})

describe('loopCalls: what is not one', () => {
  it('does not take exec on a statement pattern for a database call', () => {
    expect(at('a.cjs', 'while (x) {\n  const m = statement.exec(src)\n}')).toEqual([])
  })
  it('does not take a lookup table named after repositories for one', () => {
    expect(at('a.py', 'by_repo = {v: k for k, v in ids.items()}\nfor h in hooks:\n    name = by_repo.get(h)')).toEqual([])
    expect(at('a.ts', 'const byRepo: Map<string, Hook[]> = new Map()\nfor (const h of hooks) {\n  byRepo.get(h.repo)\n}')).toEqual([])
    expect(at('a.ts', 'const userRepo = createRepo(db)\nfor (const id of ids) {\n  await userRepo.findOne(id)\n}')).toEqual(['database 3 in 2'])
    expect(at('a.ts', 'const myRepo = { find: (id) => load(id) }\nfor (const id of ids) {\n  await myRepo.find(id)\n}')).toEqual(['database 3 in 2'])
  })
  it('leaves a call outside any loop alone', () => {
    expect(at('a.ts', 'for (const a of as) { use(a) }\nawait fetch(u)')).toEqual([])
    expect(at('a.py', 'for a in b:\n    use(a)\nrequests.get(u)')).toEqual([])
  })
  it('leaves the list a loop runs over alone: it is fetched once', () => {
    expect(at('a.ts', 'for (const r of await db.query(q)) {\n  use(r)\n}')).toEqual([])
    expect(at('a.py', 'for r in cursor.execute(q):\n    use(r)')).toEqual([])
  })
  it('does not read comments or strings as code', () => {
    expect(at('a.ts', 'for (const a of as) {\n  // fetch(a)\n  log("fetch(a) }")\n}\nconst s = "for (x) {"; fetch(u)')).toEqual([])
    expect(at('a.py', 'for a in b:\n    """\n    requests.get(a)\n    """\n    log("requests.get(a)")')).toEqual([])
  })
  it('does not take a regular expression for a database call', () => {
    expect(at('a.ts', 'while ((m = re.exec(s))) {\n  pattern.exec(m)\n}')).toEqual([])
  })
  it('does not take a method that only looks like one', () => {
    expect(at('a.ts', 'for (const a of as) {\n  prefetch(a)\n  this.refetch(a)\n  cache.get(a)\n}')).toEqual([])
  })
  it('does not take the word for in a name or a property', () => {
    expect(at('a.ts', 'wait.for({ a })\nconst before = { for: 1 }\nfetch(u)')).toEqual([])
  })
  it('reads only languages it knows', () => {
    expect(at('a.tf', 'for (x) {\n fetch(x)\n}')).toEqual([])
  })
})

describe('loopCalls: one call made again until it works, or made later', () => {
  it('does not take a loop that tries the same call again for one call per item', () => {
    expect(at('A.cs', 'while (!success && retryIndex <= retryCount)\n{\n  client.SendAsync(req);\n}')).toEqual([])
    expect(at('A.cs', 'foreach (int delayMs in AlertRetryDelayMs)\n{\n  client.SendAsync(req);\n}')).toEqual([])
    expect(at('a.ts', 'while (tryCount < max(maxTries, 3)) {\n  await fetch(u)\n}')).toEqual([])
    expect(at('a.ts', 'for (let i = 0; i < MAX_ATTEMPTS; i++) {\n  await fetch(u)\n}')).toEqual([])
    expect(at('a.go', 'for attempt := 0; attempt < 3; attempt++ {\n\tdb.QueryRow(q)\n}')).toEqual([])
    expect(at('a.py', 'for attempt in range(3):\n    requests.get(u)')).toEqual([])
  })
  it('names the loop around the tries', () => {
    expect(at('a.ts', 'for (const u of us) {\n  for (let attempt = 0; attempt < 3; attempt++) {\n    await fetch(u)\n  }\n}')).toEqual(['web 3 in 1'])
    expect(at('a.py', 'for u in us:\n    for attempt in range(3):\n        requests.get(u)')).toEqual(['web 3 in 1'])
  })
  it('still finds a loop over things to be retried, and names that only look like tries', () => {
    expect(at('a.ts', 'for (const job of retries) {\n  await fetch(job)\n}')).toEqual(['web 2 in 1'])
    expect(at('a.ts', 'while (retryQueue.length > 0) {\n  await fetch(retryQueue.pop())\n}')).toEqual(['web 2 in 1'])
    expect(at('A.cs', 'while (queue.TryDequeue(out var item))\n{\n  client.SendAsync(item);\n}')).toEqual(['web 3 in 1'])
    expect(at('a.ts', 'for (let i = 0; i < entries.length; i++) retry(() => fetch(u))')).toEqual(['web 1 in 1'])
    expect(at('a.ts', 'for (const u of us) {\n  retry(() => fetch(u))\n}')).toEqual(['web 2 in 1'])
  })
  it('does not count a call that waits for a click', () => {
    expect(at('a.js', "all.forEach(function (b) {\n  b.addEventListener('click', function () {\n    fetch(b.url)\n  })\n})")).toEqual([])
    expect(at('a.js', "for (const b of all) {\n  $(b).on('click', () => fetch(b.url))\n  fetch(b.icon)\n}")).toEqual(['web 3 in 1'])
    expect(at('a.tsx', 'rows.map((r) => (\n  <button onClick={() => { void fetch(r.url) }}>Go</button>\n))')).toEqual([])
    expect(at('a.js', "for (const b of all) {\n  b.on('click', () => {\n    for (const u of b.urls) fetch(u)\n  })\n}")).toEqual(['web 3 in 3'])
  })

  it('reads a header longer than most', () => {
    expect(at('a.ts', `for (const u of [${'a, '.repeat(200)}b]) {\n  await fetch(u)\n}`)).toEqual(['web 2 in 1'])
  })
})

describe('loopCalls: loops whose header has no brackets around it', () => {
  it('reads a counting loop in Go', () => {
    expect(at('a.go', 'for i := 0; i < n; i++ {\n\tdb.QueryRow(q, i)\n}\ndb.QueryRow(q, 0)')).toEqual(['database 2 in 1'])
    expect(at('a.go', 'for i := 0; i < len(ids); i++ {\n\tif ok {\n\t\tdb.QueryRow(q, i)\n\t}\n}\ndb.QueryRow(q, 0)')).toEqual(['database 3 in 1'])
  })
  it('reads a header with calls and closures in it', () => {
    expect(at('a.go', 'for _, id := range ids(db.Query(q)) {\n\tdb.QueryRow(q, id)\n}\ndb.QueryRow(q, 0)')).toEqual(['database 2 in 1'])
    expect(at('a.rs', 'for u in all().iter().filter(|u| { u.ok }) {\n  client.execute(u);\n}\nclient.execute(last);')).toEqual(['database 2 in 1'])
    expect(at('a.rs', 'while let Some(u) = next() {\n  client.execute(u);\n}\nclient.execute(last);')).toEqual(['database 2 in 1'])
    expect(at('a.swift', 'for (k, v) in all {\n  client.execute(v)\n}\nclient.execute(last)')).toEqual(['database 2 in 1'])
  })
  it('reads a loop over a list written in its header, and one that never ends', () => {
    expect(at('a.go', 'for _, id := range []int{1, 2} {\n\tdb.QueryRow(q, id)\n}\ndb.QueryRow(q, 0)')).toEqual(['database 2 in 1'])
    expect(at('a.go', 'for {\n\tdb.QueryRow(q, id)\n}')).toEqual(['database 2 in 1'])
    expect(at('a.swift', 'repeat {\n  client.execute(q)\n} while more')).toEqual(['database 2 in 1'])
    expect(at('a.swift', 'do {\n  try client.execute(q)\n} catch { }')).toEqual([])
  })
  it('does not take a Rust trait for a loop', () => {
    expect(at('a.rs', "impl<'a, T> Repo<T> for Store<'a> {\n  fn one(&self) {\n    client.execute(q);\n  }\n}")).toEqual([])
    expect(at('a.rs', "fn run<F>(f: F) where F: for<'a> Fn(&'a str) {\n  client.execute(q);\n}")).toEqual([])
  })
  it('does not take the end of a repeat for the start of a loop', () => {
    expect(at('a.swift', 'repeat {\n  n += 1\n} while n < 3\nif ok {\n  client.execute(q)\n}')).toEqual([])
    expect(at('a.ts', 'do {\n  await fetch(u)\n} while (more)\nfetch(last)')).toEqual(['web 2 in 1'])
  })
  it('does not take a word of the page for a loop', () => {
    expect(at('a.tsx', 'const a = <p>Waiting for {name}</p>\nfunction go() {\n  fetch(u)\n}')).toEqual([])
    expect(at('a.tsx', 'const a = <p>Waiting for you</p>\nfunction go() {\n  fetch(u)\n}')).toEqual([])
  })
  it('reads loop, do and for await', () => {
    expect(at('a.rs', 'loop {\n  client.execute(q);\n}')).toEqual(['database 2 in 1'])
    expect(at('a.ts', 'for await (const u of us) {\n  fetch(u)\n}')).toEqual(['web 2 in 1'])
    expect(at('a.ts', 'const loop = 1\nif (x) {\n  fetch(u)\n}\nx = y.do')).toEqual([])
  })
})

describe('loopCalls: awkward text', () => {
  it('reads loops with no braces inside one another', () => {
    expect(at('a.ts', 'for (const a of as) for (const b of a) fetch(b);\nfetch(last);')).toEqual(['web 1 in 1'])
    expect(at('a.ts', 'for (const a of as)\n  for (const b of a)\n    fetch(b);\nfetch(last);')).toEqual(['web 3 in 2'])
    expect(at('a.ts', 'for (;;) x()\nfor (;;) { fetch(u) }')).toEqual(['web 2 in 2'])
  })
  it('reads past a comment block, closed or not', () => {
    expect(at('a.ts', '/* for (x) {\n fetch(a) */\nfor (const u of us) {\n  fetch(u)\n}')).toEqual(['web 4 in 3'])
    expect(at('a.ts', 'for (const u of us) {\n  fetch(u)\n  /* fetch(a)')).toEqual(['web 2 in 1'])
    expect(at('a.ts', 'for (const u of us) {\n  fetch(u)\n  // fetch(a)')).toEqual(['web 2 in 1'])
    expect(at('a.py', 'for u in us:\n  requests.get(u)\n  """\n  requests.get(a)')).toEqual(['web 2 in 1'])
  })
  it('reads past characters and strings with quotes and brackets in them', () => {
    expect(at('A.java', "for (Order o : orders) {\n  char a = '}', b = '\\'';\n  statement.executeQuery(sql);\n}")).toEqual(['database 3 in 1'])
    expect(at('a.ts', "for (const u of us) {\n  log('it\\'s }')\n  fetch(u)\n}")).toEqual(['web 3 in 1'])
    expect(at('a.ts', "for (const u of us) {\n  log('open }\n  fetch(u)\n}")).toEqual(['web 3 in 1'])
  })
  it('does not take a statement, or a function with no body, for one that makes a call', () => {
    expect(at('a.ts', 'if(x) {\n  fetch(u)\n}\nfor (const y of ys) {\n  if(y) go()\n}')).toEqual([])
    expect(at('a.ts', 'declare function load(u: string): void;\nfor (const u of us) {\n  load(u)\n}\nfetch(x)')).toEqual([])
  })
  it('does not take a function with a one-letter name for a call of itself', () => {
    expect(at('a.ts', 'for (const u of us) {\n  function f() {\n    fetch(u)\n  }\n}')).toEqual(['web 3 in 1'])
  })
})

describe('loopCalls: bounds', () => {
  it('survives brackets that do not match', () => {
    expect(at('a.ts', '}})\nfor (const u of us) {\n  fetch(u)\n}')).toEqual(['web 3 in 2'])
    expect(at('a.ts', 'for (const u of us) {\n  fetch(u)')).toEqual(['web 2 in 1'])
  })
  it('keeps a file with very many to a cap', () => {
    expect(loopCalls('a.ts', `for (const u of us) {\n${'fetch(u)\n'.repeat(500)}}`)).toHaveLength(MAX_LOOP_CALLS)
  })
  it('reads half a megabyte on one line quickly', () => {
    for (const unit of ['for(a of b){', 'fetch(u);', '((((', '))))', '"', "'", '`', '/*', 'x.map(']) {
      const text = unit.repeat(Math.floor(500_000 / unit.length))
      for (const f of ['a.ts', 'a.py', 'a.rs']) {
        const t = performance.now()
        loopCalls(f, text)
        expect(performance.now() - t, `${unit} ${f}`).toBeLessThan(2_000)
      }
    }
  })
})
