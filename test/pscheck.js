// Minimal static checks for generated PowerShell (no PowerShell needed).
// Walks the text, skipping comments and string contents, and checks that
// (), {}, [] and here-strings are balanced. Returns a list of problems.
'use strict';

function checkPs(src) {
  const problems = [];
  const stack = [];
  const pairs = { ')': '(', '}': '{', ']': '[' };
  let i = 0, line = 1;
  const n = src.length;
  const isSingleQuote = (c) => c === "'" || c === '‘' || c === '’' || c === '‚' || c === '‛';
  while (i < n) {
    const c = src[i];
    if (c === '\n') { line++; i++; continue; }
    // block comment
    if (c === '<' && src[i + 1] === '#') {
      const end = src.indexOf('#>', i + 2);
      if (end < 0) { problems.push('unclosed <# comment at line ' + line); break; }
      line += (src.slice(i, end).match(/\n/g) || []).length; i = end + 2; continue;
    }
    if (c === '#') { while (i < n && src[i] !== '\n') i++; continue; }
    // here-strings
    if (c === '@' && (src[i + 1] === "'" || src[i + 1] === '"') && (src[i + 2] === '\n' || (src[i + 2] === '\r' && src[i + 3] === '\n'))) {
      const q = src[i + 1];
      const end = src.indexOf('\n' + q + '@', i);
      if (end < 0) { problems.push('unclosed here-string at line ' + line); break; }
      line += (src.slice(i, end + 1).match(/\n/g) || []).length; i = end + 3; continue;
    }
    if (isSingleQuote(c)) {
      i++;
      for (;;) {
        if (i >= n) { problems.push('unclosed single-quoted string starting line ' + line); return problems; }
        if (isSingleQuote(src[i])) { if (isSingleQuote(src[i + 1])) { i += 2; continue; } i++; break; }
        if (src[i] === '\n') line++;
        i++;
      }
      continue;
    }
    if (c === '"') {
      // double-quoted: skip, honouring `" and "" escapes and $( ... ) subexpressions
      i++;
      let depth = 0;
      for (;;) {
        if (i >= n) { problems.push('unclosed double-quoted string starting line ' + line); return problems; }
        const d = src[i];
        if (d === '`') { i += 2; continue; }
        if (d === '$' && src[i + 1] === '(') { depth++; i += 2; continue; }
        if (depth > 0) {
          if (d === '(') depth++;
          else if (d === ')') depth--;
          else if (d === "'") { i++; while (i < n && src[i] !== "'") i++; }
          i++; continue;
        }
        if (d === '"') { if (src[i + 1] === '"') { i += 2; continue; } i++; break; }
        if (d === '\n') line++;
        i++;
      }
      continue;
    }
    if (c === '`') { i += 2; continue; }
    if (c === '(' || c === '{' || c === '[') stack.push({ c, line });
    else if (c === ')' || c === '}' || c === ']') {
      const top = stack.pop();
      if (!top || top.c !== pairs[c]) { problems.push('unbalanced ' + c + ' at line ' + line + (top ? ' (open ' + top.c + ' from line ' + top.line + ')' : '')); return problems; }
    }
    i++;
  }
  for (const s of stack) problems.push('unclosed ' + s.c + ' from line ' + s.line);
  return problems;
}

module.exports = { checkPs };
