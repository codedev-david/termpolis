// C# links: a `using` names a whole namespace, so a file is linked to the files that declare the types it names.
import { describe, expect, it } from 'vitest'
import { fill, linear, TIMED } from './_linearTime'
import { resolveImport } from '../../src/main/world/group'
import { resolveLangImports, scanLangImports } from '../../src/main/world/langImports'

/** Scan every file, resolve, and read each specifier back to the file it names. */
function links(project: Record<string, string>): Record<string, string[]> {
  const files = Object.keys(project)
  const has = new Set(files)
  const scans = new Map(files.map((f) => [f, scanLangImports(f, project[f]) ?? {}]))
  return Object.fromEntries([...resolveLangImports(files, scans, [])].map(([f, specs]) => [f, specs.map((s) => resolveImport(f, s, has) as string).sort()]))
}

describe('C# links', () => {
  it('links a file to the one that declares the type it names, not to the whole namespace it opens', () => {
    expect(
      links({
        'Web/HomeController.cs': 'using Shop.Data;\nnamespace Shop.Web;\npublic class HomeController(IOrders orders) { }',
        'Data/IOrders.cs': 'namespace Shop.Data { public interface IOrders { } }',
        'Data/Customer.cs': 'namespace Shop.Data { public class Customer { } }'
      })
    ).toEqual({ 'Web/HomeController.cs': ['Data/IOrders.cs'] })
  })

  it('links only a type its file can see', () => {
    const decl = 'namespace Shop.Data; public class Order { }'
    expect(links({ 'a.cs': 'namespace Other; class A { Order o; }', 'Order.cs': decl })).toEqual({})
    // A type of its own namespace, or of one around it, needs no using.
    expect(links({ 'a.cs': 'namespace Shop.Data.Sql; class A { Order o; }', 'Order.cs': decl })).toEqual({ 'a.cs': ['Order.cs'] })
    // A type in no namespace is seen everywhere.
    expect(links({ 'a.cs': 'namespace X; class A { Order o; }', 'Order.cs': 'class Order { }' })).toEqual({ 'a.cs': ['Order.cs'] })
  })

  it('takes the nearest namespace that declares the name', () => {
    expect(
      links({
        'a.cs': 'using Far;\nnamespace Near.Deep; class A { Item i; }',
        'far/Item.cs': 'namespace Far; class Item { }',
        'near/Item.cs': 'namespace Near; class Item { }'
      })
    ).toEqual({ 'a.cs': ['near/Item.cs'] })
  })

  it('between copies of one type takes the one in the nearest folder', () => {
    const copy = 'namespace S; class Settings { }'
    expect(links({ 'b/x/Use.cs': 'namespace S; class Use { Settings s; }', 'a/Settings.cs': copy, 'b/y/Settings.cs': copy })).toEqual({ 'b/x/Use.cs': ['b/y/Settings.cs'] })
  })

  it('a partial type links to the file named after it, and never to the file itself', () => {
    const part = 'namespace S; partial class Big { }'
    expect(links({ 'Use.cs': 'namespace S; class Use { Big b; }', 'Big.Extra.cs': part, 'Big.cs': part })).toEqual({ 'Use.cs': ['Big.cs'] })
  })

  it('reads a global using for the project folder it stands in', () => {
    const decl = 'namespace Shop.Data; public class Order { }'
    const use = 'namespace X; class A { Order o; }'
    expect(links({ 'web/Properties/Usings.cs': 'global using Shop.Data;', 'web/in/A.cs': use, 'other/A.cs': use, 'd/Order.cs': decl })).toEqual({ 'web/in/A.cs': ['d/Order.cs'] })
  })

  it('reads an alias, a static using and an attribute', () => {
    expect(
      links({
        'a.cs': 'using O = Shop.Data.Order;\nusing static Shop.Tools.Money;\nusing Shop.Web;\nnamespace X;\n[Audit] class A { O o; }',
        'Order.cs': 'namespace Shop.Data; class Order { }',
        'Money.cs': 'namespace Shop.Tools; static class Money { }',
        'AuditAttribute.cs': 'namespace Shop.Web; class AuditAttribute { }'
      })
    ).toEqual({ 'a.cs': ['AuditAttribute.cs', 'Money.cs', 'Order.cs'] })
  })

  it('does not take a member, a property name, a string or a comment for a type', () => {
    const quiet = [
      'namespace S;',
      '// Order',
      '/* Order */',
      'class A {',
      '  int Order { get; set; }',
      '  int M(Dto d) { Order = d.Order; Log("Order"); Log(@"C:\\"); Log("""a "Order" b"""); Log($@"x ""Order"" y"); return d?.Order; }',
      '}'
    ].join('\n')
    expect(links({ 'a.cs': quiet, 'Order.cs': 'namespace S; class Order { }' })).toEqual({})
    // The same places with a type in them.
    for (const use of ['Order o;', 'object o = new Order();', 'List<Order> o;', 'void M(Order o) { }', 'object o = Order.Empty;', 'bool B(object o) => o is Order;'])
      expect(links({ 'a.cs': `namespace S; class A { ${use} }`, 'Order.cs': 'namespace S; class Order { }' }), use).toEqual({ 'a.cs': ['Order.cs'] })
  })

  it('reads every kind of top-level type, in nested and in several namespaces, and leaves nested types out', () => {
    const scan = scanLangImports(
      'a.cs',
      '\ufeffnamespace A { namespace B { class C<T> where T : class { class Inner { } } } record struct D(int X); }\nnamespace E { interface F { } enum G { X } delegate void H(int a); struct I { } record J; }'
    )
    expect(scan?.decls).toEqual(['A.B.C', 'A.D', 'E.F', 'E.G', 'E.H', 'E.I', 'E.J'])
  })

  it('reads hostile text in time that grows with its length', TIMED, () => {
    for (const piece of ['namespace ', 'using ', 'delegate ', 'class ', 'A ', 'A   (', '"', '@"', '"""', '{', "'", '/*', '[A', '\n    '])
      linear((n) => fill(piece, n), (x) => scanLangImports('a.cs', x), 40_000, piece)
  })

  it('reads on after a string with an escaped quote in it', () => {
    const decl = 'namespace S; class Order { } class Said { }'
    expect(links({ 'a.cs': 'namespace S; class A { string s = "a \\" Said "; Order o; }', 'Order.cs': decl })).toEqual({ 'a.cs': ['Order.cs'] })
    expect(links({ 'a.cs': 'namespace S; class A { string s = "a \\" Said "; }', 'Order.cs': decl })).toEqual({})
  })

  it('a full name links only to the type of that very namespace', () => {
    const elsewhere = { 'Other.cs': 'namespace Other; class Order { }' }
    expect(links({ 'a.cs': 'using O = Shop.Order;', ...elsewhere })).toEqual({})
    expect(links({ 'a.cs': 'using O = Shop.Order;', ...elsewhere, 'Shop.cs': 'namespace Shop; class Order { }' })).toEqual({ 'a.cs': ['Shop.cs'] })
  })

  it('reads the first 600 names of a file, and does without a file that was not read', () => {
    const many = Array.from({ length: 600 }, (_, i) => `N${i} n${i};`).join(' ')
    const decl = 'namespace S; class Last { }'
    expect(links({ 'a.cs': `namespace S; class A { Last l; ${many} }`, 'Last.cs': decl })).toEqual({ 'a.cs': ['Last.cs'] })
    expect(links({ 'a.cs': `namespace S; class A { ${many} Last l; }`, 'Last.cs': decl })).toEqual({})
    expect(resolveLangImports(['a.cs'], new Map(), []).size).toBe(0)
  })
})
