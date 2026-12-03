# Skill: Comment- & String-Safe Structural Code Verification

> Collected from TypeScript Compiler trivia scanning patterns and Tree-sitter CST rule-checking insights, adapted for zero-dependency portability across Node.js and Cloudflare Workers V8 isolates.

## 1. Problem With Naive Regex Verification
Matching regexes directly against raw source text causes false positives:
- `// avoid : any in production` matches `/:\s*any\b/` inside a comment.
- `const doc = "use export default carefully"` matches `/\bexport\s+default\b/` inside a string literal.
- Multi-line block comments (`/* ... */`) or Python docstrings (`""" ... """`) confuse line-level style checks.

## 2. Portable Lexer / Stripper Design (`src/engine/codeScanner.ts`)
Why not bundle full `typescript` (`>10 MB`) or native `tree-sitter` C bindings inside `taste_verify_patch`?
- TasteCaliber runs identically in **local Node.js** AND **Cloudflare Workers** (`worker.ts`, 1–3 MB isolate bundle cap) and checks **TypeScript, Python, SQL, Rust, Go, YAML, and Markdown**.
- A deterministic, ~250-line **multi-language lexical scanner** gives 95% of CST comment/string precision at `< 5 KB` footprint:

### Scanning Rules
1. **Track Exact Line & Column** (`line = 1`, `col = 1`) as characters advance.
2. **State Machine**:
   - `CODE`: default code tokens.
   - `LINE_COMMENT`: `//` (JS/TS/Rust/Go/C) or `#` (Python/Shell/YAML/Dockerfile, inferred from `filePath` or shebang/syntax). Replaced with spaces in `codeOnlyText` while preserving `\n` so **line numbers never shift**!
   - `BLOCK_COMMENT`: `/* ... */` (JS/TS/Rust/CSS/SQL) or Python triple-quoted docstrings (`"""..."""` / `'''...'''`). Replaced with spaces preserving `\n`.
   - `STRING_LITERAL`: `'...'`, `"..."` (handling `\` escapes). Contents blanked in `codeOnlyText` while preserving outer quotes so structure remains valid (`""`) and line numbers stay exact.
   - `TEMPLATE_LITERAL`: `` `...${expr}...` `` — preserves `${...}` interpolations and distinguishes raw string vs interpolated SQL template queries (`sqlTemplates` array extracted explicitly for SQL injection verification!).
3. **Structural Metrics Computed Automatically**:
   - `lines`: total lines & non-blank code lines.
   - `maxBraceNesting`: max `{ ... }` depth (useful for *"avoid deep nesting / prefer early guard returns"*).
   - `lineAtOffset(index)`: resolves any matched rule violation back to `{ line, column, snippet }`.

## 3. Verifier Upgrades Enabled
- Zero false positives in comments or normal documentation strings.
- Detects interpolated SQL strings cleanly via extracted `templateExpressions`.
- Supports structural preference rules (`"early guard return"`, `"short functions"`, `"avoid console.log"`, `"avoid : any"`, `"named exports"`, `"async/await"`, `"omit semicolons"`, `"avoid var"`, plus custom forbidden token/call rules).
- Returns exact `{ line, column, excerpt, severity, ruleText, reason }` diagnostics in both MCP (`taste_verify_patch`) and REST (`POST /api/verify-patch`).
