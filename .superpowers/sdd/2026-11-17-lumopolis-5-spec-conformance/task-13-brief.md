### Task 13: Gateway: world_annotate and the full world_read (#105, #103)

**Files:**
- Modify: `src/main/world/worldGatewayTransport.ts:25-37` (constants), `:135-201` (read), `:242-246` (`callTool`)
- Modify: `src/main/world/worldClient.ts` (`read` gains `cards` and `plan`)
- Create: `src/main/world/cardText.ts` (plain-text cards for agents)
- Test: `tests/electron/worldGatewayTransport.test.ts`, `tests/electron/worldCardText.test.ts`, `tests/electron/worldClient.test.ts`

**Interfaces:**
- Consumes: `WorldClient.annotate` and the annotation caps (Task 5), and `PlanReconcile.changed` (Task 10).
- Produces:
  - `WORLD_ANNOTATE_TOOL = 'world_annotate'`.
  - The arguments are `{ cwd?: string; designKey?: string; id: string; text: string; evidence?: { kind: EvidenceKind; ref: string; excerpt?: string }[] }`.
    - The stored claim is always `state: 'observed'`. Ruling: agent claims are observed; `verified` comes from tests or a person, as spec §5.2 defines it.
    - Evidence refs that are absolute paths inside the root become repository-relative. Paths outside the root are dropped.
  - `WorldQuery` adds `cards?: boolean` and `plan?: boolean`.
  - `WorldReadResult` adds `cards?: Record<string, string>` and `plan?: { proposals: { id: string; title: string; missing: string[]; changed: string[]; extra: string[]; removes: string[] }[] }`.
  - `cardText(doc: WorldDoc, id: string): string`: the same facts as the HTML card, as plain text, with each claim followed by `[<state>]`.
  - The tool description stays at 300 characters or fewer, enforced by a test.

- [ ] **Step 1: Write the failing tests**

```ts
test('world_annotate stores an observed claim and world_read returns it', ...)
test('world_annotate refuses an unknown id with "No part with that id."', ...)
test('world_annotate forces state observed even when the agent sends verified', ...)
test('world_annotate caps text at 400 chars and evidence at 8, and makes inside-root paths relative and drops outside ones', ...)
test('world_read {cards:true} returns a plain-text card per item, with claim states', ...)
test('world_read {plan:true} returns each proposal with missing, changed, extra and removes', ...)
test('the world_annotate tool description is at most 300 characters', ...)
```

- [ ] **Step 2: Run them and see them fail.** Run `V` on the three files. Expected: FAIL.
- [ ] **Step 3: Implement it.** `callTool` routes the third tool. `gateway_list_tools` lists it under `lumopolis`, and no top-level MCP tool is added.
- [ ] **Step 4: Run the tests and see them pass.** Run `COV` and `TSC`. Expected: PASS at 100%.
- [ ] **Step 5: Commit** with the message `lumopolis: world_annotate, and world_read returns cards and plan versus built`

---

