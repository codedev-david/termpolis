# Gemini worst-case regex timing (david-linux, job d07a14d72cfc13ab-fb473bcd6409, origin/main cfb86bc1, 2026-11-24)
50,000-char worst-case inputs, node re.exec, 5 s cap. 24 candidates timed, 18 over 100 ms. Rewrites were checked by Gemini at <=1 ms on the same inputs. They are UNVERIFIED for match equivalence; the implementer must prove that with tests.

| file:line | pattern (summary) | input | ms | suggested rewrite |
|---|---|---|---|---|
| codeGraphExtract.ts:74 | `import\s+(?:[^'"]*\s+from\s+)?['"]...` | "import"+50k spaces+"!" | >5000 | `\bimport\s+(?:[^\s'"][^'";]{0,2000}\bfrom\s+)?['"]([^'"]+)['"]` |
| codeGraphExtract.ts:123,124,125 (Java class/interface/enum) | `^[ \t]*(?:mods\|\s)*class\s+` | 50k spaces | >5000 | `^[ \t]*(?:(?:mods)[ \t]+)*class\s+` |
| codeGraphExtract.ts:136-140 (C# class/record/interface/struct/enum) | same `(?:mods\|\s)*` shape | 50k spaces | 4600->5000+ | same rewrite |
| codeGraphExtract.ts:152-156 (Swift func/class/struct/enum/protocol) | same shape | 50k spaces | 4684->5000+ | same rewrite |
| world/compile.ts:142 | `^metadata:\s*\r?\n(?:[ \t]+[^\n]*\n)*?[ \t]+name:...` | "metadata:"+"\n ".repeat(24995) | 3622 | `^metadata:[ \t]*\r?\n(?:[ \t]+(?:[^\s][^\r\n]*)?\r?\n)*?[ \t]+name:[ \t]*...` |
| codeGraphExtract.ts:62 | `function\s*\*?\s*(name)` | "function"+50k spaces | 3311 | `function(?:\s*\*\s*\|\s+)(name)` |
| world/detectors/processes.ts:27 | `...require\(\s*)\s*['"]child_process` | "const {}=require("+50k spaces | 3003 | drop the doubled `\s*` |
| codeGraphExtract.ts:117 | `\([^{}]*\)\s*(?:where\s[^{]+)?\{` | " a b("+") where ".repeat(6249) | 332 | `\([^(){}]*\)` |

Realistic trigger: the `(?:mods|\s)*` shape with the m flag also crosses newlines, so a file with thousands of blank or whitespace-only lines hits it, and no crafted input is needed.
Full log: /tmp/regex-audit.md on david-linux.
