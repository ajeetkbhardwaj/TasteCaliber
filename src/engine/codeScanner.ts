export interface CodeMatchLocation {
  line: number;
  column: number;
  excerpt: string;
}

export interface ScannedCodeSurface {
  raw: string;
  /** Source with comments and plain string literals replaced by spaces while preserving newlines & offsets 1:1 */
  codeOnly: string;
  totalLines: number;
  codeLines: number;
  commentLines: number;
  maxBraceNesting: number;
  /** Extracted template literal snippets with start index/line so SQL interpolation checks stay accurate */
  templateLiterals: Array<{
    text: string;
    startOffset: number;
    line: number;
    column: number;
  }>;
}

function usesHashComments(filePath?: string | null, raw?: string): boolean {
  if (filePath) {
    const p = filePath.toLowerCase();
    if (/\.(py|pyi|sh|bash|zsh|yml|yaml|toml|rb|tf)$/.test(p) || p.endsWith('dockerfile')) {
      return true;
    }
  }
  if (raw && (/^#!/.test(raw.trimStart()) || /\bdef\s+\w+\s*\(/.test(raw))) {
    return true;
  }
  return false;
}

export function locateOffset(raw: string, offset: number): CodeMatchLocation {
  const safeOffset = Math.max(0, Math.min(offset, raw.length));
  let line = 1;
  let lastNewline = -1;
  for (let i = 0; i < safeOffset; i++) {
    if (raw.charCodeAt(i) === 10) {
      line++;
      lastNewline = i;
    }
  }
  const column = safeOffset - lastNewline;
  const lineEnd = raw.indexOf('\n', lastNewline + 1);
  const fullLine = raw.slice(lastNewline + 1, lineEnd === -1 ? raw.length : lineEnd).trim();
  return {
    line,
    column,
    excerpt: fullLine.slice(0, 120),
  };
}

/**
 * Zero-dependency multi-language lexical & structural scanner.
 * Replaces comments and non-template string literals with spaces (1:1 character length)
 * so rule matchers never false-positive on comments/docs while preserving exact line & column numbers.
 */
export function scanCodeStructure(raw: string, filePath?: string | null): ScannedCodeSurface {
  const n = raw.length;
  const out: string[] = new Array(n);
  const hashComments = usesHashComments(filePath, raw);
  const templateLiterals: ScannedCodeSurface['templateLiterals'] = [];

  let i = 0;
  let braceDepth = 0;
  let maxBraceNesting = 0;
  const commentLineSet = new Set<number>();
  const codeLineSet = new Set<number>();
  let currentLine = 1;
  let lastNonWsChar = '';
  let lastWord = '';

  const blankChar = (ch: string): string => (ch === '\n' ? '\n' : ' ');

  const canStartRegex = (): boolean => {
    if (hashComments) return false;
    if (!lastNonWsChar) return true;
    if ('([{:;,=!?&|+-*~^<>%'.includes(lastNonWsChar)) return true;
    return /^(return|throw|case|typeof|void|delete|in|of|await|yield|else)$/.test(lastWord);
  };

  while (i < n) {
    const ch = raw[i];
    const next = i + 1 < n ? raw[i + 1] : '';

    // Python triple-quoted docstrings / multi-line strings
    if (hashComments && ((ch === '"' && raw.slice(i, i + 3) === '"""') || (ch === "'" && raw.slice(i, i + 3) === "'''"))) {
      const quote = raw.slice(i, i + 3);
      out[i] = ' ';
      out[i + 1] = ' ';
      out[i + 2] = ' ';
      i += 3;
      while (i < n) {
        if (raw.slice(i, i + 3) === quote) {
          out[i] = ' ';
          out[i + 1] = ' ';
          out[i + 2] = ' ';
          i += 3;
          break;
        }
        commentLineSet.add(currentLine);
        if (raw[i] === '\n') currentLine++;
        out[i] = blankChar(raw[i]);
        i++;
      }
      lastNonWsChar = quote[0];
      lastWord = '';
      continue;
    }

    // Line comments: // or #
    if ((ch === '/' && next === '/') || (hashComments && ch === '#')) {
      commentLineSet.add(currentLine);
      while (i < n && raw[i] !== '\n') {
        out[i] = ' ';
        i++;
      }
      continue;
    }

    // Block comments: /* ... */
    if (ch === '/' && next === '*') {
      out[i] = ' ';
      out[i + 1] = ' ';
      i += 2;
      while (i < n) {
        commentLineSet.add(currentLine);
        if (raw[i] === '*' && raw[i + 1] === '/') {
          out[i] = ' ';
          out[i + 1] = ' ';
          i += 2;
          break;
        }
        if (raw[i] === '\n') currentLine++;
        out[i] = blankChar(raw[i]);
        i++;
      }
      continue;
    }

    // JS/TS regex literal (/pattern/flags) so embedded quotes or // do not corrupt scanning
    if (ch === '/' && next !== '/' && next !== '*' && canStartRegex()) {
      codeLineSet.add(currentLine);
      out[i] = '/';
      i++;
      let inCharClass = false;
      while (i < n) {
        const rc = raw[i];
        if (rc === '\n') {
          currentLine++;
          out[i] = '\n';
          i++;
          break;
        }
        if (rc === '\\' && i + 1 < n) {
          out[i] = ' ';
          out[i + 1] = raw[i + 1] === '\n' ? '\n' : ' ';
          if (raw[i + 1] === '\n') currentLine++;
          i += 2;
          continue;
        }
        if (rc === '[' && !inCharClass) inCharClass = true;
        else if (rc === ']' && inCharClass) inCharClass = false;
        else if (rc === '/' && !inCharClass) {
          out[i] = '/';
          i++;
          while (i < n && /[a-z]/i.test(raw[i])) {
            out[i] = raw[i];
            i++;
          }
          break;
        }
        out[i] = ' ';
        i++;
      }
      lastNonWsChar = '/';
      lastWord = '';
      continue;
    }

    // Single or double quoted string literals (keep opening/closing quote, blank interior)
    if (ch === '"' || ch === "'") {
      const quote = ch;
      codeLineSet.add(currentLine);
      out[i] = quote;
      i++;
      while (i < n) {
        const c = raw[i];
        if (c === '\\' && i + 1 < n) {
          out[i] = ' ';
          if (raw[i + 1] === '\n') currentLine++;
          out[i + 1] = blankChar(raw[i + 1]);
          i += 2;
          continue;
        }
        if (c === quote) {
          out[i] = quote;
          i++;
          break;
        }
        if (c === '\n') {
          currentLine++;
          out[i] = '\n';
          i++;
          break;
        }
        out[i] = ' ';
        i++;
      }
      lastNonWsChar = quote;
      lastWord = '';
      continue;
    }

    // Backtick template literal (tracks nested ${ ... } blocks, object literals, and inner strings)
    if (ch === '`') {
      const tplStart = i;
      const loc = locateOffset(raw, tplStart);
      const scanTemplate = (startIdx: number): number => {
        codeLineSet.add(currentLine);
        out[startIdx] = '`';
        let j = startIdx + 1;
        while (j < n) {
          const c = raw[j];
          if (c === '\\' && j + 1 < n) {
            out[j] = ' ';
            if (raw[j + 1] === '\n') currentLine++;
            out[j + 1] = blankChar(raw[j + 1]);
            j += 2;
            continue;
          }
          if (c === '$' && raw[j + 1] === '{') {
            out[j] = '$';
            out[j + 1] = '{';
            j += 2;
            let exprDepth = 1;
            while (j < n && exprDepth > 0) {
              const ec = raw[j];
              if (ec === '\\' && j + 1 < n) {
                out[j] = raw[j];
                out[j + 1] = raw[j + 1];
                if (raw[j + 1] === '\n') currentLine++;
                j += 2;
                continue;
              }
              if (ec === '"' || ec === "'") {
                const q = ec;
                out[j] = q;
                j++;
                while (j < n) {
                  const sc = raw[j];
                  if (sc === '\\' && j + 1 < n) {
                    out[j] = ' ';
                    if (raw[j + 1] === '\n') currentLine++;
                    out[j + 1] = blankChar(raw[j + 1]);
                    j += 2;
                    continue;
                  }
                  if (sc === q) {
                    out[j] = q;
                    j++;
                    break;
                  }
                  if (sc === '\n') {
                    currentLine++;
                    out[j] = '\n';
                    j++;
                    break;
                  }
                  out[j] = ' ';
                  j++;
                }
                continue;
              }
              if (ec === '`') {
                j = scanTemplate(j);
                continue;
              }
              if (ec === '{') {
                exprDepth++;
              } else if (ec === '}') {
                exprDepth--;
              }
              if (ec === '\n') currentLine++;
              out[j] = ec;
              j++;
            }
            continue;
          }
          if (c === '`') {
            out[j] = '`';
            j++;
            break;
          }
          if (c === '\n') currentLine++;
          out[j] = blankChar(c);
          j++;
        }
        return j;
      };

      i = scanTemplate(tplStart);
      templateLiterals.push({
        text: raw.slice(tplStart, i),
        startOffset: tplStart,
        line: loc.line,
        column: loc.column,
      });
      lastNonWsChar = '`';
      lastWord = '';
      continue;
    }

    if (ch === '{') {
      braceDepth++;
      if (braceDepth > maxBraceNesting) maxBraceNesting = braceDepth;
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
    }

    if (ch === '\n') {
      currentLine++;
      lastWord = '';
    } else if (ch !== ' ' && ch !== '\t' && ch !== '\r') {
      codeLineSet.add(currentLine);
      lastNonWsChar = ch;
      if (/[a-zA-Z0-9_$]/.test(ch)) {
        lastWord += ch;
      } else {
        lastWord = '';
      }
    }

    out[i] = ch;
    i++;
  }

  return {
    raw,
    codeOnly: out.join(''),
    totalLines: raw.split(/\r?\n/).length,
    codeLines: codeLineSet.size,
    commentLines: commentLineSet.size,
    maxBraceNesting,
    templateLiterals,
  };
}

export function findFirstCodeMatch(scan: ScannedCodeSurface, pattern: RegExp): CodeMatchLocation | null {
  const flags = pattern.flags.replace(/g/g, '');
  const match = new RegExp(pattern.source, flags).exec(scan.codeOnly);
  if (!match) return null;
  return locateOffset(scan.raw, match.index);
}
