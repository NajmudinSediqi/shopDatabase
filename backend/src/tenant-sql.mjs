import { assert } from "./errors.mjs";

export const tenantTables = new Set([
  "profiles",
  "permissions",
  "roles",
  "user_roles",
  "settings",
  "categories",
  "products",
  "customers",
  "suppliers",
  "purchases",
  "sales",
  "purchase_items",
  "sale_items",
  "stock_movements",
  "customer_debts",
  "supplier_debts",
  "customer_payments",
  "supplier_payments",
  "expense_categories",
  "expenses",
  "employees",
  "salary_payments",
  "assistant_chats",
  "invoice_sequences",
  "request_receipts",
]);
export const tenantViews = {
  product_stock: ["products", "product_id"],
  customer_balances: ["customers", "customer_id"],
  supplier_balances: ["suppliers", "supplier_id"],
  supplier_product_credit_ranges: ["suppliers", "supplier_id"],
  supplier_purchase_due_ranges: ["suppliers", "supplier_id"],
  supplier_product_allocations: ["purchases", "purchase_id"],
  supplier_invoice_payments: ["suppliers", "supplier_id"],
};
const scopedTables = new Set([...tenantTables, ...Object.keys(tenantViews)]);
const globalTables = new Set(["auth_users", "auth_sessions", "auth_invitations", "app_locks"]);
const keywords = new Set(
  "WHERE ON LEFT RIGHT INNER OUTER CROSS JOIN ORDER GROUP LIMIT HAVING UNION FOR SET VALUES OFFSET AS USE FORCE IGNORE WINDOW RETURNING".split(
    " ",
  ),
);

// Tokenize server-authored SQL only. Values remain bound parameters. Strings and
// quoted identifiers are never mistaken for table references or clause boundaries.
export function sqlTokens(text) {
  const result = [];
  let depth = 0;
  const pattern =
    /\s+|--[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|''|[^'])*'|"(?:\\.|""|[^"])*"|`(?:``|[^`])*`|[A-Za-z_][A-Za-z_0-9]*|[0-9]+|./gy;
  let match;
  while ((match = pattern.exec(text))) {
    const value = match[0];
    if (/^\s|^--|^\/\*/.test(value)) continue;
    if (value === ")") depth--;
    result.push({
      value,
      word: value.replace(/^`|`$/g, "").toLowerCase(),
      start: match.index,
      end: pattern.lastIndex,
      depth,
    });
    if (value === "(") depth++;
  }
  assert(depth === 0, 500, "Unbalanced tenant query");
  return result;
}
function change(text, edits) {
  for (const e of edits.sort((a, b) => b.start - a.start))
    text = text.slice(0, e.start) + e.value + text.slice(e.end);
  return text;
}
export function scopeSql(text, uid) {
  assert(
    typeof uid === "string" && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(uid),
    500,
    "Authenticated tenant is required",
  );
  const literal = `'${uid}'`,
    tokens = sqlTokens(text),
    edits = [];
  const command = tokens[0]?.word;
  assert(
    ["select", "insert", "update", "delete"].includes(command),
    500,
    "Unsupported tenant SQL command",
  );
  const locking = tokens.some((t) => t.depth === 0 && t.word === "for");
  const predicates = [];
  let mutationTable;
  if (command === "update" || command === "delete") {
    const index = command === "update" ? 1 : tokens.findIndex((t) => t.word === "from") + 1;
    mutationTable = tokens[index]?.word;
    assert(
      tenantTables.has(mutationTable) || globalTables.has(mutationTable),
      500,
      "Unknown tenant mutation table",
    );
    if (tenantTables.has(mutationTable)) {
      predicates.push(`\`${mutationTable}\`.uid=${literal}`);
      const setIndex = tokens.findIndex((t) => t.depth === 0 && t.word === "set");
      if (setIndex >= 0)
        for (let i = setIndex + 1; i < tokens.length && tokens[i].word !== "where"; i++)
          assert(
            !(tokens[i].word === "uid" && tokens[i + 1]?.value === "="),
            403,
            "Tenant ownership cannot be changed",
          );
    }
  }
  if (command === "insert") {
    const into = tokens.findIndex((t) => t.word === "into"),
      table = tokens[into + 1]?.word;
    assert(tenantTables.has(table) || globalTables.has(table), 500, "Unknown tenant insert table");
    if (tenantTables.has(table)) {
      const open = tokens[into + 2];
      assert(open?.value === "(", 500, "Tenant insert requires explicit columns");
      const end = tokens.findIndex((t, i) => i > into + 2 && t.value === ")" && t.depth === 0);
      assert(
        end > 0 && !tokens.slice(into + 3, end).some((t) => t.word === "uid"),
        403,
        "Tenant ownership is server assigned",
      );
      edits.push({ start: tokens[end].start, end: tokens[end].start, value: ",uid" });
      assert(tokens[end + 1]?.word === "values", 500, "Unsupported tenant insert form");
      let rows = 0;
      for (let i = end + 2; i < tokens.length; i++) {
        if (tokens[i].depth === 0 && tokens[i].word === "on") break;
        if (tokens[i].value === ")" && tokens[i].depth === 0) {
          edits.push({ start: tokens[i].start, end: tokens[i].start, value: `,${literal}` });
          rows++;
        }
      }
      assert(rows > 0, 500, "Missing tenant insert values");
      for (let i = end + 2; i < tokens.length; i++)
        assert(
          !(tokens[i].word === "uid" && tokens[i + 1]?.value === "="),
          403,
          "Tenant ownership cannot be changed",
        );
    }
  }
  for (let i = 0; i < tokens.length - 1; i++) {
    const token = tokens[i];
    if (!["from", "join"].includes(token.word)) continue;
    const table = tokens[i + 1];
    if (table.value === "(") continue;
    // The application's SQL uses explicit JOINs. Never silently accept a new
    // comma-separated table form that could bypass the per-table rewrite.
    for (let j = i + 2; j < tokens.length; j++) {
      if (tokens[j].depth < token.depth) break;
      if (
        tokens[j].depth === token.depth &&
        ["where", "group", "order", "limit", "union", "for"].includes(tokens[j].word)
      )
        break;
      assert(
        !(tokens[j].depth === token.depth && tokens[j].value === ","),
        500,
        "Use explicit tenant joins",
      );
    }
    assert(tokens[i + 2]?.value !== ".", 500, "Qualified tenant table access is forbidden");
    assert(
      scopedTables.has(table.word) || globalTables.has(table.word),
      500,
      "Unknown tenant read table",
    );
    if (!scopedTables.has(table.word)) continue;
    if (command === "delete" && token.depth === 0) continue;
    let alias = tokens[i + 2];
    if (alias?.word === "as") alias = tokens[i + 3];
    const hasAlias =
      alias &&
      alias.depth === table.depth &&
      /^[a-z_]/i.test(alias.word) &&
      !keywords.has(alias.word.toUpperCase());
    if (locking && command === "select" && token.depth === 0) {
      assert(
        !tokens.some((t) => t.depth === 0 && t.word === "join"),
        500,
        "Unsupported joined tenant lock",
      );
      predicates.push(`${hasAlias ? alias.value : table.value}.uid=${literal}`);
    } else {
      edits.push({
        start: table.start,
        end: table.end,
        value: `(SELECT * FROM \`${table.word}\` WHERE uid=${literal})${hasAlias ? "" : ` AS \`${table.word}\``}`,
      });
    }
  }
  if (predicates.length) {
    const where = tokens.find((t) => t.depth === 0 && t.word === "where");
    const boundary = tokens.find(
      (t) => t.depth === 0 && ["order", "group", "limit", "for", "returning"].includes(t.word),
    );
    const end = boundary?.start ?? text.length;
    if (where) {
      edits.push({ start: where.end, end: where.end, value: " (" });
      edits.push({ start: end, end, value: `) AND ${predicates.join(" AND ")} ` });
    } else edits.push({ start: end, end, value: ` WHERE ${predicates.join(" AND ")} ` });
  }
  return change(text, edits);
}

export function tenantSql(sql, uid) {
  const scoped = async (strings, ...values) => scoped.unsafe(strings.join("?"), values);
  scoped.unsafe = (text, values = []) => {
    // Fixed schema introspection used by loadColumns; never business data.
    if (
      /^SELECT TABLE_NAME AS table_name,COLUMN_NAME AS column_name FROM information_schema\.columns WHERE TABLE_SCHEMA=DATABASE\(\)$/i.test(
        text.trim(),
      )
    )
      return sql.unsafe(text, values);
    return sql.unsafe(scopeSql(text, uid), values);
  };
  scoped.tenantUid = uid;
  scoped.json = sql.json;
  scoped.begin = (callback) =>
    sql.begin ? sql.begin((tx) => callback(tenantSql(tx, uid))) : callback(scoped);
  scoped.connection = (callback) =>
    sql.connection ? sql.connection((tx) => callback(tenantSql(tx, uid))) : callback(scoped);
  return scoped;
}
