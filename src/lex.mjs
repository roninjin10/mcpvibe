// Tokenize only to locate declaration boundaries. Expressions are copied verbatim.
export function lex(source) {
  const tokens = [],
    holes = [];
  const starts = [0];
  for (let i = source.indexOf("\n"); i >= 0; i = source.indexOf("\n", i + 1))
    starts.push(i + 1);
  let pos = 0,
    line = 0;
  function quoted(i, quote) {
    for (i++; i < source.length; i++) {
      if (source[i] === "\\") i++;
      else if (source[i] === quote) return i + 1;
    }
    return i;
  }
  function template(i) {
    for (i++; i < source.length; i++) {
      if (source[i] === "\\") i++;
      else if (source.charCodeAt(i) === 96) return i + 1;
      else if (source.startsWith("${", i)) {
        let depth = 1;
        i += 2;
        let previous = "";
        while (i < source.length && depth) {
          const end = next(i, previous);
          const part = source.slice(i, end);
          if (part === "{") depth++;
          if (part === "}") depth--;
          if (!/^\s|^\/[/*]/.test(part)) {
            previous = part;
            holes.push({ v: part, start: i, end });
          }
          i = end;
        }
        i--;
      }
    }
    return i;
  }
  function next(i, previous) {
    const c = source[i];
    if (source.startsWith("//", i)) {
      const j = source.indexOf("\n", i);
      return j < 0 ? source.length : j;
    }
    if (source.startsWith("/*", i)) {
      const j = source.indexOf("*/", i + 2);
      return j < 0 ? source.length : j + 2;
    }
    if (c === '"' || c === "'") return quoted(i, c);
    if (source.charCodeAt(i) === 96) return template(i);
    if (source.startsWith("=>", i)) return i + 2;
    if (
      c === "/" &&
      (!previous ||
        /^(return|throw|case|yield|where|=>|[=:,;!?&|({\[])$/.test(previous))
    ) {
      let cls = false;
      for (let j = i + 1; j < source.length && source[j] !== "\n"; j++) {
        if (source[j] === "\\") j++;
        else if (source[j] === "[") cls = true;
        else if (source[j] === "]") cls = false;
        else if (source[j] === "/" && !cls) {
          j++;
          while (/[a-z]/i.test(source[j] ?? "0")) j++;
          return j;
        }
      }
    }
    if (/[\w$]/.test(c)) {
      let j = i + 1;
      while (j < source.length && /[\w$]/.test(source[j])) j++;
      return j;
    }
    return i + 1;
  }
  while (pos < source.length) {
    // Skip trivia before slicing tokens. The line index catches up below.
    if (/\s/.test(source[pos])) {
      pos++;
      continue;
    }
    const end = next(pos, tokens.at(-1)?.v);
    const v = source.slice(pos, end);
    while (line + 1 < starts.length && starts[line + 1] <= pos) line++;
    if (!/^\/[/*]/.test(v))
      tokens.push({
        v,
        start: pos,
        end,
        line: line + 1,
        column: pos - starts[line] + 1,
      });
    pos = end;
  }
  for (const token of holes) {
    let low = 0,
      high = starts.length;
    while (low + 1 < high) {
      const mid = (low + high) >>> 1;
      if (starts[mid] <= token.start) low = mid;
      else high = mid;
    }
    token.line = low + 1;
    token.column = token.start - starts[low] + 1;
  }
  return { tokens, starts, holes };
}

export function project(source, starts, edits) {
  const segments = [],
    pieces = [];
  let cursor = 0,
    line = 0,
    column = 1;
  function append(s, copied) {
    const lines = s.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (i) {
        line++;
        column = 1;
      }
      const length = lines[i].length;
      if (copied && length)
        segments.push({
          lowered: { line: line + 1, column, length },
          source: {
            line: line + 1,
            column: i ? 1 : cursor - starts[line] + 1,
            length,
          },
        });
      column += length;
    }
    pieces.push(s);
  }
  for (const { start, end, value } of edits.sort((a, b) => a.start - b.start)) {
    append(source.slice(cursor, start), true);
    const breaks = source.slice(start, end).match(/\r?\n/g) ?? [];
    append(value + breaks.join(""), false);
    cursor = end;
  }
  append(source.slice(cursor), true);
  return { code: pieces.join(""), segments };
}
